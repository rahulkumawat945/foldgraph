#![allow(dead_code)]

//! Temporary-tree fixtures for the integration tests.
//!
//! Everything is created under the OS temp directory and removed on drop;
//! no real user folder is ever touched.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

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
