# FoldGraph

> **Rewrite in progress.** The app moved from Electron/React to **Tauri 2 + Rust + vanilla
> JavaScript**. The source of truth is `docs/design/PROMPT.md`; the decision is recorded in
> `docs/decisions/0002-tauri-rewrite.md`. The Electron implementation is preserved at the
> `electron-final` tag and is no longer the delivery target.

A cross-platform desktop app that turns a folder into an interactive directory graph. Open a
folder, see its hierarchy as foldable directory branches, and inspect files and folders without
changing anything.

Working titles in source material: the original brief calls the app **Branch**; the UI mock is
labelled **NodeFinder**. This repository calls it **FoldGraph** (the workspace project name).

## Status

**M1 read-only graph — delivered (T3).** `cargo tauri dev` opens a real folder and renders the v2
branch-group graph:

- Deterministic post-order layout over the visible tree (204 px columns, 28 px rows, 290 px
  column pitch, 12 px sibling gap, 4 px group padding).
- One DOM group per directory and one inline `<svg>` for edges; real OS icons from `get_icon`;
  symlink, package, hidden, lock, and cloud badges.
- Fold controls, lazy folder expansion, pan, wheel zoom 0.25×–2×, fit, `Cmd/Ctrl+0`, 20 px dot
  grid, and icon+name overview below 0.5×.
- 44 px toolbar, 200 px floating sidebar with recents and status footer, 260 px inspector,
  breadcrumbs, persisted light/dark/system theme, and the v2 palette tokens.
- Search over loaded names: dims non-matches, unfolds/expands matching ancestors, ignores the
  files/hidden filters for matching rows, and jumps to the first match.
- Inspector with name, kind, path, size, modified date, permissions, symlink target, Reveal,
  Open, and Copy Path. Folder size is intentionally a placeholder until T4/T6.
- Welcome state with Open Folder and recents; empty, all-filtered, permission-denied, and
  root-disappeared states are rendered instead of crashing.
- Reopening the app restores the last root; closing a root keeps it closed on the next launch.

**M2 direct manipulation — delivered (T5).** On top of the read-only graph:

- Multi-select with Cmd/Ctrl-click and Shift-click ranges across directories; pointer-drag a row
  or group header onto a folder row, group header, breadcrumb, or sidebar root. 2 px dashed
  accent ring + slight scale; drag ghost shows one name or “N items”.
- Option/Alt copies. Same-directory drops are no-ops, file rows are never drop targets, and a
  folder cannot be dropped into itself or a descendant (blocked before planning).
- Spring-load: hovering a collapsed folder for 600 ms during a drag opens and loads it.
- External drop-in from Finder: the window records the OS batch in Rust and the renderer may only
  reference it by `dropId` + indices. Same-volume moves, cross-volume copies, Option forces copy.
  The window bridge converts native drag coordinates to CSS pixels once (AppKit points on macOS,
  physical pixels on Windows) and reports the live Option/Alt state, so a Retina window and a
  Finder Option-drag behave like internal drags.
