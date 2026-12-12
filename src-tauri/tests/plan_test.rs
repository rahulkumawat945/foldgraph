//! Plan building: conflicts, containment, dedupe, expiry, and the wire shape.

mod fixtures;

use std::fs;
use std::path::Path;

use fixtures::{FakeTrash, TestDir};
use foldgraph::core::apply::{apply, ApplyError, Approval};
use foldgraph::core::names::Platform;
use foldgraph::core::path_safety::{PathSafetyError, RootDir};
use foldgraph::core::plan::{
    plan_ops, plan_ops_with, Conflict, Operation, PlanError, VolumeProbe, PLAN_TTL_SECONDS,
};
use serde_json::json;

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

fn apply_plan(
    tree: &TestDir,
    stored: &foldgraph::core::plan::StoredPlan,
    now: i64,
) -> Result<foldgraph::core::apply::ApplyOutcome, ApplyError> {
    let trash = FakeTrash::new();
    let root = root(tree);
    apply(
        &root,
        stored,
        "tester",
        Approval::User,
        false,
        now,
        &trash,
        &mut |_| {},
        &|| false,
    )
}

#[test]
fn reports_existing_and_case_only_conflicts() {
    let tree = TestDir::new("plan-conflicts");
    tree.file("a.txt", b"a");
    tree.dir("target");
    tree.file("target/a.txt", b"occupied");

    let root = root(&tree);
    let stored = plan_ops(
        &root,
        "root-1",
        vec![Operation::Move {
            source: text(&tree.path().join("a.txt")),
            destination_dir: text(&tree.path().join("target")),
            destination_name: None,
        }],
        NOW,
        &same_volume as &dyn VolumeProbe,
    )
    .expect("plan move");

    assert_eq!(stored.plan.steps[0].conflict, Some(Conflict::Exists));
    assert_eq!(stored.plan.plan_id.len(), 36);
    assert_eq!(stored.plan.expires_at, NOW + PLAN_TTL_SECONDS);
    assert!(
        apply_plan(&tree, &stored, NOW).is_err(),
        "conflict must block"
    );
    assert_eq!(
        fs::read(tree.path().join("a.txt")).expect("source intact"),
        b"a"
    );

    let stored = plan_ops(
        &root,
        "root-1",
        vec![Operation::Rename {
            path: text(&tree.path().join("a.txt")),
            new_name: "A.TXT".to_owned(),
        }],
        NOW,
        &same_volume as &dyn VolumeProbe,
    )
    .expect("plan case-only rename");
    assert_eq!(stored.plan.steps[0].conflict, Some(Conflict::CaseOnly));
    assert!(stored.plan.steps[0].warning.is_some());
    assert!(matches!(
        stored.steps[0].strategy,
        foldgraph::core::plan::Strategy::Rename { case_only: true }
    ));
}

#[test]
fn rejects_folder_into_itself_and_root_mutations() {
    let tree = TestDir::new("plan-descendant");
    tree.dir("alpha/nested");
    tree.file("alpha/one.txt", b"one");
    let root = root(&tree);
    let alpha = text(&tree.path().join("alpha"));
    let inside = text(&tree.path().join("alpha/nested"));

    let move_error = plan_ops(
        &root,
        "root-1",
        vec![Operation::Move {
            source: alpha.clone(),
            destination_dir: inside.clone(),
            destination_name: None,
        }],
        NOW,
        &same_volume as &dyn VolumeProbe,
    )
    .expect_err("move into descendant");
    assert!(matches!(move_error, PlanError::FolderIntoItself { .. }));

    let copy_error = plan_ops(
        &root,
        "root-1",
        vec![Operation::Copy {
            source: alpha,
            destination_dir: inside,
            destination_name: None,
        }],
        NOW,
        &same_volume as &dyn VolumeProbe,
    )
    .expect_err("copy into descendant");
    assert!(matches!(copy_error, PlanError::FolderIntoItself { .. }));

    let trash_root = plan_ops(
        &root,
        "root-1",
        vec![Operation::Trash {
            path: text(tree.path()),
        }],
        NOW,
        &same_volume as &dyn VolumeProbe,
    )
    .expect_err("trash root");
    assert!(matches!(
        trash_root,
        PlanError::Path(PathSafetyError::IsRoot(_))
    ));

    let rename_root = plan_ops(
        &root,
        "root-1",
        vec![Operation::Rename {
            path: text(tree.path()),
            new_name: "renamed".to_owned(),
        }],
        NOW,
        &same_volume as &dyn VolumeProbe,
    );
    assert!(rename_root.is_err());

    let mkdir_at_root = plan_ops(
        &root,
        "root-1",
        vec![Operation::Mkdir {
            parent_dir: text(tree.path()),
            name: "created".to_owned(),
        }],
        NOW,
        &same_volume as &dyn VolumeProbe,
    )
    .expect("mkdir at the root is allowed");
    assert_eq!(mkdir_at_root.plan.steps[0].source, "");
    assert_eq!(
        mkdir_at_root.plan.steps[0].destination,
        text(&tree.path().join("created"))
    );
}

