mod commands;

pub use darkn_core::{document, rbridge};

use std::path::PathBuf;
use std::sync::Mutex;

use tauri::Manager;
use tracing_subscriber::EnvFilter;

use rbridge::RBridge;

/// Resolve `r/darkn.R`: bundled resource first, then the repo layout used
/// during development (`<repo>/r/darkn.R`).
fn resolve_r_script(app: &tauri::AppHandle) -> PathBuf {
    if let Ok(resource_dir) = app.path().resource_dir() {
        for candidate in [
            resource_dir.join("r/darkn.R"),
            resource_dir.join("darkn.R"),
        ] {
            if candidate.exists() {
                return candidate;
            }
        }
    }

    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../r/darkn.R")
}

/// Log to a rolling file in the platform app-log directory. The non-blocking
/// writer guard is intentionally leaked: logging must live for the whole
/// process, and the OS reclaims it on exit.
fn init_tracing(app: &tauri::AppHandle) {
    let log_dir = app.path().app_log_dir().unwrap_or_else(|err| {
        eprintln!("failed to resolve app log dir: {err}");
        std::env::temp_dir().join("darkn-logs")
    });

    if let Err(err) = std::fs::create_dir_all(&log_dir) {
        eprintln!("failed to create log dir {}: {err}", log_dir.display());
        return;
    }

    let file_appender = tracing_appender::rolling::daily(&log_dir, "darkn.log");
    let (non_blocking, guard) = tracing_appender::non_blocking(file_appender);
    let filter = EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info"));

    let subscriber = tracing_subscriber::fmt()
        .with_env_filter(filter)
        .with_ansi(false)
        .with_writer(non_blocking)
        .finish();

    if let Err(err) = tracing::subscriber::set_global_default(subscriber) {
        eprintln!("failed to install tracing subscriber: {err}");
    }

    std::mem::forget(guard);
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            init_tracing(app.handle());

            let script_path = resolve_r_script(app.handle());
            tracing::info!(path = %script_path.display(), "resolved R script");
            app.manage(Mutex::new(RBridge::new(script_path)));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::ping,
            commands::r_invoke,
            commands::save_project,
            commands::load_project,
            commands::create_project,
            commands::delete_file,
            commands::file_modified_ms,
            commands::export_file,
            commands::svg_to_pdf,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}