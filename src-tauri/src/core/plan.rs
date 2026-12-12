//! Operation model and plan building.
//!
//! A plan resolves every operation against an open root, validates names,
//! detects conflicts, fingerprints the affected directories, and expires after
//! five minutes. Applying a plan revalidates all of that first; this module
//! only builds and describes the plan.
//!
//! Everything here is Tauri-free so the rules can be exercised on temp trees.

use std::collections::HashSet;
use std::fmt;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use uuid::Uuid;

use super::errors::describe_io;
use super::names::{self, Platform};
use super::path_safety::{PathSafetyError, RootDir};

/// How long a plan stays valid.
pub const PLAN_TTL_SECONDS: i64 = 300;

/// One user/agent operation. Paths are whatever the caller sent; a plan
/// normalizes them to absolute paths.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Operation {
    #[serde(rename_all = "camelCase")]
    Move {
        source: String,
        destination_dir: String,
        /// Optional destination leaf name; defaults to the source name.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        destination_name: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    Copy {
        source: String,
        destination_dir: String,
        /// Optional destination leaf name; defaults to the source name.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        destination_name: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    Rename { path: String, new_name: String },
    #[serde(rename_all = "camelCase")]
    Mkdir { parent_dir: String, name: String },
    #[serde(rename_all = "camelCase")]
    Trash { path: String },
}

impl Operation {
    /// Stable lowercase name used in progress events and the journal.
    pub fn kind(&self) -> &'static str {
        match self {
            Self::Move { .. } => "move",
            Self::Copy { .. } => "copy",
            Self::Rename { .. } => "rename",
            Self::Mkdir { .. } => "mkdir",
            Self::Trash { .. } => "trash",
        }
    }

    /// The path the operation names first (empty for `mkdir`).
    pub fn source_text(&self) -> Option<&str> {
        match self {
            Self::Move { source, .. } | Self::Copy { source, .. } => Some(source),
            Self::Rename { path, .. } | Self::Trash { path } => Some(path),
            Self::Mkdir { .. } => None,
        }
    }
}

/// A conflict on one planned step.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Conflict {
    /// The destination already exists.
    Exists,
    /// The rename changes only the case of the name.
    CaseOnly,
    /// The move crosses a volume boundary.
    CrossVolume,
    /// The name is not legal on this platform.
    InvalidName,
}

impl Conflict {
    fn priority(self) -> u8 {
        match self {
            Self::InvalidName => 4,
            Self::Exists => 3,
            Self::CaseOnly => 2,
            Self::CrossVolume => 1,
        }
    }

    pub fn is_blocking(self) -> bool {
        matches!(self, Self::Exists | Self::InvalidName)
    }
}

fn merge_conflict(current: Option<Conflict>, next: Conflict) -> Option<Conflict> {
    match current {
        Some(existing) if existing.priority() >= next.priority() => Some(existing),
        _ => Some(next),
    }
}

/// One planned step as the renderer/agent sees it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlannedStep {
    pub operation: Operation,
    /// Absolute resolved source path, empty for `mkdir`.
    pub source: String,
    /// Absolute resolved destination path, empty for `trash`.
    pub destination: String,
    pub conflict: Option<Conflict>,
    pub warning: Option<String>,
    /// Size of the source when it is a regular file; `None` for folders,
    /// links, and operations without a source. Lets the Plan Sheet and an
    /// adapter show bytes without a second read path.
    #[serde(default)]
    pub source_bytes: Option<u64>,
    /// True when the source was recorded from an OS drop and may live outside
    /// the open root. Apply/undo validate it without root containment.
    #[serde(default)]
    pub external_source: bool,
    /// Index into the recorded drop batch for an external step.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub external_index: Option<u32>,
}

/// The plan returned by `plan_ops`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OperationPlan {
    pub plan_id: String,
    pub root_id: String,
    pub steps: Vec<PlannedStep>,
    pub warnings: Vec<String>,
    pub created_at: i64,
    pub expires_at: i64,
}

/// One per-item failure.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StepError {
    /// 0-based index into the plan's steps.
    pub index: u32,
    pub source: String,
    pub destination: String,
    pub error: String,
}

/// Result of applying a plan.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApplyResult {
    pub completed: u32,
    pub failed: u32,
    pub undo_token: Option<String>,
    pub errors: Vec<StepError>,
}

