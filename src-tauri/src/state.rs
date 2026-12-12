//! Application state and the testable service layer behind the commands.
//!
//! The Tauri command functions in `commands.rs` are thin wrappers around these
//! methods so the same open/scan/plan/apply/undo path can be exercised without
//! a window. Nothing here imports `tauri`.

use std::collections::{HashMap, HashSet, VecDeque};
use std::fmt::Display;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

use crate::core::apply::{self, ApplyError, Approval, OpProgress, SystemTrash};
use crate::core::icons::{self, IconCache, IconKey};
use crate::core::inspect::{self, NodeDetails};
use crate::core::journal::{Journal, JournalEntry};
use crate::core::path_safety::{self, RootDir};
use crate::core::permissions::{self, PermissionHint};
use crate::core::plan::{
    self, ApplyResult, ImportItem, ImportMode, Operation, OperationPlan, StoredPlan,
    SystemVolumeProbe,
};
use crate::core::roots::{RootInfo, RootRegistry};
use crate::core::scan::{self, DirListing, GraphSnapshot, DEFAULT_ENTRY_LIMIT};
use crate::core::settings::{RootSettings, SettingsStore};
use crate::core::undo::{self, UndoRecord};
use crate::core::watch::{self, FsSink, WatchManager};
use uuid::Uuid;

/// Maximum number of unconsumed plans kept in memory.
pub const MAX_PLANS: usize = 20;

/// Maximum number of undo batches kept in memory.
pub const MAX_UNDO_RECORDS: usize = 20;

/// Maximum number of OS drop batches kept in memory.
pub const MAX_DROP_BATCHES: usize = 8;

/// Plans in planning order, oldest first.
#[derive(Default)]
struct PlanStore {
    entries: HashMap<String, StoredPlan>,
    order: VecDeque<String>,
}

impl PlanStore {
    fn insert(&mut self, plan: StoredPlan, now: i64) {
        self.purge(now);
        self.order.push_back(plan.plan.plan_id.clone());
        self.entries.insert(plan.plan.plan_id.clone(), plan);
        self.trim();
    }

    /// Put a plan back after a rejected apply; no expiry purge here.
    fn put_back(&mut self, plan: StoredPlan) {
        self.order.push_back(plan.plan.plan_id.clone());
        self.entries.insert(plan.plan.plan_id.clone(), plan);
        self.trim();
    }

    fn take(&mut self, plan_id: &str) -> Option<StoredPlan> {
        self.order.retain(|id| id != plan_id);
        self.entries.remove(plan_id)
    }

    fn purge(&mut self, now: i64) {
        let expired: Vec<String> = self
            .entries
            .iter()
            .filter(|(_, plan)| plan.is_expired(now))
            .map(|(id, _)| id.clone())
            .collect();
        for id in expired {
            self.entries.remove(&id);
        }
        self.order.retain(|id| self.entries.contains_key(id));
    }

    fn trim(&mut self) {
        while self.entries.len() > MAX_PLANS {
            let Some(oldest) = self.order.pop_front() else {
                break;
            };
            self.entries.remove(&oldest);
        }
    }
}

/// Undo batches in creation order, oldest first.
#[derive(Default)]
struct UndoStore {
    entries: HashMap<String, UndoRecord>,
    order: VecDeque<String>,
}

impl UndoStore {
    fn insert(&mut self, record: UndoRecord) {
        if self.entries.contains_key(&record.token) {
            return;
        }
        self.order.push_back(record.token.clone());
        self.entries.insert(record.token.clone(), record);
        while self.entries.len() > MAX_UNDO_RECORDS {
            let Some(oldest) = self.order.pop_front() else {
                break;
            };
            self.entries.remove(&oldest);
        }
    }

    fn remove(&mut self, token: &str) -> Option<UndoRecord> {
        self.order.retain(|id| id != token);
        self.entries.remove(token)
    }
}

/// One OS drag-and-drop batch, indexed by the renderer.
///
/// Batches are capped at [`MAX_DROP_BATCHES`] and are not released eagerly:
/// the renderer may re-plan an import (conflict resolution, then redo), so a
/// batch stays addressable until the arrival-order cap evicts it.
#[derive(Debug, Clone)]
pub struct DropBatch {
    pub paths: Vec<PathBuf>,
    pub created_at: i64,
}

