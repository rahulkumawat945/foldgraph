//! Root registry and the persisted recents list.
//!
//! The registry maps opaque root ids to canonical paths for the lifetime of
//! the app. Recents (up to 10) and the last root live in
//! `app_data_dir/recents.json`, written by Rust — never `localStorage`.

use std::collections::{HashMap, HashSet};
use std::fmt;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use super::path_safety::{self, PathSafetyError};

/// Maximum number of entries kept in the recents list.
pub const MAX_RECENTS: usize = 10;

/// File name under the app data directory.
pub const RECENTS_FILE: &str = "recents.json";

/// A root as the renderer sees it. The id is stable for a canonical path.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RootInfo {
    pub root_id: String,
    pub path: String,
    pub name: String,
    pub last_opened_at: i64,
}

/// Root registry failures that can be shown to the user.
#[derive(Debug)]
pub enum RootError {
    Path(PathSafetyError),
    UnknownRoot(String),
}

impl fmt::Display for RootError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Path(error) => write!(formatter, "{error}"),
            Self::UnknownRoot(root_id) => write!(formatter, "unknown root: {root_id}"),
        }
    }
}

impl std::error::Error for RootError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::Path(error) => Some(error),
            Self::UnknownRoot(_) => None,
        }
    }
}

impl From<PathSafetyError> for RootError {
    fn from(error: PathSafetyError) -> Self {
        Self::Path(error)
    }
}

#[derive(Debug, Default, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RecentsData {
    #[serde(default)]
    recents: Vec<RootInfo>,
    #[serde(default)]
    last_root: Option<String>,
}

struct RecentsStore {
    file: PathBuf,
    data: RecentsData,
}

/// A snapshot of the recents data ready to be written after the registry lock
/// is released. Writing can block on the filesystem, so the registry never
/// holds its mutex across this.
#[derive(Debug)]
pub struct RecentsWrite {
    file: PathBuf,
    data: RecentsData,
}

