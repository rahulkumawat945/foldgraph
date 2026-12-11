//! Application state managed by Tauri.
//!
//! The root registry, plan store, icon cache, and watcher map described in the
//! brief land with the milestones that need them. The scaffold registers the
//! state object now so commands can grow without touching the builder.

/// Shared state for FoldGraph commands.
#[derive(Default)]
pub struct AppState {}
