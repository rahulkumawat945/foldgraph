//! Persisted settings: automation defaults off, survives restarts, and is
//! keyed by canonical root path rather than a transient root id.

mod fixtures;

use std::fs;

use fixtures::TestDir;
use foldgraph::core::settings::{SettingsData, SettingsStore, SETTINGS_FILE};

fn save(store: &mut SettingsStore) {
    store
        .write_snapshot()
        .expect("settings snapshot")
        .write()
        .expect("write settings");
}

#[test]
fn missing_or_corrupt_settings_mean_automation_off() {
    let data = TestDir::new("settings-missing");
    let root = data.dir("root");

    let store = SettingsStore::load(data.path());
    assert!(!store.is_automation_enabled(&root));
    assert!(store.automation_roots().is_empty());

    fs::write(data.path().join(SETTINGS_FILE), b"{ not json").expect("corrupt settings");
    let store = SettingsStore::load(data.path());
    assert!(
        !store.is_automation_enabled(&root),
        "a corrupt file must fall back to off, never to on"
    );
}

#[test]
fn automation_opt_in_round_trips_through_the_file() {
    let data = TestDir::new("settings-roundtrip");
    let root = data.dir("root");
    let other = data.dir("other");

    let mut store = SettingsStore::load(data.path());
    store.set_automation(&root, true);
    save(&mut store);

    assert!(store.is_automation_enabled(&root));
    assert!(!store.is_automation_enabled(&other));

    let loaded = SettingsStore::load(data.path());
    assert!(loaded.is_automation_enabled(&root));
    assert!(!loaded.is_automation_enabled(&other));
    assert_eq!(loaded.automation_roots().len(), 1);

    let raw: SettingsData =
        serde_json::from_slice(&fs::read(data.path().join(SETTINGS_FILE)).expect("read settings"))
            .expect("settings JSON");
    assert_eq!(raw.automation_roots.len(), 1);
}

#[test]
fn disabling_removes_the_opt_in_and_persists() {
    let data = TestDir::new("settings-disable");
    let root = data.dir("root");

    let mut store = SettingsStore::load(data.path());
    store.set_automation(&root, true);
    save(&mut store);
    store.set_automation(&root, false);
    save(&mut store);

    assert!(!store.is_automation_enabled(&root));
    let loaded = SettingsStore::load(data.path());
    assert!(!loaded.is_automation_enabled(&root));
    assert!(loaded.automation_roots().is_empty());
}

#[test]
fn roots_are_keyed_by_canonical_path() {
    let data = TestDir::new("settings-keys");
    let root = data.dir("root");

    let mut store = SettingsStore::load(data.path());
    store.set_automation(&root, true);
    save(&mut store);

    // An equivalent path that still contains `..` keys to the same root.
    let indirect = root.join("..").join("root");
    assert_eq!(fs::canonicalize(&indirect).expect("canonical"), root);
    assert!(store.is_automation_enabled(&indirect));

    let loaded = SettingsStore::load(data.path());
    assert!(loaded.is_automation_enabled(&indirect));
}

#[test]
fn missing_fields_use_serde_defaults() {
    let parsed: SettingsData = serde_json::from_str("{}").expect("empty settings object");
    assert_eq!(parsed, SettingsData::default());
    assert!(parsed.automation_roots.is_empty());
}
