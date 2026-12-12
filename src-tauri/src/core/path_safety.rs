//! Root containment and path resolution.
//!
//! Every path that crosses the renderer boundary is resolved here first:
//! relative paths are anchored to the root, existing ancestors are
//! canonicalized (which resolves symlinks), and the result must stay inside
//! the canonical root. Mutations additionally refuse the root itself.
//!
//! The module is deliberately independent of Tauri so the rules can be unit
//! tested against temporary trees.

use std::fmt;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use super::errors::describe_io;

/// A path problem that can be shown to the user as-is.
#[derive(Debug)]
pub enum PathSafetyError {
    /// The path does not exist.
    NotFound(PathBuf),
    /// The path exists but is not a folder.
    NotADirectory(PathBuf),
    /// The path resolves outside the open root.
    OutsideRoot { path: PathBuf, root: PathBuf },
    /// The operation targeted the root itself.
    IsRoot(PathBuf),
    /// The filesystem returned an error while resolving the path.
    Io { path: PathBuf, source: io::Error },
}

impl fmt::Display for PathSafetyError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::NotFound(path) => write!(formatter, "path does not exist: {}", path.display()),
            Self::NotADirectory(path) => {
                write!(formatter, "path is not a folder: {}", path.display())
            }
            Self::OutsideRoot { path, root } => write!(
                formatter,
                "path is outside the open root: {} (root: {})",
                path.display(),
                root.display()
            ),
            Self::IsRoot(path) => write!(
                formatter,
                "the open root itself cannot be changed: {}",
                path.display()
            ),
            Self::Io { path, source } => {
                formatter.write_str(&describe_io("cannot access", path, source))
            }
        }
    }
}

impl std::error::Error for PathSafetyError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::Io { source, .. } => Some(source),
            _ => None,
        }
    }
}

/// Canonicalize a directory that the user wants to open as a root.
pub fn canonical_directory(path: &Path) -> Result<PathBuf, PathSafetyError> {
    let canonical =
        fs::canonicalize(path).map_err(|source| io_error(path.to_path_buf(), source))?;
    if !canonical.is_dir() {
        return Err(PathSafetyError::NotADirectory(path.to_path_buf()));
    }
    Ok(canonical)
}

/// Resolve a path recorded from an OS drop batch, which may live outside the
/// open root. The parent is canonicalized, the leaf is kept un-followed.
///
/// This is not a containment check: callers use it only for paths the window
/// received from the OS drag-and-drop event, never for renderer-supplied
/// paths.
pub fn resolve_external_leaf(candidate: &Path) -> Result<PathBuf, PathSafetyError> {
    if !candidate.is_absolute() {
        return Err(PathSafetyError::NotFound(candidate.to_path_buf()));
    }
    let Some(name) = candidate.file_name() else {
        return Err(PathSafetyError::NotFound(candidate.to_path_buf()));
    };
    let Some(parent) = candidate.parent() else {
        return Err(PathSafetyError::NotFound(candidate.to_path_buf()));
    };
    let canonical_parent =
        fs::canonicalize(parent).map_err(|source| io_error(parent.to_path_buf(), source))?;
    Ok(canonical_parent.join(name))
}

/// A canonical root directory. Every path handed to the filesystem is
/// resolved against it.
#[derive(Debug, Clone)]
pub struct RootDir {
    canonical: PathBuf,
}

impl RootDir {
    /// Canonicalize and validate an open root.
    pub fn new(root: &Path) -> Result<Self, PathSafetyError> {
        Ok(Self {
            canonical: canonical_directory(root)?,
        })
    }

    /// The canonical root path.
    pub fn canonical(&self) -> &Path {
        &self.canonical
    }

    /// Resolve an existing or prospective path inside the root.
    ///
    /// Existing ancestors are canonicalized so symlinks and `..` cannot point
    /// outside the root. A trailing component that does not exist yet is
    /// appended to its canonicalized parent, which is what mutation commands
    /// need (for example a new folder).
    pub fn resolve(&self, candidate: &Path) -> Result<PathBuf, PathSafetyError> {
        let absolute = self.absolute_of(candidate);
        let resolved = resolve_existing_ancestors(&absolute)?;

        if resolved != self.canonical && !resolved.starts_with(&self.canonical) {
            return Err(PathSafetyError::OutsideRoot {
                path: resolved,
                root: self.canonical.clone(),
            });
        }

        Ok(resolved)
    }

