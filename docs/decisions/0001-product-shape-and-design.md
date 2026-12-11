# 0001 — Product shape and design reconciliation

Date: 2026-12-11
Status: accepted for M1

## Context

Two source documents describe the app:

1. `docs/design/PROMPT.md` — the original brief. It specifies a horizontal tidy tree of fixed
   220×48 node cards drawn with React Flow, one node per file/folder.
2. `docs/design/nodefinder-light.html` / `nodefinder-dark.html` — the attached visual design. It
   draws each directory as a **column card** with a 28 px header and 28 px rows, foldable from the
   header, connected row → child group.

The user explicitly asked for the designs to be followed, including foldable nodes. The design wins
where the two disagree on presentation; the brief wins on behavior, security, and data contracts.

## Decisions

### D1. Directory groups, not per-item cards

Each directory is one React Flow custom node ("branch group") containing:

- a 28 px header with folder icon, directory name, item count, and a fold button;
- 28 px rows for each child, with real file icons, name, and folder chevrons;
- a measured height (`44 + 28 × rowCount`), width 204 px, column pitch 290 px.

Parent → child edges run from the parent's directory row (right edge) to the child group header
(top-left), as in the design. The root group keeps the same shape without an inbound edge.

Rationale: the design's grouped columns read better for real directory trees and make folding a
first-class action. React Flow still provides pan, zoom, culling, selection, and edges.

### D2. Two independent fold states

- **Group fold** (header button): hides the group body, all descendant groups, and edges into
  them. The header remains visible, selectable, and a valid drop target. This is the "foldable
  node" behavior called out by the user.
- **Folder expansion** (row chevron / double-click): controls whether the child directory group is
  loaded and visible. Expansion is lazy; it never walks the whole disk.

Fold state is renderer state keyed by normalized path, reset when the root changes. Expansion state
is also renderer state; M1 does not persist it.

Folder expansion and group folding must not fight: folding a parent hides a child regardless of the
child's previous fold/expansion state; unfolding the parent restores the previous state.

### D3. Sizing and chrome follow the design

| Element | Design value | Brief value | Adopt |
|---|---|---|---|
| Toolbar height | 44 px | 52 px | 44 px |
| Sidebar width | 200 px | 220 px | 200 px |
| Inspector width | 260 px | 280 px | 260 px |
| Group width | 204 px | 220 px card | 204 px |
| Row height | 28 px | 48 px card | 28 px |
| Column pitch | 290 px | 260 px | 290 px |
| Dot grid | 20 px | 24 px | 20 px |
| Status bar | absent | 24 px | folded into sidebar footer + breadcrumb |

The design does not show a status bar; adding one would conflict with the bottom-left zoom HUD,
bottom-center toast, and bottom-right minimap. Root path and item counts live in the breadcrumb and
sidebar footer instead.

### D4. Theme tokens

The mock is built with Tailwind for prototyping, but the app uses plain CSS variables. The palette
is lifted verbatim from the mock's Tailwind config and exposed as semantic tokens. Revision 2
(December 12, 2026) moves the palette to macOS system colors and adds the pill/inset chrome pass:

Light: surface `#F8F8FA`, container-lowest `#FFFFFF`, container-low `#F3F3F5`,
container `#ECECEE`, container-high `#E5E5EA`, container-highest `#DCDCE0`,
on-surface `#1D1D1F`, on-surface-variant `#636366`, outline `#8E8E93`,
outline-variant `#DFDFE3`, primary `#0058BC`, primary-container `#007AFF`, accent `#007AFF`.

Dark: surface `#1C1C1E`, container-lowest `#161618`, container-low `#242426`,
container `#2C2C2E`, container-high `#343436`, container-highest `#3E3E42`,
on-surface `#F5F5F7`, on-surface-variant `#A1A1A6`, outline `#8E8E93`,
outline-variant `#38383A`, primary `#66B2FF`, primary-container `#0A84FF`, accent `#0A84FF`.

Chrome: pill-shaped toolbar controls, a floating inset sidebar, `rounded-lg` group cards,
inset row padding with 4 px gaps, and layered macOS shadows (`finder-shadow`, `mac-pill`,
`mac-sidebar-shadow`, `menu-shadow`). Radii: 4 / 6 / 8 px plus full pills. Spacing grid: 4 px.
Type: 15/600, 13/600, 13/400, 12/500, 11/500, 11 mono.

Theme follows the OS by default (`nativeTheme`), with a manual light/dark/system override stored in
settings. No colors are hardcoded in components; everything reads a variable.

### D5. Typography

The mock uses Geist and Geist Mono. The brief asks for the system stack. M1 ships the system stack
(`-apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif`) so there is no font
dependency and no remote fetch under CSP. Geist may be vendored later as an optional self-hosted
asset with its OFL license; it must not be loaded from a CDN.

Monospace is used for paths, counts, and sizes.

### D6. Presentation that is deferred

- The mock's "Organize" toolbar action and AI preview banner are visual placeholders only in M1.
  They are disabled with a "Available with agent planning" tooltip until M3.
- Minimap is a lightweight overview, not a second interactive React Flow instance.
- The traffic-light buttons are native window controls on macOS (`hiddenInset`), not HTML buttons.
  On Windows/Linux the native frame stays.
- The mock's inline "Get Info / Duplicate" context entries can be present but disabled until their
  feature lands; do not ship dead actions without a disabled state.

### D7. Temporary repository

The remote repository is not available yet. `~/Desktop/foldgraph` is a real git repository and is
bound to the Multica project as a `local_directory` resource in worktree mode. It is a staging
target, not a second source of truth: when the user supplies the remote, add it to the project and
push this history. Do not develop in the user's live Desktop copy outside the runtime worktree.

## Consequences

- Tickets reference grouped directory nodes, not 220×48 cards.
- Layout tests assert group heights and column placement, not card slots.
- Fold behavior is part of M1 acceptance, not a later polish item.
- Screenshots in the README will show the grouped-column layout.
