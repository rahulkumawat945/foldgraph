# 0002 — Rebuild on Tauri 2 + Rust; retire the Electron implementation

- Date: December 12, 2026
- Status: accepted
- Supersedes: the Electron/React implementation and the Electron-specific parts of decision 0001

## Context

The first implementation (M1 read-only graph, M2.1 operations engine, M2.2 drag/copy/undo) was
built on Electron + React + TypeScript. On December 12 the product owner supplied a replacement
brief, `docs/design/PROMPT.md`, that requires **Tauri 2 + Rust + vanilla JavaScript/plain CSS**:
no npm, no bundler, no React, no TypeScript, and no third-party graph or state library.

The product itself is unchanged: a cross-platform directory graph with real OS icons, foldable
trees, direct manipulation, an operation journal, and a narrow seam for a future agent. Only the
implementation technology changes.

## Decision

1. **Rebuild the app on Tauri 2.** Rust owns every filesystem and OS operation. The renderer is
   static `src/` assets served by Tauri and calls only the documented Tauri commands.
2. **The Electron/React implementation is retired.** It remains in git history and is tagged
   `electron-final` for reference. It is not a migration source; do not port TypeScript modules
   or React components.
3. **The new `docs/design/PROMPT.md` is the source of truth** for behavior, security, data
   contracts, and acceptance. The old Electron prompt is historical.
4. **Presentation still follows the latest v2 mocks** in `docs/design/nodefinder-light.html` and
   `nodefinder-dark.html`: branch-group cards, 204 px columns, 28 px rows, the macOS system
   palette, pill controls, and the floating inset sidebar. Decision 0001's rule remains in force:
   design wins on presentation, the brief wins on behavior, security, and data contracts.
5. **The ticket chain is rebuilt** for the Rust architecture. Electron milestones that were not
   delivered are cancelled as superseded; delivered Electron tickets stay `done` as history.

## Consequences

- Rust toolchain and the Tauri CLI are required to run or build the app (`cargo tauri dev`,
  `cargo tauri build`). There is no `npm install` or frontend build step.
- Verification is `cargo fmt --check`, `cargo clippy -- -D warnings`, and `cargo test`.
- The agent seam moves to `src-tauri/src/core`, which must stay free of `tauri` imports so the
  planner remains testable and portable.
- The old design mocks remain valid as visual references; the NodeFinder layout is implemented
  in vanilla JS/DOM, without React Flow.