/// Drop batches in arrival order, oldest first.
#[derive(Default)]
struct DropStore {
    entries: HashMap<String, DropBatch>,
    order: VecDeque<String>,
}

impl DropStore {
    fn record(&mut self, paths: Vec<PathBuf>, now: i64) -> String {
        let id = Uuid::new_v4().to_string();
        self.order.push_back(id.clone());
        self.entries.insert(
            id.clone(),
            DropBatch {
                paths,
                created_at: now,
            },
        );
        while self.entries.len() > MAX_DROP_BATCHES {
            let Some(oldest) = self.order.pop_front() else {
                break;
            };
            self.entries.remove(&oldest);
        }
        id
    }

    fn get(&self, id: &str) -> Option<DropBatch> {
        self.entries.get(id).cloned()
    }
}

/// Shared state for FoldGraph commands.
///
/// The registry mutex is held only while roots and recents are updated. Icon
/// extraction, planning, applying, and undo run outside every lock.
pub struct AppState {
    roots: Mutex<RootRegistry>,
    icons: Mutex<IconCache>,
    plans: Mutex<PlanStore>,
    undo_records: Mutex<UndoStore>,
    drops: Mutex<DropStore>,
    journal: Mutex<Journal>,
    settings: Mutex<SettingsStore>,
    stops: Mutex<HashSet<String>>,
    watches: Mutex<WatchManager>,
}

impl AppState {
    /// Load recents from `app_data_dir` and re-attach the last root when it
    /// still exists.
    pub fn new(app_data_dir: impl Into<PathBuf>) -> Self {
        let app_data_dir = app_data_dir.into();
        let settings = SettingsStore::load(&app_data_dir);
        Self {
            roots: Mutex::new(RootRegistry::load(&app_data_dir)),
            icons: Mutex::new(IconCache::new(icons::ICON_CACHE_CAPACITY)),
            plans: Mutex::new(PlanStore::default()),
            undo_records: Mutex::new(UndoStore::default()),
            drops: Mutex::new(DropStore::default()),
            journal: Mutex::new(Journal::new(&app_data_dir)),
            settings: Mutex::new(settings),
            stops: Mutex::new(HashSet::new()),
            watches: Mutex::new(WatchManager::new()),
        }
    }

    /// Open a folder, making it the most recent root.
    pub fn open_root(&self, path: impl AsRef<Path>) -> Result<RootInfo, String> {
        let canonical = path_safety::canonical_directory(path.as_ref())
            .map_err(|error| Self::command_error("open_root", error))?;

        // Snapshot under the lock, write after it is released: filesystem I/O
        // must never run while the registry mutex is held.
        let (info, write) = {
            let mut roots = self.roots();
            let info = roots.open_canonical(canonical);
            (info, roots.recents_write())
        };
        match write {
            Ok(write) => {
                if let Err(error) = write.write() {
                    // Losing recents should not block opening a folder.
                    eprintln!("foldgraph open_root: could not save recents: {error}");
                }
            }
            Err(error) => eprintln!("foldgraph open_root: could not serialize recents: {error}"),
        }
        Ok(info)
    }

    /// Close an open root.
    pub fn close_root(&self, root_id: &str) -> Result<(), String> {
        let write = {
            let mut roots = self.roots();
            roots
                .close(root_id)
                .map_err(|error| Self::command_error("close_root", error))?;
            roots.recents_write()
        };
        // The watch set is independent of the registry lock and never I/O
        // under `roots`; drop it only after the root is gone.
        self.watches().clear(root_id);
        match write {
            Ok(write) => {
                if let Err(error) = write.write() {
                    eprintln!("foldgraph close_root: could not save recents: {error}");
                }
            }
            Err(error) => eprintln!("foldgraph close_root: could not serialize recents: {error}"),
        }
        Ok(())
    }

    /// Recent roots, most recently opened first.
    pub fn recents(&self) -> Vec<RootInfo> {
        self.roots().recents()
    }

    /// The root launch should reopen, or `None` after the user closed it.
    pub fn current_root(&self) -> Option<RootInfo> {
        self.roots().current()
    }

