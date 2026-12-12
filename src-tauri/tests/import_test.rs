//! External drop-in planning and execution: recorded batches only, duplicate
//! and same-directory skips, Keep Both names, cross-volume moves, and undo.

mod fixtures;

use std::fs;
use std::path::Path;

use fixtures::{FakeTrash, TestDir};
use foldgraph::core::apply::{apply, Approval};
use foldgraph::core::path_safety::RootDir;
use foldgraph::core::plan::{
    next_available_name, plan_import, plan_import_with, Conflict, ImportItem, ImportMode,
    Operation, PlanError, Strategy, VolumeProbe,
};
use foldgraph::state::AppState;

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

fn root(tree: &TestDir) -> RootDir {
    RootDir::new(tree.path()).expect("root")
}

fn items(indices: &[u32]) -> Vec<ImportItem> {
    indices
        .iter()
        .map(|index| ImportItem {
            index: *index,
            destination_name: None,
        })
        .collect()
}

#[test]
fn rejects_unknown_duplicate_and_out_of_range_drop_indices() {
    let external = TestDir::new("import-ext");
    let dropped = external.file("a.txt", b"a");
    let tree = TestDir::new("import-root");
    let root = root(&tree);

    let error = plan_import(
        &root,
        "root-1",
        std::slice::from_ref(&dropped),
        &text(&tree.path().join(".")),
        ImportMode::Move,
        items(&[3]),
        NOW,
        &same_volume as &dyn VolumeProbe,
    )
    .expect_err("out-of-range index");
    assert!(
        matches!(error, PlanError::InvalidOperation(ref message) if message.contains("outside the recorded batch")),
        "unexpected error: {error}"
    );

    let stored = plan_import(
        &root,
        "root-1",
        std::slice::from_ref(&dropped),
        &text(tree.path()),
        ImportMode::Move,
        vec![
            ImportItem {
                index: 0,
                destination_name: None,
            },
            ImportItem {
                index: 0,
                destination_name: None,
            },
        ],
        NOW,
        &same_volume as &dyn VolumeProbe,
    )
    .expect("duplicates are skipped with a warning");
    assert_eq!(stored.plan.steps.len(), 1);
    assert!(
        stored
            .plan
            .warnings
            .iter()
            .any(|warning| warning.contains("duplicate drop ignored")),
        "warnings: {:?}",
        stored.plan.warnings
    );
}

#[test]
fn skips_items_already_in_the_destination_and_reports_empty_batches() {
    let tree = TestDir::new("import-same-dir");
    tree.file("a.txt", b"a");
    let root = root(&tree);

    let stored = plan_import(
        &root,
        "root-1",
        &[tree.path().join("a.txt")],
        &text(tree.path()),
        ImportMode::Move,
        items(&[0]),
        NOW,
        &same_volume as &dyn VolumeProbe,
    )
    .expect_err("nothing left to do");
    assert!(matches!(stored, PlanError::Empty), "error: {stored}");

    // A copy of an item already in the folder is a different operation; the
    // engine plans it and the destination conflict asks the sheet to resolve.
    let stored = plan_import(
        &root,
        "root-1",
        &[tree.path().join("a.txt")],
        &text(tree.path()),
        ImportMode::Copy,
        items(&[0]),
        NOW,
        &same_volume as &dyn VolumeProbe,
    )
    .expect("copy plans");
    assert_eq!(stored.plan.steps.len(), 1);
    assert_eq!(stored.plan.steps[0].conflict, Some(Conflict::Exists));
}

