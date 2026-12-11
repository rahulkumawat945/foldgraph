# Build Prompt: "Branch" — a cross-platform directory graph (Tauri 2 + Rust)

> Paste this document into your coding agent. Working title: **Branch**. Rename it if you like.
>
> macOS first, Windows and Ubuntu from the same codebase. This version replaces every earlier plan (SwiftUI, Electron/React).

## Mission

Build a desktop app that lets me pick a folder and see its directory hierarchy as a clean, interactive graph. Folders and files use their real operating-system icons. I can reorganize the tree directly from the graph: drag to move, copy, rename, create folders, and send items to the trash. The UI should feel at home on macOS and still look correct on Windows 11 and Ubuntu.

The architecture must leave a clean seam for a future AI agent that proposes folder reorganizations. Build the seam now; do not build an agent chat UI yet.

## Stack (do not change without asking)

- **Tauri 2** desktop shell.
- **Rust** for every filesystem and OS operation.
- **Vanilla JavaScript (ES modules) + plain CSS.** No TypeScript, no JSX, no React, no Vue, no Svelte.
- **No npm, no Vite, no webpack, no bundler, no frontend build step.** Tauri serves the `src/` folder as static assets.
- No state library. A single module-level store object in `src/app.js` plus explicit render functions.
- No graph library. Layout is computed in plain JS; nodes are DOM elements; edges are one inline `<svg>`.
- Plain CSS with custom properties. No Tailwind, no component library.
- Rust crates (keep this list closed):
  - `tauri` 2
  - `serde`, `serde_json`
  - `rfd` — native folder picker
  - `file_icon_provider` — real OS icons
  - `trash` — cross-platform Move to Trash
  - `notify` — filesystem watching
  - `uuid` — plan/root/undo ids
  - `chrono` — journal timestamps
  - `opener` — open/reveal paths
- Packaging: `cargo tauri build` targets `.app`/`.dmg`, NSIS `.exe`, AppImage/`.deb`.

Why Tauri + Rust and not Electron/React:

1. One small binary and the OS webview instead of a bundled Chromium. Fast start, low memory.
2. Filesystem correctness (paths, symlinks, cross-volume moves, trash, name validation) belongs in Rust, where it is testable and safe.
3. The renderer holds no capabilities. It calls Tauri commands only, which keeps the agent seam narrow.
4. No npm toolchain means there is nothing to install, audit, or rebuild to run the app.

If the user later insists on a different shell, keep `src-tauri/src/core` free of Tauri imports so it can move. Do not start there.

## Non-goals for v1

- No cloud sync, tags, duplicate finder, or content search.
- No permanent deletion. Trash only.
- No shell commands for file mutations (`mv`, `cp`, `rm`, `find -delete`).
- No third-party graph or UI library.
- No agent UI, HTTP server, or MCP server yet.
- No mobile or web build.
- No drag-out to Finder/Explorer in v1 (see M4).

## Project structure

```
branch/
  src/                        # static frontend, served as-is
    index.html
    style.css
    app.js                    # boot, events, wiring
    store.js                  # state + selectors
    graph.js                  # layout + render + hit-testing
    ui.js                     # toolbar, inspector, sheets, toasts
    format.js                 # bytes, dates, names
  src-tauri/
    Cargo.toml
    build.rs
    tauri.conf.json
    capabilities/default.json
    icons/
    src/
      main.rs                 # builder, state, command registration
      state.rs                # root registry, icon cache, plan store
      commands.rs             # #[tauri::command] surface
      core/
        mod.rs
        scan.rs               # readdir, depth, flags
        layout.rs             # optional server-side helpers (tests only)
        plan.rs               # validate + build OperationPlan
        apply.rs              # perform steps, progress, undo tokens
        undo.rs
        journal.rs            # JSONL append + rotation
        path_safety.rs        # root containment, name validation
        icons.rs              # file_icon_provider + cache
        watch.rs              # notify per expanded directory
  tests/                      # Rust integration tests against core
    fixtures.rs
    plan_test.rs
    path_safety_test.rs
  docs/
    agent-adapter.md
```

`src-tauri/src/core` must not import `tauri`. That keeps the planner testable and the agent seam portable.

## Architecture

