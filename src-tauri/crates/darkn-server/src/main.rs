//! Standalone HTTP server for darkn (browser deployment).
//!
//! Depends on `darkn-core` (the same document model and R bridge the Tauri
//! desktop app uses) via a path dependency, so the desktop app's
//! `lib.rs`/`commands.rs` stay untouched. The JSON shapes mirror the Tauri
//! command surface so the frontend needs only a thin fetch-based fallback.
//!
//! Configuration (environment variables):
//! - `DARKN_PORT`          — TCP port, default `8420` (binds `127.0.0.1` only)
//! - `DARKN_DATA_DIR`      — server data directory, default `./darkn-data`
//! - `DARKN_DIST_DIR`      — static frontend directory, default `../dist`
//! - `DARKN_R_SCRIPT`      — optional explicit path to the R runner script
//! - `DARKN_LOGINS`        — optional login file (`<name> <argon2id-hash>`)
//! - `DARKN_BIOSCOM_DB`    — optional read-only shared account database
//! - `DARKN_SESSION_DB`    — session database, default `<dataDir>/sessions.db`
//! - `DARKN_COOKIE_SECURE` — set to `1` to always mark cookies `Secure`
//!
//! Saved projects live under `<dataDir>/projects/<safe-user>/<hash>.json`;
//! the client path is always ignored. Browser mode requires a session for
//! every `/api/*` route except `/api/ping` and `/api/auth/*`.

mod auth;

use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use axum::body::Bytes;
use axum::extract::{Request, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{any, get, post};
use axum::{Json, Router};
use darkn_core::document::Project;
use darkn_core::rbridge::RBridge;
use serde::de::DeserializeOwned;
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::sync::Mutex;
use tower_http::services::{ServeDir, ServeFile};

use auth::{
    Auth, AuthConfig, Identity, LoginError, LoginSuccess, NOT_SIGNED_IN, cleared_session_cookie,
    request_is_https, session_cookie, session_token_from_headers,
};

struct AppState {
    /// Single shared R process. Requests serialize on this mutex (a
    /// single-user lab tool; R sessions are stateful single-threaded).
    bridge: Mutex<RBridge>,
    data_dir: PathBuf,
    auth: Arc<Auth>,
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

fn unauthorized() -> Response {
    (
        StatusCode::UNAUTHORIZED,
        Json(json!({ "ok": false, "error": NOT_SIGNED_IN })),
    )
        .into_response()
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

/// Directory that owns a user's projects:
/// `<dataDir>/projects/<safe-user>`.
fn user_projects_dir(state: &AppState, identity: &Identity) -> PathBuf {
    state
        .data_dir
        .join("projects")
        .join(&identity.safe_user)
}

/// Best-effort compatibility alias for tooling that still addresses the
/// pre-hash `projects/<login-name>` path. The server itself only ever uses
/// the hashed `u-…` directory. Names that could shadow a hashed directory,
/// the reserved `_legacy` directory, or a path component are never aliased.
fn ensure_compat_user_alias(data_dir: &Path, identity: &Identity) {
    if identity.user.starts_with("bioscom:") {
        return;
    }
    let name = identity.user.as_str();
    let lowered = name.to_ascii_lowercase();
    let aliasable = !name.is_empty()
        && name != "."
        && name != ".."
        // Case-insensitive filesystems must not alias `_legacy` or a
        // hashed `u-…` directory.
        && lowered != LEGACY_DIR
        && !lowered.starts_with("u-")
        && name.chars().count() <= auth::MAX_IDENTIFIER_LEN
        && name
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'-'));
    if !aliasable {
        return;
    }
    let alias = data_dir.join("projects").join(name);
    if std::fs::symlink_metadata(&alias).is_ok() {
        return;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::symlink;
        // Relative target: the alias stays inside the projects directory.
        if let Err(err) = symlink(&identity.safe_user, &alias) {
            tracing::warn!(
                path = %alias.display(),
                %err,
                "cannot create compatibility user directory alias"
            );
        }
    }
}

/* --------------------------- startup storage -------------------------- */

const SEED_MARKER: &str = ".seeded";
const LEGACY_DIR: &str = "_legacy";
const WELCOME_PROJECT_NAME: &str = "Welcome to darkn";

/// Seed a first-time user's empty project directory with the same default
/// document the `create_project` command produces.
///
/// The `.seeded` marker is claimed atomically with `create_new`: exactly one
/// concurrent first login writes the welcome project; the others skip it.
fn seed_user_projects(data_dir: &Path, safe_user: &str) -> Result<(), String> {
    let dir = data_dir.join("projects").join(safe_user);
    std::fs::create_dir_all(&dir)
        .map_err(|err| format!("cannot create user project directory: {err}"))?;
    let marker = dir.join(SEED_MARKER);
    let mut claim = match std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&marker)
    {
        Ok(file) => file,
        Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => return Ok(()),
        Err(err) => return Err(format!("cannot claim seed marker: {err}")),
    };
    let _ = claim.write_all(b"seeded\n");
    drop(claim);

    let has_content = std::fs::read_dir(&dir)
        .map_err(|err| format!("cannot inspect user project directory: {err}"))?
        .filter_map(|entry| entry.ok())
        .any(|entry| entry.file_name() != std::ffi::OsStr::new(SEED_MARKER));
    if !has_content {
        let project = Project::new(WELCOME_PROJECT_NAME);
        let file_name = project_file_name(&project);
        let json = serde_json::to_string_pretty(&project)
            .map_err(|err| format!("cannot serialize welcome project: {err}"))?;
        std::fs::write(dir.join(file_name), json)
            .map_err(|err| format!("cannot write welcome project: {err}"))?;
        tracing::info!(user = %safe_user, "seeded welcome project");
    }
    Ok(())
}

