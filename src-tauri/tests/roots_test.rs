mod fixtures;

use std::fs;

use fixtures::{build_small_tree, TestDir};
use foldgraph::state::AppState;

#[test]
fn opens_lists_snapshots_and_closes_a_temp_root() {
    let tree = build_small_tree();
    let data = TestDir::new("appdata");
    let state = AppState::new(data.path());

    let info = state.open_root(tree.path()).expect("open root");
    assert_eq!(info.path, tree.path_string());

    let listing = state
        .list_children(&info.root_id, "")
        .expect("list children");
    assert!(listing.nodes.iter().any(|node| node.name == "alpha"));
    assert_eq!(listing.nodes.len(), listing.total as usize);

    let snap = state.snapshot(&info.root_id, 2).expect("snapshot");
    assert_eq!(snap.root_id, info.root_id);
    assert!(snap.node_count >= 4);

    let recents_file = data.path().join("recents.json");
    let recents_json = fs::read_to_string(&recents_file).expect("recents file");
    assert!(recents_json.contains(&info.root_id));
    assert!(recents_json.contains(&info.path));

    state.close_root(&info.root_id).expect("close root");
    assert!(state.list_children(&info.root_id, "").is_err());
}

#[test]
fn recents_are_capped_and_the_last_root_reopens_on_launch() {
    let base = TestDir::new("recents");
    let data = TestDir::new("recents-appdata");
    let state = AppState::new(data.path());

    for index in 0..11 {
        let root = base.dir(&format!("root-{index}"));
        state.open_root(root).expect("open root");
    }

    let recents = state.recents();
    assert_eq!(recents.len(), 10);
    assert_eq!(
        recents[0].path,
        base.path().join("root-10").to_string_lossy()
    );
    assert!(!recents.iter().any(|info| info.path.ends_with("root-0")));
    drop(state);

    // A fresh launch re-attaches the last root without touching recents.
    let relaunched = AppState::new(data.path());
    let recents = relaunched.recents();
    assert_eq!(recents.len(), 10);
    assert_eq!(
        recents[0].path,
        base.path().join("root-10").to_string_lossy()
    );
    let listing = relaunched
        .list_children(&recents[0].root_id, "")
        .expect("last root is open again");
    assert!(listing.nodes.is_empty());
}

#[test]
fn opening_the_same_root_twice_does_not_duplicate_recents() {
    let tree = TestDir::new("dedupe");
    let data = TestDir::new("dedupe-appdata");
    let state = AppState::new(data.path());

    let first = state.open_root(tree.path()).expect("first open");
    let second = state.open_root(tree.path()).expect("second open");

    assert_eq!(first.root_id, second.root_id);
    assert_eq!(state.recents().len(), 1);
    assert_eq!(state.recents()[0].path, tree.path_string());
}

#[test]
fn closing_the_last_root_stops_launch_reopen() {
    let tree = TestDir::new("close-last");
    let data = TestDir::new("close-last-appdata");
    let state = AppState::new(data.path());
    let info = state.open_root(tree.path()).expect("open");
    state.close_root(&info.root_id).expect("close");
    drop(state);

    let relaunched = AppState::new(data.path());
    let recents = relaunched.recents();
    assert_eq!(recents.len(), 1, "closed root stays in recents");
    assert!(
        relaunched.list_children(&recents[0].root_id, "").is_err(),
        "closed root must not be auto-opened"
    );
}

#[test]
fn corrupt_recents_do_not_break_launch() {
    let data = TestDir::new("corrupt-appdata");
    fs::create_dir_all(data.path()).expect("app data dir");
    fs::write(data.path().join("recents.json"), b"{ not json").expect("corrupt recents");

    let state = AppState::new(data.path());
    assert!(state.recents().is_empty());

    let tree = TestDir::new("corrupt-root");
    let info = state.open_root(tree.path()).expect("open after corruption");
    assert!(!state.recents().is_empty());
    assert_eq!(state.recents()[0].root_id, info.root_id);

    let rewritten = fs::read_to_string(data.path().join("recents.json")).expect("rewritten");
    assert!(rewritten.contains(&info.root_id));
}

#[test]
fn current_root_is_the_reattached_last_root() {
    let tree = TestDir::new("current-root");
    let data = TestDir::new("current-root-appdata");
    let state = AppState::new(data.path());
    assert!(state.current_root().is_none(), "fresh profile has no root");

    let info = state.open_root(tree.path()).expect("open");
    let current = state.current_root().expect("current root");
    assert_eq!(current.root_id, info.root_id);
    assert_eq!(current.path, info.path);
    drop(state);

    let relaunched = AppState::new(data.path());
    let current = relaunched.current_root().expect("reattached last root");
    assert_eq!(current.root_id, info.root_id);
    assert_eq!(current.path, info.path);
    assert_eq!(
        current.name,
        tree.path()
            .file_name()
            .expect("fixture name")
            .to_string_lossy()
    );
    relaunched
        .list_children(&current.root_id, "")
        .expect("reattached root is usable");
}

#[test]
fn closing_the_last_root_clears_current_root() {
    let tree = TestDir::new("current-close");
    let data = TestDir::new("current-close-appdata");
    let state = AppState::new(data.path());
    let info = state.open_root(tree.path()).expect("open");
    state.close_root(&info.root_id).expect("close");
    assert!(state.current_root().is_none());
    drop(state);

    let relaunched = AppState::new(data.path());
    assert!(relaunched.current_root().is_none());
    assert!(relaunched.list_children(&info.root_id, "").is_err());
}

#[test]
fn unknown_root_ids_produce_readable_errors() {
    let data = TestDir::new("unknown-appdata");
    let state = AppState::new(data.path());

    let error = state
        .list_children("root-nope", "")
        .expect_err("unknown root");
    assert!(error.contains("unknown root"), "unexpected error: {error}");
    assert!(error.contains("root-nope"));
}

#[test]
fn root_ids_are_stable_for_a_path() {
    use foldgraph::core::roots::root_id_for_path;

    let tree = TestDir::new("ids");
    let first = root_id_for_path(tree.path());
    let second = root_id_for_path(tree.path());
    assert_eq!(first, second);
    assert!(first.starts_with("root-"));
    assert_ne!(first, root_id_for_path(&tree.path().join("other")));
}
