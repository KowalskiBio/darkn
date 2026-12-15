//! Standalone HTTP server for darkn (browser deployment).
//!
//! Depends on `darkn-core` (the same document model and R bridge the Tauri
//! desktop app uses) via a path dependency, so the desktop app's
//! `lib.rs`/`commands.rs` stay untouched. The JSON shapes mirror the Tauri
//! command surface so the frontend needs only a thin fetch-based fallback.
//!
//! Configuration (environment variables):
//! - `DARKN_PORT`       — TCP port, default `8420` (binds `127.0.0.1` only)
//! - `DARKN_DATA_DIR`   — server data directory, default `./darkn-data`
//! - `DARKN_DIST_DIR`   — static frontend directory, default `../dist`
//! - `DARKN_R_SCRIPT`   — optional explicit path to the R runner script
//!
//! Saved projects live under `<dataDir>/projects/<hash>.json`; the client
//! path is always ignored.

use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use axum::body::Bytes;
use axum::extract::State;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use darkn_core::document::Project;
use darkn_core::rbridge::RBridge;
use serde::de::DeserializeOwned;
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::sync::Mutex;
use tower_http::services::{ServeDir, ServeFile};

struct AppState {
    /// Single shared R process. Requests serialize on this mutex (a
    /// single-user lab tool; R sessions are stateful single-threaded).
    bridge: Mutex<RBridge>,
    data_dir: PathBuf,
}

type SharedState = Arc<AppState>;

/* ------------------------------ helpers ------------------------------- */

/// Uniform success envelope: `{ok: true, result: ...}` — the same shape the
/// Tauri IPC bridge produces, so one frontend code path handles both.
fn ok_result(result: Value) -> Response {
    Json(json!({ "ok": true, "result": result })).into_response()
}

/// Uniform error envelope. App-level errors keep HTTP 200 so clients only
/// need to inspect the JSON body.
fn error_response(message: String) -> Response {
    Json(json!({ "ok": false, "error": message })).into_response()
}

fn io_error_message(context: &str, err: &std::io::Error) -> String {
    format!("{context}: {err}")
}

/// Stable file name for a project: a hash of the project id, so repeated
/// saves of the same document overwrite the same file instead of littering
/// the data directory.
fn project_file_name(project: &Project) -> String {
    let mut hasher = DefaultHasher::new();
    project.id.hash(&mut hasher);
    format!("{:016x}.json", hasher.finish())
}

/// Reduce a client-supplied name to a bare file name (no directories, no
/// traversal), or `None` when nothing usable remains.
fn sanitize_project_name(name: &str) -> Option<String> {
    let file_name = Path::new(name).file_name()?.to_str()?.trim();
    if file_name.is_empty() || file_name.starts_with('.') {
        return None;
    }
    Some(file_name.to_owned())
}

/// Parse a JSON request body. Deliberately lenient about `Content-Type`
/// (plain `curl -d` sends `application/x-www-form-urlencoded`; browsers send
/// `application/json`). Malformed bodies get a 400 with the standard error
/// envelope.
fn parse_body<T: DeserializeOwned>(bytes: &[u8]) -> Result<T, Response> {
    serde_json::from_slice(bytes).map_err(|err| {
        (
            StatusCode::BAD_REQUEST,
            Json(json!({ "ok": false, "error": format!("invalid request body: {err}") })),
        )
            .into_response()
    })
}

/* ------------------------------- routes ------------------------------- */

async fn ping() -> &'static str {
    "pong"
}

#[derive(Debug, Deserialize)]
struct InvokeBody {
    method: String,
    #[serde(default)]
    params: Value,
}

/// Same semantics as the `r_invoke` Tauri command. All requests serialize on
/// the shared bridge mutex; the guard is held across the R round-trip.
async fn r_invoke(State(state): State<SharedState>, body: Bytes) -> Response {
    let payload: InvokeBody = match parse_body(&body) {
        Ok(payload) => payload,
        Err(response) => return response,
    };
    let bridge = state.bridge.lock().await;
    let call = match bridge.invoke(&payload.method, payload.params) {
        Ok(call) => call,
        Err(err) => return error_response(err.to_string()),
    };
    match call.await {
        Ok(result) => ok_result(result),
        Err(err) => error_response(err.to_string()),
    }
}

#[derive(Debug, Deserialize)]
struct SaveBody {
    /// Accepted for shape compatibility with the Tauri command, but ignored:
    /// the server decides where projects are stored.
    #[serde(default)]
    #[allow(dead_code)]
    path: Option<String>,
    project: Project,
}

