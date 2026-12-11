# Build Prompt: "Branch" — a cross-platform directory graph (Electron + React)

> Paste this document into your coding agent. Working title: **Branch**. Rename it if you like.
>
> This version targets macOS first, with Windows and Ubuntu supported from the same codebase. It replaces the earlier native-Swift plan.

## Mission

Build a desktop app that lets me pick a folder and see its directory hierarchy as a clean, interactive graph. Folders and files use their real operating-system icons. I can reorganize the tree directly from the graph: drag to move, copy, rename, create folders, and send items to the trash. The UI should feel at home on macOS and still look correct on Windows 11 and Ubuntu.

The architecture must leave a clean seam for a future AI agent that proposes folder reorganizations. Build the seam now; do not build an agent chat UI yet.

## Stack (do not change without asking)

- **Electron** (latest stable) + **TypeScript**.
- **electron-vite** scaffold with **React** and TypeScript.
- **@xyflow/react** (React Flow) for the graph canvas, pan/zoom, edges, and culling.
- **d3-hierarchy** for tidy-tree layout.
- **chokidar** for cross-platform filesystem watching.
- **zustand** for renderer state.
- Plain CSS with CSS variables. No Tailwind, no component library.
- **lucide-react** for toolbar/UI glyphs. Real file icons come from Electron.
- **electron-builder** for packaging (dmg/zip, nsis, AppImage/deb).
- **Vitest** for unit tests. No Playwright requirement for v1.

Why Electron and not Rust/Tauri:

1. `app.getFileIcon(path)` gives real shell icons on macOS, Windows, and Linux with one API. Tauri requires per-OS icon extraction.
2. Finder/Explorer drag-out is built in via `webContents.startDrag({ files })`. Tauri needs native plugins, and the mature ones are macOS-only or third-party.
3. The hard parts of this app are OS integration and UI, not raw CPU. Electron removes both blockers.

If the user later insists on Rust, keep `src/core` and `src/renderer` portable and replace only the Electron main/preload layer with Tauri v2 commands. Do not start there.

## Non-goals for v1

- No cloud sync, tags, duplicate finder, or content search.
- No permanent deletion. Trash only.
- No shell commands for file operations.
- No third-party graph library beyond React Flow.
- No agent UI, HTTP server, or MCP server yet.
- No mobile or web build.

## Project structure

```
branch/
  package.json
  electron.vite.config.ts
  electron-builder.yml
  src/
    main/
      index.ts              # app lifecycle, windows
      window.ts
      menu.ts               # native app menu, accelerators
      ipc.ts                # typed IPC handlers, sender validation
      roots.ts              # open-root registry + path validation
      icons.ts              # getFileIcon + cache
      drag.ts               # startDrag for drag-out
      watcher.ts            # chokidar per expanded directory
    preload/
      index.ts              # contextBridge API only
    shared/
      types.ts              # GraphNode, RootInfo, Operation, Plan, results
      ipc-contract.ts       # channel names + payload types
    core/                   # pure Node/TS, no Electron imports
      scan.ts               # readdir, depth limits, flags
      layout.ts             # tidy tree positions
      plan.ts               # validate + build OperationPlan
      execute.ts            # perform ops, progress events
      undo.ts
      journal.ts
      commands.ts           # CommandBus: query/plan/apply/undo
      path-safety.ts        # root containment, name validation
    renderer/
      index.html
      src/
        main.tsx
        App.tsx
        state/store.ts
        components/
          Sidebar.tsx
          Toolbar.tsx
          Breadcrumbs.tsx
          GraphCanvas.tsx
          BranchNode.tsx
          Inspector.tsx
          StatusBar.tsx
          ContextMenu.tsx
          RenameField.tsx
          ConflictSheet.tsx
          PlanSheet.tsx
          ProgressSheet.tsx
          Toast.tsx
        styles/
          tokens.css
          app.css
  tests/
    fixtures.ts             # builds temp trees
    plan.test.ts
    layout.test.ts
    path-safety.test.ts
  docs/
    agent-adapter.md
```