    /// Resolve a path while leaving its final component un-followed.
    ///
    /// The parent is canonicalized and must stay inside the root, but the leaf
    /// is only stat'ed, not canonicalized. That is what the inspector and
    /// "Reveal" need: a symlink is shown as a link, not as its target. A
    /// symlink directory that points outside the root therefore resolves to
    /// the link itself; following it remains the job of [`Self::resolve_existing`].
    pub fn resolve_leaf(&self, candidate: &Path) -> Result<PathBuf, PathSafetyError> {
        let absolute = self.absolute_of(candidate);
        if absolute == self.canonical {
            return Ok(self.canonical.clone());
        }

        let (Some(parent), Some(name)) = (absolute.parent(), absolute.file_name()) else {
            return Err(PathSafetyError::NotFound(absolute));
        };

        let parent = self.resolve(parent)?;
        let leaf = parent.join(name);
        fs::symlink_metadata(&leaf).map_err(|source| io_error(leaf.clone(), source))?;

        if leaf != self.canonical && !leaf.starts_with(&self.canonical) {
            return Err(PathSafetyError::OutsideRoot {
                path: leaf,
                root: self.canonical.clone(),
            });
        }

        Ok(leaf)
    }

    /// Resolve a mutation target whose leaf is about to be created, moved, or
    /// removed.
    ///
    /// The parent is canonicalized (resolving symlinks and `..`), but the leaf
    /// is appended verbatim and never followed. Mutation commands use this so
    /// a symlink leaf is moved or trashed as a link instead of as its target.
    /// The root itself is never a valid mutation target.
    pub fn resolve_mutation_leaf(&self, candidate: &Path) -> Result<PathBuf, PathSafetyError> {
        let absolute = self.absolute_of(candidate);

        if absolute == self.canonical {
            return Err(PathSafetyError::IsRoot(self.canonical.clone()));
        }

        let Some(name) = absolute.file_name() else {
            return Err(PathSafetyError::NotFound(absolute));
        };
        let Some(parent) = absolute.parent() else {
            return Err(PathSafetyError::NotFound(absolute));
        };

        let canonical_parent =
            fs::canonicalize(parent).map_err(|source| io_error(parent.to_path_buf(), source))?;
        let resolved = canonical_parent.join(name);

        if resolved == self.canonical {
            return Err(PathSafetyError::IsRoot(self.canonical.clone()));
        }
        if !resolved.starts_with(&self.canonical) {
            return Err(PathSafetyError::OutsideRoot {
                path: resolved,
                root: self.canonical.clone(),
            });
        }

        Ok(resolved)
    }

    fn absolute_of(&self, candidate: &Path) -> PathBuf {
        if candidate.as_os_str().is_empty() {
            self.canonical.clone()
        } else if candidate.is_absolute() {
            candidate.to_path_buf()
        } else {
            self.canonical.join(candidate)
        }
    }

    /// Resolve a path that must already exist.
    pub fn resolve_existing(&self, candidate: &Path) -> Result<PathBuf, PathSafetyError> {
        let resolved = self.resolve(candidate)?;
        fs::symlink_metadata(&resolved).map_err(|source| io_error(resolved.clone(), source))?;
        Ok(resolved)
    }

    /// Resolve a path that is about to be changed. The root itself is never a
    /// valid mutation target.
    pub fn resolve_for_mutation(&self, candidate: &Path) -> Result<PathBuf, PathSafetyError> {
        let resolved = self.resolve(candidate)?;
        if resolved == self.canonical {
            return Err(PathSafetyError::IsRoot(self.canonical.clone()));
        }
        Ok(resolved)
    }
}

