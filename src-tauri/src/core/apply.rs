//! Plan execution: preflight, per-item isolation, progress, undo records, and
//! the journal batch.
//!
//! Apply never trusts a plan blindly. It re-resolves every step, compares the
//! affected directories' fingerprints, and refuses the whole batch before the
//! first mutation when anything changed. A per-item failure then stops only
//! that step.

use std::fmt;
use std::fs;
use std::io;
use std::io::Write;
use std::path::{Path, PathBuf};
#[cfg(windows)]
use std::time::Duration;

use serde::Serialize;
use uuid::Uuid;

#[cfg(windows)]
use super::errors::is_windows_lock_error;
use super::errors::{describe_io, describe_io_between, describe_trash};
use super::journal::{self, JournalEntry};
use super::path_safety::{PathSafetyError, RootDir};
use super::plan::{ApplyResult, PlanStep, StepError, StoredPlan, Strategy};
use super::undo::{capture_identity, UndoRecord, UndoStep};

/// A progress event emitted after each attempted step.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpProgress {
    pub plan_id: String,
    pub index: u32,
    pub total: u32,
    pub operation: String,
    pub source: String,
    pub destination: String,
    pub status: String,
    pub error: Option<String>,
    /// True when this move copies, verifies, then trashes the source.
    pub cross_volume: bool,
}

/// Who approved the batch.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Approval {
    User,
    Automation,
}

impl Approval {
    pub fn parse(value: &str) -> Result<Self, String> {
        match value {
            "user" => Ok(Self::User),
            "automation" => Ok(Self::Automation),
            other => Err(format!(
                "unknown approval `{other}`; expected `user` or `automation`"
            )),
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::User => "user",
            Self::Automation => "automation",
        }
    }
}

/// Move to Trash. Injected so tests never touch a real user trash.
pub trait TrashSink {
    fn delete(&self, path: &Path) -> Result<(), String>;
}

/// Production trash sink backed by the `trash` crate.
#[derive(Debug, Clone, Copy, Default)]
pub struct SystemTrash;

impl TrashSink for SystemTrash {
    fn delete(&self, path: &Path) -> Result<(), String> {
        trash::delete(path).map_err(|error| describe_trash(path, &error.to_string()))
    }
}

/// A whole-batch failure; no step has run when this is returned.
#[derive(Debug)]
pub enum ApplyError {
    /// The plan expired, belongs to another root, or its tree changed.
    Stale(String),
    Path(PathSafetyError),
    InvalidApproval(String),
    /// The caller asked for automation approval while automation is off.
    AutomationDisabled,
}

impl fmt::Display for ApplyError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Stale(reason) => {
                write!(formatter, "plan is stale: {reason}; re-plan")
            }
            Self::Path(error) => write!(formatter, "{error}"),
            Self::InvalidApproval(message) => formatter.write_str(message),
            Self::AutomationDisabled => {
                formatter.write_str("automation is not enabled for this root")
            }
        }
    }
}

impl std::error::Error for ApplyError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::Path(error) => Some(error),
            _ => None,
        }
    }
}

impl From<PathSafetyError> for ApplyError {
    fn from(error: PathSafetyError) -> Self {
        Self::Path(error)
    }
}

/// Everything apply produced.
#[derive(Debug)]
pub struct ApplyOutcome {
    pub result: ApplyResult,
    pub undo: Option<UndoRecord>,
    /// One line per attempted (completed or failed) step.
    pub journal: Vec<JournalEntry>,
}

struct StepOutcome {
    index: usize,
    status: &'static str,
    error: Option<String>,
}