/// Move pre-multi-user project files out of the `projects/` root into
/// `projects/_legacy/`. Nothing is deleted or overwritten. Runs at every
/// startup but is a no-op once the root is clean.
fn migrate_legacy_projects(projects_dir: &Path) {
    let legacy_dir = projects_dir.join(LEGACY_DIR);
    // Never follow a planted `_legacy` symlink out of the data directory.
    if let Ok(metadata) = std::fs::symlink_metadata(&legacy_dir)
        && metadata.file_type().is_symlink()
    {
        tracing::warn!(
            path = %legacy_dir.display(),
            "legacy project path is a symlink; skipping migration"
        );
        return;
    }
    let entries = match std::fs::read_dir(projects_dir) {
        Ok(entries) => entries,
        Err(err) => {
            tracing::warn!(path = %projects_dir.display(), %err, "cannot scan legacy projects");
            return;
        }
    };
    let mut moved = 0_usize;
    for entry in entries.flatten() {
        let path = entry.path();
        // symlink_metadata: only move real files, never follow links.
        let Ok(metadata) = std::fs::symlink_metadata(&path) else {
            continue;
        };
        if !metadata.file_type().is_file() {
            continue;
        }
        if let Err(err) = std::fs::create_dir_all(&legacy_dir) {
            tracing::warn!(path = %legacy_dir.display(), %err, "cannot create legacy directory");
            return;
        }
        let destination = legacy_dir.join(entry.file_name());
        if std::fs::symlink_metadata(&destination).is_ok() {
            tracing::warn!(
                path = %path.display(),
                destination = %destination.display(),
                "legacy destination already exists; skipping file"
            );
            continue;
        }
        match std::fs::rename(&path, &destination) {
            Ok(()) => moved += 1,
            Err(err) => {
                tracing::warn!(
                    path = %path.display(),
                    destination = %destination.display(),
                    %err,
                    "cannot move legacy project"
                );
            }
        }
    }
    if moved > 0 {
        tracing::info!(
            moved,
            path = %legacy_dir.display(),
            "moved legacy project files out of the projects root"
        );
    }
}

/* -------------------------------- auth routes -------------------------------- */

#[derive(Debug, Deserialize)]
struct LoginBody {
    user: String,
    password: String,
}