#[test]
fn moves_an_external_file_into_the_root_and_undoes_it_back() {
    let external = TestDir::new("import-move-ext");
    let source = external.file("dropped.txt", b"payload");
    let tree = TestDir::new("import-move-root");
    tree.dir("inbox");
    let root = root(&tree);

    let stored = plan_import(
        &root,
        "root-1",
        std::slice::from_ref(&source),
        &text(&tree.path().join("inbox")),
        ImportMode::Move,
        items(&[0]),
        NOW,
        &same_volume as &dyn VolumeProbe,
    )
    .expect("plan import");

    let step = &stored.plan.steps[0];
    assert!(step.external_source);
    assert_eq!(step.external_index, Some(0));
    assert_eq!(step.conflict, None);
    assert!(matches!(
        stored.steps[0].strategy,
        Strategy::Move {
            cross_volume: false
        }
    ));

    let trash = FakeTrash::new();
    let outcome = apply(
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
    .expect("apply import");

    assert_eq!(outcome.result.completed, 1);
    assert_eq!(
        fs::read(tree.path().join("inbox/dropped.txt")).expect("moved file"),
        b"payload"
    );
    assert!(!source.exists(), "source left the external folder");

    let undo = outcome.undo.expect("external move is undoable");
    let run = foldgraph::core::undo::undo(&root, &undo, &trash);
    assert!(run.is_success(), "undo failures: {:?}", run.failures);
    assert_eq!(
        fs::read(&source).expect("restored external source"),
        b"payload"
    );
    assert!(!tree.path().join("inbox/dropped.txt").exists());
}

#[test]
fn copy_into_the_root_is_undone_by_trashing_the_copy() {
    let external = TestDir::new("import-copy-ext");
    let source = external.file("report.txt", b"copy me");
    let tree = TestDir::new("import-copy-root");
    let root = root(&tree);

    let stored = plan_import(
        &root,
        "root-1",
        std::slice::from_ref(&source),
        &text(tree.path()),
        ImportMode::Copy,
        items(&[0]),
        NOW,
        &same_volume as &dyn VolumeProbe,
    )
    .expect("plan copy");

    assert!(stored.plan.steps[0].external_source);
    assert!(matches!(stored.steps[0].strategy, Strategy::Copy));

    let trash = FakeTrash::new();
    let outcome = apply(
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
    .expect("apply copy");
    assert_eq!(outcome.result.completed, 1);
    assert_eq!(
        fs::read(tree.path().join("report.txt")).expect("copied file"),
        b"copy me"
    );
    assert_eq!(fs::read(&source).expect("source intact"), b"copy me");

    let undo = outcome.undo.expect("copy is undoable");
    let run = foldgraph::core::undo::undo(&root, &undo, &trash);
    assert!(run.is_success(), "undo failures: {:?}", run.failures);
    assert!(!tree.path().join("report.txt").exists());
    assert_eq!(fs::read(&source).expect("source intact"), b"copy me");
}

#[test]
fn cross_volume_import_copies_verifies_then_trashes_the_source() {
    let external = TestDir::new("import-cross-ext");
    let source = external.file("big.bin", b"bytes");
    let tree = TestDir::new("import-cross-root");
    tree.dir("dest");
    let root = root(&tree);

    let stored = plan_import_with(
        &root,
        "root-1",
        std::slice::from_ref(&source),
        &text(&tree.path().join("dest")),
        ImportMode::Move,
        items(&[0]),
        NOW,
        &cross_volume as &dyn VolumeProbe,
        foldgraph::core::names::Platform::current(),
    )
    .expect("plan cross-volume move");

    assert_eq!(stored.plan.steps[0].conflict, Some(Conflict::CrossVolume));
    assert!(stored.plan.steps[0].warning.is_some());
    assert!(matches!(
        stored.steps[0].strategy,
        Strategy::Move { cross_volume: true }
    ));

    let trash = FakeTrash::new();
    let outcome = apply(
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
    .expect("apply cross-volume move");

    assert_eq!(outcome.result.completed, 1);
    assert_eq!(
        fs::read(tree.path().join("dest/big.bin")).expect("copy verified"),
        b"bytes"
    );
    assert!(!source.exists(), "source was trashed after verification");
    assert_eq!(trash.deleted(), vec![source.clone()]);
}

#[test]
fn rejects_an_external_folder_that_contains_the_destination() {
    let outer = TestDir::new("import-descend");
    let folder = outer.dir("big");
    let inner = folder.join("child");
    fs::create_dir_all(&inner).expect("create inner");
    let root = RootDir::new(&inner).expect("root inside the dropped folder");

    let error = plan_import(
        &root,
        "root-1",
        std::slice::from_ref(&folder),
        &text(&inner),
        ImportMode::Move,
        items(&[0]),
        NOW,
        &same_volume as &dyn VolumeProbe,
    )
    .expect_err("folder into its own descendant");
    assert!(
        matches!(error, PlanError::FolderIntoItself { .. }),
        "unexpected error: {error}"
    );
}

#[test]
fn keep_both_names_use_the_first_free_suffix() {
    let tree = TestDir::new("import-keep-both");
    tree.file("a.txt", b"one");
    tree.file("a 2.txt", b"two");
    tree.file(".env", b"env");
    tree.file("Report.TXT", b"upper");
    let root = root(&tree);

    assert_eq!(
        next_available_name(&root, &text(tree.path()), "a.txt").expect("name"),
        "a 3.txt"
    );
    assert_eq!(
        next_available_name(&root, &text(tree.path()), "b.txt").expect("name"),
        "b.txt"
    );
    assert_eq!(
        next_available_name(&root, &text(tree.path()), ".env").expect("hidden"),
        ".env 2"
    );
    // Case-insensitive on every platform for the purpose of never suggesting
    // a name that would collide on a case-insensitive volume.
    assert_eq!(
        next_available_name(&root, &text(tree.path()), "report.txt").expect("case"),
        "report 2.txt"
    );

    let external = TestDir::new("import-keep-both-ext");
    let dropped = external.file("a.txt", b"new");
    let stored = plan_import(
        &root,
        "root-1",
        std::slice::from_ref(&dropped),
        &text(tree.path()),
        ImportMode::Copy,
        vec![ImportItem {
            index: 0,
            destination_name: Some("a 3.txt".to_owned()),
        }],
        NOW,
        &same_volume as &dyn VolumeProbe,
    )
    .expect("plan keep both");
    assert_eq!(stored.plan.steps[0].conflict, None);
    assert_eq!(
        stored.plan.steps[0].destination,
        text(&tree.path().join("a 3.txt"))
    );
}

#[test]
fn destination_name_applies_to_internal_moves_and_copies() {
    let tree = TestDir::new("import-dest-name");
    tree.file("one.txt", b"one");
    tree.dir("target");
    let root = root(&tree);

    let stored = foldgraph::core::plan::plan_ops(
        &root,
        "root-1",
        vec![Operation::Move {
            source: text(&tree.path().join("one.txt")),
            destination_dir: text(&tree.path().join("target")),
            destination_name: Some("renamed.txt".to_owned()),
        }],
        NOW,
        &same_volume as &dyn VolumeProbe,
    )
    .expect("plan move with destination name");
    assert_eq!(
        stored.plan.steps[0].destination,
        text(&tree.path().join("target/renamed.txt"))
    );

    let trash = FakeTrash::new();
    apply(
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
    .expect("apply");
    assert_eq!(
        fs::read(tree.path().join("target/renamed.txt")).expect("renamed"),
        b"one"
    );
}

#[test]
fn app_state_only_plans_indices_from_the_recorded_drop_batch() {
    let external = TestDir::new("import-state-ext");
    let source = external.file("dropped.txt", b"state");
    let tree = TestDir::new("import-state-root");
    tree.dir("inbox");
    let data = TestDir::new("import-state-data");
    let state = AppState::new(data.path());
    let info = state.open_root(tree.path()).expect("open root");

    let error = state
        .plan_import(
            &info.root_id,
            "not-a-batch",
            &text(&tree.path().join("inbox")),
            "move",
            items(&[0]),
        )
        .expect_err("unknown drop batch");
    assert!(
        error.contains("unknown or expired drop batch"),
        "error: {error}"
    );

    let drop_id = state.record_drop(vec![source.clone(), source.clone()]);
    let plan = state
        .plan_import(
            &info.root_id,
            &drop_id,
            &text(&tree.path().join("inbox")),
            "move",
            items(&[0]),
        )
        .expect("plan through AppState");
    assert_eq!(plan.steps.len(), 1);

    let result = state
        .apply_plan(&info.root_id, &plan.plan_id, "user", "user", |_| {})
        .expect("apply through AppState");
    assert_eq!(result.completed, 1);
    assert_eq!(
        fs::read(tree.path().join("inbox/dropped.txt")).expect("moved"),
        b"state"
    );

    state
        .undo(&info.root_id, &result.undo_token.expect("token"))
        .expect("undo through AppState");
    assert_eq!(fs::read(&source).expect("source restored"), b"state");
}
