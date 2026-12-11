//! Pure Rust core shared by the app and, later, the agent adapter.
//!
//! This module must not import `tauri`: scanning, planning, and filesystem
//! operations stay testable and portable. Scanning lands with M1, the
//! operation planner with M2/M3. For now the core only publishes the app's
//! identity so the shell has one source of truth.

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