/// A plan problem that rejects the whole plan.
#[derive(Debug)]
pub enum PlanError {
    /// No operations were supplied.
    Empty,
    Path(PathSafetyError),
    Io {
        path: PathBuf,
        source: io::Error,
    },
    InvalidOperation(String),
    FolderIntoItself {
        source: PathBuf,
        destination: PathBuf,
    },
}

impl fmt::Display for PlanError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Empty => write!(formatter, "add at least one operation"),
            Self::Path(error) => write!(formatter, "{error}"),
            Self::Io { path, source } => {
                formatter.write_str(&describe_io("cannot read", path, source))
            }
            Self::InvalidOperation(message) => formatter.write_str(message),
            Self::FolderIntoItself {
                source,
                destination,
            } => write!(
                formatter,
                "a folder cannot be moved into itself: {} → {}",
                source.display(),
                destination.display()
            ),
        }
    }
}

impl std::error::Error for PlanError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::Path(error) => Some(error),
            Self::Io { source, .. } => Some(source),
            _ => None,
        }
    }
}

impl From<PathSafetyError> for PlanError {
    fn from(error: PathSafetyError) -> Self {
        Self::Path(error)
    }
}

/// How a step will be executed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Strategy {
    Move { cross_volume: bool },
    Copy,
    Rename { case_only: bool },
    Mkdir,
    Trash,
}

/// Internal normalized step used by apply/undo. Not serialized.
#[derive(Debug, Clone)]
pub struct PlanStep {
    pub operation: Operation,
    pub source: PathBuf,
    pub destination: PathBuf,
    pub strategy: Strategy,
    pub conflict: Option<Conflict>,
    pub warning: Option<String>,
    /// External steps were planned from an OS drop batch; their source may be
    /// outside the root and is validated by canonical parent + leaf.
    pub external: bool,
    /// Recorded drop-batch index for an external step.
    pub external_index: Option<u32>,
}

impl PlanStep {
    /// The conflict blocks apply until the caller re-plans.
    pub fn is_blocked(&self) -> bool {
        self.conflict.map(Conflict::is_blocking).unwrap_or(false)
    }
}

/// A plan plus the resolved steps and tree fingerprints apply needs.
#[derive(Debug)]
pub struct StoredPlan {
    pub plan: OperationPlan,
    pub root_path: PathBuf,
    pub steps: Vec<PlanStep>,
    pub fingerprints: Vec<DirFingerprint>,
}

impl StoredPlan {
    pub fn is_expired(&self, now: i64) -> bool {
        now >= self.plan.expires_at
    }

    /// True when every affected directory is unchanged since planning.
    pub fn tree_matches(&self) -> bool {
        self.fingerprints.iter().all(|expected| {
            fingerprint(&expected.dir)
                .map(|current| current == *expected)
                .unwrap_or(false)
        })
    }
}

/// A volume probe, injectable so the cross-volume strategy is testable.
pub trait VolumeProbe {
    fn is_cross_volume(&self, source: &Path, destination_dir: &Path) -> bool;
}

impl<F> VolumeProbe for F
where
    F: Fn(&Path, &Path) -> bool,
{
    fn is_cross_volume(&self, source: &Path, destination_dir: &Path) -> bool {
        self(source, destination_dir)
    }
}

/// Production probe: compare device ids on Unix and volume roots on Windows.
#[derive(Debug, Clone, Copy, Default)]
pub struct SystemVolumeProbe;

impl VolumeProbe for SystemVolumeProbe {
    fn is_cross_volume(&self, source: &Path, destination_dir: &Path) -> bool {
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;

            match (fs::symlink_metadata(source), fs::metadata(destination_dir)) {
                (Ok(source), Ok(destination)) => source.dev() != destination.dev(),
                _ => false,
            }
        }

        #[cfg(windows)]
        {
            volume_root(source) != volume_root(destination_dir)
        }

        #[cfg(not(any(unix, windows)))]
        {
            let _ = (source, destination_dir);
            false
        }
    }
}

#[cfg(windows)]
fn volume_root(path: &Path) -> Option<std::ffi::OsString> {
    use std::path::Component;

    let mut components = path.components();
    match components.next() {
        Some(Component::Prefix(prefix)) => Some(prefix.as_os_str().to_os_string()),
        _ => None,
    }
}