/// Apply a stored plan. The caller owns plan storage and the stop flag.
#[allow(clippy::too_many_arguments)]
pub fn apply(
    root: &RootDir,
    plan: &StoredPlan,
    actor: &str,
    approval: Approval,
    automation_enabled: bool,
    now: i64,
    trash: &dyn TrashSink,
    progress: &mut dyn FnMut(OpProgress),
    should_stop: &dyn Fn() -> bool,
) -> Result<ApplyOutcome, ApplyError> {
    if approval == Approval::Automation && !automation_enabled {
        return Err(ApplyError::AutomationDisabled);
    }

    preflight(root, plan, now)?;

    let total = plan.steps.len() as u32;
    let mut completed = 0_u32;
    let mut failed = 0_u32;
    let mut errors = Vec::new();
    let mut undo_steps = Vec::new();
    let mut journal_outcomes = Vec::new();

    for (index, step) in plan.steps.iter().enumerate() {
        if should_stop() {
            for (remaining, step) in plan.steps.iter().enumerate().skip(index) {
                let wire = &plan.plan.steps[remaining];
                progress(OpProgress {
                    plan_id: plan.plan.plan_id.clone(),
                    index: remaining as u32,
                    total,
                    operation: step.operation.kind().to_owned(),
                    source: wire.source.clone(),
                    destination: wire.destination.clone(),
                    status: "skipped".to_owned(),
                    error: None,
                    cross_volume: matches!(step.strategy, Strategy::Move { cross_volume: true }),
                });
            }
            break;
        }

        let outcome = execute_step(step, trash);
        let wire = &plan.plan.steps[index];
        let cross_volume = matches!(step.strategy, Strategy::Move { cross_volume: true });
        let result = match outcome {
            Ok(()) => {
                completed += 1;
                if let Some(undo_step) = undo_step_for(step) {
                    undo_steps.push(undo_step);
                }
                StepOutcome {
                    index,
                    status: "completed",
                    error: None,
                }
            }
            Err(error) => {
                failed += 1;
                errors.push(StepError {
                    index: index as u32,
                    source: wire.source.clone(),
                    destination: wire.destination.clone(),
                    error: error.clone(),
                });
                StepOutcome {
                    index,
                    status: "failed",
                    error: Some(error.clone()),
                }
            }
        };

        progress(OpProgress {
            plan_id: plan.plan.plan_id.clone(),
            index: index as u32,
            total,
            operation: step.operation.kind().to_owned(),
            source: wire.source.clone(),
            destination: wire.destination.clone(),
            status: result.status.to_owned(),
            error: result.error.clone(),
            cross_volume,
        });
        journal_outcomes.push(result);
    }

    let undo_token = if undo_steps.is_empty() {
        None
    } else {
        Some(Uuid::new_v4().to_string())
    };

    let undo = undo_token.as_ref().map(|token| UndoRecord {
        token: token.clone(),
        root_id: plan.plan.root_id.clone(),
        root_path: plan.root_path.clone(),
        created_at: now,
        steps: undo_steps,
    });

    let journal = journal_outcomes
        .iter()
        .map(|outcome| {
            let wire = &plan.plan.steps[outcome.index];
            JournalEntry {
                timestamp: journal::timestamp_now(),
                actor: actor.to_owned(),
                plan_id: plan.plan.plan_id.clone(),
                step: outcome.index as u32,
                operation: plan.steps[outcome.index].operation.kind().to_owned(),
                source: wire.source.clone(),
                destination: wire.destination.clone(),
                result: outcome.status.to_owned(),
                error: outcome.error.clone(),
                undo_token: undo_token.clone(),
            }
        })
        .collect();

    Ok(ApplyOutcome {
        result: ApplyResult {
            completed,
            failed,
            undo_token,
            errors,
        },
        undo,
        journal,
    })
}