fn login_success_response(
    state: &AppState,
    headers: &HeaderMap,
    login: &LoginSuccess,
) -> Response {
    if let Err(err) = seed_user_projects(&state.data_dir, &login.identity.safe_user) {
        tracing::warn!(user = %login.identity.user, %err, "could not seed user projects");
    }
    ensure_compat_user_alias(&state.data_dir, &login.identity);
    let token = match state.auth.create_session(login) {
        Ok(token) => token,
        Err(err) => return error_response(format!("cannot create session: {err}")),
    };
    let secure = request_is_https(headers, state.auth.cookie_secure());
    let mut response = ok_result(json!({
        "user": login.identity.user,
        "name": login.identity.name,
    }));
    if let Ok(value) = HeaderValue::from_str(&session_cookie(&token, secure)) {
        response.headers_mut().insert(header::SET_COOKIE, value);
    }
    response
}

fn is_json_content_type(headers: &HeaderMap) -> bool {
    headers
        .get(header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.split(';').next())
        .is_some_and(|mime| mime.trim().eq_ignore_ascii_case("application/json"))
}

async fn login(State(state): State<SharedState>, headers: HeaderMap, body: Bytes) -> Response {
    // Cheap CSRF hardening: a cross-site form post cannot set this header.
    if !is_json_content_type(&headers) {
        return (
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            Json(json!({
                "ok": false,
                "error": "Content-Type must be application/json"
            })),
        )
            .into_response();
    }
    let payload: LoginBody = match parse_body(&body) {
        Ok(payload) => payload,
        Err(response) => return response,
    };
    match state
        .auth
        .login_async(payload.user.trim(), &payload.password)
        .await
    {
        Ok(success) => login_success_response(&state, &headers, &success),
        Err(LoginError::RateLimited) => (
            StatusCode::TOO_MANY_REQUESTS,
            Json(json!({
                "ok": false,
                "error": "too many failed sign-in attempts; try again in a minute"
            })),
        )
            .into_response(),
        Err(LoginError::InvalidCredentials) => (
            StatusCode::UNAUTHORIZED,
            Json(json!({ "ok": false, "error": "invalid username or password" })),
        )
            .into_response(),
    }
}

async fn logout(State(state): State<SharedState>, headers: HeaderMap) -> Response {
    if let Some(token) = session_token_from_headers(&headers)
        && let Err(err) = state.auth.logout(&token)
    {
        tracing::warn!(%err, "cannot delete session during logout");
    }
    let secure = request_is_https(&headers, state.auth.cookie_secure());
    let mut response = Json(json!({ "ok": true })).into_response();
    if let Ok(value) = HeaderValue::from_str(&cleared_session_cookie(secure)) {
        response.headers_mut().insert(header::SET_COOKIE, value);
    }
    response
}

async fn me(State(state): State<SharedState>, headers: HeaderMap) -> Response {
    let Some(token) = session_token_from_headers(&headers) else {
        return unauthorized();
    };
    match state.auth.authenticate(&token) {
        Some(identity) => ok_result(json!({
            "user": identity.user,
            "name": identity.name,
        })),
        None => unauthorized(),
    }
}

/// `Cache-Control: no-store` on every API response, including errors.
async fn no_store(request: Request, next: Next) -> Response {
    let mut response = next.run(request).await;
    response.headers_mut().insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("no-store"),
    );
    response
}

