//! Apply: execution strategies, progress, stop-after-current, and per-item
//! error isolation. Trash is always a fake sink.

mod fixtures;

use std::fs;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};

use fixtures::{FakeTrash, TestDir};
use foldgraph::core::apply::{self, ApplyError, ApplyOutcome, Approval, OpProgress};
use foldgraph::core::path_safety::RootDir;
use foldgraph::core::plan::{plan_ops, Operation, StoredPlan, Strategy, VolumeProbe};

const NOW: i64 = 1_700_000_000;

fn same_volume(_: &Path, _: &Path) -> bool {
    false
}

fn cross_volume(_: &Path, _: &Path) -> bool {
    true
}

fn text(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

fn plan(tree: &TestDir, ops: Vec<Operation>, cross: bool) -> StoredPlan {
    let root = RootDir::new(tree.path()).expect("root");
    let probe: fn(&Path, &Path) -> bool = if cross { cross_volume } else { same_volume };
    plan_ops(&root, "root-1", ops, NOW, &probe as &dyn VolumeProbe).expect("plan")
}

fn run(
    tree: &TestDir,
    stored: &StoredPlan,
    trash: &FakeTrash,
    stop: &AtomicBool,
    events: &mut Vec<OpProgress>,
) -> Result<ApplyOutcome, ApplyError> {
    let root = RootDir::new(tree.path()).expect("root");
    apply::apply(
        &root,
        stored,
        "tester",
        Approval::User,
        false,
        NOW,
        trash,
        &mut |progress| events.push(progress),
        &|| stop.load(Ordering::Relaxed),
    )
}

#[test]
fn executes_every_operation_kind() {
    let tree = TestDir::new("apply-kinds");
    tree.file("a.txt", b"a");
    tree.file("src/inner.txt", b"inner");
    tree.file("rename.txt", b"rename");
    tree.file("trash.txt", b"trash");
    tree.dir("target");
    let trash = FakeTrash::new();

    let stored = plan(
        &tree,
        vec![
            Operation::Move {
                source: text(&tree.path().join("a.txt")),
                destination_dir: text(&tree.path().join("target")),
                destination_name: None,
            },
            Operation::Copy {
                source: text(&tree.path().join("src/inner.txt")),
                destination_dir: text(&tree.path().join("target")),
                destination_name: None,
            },
            Operation::Rename {
                path: text(&tree.path().join("rename.txt")),
                new_name: "renamed.txt".to_owned(),
            },
            Operation::Mkdir {
                parent_dir: text(&tree.path().join("target")),
                name: "created".to_owned(),
            },
            Operation::Trash {
                path: text(&tree.path().join("trash.txt")),
            },
        ],
        false,
    );

    let mut events = Vec::new();
    let outcome = run(&tree, &stored, &trash, &AtomicBool::new(false), &mut events).expect("apply");

    assert_eq!(outcome.result.completed, 5);
    assert_eq!(outcome.result.failed, 0);
    assert!(outcome.result.undo_token.is_some());
    assert_eq!(outcome.journal.len(), 5);
    assert!(outcome
        .journal
        .iter()
        .all(|entry| entry.undo_token == outcome.result.undo_token));

    assert!(!tree.path().join("a.txt").exists());
    assert_eq!(
        fs::read(tree.path().join("target/a.txt")).expect("moved"),
        b"a"
    );
    assert_eq!(
        fs::read(tree.path().join("target/inner.txt")).expect("copied"),
        b"inner"
    );
    assert!(
        tree.path().join("src/inner.txt").exists(),
        "copy keeps source"
    );
    assert!(tree.path().join("renamed.txt").exists());
    assert!(!tree.path().join("rename.txt").exists());
    assert!(tree.path().join("target/created").is_dir());
    assert!(!tree.path().join("trash.txt").exists());
    assert!(trash.deleted().contains(&tree.path().join("trash.txt")));

    // Move, copy, rename, and mkdir are undoable; trash is not.
    let undo = outcome.undo.expect("undo record");
    assert_eq!(undo.steps.len(), 4);
    assert_eq!(events.len(), 5);
    assert!(events.iter().all(|event| event.status == "completed"));
}

#[test]
fn case_only_rename_uses_a_temporary_name() {
    let tree = TestDir::new("apply-case");
    tree.file("case.txt", b"case");
    let trash = FakeTrash::new();

    let stored = plan(
        &tree,
        vec![Operation::Rename {
            path: text(&tree.path().join("case.txt")),
            new_name: "CASE.txt".to_owned(),
        }],
        false,
    );
    assert!(matches!(
        stored.steps[0].strategy,
        Strategy::Rename { case_only: true }
    ));

    let outcome = run(
        &tree,
        &stored,
        &trash,
        &AtomicBool::new(false),
        &mut Vec::new(),
    )
    .expect("apply case-only rename");
    assert_eq!(outcome.result.completed, 1);
    let names: Vec<String> = fs::read_dir(tree.path())
        .expect("root entries")
        .map(|entry| {
            entry
                .expect("entry")
                .file_name()
                .to_string_lossy()
                .into_owned()
        })
        .collect();
    assert!(!names.contains(&"case.txt".to_owned()));
    assert!(names.contains(&"CASE.txt".to_owned()));
    assert_eq!(
        fs::read(tree.path().join("CASE.txt")).expect("renamed"),
        b"case"
    );
}

#[test]
fn case_only_rename_handles_a_250_byte_name() {
    let tree = TestDir::new("apply-case-long");
    let original = format!("{}.txt", "a".repeat(246));
    let renamed = format!("{}.TXT", "A".repeat(246));
    tree.file(&original, b"long");
    let trash = FakeTrash::new();

    let stored = plan(
        &tree,
        vec![Operation::Rename {
            path: text(&tree.path().join(&original)),
            new_name: renamed.clone(),
        }],
        false,
    );

    let outcome = run(
        &tree,
        &stored,
        &trash,
        &AtomicBool::new(false),
        &mut Vec::new(),
    )
    .expect("apply long case-only rename");
    assert_eq!(outcome.result.completed, 1);
    assert_eq!(outcome.result.failed, 0);
    assert_eq!(
        fs::read(tree.path().join(&renamed)).expect("renamed file"),
        b"long"
    );
    let names: Vec<String> = fs::read_dir(tree.path())
        .expect("root entries")
        .map(|entry| {
            entry
                .expect("entry")
                .file_name()
                .to_string_lossy()
                .into_owned()
        })
        .collect();
    assert_eq!(names, vec![renamed]);
}

#[test]
fn cross_volume_move_copies_verifies_then_trashes_the_source() {
    let tree = TestDir::new("apply-cross");
    tree.file("src/deep/one.txt", b"one");
    tree.file("src/deep/two.txt", b"two");
    tree.dir("target");
    let trash = FakeTrash::new();

    let stored = plan(
        &tree,
        vec![Operation::Move {
            source: text(&tree.path().join("src")),
            destination_dir: text(&tree.path().join("target")),
            destination_name: None,
        }],
        true,
    );
    assert!(matches!(
        stored.steps[0].strategy,
        Strategy::Move { cross_volume: true }
    ));

    let mut events = Vec::new();
    let outcome = run(&tree, &stored, &trash, &AtomicBool::new(false), &mut events)
        .expect("apply cross-volume");
    assert_eq!(outcome.result.completed, 1);
    assert!(events.iter().all(|event| event.cross_volume));
    assert!(!tree.path().join("src").exists());
    assert_eq!(
        fs::read(tree.path().join("target/src/deep/one.txt")).expect("copied one"),
        b"one"
    );
    assert_eq!(
        fs::read(tree.path().join("target/src/deep/two.txt")).expect("copied two"),
        b"two"
    );
    assert!(trash.deleted().contains(&tree.path().join("src")));
}

#[test]
fn cross_volume_move_keeps_the_source_and_trashes_the_copy_when_the_source_trash_fails() {
    let tree = TestDir::new("apply-cross-keep");
    tree.file("a.txt", b"a");
    tree.dir("target");
    let trash = FakeTrash::new();
    trash.fail_on(&tree.path().join("a.txt"));

    let stored = plan(
        &tree,
        vec![Operation::Move {
            source: text(&tree.path().join("a.txt")),
            destination_dir: text(&tree.path().join("target")),
            destination_name: None,
        }],
        true,
    );

    let outcome = run(
        &tree,
        &stored,
        &trash,
        &AtomicBool::new(false),
        &mut Vec::new(),
    )
    .expect("apply completes with a per-item error");
    assert_eq!(outcome.result.failed, 1);
    assert_eq!(outcome.result.completed, 0);
    assert_eq!(
        fs::read(tree.path().join("a.txt")).expect("source is kept"),
        b"a"
    );
    assert!(
        !tree.path().join("target/a.txt").exists(),
        "the verified copy is trashed so no duplicate is left behind"
    );
    assert!(outcome.result.undo_token.is_none());
    assert_eq!(
        trash.deleted(),
        vec![tree.path().join("target/a.txt")],
        "only the copy reached the trash"
    );
}

#[cfg(unix)]
#[test]
fn cross_volume_move_keeps_the_source_when_the_copy_fails() {
    use std::os::unix::fs::PermissionsExt;

    let tree = TestDir::new("apply-cross-copy-fail");
    tree.file("locked/secret.txt", b"secret");
    tree.dir("target");
    let locked = tree.path().join("locked");
    fs::set_permissions(&locked, fs::Permissions::from_mode(0o000)).expect("lock folder");

    // Running as root bypasses permissions; skip rather than fail.
    if fs::read_dir(&locked).is_ok() {
        fs::set_permissions(&locked, fs::Permissions::from_mode(0o755)).expect("unlock");
        eprintln!("skipping copy-failure test: permissions are not enforced");
        return;
    }

    let trash = FakeTrash::new();
    let stored = plan(
        &tree,
        vec![Operation::Move {
            source: text(&locked),
            destination_dir: text(&tree.path().join("target")),
            destination_name: None,
        }],
        true,
    );

    let outcome = run(
        &tree,
        &stored,
        &trash,
        &AtomicBool::new(false),
        &mut Vec::new(),
    )
    .expect("apply completes with a per-item error");
    assert_eq!(outcome.result.failed, 1);
    assert!(locked.exists(), "source survives a failed copy");
    assert!(
        !tree.path().join("target/locked").exists(),
        "partial copy removed"
    );
    fs::set_permissions(&locked, fs::Permissions::from_mode(0o755)).expect("unlock");
}

#[cfg(unix)]
#[test]
fn failed_copy_removes_only_the_partial_tree_it_created() {
    use std::os::unix::fs::PermissionsExt;

    let tree = TestDir::new("apply-copy-partial");
    tree.file("src/one.txt", b"one");
    tree.file("src/locked/secret.txt", b"secret");
    tree.dir("target");
    let locked = tree.path().join("src/locked");
    fs::set_permissions(&locked, fs::Permissions::from_mode(0o000)).expect("lock folder");

    // Running as root bypasses permissions; skip rather than fail.
    if fs::read_dir(&locked).is_ok() {
        fs::set_permissions(&locked, fs::Permissions::from_mode(0o755)).expect("unlock");
        eprintln!("skipping partial-copy test: permissions are not enforced");
        return;
    }

    let trash = FakeTrash::new();
    let stored = plan(
        &tree,
        vec![Operation::Copy {
            source: text(&tree.path().join("src")),
            destination_dir: text(&tree.path().join("target")),
            destination_name: None,
        }],
        false,
    );

    let outcome = run(
        &tree,
        &stored,
        &trash,
        &AtomicBool::new(false),
        &mut Vec::new(),
    )
    .expect("apply completes with a per-item error");
    assert_eq!(outcome.result.failed, 1);
    assert!(tree.path().join("src/one.txt").exists(), "source is kept");
    assert!(
        !tree.path().join("target/src").exists(),
        "the partial copy is removed instead of showing up as a conflict"
    );
    fs::set_permissions(&locked, fs::Permissions::from_mode(0o755)).expect("unlock");
}

#[test]
fn stop_after_current_skips_the_remaining_steps() {
    let tree = TestDir::new("apply-stop");
    tree.dir("target");
    for index in 0..5 {
        tree.file(&format!("file-{index}.txt"), b"x");
    }
    let trash = FakeTrash::new();

    let stored = plan(
        &tree,
        (0..5)
            .map(|index| Operation::Move {
                source: text(&tree.path().join(format!("file-{index}.txt"))),
                destination_dir: text(&tree.path().join("target")),
                destination_name: None,
            })
            .collect(),
        false,
    );

    let stop = AtomicBool::new(false);
    let mut events = Vec::new();
    let outcome = {
        let root = RootDir::new(tree.path()).expect("root");
        let trash_ref = &trash;
        apply::apply(
            &root,
            &stored,
            "tester",
            Approval::User,
            false,
            NOW,
            trash_ref,
            &mut |progress| {
                events.push(progress);
                stop.store(true, Ordering::Relaxed);
            },
            &|| stop.load(Ordering::Relaxed),
        )
        .expect("apply")
    };

    assert_eq!(outcome.result.completed, 1);
    assert_eq!(outcome.result.failed, 0);
    assert_eq!(
        events
            .iter()
            .filter(|event| event.status == "skipped")
            .count(),
        4
    );
    assert!(!tree.path().join("file-0.txt").exists());
    for index in 1..5 {
        assert!(
            tree.path().join(format!("file-{index}.txt")).exists(),
            "skipped file {index} stays"
        );
    }
}

#[test]
fn per_item_failure_does_not_stop_the_batch() {
    let tree = TestDir::new("apply-errors");
    tree.file("one.txt", b"one");
    tree.file("two.txt", b"two");
    let trash = FakeTrash::new();
    trash.fail_on(&tree.path().join("one.txt"));

    let stored = plan(
        &tree,
        vec![
            Operation::Trash {
                path: text(&tree.path().join("one.txt")),
            },
            Operation::Trash {
                path: text(&tree.path().join("two.txt")),
            },
        ],
        false,
    );

    let mut events = Vec::new();
    let outcome = run(&tree, &stored, &trash, &AtomicBool::new(false), &mut events).expect("apply");
    assert_eq!(outcome.result.completed, 1);
    assert_eq!(outcome.result.failed, 1);
    assert_eq!(outcome.result.errors.len(), 1);
    assert_eq!(outcome.result.errors[0].index, 0);
    assert!(outcome.result.errors[0].error.contains("refused"));
    assert!(tree.path().join("one.txt").exists());
    assert!(!tree.path().join("two.txt").exists());
    assert_eq!(
        events
            .iter()
            .map(|event| event.status.as_str())
            .collect::<Vec<_>>(),
        vec!["failed", "completed"]
    );
}

#[test]
fn automation_approval_requires_the_root_flag() {
    let tree = TestDir::new("apply-automation");
    tree.file("a.txt", b"a");
    tree.dir("target");
    let trash = FakeTrash::new();
    let stored = plan(
        &tree,
        vec![Operation::Move {
            source: text(&tree.path().join("a.txt")),
            destination_dir: text(&tree.path().join("target")),
            destination_name: None,
        }],
        false,
    );
    let root = RootDir::new(tree.path()).expect("root");

    let error = apply::apply(
        &root,
        &stored,
        "agent",
        Approval::Automation,
        false,
        NOW,
        &trash,
        &mut |_| {},
        &|| false,
    )
    .expect_err("automation off");
    assert!(matches!(error, ApplyError::AutomationDisabled));
    assert!(tree.path().join("a.txt").exists());

    let outcome = apply::apply(
        &root,
        &stored,
        "agent",
        Approval::Automation,
        true,
        NOW,
        &trash,
        &mut |_| {},
        &|| false,
    )
    .expect("automation on");
    assert_eq!(outcome.result.completed, 1);
}

#[test]
fn stale_plans_mutate_nothing() {
    let tree = TestDir::new("apply-stale");
    tree.file("a.txt", b"a");
    tree.dir("target");
    let trash = FakeTrash::new();
    let stored = plan(
        &tree,
        vec![Operation::Move {
            source: text(&tree.path().join("a.txt")),
            destination_dir: text(&tree.path().join("target")),
            destination_name: None,
        }],
        false,
    );

    fs::write(tree.path().join("a.txt"), b"changed after planning").expect("edit source");

    let error = run(
        &tree,
        &stored,
        &trash,
        &AtomicBool::new(false),
        &mut Vec::new(),
    )
    .expect_err("stale plan");
    assert!(matches!(error, ApplyError::Stale(_)));
    assert!(tree.path().join("a.txt").exists());
    assert!(!tree.path().join("target/a.txt").exists());
    assert!(trash.deleted().is_empty());
}

#[test]
fn applies_a_fifty_item_batch() {
    let tree = TestDir::new("apply-fifty");
    tree.dir("batch");
    tree.dir("dest");
    for index in 0..50 {
        tree.file(&format!("batch/file-{index:02}.txt"), b"x");
    }
    let trash = FakeTrash::new();

    let stored = plan(
        &tree,
        (0..50)
            .map(|index| Operation::Move {
                source: text(&tree.path().join(format!("batch/file-{index:02}.txt"))),
                destination_dir: text(&tree.path().join("dest")),
                destination_name: None,
            })
            .collect(),
        false,
    );

    let mut events = Vec::new();
    let outcome =
        run(&tree, &stored, &trash, &AtomicBool::new(false), &mut events).expect("apply fifty");

    assert_eq!(outcome.result.completed, 50);
    assert_eq!(outcome.result.failed, 0);
    assert!(outcome.result.undo_token.is_some());
    assert_eq!(outcome.journal.len(), 50);
    assert_eq!(events.len(), 50);
    assert_eq!(
        fs::read_dir(tree.path().join("dest"))
            .expect("dest")
            .count(),
        50
    );
    assert_eq!(
        fs::read_dir(tree.path().join("batch"))
            .expect("batch")
            .count(),
        0
    );
}
