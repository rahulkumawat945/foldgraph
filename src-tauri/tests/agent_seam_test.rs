//! The M3 agent seam through `AppState`: an in-process client uses exactly the
//! commands the renderer uses to snapshot, plan, review conflicts, apply with
//! user or automation approval, read the journal, and undo.

mod fixtures;

use std::fs;
use std::path::Path;

use fixtures::TestDir;
use foldgraph::core::plan::{Conflict, Operation};
use foldgraph::core::scan::MAX_SNAPSHOT_DEPTH;
use foldgraph::state::AppState;

fn text(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

fn move_op(source: &Path, destination_dir: &Path, destination_name: Option<&str>) -> Operation {
    Operation::Move {
        source: text(source),
        destination_dir: text(destination_dir),
        destination_name: destination_name.map(str::to_owned),
    }
}

#[test]
fn in_process_client_queries_plans_approves_reads_the_journal_and_undoes() {
    let tree = TestDir::new("seam-flow");
    tree.file("report.txt", b"new");
    tree.dir("archive");
    tree.file("archive/report.txt", b"old");
    let data = TestDir::new("seam-flow-data");
    let state = AppState::new(data.path());
    let root = state.open_root(tree.path()).expect("open root");
    let root_id = root.root_id.as_str();

    // 1. Query the graph through the snapshot command.
    let snapshot = state.snapshot(root_id, 2).expect("snapshot");
    assert_eq!(snapshot.root_id, root_id);
    assert_eq!(snapshot.depth, 2);
    let report = snapshot
        .root
        .children
        .iter()
        .find(|child| child.node.name == "report.txt")
        .expect("snapshot contains report.txt");
    assert_eq!(report.node.size, Some(3));

    // 2. Plan a move that collides with an existing destination.
    let plan = state
        .plan_ops(
            root_id,
            vec![move_op(
                &tree.path().join("report.txt"),
                &tree.path().join("archive"),
                None,
            )],
        )
        .expect("plan the move");
    assert_eq!(plan.steps[0].conflict, Some(Conflict::Exists));
    assert_eq!(
        plan.steps[0].source_bytes,
        Some(3),
        "regular files report bytes involved"
    );

    // An unresolved conflict is refused with the same user approval the UI
    // uses; nothing mutates.
    let error = state
        .apply_plan(root_id, &plan.plan_id, "user", "user", |_| {})
        .expect_err("a conflicted plan must not apply");
    assert!(error.contains("unresolved conflicts"), "error: {error}");
    assert_eq!(
        fs::read(tree.path().join("archive/report.txt")).expect("destination intact"),
        b"old"
    );

    // 3. Re-plan with the Keep Both name, then apply with user approval.
    let plan = state
        .plan_ops(
            root_id,
            vec![move_op(
                &tree.path().join("report.txt"),
                &tree.path().join("archive"),
                Some("report 2.txt"),
            )],
        )
        .expect("re-plan the move");
    assert_eq!(plan.steps[0].conflict, None);
    let result = state
        .apply_plan(root_id, &plan.plan_id, "user", "user", |_| {})
        .expect("apply with user approval");
    assert_eq!(result.completed, 1);
    assert_eq!(result.failed, 0);
    let token = result.undo_token.clone().expect("undo token");
    assert_eq!(
        fs::read(tree.path().join("archive/report 2.txt")).expect("moved file"),
        b"new"
    );
    assert!(!tree.path().join("report.txt").exists());

    // 4. The journal records the same plan, actor, result, and undo token.
    let tail = state.journal_tail(10);
    assert_eq!(tail.len(), 1);
    assert_eq!(tail[0].plan_id, plan.plan_id);
    assert_eq!(tail[0].actor, "user");
    assert_eq!(tail[0].operation, "move");
    assert_eq!(tail[0].result, "completed");
    assert_eq!(tail[0].undo_token.as_deref(), Some(token.as_str()));
    assert!(data.path().join("journal.jsonl").is_file());

    // 5. Undo through the same state and token.
    state.undo(root_id, &token).expect("undo the batch");
    assert_eq!(
        fs::read(tree.path().join("report.txt")).expect("source restored"),
        b"new"
    );
    assert!(!tree.path().join("archive/report 2.txt").exists());
}

#[test]
fn automation_is_refused_by_default_and_persists_after_the_user_enables_it() {
    let tree = TestDir::new("seam-automation");
    tree.file("a.txt", b"a");
    tree.dir("target");
    let data = TestDir::new("seam-automation-data");
    let state = AppState::new(data.path());
    let root = state.open_root(tree.path()).expect("open root");
    let root_id = root.root_id.as_str();

    let settings = state.root_settings(root_id).expect("root settings");
    assert!(!settings.automation_enabled, "default is off");

    let plan = state
        .plan_ops(
            root_id,
            vec![move_op(
                &tree.path().join("a.txt"),
                &tree.path().join("target"),
                None,
            )],
        )
        .expect("plan");

    let error = state
        .apply_plan(root_id, &plan.plan_id, "automation", "agent", |_| {})
        .expect_err("automation is off by default");
    assert!(
        error.contains("automation is not enabled"),
        "error: {error}"
    );
    assert!(tree.path().join("a.txt").exists());

    // An unknown root is reported before the approval gate.
    let error = state
        .apply_plan("root-missing", &plan.plan_id, "automation", "agent", |_| {})
        .expect_err("unknown root");
    assert!(error.contains("unknown root"), "error: {error}");

    // Only the user-facing settings command can enable automation.
    let settings = state
        .set_root_automation(root_id, true)
        .expect("enable automation");
    assert!(settings.automation_enabled);
    assert!(state.automation_enabled(root_id));

    let result = state
        .apply_plan(root_id, &plan.plan_id, "automation", "agent", |_| {})
        .expect("automation apply");
    assert_eq!(result.completed, 1);
    assert!(!tree.path().join("a.txt").exists());

    // A new AppState over the same app data loads the persisted opt-in.
    let reloaded = AppState::new(data.path());
    let reopened = reloaded.open_root(tree.path()).expect("reopen root");
    assert!(
        reloaded
            .root_settings(&reopened.root_id)
            .expect("reloaded settings")
            .automation_enabled,
        "enabling automation must survive a restart"
    );

    // Disabling persists too.
    reloaded
        .set_root_automation(&reopened.root_id, false)
        .expect("disable automation");
    let again = AppState::new(data.path());
    let reopened = again.open_root(tree.path()).expect("reopen root");
    assert!(
        !again
            .root_settings(&reopened.root_id)
            .expect("settings after disable")
            .automation_enabled
    );
}

#[cfg(unix)]
#[test]
fn snapshot_command_is_depth_capped_and_skips_symlinks() {
    use std::os::unix::fs::symlink;

    let tree = TestDir::new("seam-snapshot");
    tree.file("a/b/c/d/e/file.txt", b"deep");
    symlink(tree.path(), tree.path().join("loop")).expect("loop symlink");
    let data = TestDir::new("seam-snapshot-data");
    let state = AppState::new(data.path());
    let root = state.open_root(tree.path()).expect("open root");

    let snapshot = state
        .snapshot(&root.root_id, 20)
        .expect("snapshot through the bus");
    assert_eq!(snapshot.depth, MAX_SNAPSHOT_DEPTH);

    let deep = snapshot
        .root
        .children
        .iter()
        .find(|child| child.node.name == "a")
        .expect("a");
    let b = deep.children.first().expect("b");
    let c = b.children.first().expect("c");
    let d = c.children.first().expect("d");
    assert!(d.children.is_empty(), "level 5 is beyond the cap");

    let json = serde_json::to_string(&snapshot).expect("serialize snapshot");
    assert!(!json.contains("\"loop\""), "symlinks are skipped");
    assert!(!json.contains("\"isSymlink\":true"));
}