`src/core` must not import Electron. That keeps the planner testable and the agent seam portable.

## Architecture

- The **main process** owns all filesystem access. The renderer never gets `fs`.
- The **preload** exposes a narrow typed API on `window.branch` via `contextBridge`. No `ipcRenderer` exposure.
- The **renderer** requests children lazily and renders only loaded nodes.
- A **root registry** in main maps `rootId` to an absolute path. Every request includes `rootId`; every path is validated inside that root after resolving symlinks and `..`.
- The **CommandBus** in `src/core/commands.ts` is the single entry point for queries, plans, applies, and undos. Both the UI and a future agent use it.

Recommended preload surface:

```ts
window.branch = {
  pickFolder(): Promise<RootInfo | null>,
  recents(): Promise<RootInfo[]>,
  openRoot(path: string): Promise<RootInfo>,
  listChildren(rootId: string, dirPath: string): Promise<GraphNode[]>,
  icon(rootId: string, path: string): Promise<string>, // data URL
  plan(rootId: string, operations: Operation[]): Promise<OperationPlan>,
  apply(rootId: string, planId: string, approval: 'user' | 'automation'): Promise<ApplyResult>,
  undo(rootId: string, token: string): Promise<void>,
  reveal(rootId: string, path: string): Promise<void>,
  open(rootId: string, path: string): Promise<void>,
  pathForFile(file: File): string, // webUtils.getPathForFile
  startDrag(rootId: string, paths: string[]): Promise<void>,
  onFsChanged(cb: (event: FsChangeEvent) => void): () => void,
  onCommand(cb: (command: MenuCommand) => void): () => void,
};
```

## Data contracts

`GraphNode`:

```ts
type GraphNode = {
  id: string;              // normalized absolute path for v1
  parentId: string | null;
  name: string;
  path: string;
  kind: 'folder' | 'file';
  isSymlink: boolean;
  isPackage: boolean;      // .app, .photoslibrary, etc.
  isHidden: boolean;
  childCount?: number;     // only when the folder has been listed
  size?: number;           // files only; folder size is on demand
  modifiedAt?: number;
  hasChildren?: boolean;   // lets the UI show an expand affordance
};
```

`Operation`:

```ts
type Operation =
  | { op: 'move'; source: string; destinationDir: string }
  | { op: 'copy'; source: string; destinationDir: string }
  | { op: 'rename'; path: string; newName: string }
  | { op: 'mkdir'; parentDir: string; name: string }
  | { op: 'trash'; path: string };
```

`OperationPlan`:

```ts
type PlannedStep = {
  operation: Operation;
  source: string;
  destination: string;
  conflict: null | 'exists' | 'case-only' | 'cross-volume' | 'invalid-name';
  warning?: string;
};

type OperationPlan = {
  planId: string;
  rootId: string;
  steps: PlannedStep[];
  warnings: string[];
  expiresAt: number;
  createdAt: number;
};
```

Rules:

- Plans expire after 5 minutes, or immediately if the affected tree changes. Revalidate every step at apply time.
- `apply` rejects a stale plan and asks the caller to re-plan.
- Every applied batch returns an `undoToken`. Undo reverses completed steps in reverse order.
- Append to `userData/journal.jsonl`: timestamp, actor, planId, step, result, error, undo token. Rotate at 5 MB.

## Features

### M1: Read-only graph

- Welcome state with "Open Folder…" and a list of recent roots.
- Native folder picker (`dialog.showOpenDialog` with `openDirectory`). Persist up to 10 recents in settings.
- On launch, reopen the last root if it still exists.
- Scan depth 2 by default (root + children + grandchildren). Configurable 1–5.
- Folders only by default; a toolbar toggle includes files as leaves.
- Lazy expansion: children are read only when a folder is expanded. Never walk the whole disk.
- Collapse at the depth limit with a `+N` badge when children exist.
- Real icons via `app.getFileIcon`, cached by path + mtime, loaded lazily as nodes render.
- Show symlink, package, hidden, and locked badges. Do not recurse into symlinks.
- Pan, zoom, fit-to-view, and a small zoom HUD. Min zoom 0.25x, max 2x. Cmd/Ctrl+0 fits.
- Overview mode below 0.5x: React Flow's `onlyRenderVisibleElements` plus simplified node rendering. Do not render thousands of full cards.
- Search field filters loaded node names, dims non-matches, expands matching ancestors, and jumps to the first match.
- Inspector: name, kind, path, size, modified date, permissions, symlink target, "Reveal", "Open", "Copy Path". Folder size is computed only on request.