- **Rust owns all filesystem access.** The renderer never gets a path API.
- The renderer calls `invoke('command_name', { args })` through `window.__TAURI__.core.invoke`. Nothing else.
- A **root registry** in app state maps `rootId` to an absolute path. Every command takes `rootId`; every path is validated inside that root after resolving symlinks and `..`.
- **Lazy expansion.** `list_children` reads one directory. The app never walks the whole disk.
- The **CommandBus** is the set of Tauri commands (`snapshot`, `plan_ops`, `apply_plan`, `undo`, `journal_tail`). The UI and a future agent call the same commands.
- **Events** flow Rust → JS: `icon-ready`, `fs-changed`, `op-progress`, `scan-error`. Use `app.emit`.

Command surface (`commands.rs`):

```rust
#[tauri::command] fn pick_folder() -> Result<Option<RootInfo>, String>;
#[tauri::command] fn open_root(path: String) -> Result<RootInfo, String>;
#[tauri::command] fn close_root(root_id: String) -> Result<(), String>;
#[tauri::command] fn recents() -> Result<Vec<RootInfo>, String>;
#[tauri::command] fn list_children(root_id: String, dir: String) -> Result<Vec<NodeDto>, String>;
#[tauri::command] fn get_icon(root_id: String, path: String) -> Result<String, String>; // data URL
#[tauri::command] fn snapshot(root_id: String, depth: u8) -> Result<GraphSnapshot, String>;
#[tauri::command] fn plan_ops(root_id: String, ops: Vec<Operation>) -> Result<OperationPlan, String>;
#[tauri::command] fn apply_plan(root_id: String, plan_id: String, approval: String) -> Result<ApplyResult, String>;
#[tauri::command] fn undo(root_id: String, token: String) -> Result<(), String>;
#[tauri::command] fn journal_tail(limit: usize) -> Result<Vec<JournalEntry>, String>;
#[tauri::command] fn reveal(root_id: String, path: String) -> Result<(), String>;
#[tauri::command] fn open_path(root_id: String, path: String) -> Result<(), String>;
#[tauri::command] fn watch_dirs(root_id: String, dirs: Vec<String>) -> Result<(), String>;
```

Register with `tauri::generate_handler![...]`. Return `Err(String)` for user-facing failures; log the full error in Rust.

State:

```rust
pub struct AppState {
    pub roots: Mutex<HashMap<String, PathBuf>>,
    pub plans: Mutex<HashMap<String, StoredPlan>>,
    pub icons: Mutex<LruCache<IconKey, String>>,
    pub watchers: Mutex<HashMap<PathBuf, RecommendedWatcher>>,
}
```

`manage(AppState::default())`. Never hold a mutex across an `await` or a blocking call.

## Data contracts

All structs use `#[serde(rename_all = "camelCase")]`.

```rust
pub struct NodeDto {
    pub id: String,            // absolute path
    pub parent_id: Option<String>,
    pub name: String,
    pub path: String,
    pub kind: NodeKind,        // folder | file
    pub is_symlink: bool,
    pub is_package: bool,      // .app, .photoslibrary, ...
    pub is_hidden: bool,
    pub has_children: Option<bool>,
    pub child_count: Option<u32>,
    pub size: Option<u64>,     // files only
    pub modified_at: Option<i64>,
    pub error: Option<String>, // unreadable directory
}

pub enum Operation {
    Move { source: String, destination_dir: String },
    Copy { source: String, destination_dir: String },
    Rename { path: String, new_name: String },
    Mkdir { parent_dir: String, name: String },
    Trash { path: String },
}

pub struct PlannedStep {
    pub operation: Operation,
    pub source: String,
    pub destination: String,
    pub conflict: Option<Conflict>,  // exists | caseOnly | crossVolume | invalidName
    pub warning: Option<String>,
}

pub struct OperationPlan {
    pub plan_id: String,
    pub root_id: String,
    pub steps: Vec<PlannedStep>,
    pub warnings: Vec<String>,
    pub created_at: i64,
    pub expires_at: i64,
}

pub struct ApplyResult {
    pub completed: u32,
    pub failed: u32,
    pub undo_token: Option<String>,
    pub errors: Vec<StepError>,
}
```

Rules:

- Plans expire after 5 minutes, or immediately if the affected tree changes. Revalidate every step at apply time.
- `apply_plan` rejects a stale plan and asks the caller to re-plan.
- Every applied batch returns an `undo_token`. Undo reverses completed steps in reverse order.
- Append to `app_data_dir/journal.jsonl`: RFC3339 timestamp, actor, planId, step, result, error, undo token. Rotate at 5 MB.
- **No per-entry `stat` during listing.** Use `DirEntry::file_type()` and `metadata()` only where needed. Never recurse into symlinks.

## Features

### M1: Read-only graph

