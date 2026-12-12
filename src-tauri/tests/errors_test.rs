//! Error mapping: every brief-listed OS error keeps the failing path, the OS
//! error, and a readable hint. Apply failures stay per item.

mod fixtures;

use std::fs;
use std::io;
use std::path::Path;

use fixtures::{FakeTrash, TestDir};
use foldgraph::core::apply::{self, ApplyError, Approval};
use foldgraph::core::errors::{describe_io, describe_trash};
use foldgraph::core::names::Platform;
use foldgraph::core::path_safety::RootDir;
use foldgraph::core::plan::{first_available_name, plan_ops, Operation, VolumeProbe};

const NOW: i64 = 1_700_000_000;

fn same_volume(_: &Path, _: &Path) -> bool {
    false
}

fn text(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

#[test]
fn every_known_error_kind_has_a_hint_and_keeps_the_path() {
    for (kind, hint) in [
        (io::ErrorKind::PermissionDenied, "permission"),
        (io::ErrorKind::NotFound, "moved or deleted"),
        (io::ErrorKind::AlreadyExists, "already exists"),
        (io::ErrorKind::DirectoryNotEmpty, "not empty"),
        (io::ErrorKind::StorageFull, "disk is full"),
        (io::ErrorKind::CrossesDevices, "different volumes"),
    ] {
        let error = io::Error::from(kind);
        let message = describe_io("cannot move", Path::new("/tmp/foldgraph/item"), &error);
        assert!(
            message.contains("/tmp/foldgraph/item"),
            "path missing for {kind:?}: {message}"
        );
        assert!(
            message.to_lowercase().contains(hint),
            "hint missing for {kind:?}: {message}"
        );
    }
}

#[test]
fn a_missing_gio_gets_an_install_hint() {
    let message = describe_trash(
        Path::new("/tmp/foldgraph/item"),
        "failed to spawn gio: No such file or directory",
    );
    assert!(message.contains("/tmp/foldgraph/item"));
    assert!(message.contains("install glib2"));
}

#[cfg(unix)]
#[test]
fn a_read_only_destination_reports_the_item_path_and_permission() {
    use std::os::unix::fs::PermissionsExt;

    let tree = TestDir::new("errors-readonly");
    tree.file("a.txt", b"a");
    let target = tree.dir("target");
    let root = RootDir::new(tree.path()).expect("root");
    let stored = plan_ops(
        &root,
        "root-1",
        vec![Operation::Move {
            source: text(&tree.path().join("a.txt")),
            destination_dir: text(&target),
            destination_name: None,
        }],
        NOW,
        &same_volume as &dyn VolumeProbe,
    )
    .expect("plan while writable");

    fs::set_permissions(&target, fs::Permissions::from_mode(0o555)).expect("read-only target");
    if fs::write(target.join("probe"), b"x").is_ok() {
        let _ = fs::remove_file(target.join("probe"));
        fs::set_permissions(&target, fs::Permissions::from_mode(0o755)).expect("restore");
        eprintln!("skipping read-only test: permissions are not enforced");
        return;
    }

    let trash = FakeTrash::new();
    let outcome = apply::apply(
        &root,
        &stored,
        "tester",
        Approval::User,
        false,
        NOW,
        &trash,
        &mut |_| {},
        &|| false,
    )
    .expect("apply completes with a per-item error");

    fs::set_permissions(&target, fs::Permissions::from_mode(0o755)).expect("restore");
    assert_eq!(outcome.result.failed, 1);
    assert_eq!(outcome.result.completed, 0);
    let error = &outcome.result.errors[0].error;
    assert!(
        error.contains("target"),
        "the failing destination is missing: {error}"
    );
    assert!(
        error.to_lowercase().contains("permission denied"),
        "the OS error is missing: {error}"
    );
    assert!(
        error
            .to_lowercase()
            .contains("check the folder permissions"),
        "the hint is missing: {error}"
    );
    assert!(tree.path().join("a.txt").exists(), "source is kept");
}

#[test]
fn external_changes_after_planning_are_stale_and_mutate_nothing() {
    let tree = TestDir::new("errors-stale");
    tree.file("a.txt", b"a");
    tree.dir("target");
    let root = RootDir::new(tree.path()).expect("root");
    let stored = plan_ops(
        &root,
        "root-1",
        vec![Operation::Move {
            source: text(&tree.path().join("a.txt")),
            destination_dir: text(&tree.path().join("target")),
            destination_name: None,
        }],
        NOW,
        &same_volume as &dyn VolumeProbe,
    )
    .expect("plan");

    fs::rename(tree.path().join("a.txt"), tree.path().join("renamed.txt"))
        .expect("external rename");

    let trash = FakeTrash::new();
    let error = apply::apply(
        &root,
        &stored,
        "tester",
        Approval::User,
        false,
        NOW,
        &trash,
        &mut |_| {},
        &|| false,
    )
    .expect_err("stale plan");
    assert!(matches!(error, ApplyError::Stale(_)), "unexpected: {error}");
    assert!(tree.path().join("renamed.txt").exists());
    assert!(
        !tree.path().join("target/a.txt").exists(),
        "nothing is mutated"
    );
    assert!(trash.deleted().is_empty());
}

#[test]
fn linux_keep_both_is_case_sensitive_while_macos_avoids_the_collision() {
    let used = vec!["Report.TXT".to_owned()];
    assert_eq!(
        first_available_name("report.txt", &used, Platform::Linux),
        "report.txt"
    );
    assert_eq!(
        first_available_name("report.txt", &used, Platform::MacOs),
        "report 2.txt"
    );
    assert_eq!(
        first_available_name("report.txt", &used, Platform::Windows),
        "report 2.txt"
    );
}