    /// List one directory inside a root.
    pub fn list_children(&self, root_id: &str, dir: &str) -> Result<DirListing, String> {
        let root_path = self.root_path(root_id)?;
        let root = RootDir::new(&root_path)
            .map_err(|error| Self::command_error("list_children", error))?;

        scan::list_children(&root, Path::new(dir), DEFAULT_ENTRY_LIMIT)
            .map_err(|error| Self::command_error("list_children", error))
    }

    /// Replace the watch set for one root with the root plus the eligible
    /// expanded directories. Paths are resolved through the root, symlinks are
    /// skipped, and vanished or unreadable directories are left out instead of
    /// failing the whole update.
    ///
    /// Returns the directories actually watched.
    pub fn watch_dirs(
        &self,
        root_id: &str,
        dirs: &[String],
        sink: FsSink,
    ) -> Result<Vec<PathBuf>, String> {
        let root_path = self.root_path(root_id)?;
        let root =
            RootDir::new(&root_path).map_err(|error| Self::command_error("watch_dirs", error))?;

        let mut wanted = Vec::new();
        let mut seen = HashSet::new();
        let canonical_root = root.canonical().to_path_buf();
        seen.insert(canonical_root.clone());
        wanted.push(canonical_root);

        for raw in dirs {
            if wanted.len() >= watch::MAX_WATCHED_DIRS {
                break;
            }
            let requested = Path::new(raw);
            let leaf = match root.resolve_leaf(requested) {
                Ok(leaf) => leaf,
                Err(error) => {
                    eprintln!("foldgraph watch_dirs: skipping {raw}: {error}");
                    continue;
                }
            };
            match fs::symlink_metadata(&leaf) {
                Ok(metadata) if metadata.file_type().is_symlink() => continue,
                Ok(metadata) if metadata.is_dir() => {}
                Ok(_) => continue,
                Err(error) => {
                    eprintln!("foldgraph watch_dirs: skipping {raw}: {error}");
                    continue;
                }
            }
            let resolved = match root.resolve_existing(requested) {
                Ok(resolved) => resolved,
                Err(error) => {
                    eprintln!("foldgraph watch_dirs: skipping {raw}: {error}");
                    continue;
                }
            };
            if seen.insert(resolved.clone()) {
                wanted.push(resolved);
            }
        }

        let update = self
            .watches()
            .replace(root_id, wanted, sink)
            .map_err(|error| Self::command_error("watch_dirs", error))?;
        for failure in &update.failures {
            eprintln!(
                "foldgraph watch_dirs: could not watch {}: {}",
                failure.path.display(),
                failure.error
            );
        }
        Ok(update.watched)
    }

    /// The macOS TCC hint for a root inside Desktop, Documents, Downloads, or
    /// a removable volume. `None` on other platforms or ordinary folders.
    pub fn permission_hint(&self, root_id: &str) -> Result<Option<PermissionHint>, String> {
        let root_path = self.root_path(root_id)?;
        Ok(permissions::hint_for(&root_path))
    }