### M2: File management

- Drag a node onto a folder node, a breadcrumb segment, or a sidebar root to **move** it.
- Drag the selection from Finder into the graph onto a folder to move (same volume) or copy (cross-volume). Option/Alt forces copy.
- Hold Option while dragging internally to copy instead of move.
- Spring-load a collapsed folder after 600 ms of hover so it opens as a drop target.
- Multi-select with Cmd/Ctrl-click and Shift-click; drag the whole selection.
- Inline rename on Return or context menu. Validate names per platform. Handle case-only renames with a temporary name.
- New Folder in the selected folder or the root.
- Move to Trash via `shell.trashItem`. Trash is **not** undoable in v1; show a toast with "Open Trash" and "Reveal". Confirm before trashing a folder or a multi-selection.
- Undo/redo for move, copy, rename, and new folder. Cmd/Ctrl+Z, Cmd/Ctrl+Shift+Z.
- Conflict handling: Keep Both (default), Replace (explicit destructive confirm), Skip, Cancel, with "Apply to all".
- Progress sheet for batches with per-item status and "Stop after current item".
- Reject moving a folder into itself or a descendant.
- Cross-volume moves: copy, verify, then trash the source. If the copy fails, keep the source and report.
- Drag out to Finder/Explorer via a small grip handle on the selected node (drag the card body for internal moves, drag the grip to export). Use `webContents.startDrag({ files, icon })`. This split avoids fighting between HTML5 drag and native drag.
- Watch only expanded directories with chokidar (depth 0 per directory), debounce 250 ms, re-list the affected directory. Rescan on window focus as a fallback.

### M3: Agent seam

- `CommandBus` methods: `queryGraph(rootId, options)`, `plan(rootId, operations)`, `apply(rootId, planId, approval)`, `undo(rootId, token)`, `journal(since)`.
- The UI uses the same bus. There is no second code path.
- Agent plans render as a **Plan Sheet**: source → destination rows, conflicts, warnings, bytes involved, and Approve/Reject. Highlight source and destination nodes in the graph. Ghost destination nodes are a stretch.
- `approval: 'automation'` is only accepted when the user has enabled automation for that root in Settings. Default is off.
- Write `docs/agent-adapter.md` explaining how a future local process or MCP server would call the bus. Do not implement the server.
- No network listeners in v1.

### M4: Polish

- Native app menu with standard roles and shortcuts. File: Open, New Folder, Close. Edit: Undo, Redo, Rename, Move to Trash. View: zoom, fit, show files, show hidden, inspector. Go: up, root, recents.
- Custom node context menu: Open, Reveal, Rename, New Folder, Copy, Move To…, Move to Trash, Copy Path, Get Info.
- Settings: default depth, show files, show hidden, confirm trash, animations, automation per root, reset recents.
- Window state persistence (size/position).
- Keyboard navigation: arrows traverse the visible tree, Return renames, Space opens the inspector preview, Enter opens the item, Cmd/Ctrl+Delete trashes.
- First-run sheet: what the app can read/write, that everything stays local, and a note about macOS folder permissions.
- Packaging: dmg/zip, nsis, AppImage/deb. macOS hardened runtime and notarization docs. Include `NSDesktopFolderUsageDescription`, `NSDocumentsFolderUsageDescription`, `NSDownloadsFolderUsageDescription`, and `NSRemovableVolumesUsageDescription` in `extendInfo`.
- README with screenshots, architecture, command contract, and a demo script.