/// Validate everything before the first mutation.
fn preflight(root: &RootDir, plan: &StoredPlan, now: i64) -> Result<(), ApplyError> {
    if plan.root_path != root.canonical() {
        return Err(ApplyError::Stale(
            "the plan belongs to a different root".to_owned(),
        ));
    }
    if plan.is_expired(now) {
        return Err(ApplyError::Stale("the plan expired".to_owned()));
    }
    if !plan.tree_matches() {
        return Err(ApplyError::Stale(
            "the affected folders changed since planning".to_owned(),
        ));
    }

    for step in &plan.steps {
        if step.is_blocked() {
            return Err(ApplyError::Stale(
                "the plan has unresolved conflicts".to_owned(),
            ));
        }

        if !step.source.as_os_str().is_empty() {
            let resolved = if step.external {
                super::path_safety::resolve_external_leaf(&step.source)?
            } else {
                root.resolve_mutation_leaf(&step.source)?
            };
            if resolved != step.source {
                return Err(ApplyError::Stale(
                    "a source path now resolves elsewhere".to_owned(),
                ));
            }
            if fs::symlink_metadata(&step.source).is_err() {
                return Err(ApplyError::Stale(
                    "a source disappeared after planning".to_owned(),
                ));
            }
        }

        if !step.destination.as_os_str().is_empty() {
            let resolved = root.resolve_mutation_leaf(&step.destination)?;
            if resolved != step.destination {
                return Err(ApplyError::Stale(
                    "a destination path now resolves elsewhere".to_owned(),
                ));
            }

            let parent = step.destination.parent().ok_or_else(|| {
                ApplyError::Stale("a destination has no parent folder".to_owned())
            })?;
            if !parent.is_dir() {
                return Err(ApplyError::Stale(
                    "a destination folder disappeared after planning".to_owned(),
                ));
            }

            match step.strategy {
                Strategy::Rename { case_only: true } => {
                    // On a case-sensitive volume the case-variant target does
                    // not exist yet; on a case-insensitive one it is the same
                    // file. The directory fingerprint above is what detects a
                    // third-party replacement, so only distinguish the same
                    // file from a different one here.
                    if fs::symlink_metadata(&step.destination).is_ok()
                        && !super::plan::same_file(&step.source, &step.destination)
                    {
                        return Err(ApplyError::Stale(
                            "a rename target was replaced after planning".to_owned(),
                        ));
                    }
                }
                _ => {
                    if fs::symlink_metadata(&step.destination).is_ok() {
                        return Err(ApplyError::Stale(
                            "a destination appeared after planning".to_owned(),
                        ));
                    }
                }
            }
        }

        if matches!(step.strategy, Strategy::Trash) && fs::symlink_metadata(&step.source).is_err() {
            return Err(ApplyError::Stale(
                "a trash target disappeared after planning".to_owned(),
            ));
        }
    }

    Ok(())
}

fn execute_step(step: &PlanStep, trash: &dyn TrashSink) -> Result<(), String> {
    match step.strategy {
        Strategy::Move { cross_volume } => {
            if cross_volume {
                transfer_item(&step.source, &step.destination, trash)
            } else {
                match rename_with_retry(&step.source, &step.destination) {
                    Ok(()) => Ok(()),
                    Err(error) if error.kind() == io::ErrorKind::CrossesDevices => {
                        transfer_item(&step.source, &step.destination, trash)
                    }
                    Err(error) => Err(describe_io_between(
                        "cannot move",
                        &step.source,
                        &step.destination,
                        &error,
                    )),
                }
            }
        }
        Strategy::Copy => copy_tree(&step.source, &step.destination),
        Strategy::Rename { case_only } => {
            if case_only {
                rename_through_temporary(&step.source, &step.destination)
            } else {
                rename_with_retry(&step.source, &step.destination).map_err(|error| {
                    describe_io_between("cannot rename", &step.source, &step.destination, &error)
                })
            }
        }
        Strategy::Mkdir => fs::create_dir(&step.destination)
            .map_err(|error| describe_io("cannot create folder", &step.destination, &error)),
        Strategy::Trash => trash.delete(&step.source),
    }
}

fn undo_step_for(step: &PlanStep) -> Option<UndoStep> {
    if matches!(step.strategy, Strategy::Trash) {
        return None;
    }

    let identity_path = if step.destination.as_os_str().is_empty() {
        &step.source
    } else {
        &step.destination
    };

    Some(UndoStep {
        operation: step.operation.clone(),
        source: step.source.clone(),
        destination: step.destination.clone(),
        strategy: step.strategy,
        identity: capture_identity(identity_path),
        external: step.external,
    })
}