#[test]
fn rejects_paths_outside_the_root() {
    let tree = TestDir::new("plan-containment");
    let outside = TestDir::new("plan-outside");
    outside.file("secret.txt", b"secret");
    tree.file("inside.txt", b"inside");
    let root = root(&tree);

    let error = plan_ops(
        &root,
        "root-1",
        vec![Operation::Trash {
            path: text(&outside.path().join("secret.txt")),
        }],
        NOW,
        &same_volume as &dyn VolumeProbe,
    )
    .expect_err("outside source");
    assert!(matches!(
        error,
        PlanError::Path(PathSafetyError::OutsideRoot { .. })
    ));

    let error = plan_ops(
        &root,
        "root-1",
        vec![Operation::Move {
            source: text(&tree.path().join("inside.txt")),
            destination_dir: text(outside.path()),
            destination_name: None,
        }],
        NOW,
        &same_volume as &dyn VolumeProbe,
    )
    .expect_err("outside destination");
    assert!(matches!(
        error,
        PlanError::Path(PathSafetyError::OutsideRoot { .. })
    ));
}

#[cfg(unix)]
#[test]
fn symlink_leaf_moves_as_a_link_but_symlink_directories_cannot_escape() {
    use std::os::unix::fs::symlink;

    let tree = TestDir::new("plan-links");
    let outside = TestDir::new("plan-links-outside");
    outside.file("secret.txt", b"secret");
    symlink(outside.path(), tree.path().join("escape")).expect("dir link");
    symlink(
        outside.path().join("secret.txt"),
        tree.path().join("secret-link"),
    )
    .expect("file link");
    tree.dir("target");
    let root = root(&tree);

    // Moving the link itself is allowed; the target never moves.
    let stored = plan_ops(
        &root,
        "root-1",
        vec![Operation::Move {
            source: text(&tree.path().join("secret-link")),
            destination_dir: text(&tree.path().join("target")),
            destination_name: None,
        }],
        NOW,
        &same_volume as &dyn VolumeProbe,
    )
    .expect("move link leaf");
    assert_eq!(
        stored.plan.steps[0].source,
        text(&tree.path().join("secret-link"))
    );
    assert_eq!(
        stored.plan.steps[0].destination,
        text(&tree.path().join("target/secret-link"))
    );

    // A path *through* the escaping link is outside the root.
    let error = plan_ops(
        &root,
        "root-1",
        vec![Operation::Trash {
            path: text(&tree.path().join("escape/secret.txt")),
        }],
        NOW,
        &same_volume as &dyn VolumeProbe,
    )
    .expect_err("path through escaping link");
    assert!(matches!(
        error,
        PlanError::Path(PathSafetyError::OutsideRoot { .. })
    ));
}

#[test]
fn detects_cross_volume_moves_with_the_injected_probe() {
    let tree = TestDir::new("plan-cross");
    tree.file("a.txt", b"a");
    tree.dir("target");
    let root = root(&tree);

    let stored = plan_ops(
        &root,
        "root-1",
        vec![Operation::Move {
            source: text(&tree.path().join("a.txt")),
            destination_dir: text(&tree.path().join("target")),
            destination_name: None,
        }],
        NOW,
        &cross_volume as &dyn VolumeProbe,
    )
    .expect("cross-volume plan");

    assert_eq!(stored.plan.steps[0].conflict, Some(Conflict::CrossVolume));
    assert!(stored.plan.steps[0]
        .warning
        .as_deref()
        .unwrap_or("")
        .contains("copying"));
    assert!(matches!(
        stored.steps[0].strategy,
        foldgraph::core::plan::Strategy::Move { cross_volume: true }
    ));
}

#[test]
fn dedupes_operations_and_marks_destination_collisions() {
    let tree = TestDir::new("plan-dedupe");
    tree.file("a.txt", b"a");
    tree.file("one/x.txt", b"one");
    tree.file("two/x.txt", b"two");
    tree.dir("target");
    let root = root(&tree);

    let stored = plan_ops(
        &root,
        "root-1",
        vec![
            Operation::Trash {
                path: text(&tree.path().join("a.txt")),
            },
            Operation::Trash {
                path: text(&tree.path().join("a.txt")),
            },
        ],
        NOW,
        &same_volume as &dyn VolumeProbe,
    )
    .expect("dedupe trash");
    assert_eq!(stored.plan.steps.len(), 1);
    assert!(stored
        .plan
        .warnings
        .iter()
        .any(|warning| warning.contains("duplicate")));

    let stored = plan_ops(
        &root,
        "root-1",
        vec![
            Operation::Move {
                source: text(&tree.path().join("one/x.txt")),
                destination_dir: text(&tree.path().join("target")),
                destination_name: None,
            },
            Operation::Move {
                source: text(&tree.path().join("two/x.txt")),
                destination_dir: text(&tree.path().join("target")),
                destination_name: None,
            },
        ],
        NOW,
        &same_volume as &dyn VolumeProbe,
    )
    .expect("collision plan");
    assert_eq!(stored.plan.steps.len(), 2);
    assert_eq!(stored.plan.steps[0].conflict, None);
    assert_eq!(stored.plan.steps[1].conflict, Some(Conflict::Exists));
}

