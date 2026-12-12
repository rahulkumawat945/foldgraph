//! Append-only JSONL operation journal with size rotation.
//!
//! One line is written per attempted step. A batch is appended after it runs
//! so every line can carry the same undo token. Journal failures are reported
//! to the caller, which logs them without failing the operation.

use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

/// File name under the app data directory.
pub const JOURNAL_FILE: &str = "journal.jsonl";

/// The single rotated file kept beside the current journal.
pub const ROTATED_FILE: &str = "journal.1.jsonl";

/// Rotate before the journal grows past this size.
pub const DEFAULT_MAX_BYTES: u64 = 5 * 1024 * 1024;

/// Largest `journal_tail` the command returns.
pub const MAX_TAIL: usize = 500;

/// One journal line.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JournalEntry {
    /// RFC3339 with millisecond precision.
    pub timestamp: String,
    pub actor: String,
    pub plan_id: String,
    /// 0-based step index, matching progress and `StepError`.
    pub step: u32,
    pub operation: String,
    pub source: String,
    pub destination: String,
    pub result: String,
    pub error: Option<String>,
    pub undo_token: Option<String>,
}

/// The journal file and its rotation threshold.
#[derive(Debug, Clone)]
pub struct Journal {
    dir: PathBuf,
    max_bytes: u64,
}

impl Journal {
    pub fn new(app_data_dir: impl Into<PathBuf>) -> Self {
        Self {
            dir: app_data_dir.into(),
            max_bytes: DEFAULT_MAX_BYTES,
        }
    }

    /// Build a journal with a test-sized rotation threshold.
    pub fn with_limit(app_data_dir: impl Into<PathBuf>, max_bytes: u64) -> Self {
        Self {
            dir: app_data_dir.into(),
            max_bytes,
        }
    }

    pub fn file(&self) -> PathBuf {
        self.dir.join(JOURNAL_FILE)
    }

    pub fn rotated_file(&self) -> PathBuf {
        self.dir.join(ROTATED_FILE)
    }

    /// Append a batch. Rotates the current file first when the batch would
    /// push it past the threshold.
    pub fn append_batch(&self, entries: &[JournalEntry]) -> io::Result<()> {
        if entries.is_empty() {
            return Ok(());
        }

        let mut payload = Vec::new();
        for entry in entries {
            serde_json::to_writer(&mut payload, entry)
                .map_err(|error| io::Error::other(format!("cannot serialize journal: {error}")))?;
            payload.push(b'\n');
        }

        fs::create_dir_all(&self.dir)?;
        let file = self.file();
        let current = fs::metadata(&file)
            .map(|metadata| metadata.len())
            .unwrap_or(0);
        if current > 0 && current.saturating_add(payload.len() as u64) > self.max_bytes {
            self.rotate()?;
        }

        let mut writer = fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&file)?;
        writer.write_all(&payload)?;
        writer.flush()
    }

    fn rotate(&self) -> io::Result<()> {
        let file = self.file();
        let rotated = self.rotated_file();

        #[cfg(windows)]
        {
            // `rename` does not replace an existing file on Windows.
            let _ = fs::remove_file(&rotated);
        }

        fs::rename(file, rotated)
    }

    /// Newest-first entries, skipping corrupt lines. A missing file is empty.
    pub fn tail(&self, limit: usize) -> Vec<JournalEntry> {
        if limit == 0 {
            return Vec::new();
        }
        let limit = limit.min(MAX_TAIL);
        let Ok(contents) = fs::read_to_string(self.file()) else {
            return Vec::new();
        };

        let mut entries = Vec::new();
        for line in contents.lines().rev() {
            let line = line.trim();
            if line.is_empty() {
                continue;
            }
            if let Ok(entry) = serde_json::from_str::<JournalEntry>(line) {
                entries.push(entry);
                if entries.len() >= limit {
                    break;
                }
            }
        }
        entries
    }
}

/// An RFC3339 timestamp with milliseconds, in UTC.
pub fn timestamp_now() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

/// Path of the journal in a given app data directory. Handy for tests.
pub fn journal_path(app_data_dir: &Path) -> PathBuf {
    app_data_dir.join(JOURNAL_FILE)
}
