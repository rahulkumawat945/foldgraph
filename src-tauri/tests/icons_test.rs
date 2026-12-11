mod fixtures;

use fixtures::{build_small_tree, TestDir};
use foldgraph::state::AppState;

#[test]
fn returns_data_urls_for_files_and_folders_and_caches_them() {
    let tree = build_small_tree();
    let data = TestDir::new("icons-appdata");
    let state = AppState::new(data.path());
    let info = state.open_root(tree.path()).expect("open root");

    let file = tree.path().join("hello world.txt");
    let first = state
        .get_icon(&info.root_id, &file.to_string_lossy())
        .expect("file icon");
    assert!(
        first.starts_with("data:image/png;base64,")
            || first.starts_with("data:image/svg+xml;base64,"),
        "unexpected icon URL: {}",
        &first[..first.len().min(40)]
    );

    let second = state
        .get_icon(&info.root_id, &file.to_string_lossy())
        .expect("cached icon");
    assert_eq!(first, second);

    let folder = state
        .get_icon(&info.root_id, &tree.path().join("alpha").to_string_lossy())
        .expect("folder icon");
    assert!(folder.starts_with("data:image/"));
}

#[test]
fn rejects_icons_outside_the_root() {
    let tree = build_small_tree();
    let outside = TestDir::new("icons-outside");
    let outside_file = outside.file("hosts", b"outside");
    let data = TestDir::new("icons-outside-appdata");
    let state = AppState::new(data.path());
    let info = state.open_root(tree.path()).expect("open root");

    let error = state
        .get_icon(&info.root_id, &outside_file.to_string_lossy())
        .expect_err("outside path must be rejected");
    assert!(
        error.contains("outside the open root"),
        "unexpected error: {error}"
    );
}

#[test]
fn missing_icons_fail_readably() {
    let tree = build_small_tree();
    let data = TestDir::new("icons-missing-appdata");
    let state = AppState::new(data.path());
    let info = state.open_root(tree.path()).expect("open root");

    let error = state
        .get_icon(
            &info.root_id,
            &tree.path().join("not-here.txt").to_string_lossy(),
        )
        .expect_err("missing path must fail");
    assert!(
        error.contains("does not exist"),
        "unexpected error: {error}"
    );
}