async fn save_project(State(state): State<SharedState>, body: Bytes) -> Response {
    let payload: SaveBody = match parse_body(&body) {
        Ok(payload) => payload,
        Err(response) => return response,
    };
    let dir = state.data_dir.join("projects");
    if let Err(err) = std::fs::create_dir_all(&dir) {
        return error_response(io_error_message("cannot create projects directory", &err));
    }

    let file_name = project_file_name(&payload.project);
    let json = match serde_json::to_string_pretty(&payload.project) {
        Ok(json) => json,
        Err(err) => return error_response(format!("cannot serialize project: {err}")),
    };
    if let Err(err) = std::fs::write(dir.join(&file_name), json) {
        return error_response(io_error_message("cannot save project", &err));
    }

    tracing::info!(file = %file_name, "saved project");
    // `path` carries the server-side file name; clients use it as the `name`
    // argument of load_project.
    Json(json!({ "ok": true, "path": file_name })).into_response()
}

#[derive(Debug, Deserialize)]
struct LoadBody {
    name: String,
}

async fn load_project(State(state): State<SharedState>, body: Bytes) -> Response {
    let payload: LoadBody = match parse_body(&body) {
        Ok(payload) => payload,
        Err(response) => return response,
    };
    let dir = state.data_dir.join("projects");
    if let Err(err) = std::fs::create_dir_all(&dir) {
        return error_response(io_error_message("cannot create projects directory", &err));
    }

    let Some(name) = sanitize_project_name(&payload.name) else {
        return error_response("invalid project name".to_owned());
    };

    // Exact name first; fall back to `<name>.json` for extensionless names.
    let mut candidates = vec![dir.join(&name)];
    if !name.ends_with(".json") {
        candidates.push(dir.join(format!("{name}.json")));
    }
    let mut path = candidates.into_iter().find(|candidate| candidate.exists());

    // Single-user convenience: if the requested name is unknown, load the
    // most recently saved project instead of failing (the browser UI has no
    // project picker yet).
    let mut used_fallback = false;
    if path.is_none() {
        match most_recent_project(&dir) {
            Ok(Some(candidate)) => {
                path = Some(candidate);
                used_fallback = true;
            }
            Ok(None) => {}
            Err(err) => return error_response(err),
        }
    }

    let Some(path) = path else {
        return error_response(format!("project not found: {name}"));
    };

    // Defense in depth: the resolved file must stay inside the data dir.
    let canonical_dir = match dir.canonicalize() {
        Ok(canonical_dir) => canonical_dir,
        Err(err) => return error_response(io_error_message("cannot resolve data directory", &err)),
    };
    let canonical_path = match path.canonicalize() {
        Ok(canonical_path) => canonical_path,
        Err(err) => return error_response(io_error_message("cannot resolve project file", &err)),
    };
    if !canonical_path.starts_with(&canonical_dir) {
        return error_response("project path is outside the server data directory".to_owned());
    }

    let json = match std::fs::read_to_string(&canonical_path) {
        Ok(json) => json,
        Err(err) => return error_response(io_error_message("cannot read project", &err)),
    };
    let project: Project = match serde_json::from_str(&json) {
        Ok(project) => project,
        Err(err) => return error_response(format!("cannot parse project: {err}")),
    };

    let loaded_name = canonical_path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or(&name)
        .to_owned();
    if used_fallback {
        tracing::info!(requested = %name, file = %loaded_name, "project name not found; loaded most recent");
    } else {
        tracing::info!(file = %loaded_name, "loaded project");
    }
    let mut payload = serde_json::to_value(&project).unwrap_or_else(|_| json!(null));
    if used_fallback {
        if let Some(object) = payload.as_object_mut() {
            object.insert("__serverFileName".to_owned(), json!(loaded_name));
        }
    }
    ok_result(payload)
}

/// Most recently modified `*.json` file in the projects directory.
fn most_recent_project(dir: &Path) -> Result<Option<PathBuf>, String> {
    let entries = match std::fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(err) => return Err(io_error_message("cannot list projects directory", &err)),
    };
    let mut best: Option<(std::time::SystemTime, PathBuf)> = None;
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|ext| ext.to_str()) != Some("json") {
            continue;
        }
        let modified = match entry.metadata().and_then(|meta| meta.modified()) {
            Ok(modified) => modified,
            Err(_) => continue,
        };
        if best.as_ref().is_none_or(|(best_time, _)| modified > *best_time) {
            best = Some((modified, path));
        }
    }
    Ok(best.map(|(_, path)| path))
}

#[derive(Debug, Deserialize)]
struct CreateBody {
    name: String,
}

/// Same default document shape as the `create_project` Tauri command.
async fn create_project(State(_state): State<SharedState>, body: Bytes) -> Response {
    let payload: CreateBody = match parse_body(&body) {
        Ok(payload) => payload,
        Err(response) => return response,
    };
    ok_result(serde_json::to_value(Project::new(payload.name)).unwrap_or_else(|_| json!(null)))
}

