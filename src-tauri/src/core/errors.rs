//! Readable filesystem errors with the failing path and the OS error intact.
//!
//! Every user-facing failure names the action, the path, and the platform
//! error, then appends a short hint for the errors the brief calls out:
//! permission denied, missing paths, name collisions, non-empty folders, full
//! disks, cross-volume moves, read-only volumes, and the Windows sharing and
//! lock violations that a retry can recover from.

use std::io;
use std::path::Path;

/// Format `{action} {path}: {os error}` and add a readable hint when known.
pub fn describe_io(action: &str, path: &Path, error: &io::Error) -> String {
    match hint_for(error) {
        Some(hint) => format!("{action} {}: {error} ({hint})", path.display()),
        None => format!("{action} {}: {error}", path.display()),
    }
}

/// Like [`describe_io`], but keeps both ends of a move or rename so the
/// failing destination folder is visible even when the OS error names only the
/// source operation.
pub fn describe_io_between(
    action: &str,
    source: &Path,
    destination: &Path,
    error: &io::Error,
) -> String {
    match hint_for(error) {
        Some(hint) => format!(
            "{action} {} to {}: {error} ({hint})",
            source.display(),
            destination.display()
        ),
        None => format!(
            "{action} {} to {}: {error}",
            source.display(),
            destination.display()
        ),
    }
}

/// A one-line, user-facing hint for an I/O error kind.
pub fn hint_for(error: &io::Error) -> Option<&'static str> {
    if let Some(hint) = windows_lock_hint(error) {
        return Some(hint);
    }

    match error.kind() {
        io::ErrorKind::PermissionDenied => {
            Some("check the folder permissions, or grant access in system settings")
        }
        io::ErrorKind::NotFound => Some("the item may have been moved or deleted"),
        io::ErrorKind::AlreadyExists => Some("an item with that name already exists"),
        io::ErrorKind::DirectoryNotEmpty => Some("the folder is not empty"),
        io::ErrorKind::StorageFull => Some("the disk is full; free some space and retry"),
        io::ErrorKind::CrossesDevices => {
            Some("the source and destination are on different volumes")
        }
        io::ErrorKind::ReadOnlyFilesystem => Some("the volume is read-only"),
        _ => None,
    }
}

/// Windows reports a file another program holds open as sharing (32) or lock
/// (33) violation. Apply retries those once after 150 ms.
pub fn is_windows_lock_error(error: &io::Error) -> bool {
    matches!(error.raw_os_error(), Some(32) | Some(33))
}

#[cfg(windows)]
fn windows_lock_hint(error: &io::Error) -> Option<&'static str> {
    if is_windows_lock_error(error) {
        Some("another program is using this file; close it and retry")
    } else {
        None
    }
}

#[cfg(not(windows))]
fn windows_lock_hint(_error: &io::Error) -> Option<&'static str> {
    // On Unix, errno 32 is EPIPE and 33 is EDOM; they are not lock errors.
    None
}

/// Format a Trash failure. Linux needs `gio` (or trash-cli) for the `trash`
/// crate, so a missing helper gets an install hint instead of a raw spawn
/// error.
pub fn describe_trash(path: &Path, error: &str) -> String {
    let lower = error.to_lowercase();
    let missing_helper = lower.contains("gio")
        || lower.contains("trash-cli")
        || (lower.contains("no such file") && lower.contains("trash"));
    if missing_helper {
        format!(
            "cannot move {} to Trash: {error} (Linux needs `gio` — install glib2 or libglib2.0-bin — or trash-cli)",
            path.display()
        )
    } else {
        format!("cannot move {} to Trash: {error}", path.display())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn path() -> PathBuf {
        PathBuf::from("/tmp/foldgraph/example")
    }

    #[test]
    fn known_error_kinds_get_hints() {
        for kind in [
            io::ErrorKind::PermissionDenied,
            io::ErrorKind::NotFound,
            io::ErrorKind::AlreadyExists,
            io::ErrorKind::DirectoryNotEmpty,
            io::ErrorKind::StorageFull,
            io::ErrorKind::CrossesDevices,
            io::ErrorKind::ReadOnlyFilesystem,
        ] {
            let error = io::Error::from(kind);
            assert!(hint_for(&error).is_some(), "no hint for {kind:?}");
        }
    }

    #[test]
    fn messages_keep_the_action_path_and_os_error() {
        let error = io::Error::from(io::ErrorKind::PermissionDenied);
        let message = describe_io("cannot read", &path(), &error);
        assert!(message.starts_with("cannot read /tmp/foldgraph/example:"));
        assert!(message.contains("permission denied"));
        assert!(message.contains("check the folder permissions"));
    }

    #[test]
    fn unknown_errors_stay_plain() {
        let error = io::Error::from_raw_os_error(9999);
        let message = describe_io("cannot read", &path(), &error);
        assert!(message.contains("cannot read /tmp/foldgraph/example:"));
        assert!(!message.contains("check the folder permissions"));
    }

    #[test]
    fn windows_lock_codes_are_detected() {
        assert!(is_windows_lock_error(&io::Error::from_raw_os_error(32)));
        assert!(is_windows_lock_error(&io::Error::from_raw_os_error(33)));
        assert!(!is_windows_lock_error(&io::Error::from_raw_os_error(5)));
    }

    #[test]
    fn a_missing_gio_gets_an_install_hint() {
        let message = describe_trash(&path(), "failed to spawn `gio`: No such file or directory");
        assert!(message.contains("cannot move /tmp/foldgraph/example to Trash"));
        assert!(message.contains("install glib2"));
    }

    #[test]
    fn ordinary_trash_failures_do_not_mention_gio() {
        let message = describe_trash(&path(), "operation not permitted");
        assert!(message.contains("operation not permitted"));
        assert!(!message.contains("gio"));
    }
}
