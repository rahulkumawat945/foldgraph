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

M1 is complete: open a folder, see the foldable directory graph with real icons, fold groups,
lazy-expand folders, search, inspect, and switch light/dark. M2.1/M2.2 are merged: the operations
engine, internal drag move/copy, multi-select, conflict sheet, progress, and undo/redo. M2.3
(rename, new folder, Trash, context menu) is in progress.

The design mocks in `docs/design/` were revised on December 12 (macOS system palette, pill
controls, floating sidebar). That visual refresh is queued as M2.5; the current build still uses
the previous look.

## Run locally

Requires Node 20.19+ (Node 22 LTS recommended).

```bash
npm install
npm run dev        # Electron window with hot reload
npm run typecheck
npm run test
npm run lint
npm run build      # production bundle in out/
npm start          # run the production build from out/
```

File operations in the app are real. Use a scratch folder when trying drag, copy, or undo.
Stopping `npm run dev` with Ctrl+C closes the app.

This repository is initialized so the delivery pipeline has a local git target while the remote
repository is being prepared. When the remote is available it should be added as the project
resource and this history pushed unchanged.

## Source material

- `docs/design/PROMPT.md` — product brief, milestones, data contracts, security rules.
- `docs/design/nodefinder-light.html` — interactive light-mode design.
- `docs/design/nodefinder-dark.html` — the same design in dark mode.

## Planned stack

Electron + TypeScript, electron-vite, React, `@xyflow/react`, `d3-hierarchy`, `chokidar`, `zustand`,
plain CSS with custom properties, `lucide-react`, `electron-builder`, Vitest.

The hard rule: `src/core` is pure Node/TypeScript with no Electron imports, so graph scanning,
layout, and operation planning stay testable and portable.

## Documentation map

- `docs/decisions/0001-product-shape-and-design.md` — how the design mock reconciles with the brief,
  including foldable directory groups, sizing, typography, and theme decisions.
- Milestone tickets live in the FoldGraph project in Multica.
