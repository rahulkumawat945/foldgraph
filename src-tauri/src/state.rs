//! Application state and the testable service layer behind the commands.
//!
//! The Tauri command functions in `commands.rs` are thin wrappers around these
//! methods so the same open/list/snapshot path can be exercised without a
//! window. Nothing here imports `tauri`.

use std::fmt::Display;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

use crate::core::icons::{self, IconCache, IconKey};
use crate::core::path_safety::{self, RootDir};
use crate::core::roots::{RootInfo, RootRegistry};
use crate::core::scan::{self, DirListing, GraphSnapshot, DEFAULT_ENTRY_LIMIT};

/// Shared state for FoldGraph commands.
///
/// The registry mutex is held only while roots and recents are updated. Icon
/// extraction and the native folder picker run outside every lock.
pub struct AppState {
    roots: Mutex<RootRegistry>,
    icons: Mutex<IconCache>,
}

impl AppState {
    /// Load recents from `app_data_dir` and re-attach the last root when it
    /// still exists.
    pub fn new(app_data_dir: impl Into<PathBuf>) -> Self {
        let app_data_dir = app_data_dir.into();
        Self {
            roots: Mutex::new(RootRegistry::load(&app_data_dir)),
            icons: Mutex::new(IconCache::new(icons::ICON_CACHE_CAPACITY)),
        }
    }

    /// Open a folder, making it the most recent root.
    pub fn open_root(&self, path: impl AsRef<Path>) -> Result<RootInfo, String> {
        let canonical = path_safety::canonical_directory(path.as_ref())
            .map_err(|error| Self::command_error("open_root", error))?;

        let mut roots = self.roots();
        let info = roots.open_canonical(canonical);
        if let Err(error) = roots.persist() {
            // Losing recents should not block opening a folder.
            eprintln!("foldgraph open_root: could not save recents: {error}");
        }
        Ok(info)
    }

    /// Close an open root.
    pub fn close_root(&self, root_id: &str) -> Result<(), String> {
        self.roots()
            .close(root_id)
            .map_err(|error| Self::command_error("close_root", error))
    }

    /// Recent roots, most recently opened first.
    pub fn recents(&self) -> Vec<RootInfo> {
        self.roots().recents()
    }

    /// List one directory inside a root.
    pub fn list_children(&self, root_id: &str, dir: &str) -> Result<DirListing, String> {
        let root_path = self.root_path(root_id)?;
        let root = RootDir::new(&root_path)
            .map_err(|error| Self::command_error("list_children", error))?;

        scan::list_children(&root, Path::new(dir), DEFAULT_ENTRY_LIMIT)
            .map_err(|error| Self::command_error("list_children", error))
    }

    /// Return a cached or freshly extracted icon as a data URL.
    pub fn get_icon(&self, root_id: &str, path: &str) -> Result<String, String> {
        let root_path = self.root_path(root_id)?;
        let root =
            RootDir::new(&root_path).map_err(|error| Self::command_error("get_icon", error))?;
        let resolved = root
            .resolve_existing(Path::new(path))
            .map_err(|error| Self::command_error("get_icon", error))?;

        let metadata = fs::metadata(&resolved).map_err(|error| {
            Self::command_error(
                "get_icon",
                format!("cannot read {}: {error}", resolved.display()),
            )
        })?;
        let key = IconKey::new(&resolved, &metadata);

        if let Some(cached) = self.icons().get(&key) {
            return Ok(cached);
        }

        let data_url = icons::icon_data_url(&resolved, metadata.is_dir());
        self.icons().insert(key, data_url.clone());
        Ok(data_url)
    }

    /// Build a depth-capped snapshot for the agent seam.
    pub fn snapshot(&self, root_id: &str, depth: u8) -> Result<GraphSnapshot, String> {
        let root_path = self.root_path(root_id)?;
        let root =
            RootDir::new(&root_path).map_err(|error| Self::command_error("snapshot", error))?;

        scan::snapshot(&root, root_id, depth)
            .map_err(|error| Self::command_error("snapshot", error))
    }

    fn root_path(&self, root_id: &str) -> Result<PathBuf, String> {
        self.roots()
            .path(root_id)
            .map_err(|error| Self::command_error("root", error))
    }

    fn roots(&self) -> MutexGuard<'_, RootRegistry> {
        self.roots
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn icons(&self) -> MutexGuard<'_, IconCache> {
        self.icons
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn command_error(context: &str, error: impl Display) -> String {
        eprintln!("foldgraph {context}: {error}");
        format!("{context}: {error}")
    }
}
