mod fixtures;

use fixtures::TestDir;
use foldgraph::state::AppState;

#[test]
fn details_report_permissions_size_and_modified_time() {
    let tree = TestDir::new("inspect-details");
    tree.file("notes.txt", b"hello inspector");
    let data = TestDir::new("inspect-appdata");
    let state = AppState::new(data.path());
    let root = state.open_root(tree.path()).expect("open root");

    let details = state
        .node_details(
            &root.root_id,
            &tree.path().join("notes.txt").to_string_lossy(),
        )
        .expect("file details");
    assert_eq!(details.size, Some(15));
    assert!(details.modified_at.is_some());
    assert!(details.symlink_target.is_none());
    assert!(
        details.permissions.starts_with('-'),
        "file mode: {}",
        details.permissions
    );

    let folder = state.node_details(&root.root_id, "").expect("root details");
    assert_eq!(folder.size, None);
    assert!(
        folder.permissions.starts_with('d'),
        "folder mode: {}",
        folder.permissions
    );
}

#[cfg(unix)]
#[test]
fn details_describe_the_link_and_open_refuses_its_outside_target() {
    use std::os::unix::fs::symlink;

    let tree = TestDir::new("inspect-link");
    tree.dir("inside");
    let outside = TestDir::new("inspect-link-outside");
    outside.file("secret.txt", b"secret");
    let link = tree.path().join("outside-link");
    symlink(outside.path().join("secret.txt"), &link).expect("escape link");
    symlink(tree.path().join("inside"), tree.path().join("inside-link")).expect("inside link");

    let data = TestDir::new("inspect-link-appdata");
    let state = AppState::new(data.path());
    let root = state.open_root(tree.path()).expect("open root");
    let link_text = link.to_string_lossy().into_owned();

    let details = state
        .node_details(&root.root_id, &link_text)
        .expect("link details");
    let expected_target = outside
        .path()
        .join("secret.txt")
        .to_string_lossy()
        .into_owned();
    assert_eq!(
        details.symlink_target.as_deref(),
        Some(expected_target.as_str())
    );
    assert!(
        details.permissions.starts_with('l'),
        "link mode: {}",
        details.permissions
    );
    assert_eq!(details.size, Some(6));

    let escape_error = state
        .open_path(&root.root_id, &link_text)
        .expect_err("escaping link must not open");
    assert!(
        escape_error.contains("outside the open root"),
        "unexpected error: {escape_error}"
    );

    let inside_text = tree
        .path()
        .join("inside-link")
        .to_string_lossy()
        .into_owned();
    let inside_details = state
        .node_details(&root.root_id, &inside_text)
        .expect("inside link details");
    assert!(inside_details.symlink_target.is_some());
}

#[test]
fn missing_paths_are_reported_without_panicking() {
    let tree = TestDir::new("inspect-missing");
    let data = TestDir::new("inspect-missing-appdata");
    let state = AppState::new(data.path());
    let root = state.open_root(tree.path()).expect("open root");

    let missing = tree.path().join("does-not-exist.txt");
    let error = state
        .node_details(&root.root_id, &missing.to_string_lossy())
        .expect_err("missing path");
    assert!(
        error.contains("does not exist"),
        "unexpected error: {error}"
    );

    let error = state
        .reveal(&root.root_id, &missing.to_string_lossy())
        .expect_err("missing reveal");
    assert!(
        error.contains("does not exist"),
        "unexpected error: {error}"
    );
}

#[test]
fn outside_paths_are_rejected_before_the_os_is_asked() {
    let tree = TestDir::new("inspect-outside");
    let outside = TestDir::new("inspect-outside-target");
    outside.file("secret.txt", b"secret");
    let data = TestDir::new("inspect-outside-appdata");
    let state = AppState::new(data.path());
    let root = state.open_root(tree.path()).expect("open root");
    let outside_text = outside
        .path()
        .join("secret.txt")
        .to_string_lossy()
        .into_owned();

    for error in [
        state
            .node_details(&root.root_id, &outside_text)
            .expect_err("details"),
        state
            .reveal(&root.root_id, &outside_text)
            .expect_err("reveal"),
        state
            .open_path(&root.root_id, &outside_text)
            .expect_err("open"),
    ] {
        assert!(
            error.contains("outside the open root"),
            "unexpected error: {error}"
        );
    }

    let error = state
        .node_details("root-nope", &outside_text)
        .expect_err("unknown root");
    assert!(error.contains("unknown root"), "unexpected error: {error}");
}
