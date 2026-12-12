//! Watch manager: the debounced event path, the exact watch set, and the
//! removed flag. Everything here uses temporary directories.

mod fixtures;

use std::sync::mpsc;
use std::sync::Arc;
use std::time::Duration;

use fixtures::TestDir;
use foldgraph::core::watch::{FsChanged, FsSink, WatchManager};

fn channel_sink() -> (FsSink, mpsc::Receiver<FsChanged>) {
    let (sender, receiver) = mpsc::channel();
    let sink: FsSink = Arc::new(move |change| {
        let _ = sender.send(change);
    });
    (sink, receiver)
}

#[test]
fn watches_exactly_the_requested_directories() {
    let tree = TestDir::new("watch-set");
    let a = tree.dir("a");
    let b = tree.dir("b");
    let mut manager = WatchManager::new();
    let (sink, _receiver) = channel_sink();

    let update = manager
        .replace("root-1", vec![a.clone(), b.clone()], Arc::clone(&sink))
        .expect("watch two dirs");
    assert_eq!(update.watched, vec![a.clone(), b.clone()]);
    assert!(update.failures.is_empty());

    let update = manager
        .replace("root-1", vec![a.clone()], sink)
        .expect("shrink the watch set");
    assert_eq!(update.watched, vec![a.clone()]);
    assert_eq!(manager.watched("root-1"), vec![a]);
    assert!(manager.watched("root-2").is_empty());
}

#[test]
fn a_missing_directory_is_reported_instead_of_watched() {
    let tree = TestDir::new("watch-missing");
    let missing = tree.path().join("does-not-exist");
    let mut manager = WatchManager::new();
    let (sink, _receiver) = channel_sink();

    let update = manager
        .replace("root-1", vec![missing.clone()], sink)
        .expect("replace does not fail the whole root");
    assert!(update.watched.is_empty());
    assert_eq!(update.failures.len(), 1);
    assert_eq!(update.failures[0].path, missing);
}

#[test]
fn a_change_inside_a_watched_directory_emits_one_debounced_event() {
    let tree = TestDir::new("watch-event");
    let watched = tree.dir("watched");
    let (sink, receiver) = channel_sink();
    let mut manager = WatchManager::new();
    manager
        .replace("root-1", vec![watched.clone()], sink)
        .expect("watch dir");

    // Give the platform backend a beat to start the stream before writing.
    std::thread::sleep(Duration::from_millis(300));
    std::fs::write(watched.join("created.txt"), b"created").expect("create file");

    let change = receiver
        .recv_timeout(Duration::from_secs(10))
        .expect("one fs-changed event");
    assert_eq!(change.root_id, "root-1");
    assert_eq!(change.dir, watched.to_string_lossy());
    assert!(!change.removed);
}

#[test]
fn clearing_a_root_stops_its_events() {
    let tree = TestDir::new("watch-clear");
    let watched = tree.dir("watched");
    let (sink, receiver) = channel_sink();
    let mut manager = WatchManager::new();
    manager
        .replace("root-1", vec![watched.clone()], sink)
        .expect("watch dir");
    std::thread::sleep(Duration::from_millis(300));

    manager.clear("root-1");
    while receiver.try_recv().is_ok() {}

    std::fs::write(watched.join("after-clear.txt"), b"x").expect("create file");
    assert!(
        receiver.recv_timeout(Duration::from_millis(900)).is_err(),
        "a cleared root must not emit"
    );
}
