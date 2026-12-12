//! Per-directory filesystem watching with a fixed debounce.
//!
//! One `RecommendedWatcher` is created per open root and told to watch exactly
//! the root plus its expanded directories, non-recursively. Notify callbacks
//! only record `(root, dir, instant)` in a pending map; a small ticker thread
//! coalesces a burst of events for one directory for 250 ms and then calls the
//! sink with `FsChanged`. The sink emits an event; it never lists a directory.
//!
//! `removed` is computed from `dir.is_dir()` at emit time, never assumed from
//! the notify event kind: backends disagree about whether deleting a watched
//! directory reports the directory itself or only its parent.

use std::collections::{BTreeSet, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use notify::{EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use serde::Serialize;

/// A change is held for this long after the last event for the directory.
pub const DEBOUNCE: Duration = Duration::from_millis(250);

/// How often the ticker checks for settled directories.
pub const TICK: Duration = Duration::from_millis(50);

/// Upper bound on watched directories for one root.
pub const MAX_WATCHED_DIRS: usize = 512;

/// One directory that should be re-listed.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FsChanged {
    pub root_id: String,
    pub dir: String,
    pub removed: bool,
}

/// Receives a coalesced change. The renderer bridge maps this to `fs-changed`.
pub type FsSink = Arc<dyn Fn(FsChanged) + Send + Sync + 'static>;

/// One directory that could not be watched.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WatchFailure {
    pub path: PathBuf,
    pub error: String,
}

/// What a `replace` call actually installed.
#[derive(Debug, Default)]
pub struct WatchUpdate {
    pub watched: Vec<PathBuf>,
    pub failures: Vec<WatchFailure>,
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
struct WatchKey {
    root_id: String,
    dir: PathBuf,
}

impl WatchKey {
    fn order(&self, other: &Self) -> std::cmp::Ordering {
        self.root_id
            .cmp(&other.root_id)
            .then_with(|| self.dir.cmp(&other.dir))
    }
}

/// The debounce state, pure and unit-testable.
#[derive(Default)]
struct Debouncer {
    pending: HashMap<WatchKey, Instant>,
}

impl Debouncer {
    fn note(&mut self, key: WatchKey, now: Instant) {
        self.pending.insert(key, now);
    }

    /// Remove and return every key whose last event is at least [`DEBOUNCE`]
    /// old. Keys are ordered for deterministic tests and emits.
    fn take_ready(&mut self, now: Instant) -> Vec<WatchKey> {
        let mut ready = Vec::new();
        self.pending.retain(|key, last| {
            if now.saturating_duration_since(*last) >= DEBOUNCE {
                ready.push(key.clone());
                false
            } else {
                true
            }
        });
        ready.sort_by(WatchKey::order);
        ready
    }

    fn retain_root(&mut self, root_id: &str) {
        self.pending.retain(|key, _| key.root_id != root_id);
    }

    fn clear(&mut self) {
        self.pending.clear();
    }
}

struct Shared {
    pending: Mutex<Debouncer>,
    sinks: Mutex<HashMap<String, FsSink>>,
    stopping: AtomicBool,
}

impl Shared {
    fn pending(&self) -> MutexGuard<'_, Debouncer> {
        self.pending
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn sinks(&self) -> MutexGuard<'_, HashMap<String, FsSink>> {
        self.sinks
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

struct RootWatch {
    /// Dropping the watcher stops the OS watch and its callback thread.
    watcher: RecommendedWatcher,
    /// Shared with the notify callback so it can map an event path (a child or
    /// the watched directory itself) back to its watched directory.
    dirs: Arc<Mutex<HashSet<PathBuf>>>,
    sink: FsSink,
}

impl RootWatch {
    fn dirs(&self) -> MutexGuard<'_, HashSet<PathBuf>> {
        self.dirs
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

/// Owns every root's watcher and the shared debounce thread.
pub struct WatchManager {
    shared: Arc<Shared>,
    roots: HashMap<String, RootWatch>,
    ticker: Option<JoinHandle<()>>,
}

impl Default for WatchManager {
    fn default() -> Self {
        Self::new()
    }
}

impl WatchManager {
    pub fn new() -> Self {
        let shared = Arc::new(Shared {
            pending: Mutex::new(Debouncer::default()),
            sinks: Mutex::new(HashMap::new()),
            stopping: AtomicBool::new(false),
        });
        let ticker = spawn_ticker(&shared);
        Self {
            shared,
            roots: HashMap::new(),
            ticker: Some(ticker),
        }
    }