- Welcome state with "Open Folder…" and recent roots. Persist up to 10 recents in `app_data_dir/recents.json` (Rust side, not localStorage).
- Native folder picker via `rfd::FileDialog::new().pick_folder()`.
- On launch, reopen the last root if it still exists.
- Scan depth 2 by default (root + children + grandchildren). Configurable 1–5.
- Folders only by default; a toolbar toggle includes files as leaves.
- Lazy expansion through `list_children`. Never walk the whole disk.
- Collapse at the depth limit with a `+N` badge when children exist.
- Real icons via `file_icon_provider`, cached by path + mtime, fetched lazily as nodes render, returned as a PNG data URL. Concurrency limit 8.
- Show symlink, package, hidden, and locked badges. Do not recurse into symlinks.
- Pan, zoom, fit-to-view, and a small zoom HUD. Min zoom 0.25x, max 2x. `Cmd/Ctrl+0` fits.
- Overview mode below 0.5x: hide subtitles and badges, keep icon + name.
- Search filters loaded node names, dims non-matches, expands matching ancestors, and jumps to the first match.
- Inspector: name, kind, path, size, modified date, permissions, symlink target, "Reveal", "Open", "Copy Path". Folder size is computed only on request.

### M2: File management

- Internal pointer-drag: drag a card body onto a folder card, a breadcrumb segment, or a sidebar root to **move** it.
- Hold Option/Alt while dragging to copy instead of move.
- Spring-load a collapsed folder after 600 ms of hover so it opens as a drop target.
- External drop-in from Finder/Explorer via Tauri's window drag-drop event. Same volume moves, cross-volume copies, Option forces copy. Validate every dropped path.
- Multi-select with Cmd/Ctrl-click and Shift-click; drag the whole selection.
- Inline rename on Return or context menu. Validate names per platform. Handle case-only renames with a temporary name.
- New Folder in the selected folder or the root.
- Move to Trash via the `trash` crate. Trash is **not** undoable in v1; show a toast with "Reveal". Confirm before trashing a folder or a multi-selection.
- Undo/redo for move, copy, rename, and new folder. `Cmd/Ctrl+Z`, `Cmd/Ctrl+Shift+Z`.
- Conflict handling: Keep Both (default), Replace (explicit destructive confirm), Skip, Cancel, with "Apply to all".
- Progress for batches with per-item status and "Stop after current item".
- Reject moving a folder into itself or a descendant.
- Cross-volume moves: copy, verify, then trash the source. If the copy fails, keep the source and report.
- Watch only expanded directories with `notify` (non-recursive), debounce 250 ms, re-list the affected directory. Rescan on window focus as a fallback.

### M3: Agent seam

- Commands: `snapshot`, `plan_ops`, `apply_plan`, `undo`, `journal_tail`.
- `snapshot` is depth-limited (max 4), skips symlinks, caps at 5,000 nodes, and returns stable JSON.
- The UI uses the same commands. There is no second code path.
- Agent plans render as a **Plan Sheet**: source → destination rows, conflicts, warnings, bytes involved, and Approve/Reject. Highlight source and destination nodes in the graph. Ghost destination nodes are a stretch.
- `approval: "automation"` is only accepted when the user has enabled automation for that root in Settings. Default is off.
- Write `docs/agent-adapter.md` explaining how a future local process or MCP server would call the bus. Do not implement the server.
- No network listeners and no HTTP surface in v1.

### M4: Polish

- Native app menu with standard roles and shortcuts. File: Open, New Folder, Close. Edit: Undo, Redo, Rename, Move to Trash. View: zoom, fit, show files, show hidden, inspector. Go: up, root, recents. Use Tauri's menu API, not HTML.
- Custom node context menu: Open, Reveal, Rename, New Folder, Copy, Move To…, Move to Trash, Copy Path, Get Info.
- Settings: default depth, show files, show hidden, confirm trash, animations, automation per root, reset recents.
- Window state persistence (size/position) in app data.
- Keyboard navigation: arrows traverse the visible tree, Return renames, Space opens the inspector preview, Enter opens the item, `Cmd/Ctrl+Delete` trashes.
- First-run sheet: what the app can read/write, that everything stays local, and a note about macOS folder permissions.
- Packaging and docs for all three platforms. macOS hardened runtime and notarization notes.
- Drag-out to Finder/Explorer is a stretch goal here (native API only, no HTML5 drag). Defer if it needs a macOS-only plugin.

## Layout