/// Copy, verify, then trash the source. The source survives every failure
/// before a successful verification. If the source cannot be trashed after a
/// verified copy, the copy is trashed again so the batch does not leave an
/// untracked duplicate behind.
pub(crate) fn transfer_item(
    source: &Path,
    destination: &Path,
    trash: &dyn TrashSink,
) -> Result<(), String> {
    // `copy_tree` removes only the partial tree it created, and leaves an
    // existing destination untouched.
    copy_tree(source, destination)?;

    if let Err(error) = verify_tree(source, destination) {
        // The copy above created this destination.
        remove_created_tree(destination);
        return Err(error);
    }

    match trash.delete(source) {
        Ok(()) => Ok(()),
        Err(error) => {
            // The move degraded to a copy. Trash the verified copy to restore
            // the state the user had before apply.
            match trash.delete(destination) {
                Ok(()) => Err(format!(
                    "{error}; the copy at {} was moved to Trash",
                    destination.display()
                )),
                Err(cleanup_error) => Err(format!(
                    "{error}; the copy at {} could not be moved to Trash: {cleanup_error}",
                    destination.display()
                )),
            }
        }
    }
}

/// Recursively copy without following symlinks or overwriting anything.
///
/// The destination root is created exclusively (`create_dir`, `create_new`,
/// or `symlink`), which doubles as the ownership proof: a failed create leaves
/// the destination untouched, and a later failure removes exactly the tree
/// this call created.
pub(crate) fn copy_tree(source: &Path, destination: &Path) -> Result<(), String> {
    let metadata =
        fs::symlink_metadata(source).map_err(|error| describe_io("cannot read", source, &error))?;
    let file_type = metadata.file_type();

    if file_type.is_symlink() {
        let target = fs::read_link(source)
            .map_err(|error| describe_io("cannot read link", source, &error))?;
        return create_symlink(source, &target, destination);
    }

    if file_type.is_dir() {
        fs::create_dir(destination)
            .map_err(|error| describe_io("cannot create folder", destination, &error))?;

        if let Err(error) = copy_children(source, destination, &metadata) {
            // `destination` did not exist before this call; its whole subtree
            // was written here, so removing it cannot delete user data.
            let _ = fs::remove_dir_all(destination);
            return Err(error);
        }
        return Ok(());
    }

    if file_type.is_file() {
        return copy_file(source, destination, &metadata);
    }

    Err(format!(
        "cannot copy {}: unsupported file type",
        source.display()
    ))
}

fn copy_entry(source: &Path, destination: &Path, metadata: &fs::Metadata) -> Result<(), String> {
    let file_type = metadata.file_type();

    if file_type.is_symlink() {
        let target = fs::read_link(source)
            .map_err(|error| describe_io("cannot read link", source, &error))?;
        return create_symlink(source, &target, destination);
    }

    if file_type.is_dir() {
        fs::create_dir(destination)
            .map_err(|error| describe_io("cannot create folder", destination, &error))?;
        return copy_children(source, destination, metadata);
    }

    if file_type.is_file() {
        return copy_file(source, destination, metadata);
    }

    Err(format!(
        "cannot copy {}: unsupported file type",
        source.display()
    ))
}

fn copy_children(source: &Path, destination: &Path, metadata: &fs::Metadata) -> Result<(), String> {
    let mut entries = fs::read_dir(source)
        .map_err(|error| describe_io("cannot read", source, &error))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| describe_io("cannot read", source, &error))?;
    entries.sort_by_key(|entry| entry.file_name());

    for entry in entries {
        let child_source = entry.path();
        let child_destination = destination.join(entry.file_name());
        let child_metadata = fs::symlink_metadata(&child_source)
            .map_err(|error| describe_io("cannot read", &child_source, &error))?;
        copy_entry(&child_source, &child_destination, &child_metadata)?;
    }

    let permissions = metadata.permissions();
    let _ = fs::set_permissions(destination, permissions);
    Ok(())
}

