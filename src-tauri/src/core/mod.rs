//! Pure Rust core shared by the app and, later, the agent adapter.
//!
//! This module must not import `tauri`: scanning, planning, applying, undo,
//! journaling, and filesystem operations stay testable and portable. M1
//! contributes the root registry, one-level scanning, path safety, and the
//! icon cache; M2 adds the operations engine.

pub mod apply;
pub mod errors;
pub mod icons;
pub mod inspect;
pub mod journal;
pub mod names;
pub mod path_safety;
pub mod permissions;
pub mod plan;
pub mod roots;
pub mod scan;
pub mod settings;
pub mod undo;
pub mod watch;

/// Display name of the application.
pub const APP_NAME: &str = "FoldGraph";

/// Application version from Cargo metadata.
pub fn version() -> &'static str {
    env!("CARGO_PKG_VERSION")
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::path::Path;

    #[test]
    fn identity_matches_cargo_metadata() {
        assert_eq!(APP_NAME, "FoldGraph");
        assert_eq!(version(), env!("CARGO_PKG_VERSION"));
        assert!(!version().is_empty());
    }

    #[test]
    fn core_has_no_tauri_imports() {
        let core_dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("src/core");
        let mut checked = 0_usize;
        // Built at runtime so this test's own source does not match.
        let crate_use = ["ta", "uri::"].concat();
        let use_import = ["use ta", "uri"].concat();

        for entry in fs::read_dir(&core_dir).expect("read core directory") {
            let entry = entry.expect("core entry");
            let path = entry.path();
            if path.extension().and_then(|extension| extension.to_str()) != Some("rs") {
                continue;
            }
            checked += 1;

            let contents = fs::read_to_string(&path).expect("read core source");
            for (number, line) in contents.lines().enumerate() {
                // `//` comments may mention Tauri; only code counts.
                let code = line.split("//").next().unwrap_or("");
                assert!(
                    !code.contains(&crate_use) && !code.contains(&use_import),
                    "{}:{} uses tauri outside a comment: {line}",
                    path.display(),
                    number + 1
                );
            }
        }

        assert!(checked >= 5, "expected to scan the core modules");
    }
}
