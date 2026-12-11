#![allow(dead_code)]

//! Temporary-tree fixtures for the integration tests.
//!
//! Everything is created under the OS temp directory and removed on drop;
//! no real user folder is ever touched.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use foldgraph::core::apply::TrashSink;

static NEXT_ID: AtomicU64 = AtomicU64::new(0);

pub struct TestDir {
    path: PathBuf,
}

impl TestDir {
    pub fn new(label: &str) -> Self {
        let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock after epoch")
            .as_nanos();
        let path = std::env::temp_dir().join(format!(
            "foldgraph-test-{label}-{}-{nanos}-{id}",
            std::process::id()
        ));
        fs::create_dir_all(&path).expect("create test directory");
        let path = fs::canonicalize(&path).expect("canonical test directory");
        Self { path }
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn path_string(&self) -> String {
        self.path.to_string_lossy().into_owned()
    }

    pub fn dir(&self, relative: &str) -> PathBuf {
        let path = self.path.join(relative);
        fs::create_dir_all(&path).expect("create fixture directory");
        path
    }

    pub fn file(&self, relative: &str, contents: &[u8]) -> PathBuf {
        let path = self.path.join(relative);
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).expect("create fixture parent");
        }
        fs::write(&path, contents).expect("write fixture file");
        path
    }

    #[cfg(unix)]
    pub fn symlink(&self, target: &Path, relative: &str) -> PathBuf {
        use std::os::unix::fs::symlink;

        let path = self.path.join(relative);
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).expect("create symlink parent");
        }
        symlink(target, &path).expect("create fixture symlink");
        path
    }

    #[cfg(unix)]
    pub fn set_mode(&self, relative: &str, mode: u32) {
        use std::os::unix::fs::PermissionsExt;

        let path = self.path.join(relative);
        let mut permissions = fs::symlink_metadata(&path)
            .expect("stat fixture")
            .permissions();
        permissions.set_mode(mode);
        fs::set_permissions(&path, permissions).expect("chmod fixture");
    }
}

impl Drop for TestDir {
    fn drop(&mut self) {
        make_writable(&self.path);
        let _ = fs::remove_dir_all(&self.path);
    }
}

fn make_writable(path: &Path) {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;

        let Ok(metadata) = fs::symlink_metadata(path) else {
            return;
        };
        if metadata.file_type().is_symlink() {
            return;
        }

        let mut permissions = metadata.permissions();
        permissions.set_mode(0o755);
        let _ = fs::set_permissions(path, permissions);

        if metadata.is_dir() {
            if let Ok(entries) = fs::read_dir(path) {
                for entry in entries.flatten() {
                    make_writable(&entry.path());
                }
            }
        }
    }

    #[cfg(not(unix))]
    {
        let _ = path;
    }
}

/// A small tree with folders, files, unicode and spaces.
pub fn build_small_tree() -> TestDir {
    let tree = TestDir::new("small");
    tree.dir("alpha");
    tree.file("alpha/one.txt", b"one");
    tree.file("alpha/two.txt", b"two");
    tree.file("beta/gamma/leaf.txt", b"leaf");
    tree.file("hello world.txt", b"hello");
    tree
}

/// The flag-focused tree: nested folders, unicode, spaces, a package, hidden
/// entry, case-only attempt, a symlink loop, and an unreadable folder.
pub fn build_flags_tree() -> TestDir {
    let tree = TestDir::new("flags");
    tree.dir("alpha");
    tree.file("alpha/one.txt", b"one");
    tree.file("alpha/two.txt", b"two");
    tree.file("beta/gamma/leaf.txt", b"leaf");
    tree.file("hello world.txt", b"hello");
    tree.file("café ☕.txt", b"hi");
    tree.file(".hidden", b"hidden");
    tree.file("Demo.app/Contents/Info.plist", b"<plist/>");
    tree.file("case-only.txt", b"case");
    tree.file("CASE-ONLY.txt", b"CASE");

    #[cfg(unix)]
    {
        // A link that points back at the root: following it would loop.
        tree.symlink(tree.path(), "loop");
        tree.dir("locked");
        tree.file("locked/secret.txt", b"secret");
        tree.set_mode("locked", 0o000);
    }

    tree
}

/// A folder with `count` files, used for the entry cap test.
pub fn build_many_tree(count: usize) -> TestDir {
    let tree = TestDir::new("many");
    tree.dir("many");
    for index in 0..count {
        tree.file(&format!("many/file-{index:04}.txt"), b"x");
    }
    tree
}

/// A trash sink that moves items into its own temp directory and can be told
/// to fail for specific paths. Tests never touch the real user Trash.
pub struct FakeTrash {
    root: TestDir,
    failures: Mutex<std::collections::HashSet<PathBuf>>,
    deleted: Mutex<Vec<PathBuf>>,
}

impl Default for FakeTrash {
    fn default() -> Self {
        Self::new()
    }
}

impl FakeTrash {
    pub fn new() -> Self {
        Self {
            root: TestDir::new("trash"),
            failures: Mutex::new(std::collections::HashSet::new()),
            deleted: Mutex::new(Vec::new()),
        }
    }

    pub fn fail_on(&self, path: &Path) {
        self.failures
            .lock()
            .expect("lock failures")
            .insert(path.to_path_buf());
    }

    pub fn deleted(&self) -> Vec<PathBuf> {
        self.deleted.lock().expect("lock deleted").clone()
    }

    fn target_for(&self, path: &Path) -> PathBuf {
        let index = self.deleted.lock().expect("lock deleted").len();
        let name = path
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_else(|| "item".to_owned());
        self.root.path().join(format!("{index:04}-{name}"))
    }
}

impl TrashSink for FakeTrash {
    fn delete(&self, path: &Path) -> Result<(), String> {
        if self.failures.lock().expect("lock failures").contains(path) {
            return Err(format!("fake trash refused {}", path.display()));
        }

        let target = self.target_for(path);
        fs::rename(path, &target)
            .map_err(|error| format!("fake trash cannot move {}: {error}", path.display()))?;
        self.deleted
            .lock()
            .expect("lock deleted")
            .push(path.to_path_buf());
        Ok(())
    }
}
