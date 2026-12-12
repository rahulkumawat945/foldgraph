//! Undo: reverse ordering, identity checks, token lifecycle, and the
//! interaction with trash.

mod fixtures;

use std::fs;
use std::path::Path;

use fixtures::{FakeTrash, TestDir};
use foldgraph::core::apply::{self, ApplyOutcome, Approval};
use foldgraph::core::path_safety::RootDir;
use foldgraph::core::plan::{plan_ops, Operation, StoredPlan, VolumeProbe};
use foldgraph::core::undo::{self, UndoRecord, UndoRun};
use foldgraph::state::AppState;

const NOW: i64 = 1_700_000_000;

fn same_volume(_: &Path, _: &Path) -> bool {
    false
}

fn text(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

fn plan(tree: &TestDir, ops: Vec<Operation>) -> StoredPlan {
    let root = RootDir::new(tree.path()).expect("root");
    plan_ops(&root, "root-1", ops, NOW, &same_volume as &dyn VolumeProbe).expect("plan")
}

fn apply_plan(tree: &TestDir, stored: &StoredPlan, trash: &FakeTrash) -> ApplyOutcome {
    let root = RootDir::new(tree.path()).expect("root");
    apply::apply(
        &root,
        stored,
        "tester",
        Approval::User,
        false,
        NOW,
        trash,
        &mut |_| {},
        &|| false,
    )
    .expect("apply")
}

fn undo_batch(tree: &TestDir, record: &UndoRecord, trash: &FakeTrash) -> UndoRun {
    let root = RootDir::new(tree.path()).expect("root");
    undo::undo(&root, record, trash)
}

#[test]
fn reverses_moves_copies_renames_and_mkdirs() {
    let tree = TestDir::new("undo-kinds");
    tree.file("move.txt", b"move");
    tree.file("copy.txt", b"copy");
    tree.file("rename.txt", b"rename");
    tree.dir("target");
    let trash = FakeTrash::new();

    let stored = plan(
        &tree,
        vec![
            Operation::Move {
                source: text(&tree.path().join("move.txt")),
                destination_dir: text(&tree.path().join("target")),
                destination_name: None,
            },
            Operation::Copy {
                source: text(&tree.path().join("copy.txt")),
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
        ],
    );
    let outcome = apply_plan(&tree, &stored, &trash);
    assert_eq!(outcome.result.completed, 4);

    let run = undo_batch(&tree, outcome.undo.as_ref().expect("undo record"), &trash);
    assert!(run.is_success(), "undo failed: {:?}", run.failures);
    assert_eq!(run.completed, 4);

    assert_eq!(
        fs::read(tree.path().join("move.txt")).expect("moved back"),
        b"move"
    );
    assert!(!tree.path().join("target/move.txt").exists());
    assert!(
        !tree.path().join("target/copy.txt").exists(),
        "copy trashed"
    );
    assert_eq!(
        fs::read(tree.path().join("copy.txt")).expect("original copy source"),
        b"copy"
    );
    assert!(tree.path().join("rename.txt").exists());
    assert!(!tree.path().join("renamed.txt").exists());
    assert!(!tree.path().join("target/created").exists());
}

#[test]
fn undoes_in_reverse_order() {
    use foldgraph::core::plan::Strategy;
    use foldgraph::core::undo::{capture_identity, UndoRecord, UndoStep};

    let tree = TestDir::new("undo-order");
    tree.file("a.txt", b"a");
    tree.dir("created");
    fs::copy(tree.path().join("a.txt"), tree.path().join("created/a.txt"))
        .expect("copy into created");
    let trash = FakeTrash::new();

    // This is the record apply would produce for "mkdir created, then copy a
    // file into it". Reverse order must trash the copy before removing the
    // folder; forward-order undo would fail on the non-empty folder.
    let record = UndoRecord {
        token: "order-token".to_owned(),
        root_id: "root-1".to_owned(),
        root_path: fs::canonicalize(tree.path()).expect("canonical root"),
        created_at: NOW,
        steps: vec![
            UndoStep {
                operation: Operation::Mkdir {
                    parent_dir: text(tree.path()),
                    name: "created".to_owned(),
                },
                source: std::path::PathBuf::new(),
                destination: tree.path().join("created"),
                strategy: Strategy::Mkdir,
                identity: None,
                external: false,
            },
            UndoStep {
                operation: Operation::Copy {
                    source: text(&tree.path().join("a.txt")),
                    destination_dir: text(&tree.path().join("created")),
                    destination_name: None,
                },
                source: tree.path().join("a.txt"),
                destination: tree.path().join("created/a.txt"),
                strategy: Strategy::Copy,
                identity: capture_identity(&tree.path().join("created/a.txt")),
                external: false,
            },
        ],
    };

    let run = undo_batch(&tree, &record, &trash);
    assert!(run.is_success(), "undo failed: {:?}", run.failures);
    assert!(!tree.path().join("created").exists());
    assert_eq!(
        fs::read(tree.path().join("a.txt")).expect("source untouched"),
        b"a"
    );
}

#[test]
fn undo_refuses_to_overwrite_a_recreated_original() {
    let tree = TestDir::new("undo-overwrite");
    tree.file("a.txt", b"original");
    tree.dir("target");
    let trash = FakeTrash::new();

    let stored = plan(
        &tree,
        vec![Operation::Move {
            source: text(&tree.path().join("a.txt")),
            destination_dir: text(&tree.path().join("target")),
            destination_name: None,
        }],
    );
    let outcome = apply_plan(&tree, &stored, &trash);
    tree.file("a.txt", b"recreated");

    let run = undo_batch(&tree, outcome.undo.as_ref().expect("undo record"), &trash);
    assert!(!run.is_success());
    assert!(run.failures[0].error.contains("already exists"));
    assert_eq!(
        fs::read(tree.path().join("a.txt")).expect("recreated file intact"),
        b"recreated"
    );
    assert_eq!(
        fs::read(tree.path().join("target/a.txt")).expect("moved file intact"),
        b"original"
    );
}

#[test]
fn undoes_a_fifty_item_batch() {
    let tree = TestDir::new("undo-fifty");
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
    );
    let outcome = apply_plan(&tree, &stored, &trash);
    assert_eq!(outcome.result.completed, 50);

    let run = undo_batch(&tree, outcome.undo.as_ref().expect("undo record"), &trash);
    assert!(run.is_success(), "undo failed: {:?}", run.failures);
    assert_eq!(run.completed, 50);

    assert_eq!(
        fs::read_dir(tree.path().join("batch"))
            .expect("batch")
            .count(),
        50
    );
    assert_eq!(
        fs::read_dir(tree.path().join("dest"))
            .expect("dest")
            .count(),
        0
    );
}

#[test]
fn mkdir_undo_refuses_a_folder_that_is_no_longer_empty() {
    let tree = TestDir::new("undo-mkdir");
    let trash = FakeTrash::new();
    let stored = plan(
        &tree,
        vec![Operation::Mkdir {
            parent_dir: text(tree.path()),
            name: "created".to_owned(),
        }],
    );
    let outcome = apply_plan(&tree, &stored, &trash);
    let record = outcome.undo.expect("undo record");
    tree.file("created/later.txt", b"later");

    let run = undo_batch(&tree, &record, &trash);
    assert!(!run.is_success());
    assert_eq!(run.failures.len(), 1);
    assert!(run.failures[0].error.contains("not empty"));
    assert_eq!(run.remaining.len(), 1);
    assert!(tree.path().join("created").is_dir());

    fs::remove_file(tree.path().join("created/later.txt")).expect("empty the folder");
    let retry = UndoRecord {
        token: record.token.clone(),
        root_id: record.root_id.clone(),
        root_path: record.root_path.clone(),
        created_at: record.created_at,
        steps: run.remaining,
    };
    let run = undo_batch(&tree, &retry, &trash);
    assert!(run.is_success());
    assert!(!tree.path().join("created").exists());
}

#[test]
fn retried_undo_runs_the_remaining_steps_newest_first() {
    use foldgraph::core::plan::Strategy;
    use foldgraph::core::undo::UndoStep;

    let tree = TestDir::new("undo-retry-order");
    let trash = FakeTrash::new();
    tree.dir("d/e");
    tree.file("d/e/blocker.txt", b"x");

    // The record apply produces for "mkdir d, then mkdir d/e": both steps
    // fail while `d/e` is non-empty, so both stay for the retry.
    let record = UndoRecord {
        token: "retry-token".to_owned(),
        root_id: "root-1".to_owned(),
        root_path: fs::canonicalize(tree.path()).expect("canonical root"),
        created_at: NOW,
        steps: vec![
            UndoStep {
                operation: Operation::Mkdir {
                    parent_dir: text(tree.path()),
                    name: "d".to_owned(),
                },
                source: std::path::PathBuf::new(),
                destination: tree.path().join("d"),
                strategy: Strategy::Mkdir,
                identity: None,
                external: false,
            },
            UndoStep {
                operation: Operation::Mkdir {
                    parent_dir: text(&tree.path().join("d")),
                    name: "e".to_owned(),
                },
                source: std::path::PathBuf::new(),
                destination: tree.path().join("d/e"),
                strategy: Strategy::Mkdir,
                identity: None,
                external: false,
            },
        ],
    };

    let run = undo_batch(&tree, &record, &trash);
    assert_eq!(run.failures.len(), 2);
    assert_eq!(run.remaining.len(), 2);

    fs::remove_file(tree.path().join("d/e/blocker.txt")).expect("clear the blocker");
    let retry = UndoRecord {
        token: record.token.clone(),
        root_id: record.root_id.clone(),
        root_path: record.root_path.clone(),
        created_at: record.created_at,
        steps: run.remaining,
    };
    let run = undo_batch(&tree, &retry, &trash);
    assert!(
        run.is_success(),
        "the retry must remove `d/e` before `d`: {:?}",
        run.failures
    );
    assert!(!tree.path().join("d").exists());
}

#[test]
fn undo_keeps_the_token_with_remaining_steps_after_a_failure() {
    let tree = TestDir::new("undo-keep");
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
    );
    let outcome = apply_plan(&tree, &stored, &trash);
    let record = outcome.undo.expect("undo record");

    let moved = tree.path().join("target/a.txt");
    fs::remove_file(&moved).expect("remove moved file");
    fs::write(&moved, b"replaced with a different file").expect("replace moved file");

    let run = undo_batch(&tree, &record, &trash);
    assert!(!run.is_success());
    assert!(run.failures[0].error.contains("changed"));
    assert_eq!(run.remaining.len(), 1);
    assert_eq!(
        fs::read(&moved).expect("replacement intact"),
        b"replaced with a different file"
    );
    assert!(!tree.path().join("a.txt").exists());
}