#[test]
fn applies_platform_name_rules_at_plan_time() {
    let tree = TestDir::new("plan-names");
    tree.file("a.txt", b"a");
    tree.dir("parent");
    let root = root(&tree);

    let stored = plan_ops_with(
        &root,
        "root-1",
        vec![Operation::Rename {
            path: text(&tree.path().join("a.txt")),
            new_name: "CON".to_owned(),
        }],
        NOW,
        &same_volume as &dyn VolumeProbe,
        Platform::Windows,
    )
    .expect("plan windows invalid name");
    assert_eq!(stored.plan.steps[0].conflict, Some(Conflict::InvalidName));

    let stored = plan_ops_with(
        &root,
        "root-1",
        vec![Operation::Mkdir {
            parent_dir: text(&tree.path().join("parent")),
            name: "trailing.".to_owned(),
        }],
        NOW,
        &same_volume as &dyn VolumeProbe,
        Platform::Windows,
    )
    .expect("plan windows trailing dot");
    assert_eq!(stored.plan.steps[0].conflict, Some(Conflict::InvalidName));

    let stored = plan_ops_with(
        &root,
        "root-1",
        vec![Operation::Rename {
            path: text(&tree.path().join("a.txt")),
            new_name: "a:b.txt".to_owned(),
        }],
        NOW,
        &same_volume as &dyn VolumeProbe,
        Platform::MacOs,
    )
    .expect("plan macos colon");
    assert!(stored.plan.steps[0].conflict.is_none());
    assert!(stored.plan.steps[0]
        .warning
        .as_deref()
        .unwrap_or("")
        .contains("Finder"));

    let stored = plan_ops_with(
        &root,
        "root-1",
        vec![Operation::Rename {
            path: text(&tree.path().join("a.txt")),
            new_name: "a.txt".to_owned(),
        }],
        NOW,
        &same_volume as &dyn VolumeProbe,
        Platform::Linux,
    )
    .expect("plan unchanged name");
    assert_eq!(stored.plan.steps[0].conflict, Some(Conflict::InvalidName));
}

#[test]
fn plans_expire_and_tree_changes_are_stale() {
    let tree = TestDir::new("plan-stale");
    tree.file("a.txt", b"a");
    tree.dir("target");
    let root = root(&tree);

    let stored = plan_ops(
        &root,
        "root-1",
        vec![Operation::Move {
            source: text(&tree.path().join("a.txt")),
            destination_dir: text(&tree.path().join("target")),
            destination_name: None,
        }],
        NOW,
        &same_volume as &dyn VolumeProbe,
    )
    .expect("plan");

    let error = apply_plan(&tree, &stored, NOW + PLAN_TTL_SECONDS + 1)
        .expect_err("expired plan must be rejected");
    assert!(matches!(error, ApplyError::Stale(_)));
    assert!(tree.path().join("a.txt").exists());

    tree.file("target/unrelated.txt", b"new");
    let error = apply_plan(&tree, &stored, NOW).expect_err("changed tree must be rejected");
    assert!(matches!(error, ApplyError::Stale(_)));
    assert!(tree.path().join("a.txt").exists());
    assert!(!tree.path().join("target/a.txt").exists());
}

#[test]
fn rejects_empty_plans() {
    let tree = TestDir::new("plan-empty");
    let root = root(&tree);
    let error = plan_ops(
        &root,
        "root-1",
        Vec::new(),
        NOW,
        &same_volume as &dyn VolumeProbe,
    )
    .expect_err("empty plan");
    assert!(matches!(error, PlanError::Empty));
}

#[test]
fn serializes_the_camel_case_wire_contract() {
    let tree = TestDir::new("plan-json");
    tree.file("a.txt", b"a");
    tree.dir("target");
    tree.file("target/a.txt", b"occupied");
    let root = root(&tree);

    let stored = plan_ops(
        &root,
        "root-1",
        vec![Operation::Move {
            source: text(&tree.path().join("a.txt")),
            destination_dir: text(&tree.path().join("target")),
            destination_name: None,
        }],
        NOW,
        &same_volume as &dyn VolumeProbe,
    )
    .expect("plan");

    let value = serde_json::to_value(&stored.plan).expect("serialize plan");
    assert!(value.get("planId").is_some());
    assert!(value.get("rootId").is_some());
    assert!(value.get("expiresAt").is_some());
    assert!(value.get("createdAt").is_some());
    assert_eq!(value["steps"][0]["conflict"], json!("exists"));
    assert_eq!(value["steps"][0]["operation"]["kind"], json!("move"));
    assert!(value["steps"][0]["operation"]["destinationDir"].is_string());
    assert_eq!(value["steps"][0]["sourceBytes"], json!(1));

    let parsed: Operation = serde_json::from_value(json!({
        "kind": "mkdir",
        "parentDir": "/tmp",
        "name": "new"
    }))
    .expect("deserialize operation");
    assert_eq!(
        parsed,
        Operation::Mkdir {
            parent_dir: "/tmp".to_owned(),
            name: "new".to_owned()
        }
    );
}