## Layout

- Horizontal tidy tree: root on the left, children to the right.
- Fixed node card 220x48 pt. `d3-hierarchy` `tree()` with `nodeSize([60, 260])`, then map to `{ x: depth, y: sibling }`.
- 12 pt vertical gap between siblings; parent centered on children.
- Deterministic output for the same visible tree. Unit-test it.
- Only visible (expanded) nodes participate. Collapsed subtrees are excluded.
- Edges: React Flow bezier or smoothstep, 1.5 px, 25% label color. Highlight the root-to-selection path.
- Animate position changes with CSS `transition: transform 180ms ease` on `.react-flow__node`; disable under `prefers-reduced-motion`.
- Fit view with padding 0.2 after opening a root and after large expansions.

## Node card design

- Real icon 20x20 (from `getFileIcon` at 32 px, displayed at 20).
- Name 13 px, truncated in the middle, tooltip with the full name.
- Subtitle 11 px: "12 items" for folders when known, size for files.
- Left chevron for folders with children; rotate on expand.
- Badges on the right: symlink, package, hidden, lock, cloud.
- Selected: accent-tinted fill + 1.5 px accent border. Hover: elevated shadow. Drop target: dashed accent ring + slight scale. Dragging: 60% opacity.
- Loading state inside the card while children are fetched.
- Use CSS variables for light/dark; never hardcode colors.

## macOS-like visual system

- System font stack: `-apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif`. Monospace for paths.
- 8 pt spacing grid, 13 px body, 11 px secondary, 20 px title.
- Window: `titleBarStyle: 'hiddenInset'` and `vibrancy: 'sidebar'` on macOS. On Windows 11 use `backgroundMaterial: 'mica'` where available; otherwise a solid `#f6f6f6`/`#1e1e1e`. Keep native frames on Windows/Linux.
- Sidebar 220 px, translucent on macOS, solid elsewhere. Toolbar 52 px. Inspector 280 px. Status bar 24 px.
- Graph background: window background with a 24 px dot grid at 4% opacity, toggleable.
- Empty states: no folder selected, empty folder, permission denied, root disappeared.
- Toast bottom-center with an action button, auto-dismiss 4 s.
- Native menus use platform roles so shortcuts and labels feel right (Cmd on macOS, Ctrl elsewhere).

## Cross-platform rules

- Use `path.join`, `path.sep`, and `path.relative`; never hardcode `/`. Windows drive letters and UNC paths must work.
- Name validation:
  - All platforms: reject empty, `.`, `..`, `/`, and NUL. Reject 255+ bytes.
  - Windows: reject `< > : " \ | ? *`, reserved device names (CON, PRN, AUX, NUL, COM1–9, LPT1–9), and trailing dots/spaces.
  - macOS: allow the POSIX set but warn on `:` because Finder displays it as `/`.
  - Linux: allow anything except `/` and NUL.
- Case sensitivity: probe by platform (Windows/macOS default case-insensitive, Linux case-sensitive). Implement case-only rename by renaming to a temp name first, then to the target.
- Detect cross-device moves via `EXDEV`; fall back to `fs.cp` + `shell.trashItem`.
- Trash: `shell.trashItem` works on all three platforms. On Linux it needs `gio`; surface a clear error if unavailable.
- Permissions: handle `EACCES`, `EPERM`, `EBUSY`, `ENOSPC`, `ENOTEMPTY`, `EEXIST`. Show the failing path and the OS error, per item.
- Windows locked files: retry once after 150 ms, then report.
- macOS TCC: access to Desktop/Documents/Downloads/removable volumes may prompt or be denied. Show a "Grant Access" hint pointing to System Settings > Privacy & Security > Files and Folders. Do not loop prompts.
- Linux: respect XDG paths; handle case-sensitive names; test under GNOME and KDE if possible.
- Use `webUtils.getPathForFile(file)` for dropped files. Do not rely on `File.path` (removed in modern Electron).
- Icons: `getFileIcon` may return a generic icon on some Linux desktops. Fall back to a bundled folder/file SVG; never show a broken image.
- Dates and sizes: use `Intl.DateTimeFormat` and binary units with the platform's locale.