/// List saved projects, newest first.
async fn list_projects(State(state): State<SharedState>) -> Response {
    let dir = state.data_dir.join("projects");
    let entries = match std::fs::read_dir(&dir) {
        Ok(entries) => entries,
        Err(err) => return error_response(io_error_message("cannot list projects", &err)),
    };

    let mut projects: Vec<Value> = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|ext| ext.to_str()) != Some("json") {
            continue;
        }
        let name = path
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or_default()
            .to_owned();
        let modified_ms = entry
            .metadata()
            .and_then(|meta| meta.modified())
            .ok()
            .and_then(|modified| modified.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|duration| u128::try_from(duration.as_millis()).unwrap_or(u128::from(u64::MAX)))
            .map(|millis| u64::try_from(millis).unwrap_or(u64::MAX))
            .unwrap_or(0);
        let size_bytes = entry.metadata().map(|meta| meta.len()).unwrap_or(0);
        projects.push(json!({
            "name": name,
            "modifiedMs": modified_ms,
            "sizeBytes": size_bytes,
        }));
    }
    projects.sort_by(|a, b| {
        let a = a["modifiedMs"].as_u64().unwrap_or(0);
        let b = b["modifiedMs"].as_u64().unwrap_or(0);
        b.cmp(&a)
    });
    ok_result(Value::Array(projects))
}

/* ------------------------------- config ------------------------------- */

fn env_path(name: &str) -> Option<PathBuf> {
    std::env::var(name)
        .ok()
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
}

/// Static frontend directory: `DARKN_DIST_DIR`, else `../dist` (cargo run
/// from `src-tauri`), else `dist` (cargo run from the repo root).
fn resolve_dist_dir() -> PathBuf {
    if let Some(path) = env_path("DARKN_DIST_DIR") {
        return path;
    }
    for candidate in ["../dist", "dist"] {
        if Path::new(candidate).is_dir() {
            return PathBuf::from(candidate);
        }
    }
    PathBuf::from("../dist")
}

/// R runner script: `DARKN_R_SCRIPT`, else the repository layout (`r/`
/// next to the current or parent directory), else the build-machine layout
/// (workspace crate dir → repo root is three levels up).
fn resolve_r_script() -> PathBuf {
    if let Some(path) = env_path("DARKN_R_SCRIPT") {
        return path;
    }
    let manifest_candidate =
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../r/darkn.R");
    for candidate in ["r/darkn.R", "../r/darkn.R"] {
        if Path::new(candidate).exists() {
            return PathBuf::from(candidate);
        }
    }
    manifest_candidate
}

async fn shutdown_signal() {
    let _ = tokio::signal::ctrl_c().await;
    tracing::info!("shutdown signal received");
}

#[tokio::main]
async fn main() {
    let filter =
        tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| {
            tracing_subscriber::EnvFilter::new("info")
        });
    tracing_subscriber::fmt()
        .with_env_filter(filter)
        .with_target(false)
        .init();

    let port = match std::env::var("DARKN_PORT") {
        Ok(raw) => match raw.trim().parse::<u16>() {
            Ok(port) => port,
            Err(_) => {
                tracing::warn!(value = %raw, "invalid DARKN_PORT; using default 8420");
                8420
            }
        },
        Err(_) => 8420,
    };
    let data_dir = env_path("DARKN_DATA_DIR").unwrap_or_else(|| PathBuf::from("darkn-data"));
    let dist_dir = resolve_dist_dir();
    let r_script = resolve_r_script();

    if let Err(err) = std::fs::create_dir_all(data_dir.join("projects")) {
        tracing::warn!(path = %data_dir.display(), %err, "could not create data directory");
    }
    if !r_script.exists() {
        tracing::warn!(
            path = %r_script.display(),
            "R runner script not found; set DARKN_R_SCRIPT"
        );
    }

    let state: SharedState = Arc::new(AppState {
        bridge: Mutex::new(RBridge::new(r_script.clone())),
        data_dir: data_dir.clone(),
    });

    // SPA static files with index.html fallback for client-side routes.
    let index = dist_dir.join("index.html");
    let static_files = ServeDir::new(&dist_dir).fallback(ServeFile::new(index));

    let app = Router::new()
        .route("/api/ping", get(ping))
        .route("/api/r_invoke", post(r_invoke))
        .route("/api/save_project", post(save_project))
        .route("/api/load_project", post(load_project))
        .route("/api/create_project", post(create_project))
        .route("/api/projects", get(list_projects))
        .fallback_service(static_files)
        .with_state(state);

    let listener = match tokio::net::TcpListener::bind(("127.0.0.1", port)).await {
        Ok(listener) => listener,
        Err(err) => {
            tracing::error!(port, %err, "failed to bind 127.0.0.1");
            std::process::exit(1);
        }
    };

    tracing::info!(
        addr = %listener.local_addr().map(|addr| addr.to_string()).unwrap_or_default(),
        data = %data_dir.display(),
        dist = %dist_dir.display(),
        r_script = %r_script.display(),
        "darkn server listening"
    );

    if let Err(err) = axum::serve(listener, app)
        .with_graceful_shutdown(shutdown_signal())
        .await
    {
        tracing::error!(%err, "server error");
        std::process::exit(1);
    }
}