/// One entry in a directory fingerprint.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EntryFingerprint {
    pub name: String,
    pub kind: u8,
    pub size: u64,
    pub modified: Option<i128>,
}

/// A directory's sorted entry names, kinds, sizes, and mtimes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DirFingerprint {
    pub dir: PathBuf,
    pub entries: Vec<EntryFingerprint>,
}

/// Build one directory's fingerprint. Fails when the directory cannot be read.
pub fn fingerprint(dir: &Path) -> io::Result<DirFingerprint> {
    let mut entries = Vec::new();
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        let metadata = entry.metadata()?;
        let file_type = entry.file_type()?;
        let kind = if file_type.is_symlink() {
            2
        } else if file_type.is_dir() {
            0
        } else if file_type.is_file() {
            1
        } else {
            3
        };
        entries.push(EntryFingerprint {
            name: entry.file_name().to_string_lossy().into_owned(),
            kind,
            size: if file_type.is_file() {
                metadata.len()
            } else {
                0
            },
            modified: metadata
                .modified()
                .ok()
                .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|duration| duration.as_nanos() as i128),
        });
    }
    entries.sort_by(|left, right| left.name.cmp(&right.name));
    Ok(DirFingerprint {
        dir: dir.to_path_buf(),
        entries,
    })
}

/// Build a plan for `ops` inside `root`.
pub fn plan_ops(
    root: &RootDir,
    root_id: &str,
    ops: Vec<Operation>,
    now: i64,
    probe: &dyn VolumeProbe,
) -> Result<StoredPlan, PlanError> {
    plan_ops_with(root, root_id, ops, now, probe, Platform::current())
}

/// Like [`plan_ops`], with an explicit platform so every rule set is testable.
pub fn plan_ops_with(
    root: &RootDir,
    root_id: &str,
    ops: Vec<Operation>,
    now: i64,
    probe: &dyn VolumeProbe,
    platform: Platform,
) -> Result<StoredPlan, PlanError> {
    if ops.is_empty() {
        return Err(PlanError::Empty);
    }

    let mut steps = Vec::with_capacity(ops.len());
    let mut warnings = Vec::new();
    let mut seen_sources: HashSet<PathBuf> = HashSet::new();
    let mut seen_copies: HashSet<(PathBuf, PathBuf)> = HashSet::new();
    let mut seen_mkdirs: HashSet<PathBuf> = HashSet::new();
    let mut planned_destinations: HashSet<PathBuf> = HashSet::new();

    for operation in ops {
        let step = normalize(root, operation, probe, platform)?;

        // Deduplicate operations that would touch the same thing twice. The
        // first one wins and the plan carries a warning.
        let duplicate = match &step.strategy {
            Strategy::Move { .. } | Strategy::Rename { .. } | Strategy::Trash => {
                !seen_sources.insert(step.source.clone())
            }
            Strategy::Copy => !seen_copies.insert((step.source.clone(), step.destination.clone())),
            Strategy::Mkdir => !seen_mkdirs.insert(step.destination.clone()),
        };
        if duplicate {
            warnings.push(format!(
                "duplicate operation skipped: {}",
                step.display_path()
            ));
            continue;
        }

        let mut step = step;

        // Two different operations cannot land on the same path.
        if matches!(
            step.strategy,
            Strategy::Move { .. } | Strategy::Copy | Strategy::Rename { .. } | Strategy::Mkdir
        ) && !step.destination.as_os_str().is_empty()
            && !planned_destinations.insert(step.destination.clone())
        {
            step.conflict = merge_conflict(step.conflict, Conflict::Exists);
            step.warning = Some("another step in this plan already targets this path".to_owned());
        }

        if (matches!(step.strategy, Strategy::Copy)
            || matches!(step.strategy, Strategy::Move { .. }))
            && is_real_directory(&step.source)
            && step.destination.starts_with(&step.source)
        {
            return Err(PlanError::FolderIntoItself {
                source: step.source.clone(),
                destination: step.destination.clone(),
            });
        }

        steps.push(step);
    }

    if steps.is_empty() {
        return Err(PlanError::Empty);
    }

    let mut affected: Vec<PathBuf> = steps
        .iter()
        .flat_map(|step| step.affected_dirs())
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    affected.sort();

    let mut fingerprints = Vec::with_capacity(affected.len());
    for dir in affected {
        fingerprints.push(fingerprint(&dir).map_err(|source| PlanError::Io {
            path: dir.clone(),
            source,
        })?);
    }

    let planned_steps = steps
        .iter()
        .map(|step| PlannedStep {
            operation: step.operation.clone(),
            source: display(&step.source),
            destination: display(&step.destination),
            conflict: step.conflict,
            warning: step.warning.clone(),
            source_bytes: source_bytes(&step.source),
            external_source: step.external,
            external_index: step.external_index,
        })
        .collect();

    let plan = OperationPlan {
        plan_id: Uuid::new_v4().to_string(),
        root_id: root_id.to_owned(),
        steps: planned_steps,
        warnings,
        created_at: now,
        expires_at: now.saturating_add(PLAN_TTL_SECONDS),
    };

    Ok(StoredPlan {
        plan,
        root_path: root.canonical().to_path_buf(),
        steps,
        fingerprints,
    })
}

