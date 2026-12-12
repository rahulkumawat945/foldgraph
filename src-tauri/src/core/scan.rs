//! One-level directory scanning and the depth-capped graph snapshot.
//!
//! Listing is intentionally lazy: `list_children` reads exactly one directory
//! and never follows a symlink. The snapshot command used by the M3 agent
//! seam walks a bounded subtree (depth 4, 5,000 nodes) and skips symlinks
//! entirely, so a link loop can never recurse.

use std::ffi::{OsStr, OsString};
use std::fmt;
use std::fs::{self, DirEntry, Metadata};
use std::io;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde::Serialize;

use super::errors::describe_io;
use super::path_safety::{PathSafetyError, RootDir};

/// Number of entries a single listing returns by default. The total is still
/// reported so the UI can show a "+N" badge and load more.
pub const DEFAULT_ENTRY_LIMIT: usize = 500;

/// Deepest snapshot the agent seam accepts.
pub const MAX_SNAPSHOT_DEPTH: u8 = 4;

/// Hard node cap for a snapshot.
pub const MAX_SNAPSHOT_NODES: usize = 5_000;

/// Folder or file, as the renderer sees it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum NodeKind {
    Folder,
    File,
}

/// A single node in a directory listing. Mirrors the brief's data contract.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NodeDto {
    /// Absolute path.
    pub id: String,
    /// Absolute path of the containing folder.
    pub parent_id: Option<String>,
    pub name: String,
    pub path: String,
    pub kind: NodeKind,
    pub is_symlink: bool,
    pub is_package: bool,
    pub is_hidden: bool,
    pub has_children: Option<bool>,
    pub child_count: Option<u32>,
    pub size: Option<u64>,
    pub modified_at: Option<i64>,
    pub error: Option<String>,
}

/// One directory's children plus the unclipped entry total.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DirListing {
    pub nodes: Vec<NodeDto>,
    pub total: u32,
    pub truncated: bool,
}

/// A snapshot node with its nested children.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SnapshotNode {
    pub node: NodeDto,
    pub children: Vec<SnapshotNode>,
}

/// Stable, depth-capped graph snapshot for the agent seam.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GraphSnapshot {
    pub root_id: String,
    pub depth: u8,
    pub truncated: bool,
    pub node_count: u32,
    pub root: SnapshotNode,
}

/// A readable scan failure.
#[derive(Debug)]
pub enum ScanError {
    Path(PathSafetyError),
    Io { path: PathBuf, source: io::Error },
    SymlinkDirectory(PathBuf),
}

impl fmt::Display for ScanError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Path(error) => write!(formatter, "{error}"),
            Self::Io { path, source } => {
                formatter.write_str(&describe_io("cannot read", path, source))
            }
            Self::SymlinkDirectory(path) => write!(
                formatter,
                "{} is a symbolic link; FoldGraph does not expand links",
                path.display()
            ),
        }
    }
}

impl std::error::Error for ScanError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::Path(error) => Some(error),
            Self::Io { source, .. } => Some(source),
            Self::SymlinkDirectory(_) => None,
        }
    }
}

impl From<PathSafetyError> for ScanError {
    fn from(error: PathSafetyError) -> Self {
        Self::Path(error)
    }
}

/// Read one directory, sorted by name, limited to `limit` entries.
///
/// The returned total counts every entry the OS reported, even entries beyond
/// the limit. Symlink directories are refused rather than followed.
pub fn list_children(root: &RootDir, dir: &Path, limit: usize) -> Result<DirListing, ScanError> {
    let requested = requested_path(root, dir);
    if let Ok(metadata) = fs::symlink_metadata(&requested) {
        if metadata.file_type().is_symlink() {
            return Err(ScanError::SymlinkDirectory(requested));
        }
    }

    let resolved = root.resolve_existing(dir)?;
    let entries = read_entries(&resolved)?;
    let total = u32_len(entries.len());
    let take = limit.min(entries.len());

    let mut nodes = Vec::with_capacity(take);
    for entry in entries.iter().take(take) {
        nodes.push(build_node(&resolved, entry, true));
    }

    Ok(DirListing {
        nodes,
        total,
        truncated: take < entries.len(),
    })
}

