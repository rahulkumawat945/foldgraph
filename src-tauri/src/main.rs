//! FoldGraph entry point: builder, managed state, and command registration.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod commands;

use foldgraph::state::AppState;
use tauri::Manager;

fn main() {
    tauri::Builder::default()
        .setup(|app| {
            let app_data_dir = app.path().app_data_dir()?;
            app.manage(AppState::new(app_data_dir));
            Ok(())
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
            commands::apply_plan,
            commands::undo,
            commands::journal_tail,
            commands::stop_plan,
        ])
        .run(tauri::generate_context!())
        .expect("failed to run the FoldGraph application");
}