/// Resolve the destination leaf name for a move/copy.
fn destination_leaf(destination_name: Option<&str>, source: &Path) -> Result<String, PlanError> {
    match destination_name {
        Some(name) if !name.is_empty() => Ok(name.to_owned()),
        _ => source_name(source),
    }
}

/// How an OS drop batch is transferred into the root.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ImportMode {
    Move,
    Copy,
}

impl ImportMode {
    pub fn parse(value: &str) -> Result<Self, String> {
        match value {
            "move" => Ok(Self::Move),
            "copy" => Ok(Self::Copy),
            other => Err(format!(
                "unknown import mode `{other}`; expected `move` or `copy`"
            )),
        }
    }
}

/// One item from a recorded OS drop batch.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportItem {
    /// Index into the recorded batch. The renderer can never name a path.
    pub index: u32,
    /// Keep Both sends the conflict-resolved leaf name here.
    #[serde(default)]
    pub destination_name: Option<String>,
}

/// Plan moving or copying an OS drop batch into a directory inside `root`.
///
/// Only indices present in the recorded batch are accepted; the recorded
/// absolute paths are used verbatim. Duplicate indices and items already in
/// the destination are skipped with a warning.
#[allow(clippy::too_many_arguments)]
pub fn plan_import(
    root: &RootDir,
    root_id: &str,
    drop_paths: &[PathBuf],
    destination_dir: &str,
    mode: ImportMode,
    items: Vec<ImportItem>,
    now: i64,
    probe: &dyn VolumeProbe,
) -> Result<StoredPlan, PlanError> {
    plan_import_with(
        root,
        root_id,
        drop_paths,
        destination_dir,
        mode,
        items,
        now,
        probe,
        Platform::current(),
    )
}

