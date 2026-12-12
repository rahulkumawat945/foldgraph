//! FoldGraph entry point: builder, managed state, and command registration.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod commands;

use foldgraph::state::AppState;
use serde_json::json;
use tauri::{Emitter, Manager};

/// Forward OS drag-and-drop phases to the renderer. The batch is recorded in
/// Rust; the renderer only ever receives an opaque id and, for display, the
/// path strings.
fn forward_drag_drop(window: &tauri::Window, event: &tauri::DragDropEvent) {
    let state = window.state::<AppState>();
    let display_paths = |paths: &[std::path::PathBuf]| -> Vec<String> {
        paths
            .iter()
            .map(|path| path.to_string_lossy().into_owned())
            .collect()
    };
    let payload = match event {
        tauri::DragDropEvent::Enter { paths, position } => {
            let drop_id = state.record_drop(paths.clone());
            json!({
                "phase": "enter",
                "dropId": drop_id,
                "paths": display_paths(paths),
                "position": { "x": position.x, "y": position.y },
            })
        }
        tauri::DragDropEvent::Over { position } => json!({
            "phase": "over",
            "dropId": null,
            "paths": [],
            "position": { "x": position.x, "y": position.y },
        }),
        tauri::DragDropEvent::Drop { paths, position } => {
            let drop_id = state.record_drop(paths.clone());
            json!({
                "phase": "drop",
                "dropId": drop_id,
                "paths": display_paths(paths),
                "position": { "x": position.x, "y": position.y },
            })
        }
        tauri::DragDropEvent::Leave => json!({
            "phase": "leave",
            "dropId": null,
            "paths": [],
            "position": null,
        }),
        _ => return,
    };

    if let Err(error) = window.emit("external-drag", payload) {
        eprintln!("foldgraph external-drag: could not emit: {error}");
    }
}

fn main() {
    tauri::Builder::default()
        .setup(|app| {
            let app_data_dir = app.path().app_data_dir()?;
            app.manage(AppState::new(app_data_dir));
            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::DragDrop(drag) = event {
                forward_drag_drop(window, drag);
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::app_info,
            commands::pick_folder,
            commands::open_root,
            commands::close_root,
            commands::recents,
            commands::current_root,
            commands::list_children,
            commands::get_icon,
            commands::node_details,
            commands::reveal,
            commands::open_path,
            commands::snapshot,
            commands::plan_ops,
            commands::plan_import,
            commands::next_available_name,
            commands::reveal_trash,
            commands::apply_plan,
            commands::undo,
            commands::journal_tail,
            commands::stop_plan,
        ])
        .run(tauri::generate_context!())
        .expect("failed to run the FoldGraph application");
}
