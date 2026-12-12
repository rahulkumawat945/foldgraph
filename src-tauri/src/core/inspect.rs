//! Inspector details that the one-level listing does not carry.
//!
//! Listing stays cheap (no per-entry `stat` beyond what the DTO needs). The
//! inspector asks for permissions, a symlink target, size, and modification
//! time only for the one selected node. Symlinks are inspected, never
//! followed by the path resolver, so a link can be reported even when its
//! target is missing or outside the root.

use std::fmt;
use std::fs::{self, Metadata};
use std::io;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde::Serialize;

use super::errors::describe_io;

/// Extra facts shown in the inspector for one node.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NodeDetails {
    /// POSIX mode string (`drwxr-xr-x`) on Unix; read-only/read-write on
    /// Windows.
    pub permissions: String,
    /// The link target as stored on disk, when the node is a symlink.
    pub symlink_target: Option<String>,
    /// File size in bytes. `None` for folders (computed only on request).
    pub size: Option<u64>,
    /// Modification time in Unix seconds.
    pub modified_at: Option<i64>,
}

/// A readable inspection failure.
#[derive(Debug)]
pub enum InspectError {
    NotFound(PathBuf),
    Io { path: PathBuf, source: io::Error },
}

impl fmt::Display for InspectError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::NotFound(path) => write!(formatter, "path does not exist: {}", path.display()),
            Self::Io { path, source } => {
                formatter.write_str(&describe_io("cannot inspect", path, source))
            }
        }
    }
}

impl std::error::Error for InspectError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::Io { source, .. } => Some(source),
            Self::NotFound(_) => None,
        }
    }
}

/// Inspect one node without following a symlink at `path`.
pub fn details(path: &Path) -> Result<NodeDetails, InspectError> {
    let metadata = fs::symlink_metadata(path).map_err(|source| io_error(path, source))?;
    let file_type = metadata.file_type();

    let symlink_target = if file_type.is_symlink() {
        fs::read_link(path)
            .ok()
            .map(|target| target.to_string_lossy().into_owned())
    } else {
        None
    };

    // A link's own length is the target string; the useful size is the target
    // file's, when it can be read. Folders stay `None`.
    let size = if file_type.is_symlink() {
        fs::metadata(path)
            .ok()
            .filter(|target| target.is_file())
            .map(|target| target.len())
    } else if file_type.is_file() {
        Some(metadata.len())
    } else {
        None
    };

    Ok(NodeDetails {
        permissions: permissions_string(&metadata),
        symlink_target,
        size,
        modified_at: modified_seconds(&metadata),
    })
}

fn io_error(path: &Path, source: io::Error) -> InspectError {
    if source.kind() == io::ErrorKind::NotFound {
        InspectError::NotFound(path.to_path_buf())
    } else {
        InspectError::Io {
            path: path.to_path_buf(),
            source,
        }
    }
}

fn modified_seconds(metadata: &Metadata) -> Option<i64> {
    let modified = metadata.modified().ok()?;
    let elapsed = modified.duration_since(UNIX_EPOCH).ok()?;
    Some(elapsed.as_secs().min(i64::MAX as u64) as i64)
}

#[cfg(unix)]
fn permissions_string(metadata: &Metadata) -> String {
    use std::os::unix::fs::PermissionsExt;

    let mode = metadata.permissions().mode();
    let file_type = metadata.file_type();
    let mut text = String::with_capacity(10);
    text.push(if file_type.is_dir() {
        'd'
    } else if file_type.is_symlink() {
        'l'
    } else {
        '-'
    });

    for shift in [6, 3, 0] {
        let bits = (mode >> shift) & 0o7;
        text.push(if bits & 0o4 != 0 { 'r' } else { '-' });
        text.push(if bits & 0o2 != 0 { 'w' } else { '-' });
        text.push(if bits & 0o1 != 0 { 'x' } else { '-' });
    }

    text
}

#[cfg(windows)]
fn permissions_string(metadata: &Metadata) -> String {
    if metadata.permissions().readonly() {
        "Read-only".to_owned()
    } else {
        "Read-write".to_owned()
    }
}

#[cfg(not(any(unix, windows)))]
fn permissions_string(_metadata: &Metadata) -> String {
    "—".to_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reports_missing_paths() {
        let path = std::env::temp_dir().join("foldgraph-inspect-definitely-missing");
        let _ = fs::remove_file(&path);
        assert!(matches!(details(&path), Err(InspectError::NotFound(_))));
    }

    #[cfg(unix)]
    #[test]
    fn builds_posix_permission_strings() {
        use std::os::unix::fs::PermissionsExt;

        let temp = std::env::temp_dir().join(format!(
            "foldgraph-inspect-mode-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .expect("clock")
                .as_nanos()
        ));
        fs::create_dir_all(&temp).expect("temp dir");
        let file = temp.join("file.txt");
        fs::write(&file, b"hello").expect("file");

        let mut permissions = fs::metadata(&file).expect("metadata").permissions();
        permissions.set_mode(0o640);
        fs::set_permissions(&file, permissions).expect("chmod");

        let file_details = details(&file).expect("details");
        assert_eq!(file_details.permissions, "-rw-r-----");
        assert_eq!(file_details.size, Some(5));
        assert!(file_details.modified_at.is_some());
        assert!(file_details.symlink_target.is_none());

        let directory = details(&temp).expect("dir details");
        assert_eq!(directory.permissions, "drwxr-xr-x");
        assert_eq!(directory.size, None);

        let _ = fs::remove_dir_all(&temp);
    }
}