/// Like [`plan_import`], with an explicit platform so rules stay testable.
#[allow(clippy::too_many_arguments)]
pub fn plan_import_with(
    root: &RootDir,
    root_id: &str,
    drop_paths: &[PathBuf],
    destination_dir: &str,
    mode: ImportMode,
    items: Vec<ImportItem>,
    now: i64,
    probe: &dyn VolumeProbe,
    platform: Platform,
) -> Result<StoredPlan, PlanError> {
    if items.is_empty() {
        return Err(PlanError::Empty);
    }

    let destination_dir = existing_directory(root, destination_dir)?;
    let mut steps = Vec::with_capacity(items.len());
    let mut warnings = Vec::new();
    let mut seen_sources: HashSet<PathBuf> = HashSet::new();
    let mut seen_destinations: HashSet<PathBuf> = HashSet::new();

    for item in items {
        let recorded = drop_paths.get(item.index as usize).ok_or_else(|| {
            PlanError::InvalidOperation(format!(
                "drop index {} is outside the recorded batch",
                item.index
            ))
        })?;
        let source = super::path_safety::resolve_external_leaf(recorded)?;
        match fs::symlink_metadata(&source) {
            Ok(_) => {}
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                warnings.push(format!("dropped item disappeared: {}", source.display()));
                continue;
            }
            Err(error) => {
                return Err(PlanError::Io {
                    path: source,
                    source: error,
                })
            }
        }

        if mode == ImportMode::Move && source.parent() == Some(destination_dir.as_path()) {
            warnings.push(format!("already in this folder: {}", source.display()));
            continue;
        }

        if !seen_sources.insert(source.clone()) {
            warnings.push(format!("duplicate drop ignored: {}", source.display()));
            continue;
        }

        let name = destination_leaf(item.destination_name.as_deref(), &source)?;
        let destination = destination_dir.join(&name);
        if !seen_destinations.insert(destination.clone()) {
            warnings.push(format!(
                "another dropped item already targets {}",
                destination.display()
            ));
            continue;
        }

        let mut step = PlanStep {
            operation: match mode {
                ImportMode::Move => Operation::Move {
                    source: display(&source),
                    destination_dir: display(&destination_dir),
                    destination_name: item.destination_name.clone(),
                },
                ImportMode::Copy => Operation::Copy {
                    source: display(&source),
                    destination_dir: display(&destination_dir),
                    destination_name: item.destination_name.clone(),
                },
            },
            source,
            destination,
            strategy: match mode {
                ImportMode::Move => Strategy::Move {
                    cross_volume: false,
                },
                ImportMode::Copy => Strategy::Copy,
            },
            conflict: None,
            warning: None,
            external: true,
            external_index: Some(item.index),
        };

        let check = names::validate_name(&name, platform);
        apply_name_check(&mut step, check);
        if !step.is_blocked() {
            if let Some(conflict) = destination_conflict(&step, platform)? {
                step.conflict = merge_conflict(step.conflict, conflict);
            }
        }

        if matches!(step.strategy, Strategy::Move { .. })
            && is_real_directory(&step.source)
            && step.destination.starts_with(&step.source)
        {
            return Err(PlanError::FolderIntoItself {
                source: step.source.clone(),
                destination: step.destination.clone(),
            });
        }

        if mode == ImportMode::Move && !step.is_blocked() {
            let cross_volume = probe.is_cross_volume(&step.source, &destination_dir);
            if cross_volume {
                step.strategy = Strategy::Move { cross_volume: true };
                step.conflict = merge_conflict(step.conflict, Conflict::CrossVolume);
                step.warning = Some(
                    "moves across volumes by copying, verifying, then trashing the source"
                        .to_owned(),
                );
            }
        }

        steps.push(step);
    }

    if steps.is_empty() {
        return Err(PlanError::Empty);
    }

    let mut affected: Vec<PathBuf> = steps
        .iter()
        .flat_map(|step| step.affected_dirs())
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    affected.sort();

    let mut fingerprints = Vec::with_capacity(affected.len());
    for dir in affected {
        fingerprints.push(fingerprint(&dir).map_err(|source| PlanError::Io {
            path: dir.clone(),
            source,
        })?);
    }

    let planned_steps = steps
        .iter()
        .map(|step| PlannedStep {
            operation: step.operation.clone(),
            source: display(&step.source),
            destination: display(&step.destination),
            conflict: step.conflict,
            warning: step.warning.clone(),
            source_bytes: source_bytes(&step.source),
            external_source: true,
            external_index: step.external_index,
        })
        .collect();

    let plan = OperationPlan {
        plan_id: Uuid::new_v4().to_string(),
        root_id: root_id.to_owned(),
        steps: planned_steps,
        warnings,
        created_at: now,
        expires_at: now.saturating_add(PLAN_TTL_SECONDS),
    };

    Ok(StoredPlan {
        plan,
        root_path: root.canonical().to_path_buf(),
        steps,
        fingerprints,
    })
}

/// The first free `name 2.ext` / `name 2` in `dir` for the host platform.
pub fn next_available_name(root: &RootDir, dir_raw: &str, name: &str) -> Result<String, PlanError> {
    next_available_name_with(root, dir_raw, name, Platform::current())
}

/// Like [`next_available_name`], with explicit case rules so Linux Keep Both
/// can use exact names while macOS/Windows avoid case-insensitive collisions.
pub fn next_available_name_with(
    root: &RootDir,
    dir_raw: &str,
    name: &str,
    platform: Platform,
) -> Result<String, PlanError> {
    let dir = existing_directory(root, dir_raw)?;
    let used = directory_names(&dir)?;
    Ok(first_available_name(name, &used, platform))
}

