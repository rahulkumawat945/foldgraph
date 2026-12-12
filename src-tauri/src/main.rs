//! FoldGraph entry point: builder, managed state, and command registration.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod commands;

use foldgraph::state::AppState;
use serde_json::json;
use tauri::{Emitter, Manager};

/// How the window's native drag-drop coordinates reach Rust.
///
/// macOS and GTK report already-logical coordinates (AppKit points / GTK
/// application pixels), while WebView2 on Windows reports physical pixels
/// after `ScreenToClient`. The renderer works in CSS pixels, so the
/// conversion has to happen once, here, not again in JavaScript.
#[derive(Clone, Copy, Debug, PartialEq)]
enum DragUnits {
    /// The native payload is already in CSS pixels.
    Logical,
    /// The native payload is in physical pixels; divide once by this scale.
    #[cfg_attr(not(target_os = "windows"), allow(dead_code))]
    Physical(f64),
}

impl DragUnits {
    /// Convert one native drag position to webview CSS pixels.
    fn css(self, x: f64, y: f64) -> (f64, f64) {
        match self {
            Self::Logical => (x, y),
            Self::Physical(scale) if scale > 0.0 => (x / scale, y / scale),
            Self::Physical(_) => (x, y),
        }
    }
}

/// The units of `tauri::DragDropEvent::position` on this platform.
///
/// wry 0.58 builds the macOS payload from `NSDraggingInfo.draggingLocation`
/// and `NSView.frame`, both in AppKit points (1 point = 1 CSS px in a webview
/// at default zoom), and wraps it in `PhysicalPosition` without scaling.
/// GTK's drag-motion coordinates are application (logical) pixels too.
/// WebView2 uses `ScreenToClient`, which stays in physical pixels.
fn native_drag_units(window: &tauri::Window) -> DragUnits {
    #[cfg(target_os = "windows")]
    {
        return DragUnits::Physical(window.scale_factor().unwrap_or(1.0));
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = window;
        DragUnits::Logical
    }
}

/// Current state of the copy modifier for an OS drag.
///
/// The renderer cannot see key events while another app owns the drag, and
/// Tauri's `DragDropEvent` carries no modifiers, so the window event reads the
/// native keyboard state instead. `None` means this platform has no native
/// read and the renderer's own Alt tracking is the fallback.
fn copy_modifier() -> Option<bool> {
    #[cfg(target_os = "macos")]
    {
        use objc2_app_kit::{NSEvent, NSEventModifierFlags};
        Some(NSEvent::modifierFlags_class().contains(NSEventModifierFlags::Option))
    }
    #[cfg(target_os = "windows")]
    {
        // VK_MENU is the Alt key; GetAsyncKeyState's high bit means "down".
        Some(unsafe { (GetAsyncKeyState(0x12) as u16 & 0x8000) != 0 })
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        None
    }
}

#[cfg(target_os = "windows")]
#[link(name = "user32")]
extern "system" {
    fn GetAsyncKeyState(v_key: i32) -> i16;
}

/// Forward OS drag-and-drop phases to the renderer. The batch is recorded in
/// Rust; the renderer only ever receives an opaque id and, for display, the
/// path strings. Positions are converted to CSS pixels here and `copy` is the
/// native modifier state, so the renderer never has to guess either.
fn forward_drag_drop(window: &tauri::Window, event: &tauri::DragDropEvent) {
    let state = window.state::<AppState>();
    let units = native_drag_units(window);
    let copy = copy_modifier();
    let display_paths = |paths: &[std::path::PathBuf]| -> Vec<String> {
        paths
            .iter()
            .map(|path| path.to_string_lossy().into_owned())
            .collect()
    };
    let payload = match event {
        tauri::DragDropEvent::Enter { paths, position } => {
            let drop_id = state.record_drop(paths.clone());
            let (x, y) = units.css(position.x, position.y);
            eprintln!(
                "foldgraph external-drag: enter at ({x:.0},{y:.0}) css copy={copy:?} items={}",
                paths.len()
            );
            json!({
                "phase": "enter",
                "dropId": drop_id,
                "paths": display_paths(paths),
                "position": { "x": x, "y": y },
                "copy": copy,
            })
        }
        tauri::DragDropEvent::Over { position } => {
            let (x, y) = units.css(position.x, position.y);
            json!({
                "phase": "over",
                "dropId": null,
                "paths": [],
                "position": { "x": x, "y": y },
                "copy": copy,
            })
        }
        tauri::DragDropEvent::Drop { paths, position } => {
            let drop_id = state.record_drop(paths.clone());
            let (x, y) = units.css(position.x, position.y);
            eprintln!(
                "foldgraph external-drag: drop at ({x:.0},{y:.0}) css copy={copy:?} items={}",
                paths.len()
            );
            json!({
                "phase": "drop",
                "dropId": drop_id,
                "paths": display_paths(paths),
                "position": { "x": x, "y": y },
                "copy": copy,
            })
        }
        tauri::DragDropEvent::Leave => json!({
            "phase": "leave",
            "dropId": null,
            "paths": [],
            "position": null,
            "copy": copy,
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
            commands::watch_dirs,
            commands::permission_hint,
            commands::open_privacy_settings,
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
            commands::root_settings,
            commands::set_root_automation,
            commands::stop_plan,
        ])
        .run(tauri::generate_context!())
        .expect("failed to run the FoldGraph application");
}

#[cfg(test)]
mod tests {
    use super::DragUnits;

    #[test]
    fn logical_positions_are_not_scaled() {
        assert_eq!(DragUnits::Logical.css(612.0, 318.0), (612.0, 318.0));
    }

    #[test]
    fn physical_positions_are_scaled_once() {
        assert_eq!(DragUnits::Physical(2.0).css(1224.0, 636.0), (612.0, 318.0));
    }

    #[test]
    fn a_bad_scale_never_divides_by_zero() {
        assert_eq!(DragUnits::Physical(0.0).css(10.0, 20.0), (10.0, 20.0));
    }
}