    /// The directories currently watched for one root. Used by diagnostics
    /// and tests; the renderer never needs this.
    pub fn watched_dirs(&self, root_id: &str) -> Vec<PathBuf> {
        self.watches().watched(root_id)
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

    /// Inspector facts for one node. The leaf is not followed, so a symlink is
    /// described as a link even when its target is outside the root.
    pub fn node_details(&self, root_id: &str, path: &str) -> Result<NodeDetails, String> {
        let root = self.root_dir(root_id, "node_details")?;
        let target = root
            .resolve_leaf(Path::new(path))
            .map_err(|error| Self::command_error("node_details", error))?;
        inspect::details(&target).map_err(|error| Self::command_error("node_details", error))
    }

    /// Ask the OS to reveal one node in the file manager. The link itself may
    /// be revealed; following it is not required.
    pub fn reveal(&self, root_id: &str, path: &str) -> Result<(), String> {
        let root = self.root_dir(root_id, "reveal")?;
        let target = root
            .resolve_leaf(Path::new(path))
            .map_err(|error| Self::command_error("reveal", error))?;
        opener::reveal(&target).map_err(|error| Self::command_error("reveal", error))
    }

    /// Open one node with the OS default application. The target is resolved
    /// through links and must stay inside the root, so an escaping symlink
    /// cannot be opened through the app.
    pub fn open_path(&self, root_id: &str, path: &str) -> Result<(), String> {
        let root = self.root_dir(root_id, "open_path")?;
        let target = root
            .resolve_existing(Path::new(path))
            .map_err(|error| Self::command_error("open_path", error))?;
        opener::open(&target).map_err(|error| Self::command_error("open_path", error))
    }

    /// Build a depth-capped snapshot for the agent seam.
    pub fn snapshot(&self, root_id: &str, depth: u8) -> Result<GraphSnapshot, String> {
        let root_path = self.root_path(root_id)?;
        let root =
            RootDir::new(&root_path).map_err(|error| Self::command_error("snapshot", error))?;

        scan::snapshot(&root, root_id, depth)
            .map_err(|error| Self::command_error("snapshot", error))
    }

    /// Validate operations and store the resulting plan.
    pub fn plan_ops(&self, root_id: &str, ops: Vec<Operation>) -> Result<OperationPlan, String> {
        let root_path = self.root_path(root_id)?;
        let root =
            RootDir::new(&root_path).map_err(|error| Self::command_error("plan_ops", error))?;
        let now = chrono::Utc::now().timestamp();

        let stored = plan::plan_ops(&root, root_id, ops, now, &SystemVolumeProbe)
            .map_err(|error| Self::command_error("plan_ops", error))?;
        let public = stored.plan.clone();
        self.plans().insert(stored, now);
        Ok(public)
    }

    /// Record an OS drag-and-drop batch and return its id. Only paths the
    /// window received from the OS go in here; the renderer can never add to
    /// a batch.
    pub fn record_drop(&self, paths: Vec<PathBuf>) -> String {
        let mut seen = HashSet::new();
        let unique: Vec<PathBuf> = paths
            .into_iter()
            .filter(|path| seen.insert(path.clone()))
            .collect();
        let now = chrono::Utc::now().timestamp();
        self.drops().record(unique, now)
    }

    /// Plan an import from a recorded drop batch into a directory inside the
    /// open root. The renderer only supplies indices, never paths.
    pub fn plan_import(
        &self,
        root_id: &str,
        drop_id: &str,
        destination_dir: &str,
        mode: &str,
        items: Vec<ImportItem>,
    ) -> Result<OperationPlan, String> {
        let mode =
            ImportMode::parse(mode).map_err(|error| Self::command_error("plan_import", error))?;
        let batch = self.drops().get(drop_id).ok_or_else(|| {
            Self::command_error(
                "plan_import",
                format!("unknown or expired drop batch: {drop_id}"),
            )
        })?;
        let root_path = self.root_path(root_id)?;
        let root =
            RootDir::new(&root_path).map_err(|error| Self::command_error("plan_import", error))?;
        let now = chrono::Utc::now().timestamp();

        let stored = plan::plan_import(
            &root,
            root_id,
            &batch.paths,
            destination_dir,
            mode,
            items,
            now,
            &SystemVolumeProbe,
        )
        .map_err(|error| Self::command_error("plan_import", error))?;
        let public = stored.plan.clone();
        self.plans().insert(stored, now);
        Ok(public)
    }

    /// The first free Keep Both name in one folder.
    pub fn next_available_name(
        &self,
        root_id: &str,
        dir: &str,
        name: &str,
    ) -> Result<String, String> {
        let root = self.root_dir(root_id, "next_available_name")?;
        plan::next_available_name(&root, dir, name)
            .map_err(|error| Self::command_error("next_available_name", error))
    }

    /// Reveal the platform Trash folder so a toast can offer "Reveal".
    pub fn reveal_trash(&self) -> Result<(), String> {
        #[cfg(windows)]
        {
            return opener::open(Path::new("shell:RecycleBinFolder"))
                .map_err(|error| Self::command_error("reveal_trash", error));
        }

        #[cfg(not(windows))]
        {
            let directory = trash_directory().ok_or_else(|| {
                Self::command_error("reveal_trash", "could not locate the Trash folder")
            })?;
            if !directory.is_dir() {
                return Err(Self::command_error(
                    "reveal_trash",
                    format!("the Trash folder is missing: {}", directory.display()),
                ));
            }
            opener::reveal(&directory).map_err(|error| Self::command_error("reveal_trash", error))
        }
    }

    /// Apply a stored plan. Progress is reported after every attempted step.
    pub fn apply_plan<F>(
        &self,
        root_id: &str,
        plan_id: &str,
        approval: &str,
        actor: &str,
        mut progress: F,
    ) -> Result<ApplyResult, String>
    where
        F: FnMut(OpProgress),
    {
        let approval =
            Approval::parse(approval).map_err(|error| Self::command_error("apply_plan", error))?;
        // Resolve the root before the approval gate so an unknown root always
        // reports `unknown root`, never a misleading automation error.
        let root_path = self.root_path(root_id)?;
        let root =
            RootDir::new(&root_path).map_err(|error| Self::command_error("apply_plan", error))?;
        let automation_enabled = self.automation_enabled_for(&root_path);
        if approval == Approval::Automation && !automation_enabled {
            return Err(Self::command_error(
                "apply_plan",
                ApplyError::AutomationDisabled,
            ));
        }

        let stored = self
            .plans()
            .take(plan_id)
            .ok_or_else(|| Self::command_error("apply_plan", format!("unknown plan: {plan_id}")))?;
        if stored.plan.root_id != root_id {
            self.plans().put_back(stored);
            return Err(Self::command_error(
                "apply_plan",
                format!("plan {plan_id} belongs to another root"),
            ));
        }

        let now = chrono::Utc::now().timestamp();
        let trash = SystemTrash;
        let should_stop = || self.stop_requested(plan_id);

        let outcome = apply::apply(
            &root,
            &stored,
            actor,
            approval,
            automation_enabled,
            now,
            &trash,
            &mut progress,
            &should_stop,
        );

        self.stops().remove(plan_id);

        match outcome {
            Ok(outcome) => {
                if let Some(record) = outcome.undo {
                    self.undo_records().insert(record);
                }
                if let Err(error) = self.journal().append_batch(&outcome.journal) {
                    eprintln!("foldgraph apply_plan: could not write journal: {error}");
                }
                Ok(outcome.result)
            }
            Err(error) => {
                self.plans().put_back(stored);
                Err(Self::command_error("apply_plan", error))
            }
        }
    }

    /// Reverse a batch. The token stays valid only while some steps remain.
    pub fn undo(&self, root_id: &str, token: &str) -> Result<(), String> {
        let record = self
            .undo_records()
            .remove(token)
            .ok_or_else(|| Self::command_error("undo", "unknown or already used undo token"))?;

        if record.root_id != root_id {
            self.undo_records().insert(record);
            return Err(Self::command_error(
                "undo",
                "the undo token belongs to another root",
            ));
        }

        let root_path = match self.root_path(root_id) {
            Ok(path) => path,
            Err(error) => {
                self.undo_records().insert(record);
                return Err(error);
            }
        };
        let root = match RootDir::new(&root_path) {
            Ok(root) => root,
            Err(error) => {
                self.undo_records().insert(record);
                return Err(Self::command_error("undo", error));
            }
        };
        let trash = SystemTrash;
        let run = undo::undo(&root, &record, &trash);

        if run.is_success() {
            return Ok(());
        }

        let summary = run
            .failures
            .iter()
            .map(|failure| format!("{}: {}", failure.path, failure.error))
            .collect::<Vec<_>>()
            .join("; ");
        if !run.remaining.is_empty() {
            self.undo_records().insert(UndoRecord {
                token: record.token.clone(),
                root_id: record.root_id.clone(),
                root_path: record.root_path.clone(),
                created_at: record.created_at,
                steps: run.remaining,
            });
        }
        Err(Self::command_error(
            "undo",
            format!(
                "{} step(s) could not be undone: {summary}",
                run.failures.len()
            ),
        ))
    }

    /// Newest-first journal entries.
    pub fn journal_tail(&self, limit: usize) -> Vec<JournalEntry> {
        self.journal().tail(limit)
    }

    /// Ask the running apply for a plan to stop after the current step.
    pub fn stop_plan(&self, plan_id: &str) {
        self.stops().insert(plan_id.to_owned());
    }

    /// Enable or disable automation approval for one root. Default is off and
    /// the choice is persisted by canonical path in `settings.json`.
    pub fn set_automation(&self, root_id: &str, enabled: bool) -> Result<(), String> {
        self.set_root_automation(root_id, enabled)
            .map(|_settings| ())
    }

    /// Change one root's automation opt-in and return the new settings.
    pub fn set_root_automation(
        &self,
        root_id: &str,
        enabled: bool,
    ) -> Result<RootSettings, String> {
        let root_path = self.root_path(root_id)?;

        // Mutate under the lock, then persist outside it: a settings write is
        // filesystem I/O and must never block another command.
        let (previous, write) = {
            let mut settings = self.settings();
            let previous = settings.is_automation_enabled(&root_path);
            settings.set_automation(&root_path, enabled);
            (previous, settings.write_snapshot())
        };

        match write.and_then(|write| write.write()) {
            Ok(()) => Ok(Self::root_settings_for(root_id, &root_path, enabled)),
            Err(error) => {
                // The file is the source of truth after a restart; keep memory
                // consistent with it.
                self.settings().set_automation(&root_path, previous);
                Err(Self::command_error("set_root_automation", error))
            }
        }
    }

    /// Automation and other settings for one open root.
    pub fn root_settings(&self, root_id: &str) -> Result<RootSettings, String> {
        let root_path = self.root_path(root_id)?;
        let enabled = self.automation_enabled_for(&root_path);
        Ok(Self::root_settings_for(root_id, &root_path, enabled))
    }

    pub fn automation_enabled(&self, root_id: &str) -> bool {
        match self.root_path(root_id) {
            Ok(path) => self.automation_enabled_for(&path),
            Err(_) => false,
        }
    }

    fn automation_enabled_for(&self, root_path: &Path) -> bool {
        self.settings().is_automation_enabled(root_path)
    }

    fn root_settings_for(root_id: &str, root_path: &Path, enabled: bool) -> RootSettings {
        RootSettings {
            root_id: root_id.to_owned(),
            path: root_path.to_string_lossy().into_owned(),
            automation_enabled: enabled,
        }
    }

    fn stop_requested(&self, plan_id: &str) -> bool {
        self.stops().contains(plan_id)
    }

    fn root_path(&self, root_id: &str) -> Result<PathBuf, String> {
        self.roots()
            .path(root_id)
            .map_err(|error| Self::command_error("root", error))
    }

    fn root_dir(&self, root_id: &str, context: &str) -> Result<RootDir, String> {
        let root_path = self.root_path(root_id)?;
        RootDir::new(&root_path).map_err(|error| Self::command_error(context, error))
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

    fn plans(&self) -> MutexGuard<'_, PlanStore> {
        self.plans
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn undo_records(&self) -> MutexGuard<'_, UndoStore> {
        self.undo_records
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn drops(&self) -> MutexGuard<'_, DropStore> {
        self.drops
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn journal(&self) -> MutexGuard<'_, Journal> {
        self.journal
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn settings(&self) -> MutexGuard<'_, SettingsStore> {
        self.settings
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn stops(&self) -> MutexGuard<'_, HashSet<String>> {
        self.stops
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn watches(&self) -> MutexGuard<'_, WatchManager> {
        self.watches
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn command_error(context: &str, error: impl Display) -> String {
        eprintln!("foldgraph {context}: {error}");
        format!("{context}: {error}")
    }
}

/// Best-effort platform Trash location for the Reveal action.
#[cfg(not(windows))]
fn trash_directory() -> Option<PathBuf> {
    if cfg!(target_os = "macos") {
        let home = std::env::var_os("HOME")?;
        return Some(PathBuf::from(home).join(".Trash"));
    }

    if let Some(data_home) = std::env::var_os("XDG_DATA_HOME") {
        let candidate = PathBuf::from(data_home).join("Trash");
        if candidate.is_dir() {
            return Some(candidate);
        }
    }
    let home = std::env::var_os("HOME")?;
    Some(PathBuf::from(home).join(".local/share/Trash"))
}