    /// Make `dirs` the complete watch set for one root.
    ///
    /// The root id must be stable for the lifetime of the open root. Dirs that
    /// vanish or cannot be watched are reported in [`WatchUpdate::failures`]
    /// and left out of the active set; the caller keeps the rest of the set.
    pub fn replace(
        &mut self,
        root_id: &str,
        dirs: impl IntoIterator<Item = PathBuf>,
        sink: FsSink,
    ) -> Result<WatchUpdate, String> {
        let mut update = WatchUpdate::default();
        let mut desired = BTreeSet::new();
        for dir in dirs {
            desired.insert(dir);
        }
        while desired.len() > MAX_WATCHED_DIRS {
            if let Some(last) = desired.pop_last() {
                update.failures.push(WatchFailure {
                    path: last,
                    error: format!("watch limit is {MAX_WATCHED_DIRS} folders"),
                });
            }
        }

        if desired.is_empty() {
            self.clear(root_id);
            return Ok(update);
        }

        if let Some(root) = self.roots.get_mut(root_id) {
            let previous = root.dirs().clone();
            for dir in previous.iter().filter(|dir| !desired.contains(*dir)) {
                if let Err(error) = root.watcher.unwatch(dir) {
                    update.failures.push(WatchFailure {
                        path: dir.clone(),
                        error: error.to_string(),
                    });
                }
            }

            let mut failed = HashSet::new();
            for dir in desired.iter().filter(|dir| !previous.contains(*dir)) {
                if let Err(error) = root.watcher.watch(dir, RecursiveMode::NonRecursive) {
                    failed.insert(dir.clone());
                    update.failures.push(WatchFailure {
                        path: dir.clone(),
                        error: error.to_string(),
                    });
                }
            }

            let active: HashSet<PathBuf> = desired
                .iter()
                .filter(|dir| !failed.contains(*dir) && dir.is_dir())
                .cloned()
                .collect();
            *root.dirs() = active.clone();
            update.watched = active.into_iter().collect();
            update.watched.sort();
            root.sink = Arc::clone(&sink);
            self.shared.sinks().insert(root_id.to_owned(), sink);
            return Ok(update);
        }

        let watched = Arc::new(Mutex::new(HashSet::new()));
        let mut watcher = build_watcher(&self.shared, root_id, &watched)?;

        let mut active = HashSet::new();
        for dir in &desired {
            match watcher.watch(dir, RecursiveMode::NonRecursive) {
                Ok(()) if dir.is_dir() => {
                    active.insert(dir.clone());
                }
                Ok(()) => {
                    let _ = watcher.unwatch(dir);
                    update.failures.push(WatchFailure {
                        path: dir.clone(),
                        error: "the folder is no longer available".to_owned(),
                    });
                }
                Err(error) => update.failures.push(WatchFailure {
                    path: dir.clone(),
                    error: error.to_string(),
                }),
            }
        }

        *watched
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = active.clone();
        update.watched = active.into_iter().collect();
        update.watched.sort();

        self.roots.insert(
            root_id.to_owned(),
            RootWatch {
                watcher,
                dirs: watched,
                sink: Arc::clone(&sink),
            },
        );
        self.shared.sinks().insert(root_id.to_owned(), sink);
        Ok(update)
    }

    /// Drop every watch and pending event for one root.
    pub fn clear(&mut self, root_id: &str) {
        self.roots.remove(root_id);
        self.shared.sinks().remove(root_id);
        self.shared.pending().retain_root(root_id);
    }