#[test]
fn case_only_rename_undoes_back_through_a_temporary_name() {
    let tree = TestDir::new("undo-case");
    tree.file("case.txt", b"case");
    let trash = FakeTrash::new();

    let stored = plan(
        &tree,
        vec![Operation::Rename {
            path: text(&tree.path().join("case.txt")),
            new_name: "CASE.txt".to_owned(),
        }],
    );
    let outcome = apply_plan(&tree, &stored, &trash);
    assert_eq!(outcome.result.completed, 1);

    let run = undo_batch(&tree, outcome.undo.as_ref().expect("undo record"), &trash);
    assert!(run.is_success(), "undo failed: {:?}", run.failures);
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
    assert!(!names.contains(&"CASE.txt".to_owned()));
    assert!(names.contains(&"case.txt".to_owned()));
    assert_eq!(
        fs::read(tree.path().join("case.txt")).expect("restored"),
        b"case"
    );
}

#[test]
fn long_case_only_rename_undoes_back_through_a_short_temporary_name() {
    let tree = TestDir::new("undo-case-long");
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
    );
    let outcome = apply_plan(&tree, &stored, &trash);
    assert_eq!(outcome.result.completed, 1);

    let run = undo_batch(&tree, outcome.undo.as_ref().expect("undo record"), &trash);
    assert!(
        run.is_success(),
        "undo must not exceed the name limit: {:?}",
        run.failures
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
    assert_eq!(names, vec![original]);
    assert_eq!(
        fs::read(tree.path().join(format!("{}.txt", "a".repeat(246)))).expect("restored"),
        b"long"
    );
}