- Horizontal tidy tree: root on the left, children to the right.
- Fixed node card 220x48 pt, column width 260.
- Plain-JS layout in `graph.js`, computed post-order over the **visible** tree only:
  - `height(n) = max(cardHeight, sum(height(child)) + gap * (n-1))` for expanded folders.
  - `y(n)` = vertical center of its children block; leaves stack top to bottom.
  - `x(n) = depth(n) * 260`.
- 12 pt vertical gap between siblings. Deterministic for the same visible tree.
- Collapsed subtrees are excluded entirely, not hidden.
- Edges: one `<svg>` behind the nodes, quadratic bezier or smoothstep, 1.5 px, 25% label color. Add a class on the root-to-selection path.
- Animate with CSS `transition: transform 180ms ease` on `.node`; disable under `prefers-reduced-motion`.
- Fit view with 0.2 padding after opening a root and after large expansions.
- Rerender only on structural change (expand, collapse, load, move). Pan/zoom changes one CSS transform on `#world`; it never touches the DOM.

## Node card design

- Real icon 20x20 (from a 32 px PNG), `image-rendering: auto`.
- Name 13 px, truncated in the middle, `title` with the full name.
- Subtitle 11 px: "12 items" for folders when known, size for files.
- Left chevron for folders with children; rotate on expand.
- Badges on the right: symlink, package, hidden, lock, cloud.
- Selected: accent-tinted fill + 1.5 px accent border. Hover: elevated shadow. Drop target: dashed accent ring + slight scale. Dragging: 60% opacity.
- Loading state inside the card while children are fetched.
- Use CSS variables for light/dark; never hardcode colors.

## macOS-like visual system

- System font stack: `-apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif`. Monospace for paths.
- 8 pt spacing grid, 13 px body, 11 px secondary, 20 px title.
- Window: `titleBarStyle: "Overlay"` and `hiddenTitle: true` on macOS. Opaque background elsewhere; keep native frames on Windows/Linux.
- Sidebar 220 px, toolbar 52 px, inspector 280 px, status bar 24 px.
- Graph background: window background with a 24 px dot grid at 4% opacity, toggleable.
- Empty states: no folder selected, empty folder, permission denied, root disappeared.
- Toast bottom-center with an action button, auto-dismiss 4 s.
- Native menus use platform roles so shortcuts and labels feel right (Cmd on macOS, Ctrl elsewhere).

## Cross-platform rules

- Use `Path`, `PathBuf`, `join`, and `strip_prefix`; never hardcode `/`. Windows drive letters and UNC paths must work.
- Name validation:
  - All platforms: reject empty, `.`, `..`, `/`, `\0`. Reject 255+ bytes. Reject a name equal to the destination itself.
  - Windows: reject `< > : " \ | ? *`, reserved device names (CON, PRN, AUX, NUL, COM1–9, LPT1–9), and trailing dots/spaces.
  - macOS: allow the POSIX set but warn on `:` because Finder displays it as `/`.
  - Linux: allow anything except `/` and NUL.
- Case sensitivity: probe by platform (Windows/macOS default case-insensitive, Linux case-sensitive). Implement case-only rename by renaming to a temp name first, then to the target.
- Detect cross-device moves via `io::ErrorKind::CrossesDevices`; fall back to recursive copy + `trash::delete`.
- Trash: `trash::delete` works on all three platforms. On Linux it needs `gio`; surface a clear error if unavailable.
- Permissions: map `PermissionDenied`, `NotFound`, `AlreadyExists`, `DirectoryNotEmpty`, `StorageFull` to readable messages. Show the failing path and the OS error, per item.
- Windows locked files: retry once after 150 ms, then report.
- macOS TCC: access to Desktop/Documents/Downloads/removable volumes may prompt or be denied. Show a "Grant Access" hint pointing to System Settings > Privacy & Security > Files and Folders. Do not loop prompts.
- Linux: respect XDG paths; handle case-sensitive names; test under GNOME and KDE if possible.
- Icons: `file_icon_provider` may return a generic icon on some Linux desktops. Fall back to a bundled folder/file SVG; never show a broken image.
- Dates and sizes: format in JS with `Intl.DateTimeFormat` and binary units using the platform locale.

## Security

- Tauri 2 capabilities: `src-tauri/capabilities/default.json` grants only `core:default` plus the specific window/menu/event permissions you use. No `fs`, `shell`, or `http` plugin.
- `tauri.conf.json` CSP: `default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'`. No `unsafe-eval`.
- No remote content. Load only the bundled `src/` assets.
- Every path goes through `path_safety.rs`: make absolute, canonicalize the parent, ensure `strip_prefix(root)` succeeds, resolve symlinks for existing ancestors, and reject the root itself for mutations.
- Never expose a generic `read_file`/`write_file`/`exec` command to the renderer. Only the listed commands.
- Never use `opener` with an unvalidated path. Validate, then open or reveal.
- No `eval`, no dynamic `import()` of remote code, no loading remote modules.
- Journal files and logs live under app data only; never write next to user files.

