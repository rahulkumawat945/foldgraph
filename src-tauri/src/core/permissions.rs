//! macOS TCC folder classification and the "Grant Access" hint.
//!
//! Access to Desktop, Documents, Downloads, and removable volumes can be
//! denied by macOS privacy controls. The renderer cannot distinguish that
//! from an ordinary permission error, so the root path is classified here and
//! returned with a Settings pointer. The classifier takes the home directory
//! as an argument so every rule is testable without reading the real HOME.

use std::path::{Path, PathBuf};

use serde::Serialize;

/// macOS Privacy & Security → Files and Folders.
pub const SETTINGS_URL: &str =
    "x-apple.systempreferences:com.apple.preference.security?Privacy_FilesAndFolders";

/// A TCC-protected folder area.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AccessArea {
    Desktop,
    Documents,
    Downloads,
    Volumes,
}

impl AccessArea {
    pub fn key(self) -> &'static str {
        match self {
            Self::Desktop => "desktop",
            Self::Documents => "documents",
            Self::Downloads => "downloads",
            Self::Volumes => "volumes",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Desktop => "Desktop",
            Self::Documents => "Documents",
            Self::Downloads => "Downloads",
            Self::Volumes => "removable volumes",
        }
    }
}

/// The hint returned by the `permission_hint` command.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PermissionHint {
    /// `desktop`, `documents`, `downloads`, or `volumes`.
    pub area: String,
    /// The absolute path the hint is about.
    pub path: String,
    pub message: String,
    /// Whether the renderer can open the Settings pane for the user.
    pub can_open_settings: bool,
}

/// Classify an absolute path against `home` and `/Volumes`.
pub fn classify(path: &Path, home: &Path) -> Option<AccessArea> {
    for (area, name) in [
        (AccessArea::Desktop, "Desktop"),
        (AccessArea::Documents, "Documents"),
        (AccessArea::Downloads, "Downloads"),
    ] {
        let dir = home.join(name);
        if path == dir || path.starts_with(&dir) {
            return Some(area);
        }
    }

    let volumes = Path::new("/Volumes");
    if path == volumes || path.starts_with(volumes) {
        return Some(AccessArea::Volumes);
    }

    None
}

/// Build a hint for a path under an injected home directory.
///
/// This is the testable core; [`hint_for`] decides whether the host is macOS.
pub fn hint_for_home(path: &Path, home: &Path) -> Option<PermissionHint> {
    let area = classify(path, home)?;
    Some(PermissionHint {
        area: area.key().to_owned(),
        path: path.to_string_lossy().into_owned(),
        message: format!(
            "FoldGraph cannot read {} because macOS has not granted access. Open System Settings > Privacy & Security > Files and Folders, enable FoldGraph, then return to this window.",
            area.label()
        ),
        can_open_settings: cfg!(target_os = "macos"),
    })
}

/// Classify the current user's path, on macOS only.
pub fn hint_for(path: &Path) -> Option<PermissionHint> {
    #[cfg(target_os = "macos")]
    {
        let home = std::env::var_os("HOME").map(PathBuf::from)?;
        hint_for_home(path, &home)
    }

    #[cfg(not(target_os = "macos"))]
    {
        let _ = path;
        None
    }
}

/// Open the macOS Files and Folders privacy pane.
pub fn open_settings() -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        opener::open(SETTINGS_URL)
            .map_err(|error| format!("could not open System Settings: {error}"))
    }

    #[cfg(not(target_os = "macos"))]
    {
        Err("opening the privacy settings pane is only supported on macOS".to_owned())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn home() -> PathBuf {
        PathBuf::from("/Users/tester")
    }

    #[test]
    fn classifies_the_three_user_areas_and_their_subfolders() {
        assert_eq!(
            classify(Path::new("/Users/tester/Desktop"), &home()),
            Some(AccessArea::Desktop)
        );
        assert_eq!(
            classify(Path::new("/Users/tester/Desktop/project"), &home()),
            Some(AccessArea::Desktop)
        );
        assert_eq!(
            classify(Path::new("/Users/tester/Documents"), &home()),
            Some(AccessArea::Documents)
        );
        assert_eq!(
            classify(Path::new("/Users/tester/Downloads/folder"), &home()),
            Some(AccessArea::Downloads)
        );
        assert_eq!(
            classify(Path::new("/Volumes/USB"), &home()),
            Some(AccessArea::Volumes)
        );
    }

    #[test]
    fn unrelated_and_similar_prefixes_are_not_classified() {
        assert_eq!(classify(Path::new("/Users/tester"), &home()), None);
        assert_eq!(
            classify(Path::new("/Users/tester/Desktopish"), &home()),
            None
        );
        assert_eq!(classify(Path::new("/Users/other/Desktop"), &home()), None);
        assert_eq!(classify(Path::new("/tmp/foldgraph"), &home()), None);
    }

    #[test]
    fn hints_name_the_area_and_settings_pane() {
        let hint = hint_for_home(Path::new("/Users/tester/Documents/report"), &home())
            .expect("documents hint");
        assert_eq!(hint.area, "documents");
        assert!(hint.message.contains("Documents"));
        assert!(hint.message.contains("System Settings"));
        assert_eq!(hint.path, "/Users/tester/Documents/report");
        assert!(hint_for_home(Path::new("/tmp/foldgraph"), &home()).is_none());
    }

    #[test]
    fn settings_are_macos_only() {
        if cfg!(target_os = "macos") {
            // Do not actually open System Settings from a test; check the
            // URL is the Files and Folders pane instead.
            assert!(SETTINGS_URL.contains("Privacy_FilesAndFolders"));
        } else {
            assert!(open_settings().is_err());
        }
    }
}
