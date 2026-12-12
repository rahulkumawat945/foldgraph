mod fixtures;

use std::path::Path;
use std::sync::mpsc;
use std::thread;
use std::time::Duration;

use fixtures::{build_flags_tree, build_many_tree, build_small_tree, TestDir};
use foldgraph::core::path_safety::RootDir;
use foldgraph::core::scan::{
    list_children, snapshot, DirListing, NodeDto, NodeKind, SnapshotNode, DEFAULT_ENTRY_LIMIT,
    MAX_SNAPSHOT_DEPTH, MAX_SNAPSHOT_NODES,
};

fn root_for(tree: &TestDir) -> RootDir {
    RootDir::new(tree.path()).expect("root dir")
}

fn node<'a>(listing: &'a DirListing, name: &str) -> &'a NodeDto {
    listing
        .nodes
        .iter()
        .find(|node| node.name == name)
        .unwrap_or_else(|| panic!("missing node {name:?} in {:?}", names(listing)))
}

fn names(listing: &DirListing) -> Vec<&str> {
    listing
        .nodes
        .iter()
        .map(|node| node.name.as_str())
        .collect()
}

fn child<'a>(node: &'a SnapshotNode, name: &str) -> Option<&'a SnapshotNode> {
    node.children.iter().find(|child| child.node.name == name)
}

fn count_nodes(node: &SnapshotNode) -> u32 {
    1 + node.children.iter().map(count_nodes).sum::<u32>()
}

#[test]
fn lists_one_level_with_flags_and_unicode() {
    let tree = build_flags_tree();
    let root = root_for(&tree);
    let listing = list_children(&root, Path::new(""), DEFAULT_ENTRY_LIMIT).expect("listing");

    assert_eq!(listing.total as usize, listing.nodes.len());
    assert!(!listing.truncated);

    let alpha = node(&listing, "alpha");
    assert_eq!(alpha.kind, NodeKind::Folder);
    assert_eq!(alpha.has_children, Some(true));
    assert_eq!(alpha.child_count, Some(2));
    assert_eq!(
        alpha.parent_id.as_deref(),
        Some(tree.path_string().as_str())
    );
    assert_eq!(alpha.path, tree.path().join("alpha").to_string_lossy());

    // Listing is one level only: grandchildren never appear.
    assert!(!names(&listing).contains(&"one.txt"));

    let beta = node(&listing, "beta");
    assert_eq!(beta.child_count, Some(1));

    let file = node(&listing, "hello world.txt");
    assert_eq!(file.kind, NodeKind::File);
    assert_eq!(file.size, Some(5));
    assert!(file.modified_at.is_some());
    assert_eq!(file.has_children, None);
    assert_eq!(file.child_count, None);

    let unicode = node(&listing, "café ☕.txt");
    assert_eq!(unicode.size, Some(2));
    assert_eq!(unicode.name, "café ☕.txt");

    assert!(node(&listing, ".hidden").is_hidden);

    let package = node(&listing, "Demo.app");
    assert_eq!(package.kind, NodeKind::File);
    assert!(package.is_package);
    assert_eq!(package.size, None);
    assert_eq!(package.has_children, None);
    assert_eq!(package.child_count, None);

    #[cfg(unix)]
    {
        let link = node(&listing, "loop");
        assert!(link.is_symlink);
        assert_eq!(link.kind, NodeKind::Folder);
        assert_eq!(link.has_children, Some(false));
        assert_eq!(link.child_count, None);

        let locked = node(&listing, "locked");
        let error = locked.error.as_deref().unwrap_or_else(|| {
            if std::fs::read_dir(tree.path().join("locked")).is_ok() {
                "permission not enforced for this user"
            } else {
                "missing error"
            }
        });
        assert!(
            error.contains("Permission denied")
                || error.contains("permission")
                || error.contains("not enforced"),
            "unexpected locked folder result: {error:?}"
        );
    }
}

#[test]
fn case_only_pair_survives_listing() {
    let tree = TestDir::new("case");
    tree.file("case-only.txt", b"a");
    tree.file("CASE-ONLY.txt", b"b");
    let root = root_for(&tree);
    let listing = list_children(&root, Path::new(""), DEFAULT_ENTRY_LIMIT).expect("listing");

    let matching: Vec<&NodeDto> = listing
        .nodes
        .iter()
        .filter(|node| node.name.eq_ignore_ascii_case("case-only.txt"))
        .collect();

    // APFS/HFS+ by default is case-insensitive, so the two writes can collapse
    // into one entry. On a case-sensitive volume both must be reported.
    assert!(!matching.is_empty());
    if matching.len() == 2 {
        assert_ne!(matching[0].path, matching[1].path);
    }
}

#[test]
fn caps_entries_at_500_and_reports_the_unclipped_total() {
    let tree = build_many_tree(1_000);
    let root = root_for(&tree);
    let listing = list_children(&root, Path::new("many"), DEFAULT_ENTRY_LIMIT).expect("listing");

    assert_eq!(listing.nodes.len(), 500);
    assert_eq!(listing.total, 1_000);
    assert!(listing.truncated);
    assert_eq!(listing.nodes[0].name, "file-0000.txt");
    assert_eq!(listing.nodes[499].name, "file-0499.txt");
}

#[cfg(unix)]
#[test]
fn permission_denied_is_a_readable_error_not_a_panic() {
    let tree = build_flags_tree();
    if std::fs::read_dir(tree.path().join("locked")).is_ok() {
        // Running as a privileged user: permission bits do not apply.
        return;
    }
    let root = root_for(&tree);

    let error = list_children(&root, Path::new("locked"), DEFAULT_ENTRY_LIMIT)
        .expect_err("unreadable directory must fail");
    let message = error.to_string();
    assert!(
        message.contains("locked"),
        "message lost the path: {message}"
    );
    assert!(
        message.contains("Permission denied") || message.contains("permission"),
        "message lost the OS error: {message}"
    );

    let parent = list_children(&root, Path::new(""), DEFAULT_ENTRY_LIMIT).expect("parent listing");
    let locked = node(&parent, "locked");
    assert!(locked.error.is_some());
}