## Performance budgets

- Cold start to interactive: under 500 ms on an M1 Mac.
- List a 5,000-entry directory: under 200 ms, off the UI thread.
- Pan/zoom: 60 fps with 1,000 visible nodes.
- Icon fetch: concurrency 8; cache in Rust and in JS by path.
- No synchronous filesystem calls on the UI thread (JS is single-threaded; do all I/O in Rust commands).
- Depth limit and "show first 500" for pathological directories, with a "Load more" action.
- Memory under 250 MB with 10,000 loaded nodes.

## Edge cases

- Symlink loops and symlinks to missing targets. Never recurse.
- Packages/bundles treated as files by default, with an opt-in to browse.
- Hidden files, `.DS_Store`, dotfiles.
- Permission-denied folders: lock badge, error on expand, clear message.
- Empty folders and folders with 10,000 children.
- Unicode, emoji, RTL names, combining characters, names with spaces.
- Case-only renames on case-insensitive volumes.
- File disappears mid-operation; drive ejected; network share drops.
- Read-only destinations and full disks.
- Root deleted or moved while open. Show a banner with "Locate" and "Close".
- Duplicate drops of the same paths in one batch.
- Moving a folder that contains the destination.
- Dragging a root out of itself (block).
- iCloud/OneDrive placeholder files (Windows/macOS): do not force downloads; show a cloud badge when detectable. Best-effort only.

## Testing

- `tests/fixtures.rs` creates temp trees with nested folders, unicode names, spaces, a symlink loop, a package, an unreadable folder, a case-only pair, and a 1,000-file folder.
- Rust tests: scan depth, flags, symlink handling, path containment, name validation per platform, plan conflicts, descendant checks, cross-volume strategy, case-only rename, undo ordering, plan expiry, journal rotation.
- Tests only touch temp directories. Never touch real user folders.
- Manual QA checklist in the README for macOS, Windows, and Linux.
- `cargo fmt --check`, `cargo clippy -- -D warnings`, and `cargo test` must pass. No JS lint step, because there is no npm.

## Milestones

Do them in order. Stop after each and give me a runnable build, a short summary, and what to test.

**M1 — Read-only graph.** Scaffold the Tauri app with the file layout above; folder picker, recents, scan depth, toggle files, lazy expand, real icons, tidy layout, pan/zoom/fit, badges, inspector basics, dark mode, empty/error states. Acceptance: `cargo tauri dev` launches; reopen and the last root loads; a 1,000-node tree pans smoothly; a symlink loop does not hang; permission-denied folders show a lock; the renderer makes no filesystem calls other than Tauri commands.

**M2 — File management.** Internal drag-move/copy, multi-select, external drop-in, breadcrumbs, spring-loading, conflict sheet, rename, new folder, trash, undo/redo, progress, cross-volume fallback, watcher refresh. Acceptance: moving a folder into its own descendant is blocked; a 50-item batch can be undone; a case-only rename works; dropping from Finder moves the file; no shell commands and no permanent deletion.

**M3 — Agent seam.** CommandBus commands, plan/apply/undo, plan sheet, journal, adapter doc, tests. Acceptance: an in-process test client can query the graph, plan a move, see conflicts, apply with approval, and undo; no HTTP listener.

**M4 — Polish and packaging.** Menus, context menu, settings, keyboard navigation, accessibility pass, window state, app icon, installers for all three platforms, README, notarization docs. Acceptance: `cargo tauri build` produces a runnable `.app`/`.dmg`; menus and shortcuts work; the watcher does not rescan the whole tree.

## Definition of done for v1

- A packaged app runs on macOS 14+, Windows 11, and Ubuntu 24.04 from the same codebase.
- The full flow works: choose folder → see hierarchy → drag to reorganize → undo.
- No permanent deletion, no silent overwrite, no filesystem access from the renderer.
- Keyboard and screen-reader access for every action.
- README documents the architecture, command contract, and how an agent adapter plugs in.
- No unhandled Rust panics or rejected commands on permission errors.

## Working agreement

Before writing code, restate the plan in 10 lines and list assumptions. Then implement M1 only. After each milestone, show me how to run it and wait for feedback before starting the next one.

Ask before: adding a crate, changing the stack, enabling remote content, or touching files outside the app's userData directory.