/// Build a deterministic snapshot rooted at `root`, capped at `depth` levels
/// below the root (maximum 4) and at 5,000 nodes.
pub fn snapshot(root: &RootDir, root_id: &str, depth: u8) -> Result<GraphSnapshot, ScanError> {
    let depth = depth.min(MAX_SNAPSHOT_DEPTH);
    let root_path = root.canonical();
    let entries = read_entries(root_path)?;
    let total = u32_len(entries.len());

    let root_name = display_name(root_path);
    let root_node = NodeDto {
        id: display_path(root_path),
        parent_id: None,
        name: root_name.clone(),
        path: display_path(root_path),
        kind: NodeKind::Folder,
        is_symlink: false,
        is_package: false,
        is_hidden: root_name.starts_with('.'),
        has_children: Some(total > 0),
        child_count: Some(total),
        size: None,
        modified_at: fs::metadata(root_path)
            .ok()
            .and_then(|meta| modified_seconds(&meta)),
        error: None,
    };

    let mut state = SnapshotState {
        count: 1,
        truncated: false,
    };
    let children = if depth == 0 {
        Vec::new()
    } else {
        collect_snapshot(root_path, depth, &mut state)?
    };

    Ok(GraphSnapshot {
        root_id: root_id.to_owned(),
        depth,
        truncated: state.truncated,
        node_count: state.count,
        root: SnapshotNode {
            node: root_node,
            children,
        },
    })
}

struct SnapshotState {
    count: u32,
    truncated: bool,
}

fn collect_snapshot(
    dir: &Path,
    remaining_levels: u8,
    state: &mut SnapshotState,
) -> Result<Vec<SnapshotNode>, ScanError> {
    if remaining_levels == 0 {
        return Ok(Vec::new());
    }

    let entries = read_entries(dir)?;
    let mut nodes = Vec::new();

    for entry in entries {
        let file_type = match entry.entry.file_type() {
            Ok(file_type) => file_type,
            Err(_) => continue,
        };
        // The snapshot seam never follows or reports symlinks.
        if file_type.is_symlink() {
            continue;
        }
        if state.count as usize >= MAX_SNAPSHOT_NODES {
            state.truncated = true;
            break;
        }

        let mut node = build_node(dir, &entry, false);
        if node.is_symlink {
            continue;
        }
        state.count += 1;

        let mut children = Vec::new();
        if node.kind == NodeKind::Folder && !node.is_package && remaining_levels > 1 {
            let child_path = dir.join(&entry.name);
            match collect_snapshot(&child_path, remaining_levels - 1, state) {
                Ok(collected) => {
                    // The children were already read; derive the count instead
                    // of listing the directory a second time.
                    node.has_children = Some(!collected.is_empty());
                    node.child_count = Some(u32_len(collected.len()));
                    children = collected;
                }
                Err(error) => {
                    node.error = Some(error.to_string());
                }
            }
        }

        nodes.push(SnapshotNode { node, children });
        if state.truncated {
            break;
        }
    }

    Ok(nodes)
}

struct EntryItem {
    name: OsString,
    entry: DirEntry,
}

/// Read a directory into a name-sorted vector. Sorting makes listings and
/// snapshots deterministic regardless of the filesystem's iteration order.
fn read_entries(dir: &Path) -> Result<Vec<EntryItem>, ScanError> {
    let reader = fs::read_dir(dir).map_err(|source| ScanError::Io {
        path: dir.to_path_buf(),
        source,
    })?;

    let mut entries = Vec::new();
    for item in reader {
        let entry = item.map_err(|source| ScanError::Io {
            path: dir.to_path_buf(),
            source,
        })?;
        entries.push(EntryItem {
            name: entry.file_name(),
            entry,
        });
    }

    entries.sort_by(|left, right| {
        let left_name = left.name.to_string_lossy().to_lowercase();
        let right_name = right.name.to_string_lossy().to_lowercase();
        left_name
            .cmp(&right_name)
            .then_with(|| left.name.cmp(&right.name))
    });

    Ok(entries)
}