fn copy_file(source: &Path, destination: &Path, metadata: &fs::Metadata) -> Result<(), String> {
    let mut reader =
        fs::File::open(source).map_err(|error| describe_io("cannot read", source, &error))?;
    // `create_new` proves this call created the file and fails without
    // touching an existing one.
    let mut writer = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(destination)
        .map_err(|error| describe_io("cannot create", destination, &error))?;
    let copied = io::copy(&mut reader, &mut writer)
        .map_err(|error| describe_io("cannot copy to", destination, &error))
        .and_then(|_| {
            writer
                .flush()
                .map_err(|error| describe_io("cannot write", destination, &error))
        });
    drop(writer);

    if let Err(error) = copied {
        // This call created the file; remove only its partial contents.
        let _ = fs::remove_file(destination);
        return Err(error);
    }

    let permissions = metadata.permissions();
    let _ = fs::set_permissions(destination, permissions);
    Ok(())
}

#[cfg(unix)]
fn create_symlink(source: &Path, target: &Path, destination: &Path) -> Result<(), String> {
    let _ = source;
    std::os::unix::fs::symlink(target, destination)
        .map_err(|error| describe_io("cannot create link", destination, &error))
}

#[cfg(windows)]
fn create_symlink(source: &Path, target: &Path, destination: &Path) -> Result<(), String> {
    let is_dir = fs::metadata(source)
        .map(|metadata| metadata.is_dir())
        .unwrap_or(false);
    if is_dir {
        std::os::windows::fs::symlink_dir(target, destination)
            .map_err(|error| describe_io("cannot create link", destination, &error))
    } else {
        std::os::windows::fs::symlink_file(target, destination)
            .map_err(|error| describe_io("cannot create link", destination, &error))
    }
}

#[cfg(not(any(unix, windows)))]
fn create_symlink(_source: &Path, _target: &Path, destination: &Path) -> Result<(), String> {
    Err(format!(
        "cannot create link {}: unsupported platform",
        destination.display()
    ))
}

/// Compare a copied tree with its source: names, kinds, file sizes, and link
/// targets. Timestamps and permissions are deliberately ignored.
pub(crate) fn verify_tree(source: &Path, destination: &Path) -> Result<(), String> {
    let source_meta =
        fs::symlink_metadata(source).map_err(|error| describe_io("cannot read", source, &error))?;
    let destination_meta = match fs::symlink_metadata(destination) {
        Ok(metadata) => metadata,
        Err(error) => {
            return Err(format!(
                "copy verification failed: {} is missing ({error})",
                destination.display()
            ));
        }
    };

    let source_type = source_meta.file_type();
    if source_type.is_symlink() {
        if !destination_meta.file_type().is_symlink() {
            return Err(format!(
                "copy verification failed: {} is not a link",
                destination.display()
            ));
        }
        let source_target = fs::read_link(source)
            .map_err(|error| describe_io("cannot read link", source, &error))?;
        let destination_target = fs::read_link(destination)
            .map_err(|error| describe_io("cannot read link", destination, &error))?;
        if source_target != destination_target {
            return Err(format!(
                "copy verification failed: link target differs at {}",
                destination.display()
            ));
        }
        return Ok(());
    }

    if source_type.is_dir() {
        if !destination_meta.is_dir() {
            return Err(format!(
                "copy verification failed: {} is not a folder",
                destination.display()
            ));
        }
        let source_names = entry_names(source)?;
        let destination_names = entry_names(destination)?;
        if source_names != destination_names {
            return Err(format!(
                "copy verification failed: entries differ at {}",
                destination.display()
            ));
        }
        for name in source_names {
            verify_tree(&source.join(&name), &destination.join(&name))?;
        }
        return Ok(());
    }

    if destination_meta.len() != source_meta.len() {
        return Err(format!(
            "copy verification failed: size differs at {}",
            destination.display()
        ));
    }
    Ok(())
}

fn entry_names(dir: &Path) -> Result<Vec<std::ffi::OsString>, String> {
    let mut names = fs::read_dir(dir)
        .map_err(|error| describe_io("cannot read", dir, &error))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| describe_io("cannot read", dir, &error))?
        .into_iter()
        .map(|entry| entry.file_name())
        .collect::<Vec<_>>();
    names.sort();
    Ok(names)
}

