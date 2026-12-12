//! Pure Rust core shared by the app and, later, the agent adapter.
//!
//! This module must not import `tauri`: scanning, planning, and filesystem
//! operations stay testable and portable. M1 contributes the root registry,
//! one-level scanning, path safety, and the icon cache; the operation planner
//! lands with M2/M3.

pub mod icons;
pub mod inspect;
pub mod path_safety;
pub mod roots;
pub mod scan;

/// Display name of the application.
pub const APP_NAME: &str = "FoldGraph";

/// Application version from Cargo metadata.
pub fn version() -> &'static str {
    env!("CARGO_PKG_VERSION")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn identity_matches_cargo_metadata() {
        assert_eq!(APP_NAME, "FoldGraph");
        assert_eq!(version(), env!("CARGO_PKG_VERSION"));
        assert!(!version().is_empty());
    }
}
