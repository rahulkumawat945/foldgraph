//! Journal: JSONL format, rotation, corrupt-line tolerance, and the
//! newest-first tail.

mod fixtures;

use std::fs;

use fixtures::TestDir;
use foldgraph::core::journal::{journal_path, timestamp_now, Journal, JournalEntry};
use foldgraph::state::AppState;

fn entry(index: u32) -> JournalEntry {
    JournalEntry {
        timestamp: timestamp_now(),
        actor: "user".to_owned(),
        plan_id: "plan-1".to_owned(),
        step: index,
        operation: "move".to_owned(),
        source: format!("/root/file-{index}.txt"),
        destination: format!("/root/target/file-{index}.txt"),
        result: "completed".to_owned(),
        error: None,
        undo_token: Some("token-1".to_owned()),
    }
}

#[test]
fn appends_jsonl_with_rfc3339_timestamps_and_tails_newest_first() {
    let data = TestDir::new("journal-append");
    let journal = Journal::new(data.path());

    journal
        .append_batch(&[entry(0), entry(1), entry(2)])
        .expect("append journal");

    let contents = fs::read_to_string(journal_path(data.path())).expect("journal file");
    assert_eq!(contents.lines().count(), 3);
    for line in contents.lines() {
        let parsed: JournalEntry = serde_json::from_str(line).expect("parse line");
        chrono::DateTime::parse_from_rfc3339(&parsed.timestamp).expect("RFC3339 timestamp");
    }

    let newest = journal.tail(2);
    assert_eq!(newest.len(), 2);
    assert_eq!(newest[0].step, 2);
    assert_eq!(newest[1].step, 1);

    let value = serde_json::to_value(entry(0)).expect("serialize entry");
    assert!(value.get("planId").is_some());
    assert!(value.get("undoToken").is_some());
}

#[test]
fn rotates_at_the_injected_threshold() {
    let data = TestDir::new("journal-rotate");
    let journal = Journal::with_limit(data.path(), 1);

    journal.append_batch(&[entry(0)]).expect("first append");
    journal.append_batch(&[entry(1)]).expect("second append");

    assert!(journal.rotated_file().exists(), "old journal rotated");
    let rotated = fs::read_to_string(journal.rotated_file()).expect("rotated file");
    let current = fs::read_to_string(journal.file()).expect("current file");
    assert_eq!(rotated.lines().count(), 1);
    assert_eq!(current.lines().count(), 1);

    let newest = journal.tail(10);
    assert_eq!(newest.len(), 1);
    assert_eq!(newest[0].step, 1);
}

#[test]
fn skips_corrupt_lines_and_missing_files() {
    let data = TestDir::new("journal-corrupt");
    let journal = Journal::new(data.path());

    assert!(journal.tail(10).is_empty());

    fs::write(
        journal.file(),
        format!(
            "{}\nnot json at all\n{}\n",
            serde_json::to_string(&entry(0)).expect("json"),
            serde_json::to_string(&entry(1)).expect("json")
        ),
    )
    .expect("write journal");

    let tail = journal.tail(10);
    assert_eq!(tail.len(), 2);
    assert_eq!(tail[0].step, 1);
    assert_eq!(tail[1].step, 0);
    assert!(journal.tail(0).is_empty());
}

#[test]
fn journal_failures_do_not_fail_the_operation() {
    let tree = TestDir::new("journal-failure-tree");
    tree.file("a.txt", b"a");
    tree.dir("target");

    // A file where the app-data directory should be makes every journal write
    // fail.
    let data = TestDir::new("journal-failure-data");
    let blocked = data.path().join("blocked");
    fs::write(&blocked, b"not a directory").expect("blocked path");

    let state = AppState::new(&blocked);
    let info = state.open_root(tree.path()).expect("open root");
    let plan = state
        .plan_ops(
            &info.root_id,
            vec![foldgraph::core::plan::Operation::Move {
                source: tree.path().join("a.txt").to_string_lossy().into_owned(),
                destination_dir: tree.path().join("target").to_string_lossy().into_owned(),
                destination_name: None,
            }],
        )
        .expect("plan");
    let result = state
        .apply_plan(&info.root_id, &plan.plan_id, "user", "user", |_| {})
        .expect("apply succeeds despite journal failure");
    assert_eq!(result.completed, 1);
    assert!(tree.path().join("target/a.txt").exists());
}