/// Pure helper behind [`next_available_name`].
pub fn first_available_name(name: &str, used: &[String], platform: Platform) -> String {
    if !names_taken(name, used, platform) {
        return name.to_owned();
    }

    let (stem, extension) = split_extension(name);
    for counter in 2..10_000_u32 {
        let candidate = format!("{stem} {counter}{extension}");
        if !names_taken(&candidate, used, platform) {
            return candidate;
        }
    }
    format!("{stem} {}{extension}", Uuid::new_v4().simple())
}

fn names_taken(candidate: &str, used: &[String], platform: Platform) -> bool {
    if platform.is_case_insensitive() {
        let target = candidate.to_lowercase();
        used.iter().any(|name| name.to_lowercase() == target)
    } else {
        used.iter().any(|name| name == candidate)
    }
}

/// Split a name into the part before the extension, keeping dotfiles whole.
fn split_extension(name: &str) -> (String, String) {
    match name.rfind('.') {
        Some(index) if index > 0 => (name[..index].to_owned(), name[index..].to_owned()),
        _ => (name.to_owned(), String::new()),
    }
}

fn directory_names(dir: &Path) -> Result<Vec<String>, PlanError> {
    let mut names = Vec::new();
    for entry in fs::read_dir(dir).map_err(|source| PlanError::Io {
        path: dir.to_path_buf(),
        source,
    })? {
        let entry = entry.map_err(|source| PlanError::Io {
            path: dir.to_path_buf(),
            source,
        })?;
        names.push(entry.file_name().to_string_lossy().into_owned());
    }
    Ok(names)
}

impl PlanStep {
    fn display_path(&self) -> String {
        if !self.source.as_os_str().is_empty() {
            display(&self.source)
        } else {
            display(&self.destination)
        }
    }

    fn affected_dirs(&self) -> Vec<PathBuf> {
        let mut dirs = Vec::with_capacity(2);
        if !self.source.as_os_str().is_empty() && !self.external {
            if let Some(parent) = self.source.parent() {
                dirs.push(parent.to_path_buf());
            }
        }
        if !self.destination.as_os_str().is_empty() {
            if let Some(parent) = self.destination.parent() {
                dirs.push(parent.to_path_buf());
            }
        }
        dirs
    }
}

fn is_real_directory(path: &Path) -> bool {
    fs::symlink_metadata(path)
        .map(|metadata| metadata.is_dir() && !metadata.file_type().is_symlink())
        .unwrap_or(false)
}

/// Bytes involved in a step, for a regular-file source only. Folders, links,
/// `mkdir`, and missing paths report no size.
fn source_bytes(source: &Path) -> Option<u64> {
    let metadata = fs::symlink_metadata(source).ok()?;
    metadata.file_type().is_file().then_some(metadata.len())
}

