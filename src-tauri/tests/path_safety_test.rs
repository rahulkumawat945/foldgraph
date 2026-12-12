mod fixtures;

use std::fs;
use std::path::Path;

use fixtures::TestDir;
use foldgraph::core::path_safety::{PathSafetyError, RootDir};

#[test]
fn containment_holds_for_existing_and_new_paths() {
    let tree = TestDir::new("containment");
    tree.dir("nested");
    tree.file("nested/file.txt", b"inside");
    let root = RootDir::new(tree.path()).expect("root");

    let existing = root
        .resolve_existing(Path::new("nested/file.txt"))
        .expect("existing child");
    assert_eq!(existing, tree.path().join("nested/file.txt"));

    let prospective = root
        .resolve_for_mutation(Path::new("nested/new-folder"))
        .expect("new child");
    assert_eq!(prospective, tree.path().join("nested/new-folder"));
}

#[test]
fn traversal_and_absolute_escapes_are_rejected() {
    let tree = TestDir::new("traversal");
    let outside = TestDir::new("traversal-outside");
    outside.file("secret.txt", b"secret");
    tree.dir("root");
    let root = RootDir::new(&tree.path().join("root")).expect("root");

    for candidate in [
        Path::new("../outside/secret.txt"),
        Path::new("../outside/does-not-exist.txt"),
    ] {
        let result = root.resolve(candidate);
        assert!(
            matches!(result, Err(PathSafetyError::OutsideRoot { .. })),
            "{candidate:?} should escape: {result:?}"
        );
    }

    let absolute = root.resolve(&outside.path().join("secret.txt"));
    assert!(
        matches!(absolute, Err(PathSafetyError::OutsideRoot { .. })),
        "absolute outside path should be rejected: {absolute:?}"
    );
}

#[test]
fn root_is_not_a_mutation_target() {
    let tree = TestDir::new("root-mutation");
    let root = RootDir::new(tree.path()).expect("root");

    let result = root.resolve_for_mutation(Path::new("."));
    assert!(matches!(result, Err(PathSafetyError::IsRoot(_))));
}

#[cfg(unix)]
#[test]
fn symlink_escapes_are_rejected_and_internal_links_resolve() {
    let tree = TestDir::new("symlink-safety");
    tree.dir("root/alpha");
    tree.symlink(&tree.path().join("root/alpha"), "root/internal");
    let outside = TestDir::new("symlink-safety-outside");
    tree.symlink(outside.path(), "root/escape");
    let root = RootDir::new(&tree.path().join("root")).expect("root");

    let escaped = root.resolve(Path::new("escape"));
    assert!(
        matches!(escaped, Err(PathSafetyError::OutsideRoot { .. })),
        "symlink escape should be rejected: {escaped:?}"
    );
    let escaped_through = root.resolve(Path::new("escape/anything"));
    assert!(
        matches!(escaped_through, Err(PathSafetyError::OutsideRoot { .. })),
        "path through escaping symlink should be rejected: {escaped_through:?}"
    );

    let internal = root
        .resolve(Path::new("internal"))
        .expect("internal symlink");
    assert_eq!(
        internal,
        fs::canonicalize(tree.path().join("root/alpha")).expect("canonical target")
    );
}

#[test]
fn missing_paths_are_reported_cleanly() {
    let tree = TestDir::new("missing");
    let root = RootDir::new(tree.path()).expect("root");
    let error = root
        .resolve_existing(Path::new("nope/missing.txt"))
        .expect_err("missing path");
    assert!(matches!(error, PathSafetyError::NotFound(_)));
    assert!(error.to_string().contains("does not exist"));
}

#[test]
fn resolve_leaf_is_contained_and_keeps_the_final_component() {
    let tree = TestDir::new("leaf-contained");
    tree.dir("nested");
    tree.file("nested/file.txt", b"inside");
    let outside = TestDir::new("leaf-contained-outside");
    outside.file("secret.txt", b"secret");
    let root = RootDir::new(tree.path()).expect("root");

    assert_eq!(
        root.resolve_leaf(Path::new("nested/file.txt"))
            .expect("leaf file"),
        tree.path().join("nested/file.txt")
    );
    assert_eq!(
        root.resolve_leaf(Path::new("")).expect("root leaf"),
        fs::canonicalize(tree.path()).expect("canonical root")
    );
    assert!(matches!(
        root.resolve_leaf(Path::new("../leaf-contained-outside/secret.txt")),
        Err(PathSafetyError::OutsideRoot { .. })
    ));
    assert!(matches!(
        root.resolve_leaf(Path::new("nested/missing.txt")),
        Err(PathSafetyError::NotFound(_))
    ));
}

#[cfg(unix)]
#[test]
fn resolve_leaf_describes_links_without_following_them() {
    let tree = TestDir::new("leaf-links");
    let outside = TestDir::new("leaf-links-outside");
    outside.file("secret.txt", b"secret");
    tree.symlink(&outside.path().join("secret.txt"), "outside-link");
    tree.dir("inside");
    tree.symlink(&tree.path().join("inside"), "inside-link");
    let root = RootDir::new(tree.path()).expect("root");

    assert_eq!(
        root.resolve_leaf(Path::new("outside-link"))
            .expect("outside link leaf"),
        tree.path().join("outside-link")
    );
    assert!(
        matches!(
            root.resolve_existing(Path::new("outside-link")),
            Err(PathSafetyError::OutsideRoot { .. })
        ),
        "following the link must be rejected"
    );
    assert_eq!(
        root.resolve_leaf(Path::new("inside-link"))
            .expect("inside link leaf"),
        tree.path().join("inside-link")
    );
}
