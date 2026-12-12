//! Undo: reverse a completed batch in reverse order.
//!
//! Undo is single-use per token. Each recorded path is checked against the
//! identity captured right after its forward step, so a file that was replaced
//! or edited in the meantime is not moved by mistake. Trash steps are not
//! recorded; copy steps undo by trashing the copy.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use super::apply::{rename_through_temporary, transfer_item, TrashSink};
use super::path_safety::RootDir;
use super::plan::{Operation, Strategy};

/// Identity of an item right after its forward step.
#[derive(Debug, Clone)]
pub struct FileIdentity {
    pub is_dir: bool,
    pub len: u64,
    pub modified: Option<i128>,
    #[cfg(unix)]
    pub dev: u64,
    #[cfg(unix)]
    pub ino: u64,
}

/// Capture identity without following a symlink leaf.
pub fn capture_identity(path: &Path) -> Option<FileIdentity> {
    let metadata = fs::symlink_metadata(path).ok()?;
    Some(FileIdentity {
        is_dir: metadata.is_dir(),
        len: metadata.len(),
        modified: metadata
            .modified()
            .ok()
            .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|duration| duration.as_nanos() as i128),
        #[cfg(unix)]
        dev: {
            use std::os::unix::fs::MetadataExt;
            metadata.dev()
        },
        #[cfg(unix)]
        ino: {
            use std::os::unix::fs::MetadataExt;
            metadata.ino()
        },
    })
}

/// True when the path still is the item recorded at apply time.
pub fn identity_matches(path: &Path, identity: &FileIdentity) -> bool {
    let Ok(metadata) = fs::symlink_metadata(path) else {
        return false;
    };

    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        metadata.dev() == identity.dev && metadata.ino() == identity.ino
    }

    #[cfg(not(unix))]
    {
        let modified = metadata
            .modified()
            .ok()
            .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|duration| duration.as_nanos() as i128);
        metadata.is_dir() == identity.is_dir
            && metadata.len() == identity.len
            && modified == identity.modified
    }
}

/// One reversible forward step.
#[derive(Debug, Clone)]
pub struct UndoStep {
    pub operation: Operation,
    pub source: PathBuf,
    pub destination: PathBuf,
    pub strategy: Strategy,
    pub identity: Option<FileIdentity>,
    /// Source came from a recorded OS drop batch and may be outside the root.
    pub external: bool,
}

/// One batch's undo record.
#[derive(Debug, Clone)]
pub struct UndoRecord {
    pub token: String,
    pub root_id: String,
    pub root_path: PathBuf,
    pub created_at: i64,
    pub steps: Vec<UndoStep>,
}

/// One failed reverse step.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UndoFailure {
    /// 0-based index in the forward batch.
    pub index: u32,
    pub path: String,
    pub error: String,
}

/// What an undo attempt produced. `remaining` is non-empty when the caller
/// should keep the token for a retry.
#[derive(Debug, Clone)]
pub struct UndoRun {
    pub completed: u32,
    pub failures: Vec<UndoFailure>,
    /// Failed steps in the record's forward order, so the next attempt still
    /// reverses newest-first.
    pub remaining: Vec<UndoStep>,
}

impl UndoRun {
    pub fn is_success(&self) -> bool {
        self.failures.is_empty()
    }
}

/// Reverse every recorded step, newest first, continuing past failures.
pub fn undo(root: &RootDir, record: &UndoRecord, trash: &dyn TrashSink) -> UndoRun {
    if record.root_path != root.canonical() {
        return UndoRun {
            completed: 0,
            failures: vec![UndoFailure {
                index: 0,
                path: record.root_path.to_string_lossy().into_owned(),
                error: "the undo token belongs to a different root".to_owned(),
            }],
            remaining: record.steps.clone(),
        };
    }

    let mut completed = 0_u32;
    let mut failures = Vec::new();
    let mut remaining = Vec::new();

    for (index, step) in record.steps.iter().enumerate().rev() {
        match reverse_step(root, step, trash) {
            Ok(()) => completed += 1,
            Err(error) => {
                failures.push(UndoFailure {
                    index: index as u32,
                    path: step.destination.to_string_lossy().into_owned(),
                    error,
                });
                remaining.push(step.clone());
            }
        }
    }

    // The loop above runs newest-first, so `remaining` came out in reverse
    // order. Store it forward to keep the record invariant: a retry reverses
    // the list again and must still start with the newest step.
    remaining.reverse();

    UndoRun {
        completed,
        failures,
        remaining,
    }
}

fn reverse_step(root: &RootDir, step: &UndoStep, trash: &dyn TrashSink) -> Result<(), String> {
    if !step.destination.as_os_str().is_empty() {
        let resolved = root
            .resolve_mutation_leaf(&step.destination)
            .map_err(|error| error.to_string())?;
        if resolved != step.destination {
            return Err(format!(
                "{} now resolves elsewhere; not undoing",
                step.destination.display()
            ));
        }
    }
    if !step.source.as_os_str().is_empty() {
        let resolved = if step.external {
            super::path_safety::resolve_external_leaf(&step.source)
                .map_err(|error| error.to_string())?
        } else {
            root.resolve_mutation_leaf(&step.source)
                .map_err(|error| error.to_string())?
        };
        if resolved != step.source {
            return Err(format!(
                "{} now resolves elsewhere; not undoing",
                step.source.display()
            ));
        }
    }

    if let Some(identity) = &step.identity {
        if !identity_matches(&step.destination, identity) {
            return Err(format!(
                "{} changed since the operation; not undoing",
                step.destination.display()
            ));
        }
    }

    // Never overwrite something that appeared at the original path. A
    // case-only rename is the exception: on a case-insensitive volume the old
    // and new names resolve to the same file.
    let case_only_same = matches!(step.strategy, Strategy::Rename { case_only: true })
        && super::plan::same_file(&step.source, &step.destination);
    if matches!(
        step.strategy,
        Strategy::Move { .. } | Strategy::Rename { .. }
    ) && !case_only_same
        && fs::symlink_metadata(&step.source).is_ok()
    {
        return Err(format!(
            "{} already exists; not undoing",
            step.source.display()
        ));
    }

    match step.strategy {
        Strategy::Move { .. } => move_back(&step.destination, &step.source, trash),
        Strategy::Copy => trash.delete(&step.destination),
        Strategy::Rename { case_only } => {
            if case_only {
                rename_through_temporary(&step.destination, &step.source)
            } else {
                fs::rename(&step.destination, &step.source).map_err(|error| {
                    format!(
                        "cannot undo rename {} → {}: {error}",
                        step.destination.display(),
                        step.source.display()
                    )
                })
            }
        }
        Strategy::Mkdir => fs::remove_dir(&step.destination).map_err(|error| {
            format!(
                "cannot undo new folder {}: {error}",
                step.destination.display()
            )
        }),
        Strategy::Trash => Err("trash steps cannot be undone".to_owned()),
    }
}

fn move_back(current: &Path, original: &Path, trash: &dyn TrashSink) -> Result<(), String> {
    match fs::rename(current, original) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == io::ErrorKind::CrossesDevices => {
            transfer_item(current, original, trash)
        }
        Err(error) => Err(format!(
            "cannot undo move {} → {}: {error}",
            current.display(),
            original.display()
        )),
    }
}