/// Resolve one operation into an internal step.
fn normalize(
    root: &RootDir,
    operation: Operation,
    probe: &dyn VolumeProbe,
    platform: Platform,
) -> Result<PlanStep, PlanError> {
    match operation {
        Operation::Move {
            source,
            destination_dir,
            destination_name,
        } => {
            let source = existing_source(root, &source)?;
            let destination_dir = existing_directory(root, &destination_dir)?;
            let name = destination_leaf(destination_name.as_deref(), &source)?;
            let destination = destination_dir.join(&name);
            let mut step = PlanStep {
                operation: Operation::Move {
                    source: display(&source),
                    destination_dir: display(&destination_dir),
                    destination_name: destination_name.clone(),
                },
                source,
                destination,
                strategy: Strategy::Move {
                    cross_volume: false,
                },
                conflict: None,
                warning: None,
                external: false,
                external_index: None,
            };
            let check = names::validate_name(&name, platform);
            apply_name_check(&mut step, check);
            if !step.is_blocked() {
                if let Some(conflict) = destination_conflict(&step, platform)? {
                    step.conflict = merge_conflict(step.conflict, conflict);
                }
            }
            let cross_volume =
                probe.is_cross_volume(&step.source, &destination_dir) && !step.is_blocked();
            if cross_volume {
                step.strategy = Strategy::Move { cross_volume: true };
                step.conflict = merge_conflict(step.conflict, Conflict::CrossVolume);
                step.warning = Some(
                    "moves across volumes by copying, verifying, then trashing the source"
                        .to_owned(),
                );
            }
            Ok(step)
        }
        Operation::Copy {
            source,
            destination_dir,
            destination_name,
        } => {
            let source = existing_source(root, &source)?;
            let destination_dir = existing_directory(root, &destination_dir)?;
            let name = destination_leaf(destination_name.as_deref(), &source)?;
            let destination = destination_dir.join(&name);
            let mut step = PlanStep {
                operation: Operation::Copy {
                    source: display(&source),
                    destination_dir: display(&destination_dir),
                    destination_name: destination_name.clone(),
                },
                source,
                destination,
                strategy: Strategy::Copy,
                conflict: None,
                warning: None,
                external: false,
                external_index: None,
            };
            let check = names::validate_name(&name, platform);
            apply_name_check(&mut step, check);
            if !step.is_blocked() {
                if let Some(conflict) = destination_conflict(&step, platform)? {
                    step.conflict = merge_conflict(step.conflict, conflict);
                }
            }
            Ok(step)
        }
        Operation::Rename { path, new_name } => {
            let source = existing_source(root, &path)?;
            let parent = source
                .parent()
                .ok_or_else(|| {
                    PlanError::InvalidOperation(format!(
                        "cannot rename the root itself: {}",
                        source.display()
                    ))
                })?
                .to_path_buf();
            let old_name = source_name(&source)?;
            let destination = parent.join(&new_name);
            let mut step = PlanStep {
                operation: Operation::Rename {
                    path: display(&source),
                    new_name: new_name.clone(),
                },
                source,
                destination,
                strategy: Strategy::Rename { case_only: false },
                conflict: None,
                warning: None,
                external: false,
                external_index: None,
            };

            let check = names::validate_name(&new_name, platform);
            apply_name_check(&mut step, check);
            if new_name == old_name {
                step.conflict = merge_conflict(step.conflict, Conflict::InvalidName);
                step.warning = Some("the new name is the same as the current name".to_owned());
            }

            if !step.is_blocked() {
                let target_exists = fs::symlink_metadata(&step.destination).is_ok();
                if target_exists {
                    if same_file(&step.source, &step.destination) {
                        step.strategy = Strategy::Rename { case_only: true };
                        step.conflict = merge_conflict(step.conflict, Conflict::CaseOnly);
                        step.warning = Some("renamed through a temporary name first".to_owned());
                    } else {
                        step.conflict = merge_conflict(step.conflict, Conflict::Exists);
                    }
                } else {
                    let matches = case_matches(&parent, &new_name, platform)?;
                    let other = matches.iter().any(|candidate| candidate != &step.source);
                    let source_match = matches.iter().any(|candidate| candidate == &step.source);
                    if other {
                        step.conflict = merge_conflict(step.conflict, Conflict::Exists);
                    } else if source_match {
                        step.strategy = Strategy::Rename { case_only: true };
                        step.conflict = merge_conflict(step.conflict, Conflict::CaseOnly);
                        step.warning = Some("renamed through a temporary name first".to_owned());
                    }
                }
            }
            Ok(step)
        }
        Operation::Mkdir { parent_dir, name } => {
            let parent = existing_directory(root, &parent_dir)?;
            let destination = parent.join(&name);
            let mut step = PlanStep {
                operation: Operation::Mkdir {
                    parent_dir: display(&parent),
                    name: name.clone(),
                },
                source: PathBuf::new(),
                destination,
                strategy: Strategy::Mkdir,
                conflict: None,
                warning: None,
                external: false,
                external_index: None,
            };
            let check = names::validate_name(&name, platform);
            apply_name_check(&mut step, check);
            if !step.is_blocked()
                && (fs::symlink_metadata(&step.destination).is_ok()
                    || !case_matches(&parent, &name, platform)?.is_empty())
            {
                step.conflict = merge_conflict(step.conflict, Conflict::Exists);
            }
            Ok(step)
        }
        Operation::Trash { path } => {
            let source = existing_source(root, &path)?;
            Ok(PlanStep {
                operation: Operation::Trash {
                    path: display(&source),
                },
                source,
                destination: PathBuf::new(),
                strategy: Strategy::Trash,
                conflict: None,
                warning: None,
                external: false,
                external_index: None,
            })
        }
    }
}