    /// The directories currently watched for one root, sorted.
    pub fn watched(&self, root_id: &str) -> Vec<PathBuf> {
        let mut dirs: Vec<PathBuf> = self
            .roots
            .get(root_id)
            .map(|root| root.dirs().iter().cloned().collect())
            .unwrap_or_default();
        dirs.sort();
        dirs
    }
}

impl Drop for WatchManager {
    fn drop(&mut self) {
        self.shared.stopping.store(true, Ordering::SeqCst);
        self.roots.clear();
        self.shared.sinks().clear();
        self.shared.pending().clear();
        if let Some(ticker) = self.ticker.take() {
            let _ = ticker.join();
        }
    }
}

fn build_watcher(
    shared: &Arc<Shared>,
    root_id: &str,
    dirs: &Arc<Mutex<HashSet<PathBuf>>>,
) -> Result<RecommendedWatcher, String> {
    let shared = Arc::clone(shared);
    let root_id = root_id.to_owned();
    let watched = Arc::clone(dirs);

    notify::recommended_watcher(move |result: notify::Result<notify::Event>| {
        let Ok(event) = result else {
            // Backend errors are not actionable per event; the focus rescan
            // is the fallback when the OS stops delivering.
            return;
        };
        if matches!(event.kind, EventKind::Access(_)) {
            return;
        }

        let watched = watched
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if watched.is_empty() {
            return;
        }
        let mut pending = shared.pending();
        let now = Instant::now();

        for path in &event.paths {
            if watched.contains(path) {
                pending.note(
                    WatchKey {
                        root_id: root_id.clone(),
                        dir: path.clone(),
                    },
                    now,
                );
            }
            if let Some(parent) = path.parent() {
                if watched.contains(parent) {
                    pending.note(
                        WatchKey {
                            root_id: root_id.clone(),
                            dir: parent.to_path_buf(),
                        },
                        now,
                    );
                }
            }
        }
    })
    .map_err(|error| format!("could not start the filesystem watcher: {error}"))
}

fn spawn_ticker(shared: &Arc<Shared>) -> JoinHandle<()> {
    let weak = Arc::downgrade(shared);
    thread::Builder::new()
        .name("foldgraph-watch".to_owned())
        .spawn(move || loop {
            thread::sleep(TICK);
            let Some(shared) = weak.upgrade() else {
                break;
            };
            if shared.stopping.load(Ordering::SeqCst) {
                break;
            }

            let ready = shared.pending().take_ready(Instant::now());
            if ready.is_empty() {
                continue;
            }

            // Clone the sinks and release the lock before calling out: a sink
            // emits to the webview and must never hold a manager lock.
            let sinks: HashMap<String, FsSink> = shared.sinks().clone();
            for key in ready {
                if let Some(sink) = sinks.get(&key.root_id) {
                    sink(change_for(&key.root_id, &key.dir));
                }
            }
        })
        .expect("spawn the filesystem watcher ticker")
}

/// Build the event payload. `removed` is always read from the filesystem.
pub fn change_for(root_id: &str, dir: &Path) -> FsChanged {
    FsChanged {
        root_id: root_id.to_owned(),
        dir: dir.to_string_lossy().into_owned(),
        removed: !dir.is_dir(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn key(dir: &str) -> WatchKey {
        WatchKey {
            root_id: "root-1".to_owned(),
            dir: PathBuf::from(dir),
        }
    }

    #[test]
    fn a_burst_of_events_settles_once_after_the_debounce() {
        let start = Instant::now();
        let mut debouncer = Debouncer::default();
        debouncer.note(key("/root/a"), start);
        debouncer.note(key("/root/a"), start + Duration::from_millis(200));
        debouncer.note(key("/root/a"), start + Duration::from_millis(280));

        assert!(debouncer
            .take_ready(start + Duration::from_millis(500))
            .is_empty());
        assert_eq!(
            debouncer.take_ready(start + Duration::from_millis(530)),
            vec![key("/root/a")]
        );
        assert!(debouncer
            .take_ready(start + Duration::from_millis(900))
            .is_empty());
    }

    #[test]
    fn each_directory_debounces_independently() {
        let start = Instant::now();
        let mut debouncer = Debouncer::default();
        debouncer.note(key("/root/a"), start);
        debouncer.note(key("/root/b"), start + Duration::from_millis(150));

        assert_eq!(
            debouncer.take_ready(start + Duration::from_millis(300)),
            vec![key("/root/a")]
        );
        assert_eq!(
            debouncer.take_ready(start + Duration::from_millis(450)),
            vec![key("/root/b")]
        );
    }

    #[test]
    fn clearing_a_root_drops_only_its_pending_changes() {
        let start = Instant::now();
        let mut debouncer = Debouncer::default();
        debouncer.note(key("/root/a"), start);
        debouncer.note(
            WatchKey {
                root_id: "root-2".to_owned(),
                dir: PathBuf::from("/other/a"),
            },
            start,
        );

        debouncer.retain_root("root-1");
        assert_eq!(
            debouncer.take_ready(start + DEBOUNCE),
            vec![WatchKey {
                root_id: "root-2".to_owned(),
                dir: PathBuf::from("/other/a"),
            }]
        );
    }

    #[test]
    fn removed_is_read_from_the_filesystem() {
        let temp = std::env::temp_dir().join(format!(
            "foldgraph-watch-removed-{}-{}",
            std::process::id(),
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(&temp).expect("temp dir");
        let change = change_for("root-1", &temp);
        assert!(!change.removed);
        assert_eq!(change.dir, temp.to_string_lossy());

        std::fs::remove_dir(&temp).expect("remove temp dir");
        assert!(change_for("root-1", &temp).removed);
    }
}