#[cfg(unix)]
#[test]
fn symlink_directories_are_not_expanded() {
    let tree = build_flags_tree();
    let root = root_for(&tree);
    let error = list_children(&root, Path::new("loop"), DEFAULT_ENTRY_LIMIT)
        .expect_err("symlink directory must be refused");
    assert!(
        error.to_string().contains("symbolic link"),
        "unexpected error: {error}"
    );
}

#[test]
fn snapshot_respects_depth_and_is_stable() {
    let tree = build_small_tree();
    let root = root_for(&tree);

    let flat = snapshot(&root, "root-test", 0).expect("depth 0");
    assert!(flat.root.children.is_empty());
    assert_eq!(flat.node_count, 1);
    assert_eq!(flat.depth, 0);

    let one = snapshot(&root, "root-test", 1).expect("depth 1");
    assert!(child(&one.root, "alpha").is_some());
    let alpha = child(&one.root, "alpha").expect("alpha");
    assert!(alpha.children.is_empty(), "depth 1 must stop at children");

    let two = snapshot(&root, "root-test", 2).expect("depth 2");
    let alpha = child(&two.root, "alpha").expect("alpha");
    assert!(child(alpha, "one.txt").is_some());
    let beta = child(&two.root, "beta").expect("beta");
    let gamma = child(beta, "gamma").expect("gamma");
    assert!(gamma.children.is_empty(), "depth 2 must stop at gamma");

    let deep = snapshot(&root, "root-test", 10).expect("depth 10");
    assert_eq!(deep.depth, MAX_SNAPSHOT_DEPTH);
    let beta = child(&deep.root, "beta").expect("beta");
    let gamma = child(beta, "gamma").expect("gamma");
    assert!(child(gamma, "leaf.txt").is_some());

    let first = serde_json::to_string(&snapshot(&root, "root-test", 3).expect("snapshot a"))
        .expect("serialize a");
    let second = serde_json::to_string(&snapshot(&root, "root-test", 3).expect("snapshot b"))
        .expect("serialize b");
    assert_eq!(first, second, "snapshot JSON must be deterministic");
}

#[test]
fn snapshot_counts_every_returned_node() {
    let tree = build_small_tree();
    let root = root_for(&tree);
    let snap = snapshot(&root, "root-test", MAX_SNAPSHOT_DEPTH).expect("snapshot");

    assert_eq!(count_nodes(&snap.root), snap.node_count);
    assert!(snap.node_count < MAX_SNAPSHOT_NODES as u32);
    assert!(!snap.truncated);
}

#[test]
fn snapshot_caps_at_five_thousand_nodes_and_truncates() {
    let tree = build_many_tree(6_000);
    let root = RootDir::new(&tree.path().join("many")).expect("root");
    let snap = snapshot(&root, "root-test", MAX_SNAPSHOT_DEPTH).expect("snapshot");

    assert_eq!(snap.node_count, MAX_SNAPSHOT_NODES as u32);
    assert!(snap.truncated, "the boundary must report truncation");
    assert_eq!(count_nodes(&snap.root), snap.node_count);
}

#[test]
fn snapshot_derives_child_counts_from_collected_children() {
    let tree = build_small_tree();
    let root = root_for(&tree);
    let snap = snapshot(&root, "root-test", MAX_SNAPSHOT_DEPTH).expect("snapshot");

    let alpha = child(&snap.root, "alpha").expect("alpha");
    assert_eq!(alpha.node.child_count, Some(2));
    assert_eq!(alpha.node.has_children, Some(true));
    let beta = child(&snap.root, "beta").expect("beta");
    assert_eq!(beta.node.child_count, Some(1));

    // At the depth limit children are not collected, so the count is unknown
    // rather than a second directory read.
    let shallow = snapshot(&root, "root-test", 2).expect("shallow snapshot");
    let beta = child(&shallow.root, "beta").expect("beta");
    let gamma = child(beta, "gamma").expect("gamma");
    assert_eq!(gamma.node.child_count, None);
    assert_eq!(gamma.node.has_children, None);
}

#[test]
fn snapshot_never_follows_a_symlink_loop() {
    let tree = build_flags_tree();
    let root_path = tree.path().to_path_buf();
    let (sender, receiver) = mpsc::channel();

    let worker = thread::spawn(move || {
        let root = RootDir::new(&root_path).expect("root");
        let snap = snapshot(&root, "root-test", MAX_SNAPSHOT_DEPTH).expect("snapshot");
        sender.send(snap).expect("send snapshot");
    });

    let snap = receiver
        .recv_timeout(Duration::from_secs(10))
        .expect("snapshot must finish without following the loop");
    worker.join().expect("snapshot thread");

    let json = serde_json::to_string(&snap).expect("serialize");
    assert!(!json.contains("\"loop\""), "symlinks must be skipped");
    assert!(!json.contains("\"isSymlink\":true"));
}

#[test]
fn snapshot_stops_at_four_levels_below_the_root() {
    let tree = TestDir::new("deep");
    tree.file("a/b/c/d/e/file.txt", b"deep");
    let root = root_for(&tree);
    let snap = snapshot(&root, "root-test", 20).expect("snapshot");

    let a = child(&snap.root, "a").expect("a");
    let b = child(a, "b").expect("b");
    let c = child(b, "c").expect("c");
    let d = child(c, "d").expect("d");
    assert!(d.children.is_empty(), "level 5 must not be included");
}