fn apply_name_check(step: &mut PlanStep, check: names::NameCheck) {
    if let Some(error) = check.error {
        step.conflict = merge_conflict(step.conflict, Conflict::InvalidName);
        step.warning = Some(error);
    } else if let Some(warning) = check.warning {
        step.warning = Some(warning);
    }
}

/// Conflict for a move/copy destination: exact or case-insensitive collision.
///
/// The case-insensitive pass only runs on macOS/Windows; Linux volumes are
/// case-sensitive, so `Foo` may sit beside `foo`.
fn destination_conflict(
    step: &PlanStep,
    platform: Platform,
) -> Result<Option<Conflict>, PlanError> {
    if fs::symlink_metadata(&step.destination).is_ok() {
        return Ok(Some(Conflict::Exists));
    }

    let name = step
        .destination
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default();
    let parent = step
        .destination
        .parent()
        .ok_or_else(|| PlanError::InvalidOperation("destination has no parent".to_owned()))?;
    if !case_matches(parent, &name, platform)?.is_empty() {
        return Ok(Some(Conflict::Exists));
    }
    Ok(None)
}

fn case_matches(dir: &Path, name: &str, platform: Platform) -> Result<Vec<PathBuf>, PlanError> {
    if !platform.is_case_insensitive() {
        return Ok(Vec::new());
    }
    let target = name.to_lowercase();
    let mut matches = Vec::new();
    for entry in fs::read_dir(dir).map_err(|source| PlanError::Io {
        path: dir.to_path_buf(),
        source,
    })? {
        let entry = entry.map_err(|source| PlanError::Io {
            path: dir.to_path_buf(),
            source,
        })?;
        let entry_name = entry.file_name().to_string_lossy().into_owned();
        if entry_name.to_lowercase() == target {
            matches.push(entry.path());
        }
    }
    Ok(matches)
}

pub(crate) fn same_file(left: &Path, right: &Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;

        match (fs::symlink_metadata(left), fs::symlink_metadata(right)) {
            (Ok(left), Ok(right)) => left.dev() == right.dev() && left.ino() == right.ino(),
            _ => false,
        }
    }

    #[cfg(not(unix))]
    {
        match (fs::canonicalize(left), fs::canonicalize(right)) {
            (Ok(left), Ok(right)) => left == right,
            _ => false,
        }
    }
}

fn existing_source(root: &RootDir, raw: &str) -> Result<PathBuf, PlanError> {
    let resolved = root.resolve_mutation_leaf(Path::new(raw))?;
    match fs::symlink_metadata(&resolved) {
        Ok(_) => Ok(resolved),
        Err(source) if source.kind() == io::ErrorKind::NotFound => Err(
            PlanError::InvalidOperation(format!("source does not exist: {}", resolved.display())),
        ),
        Err(source) => Err(PlanError::Io {
            path: resolved,
            source,
        }),
    }
}

fn existing_directory(root: &RootDir, raw: &str) -> Result<PathBuf, PlanError> {
    let resolved = root.resolve_existing(Path::new(raw))?;
    if !resolved.is_dir() {
        return Err(PlanError::InvalidOperation(format!(
            "not a folder: {}",
            resolved.display()
        )));
    }
    Ok(resolved)
}

fn source_name(path: &Path) -> Result<String, PlanError> {
    path.file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .ok_or_else(|| PlanError::InvalidOperation(format!("path has no name: {}", path.display())))
}

fn display(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn case_matching_is_skipped_on_linux() {
        let dir = std::env::temp_dir().join(format!(
            "foldgraph-plan-case-{}-{}",
            std::process::id(),
            Uuid::new_v4().simple()
        ));
        fs::create_dir_all(&dir).expect("temp dir");
        fs::write(dir.join("Foo"), b"x").expect("file");

        assert!(case_matches(&dir, "foo", Platform::Linux)
            .expect("linux")
            .is_empty());
        assert_eq!(
            case_matches(&dir, "foo", Platform::MacOs)
                .expect("macos")
                .len(),
            1
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn keep_both_follows_the_platform_case_rule() {
        let used = vec!["Report.TXT".to_owned()];
        assert_eq!(
            first_available_name("report.txt", &used, Platform::Linux),
            "report.txt"
        );
        assert_eq!(
            first_available_name("report.txt", &used, Platform::MacOs),
            "report 2.txt"
        );
    }
}