fn build_node(parent: &Path, item: &EntryItem, count_folder_children: bool) -> NodeDto {
    let path = parent.join(&item.name);
    let path_text = display_path(&path);
    let name = item.name.to_string_lossy().into_owned();

    let mut node = NodeDto {
        id: path_text.clone(),
        parent_id: Some(display_path(parent)),
        name,
        path: path_text,
        kind: NodeKind::File,
        is_symlink: false,
        is_package: false,
        is_hidden: is_hidden(&item.name, None),
        has_children: None,
        child_count: None,
        size: None,
        modified_at: None,
        error: None,
    };

    let file_type = match item.entry.file_type() {
        Ok(file_type) => file_type,
        Err(error) => {
            node.error = Some(describe_io("cannot read entry type", &path, &error));
            return node;
        }
    };
    node.is_symlink = file_type.is_symlink();

    let metadata = match item.entry.metadata() {
        Ok(metadata) => Some(metadata),
        Err(error) => {
            node.error = Some(describe_io("cannot read", &path, &error));
            None
        }
    };
    node.is_hidden = is_hidden(&item.name, metadata.as_ref());
    node.modified_at = metadata.as_ref().and_then(modified_seconds);

    if node.is_symlink {
        // Never recurse into links. Classify the target best-effort so the UI
        // can draw a folder icon, but expose no children.
        let target_is_folder = fs::metadata(&path)
            .map(|metadata| metadata.is_dir())
            .unwrap_or(false);
        if target_is_folder {
            node.kind = NodeKind::Folder;
            node.has_children = Some(false);
        }
        return node;
    }

    if file_type.is_dir() && !is_package_name(&item.name) {
        node.kind = NodeKind::Folder;
        if count_folder_children {
            match count_children(&path) {
                Ok(count) => {
                    node.has_children = Some(count > 0);
                    node.child_count = Some(count);
                }
                Err(error) => {
                    node.error = Some(describe_io("cannot list", &path, &error));
                }
            }
        }
    } else {
        node.kind = NodeKind::File;
        if is_package_name(&item.name) && file_type.is_dir() {
            node.is_package = true;
        } else if let Some(metadata) = &metadata {
            node.size = Some(metadata.len());
        }
    }

    node
}

fn requested_path(root: &RootDir, dir: &Path) -> PathBuf {
    if dir.as_os_str().is_empty() {
        root.canonical().to_path_buf()
    } else if dir.is_absolute() {
        dir.to_path_buf()
    } else {
        root.canonical().join(dir)
    }
}

fn count_children(dir: &Path) -> io::Result<u32> {
    let mut count = 0_u32;
    for entry in fs::read_dir(dir)? {
        entry?;
        count = count.saturating_add(1);
    }
    Ok(count)
}

fn modified_seconds(metadata: &Metadata) -> Option<i64> {
    let modified = metadata.modified().ok()?;
    let elapsed = modified.duration_since(UNIX_EPOCH).ok()?;
    Some(elapsed.as_secs().min(i64::MAX as u64) as i64)
}

fn is_hidden(name: &OsStr, metadata: Option<&Metadata>) -> bool {
    #[cfg(not(windows))]
    {
        let _ = metadata;
        name.to_string_lossy().starts_with('.')
    }

    #[cfg(windows)]
    {
        if name.to_string_lossy().starts_with('.') {
            return true;
        }

        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_HIDDEN: u32 = 0x2;
        metadata
            .map(|metadata| metadata.file_attributes() & FILE_ATTRIBUTE_HIDDEN != 0)
            .unwrap_or(false)
    }
}

const PACKAGE_EXTENSIONS: &[&str] = &[
    "app",
    "bundle",
    "framework",
    "xcodeproj",
    "xcworkspace",
    "playground",
    "photoslibrary",
    "photolibrary",
    "musiclibrary",
    "tvlibrary",
    "imovielibrary",
    "fcpbundle",
    "lrlibrary",
    "sparsebundle",
    "logicx",
    "band",
    "pkg",
];

fn is_package_name(name: &OsStr) -> bool {
    Path::new(name)
        .extension()
        .and_then(|extension| extension.to_str())
        .map(|extension| {
            PACKAGE_EXTENSIONS
                .iter()
                .any(|package| extension.eq_ignore_ascii_case(package))
        })
        .unwrap_or(false)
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

fn u32_len(len: usize) -> u32 {
    len.min(u32::MAX as usize) as u32
}