/// Resolve symlinks in every existing ancestor and append the not-yet-existing
/// tail. `fs::canonicalize` is tried first so an existing path is resolved as
/// a whole (including a symlink leaf).
fn resolve_existing_ancestors(absolute: &Path) -> Result<PathBuf, PathSafetyError> {
    if let Ok(canonical) = fs::canonicalize(absolute) {
        return Ok(canonical);
    }

    let mut current = absolute.to_path_buf();
    let mut suffix: Vec<std::ffi::OsString> = Vec::new();

    loop {
        match fs::symlink_metadata(&current) {
            Ok(_) => break,
            Err(source) if source.kind() == io::ErrorKind::NotFound => {
                let Some(name) = current.file_name().map(|name| name.to_os_string()) else {
                    return Err(PathSafetyError::NotFound(absolute.to_path_buf()));
                };
                suffix.push(name);
                let Some(parent) = current.parent() else {
                    return Err(PathSafetyError::NotFound(absolute.to_path_buf()));
                };
                current = parent.to_path_buf();
            }
            Err(source) => return Err(io_error(current, source)),
        }
    }

    let base = match fs::canonicalize(&current) {
        Ok(canonical) => canonical,
        Err(_) => {
            // `current` exists according to `symlink_metadata` but cannot be
            // canonicalized: typically a broken symlink. Resolve its parent
            // and keep the link name so the caller can report the real error
            // when it follows the link.
            let Some(parent) = current.parent() else {
                return Err(PathSafetyError::NotFound(current));
            };
            let Some(name) = current.file_name() else {
                return Err(PathSafetyError::NotFound(current));
            };
            let parent = fs::canonicalize(parent)
                .map_err(|source| io_error(parent.to_path_buf(), source))?;
            parent.join(name)
        }
    };

    let mut resolved = base;
    for name in suffix.iter().rev() {
        resolved.push(name);
    }
    Ok(resolved)
}