/// Remove a tree this batch created. Callers must only call this immediately
/// after the exclusive create that proves ownership; an arbitrary existing
/// destination is never removed.
fn remove_created_tree(destination: &Path) {
    let Ok(metadata) = fs::symlink_metadata(destination) else {
        return;
    };
    if metadata.is_dir() && !metadata.file_type().is_symlink() {
        let _ = fs::remove_dir_all(destination);
    } else {
        let _ = fs::remove_file(destination);
    }
}

pub(crate) fn rename_through_temporary(source: &Path, destination: &Path) -> Result<(), String> {
    let parent = destination.parent().ok_or_else(|| {
        format!(
            "cannot rename {}: destination has no parent",
            source.display()
        )
    })?;
    let temporary = temporary_name(parent);

    rename_with_retry(source, &temporary)
        .map_err(|error| describe_io("cannot rename", source, &error))?;

    match rename_with_retry(&temporary, destination) {
        Ok(()) => Ok(()),
        Err(error) => {
            let _ = fs::rename(&temporary, source);
            Err(describe_io("cannot rename", source, &error))
        }
    }
}

/// A short staging name. It must not include the destination name: a legal
/// 250-byte name plus a suffix would exceed the 255-byte limit and make a
/// case-only rename fail at apply time.
fn temporary_name(parent: &Path) -> PathBuf {
    for _ in 0..8 {
        let suffix = Uuid::new_v4().simple().to_string();
        let candidate = parent.join(format!(".fg-{}", &suffix[..16]));
        if fs::symlink_metadata(&candidate).is_err() {
            return candidate;
        }
    }
    parent.join(format!(".fg-{}", Uuid::new_v4().simple()))
}

fn rename_with_retry(source: &Path, destination: &Path) -> io::Result<()> {
    match fs::rename(source, destination) {
        Ok(()) => Ok(()),
        Err(error) => {
            #[cfg(windows)]
            {
                if is_windows_lock_error(&error) {
                    std::thread::sleep(Duration::from_millis(150));
                    return fs::rename(source, destination);
                }
            }
            let _ = destination;
            Err(error)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Scratch {
        path: PathBuf,
    }

    impl Scratch {
        fn new(label: &str) -> Self {
            let path = std::env::temp_dir().join(format!(
                "foldgraph-unit-{label}-{}-{}",
                std::process::id(),
                Uuid::new_v4().simple()
            ));
            fs::create_dir_all(&path).expect("create scratch dir");
            Self { path }
        }
    }

    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.path);
        }
    }

    #[test]
    fn copy_tree_leaves_a_destination_it_did_not_create_alone() {
        let scratch = Scratch::new("copy-ownership");
        let source = scratch.path.join("source");
        fs::create_dir(&source).expect("source dir");
        fs::write(source.join("a.txt"), b"a").expect("source file");

        let destination = scratch.path.join("destination");
        fs::create_dir(&destination).expect("pre-existing destination");
        fs::write(destination.join("keep.txt"), b"keep").expect("pre-existing file");

        let error = copy_tree(&source, &destination).expect_err("destination already exists");
        assert!(
            error.contains("cannot create folder"),
            "unexpected: {error}"
        );
        assert_eq!(
            fs::read(destination.join("keep.txt")).expect("pre-existing file survives"),
            b"keep"
        );
        assert!(!destination.join("a.txt").exists());
    }

    #[test]
    fn rename_through_temporary_handles_a_long_name() {
        let scratch = Scratch::new("long-rename");
        let source_name = format!("{}.txt", "a".repeat(246));
        let destination_name = format!("{}.TXT", "A".repeat(246));
        let source = scratch.path.join(&source_name);
        let destination = scratch.path.join(&destination_name);
        fs::write(&source, b"long").expect("write source");

        rename_through_temporary(&source, &destination).expect("rename a 250-byte name");

        // Compare directory entries: `exists` is case-insensitive on APFS.
        let names: Vec<String> = fs::read_dir(&scratch.path)
            .expect("scratch entries")
            .map(|entry| {
                entry
                    .expect("entry")
                    .file_name()
                    .to_string_lossy()
                    .into_owned()
            })
            .collect();
        assert_eq!(names, vec![destination_name.clone()]);
        assert_eq!(fs::read(&destination).expect("renamed file"), b"long");
    }
}
