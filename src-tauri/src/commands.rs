//! The Tauri command surface exposed to the renderer.
//!
//! The renderer never receives raw filesystem access: every capability is a
//! named command here. The scaffold exposed app identity; M1 adds the folder
//! picker, root registry, scanning, icons, and the snapshot seam.

use std::path::Path;
use std::sync::Arc;

use foldgraph::core::inspect::NodeDetails;
use foldgraph::core::journal::JournalEntry;
use foldgraph::core::permissions::{self, PermissionHint};
use foldgraph::core::plan::{ApplyResult, ImportItem, Operation, OperationPlan};
use foldgraph::core::roots::RootInfo;
use foldgraph::core::scan::{DirListing, GraphSnapshot};
use foldgraph::core::settings::RootSettings;
use foldgraph::core::watch::{FsChanged, FsSink};
use foldgraph::state::AppState;
use serde::Serialize;
use tauri::{Emitter, Manager, State};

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

/// The root launch should reopen, or `None` after the user closed it.
#[tauri::command]
pub fn current_root(state: State<'_, AppState>) -> Result<Option<RootInfo>, String> {
    Ok(state.current_root())
}

/// List one directory's children.
#[tauri::command(async)]
pub fn list_children(
    root_id: String,
    dir: String,
    state: State<'_, AppState>,
) -> Result<DirListing, String> {
    state.list_children(&root_id, &dir)
}

/// Replace the watched directories for one root. Emits `fs-changed` after a
/// 250 ms per-directory debounce; it never lists anything itself.
#[tauri::command(async)]
pub fn watch_dirs(
    app: tauri::AppHandle,
    root_id: String,
    dirs: Vec<String>,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let emitter = app.clone();
    let sink: FsSink = Arc::new(move |event: FsChanged| {
        if let Err(error) = emitter.emit("fs-changed", &event) {
            eprintln!("foldgraph fs-changed: could not emit: {error}");
        }
    });
    state.watch_dirs(&root_id, &dirs, sink).map(|_| ())
}

/// The macOS Files-and-Folders hint for a root, when it is in a TCC area.
#[tauri::command]
pub fn permission_hint(
    root_id: String,
    state: State<'_, AppState>,
) -> Result<Option<PermissionHint>, String> {
    state.permission_hint(&root_id)
}

/// Open System Settings → Privacy & Security → Files and Folders.
#[tauri::command(async)]
pub fn open_privacy_settings() -> Result<(), String> {
    permissions::open_settings()
}

/// Return an icon as a PNG or SVG data URL.
#[tauri::command(async)]
pub fn get_icon(
    root_id: String,
    path: String,
    state: State<'_, AppState>,
) -> Result<String, String> {
    state.get_icon(&root_id, &path)
}

/// Inspector details for one node.
#[tauri::command(async)]
pub fn node_details(
    root_id: String,
    path: String,
    state: State<'_, AppState>,
) -> Result<NodeDetails, String> {
    state.node_details(&root_id, &path)
}

/// Reveal one node in the OS file manager.
#[tauri::command(async)]
pub fn reveal(root_id: String, path: String, state: State<'_, AppState>) -> Result<(), String> {
    state.reveal(&root_id, &path)
}

/// Open one node with the OS default application.
#[tauri::command(async)]
pub fn open_path(root_id: String, path: String, state: State<'_, AppState>) -> Result<(), String> {
    state.open_path(&root_id, &path)
}

/// Build a depth-capped snapshot for the agent seam.
#[tauri::command(async)]
pub fn snapshot(
    root_id: String,
    depth: u8,
    state: State<'_, AppState>,
) -> Result<GraphSnapshot, String> {
    state.snapshot(&root_id, depth)
}

/// Validate operations and return a plan with conflicts and warnings.
#[tauri::command]
pub fn plan_ops(
    root_id: String,
    ops: Vec<Operation>,
    state: State<'_, AppState>,
) -> Result<OperationPlan, String> {
    state.plan_ops(&root_id, ops)
}

/// Plan a move/copy of an OS drop batch into a folder inside the root.
#[tauri::command]
pub fn plan_import(
    root_id: String,
    drop_id: String,
    destination_dir: String,
    mode: String,
    items: Vec<ImportItem>,
    state: State<'_, AppState>,
) -> Result<OperationPlan, String> {
    state.plan_import(&root_id, &drop_id, &destination_dir, &mode, items)
}

/// Suggest the first free Keep Both name in a folder.
#[tauri::command(async)]
pub fn next_available_name(
    root_id: String,
    dir: String,
    name: String,
    state: State<'_, AppState>,
) -> Result<String, String> {
    state.next_available_name(&root_id, &dir, &name)
}

/// Reveal the platform Trash folder.
#[tauri::command(async)]
pub fn reveal_trash(state: State<'_, AppState>) -> Result<(), String> {
    state.reveal_trash()
}

/// Apply a stored plan. Emits `op-progress` after each attempted step.
#[tauri::command]
pub async fn apply_plan(
    app: tauri::AppHandle,
    root_id: String,
    plan_id: String,
    approval: String,
) -> Result<ApplyResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let emitter = app.clone();
        state.apply_plan(&root_id, &plan_id, &approval, &approval, move |progress| {
            if let Err(error) = emitter.emit("op-progress", &progress) {
                eprintln!("foldgraph op-progress: could not emit: {error}");
            }
        })
    })
    .await
    .map_err(|error| format!("apply_plan: worker failed: {error}"))?
}

/// Reverse a completed batch.
#[tauri::command]
pub async fn undo(app: tauri::AppHandle, root_id: String, token: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        state.undo(&root_id, &token)
    })
    .await
    .map_err(|error| format!("undo: worker failed: {error}"))?
}

/// Newest-first journal entries, capped at 500.
#[tauri::command]
pub fn journal_tail(limit: usize, state: State<'_, AppState>) -> Result<Vec<JournalEntry>, String> {
    Ok(state.journal_tail(limit))
}

/// Automation and other persisted settings for one open root.
#[tauri::command]
pub fn root_settings(root_id: String, state: State<'_, AppState>) -> Result<RootSettings, String> {
    state.root_settings(&root_id)
}

/// Enable or disable automation approval for one root. The setting persists by
/// canonical path and defaults to off; no plan or agent call can enable it.
#[tauri::command]
pub fn set_root_automation(
    root_id: String,
    enabled: bool,
    state: State<'_, AppState>,
) -> Result<RootSettings, String> {
    state.set_root_automation(&root_id, enabled)
}

/// Ask a running batch to stop after the current step.
#[tauri::command]
pub fn stop_plan(plan_id: String, state: State<'_, AppState>) -> Result<(), String> {
    state.stop_plan(&plan_id);
    Ok(())
}