fn io_error(path: PathBuf, source: io::Error) -> PathSafetyError {
    if source.kind() == io::ErrorKind::NotFound {
        PathSafetyError::NotFound(path)
    } else {
        PathSafetyError::Io { path, source }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::time::{SystemTime, UNIX_EPOCH};

    static NEXT_ID: AtomicU64 = AtomicU64::new(0);

    struct TempDir {
        path: PathBuf,
    }

    impl TempDir {
        fn new(label: &str) -> Self {
            let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
            let nanos = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .expect("clock after epoch")
                .as_nanos();
            let path = std::env::temp_dir().join(format!(
                "foldgraph-path-test-{label}-{}-{nanos}-{id}",
                std::process::id()
            ));
            fs::create_dir_all(&path).expect("create temp dir");
            let path = fs::canonicalize(&path).expect("canonical temp dir");
            Self { path }
        }

        fn path(&self) -> &Path {
            &self.path
        }

        fn dir(&self, relative: &str) -> PathBuf {
            let path = self.path.join(relative);
            fs::create_dir_all(&path).expect("create fixture dir");
            path
        }

        fn file(&self, relative: &str, contents: &[u8]) -> PathBuf {
            let path = self.path.join(relative);
            fs::write(&path, contents).expect("write fixture file");
            path
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.path);
        }
    }

    #[test]
    fn resolves_existing_paths_inside_the_root() {
        let temp = TempDir::new("inside");
        temp.dir("nested");
        let file = temp.file("nested/file.txt", b"ok");
        let root = RootDir::new(&temp.path).expect("root");

        assert_eq!(root.resolve(&file).expect("resolve file"), file);
        assert_eq!(
            root.resolve(Path::new("nested/file.txt"))
                .expect("resolve relative"),
            file
        );
        assert_eq!(
            root.resolve(Path::new("nested/../nested/file.txt"))
                .expect("resolve dotdot"),
            file
        );
    }

    #[test]
    fn rejects_parent_traversal_and_absolute_outside_paths() {
        let temp = TempDir::new("escape");
        let root_dir = temp.dir("root");
        let outside = TempDir::new("outside");
        outside.file("secret.txt", b"secret");
        let root = RootDir::new(&root_dir).expect("root");

        let traversal = root.resolve(Path::new("../outside/secret.txt"));
        assert!(
            matches!(traversal, Err(PathSafetyError::OutsideRoot { .. })),
            "traversal should be rejected, got {traversal:?}"
        );

        let missing_traversal = root.resolve(Path::new("../outside/new-file.txt"));
        assert!(
            matches!(missing_traversal, Err(PathSafetyError::OutsideRoot { .. })),
            "missing traversal should be rejected, got {missing_traversal:?}"
        );

        let absolute = root.resolve(outside.path());
        assert!(
            matches!(absolute, Err(PathSafetyError::OutsideRoot { .. })),
            "absolute outside path should be rejected, got {absolute:?}"
        );
    }

    #[cfg(unix)]
    #[test]
    fn rejects_symlink_escapes_but_allows_links_inside_the_root() {
        use std::os::unix::fs::symlink;

        let temp = TempDir::new("symlink");
        let root_dir = temp.dir("root");
        temp.dir("root/alpha");
        let outside = TempDir::new("symlink-outside");
        outside.dir("target");
        symlink(outside.path(), root_dir.join("escape")).expect("escape symlink");
        symlink(root_dir.join("alpha"), root_dir.join("internal")).expect("internal symlink");
        let root = RootDir::new(&root_dir).expect("root");

        let escaped = root.resolve(Path::new("escape/target"));
        assert!(
            matches!(escaped, Err(PathSafetyError::OutsideRoot { .. })),
            "symlink escape should be rejected, got {escaped:?}"
        );

        assert_eq!(
            root.resolve(Path::new("internal")).expect("internal link"),
            fs::canonicalize(root_dir.join("alpha")).expect("canonical alpha")
        );
    }

    #[test]
    fn refuses_the_root_for_mutations_but_allows_new_children() {
        let temp = TempDir::new("mutation");
        let root = RootDir::new(&temp.path).expect("root");

        assert!(matches!(
            root.resolve_for_mutation(Path::new(".")),
            Err(PathSafetyError::IsRoot(_))
        ));
        assert!(matches!(
            root.resolve_for_mutation(&temp.path),
            Err(PathSafetyError::IsRoot(_))
        ));

        let new_child = root
            .resolve_for_mutation(Path::new("new-folder"))
            .expect("new child");
        assert_eq!(new_child, temp.path.join("new-folder"));
    }

    #[cfg(unix)]
    #[test]
    fn resolve_leaf_keeps_the_link_itself() {
        use std::os::unix::fs::symlink;

        let temp = TempDir::new("leaf");
        let root_dir = temp.dir("root");
        temp.dir("root/alpha");
        let outside = TempDir::new("leaf-outside");
        let secret = outside.file("secret.txt", b"secret");
        symlink(&secret, root_dir.join("link")).expect("file link");
        symlink(root_dir.join("alpha"), root_dir.join("dir-link")).expect("dir link");
        let root = RootDir::new(&root_dir).expect("root");

        assert_eq!(
            root.resolve_leaf(Path::new("link")).expect("file leaf"),
            root_dir.join("link")
        );
        assert_eq!(
            root.resolve_leaf(Path::new("dir-link")).expect("dir leaf"),
            root_dir.join("dir-link")
        );
        assert_eq!(
            root.resolve_leaf(Path::new("")).expect("root leaf"),
            root.canonical()
        );
        assert!(
            matches!(
                root.resolve_existing(Path::new("link")),
                Err(PathSafetyError::OutsideRoot { .. })
            ),
            "following the link must still be rejected"
        );
        assert!(matches!(
            root.resolve_leaf(Path::new("../outside")),
            Err(PathSafetyError::OutsideRoot { .. })
        ));
    }

    #[test]
    fn resolve_mutation_leaf_allows_missing_children_but_refuses_the_root() {
        let temp = TempDir::new("leaf");
        temp.dir("nested");
        let root = RootDir::new(&temp.path).expect("root");

        assert_eq!(
            root.resolve_mutation_leaf(Path::new("nested/new.txt"))
                .expect("missing leaf"),
            temp.path.join("nested/new.txt")
        );
        assert!(matches!(
            root.resolve_mutation_leaf(Path::new(".")),
            Err(PathSafetyError::IsRoot(_))
        ));
        assert!(matches!(
            root.resolve_mutation_leaf(&temp.path),
            Err(PathSafetyError::IsRoot(_))
        ));
        assert!(matches!(
            root.resolve_mutation_leaf(Path::new("../outside.txt")),
            Err(PathSafetyError::OutsideRoot { .. })
        ));
    }

    #[cfg(unix)]
    #[test]
    fn resolve_mutation_leaf_keeps_a_symlink_leaf() {
        use std::os::unix::fs::symlink;

        let temp = TempDir::new("leaf-link");
        temp.dir("target");
        symlink(temp.path().join("target"), temp.path().join("link")).expect("link");
        let root = RootDir::new(&temp.path).expect("root");

        let resolved = root
            .resolve_mutation_leaf(Path::new("link"))
            .expect("link leaf");
        assert_eq!(resolved, temp.path.join("link"));
        assert_ne!(
            resolved,
            fs::canonicalize(temp.path().join("target")).expect("target")
        );
    }

    #[test]
    fn reports_missing_paths_and_non_directories() {
        let temp = TempDir::new("missing");
        temp.file("file.txt", b"x");
        let root = RootDir::new(&temp.path).expect("root");

        assert!(matches!(
            root.resolve_existing(Path::new("nope.txt")),
            Err(PathSafetyError::NotFound(_))
        ));
        assert!(matches!(
            RootDir::new(&temp.path.join("file.txt")),
            Err(PathSafetyError::NotADirectory(_))
        ));
    }
}