#[test]
fn copy_undo_moves_the_copy_to_trash() {
    let tree = TestDir::new("undo-copy");
    tree.file("a.txt", b"a");
    tree.dir("target");
    let trash = FakeTrash::new();

    let stored = plan(
        &tree,
        vec![Operation::Copy {
            source: text(&tree.path().join("a.txt")),
            destination_dir: text(&tree.path().join("target")),
            destination_name: None,
        }],
    );
    let outcome = apply_plan(&tree, &stored, &trash);
    let run = undo_batch(&tree, outcome.undo.as_ref().expect("undo record"), &trash);
    assert!(run.is_success());
    assert!(tree.path().join("a.txt").exists());
    assert!(!tree.path().join("target/a.txt").exists());
    assert!(trash.deleted().contains(&tree.path().join("target/a.txt")));
}

#[test]
fn trash_steps_are_not_recorded() {
    let tree = TestDir::new("undo-trash");
    tree.file("gone.txt", b"gone");
    tree.file("kept.txt", b"kept");
    tree.dir("target");
    let trash = FakeTrash::new();

    let stored = plan(
        &tree,
        vec![
            Operation::Trash {
                path: text(&tree.path().join("gone.txt")),
            },
            Operation::Move {
                source: text(&tree.path().join("kept.txt")),
                destination_dir: text(&tree.path().join("target")),
                destination_name: None,
            },
        ],
    );
    let outcome = apply_plan(&tree, &stored, &trash);
    assert_eq!(outcome.result.completed, 2);
    let record = outcome.undo.expect("one undoable step");
    assert_eq!(record.steps.len(), 1);
    assert!(matches!(record.steps[0].operation, Operation::Move { .. }));

    let run = undo_batch(&tree, &record, &trash);
    assert!(run.is_success());
    assert!(
        !tree.path().join("gone.txt").exists(),
        "trash stays trashed"
    );
    assert!(tree.path().join("kept.txt").exists());
}