- Inline rename on Return/F2/context menu (select-all, Escape reverts, case-only renames through
  the engine's temporary name) and inline New Folder (`Cmd/Ctrl+Shift+N`).
- Move to Trash through the `trash` crate, with confirmation for folders and multi-selections,
  and a toast with Reveal; trash is intentionally not undoable.
- Conflict sheet: Keep Both (default), Replace (second destructive confirmation), Skip, Cancel,
  Apply to all. Keep Both asks Rust for the first free name and keeps names unique per batch.
- Per-item progress with “Stop after current item” and a batch summary.
- Undo/redo for move, copy, rename, and new folder: toolbar segmented pill, `Cmd/Ctrl+Z`,
  `Cmd/Ctrl+Shift+Z`, `Ctrl+Y`, and the toast action. One undo entry per applied batch.
- DOM context menu (right-click / Shift+F10): Open, Reveal, Rename, New Folder, Copy, Move To…,
  Move to Trash, Copy Path, Get Info.

**M3 agent seam — delivered (T7).** The commands, approval model, Plan Sheet, Journal, and adapter
documentation:

- `snapshot` is depth-capped at 4, skips symlinks, caps at 5,000 nodes, and returns stable JSON.
- `plan_ops`/`plan_import` → `apply_plan` → `undo` is the only mutation path. `apply_plan` takes
  `approval: "user" | "automation"`; automation is refused unless the user enabled it for that
  root. The opt-in persists in `app_data_dir/settings.json`, keyed by canonical root path, and
  defaults to off (a missing or corrupt file is off).
- Planned steps carry `sourceBytes` so the Plan Sheet and an adapter can show bytes involved
  without a second read.
- The Plan Sheet reviews every step as a source → destination row with operation, bytes, conflict
  badge, and warning. It opens whenever a plan has a conflict or warning (including warning-only
  duplicate drops); clean drags keep the direct-apply path. Exists rows choose Keep Both /
  Replace / Skip with Apply to all; Reject applies nothing; Approve re-plans with the decisions and
  then calls `apply_plan`, so validation, TTL, and fingerprints stay authoritative. Hovering or
  focusing a row rings the source and destination nodes in the graph.
- The toolbar Journal pill opens a read-only sheet of recent entries: timestamp, actor, operation,
  source → destination, result/error, plan id, and undo token. Refresh and Close only.
- `docs/agent-adapter.md` documents the exact command signatures, JSON shapes, approval semantics,
  plan lifecycle, and security boundary for a future local process or MCP host. No server is
  implemented; there is no HTTP listener or network surface.
**M2 reactivity and resilience — delivered (T6).** The watcher/focus fallback and the
error/permission surfaces:

- `notify` watches exactly the open root plus expanded folders, non-recursively. Events are
  coalesced per directory for 250 ms, then `fs-changed` re-lists only that directory; a burst of
  writes or a rename produces one patch, never a whole-tree rescan.
- Window focus / visibility re-lists the root and expanded directories as a fallback, patches
  nodes in place, and preserves selection, pan, and zoom (`reloadAfter` is never called).
- Deleting or moving a root shows the Locate/Close banner; Close returns to the welcome screen
  and Locate reopens the picker.
- A collapsed or removed subtree drops out of the graph instead of leaving stale rows; external
  rename/delete inside an expanded folder is reflected by the next listing.
- Cross-volume moves report their copy → verify → trash step in the progress sheet. A failed copy
  keeps the source and names the failing path; a failed source-trash removes the verified copy.
- Every per-item failure keeps the failing path and OS error, with hints for PermissionDenied,
  NotFound, AlreadyExists, DirectoryNotEmpty, StorageFull, CrossesDevices, read-only volumes, and
  Windows sharing/lock violations (retried once after 150 ms). A missing `gio` on Linux adds an
  install hint.
- macOS TCC: a permission failure inside Desktop, Documents, Downloads, or `/Volumes` shows a
  one-time Grant Access / Dismiss banner. Automatic focus rescans skip the denied directory until
  Grant Access + a real focus (or an explicit Retry), so the OS prompt cannot loop.
- Linux Keep Both and plan conflict checks use case-sensitive names; macOS/Windows keep their
  case-insensitive rules.

Everything reads and mutates through the Tauri commands listed below. The renderer has no
filesystem API.

## Stack

- **Tauri 2** desktop shell; the Rust backend owns every OS and filesystem operation.
- **Vanilla JavaScript (ES modules) + plain CSS** in `src/`, served as static assets. No npm,
  bundler, TypeScript, or React/Vue/Svelte.
- Rust crates: `tauri` 2, `serde`, `serde_json`, `rfd`, `file_icon_provider`, `opener`
  (validated paths only), `uuid`, `chrono`, and `trash`. `tauri-build` is the build dependency.
- Rust crates: `tauri` 2, `serde`, `serde_json`, `rfd`, `file_icon_provider`, `trash`, `notify`,
  `uuid`, `chrono`, and `opener` (validated paths only). `tauri-build` is the build dependency.
- `src-tauri/src/core` stays free of `tauri` imports so scanning and the future agent adapter
  remain testable and portable.
- `capabilities/default.json` grants only `core:default`; there is no `fs`, `shell`, or `http`
  plugin and no remote content.

## Run locally

Prerequisites: a Rust toolchain and the Tauri CLI 2 (`cargo tauri --version`). There is no Node
install step.

```bash
cd src-tauri
cargo tauri dev      # compile and open the FoldGraph window
cargo tauri build    # produce a release bundle for the current platform
```

The first `cargo tauri dev` compiles the Tauri dependency tree and can take several minutes.
Stopping it with Ctrl+C closes the app.

## Verify

Run from `src-tauri/` (the Cargo project root):

```bash
cd src-tauri
cargo fmt --check
cargo clippy --all-targets -- -D warnings
cargo test
```

Tests create temporary trees only; they never touch real user folders.

## Command surface

Every call goes through `window.__TAURI__.core.invoke`. Commands named `(async)` are declared
with `#[tauri::command(async)]` so filesystem work does not block the webview loop.

| Command | Purpose |
| --- | --- |
| `app_info` | Product name and version |
| `pick_folder` | Native folder picker; opens and returns the root |
| `open_root(path)` | Open an existing folder by path |
| `close_root(rootId)` | Close a root and clear its launch pointer |
| `recents` | Most-recent roots, newest first |
| `current_root` | Root to reopen at launch, or `null` |
| `list_children(rootId, dir)` *(async)* | One directory's sorted children + entry total |
| `watch_dirs(rootId, dirs)` *(async)* | Replace the watched expanded-directory set; emits `fs-changed` |
| `permission_hint(rootId)` | macOS TCC area hint for a root, or `null` |
| `open_privacy_settings()` *(async)* | Open Files and Folders privacy settings (macOS) |
| `get_icon(rootId, path)` *(async)* | Real OS icon as a data URL |
| `node_details(rootId, path)` *(async)* | Permissions, symlink target, size, modified time |
| `reveal(rootId, path)` *(async)* | Reveal the link itself in Finder/Explorer |
| `open_path(rootId, path)` *(async)* | Open a resolved in-root target |
| `snapshot(rootId, depth)` *(async)* | Depth-capped snapshot; child counts derive from collected children |
| `plan_ops(rootId, ops)` | Validate operations, detect conflicts, store a 5-minute plan |
| `plan_import(rootId, dropId, destinationDir, mode, items)` | Plan a move/copy from a recorded OS drop batch |
| `next_available_name(rootId, dir, name)` *(async)* | First free `name 2.ext` / `name 2` for Keep Both |
| `apply_plan(rootId, planId, approval)` *(async)* | Revalidate and execute; emits `op-progress` per step |
| `undo(rootId, token)` *(async)* | Reverse a completed batch, newest first |
| `stop_plan(planId)` | Ask a running apply to stop after the current item |
| `reveal_trash()` *(async)* | Reveal the platform Trash folder for the toast |
| `journal_tail(limit)` | Newest-first JSONL journal entries, capped at 500 |
| `root_settings(rootId)` | Automation opt-in for one root |
| `set_root_automation(rootId, enabled)` | Persist a root's automation opt-in (`settings.json`) |

`plan_ops`/`plan_import` accept only paths (or recorded drop indices) inside the open root and
store the normalized plan in Rust. Each `PlannedStep` carries `conflict`, `warning`, and
`sourceBytes` (regular-file size, `null` for folders/links/`mkdir`). `apply_plan` takes
`approval: "user" | "automation"`; automation is refused unless `set_root_automation` persisted the
root's canonical path, which defaults to off and survives restarts. `apply_plan` revalidates every
step, the affected directory fingerprints, and the plan's five-minute expiry before the first
mutation; a stale plan is rejected and the caller must re-plan. Cross-volume moves copy, verify,
then trash the source. Trash steps are never undoable; destructive Replace sends the old item to
Trash first. The Plan Sheet is the UI review surface and the only place `approval: "user"` comes
from; it re-plans decisions and never bypasses validation. `docs/agent-adapter.md` is the adapter
contract and includes the JSON examples.

Path rules: `resolve_leaf` canonicalizes the parent, keeps the last component un-followed, and
proves containment for inspector/reveal. `open_path` uses `resolve_existing`, which follows links
and rejects targets outside the root. External drop sources are validated by canonical parent +
un-followed leaf (they are outside the root) and are only ever accepted through `dropId` indices
the window recorded from the OS.

Watcher rules: `watch_dirs` always includes the canonical root, skips symlinks and vanished
directories, dedupes, and caps the set at 512. Notify callbacks only touch an in-memory pending
map; a ticker settles each directory for 250 ms and emits `{rootId, dir, removed}`. `removed` is
computed from `dir.is_dir()` at emit time. `close_root` drops that root's watcher and pending
events. Renderer refresh is one `list_children` per changed directory; focus is a fallback for
missed events.

Snapshots read each directory once: a folder's `childCount` is derived from the children already
collected, and a folder at the snapshot depth limit reports an unknown count (`null`) instead of
triggering a second listing.

## Layout

```
src/                      static renderer, served as-is by Tauri
  index.html              toolbar, floating sidebar, canvas, inspector, welcome shell
  style.css               light/dark tokens, layout, groups, rows, inspector, states
  app.js                  boot, explicit render loop, events, command wiring
  store.js                state, multi-selection, listing/tree selectors, filters, search
  graph.js                pure layout + DOM groups + edges + pan/zoom/fit/overview + inline editors
  drag.js                 pointer drag, drop targets, ghost, spring-load, external drop hookup
  ops.js                  plan/conflict/apply/progress flow, undo/redo stacks, refresh
  ui.js                   welcome, sidebar, breadcrumb, inspector, sheets, context menu, toast
  icons.js                inline SVG chrome icons and image fallbacks
  format.js               bytes, dates, kinds, breadcrumbs, paths, friendly errors
  favicon.svg             app mark used by the webview
  theme-boot.js           pre-paint light/dark/system seed from localStorage
src-tauri/
  Cargo.toml              Rust dependencies (closed list)
  build.rs                tauri-build
  tauri.conf.json         product name, identifier, window, CSP
  capabilities/           least-privilege window capability
  icons/                  generated app icons
  src/
    main.rs               builder, managed state, command registration, window drag-drop
    state.rs              testable service layer behind the commands
    commands.rs           the Tauri command surface
    core/
      scan.rs             one-level listing + snapshot
      roots.rs            root registry, recents, last-root reattach
      path_safety.rs      root containment, resolve_leaf, recorded external leaves
      inspect.rs          permissions, symlink target, size, modified time
      icons.rs            real OS icons + PNG cache
      watch.rs            per-directory notify watcher, 250 ms debounce, fs-changed
      errors.rs           path + OS error mapping and hints
      permissions.rs      macOS TCC area classifier and Settings pane
      plan.rs             operation model, validation, conflicts, import planning
      apply.rs            revalidate, execute, progress, undo tokens, cross-volume transfers
      undo.rs             reverse completed steps newest-first
      names.rs            platform name validation and case-only rename support
      journal.rs          JSONL append + rotation
      settings.rs         persisted per-root automation opt-in, canonical-path keyed
docs/                     product brief, decision records, design mocks, adapter guide
```

## Manual QA (macOS)

Use a temporary folder with nested folders, a few files, `.hidden/`, `Sample.app`,
`Link -> .`, `loop -> .`, an unreadable folder, and a 1,000-file tree.

1. `cd src-tauri && cargo tauri dev`, Open Folder, and confirm the grouped columns (204/290/28).
2. Fold/unfold a group, expand a collapsed folder, pan, zoom to both limits, press `Cmd+0`.
3. Zoom below 50% and confirm badges/counts/chevrons disappear.
4. Search a loaded name and confirm non-matches dim, ancestors open, and the first match is
   centered; clear search with Escape.
5. Toggle files and hidden; select a file and check permissions, size, modified, and Copy Path.
6. Reveal and Open a file; with a locked folder, confirm the lock badge and permission note.
7. Cycle light → dark → system and restart; quit and reopen to confirm the last root returns.

### M2 direct manipulation QA

Create a fixture under `$TMPDIR/foldgraph-t5` with nested folders, duplicate basenames, a
case-only rename target, and a file outside the root for the Finder drop.

1. Cmd/Ctrl-click several rows across groups, Shift-click a range, and confirm every selected row
   is tinted, the inspector follows the primary, and drag shows “N items”.
2. Drag the selection onto a folder row, a group header, a breadcrumb segment, and the sidebar
   root; confirm the dashed ring and that one Undo restores all moved items.
3. Hold Option and drop to copy; drop onto the source folder and confirm nothing changes.
4. Drag a folder onto its own descendant and confirm the toast blocks it before any plan.
5. Hover a collapsed folder during a drag for 600 ms and confirm it opens as a target.
6. Rename on Return, select-all on open, Escape reverts; rename `case.txt` to `CASE.TXT`; rename to
   an existing/invalid name and confirm the editor stays open with the warning.
7. `Cmd/Ctrl+Shift+N` and the context menu create a folder in the selected folder and at the root.
8. Trash a file, a folder, and a multi-selection; confirm only the folder/multi cases ask first,
   the toast offers Reveal, and Undo does not resurrect trashed items.
9. Trigger an Exists conflict, leave Keep Both (default), then try Replace and confirm the second
   destructive sheet. Check Skip, Cancel, and Apply to all.
10. A 50-file range move reports per-item progress; press Stop after current item mid-batch and
    confirm the remainder is skipped and the summary counts completed/failed.
11. Undo/redo from the toolbar, `Cmd/Ctrl+Z`, `Cmd/Ctrl+Shift+Z`, `Ctrl+Y`, and the toast action;
    confirm one entry per batch and that a failed undo stays available to retry.
12. Right-click a row and exercise all nine items; Shift+F10 opens the same menu for the focused
    row; Escape and outside-click close it.
13. Drag a file from Finder into the window: same volume moves, Option copies, cross-volume copies,
    and dropping the same batch twice is ignored; drop on a file row is rejected. Drop coordinates
    must land under the pointer on a Retina display (DPR 2), and Option must be read while Finder
    still owns the keyboard.

### M3 agent seam QA

Create a fixture with `report.txt` and `dest/report.txt` (an existing destination), plus a clean
folder for a no-conflict move.

1. Drag `report.txt` onto `dest`: the Plan Sheet opens with one source → destination row, the
   `Move` operation, “1 KB involved” (or the real size), an “Already exists” badge, and Keep Both
   selected. Approve is enabled.
2. Hover the row: the source row and destination node ring in the graph; leave the row and the
   rings clear. Reject: nothing moves, both files remain.
3. Repeat and choose Replace: the second destructive confirmation appears first; cancel it and
   nothing changes. Approve Keep Both: `report 2.txt` is created, `report.txt` is gone, and the
   original `dest/report.txt` is untouched.
4. Move a clean file with no conflict: no Plan Sheet opens (the M2 direct-apply path).
5. Drop two different files with the same basename from Finder: the Plan Sheet opens with the
   duplicate-drop warning and one row; Approve applies the surviving step.
6. Open Journal from the toolbar: recent rows show timestamp, actor, operation, source →
   destination, plan id, result, and undo token. Refresh re-reads; there are no edit controls.
7. Undo from the toolbar restores the last approved batch; the journal stays append-only.
8. Automation default: from a test/dev console (or an integration test) call
   `set_root_automation(rootId, false)` and an `apply_plan(..., "automation")` is refused with
   “automation is not enabled for this root”. Enable it, apply, restart, and confirm
   `root_settings` still reports it enabled; disable and confirm it stays off.
9. `grep -R "TcpListener\|HttpServer\|axum\|warp" src-tauri/src src` returns nothing; the command
   surface in `docs/agent-adapter.md` matches `commands.rs`.
### M2 reactivity/resilience QA (T6)

Create a fixture under `$TMPDIR/foldgraph-t6` with nested folders and a file. Keep the app window
visible next to Finder and watch the terminal log for one `list_children` per changed directory.

1. Expand a folder, then `touch`/rename/delete a file inside it from Finder (or Terminal). The row
   appears/disappears within ~250 ms; no other group re-lists and the graph does not reload.
2. Change a file in a collapsed folder: nothing refreshes until the folder is expanded or the
   window regains focus; focus then patches it in place with selection, pan, and zoom intact.
3. Delete the root in Finder. The Locate/Close banner appears; Close returns to the welcome screen
   and Locate opens the picker. Reopen a root and confirm no crash.
4. `chmod 000` an expanded subfolder, retry it, and confirm the group note shows the path and the
   OS error; restore permissions and use the note's Retry button.
5. Move a folder/file across volumes when a second volume is available (DMG or USB). The progress
   row says it copies, verifies, then trashes the source; unplug/eject mid-copy and confirm the
   source survives with the failing path in the row. Without a second volume, rely on
   `cargo test --test apply_test` and `--test errors_test`.
6. Open `~/Desktop` or `~/Documents` with Files-and-Folders access denied. The Grant Access
   banner appears once; focus does not re-list the denied folder. Grant Access opens Settings,
   click back into FoldGraph, and confirm one retry (no prompt loop); Dismiss stops automatic
   retries.
7. On Linux, trash an item without `gio` installed and confirm the toast names `gio`; Keep Both a
   file whose name differs only by case (`Report.txt` beside `report.txt`) and confirm both names
   are accepted. On Windows, open a file in another program, rename it, and confirm one retry
   after 150 ms then a readable lock error.

### Renderer acceptance harness (dev only)

The M2/M3 renderer flows can be replayed in Chromium without a build. The script serves the real
`src/` modules and stubs the Tauri command bus with plan/apply/undo/journal semantics; Playwright
is the only peer dependency and is not installed by this repository:

```bash
PLAYWRIGHT_MODULE=/path/to/node_modules/playwright node scripts/renderer-acceptance.mjs
```

It runs every check at `deviceScaleFactor` 1 and 2. The DPR-2 pass is the regression guard for the
Finder drop coordinates: external payloads are CSS pixels, so a renderer that divided by
`devicePixelRatio` would miss the target. It also feeds the native `copy` flag, exercises the Plan
Sheet (row content, hover highlight, Reject, Approve Keep Both) and warning-only duplicate drops,
checks the read-only Journal, the five-item one-plan/one-undo path, and the descendant rejection.

The T6 scenarios fake external mutations and window focus: an `fs-changed` event re-lists exactly
one directory and patches the row; focus re-lists root + expanded folders without losing the
selection or the pan/zoom transform; a denied folder shows one Grant Access banner, is skipped by
focus until Grant Access + focus, and then retries; a missing root shows Locate/Close and Close
returns to the welcome state.

## Security baseline

- `tauri.conf.json` CSP: `default-src 'self'; img-src 'self' data:; style-src 'self'
  'unsafe-inline'; script-src 'self'`. No `unsafe-eval`, no remote content.
- `capabilities/default.json` grants only `core:default` to the main window.
- The renderer calls named Tauri commands; it never receives a path or filesystem API.
- Every command resolves the path against the canonical root before touching the disk; `..`,
  symlink escapes, and missing roots are rejected. `open_path` never opens an escaping link.
- Names and paths are inserted with `textContent`, never `innerHTML`.
- Filenames are treated as untrusted data; chrome icons are static markup.

## Source material

- `docs/design/PROMPT.md` — product brief, milestones, data contracts, security rules.
- `docs/design/nodefinder-light.html` — interactive light-mode design.
- `docs/design/nodefinder-dark.html` — the same design in dark mode.
- `docs/agent-adapter.md` — the M3 command bus, JSON shapes, approval model, and security boundary.
- `docs/decisions/0001-product-shape-and-design.md` — how the v2 mocks reconcile with the brief.
- `docs/decisions/0002-tauri-rewrite.md` — why the app moved to Tauri 2 + Rust.
