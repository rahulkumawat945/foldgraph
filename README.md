# FoldGraph

A cross-platform desktop app that turns a folder into an interactive directory graph. Open a
folder, see its hierarchy as foldable directory branches, and reorganize files directly on the
canvas: drag to move, copy, rename, create folders, and send items to Trash.

Working titles in source material: the original brief calls the app **Branch**; the UI mock is
labelled **NodeFinder**. This repository calls it **FoldGraph** (the workspace project name).
Renaming is a copy change plus packaging identifiers, not an architecture change.

## Status

M1.1 — the secure Electron shell. The app launches, opens a folder through the native picker,
registers it as a root, and persists recents/last root. The graph canvas arrives in M1.4.

```bash
npm install
npm run dev        # Electron window with the welcome state
npm run typecheck
npm run test
npm run lint
npm run build      # production bundle in out/
```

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
