//! Tauri command surface exposed to the frontend.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::UNIX_EPOCH;

use base64::Engine;
use base64::engine::general_purpose::STANDARD as BASE64;
use serde::Deserialize;
use serde_json::Value;
use tauri::{Manager, State};

use crate::document::Project;
use crate::rbridge::RBridge;

/// Directory that owns the autosave file (`<appDataDir>/tessera`). Destructive
/// commands are restricted to this directory so a compromised renderer cannot
/// delete arbitrary files.
fn autosave_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let base = app.path().app_data_dir().map_err(|err| err.to_string())?;
    Ok(base.join("tessera"))
}

/// Reject a candidate path that is not inside `base`. Both paths must already
/// be canonical; canonicalization resolves symlinks and `..` segments.
fn ensure_inside(base: &Path, candidate: &Path) -> Result<PathBuf, String> {
    if !candidate.starts_with(base) {
        return Err("path is outside the autosave directory".to_owned());
    }
    Ok(candidate.to_path_buf())
}

/// Resolve an existing path and require it to live inside the autosave
/// directory. Canonicalizing both paths also resolves symlinks and `..`.
fn resolve_inside_autosave_dir(
    app: &tauri::AppHandle,
    path: &str,
) -> Result<PathBuf, String> {
    let base = autosave_dir(app)?
        .canonicalize()
        .map_err(|err| format!("cannot resolve autosave directory: {err}"))?;
    let candidate = Path::new(path)
        .canonicalize()
        .map_err(|err| format!("cannot resolve {path}: {err}"))?;
    ensure_inside(&base, &candidate)
}

#[tauri::command]
pub fn ping() -> String {
    "pong".to_owned()
}

#[tauri::command]
pub async fn r_invoke(
    method: String,
    params: Value,
    state: State<'_, Mutex<RBridge>>,
) -> Result<Value, String> {
    // Only hold the bridge lock while constructing the request future; the
    // actual wait for R happens after the guard is dropped.
    let call = {
        let bridge = state.lock().map_err(|err| err.to_string())?;
        bridge
            .invoke(&method, params)
            .map_err(|err| err.to_string())?
    };
    call.await.map_err(|err| err.to_string())
}

#[tauri::command]
pub fn save_project(path: String, project: Project) -> Result<(), String> {
    let path = PathBuf::from(path);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|err| err.to_string())?;
    }
    let json = serde_json::to_string_pretty(&project).map_err(|err| err.to_string())?;
    fs::write(&path, json).map_err(|err| err.to_string())
}

#[tauri::command]
pub fn load_project(path: String) -> Result<Project, String> {
    let json = fs::read_to_string(PathBuf::from(path)).map_err(|err| err.to_string())?;
    serde_json::from_str(&json).map_err(|err| err.to_string())
}

#[tauri::command]
pub fn create_project(name: String) -> Project {
    Project::new(name)
}

/// Delete a file inside `<appDataDir>/tessera` (used to discard autosaves).
#[tauri::command]
pub fn delete_file(app: tauri::AppHandle, path: String) -> Result<(), String> {
    let path = resolve_inside_autosave_dir(&app, &path)?;
    fs::remove_file(path).map_err(|err| err.to_string())
}

/// Last-modified time for a file inside `<appDataDir>/tessera`.
#[tauri::command]
pub fn file_modified_ms(app: tauri::AppHandle, path: String) -> Result<u64, String> {
    let path = resolve_inside_autosave_dir(&app, &path)?;
    let modified = fs::metadata(path)
        .and_then(|metadata| metadata.modified())
        .map_err(|err| err.to_string())?;
    let millis = modified
        .duration_since(UNIX_EPOCH)
        .map_err(|err| err.to_string())?
        .as_millis();
    u64::try_from(millis).map_err(|err| err.to_string())
}

#[derive(Debug, Deserialize)]
pub struct ExportFilter {
    name: String,
    extensions: Vec<String>,
}

/// Decode a frontend byte buffer and write it through a native save dialog.
/// Returns the chosen path, or `None` when the user cancels.
#[tauri::command]
pub fn export_file(
    default_name: String,
    bytes_base64: String,
    filters: Vec<ExportFilter>,
) -> Result<Option<String>, String> {
    let bytes = BASE64
        .decode(bytes_base64.as_bytes())
        .map_err(|err| format!("invalid export payload: {err}"))?;

    let mut dialog = rfd::FileDialog::new()
        .set_title("Export graph")
        .set_file_name(default_name)
        .set_can_create_directories(true);
    for filter in filters {
        dialog = dialog.add_filter(filter.name, &filter.extensions);
    }

    let Some(path) = dialog.save_file() else {
        return Ok(None);
    };
    fs::write(&path, bytes).map_err(|err| err.to_string())?;
    Ok(Some(path.to_string_lossy().into_owned()))
}

fn svg_to_pdf_bytes(svg_string: &str) -> Result<Vec<u8>, String> {
    let mut options = svg2pdf::usvg::Options::default();
    options.fontdb_mut().load_system_fonts();
    let tree = svg2pdf::usvg::Tree::from_str(svg_string, &options)
        .map_err(|err| format!("could not parse SVG for PDF export: {err}"))?;
    svg2pdf::to_pdf(
        &tree,
        svg2pdf::ConversionOptions::default(),
        svg2pdf::PageOptions::default(),
    )
    .map_err(|err| format!("could not convert SVG to PDF: {err}"))
}

/// Convert an SVG string (generated by Plotly) into a base64 PDF byte buffer.
#[tauri::command]
pub async fn svg_to_pdf(svg_string: String) -> Result<String, String> {
    let pdf = tauri::async_runtime::spawn_blocking(move || svg_to_pdf_bytes(&svg_string))
        .await
        .map_err(|err| format!("PDF export task failed: {err}"))??;
    Ok(BASE64.encode(pdf))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn converts_vector_svg_to_pdf() {
        let svg = r##"<svg xmlns="http://www.w3.org/2000/svg" width="240" height="120" viewBox="0 0 240 120">
            <rect width="240" height="120" fill="white"/>
            <path d="M 20 90 L 20 20 L 220 20 L 220 90" fill="none" stroke="black"/>
            <text x="120" y="60" text-anchor="middle" font-family="Helvetica" font-size="16">darkn</text>
        </svg>"##;
        let pdf = svg_to_pdf_bytes(svg).expect("svg should convert to PDF");
        assert!(pdf.starts_with(b"%PDF-"));
        assert!(pdf.len() > 500);
    }

    #[test]
    fn rejects_paths_outside_autosave_dir() {
        let root = std::env::temp_dir().join(format!(
            "tessera-autosave-guard-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|duration| duration.as_nanos())
                .unwrap_or(0)
        ));
        let base = root.join("tessera");
        std::fs::create_dir_all(&base).expect("create autosave dir");
        let inside = base.join("autosave.json");
        std::fs::write(&inside, b"{}").expect("write autosave");

        assert!(ensure_inside(&base, &inside).is_ok());

        let sibling = root.join("secret.json");
        std::fs::write(&sibling, b"{}").expect("write decoy");
        assert!(ensure_inside(&base, &sibling).is_err());
        assert!(ensure_inside(&base, &root).is_err());

        let _ = std::fs::remove_dir_all(&root);
    }
}