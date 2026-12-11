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

Everything reads through the Tauri commands listed below. The renderer has no filesystem API.

## Stack

- **Tauri 2** desktop shell; the Rust backend owns every OS and filesystem operation.
- **Vanilla JavaScript (ES modules) + plain CSS** in `src/`, served as static assets. No npm,
  bundler, TypeScript, or React/Vue/Svelte.
- Rust crates: `tauri` 2, `serde`, `serde_json`, `rfd`, `file_icon_provider`, and `opener`
  (validated paths only). `tauri-build` is the build dependency.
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
| `get_icon(rootId, path)` *(async)* | Real OS icon as a data URL |
| `node_details(rootId, path)` *(async)* | Permissions, symlink target, size, modified time |
| `reveal(rootId, path)` *(async)* | Reveal the link itself in Finder/Explorer |
| `open_path(rootId, path)` *(async)* | Open a resolved in-root target |
| `snapshot(rootId, depth)` *(async)* | Depth-capped snapshot; child counts derive from collected children |

Path rules: `resolve_leaf` canonicalizes the parent, keeps the last component un-followed, and
proves containment for inspector/reveal. `open_path` uses `resolve_existing`, which follows links
and rejects targets outside the root.

Snapshots read each directory once: a folder's `childCount` is derived from the children already
collected, and a folder at the snapshot depth limit reports an unknown count (`null`) instead of
triggering a second listing.

## Layout

```
src/                      static renderer, served as-is by Tauri
  index.html              toolbar, floating sidebar, canvas, inspector, welcome shell
  style.css               light/dark tokens, layout, groups, rows, inspector, states
  app.js                  boot, explicit render loop, events, command wiring
  store.js                state, listing/tree selectors, filters, search derivation
  graph.js                pure layout + DOM groups + edges + pan/zoom/fit/overview
  ui.js                   welcome, sidebar, breadcrumb, inspector, theme, toast, banner
  icons.js                inline SVG chrome icons and image fallbacks
  format.js               bytes, dates, kinds, breadcrumbs, friendly errors
  favicon.svg             app mark used by the webview
  theme-boot.js           pre-paint light/dark/system seed from localStorage
src-tauri/
  Cargo.toml              Rust dependencies (closed list)
  build.rs                tauri-build
  tauri.conf.json         product name, identifier, window, CSP
  capabilities/           least-privilege window capability
  icons/                  generated app icons
  src/
    main.rs               builder, managed state, command registration
    state.rs              testable service layer behind the commands
    commands.rs           the Tauri command surface
    core/
      scan.rs             one-level listing + snapshot
      roots.rs            root registry, recents, last-root reattach
      path_safety.rs      root containment, resolve_leaf
      inspect.rs          permissions, symlink target, size, modified time
      icons.rs            real OS icons + PNG cache
docs/                     product brief, decision records, design mocks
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
- `docs/decisions/0001-product-shape-and-design.md` — how the v2 mocks reconcile with the brief.
- `docs/decisions/0002-tauri-rewrite.md` — why the app moved to Tauri 2 + Rust.
