//! FoldGraph library surface.
//!
//! The binary adds the Tauri shell (`commands` + `main`); everything that can
//! be tested or reused without a window lives in `core` and `state`.

pub mod core;
pub mod state;
