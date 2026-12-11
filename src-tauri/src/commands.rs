//! The Tauri command surface exposed to the renderer.
//!
//! The renderer never receives raw filesystem access: every capability is a
//! named command here. The scaffold exposed app identity; M1 adds the folder
//! picker, root registry, scanning, icons, and the snapshot seam.

use std::path::Path;

use foldgraph::core::roots::RootInfo;
use foldgraph::core::scan::{DirListing, GraphSnapshot};
use foldgraph::state::AppState;
use serde::Serialize;
use tauri::State;

/// Application identity returned to the renderer.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppInfo {
    pub name: &'static str,
    pub version: &'static str,
}

/// Return the app name and version for the welcome shell.
#[tauri::command]
pub fn app_info() -> AppInfo {
    AppInfo {
        name: foldgraph::core::APP_NAME,
        version: foldgraph::core::version(),
    }
}

/// Show the native folder picker and open the chosen folder.
#[tauri::command]
pub fn pick_folder(state: State<'_, AppState>) -> Result<Option<RootInfo>, String> {
    match rfd::FileDialog::new()
        .set_title("Open Folder")
        .pick_folder()
    {
        Some(path) => state.open_root(path).map(Some),
        None => Ok(None),
    }
}

/// Open a folder by path.
#[tauri::command]
pub fn open_root(path: String, state: State<'_, AppState>) -> Result<RootInfo, String> {
    if path.trim().is_empty() {
        return Err("open_root: choose a folder first".to_owned());
    }
    state.open_root(Path::new(&path))
}

/// Close an open root.
#[tauri::command]
pub fn close_root(root_id: String, state: State<'_, AppState>) -> Result<(), String> {
    state.close_root(&root_id)
}

/// Recent roots, most recently opened first.
#[tauri::command]
pub fn recents(state: State<'_, AppState>) -> Result<Vec<RootInfo>, String> {
    Ok(state.recents())
}

/// List one directory's children.
#[tauri::command]
pub fn list_children(
    root_id: String,
    dir: String,
    state: State<'_, AppState>,
) -> Result<DirListing, String> {
    state.list_children(&root_id, &dir)
}

/// Return an icon as a PNG or SVG data URL.
#[tauri::command]
pub fn get_icon(
    root_id: String,
    path: String,
    state: State<'_, AppState>,
) -> Result<String, String> {
    state.get_icon(&root_id, &path)
}

/// Build a depth-capped snapshot for the agent seam.
#[tauri::command]
pub fn snapshot(
    root_id: String,
    depth: u8,
    state: State<'_, AppState>,
) -> Result<GraphSnapshot, String> {
    state.snapshot(&root_id, depth)
}