#[test]
fn token_is_single_use_through_app_state() {
    let tree = TestDir::new("undo-token");
    tree.file("a.txt", b"a");
    tree.dir("target");
    let data = TestDir::new("undo-token-appdata");
    let state = AppState::new(data.path());
    let info = state.open_root(tree.path()).expect("open root");

    let plan = state
        .plan_ops(
            &info.root_id,
            vec![Operation::Move {
                source: text(&tree.path().join("a.txt")),
                destination_dir: text(&tree.path().join("target")),
                destination_name: None,
            }],
        )
        .expect("plan");
    let result = state
        .apply_plan(&info.root_id, &plan.plan_id, "user", "user", |_| {})
        .expect("apply");
    let token = result.undo_token.expect("undo token");

    state.undo(&info.root_id, &token).expect("first undo");
    let error = state
        .undo(&info.root_id, &token)
        .expect_err("token is consumed");
    assert!(
        error.contains("unknown or already used"),
        "unexpected error: {error}"
    );
    assert!(tree.path().join("a.txt").exists());
}

#[test]
fn automation_approval_is_off_by_default_through_app_state() {
    let tree = TestDir::new("undo-automation");
    tree.file("a.txt", b"a");
    tree.dir("target");
    let data = TestDir::new("undo-automation-appdata");
    let state = AppState::new(data.path());
    let info = state.open_root(tree.path()).expect("open root");

    let plan = state
        .plan_ops(
            &info.root_id,
            vec![Operation::Move {
                source: text(&tree.path().join("a.txt")),
                destination_dir: text(&tree.path().join("target")),
                destination_name: None,
            }],
        )
        .expect("plan");

    let error = state
        .apply_plan(&info.root_id, &plan.plan_id, "automation", "agent", |_| {})
        .expect_err("automation is off");
    assert!(error.contains("automation is not enabled"));
    assert!(tree.path().join("a.txt").exists());

    state
        .set_automation(&info.root_id, true)
        .expect("enable automation");
    let result = state
        .apply_plan(&info.root_id, &plan.plan_id, "automation", "agent", |_| {})
        .expect("automation enabled");
    assert_eq!(result.completed, 1);
    assert!(!tree.path().join("a.txt").exists());
}