/// Middleware for every protected `/api/*` route.
async fn require_auth(
    State(state): State<SharedState>,
    mut request: Request,
    next: Next,
) -> Response {
    let identity = session_token_from_headers(request.headers())
        .and_then(|token| state.auth.authenticate(&token));
    match identity {
        Some(identity) => {
            request.extensions_mut().insert(identity);
            next.run(request).await
        }
        None => unauthorized(),
    }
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

async fn save_project(
    State(state): State<SharedState>,
    axum::Extension(identity): axum::Extension<Identity>,
    body: Bytes,
) -> Response {
    let payload: SaveBody = match parse_body(&body) {
        Ok(payload) => payload,
        Err(response) => return response,
    };
    let dir = user_projects_dir(&state, &identity);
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

    tracing::info!(user = %identity.user, file = %file_name, "saved project");
    // `path` carries the server-side file name; clients use it as the `name`
    // argument of load_project.
    Json(json!({ "ok": true, "path": file_name })).into_response()
}

#[derive(Debug, Deserialize)]
struct LoadBody {
    name: String,
}

async fn load_project(
    State(state): State<SharedState>,
    axum::Extension(identity): axum::Extension<Identity>,
    body: Bytes,
) -> Response {
    let payload: LoadBody = match parse_body(&body) {
        Ok(payload) => payload,
        Err(response) => return response,
    };
    let dir = user_projects_dir(&state, &identity);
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
    // project picker yet). This now only sees the signed-in user's files.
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

    // Defense in depth: the resolved file must stay inside the user's dir.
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
        tracing::info!(user = %identity.user, requested = %name, file = %loaded_name, "project name not found; loaded most recent");
    } else {
        tracing::info!(user = %identity.user, file = %loaded_name, "loaded project");
    }
    let mut payload = serde_json::to_value(&project).unwrap_or(Value::Null);
    if used_fallback
        && let Some(object) = payload.as_object_mut()
    {
        object.insert("__serverFileName".to_owned(), json!(loaded_name));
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
    ok_result(serde_json::to_value(Project::new(payload.name)).unwrap_or(Value::Null))
}

/// List the signed-in user's saved projects, newest first.
async fn list_projects(
    State(state): State<SharedState>,
    axum::Extension(identity): axum::Extension<Identity>,
) -> Response {
    let dir = user_projects_dir(&state, &identity);
    let entries = match std::fs::read_dir(&dir) {
        Ok(entries) => entries,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            return ok_result(Value::Array(Vec::new()));
        }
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
            .map(|duration| duration.as_millis())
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

async fn api_not_found() -> Response {
    (
        StatusCode::NOT_FOUND,
        Json(json!({ "ok": false, "error": "not found" })),
    )
        .into_response()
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

fn build_app(state: SharedState, dist_dir: &Path) -> Router {
    // Public: liveness + the auth endpoints themselves.
    let public = Router::new()
        .route("/api/ping", get(ping))
        .route("/api/auth/login", post(login))
        .route("/api/auth/logout", post(logout))
        .route("/api/auth/me", get(me));

    // Everything else under /api requires a valid session. The catch-all
    // keeps unknown /api paths from falling through to the SPA.
    let protected = Router::new()
        .route("/api/r_invoke", post(r_invoke))
        .route("/api/save_project", post(save_project))
        .route("/api/load_project", post(load_project))
        .route("/api/create_project", post(create_project))
        .route("/api/projects", get(list_projects))
        .route("/api/{*rest}", any(api_not_found))
        .route_layer(middleware::from_fn_with_state(state.clone(), require_auth));

    // SPA static files with index.html fallback for client-side routes.
    let index = dist_dir.join("index.html");
    let static_files = ServeDir::new(dist_dir).fallback(ServeFile::new(index));

    let api = Router::new()
        .merge(public)
        .merge(protected)
        .layer(middleware::from_fn(no_store));

    Router::new()
        .merge(api)
        .fallback_service(static_files)
        .with_state(state)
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
    migrate_legacy_projects(&data_dir.join("projects"));
    if !r_script.exists() {
        tracing::warn!(
            path = %r_script.display(),
            "R runner script not found; set DARKN_R_SCRIPT"
        );
    }

    let auth = Arc::new(Auth::new(AuthConfig::from_env(&data_dir)));
    let state: SharedState = Arc::new(AppState {
        bridge: Mutex::new(RBridge::new(r_script.clone())),
        data_dir: data_dir.clone(),
        auth,
    });

    let app = build_app(state, &dist_dir);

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

/* ------------------------------ tests ------------------------------ */

#[cfg(test)]
mod tests {
    use super::*;
    use argon2::password_hash::SaltString;
    use argon2::{Argon2, PasswordHasher};
    use axum::body::Body;
    use axum::http::Request;
    use tower::ServiceExt;

    fn fixture_hash(password: &str) -> String {
        let salt = SaltString::encode_b64(b"darkn-test-salt").expect("valid salt");
        Argon2::default()
            .hash_password(password.as_bytes(), &salt)
            .expect("hash")
            .to_string()
    }

    fn test_state(
        data_dir: &Path,
        logins_file: Option<PathBuf>,
        bioscom_db: Option<PathBuf>,
    ) -> SharedState {
        std::fs::create_dir_all(data_dir.join("projects")).expect("projects dir");
        let auth = Auth::new(AuthConfig {
            logins_file,
            bioscom_db,
            session_db: data_dir.join("sessions.db"),
            cookie_secure: false,
        });
        Arc::new(AppState {
            bridge: Mutex::new(RBridge::new(PathBuf::from("/nonexistent/darkn.R"))),
            data_dir: data_dir.to_path_buf(),
            auth: Arc::new(auth),
        })
    }

    fn fixture_shared_db(path: &Path, rows: &[(&str, &str, &str, &str)]) {
        let conn = rusqlite::Connection::open(path).expect("open fixture db");
        conn.execute_batch(
            "CREATE TABLE users(
                uid TEXT,
                email TEXT,
                name TEXT,
                password_hash TEXT,
                hash_version TEXT
            );",
        )
        .expect("create users table");
        for (uid, email, name, hash) in rows {
            conn.execute(
                "INSERT INTO users(uid, email, name, password_hash, hash_version)
                 VALUES(?1, ?2, ?3, ?4, 'argon2id')",
                rusqlite::params![uid, email, name, hash],
            )
            .expect("insert fixture user");
        }
    }

    async fn response_json(response: Response) -> Value {
        let bytes = axum::body::to_bytes(response.into_body(), usize::MAX)
            .await
            .expect("body");
        serde_json::from_slice(&bytes).expect("json body")
    }

    fn session_cookie_from(response: &Response) -> String {
        response
            .headers()
            .get(header::SET_COOKIE)
            .expect("set-cookie header")
            .to_str()
            .expect("cookie text")
            .split(';')
            .next()
            .expect("cookie pair")
            .to_owned()
    }

    async fn login_request(app: &Router, user: &str, password: &str) -> Response {
        app.clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/auth/login")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        json!({ "user": user, "password": password }).to_string(),
                    ))
                    .expect("request"),
            )
            .await
            .expect("response")
    }

    async fn get_projects(app: &Router, cookie: &str) -> Response {
        app.clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/projects")
                    .header(header::COOKIE, cookie)
                    .body(Body::empty())
                    .expect("request"),
            )
            .await
            .expect("response")
    }

    #[tokio::test]
    async fn full_auth_project_cycle_via_router() {
        let dir = tempfile::tempdir().expect("temp dir");
        let logins = dir.path().join("logins");
        std::fs::write(&logins, format!("alice {}\n", fixture_hash("pw"))).expect("logins");
        let state = test_state(dir.path(), Some(logins), None);
        let app = build_app(state.clone(), dir.path());

        // Unauthenticated API access is rejected with the distinct signal.
        let response = get_projects(&app, "").await;
        assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
        let payload = response_json(response).await;
        assert_eq!(payload["ok"], false);
        assert_eq!(payload["error"], NOT_SIGNED_IN);

        // The liveness probe stays public.
        let response = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/ping")
                    .body(Body::empty())
                    .expect("request"),
            )
            .await
            .expect("response");
        assert_eq!(response.status(), StatusCode::OK);

        // Bad password and unknown user share one error.
        for (user, password) in [("alice", "bad"), ("nobody", "bad")] {
            let response = login_request(&app, user, password).await;
            assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
            let payload = response_json(response).await;
            assert_eq!(payload["error"], "invalid username or password");
        }

        // Login-file sign-in sets a cookie and seeds a welcome project.
        let response = login_request(&app, "alice", "pw").await;
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(
            response
                .headers()
                .get(header::CACHE_CONTROL)
                .expect("cache-control"),
            "no-store"
        );
        let cookie = session_cookie_from(&response);
        assert!(cookie.starts_with("darkn_session="));
        let payload = response_json(response).await;
        assert_eq!(payload["ok"], true);
        assert_eq!(payload["result"]["user"], "alice");
        assert_eq!(payload["result"]["name"], "alice");

        // /api/auth/me returns the same identity.
        let response = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/auth/me")
                    .header(header::COOKIE, &cookie)
                    .body(Body::empty())
                    .expect("request"),
            )
            .await
            .expect("response");
        assert_eq!(response.status(), StatusCode::OK);
        let payload = response_json(response).await;
        assert_eq!(payload["result"]["user"], "alice");

        // Save -> list -> load is scoped to the signed-in user.
        let project = Project::new("Integration Project");
        let response = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/save_project")
                    .header(header::CONTENT_TYPE, "application/json")
                    .header(header::COOKIE, &cookie)
                    .body(Body::from(
                        json!({ "project": project }).to_string(),
                    ))
                    .expect("request"),
            )
            .await
            .expect("response");
        assert_eq!(response.status(), StatusCode::OK);
        let payload = response_json(response).await;
        let saved_name = payload["path"].as_str().expect("saved path").to_owned();
        assert!(saved_name.ends_with(".json"));

        let response = get_projects(&app, &cookie).await;
        assert_eq!(response.status(), StatusCode::OK);
        let payload = response_json(response).await;
        let names: Vec<&str> = payload["result"]
            .as_array()
            .expect("project array")
            .iter()
            .filter_map(|entry| entry["name"].as_str())
            .collect();
        assert!(names.contains(&saved_name.as_str()));
        assert_eq!(names.len(), 2, "welcome seed + saved project");

        let response = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/load_project")
                    .header(header::CONTENT_TYPE, "application/json")
                    .header(header::COOKIE, &cookie)
                    .body(Body::from(json!({ "name": saved_name }).to_string()))
                    .expect("request"),
            )
            .await
            .expect("response");
        assert_eq!(response.status(), StatusCode::OK);
        let payload = response_json(response).await;
        assert_eq!(payload["result"]["name"], "Integration Project");

        // Sign-out clears the cookie and invalidates the session.
        let response = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/auth/logout")
                    .header(header::COOKIE, &cookie)
                    .body(Body::empty())
                    .expect("request"),
            )
            .await
            .expect("response");
        assert_eq!(response.status(), StatusCode::OK);
        let cleared = response
            .headers()
            .get(header::SET_COOKIE)
            .expect("clear-cookie")
            .to_str()
            .expect("text")
            .to_owned();
        assert!(cleared.contains("Max-Age=0"));

        let response = get_projects(&app, &cookie).await;
        assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
    }

    #[tokio::test]
    async fn login_requires_json_content_type() {
        let dir = tempfile::tempdir().expect("temp dir");
        let logins = dir.path().join("logins");
        std::fs::write(&logins, format!("alice {}\n", fixture_hash("pw"))).expect("logins");
        let state = test_state(dir.path(), Some(logins), None);
        let app = build_app(state, dir.path());

        for content_type in [None, Some("text/plain"), Some("application/x-www-form-urlencoded")] {
            let mut builder = Request::builder().method("POST").uri("/api/auth/login");
            if let Some(content_type) = content_type {
                builder = builder.header(header::CONTENT_TYPE, content_type);
            }
            let response = app
                .clone()
                .oneshot(
                    builder
                        .body(Body::from(
                            json!({ "user": "alice", "password": "pw" }).to_string(),
                        ))
                        .expect("request"),
                )
                .await
                .expect("response");
            assert_eq!(response.status(), StatusCode::UNSUPPORTED_MEDIA_TYPE);
            let payload = response_json(response).await;
            assert_eq!(payload["ok"], false);
        }
    }

    #[tokio::test]
    async fn shared_accounts_are_isolated_from_login_file_users() {
        let dir = tempfile::tempdir().expect("temp dir");
        let hash = fixture_hash("shared-pw");
        let db_path = dir.path().join("bioscom.db");
        fixture_shared_db(
            &db_path,
            &[("uid-7", "shared@example.com", "Shared User", &hash)],
        );
        let logins = dir.path().join("logins");
        std::fs::write(&logins, format!("alice {}\n", fixture_hash("pw"))).expect("logins");
        let state = test_state(dir.path(), Some(logins), Some(db_path));
        let app = build_app(state.clone(), dir.path());

        // Shared email login (case-insensitive) exposes the DB display name.
        let response = login_request(&app, "Shared@Example.com", "shared-pw").await;
        assert_eq!(response.status(), StatusCode::OK);
        let shared_cookie = session_cookie_from(&response);
        let payload = response_json(response).await;
        assert_eq!(payload["result"]["user"], "bioscom:uid-7");
        assert_eq!(payload["result"]["name"], "Shared User");

        let response = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/save_project")
                    .header(header::CONTENT_TYPE, "application/json")
                    .header(header::COOKIE, &shared_cookie)
                    .body(Body::from(
                        json!({ "project": Project::new("Shared Secret") }).to_string(),
                    ))
                    .expect("request"),
            )
            .await
            .expect("response");
        let payload = response_json(response).await;
        let shared_file = payload["path"].as_str().expect("path").to_owned();

        // Login-file user sees only their own directory (welcome seed).
        let response = login_request(&app, "alice", "pw").await;
        let alice_cookie = session_cookie_from(&response);
        let response = get_projects(&app, &alice_cookie).await;
        let payload = response_json(response).await;
        let names: Vec<&str> = payload["result"]
            .as_array()
            .expect("array")
            .iter()
            .filter_map(|entry| entry["name"].as_str())
            .collect();
        assert!(!names.contains(&shared_file.as_str()));
        assert_eq!(names.len(), 1, "only alice's own welcome project");
    }

    #[test]
    fn legacy_project_files_move_into_legacy_dir_once() {
        let dir = tempfile::tempdir().expect("temp dir");
        let projects = dir.path().join("projects");
        std::fs::create_dir_all(&projects).expect("projects");
        std::fs::write(projects.join("old.json"), "{}").expect("legacy file");
        std::fs::write(projects.join("notes.txt"), "keep").expect("legacy file");

        migrate_legacy_projects(&projects);

        assert!(!projects.join("old.json").exists());
        assert!(!projects.join("notes.txt").exists());
        assert_eq!(
            std::fs::read_to_string(projects.join("_legacy/old.json")).expect("moved"),
            "{}"
        );
        assert_eq!(
            std::fs::read_to_string(projects.join("_legacy/notes.txt")).expect("moved"),
            "keep"
        );

        // Second run is a no-op.
        migrate_legacy_projects(&projects);
        assert!(projects.join("_legacy/old.json").exists());
    }

    #[test]
    fn legacy_migration_never_overwrites_an_existing_destination() {
        let dir = tempfile::tempdir().expect("temp dir");
        let projects = dir.path().join("projects");
        std::fs::create_dir_all(projects.join("_legacy")).expect("legacy dir");
        std::fs::write(projects.join("old.json"), "new").expect("legacy file");
        std::fs::write(projects.join("_legacy/old.json"), "keep").expect("existing");

        migrate_legacy_projects(&projects);

        assert_eq!(
            std::fs::read_to_string(projects.join("_legacy/old.json")).expect("kept"),
            "keep"
        );
        assert!(
            projects.join("old.json").exists(),
            "source is left in place when the destination exists"
        );
    }

    #[cfg(unix)]
    #[test]
    fn legacy_migration_skips_a_symlinked_legacy_dir() {
        use std::os::unix::fs::symlink;

        let dir = tempfile::tempdir().expect("temp dir");
        let projects = dir.path().join("projects");
        let outside = dir.path().join("outside");
        std::fs::create_dir_all(&projects).expect("projects");
        std::fs::create_dir_all(&outside).expect("outside");
        std::fs::write(projects.join("old.json"), "{}").expect("legacy file");
        symlink(&outside, projects.join("_legacy")).expect("symlink");

        migrate_legacy_projects(&projects);

        assert!(projects.join("old.json").exists());
        assert!(!outside.join("old.json").exists());
    }

    #[test]
    fn seeding_is_idempotent_and_only_for_empty_dirs() {
        let dir = tempfile::tempdir().expect("temp dir");
        let data_dir = dir.path();
        seed_user_projects(data_dir, "alice").expect("seed");
        let user_dir = data_dir.join("projects/alice");
        let first: Vec<_> = std::fs::read_dir(&user_dir)
            .expect("read")
            .filter_map(|entry| entry.ok())
            .map(|entry| entry.file_name())
            .collect();
        assert!(first.iter().any(|name| name == ".seeded"));
        assert!(first.iter().any(|name| name.to_string_lossy().ends_with(".json")));

        // Existing content is never overwritten or supplemented.
        let bob_dir = data_dir.join("projects/bob");
        std::fs::create_dir_all(&bob_dir).expect("bob dir");
        std::fs::write(bob_dir.join("existing.json"), "{}").expect("existing");
        seed_user_projects(data_dir, "bob").expect("seed bob");
        assert!(bob_dir.join("existing.json").exists());
        assert!(bob_dir.join(".seeded").exists());
        assert_eq!(
            std::fs::read_dir(&bob_dir)
                .expect("read")
                .filter_map(|entry| entry.ok())
                .filter(|entry| entry.path().extension().is_some_and(|ext| ext == "json"))
                .count(),
            1,
            "non-empty first-login dir is left alone"
        );
    }

    #[cfg(unix)]
    #[test]
    fn compat_alias_never_shadows_reserved_or_hashed_dirs() {
        let dir = tempfile::tempdir().expect("temp dir");
        let data_dir = dir.path();
        std::fs::create_dir_all(data_dir.join("projects")).expect("projects");

        for name in ["_legacy", "_LEGACY", "u-abc", "U-ABC", ".", "..", "a/b"] {
            let identity = Identity {
                user: name.to_owned(),
                name: name.to_owned(),
                safe_user: "u-deadbeef".to_owned(),
            };
            ensure_compat_user_alias(data_dir, &identity);
        }
        for name in ["_legacy", "_LEGACY", "u-abc", "U-ABC"] {
            assert!(
                std::fs::symlink_metadata(data_dir.join("projects").join(name)).is_err(),
                "{name} must not be aliased"
            );
        }

        let identity = Identity {
            user: "alice".to_owned(),
            name: "alice".to_owned(),
            safe_user: "u-deadbeef".to_owned(),
        };
        ensure_compat_user_alias(data_dir, &identity);
        let alias = data_dir.join("projects/alice");
        assert!(std::fs::symlink_metadata(&alias)
            .expect("alias")
            .file_type()
            .is_symlink());
        assert_eq!(
            std::fs::read_link(&alias).expect("read link"),
            PathBuf::from("u-deadbeef")
        );
    }

    #[test]
    fn concurrent_first_logins_seed_exactly_one_welcome_project() {
        let dir = tempfile::tempdir().expect("temp dir");
        let data_dir = dir.path().to_path_buf();
        let mut threads = Vec::new();
        for _ in 0..8 {
            let data_dir = data_dir.clone();
            threads.push(std::thread::spawn(move || {
                seed_user_projects(&data_dir, "racer").expect("seed");
            }));
        }
        for thread in threads {
            thread.join().expect("join");
        }
        let user_dir = data_dir.join("projects/racer");
        assert!(user_dir.join(".seeded").exists());
        let json_count = std::fs::read_dir(&user_dir)
            .expect("read")
            .filter_map(|entry| entry.ok())
            .filter(|entry| entry.path().extension().is_some_and(|ext| ext == "json"))
            .count();
        assert_eq!(json_count, 1, "exactly one welcome project");
    }
}