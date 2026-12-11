//! The Tauri command surface exposed to the renderer.
//!
//! The renderer never receives raw filesystem access: every capability is a
//! named command here. The scaffold exposes app identity for the status bar;
//! scanning, planning, and apply commands join it in M1 and M3.

use serde::Serialize;

use crate::core;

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
        name: core::APP_NAME,
        version: core::version(),
    }
}
