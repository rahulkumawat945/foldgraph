//! Persisted user settings.
//!
//! Automation approval is the only setting so far. It is stored in
//! `app_data_dir/settings.json`, keyed by canonical root path rather than the
//! transient root id, and defaults to off: a missing, empty, or corrupt file
//! reads as "no root has automation enabled".

use std::collections::BTreeSet;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

/// File name under the app data directory.
pub const SETTINGS_FILE: &str = "settings.json";

/// The on-disk settings document.
///
/// Every field has a serde default so a file written by an older or newer
/// version still loads; a future settings ticket can add preferences without
/// breaking this file.
#[derive(Debug, Default, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingsData {
    #[serde(default)]
    pub automation_roots: Vec<String>,
}

/// One root's settings as the renderer sees them.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RootSettings {
    pub root_id: String,
    pub path: String,
    pub automation_enabled: bool,
}

/// A snapshot of the settings ready to be written after the settings lock is
/// released. Writing can block on the filesystem, so the store never holds its
/// mutex across this.
#[derive(Debug)]
pub struct SettingsWrite {
    file: PathBuf,
    data: SettingsData,
}

impl SettingsWrite {
    /// Write the settings file atomically (temp file + rename).
    pub fn write(self) -> io::Result<()> {
        let bytes = serde_json::to_vec_pretty(&self.data)
            .map_err(|error| io::Error::other(format!("cannot serialize settings: {error}")))?;

        if let Some(parent) = self.file.parent() {
            fs::create_dir_all(parent)?;
        }

        let temporary = self.file.with_extension("json.tmp");
        fs::write(&temporary, bytes)?;

        #[cfg(windows)]
        {
            // `rename` does not replace an existing file on Windows.
            let _ = fs::remove_file(&self.file);
        }

        fs::rename(&temporary, &self.file)
    }
}

/// The in-memory settings plus their persistence target.
pub struct SettingsStore {
    file: PathBuf,
    data: SettingsData,
    roots: BTreeSet<String>,
}

impl SettingsStore {
    /// Load settings, treating a missing or unreadable file as the defaults.
    pub fn load(app_data_dir: &Path) -> Self {
        let file = app_data_dir.join(SETTINGS_FILE);
        let data = fs::read(&file)
            .ok()
            .and_then(|bytes| serde_json::from_slice::<SettingsData>(&bytes).ok())
            .unwrap_or_default();
        let roots = data
            .automation_roots
            .iter()
            .map(|path| canonical_key(Path::new(path)))
            .collect();
        Self { file, data, roots }
    }

    /// Canonical-path keys of the roots with automation enabled.
    pub fn automation_roots(&self) -> Vec<String> {
        self.roots.iter().cloned().collect()
    }

    /// Automation is off for every root until the user enables it explicitly.
    pub fn is_automation_enabled(&self, root: &Path) -> bool {
        self.roots.contains(&canonical_key(root))
    }

    /// Set one root's automation opt-in in memory. Call [`Self::write_snapshot`]
    /// to persist it after the settings lock is released.
    pub fn set_automation(&mut self, root: &Path, enabled: bool) {
        let key = canonical_key(root);
        if enabled {
            self.roots.insert(key);
        } else {
            self.roots.remove(&key);
        }
        self.data.automation_roots = self.roots.iter().cloned().collect();
    }

    /// Snapshot the settings file. The returned write must be performed after
    /// the settings lock is released, so filesystem I/O never runs under the
    /// mutex.
    pub fn write_snapshot(&self) -> io::Result<SettingsWrite> {
        Ok(SettingsWrite {
            file: self.file.clone(),
            data: self.data.clone(),
        })
    }
}

/// Key roots by canonical path: a root id can take a `-2` suffix when two
/// paths collide, so it is not a stable settings key.
fn canonical_key(path: &Path) -> String {
    fs::canonicalize(path)
        .unwrap_or_else(|_| path.to_path_buf())
        .to_string_lossy()
        .into_owned()
}
