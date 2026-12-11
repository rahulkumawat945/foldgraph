# FoldGraph

> **Rewrite in progress.** The app is moving from Electron/React to **Tauri 2 + Rust + vanilla
> JavaScript**. The new source of truth is `docs/design/PROMPT.md`; the decision is recorded in
> `docs/decisions/0002-tauri-rewrite.md`. The Electron implementation is preserved at the
> `electron-final` tag and is no longer the delivery target.

A cross-platform desktop app that turns a folder into an interactive directory graph. Open a
folder, see its hierarchy as foldable directory branches, and reorganize files directly on the
canvas: drag to move, copy, rename, create folders, and send items to Trash.

Working titles in source material: the original brief calls the app **Branch**; the UI mock is
labelled **NodeFinder**. This repository calls it **FoldGraph** (the workspace project name).
Renaming is a copy change plus packaging identifiers, not an architecture change.

## Status

T1 scaffold. The Electron implementation has been removed from the working tree and replaced by
a Tauri 2 shell: a Rust binary (`src-tauri/`) that opens one window with a static welcome page
(`src/`). The window shows the product title, empty-state copy, and an inert Open Folder control.

Folder picking, scanning, the directory graph, and all file operations are still ahead (M1–M4 in
the brief). The renderer has no filesystem access; the only command wired today is `app_info`.

## Stack

- **Tauri 2** desktop shell; the Rust backend owns every OS and filesystem operation.
- **Vanilla JavaScript (ES modules) + plain CSS** in `src/`, served as static assets. No npm, no
  bundler, no TypeScript, no React/Vue/Svelte.
- Rust crates (closed list for the scaffold): `tauri` 2, `serde`, `serde_json`; `tauri-build` as
  the build dependency.
- `src-tauri/src/core` stays free of `tauri` imports so scanning, planning, and the future agent
  adapter remain testable and portable.
- `capabilities/default.json` grants only `core:default`; there is no `fs`, `shell`, or `http`
  plugin and no remote content.

## Run locally

Prerequisites: a Rust toolchain and the Tauri CLI 2 (`cargo tauri --version`). There is no Node
install step.

```bash
cargo tauri dev      # compile the Rust app and open the FoldGraph window
cargo tauri build    # produce a release bundle for the current platform
```

The first `cargo tauri dev` compiles the Tauri dependency tree and can take several minutes.
Stopping it with Ctrl+C closes the app.

## Verify

Run from `src-tauri/` (the Cargo project root):

```bash
cd src-tauri
cargo fmt --check
cargo clippy -- -D warnings
cargo test
```

## Layout

```
src/                      static renderer, served as-is by Tauri
  index.html              shell markup
  style.css               design tokens, layout, welcome state
  app.js                  boot, store subscription, Tauri invoke wiring
  store.js                state object, mutators, subscriptions
  graph.js                graph viewport (layout lands with M1)
  ui.js                   welcome view and status bar rendering
  format.js               bytes, dates, middle-truncation helpers
src-tauri/
  Cargo.toml              Rust dependencies (closed list)
  build.rs                tauri-build
  tauri.conf.json         product name, identifier, window, CSP
  capabilities/           least-privilege window capability
  icons/                  generated app icons
  src/
    main.rs               builder, managed state, command registration
    state.rs              app state (root registry lands with M1)
    commands.rs           the Tauri command surface
    core/mod.rs           pure Rust core, no tauri imports
docs/                     product brief, decision records, design mocks
```

## Security baseline

- `tauri.conf.json` CSP: `default-src 'self'; img-src 'self' data:; style-src 'self'
  'unsafe-inline'; script-src 'self'`. No `unsafe-eval`, no remote content.
- `capabilities/default.json` grants only `core:default` to the main window.
- The renderer calls named Tauri commands (`window.__TAURI__.core.invoke`); it never receives a
  path or filesystem API.
- Icons and all future file I/O are Rust-side only.

## Source material

- `docs/design/PROMPT.md` — product brief, milestones, data contracts, security rules.
- `docs/design/nodefinder-light.html` — interactive light-mode design.
- `docs/design/nodefinder-dark.html` — the same design in dark mode.
- `docs/decisions/0001-product-shape-and-design.md` — how the v2 mocks reconcile with the brief.
- `docs/decisions/0002-tauri-rewrite.md` — why the app moved to Tauri 2 + Rust.

Milestone tickets live in the FoldGraph project in Multica.
