//! End-to-end acceptance flow through `AppState`: plan, conflict, apply,
//! journal, and a 50-item undo.

mod fixtures;

use std::fs;
use std::path::Path;
use std::sync::Arc;

use fixtures::TestDir;
use foldgraph::core::plan::{Conflict, Operation};
use foldgraph::core::watch::FsSink;
use foldgraph::state::AppState;

fn text(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

#[test]
fn plan_shows_conflicts_and_apply_is_rejected_without_mutation() {
    let tree = TestDir::new("flow-conflict");
    tree.file("report.txt", b"new");
    tree.dir("archive");
    tree.file("archive/report.txt", b"old");

    let data = TestDir::new("flow-conflict-data");
    let state = AppState::new(data.path());
    let info = state.open_root(tree.path()).expect("open root");

    let plan = state
        .plan_ops(
            &info.root_id,
            vec![Operation::Move {
                source: text(&tree.path().join("report.txt")),
                destination_dir: text(&tree.path().join("archive")),
                destination_name: None,
            }],
        )
        .expect("plan");

    assert_eq!(plan.steps.len(), 1);
    assert_eq!(plan.steps[0].conflict, Some(Conflict::Exists));

    let error = state
        .apply_plan(&info.root_id, &plan.plan_id, "user", "user", |_| {})
        .expect_err("apply must reject an unresolved conflict");
    assert!(error.contains("unresolved conflicts"), "error: {error}");

    assert_eq!(
        fs::read(tree.path().join("report.txt")).expect("source intact"),
        b"new"
    );
    assert_eq!(
        fs::read(tree.path().join("archive/report.txt")).expect("destination intact"),
        b"old"
    );
    assert!(
        state.journal_tail(10).is_empty(),
        "a rejected plan writes no journal"
    );
}

#[test]
fn applies_and_undoes_a_fifty_item_batch_through_app_state() {
    let tree = TestDir::new("flow-fifty");
    tree.dir("batch");
    tree.dir("dest");
    for index in 0..50 {
        tree.file(&format!("batch/file-{index:02}.txt"), b"x");
    }

    let data = TestDir::new("flow-fifty-data");
    let state = AppState::new(data.path());
    let info = state.open_root(tree.path()).expect("open root");

    let ops: Vec<Operation> = (0..50)
        .map(|index| Operation::Move {
            source: text(&tree.path().join(format!("batch/file-{index:02}.txt"))),
            destination_dir: text(&tree.path().join("dest")),
            destination_name: None,
        })
        .collect();

    let plan = state.plan_ops(&info.root_id, ops).expect("plan");
    assert_eq!(plan.steps.len(), 50);

    let mut statuses = Vec::new();
    let result = state
        .apply_plan(&info.root_id, &plan.plan_id, "user", "user", |progress| {
            statuses.push(progress.status);
        })
        .expect("apply");

    assert_eq!(result.completed, 50);
    assert_eq!(result.failed, 0);
    assert_eq!(result.errors.len(), 0);
    assert_eq!(statuses.len(), 50);
    assert!(statuses.iter().all(|status| status == "completed"));
    let token = result.undo_token.clone().expect("undo token");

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

    let journal_file = data.path().join("journal.jsonl");
    let journal_lines = fs::read_to_string(&journal_file)
        .expect("journal file")
        .lines()
        .count();
    assert_eq!(journal_lines, 50);
    let tail = state.journal_tail(500);
    assert_eq!(tail.len(), 50);
    assert!(tail
        .iter()
        .all(|entry| entry.undo_token.as_deref() == Some(&token)));

    state.undo(&info.root_id, &token).expect("undo the batch");
    assert_eq!(
        fs::read_dir(tree.path().join("batch"))
            .expect("batch")
            .count(),
        50,
        "all files restored"
    );
    assert_eq!(
        fs::read_dir(tree.path().join("dest"))
            .expect("dest")
            .count(),
        0
    );

    let error = state
        .undo(&info.root_id, &token)
        .expect_err("the token is consumed");
    assert!(
        error.contains("unknown or already used"),
        "unexpected error: {error}"
    );
}

#[test]
fn stop_before_apply_skips_every_step_through_app_state() {
    let tree = TestDir::new("flow-stop");
    tree.dir("batch");
    tree.dir("dest");
    for index in 0..5 {
        tree.file(&format!("batch/stop-{index}.txt"), b"x");
    }

    let data = TestDir::new("flow-stop-data");
    let state = AppState::new(data.path());
    let info = state.open_root(tree.path()).expect("open root");
    let ops: Vec<Operation> = (0..5)
        .map(|index| Operation::Move {
            source: text(&tree.path().join(format!("batch/stop-{index}.txt"))),
            destination_dir: text(&tree.path().join("dest")),
            destination_name: None,
        })
        .collect();
    let plan = state.plan_ops(&info.root_id, ops).expect("plan the batch");

    state.stop_plan(&plan.plan_id);
    let mut statuses = Vec::new();
    let result = state
        .apply_plan(&info.root_id, &plan.plan_id, "user", "user", |progress| {
            statuses.push(progress.status);
        })
        .expect("apply");

    assert_eq!(result.completed, 0);
    assert_eq!(result.failed, 0);
    assert!(result.undo_token.is_none());
    assert_eq!(statuses, vec!["skipped"; 5]);
    assert_eq!(
        fs::read_dir(tree.path().join("batch"))
            .expect("batch")
            .count(),
        5,
        "nothing moved after a stop request"
    );
}

#[test]
fn unknown_plans_and_tokens_fail_with_readable_errors() {
    let tree = TestDir::new("flow-unknown");
    tree.file("a.txt", b"a");
    let data = TestDir::new("flow-unknown-data");
    let state = AppState::new(data.path());
    let info = state.open_root(tree.path()).expect("open root");

    let error = state
        .apply_plan(&info.root_id, "missing-plan", "user", "user", |_| {})
        .expect_err("unknown plan");
    assert!(error.contains("unknown plan"), "error: {error}");

    let error = state
        .undo(&info.root_id, "missing-token")
        .expect_err("unknown token");
    assert!(error.contains("unknown or already used"), "error: {error}");

    let error = state
        .apply_plan(&info.root_id, "missing-plan", "robot", "robot", |_| {})
        .expect_err("unknown approval");
    assert!(error.contains("unknown approval"), "error: {error}");
}

#[test]
fn deleting_the_open_root_errors_but_close_still_succeeds() {
    let tree = TestDir::new("flow-root-gone");
    tree.file("a.txt", b"a");
    let data = TestDir::new("flow-root-gone-data");
    let state = AppState::new(data.path());
    let info = state.open_root(tree.path()).expect("open root");

    fs::remove_dir_all(tree.path()).expect("delete the root");

    let error = state
        .list_children(&info.root_id, &text(tree.path()))
        .expect_err("the root is gone");
    assert!(
        error.contains("does not exist")
            || error.to_lowercase().contains("no such file")
            || error.to_lowercase().contains("cannot access"),
        "unexpected error: {error}"
    );
    state
        .close_root(&info.root_id)
        .expect("closing a vanished root still succeeds");
}

#[test]
fn watch_dirs_registers_the_root_and_children_and_close_clears_them() {
    let tree = TestDir::new("flow-watch");
    let alpha = tree.dir("alpha");
    let beta = tree.dir("beta");
    let data = TestDir::new("flow-watch-data");
    let state = AppState::new(data.path());
    let info = state.open_root(tree.path()).expect("open root");
    let sink: FsSink = Arc::new(|_| {});

    // Duplicate input is deduped; the root is always included.
    let watched = state
        .watch_dirs(
            &info.root_id,
            &[text(&alpha), text(&alpha), text(&beta), text(&alpha)],
            Arc::clone(&sink),
        )
        .expect("register watches");
    let root_path = fs::canonicalize(tree.path()).expect("canonical root");
    let alpha_path = fs::canonicalize(&alpha).expect("canonical alpha");
    let beta_path = fs::canonicalize(&beta).expect("canonical beta");
    assert_eq!(watched.len(), 3, "root + alpha + beta: {watched:?}");
    assert!(watched.contains(&root_path));
    assert!(watched.contains(&alpha_path));
    assert!(watched.contains(&beta_path));

    state.close_root(&info.root_id).expect("close");
    assert!(
        state.watched_dirs(&info.root_id).is_empty(),
        "close drops the watcher"
    );
}

#[cfg(unix)]
#[test]
fn watch_dirs_skips_symlinked_directories() {
    let tree = TestDir::new("flow-watch-link");
    let alpha = tree.dir("alpha");
    let link = tree.symlink(&alpha, "link");
    let data = TestDir::new("flow-watch-link-data");
    let state = AppState::new(data.path());
    let info = state.open_root(tree.path()).expect("open root");
    let sink: FsSink = Arc::new(|_| {});

    let watched = state
        .watch_dirs(&info.root_id, &[text(&link), text(&alpha)], sink)
        .expect("register watches");
    let link_path = fs::canonicalize(&link).expect("canonical link target");
    assert!(
        watched.contains(&link_path),
        "the link's target is watched because alpha was also requested"
    );
    assert!(!watched.contains(&link), "the link itself is never watched");
}