## Security

- `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, `webSecurity: true`.
- No remote content. Load only the bundled renderer. Set a strict CSP:
  `default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'`.
- Validate `event.senderFrame.url` in every IPC handler.
- All paths go through `path-safety.ts`: make absolute, resolve, ensure `path.relative(root, target)` is inside the root, resolve symlinks for existing ancestors, and reject the root itself for mutations.
- Do not expose `fs`, `shell`, or `ipcRenderer` to the renderer. Only the preload API.
- Never use `shell.openExternal` with a path. Use `shell.openPath` and `showItemInFolder` on validated paths.
- No `eval`, no dynamic `require`, no loading remote modules.

## Performance budgets

- Cold start to interactive: under 1.2 s on an M1 Mac.
- List a 5,000-entry directory: under 400 ms, off the main thread.
- Pan/zoom: 60 fps with 1,000 visible nodes using culling and overview mode.
- Icon fetch: batch with a concurrency limit of 8; cache in main and renderer.
- No synchronous filesystem calls. No `fs.stat` loops on the UI thread.
- Depth limit and "show first 500" for pathological directories, with a "Load more" action.
- Memory under 400 MB with 10,000 loaded nodes.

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
- iCloud/OneDrive placeholder files (Windows/macOS): do not force downloads; show a cloud badge when detectable. Keep this best-effort.

## Testing

- `tests/fixtures.ts` creates temp trees with nested folders, unicode names, spaces, a symlink loop, a package, an unreadable folder, a case-only pair, and a 1,000-file folder.
- Unit tests: scan depth, flags, symlink handling, layout determinism, path containment, name validation per platform, plan conflicts, descendant checks, cross-volume strategy, case-only rename, undo ordering, plan expiry.
- Tests only touch temp directories. Never touch real user folders.
- Manual QA checklist in the README for macOS, Windows, and Linux.
- `npm run typecheck`, `npm run test`, `npm run lint` must pass.

## Milestones

Do them in order. Stop after each and give me a runnable build, a short summary, and what to test.

**M1 — Read-only graph.** Scaffold, open folder, recents, scan depth, toggle files, lazy expand, real icons, tidy layout, React Flow canvas, pan/zoom/fit, badges, inspector basics, dark mode, empty/error states. Acceptance: reopen the app and the last root loads; a 1,000-node tree pans smoothly; a symlink loop does not hang; permission-denied folders show a lock.

**M2 — File management.** Internal drag-move/copy, multi-select, external drop-in, breadcrumbs, spring-loading, conflict sheet, rename, new folder, trash, undo/redo, progress, cross-volume fallback, watcher refresh, drag-out via grip. Acceptance: moving a folder into its own descendant is blocked; a 50-item batch can be undone; a case-only rename works; dropping from Finder moves the file.

**M3 — Agent seam.** CommandBus, plan/apply/undo, plan sheet, journal, adapter doc, tests. Acceptance: an in-process test client can query the graph, plan a move, see conflicts, apply with approval, and undo.

**M4 — Polish and packaging.** Menus, context menu, settings, keyboard navigation, accessibility pass, window state, icons, installers for all three platforms, README, notarization docs.

## Definition of done for v1

- A packaged app runs on macOS 14+, Windows 11, and Ubuntu 24.04 from the same codebase.
- The full flow works: choose folder → see hierarchy → drag to reorganize → undo.
- No permanent deletion, no silent overwrite, no filesystem access from the renderer.
- Keyboard and screen-reader access for every action.
- README documents the architecture, command contract, and how an agent adapter plugs in.
- No unhandled promise rejections or crashes on permission errors.

## Working agreement

Before writing code, restate the plan in 10 lines and list assumptions. Then implement M1 only. After each milestone, show me how to run it and wait for feedback before starting the next one.

Ask before: adding a dependency, changing the stack, enabling remote content, or touching files outside the app's userData directory.