impl RecentsWrite {
    /// Write the recents file atomically (temp file + rename).
    pub fn write(self) -> io::Result<()> {
        let bytes = serde_json::to_vec_pretty(&self.data)
            .map_err(|error| io::Error::other(format!("cannot serialize recents: {error}")))?;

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

impl RecentsStore {
    fn load(file: PathBuf) -> Self {
        let data = fs::read(&file)
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default();
        let mut store = Self { file, data };
        store.normalize();
        store
    }

    fn normalize(&mut self) {
        let mut seen = HashSet::new();
        self.data
            .recents
            .retain(|info| seen.insert(info.path.clone()));
        self.data.recents.truncate(MAX_RECENTS);
    }

    fn recents(&self) -> Vec<RootInfo> {
        self.data.recents.clone()
    }

    fn last_root(&self) -> Option<&str> {
        self.data.last_root.as_deref()
    }

    fn record(&mut self, info: RootInfo) {
        self.data.recents.retain(|entry| entry.path != info.path);
        self.data.last_root = Some(info.path.clone());
        self.data.recents.insert(0, info);
        self.data.recents.truncate(MAX_RECENTS);
    }

    fn clear_last_if(&mut self, path: &str) {
        if self.data.last_root.as_deref() == Some(path) {
            self.data.last_root = None;
        }
    }

    fn save(&self) -> io::Result<()> {
        self.write_snapshot()?.write()
    }

    fn write_snapshot(&self) -> io::Result<RecentsWrite> {
        Ok(RecentsWrite {
            file: self.file.clone(),
            data: self.data.clone(),
        })
    }
}

/// The live root registry plus its persisted recents.
pub struct RootRegistry {
    roots: HashMap<String, PathBuf>,
    store: RecentsStore,
}

impl RootRegistry {
    /// Load recents and re-attach the last root when it still exists.
    pub fn load(app_data_dir: &Path) -> Self {
        let store = RecentsStore::load(app_data_dir.join(RECENTS_FILE));
        let mut registry = Self {
            roots: HashMap::new(),
            store,
        };

        if let Some(last_root) = registry.store.last_root().map(str::to_owned) {
            match fs::canonicalize(&last_root) {
                Ok(canonical) if canonical.is_dir() => {
                    let root_id = root_id_for_path(&canonical);
                    registry.roots.insert(root_id, canonical);
                }
                _ => {
                    registry.store.clear_last_if(&last_root);
                    let _ = registry.store.save();
                }
            }
        }

        registry
    }

    /// Canonicalize and open a folder. Pure in-memory; callers take the
    /// recents write via [`Self::recents_write`] and flush it after releasing
    /// their registry lock.
    pub fn open(&mut self, path: &Path) -> Result<RootInfo, RootError> {
        let canonical = path_safety::canonical_directory(path)?;
        Ok(self.open_canonical(canonical))
    }

    /// Open an already-canonical folder. Pure in-memory; callers persist when
    /// they are ready.
    pub fn open_canonical(&mut self, canonical: PathBuf) -> RootInfo {
        let root_id = self.assign_root_id(&canonical);
        let info = RootInfo {
            root_id: root_id.clone(),
            path: display_path(&canonical),
            name: display_name(&canonical),
            last_opened_at: now_seconds(),
        };
        self.roots.insert(root_id, canonical);
        self.store.record(info.clone());
        info
    }

    /// Remove a root from the registry. Its recents entry is kept so the user
    /// can reopen it, but it is no longer the launch root.
    pub fn close(&mut self, root_id: &str) -> Result<(), RootError> {
        match self.roots.remove(root_id) {
            Some(path) => {
                self.store.clear_last_if(&display_path(&path));
                Ok(())
            }
            None => Err(RootError::UnknownRoot(root_id.to_owned())),
        }
    }

    /// Look up an open root's canonical path.
    pub fn path(&self, root_id: &str) -> Result<PathBuf, RootError> {
        self.roots
            .get(root_id)
            .cloned()
            .ok_or_else(|| RootError::UnknownRoot(root_id.to_owned()))
    }

    /// The root that launch should reopen: the persisted last root, but only
    /// while it is attached. A closed root clears the pointer, so quitting
    /// after a close does not reopen it on the next launch.
    pub fn current(&self) -> Option<RootInfo> {
        let last = self.store.last_root()?;
        let (root_id, canonical) = self
            .roots
            .iter()
            .find(|(_, path)| display_path(path) == last)?;
        let last_opened_at = self
            .store
            .recents()
            .into_iter()
            .find(|entry| entry.path == last)
            .map(|entry| entry.last_opened_at)
            .unwrap_or(0);

        Some(RootInfo {
            root_id: root_id.clone(),
            path: display_path(canonical),
            name: display_name(canonical),
            last_opened_at,
        })
    }

    /// Most recently opened first.
    pub fn recents(&self) -> Vec<RootInfo> {
        self.store.recents()
    }

    /// Snapshot the recents file. The returned write must be performed after
    /// the registry lock is released, so filesystem I/O never runs under the
    /// mutex.
    pub fn recents_write(&self) -> io::Result<RecentsWrite> {
        self.store.write_snapshot()
    }

    fn assign_root_id(&self, canonical: &Path) -> String {
        let base = root_id_for_path(canonical);
        match self.roots.get(&base) {
            Some(existing) if existing == canonical => base,
            Some(_) => {
                let mut suffix = 2_u32;
                loop {
                    let candidate = format!("{base}-{suffix}");
                    if !self.roots.contains_key(&candidate) {
                        return candidate;
                    }
                    suffix += 1;
                }
            }
            None => base,
        }
    }
}

/// Stable FNV-1a id for a canonical root path.
pub fn root_id_for_path(path: &Path) -> String {
    let mut hash = 0xcbf2_9ce4_8422_2325_u64;
    for byte in path.to_string_lossy().as_bytes() {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    format!("root-{hash:016x}")
}

fn now_seconds() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_secs().min(i64::MAX as u64) as i64)
        .unwrap_or(0)
}

fn display_path(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

fn display_name(path: &Path) -> String {
    path.file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| display_path(path))
}
