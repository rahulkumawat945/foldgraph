# Agent adapter guide

FoldGraph's **agent seam** is the set of Tauri commands the renderer already uses. There is one
mutation path — `plan_ops`/`plan_import` → `apply_plan` → `undo` — and one graph reader,
`snapshot`. Nothing in this document requires a second code path, and **no server is implemented**:
there is no HTTP listener, no socket, and no network permission in v1.

A future local process or MCP host should either link `foldgraph` and drive `AppState` in-process,
or wrap the same Tauri commands from inside the app. It must not edit files directly, shell out,
or add a parallel planner.

## Where the bus lives

| Layer | File | Notes |
| --- | --- | --- |
| Command surface | `src-tauri/src/commands.rs` | Thin `#[tauri::command]` wrappers; renderer invoke names |
| Service layer | `src-tauri/src/state.rs` | `AppState`; the testable in-process client boundary |
| Pure core | `src-tauri/src/core/` | No `tauri` imports; scan, plan, apply, undo, journal, settings |

An in-process adapter calls the same `AppState` methods (`snapshot`, `plan_ops`, `plan_import`,
`apply_plan`, `undo`, `journal_tail`, `root_settings`, `set_root_automation`). The renderer calls
them through `invoke("…")`. Both take the identical arguments and return the identical JSON.

## Commands

Arguments and return values are camelCase on the wire. Failures are `Err(String)` with a short
`context: message` prefix; the full error is also logged on the Rust side.

| Command | Arguments | Returns |
| --- | --- | --- |
| `open_root` | `path` | `RootInfo` |
| `close_root` | `rootId` | — |
| `list_children` | `rootId`, `dir` | `DirListing` (one level, sorted, capped at 500) |
| `snapshot` | `rootId`, `depth` (`0–4`) | `GraphSnapshot` |
| `plan_ops` | `rootId`, `ops: Operation[]` | `OperationPlan` |
| `plan_import` | `rootId`, `dropId`, `destinationDir`, `mode` (`move` \| `copy`), `items: ImportItem[]` | `OperationPlan` |
| `apply_plan` | `rootId`, `planId`, `approval` (`user` \| `automation`) | `ApplyResult`; emits `op-progress` per step |
| `undo` | `rootId`, `token` | — |
| `journal_tail` | `limit` (capped at 500) | `JournalEntry[]`, newest first |
| `root_settings` | `rootId` | `RootSettings` |
| `set_root_automation` | `rootId`, `enabled` | `RootSettings` |
| `stop_plan` | `planId` | — (asks a running apply to stop after the current step) |

Discovery helpers the adapter can reuse: `app_info`, `recents`, `current_root`, `pick_folder`,
`node_details`, `get_icon`, `reveal`, `open_path`, `reveal_trash`, `next_available_name`.

Every path argument is resolved inside the open root (`path_safety.rs`): absolute paths, `..`,
symlink escapes, the root itself for mutations, and unreadable directories are rejected. The
renderer never receives a filesystem API.

## JSON shapes

### `Operation`

Serde-tagged by `kind`; every variant uses camelCase fields.

```json
{ "kind": "move", "source": "/Users/me/Inbox/report.txt", "destinationDir": "/Users/me/Archive", "destinationName": "report 2.txt" }
{ "kind": "copy", "source": "/Users/me/Inbox/report.txt", "destinationDir": "/Users/me/Projects" }
{ "kind": "rename", "path": "/Users/me/Inbox/report.txt", "newName": "summary.txt" }
{ "kind": "mkdir", "parentDir": "/Users/me/Inbox", "name": "2026" }
{ "kind": "trash", "path": "/Users/me/Inbox/old.txt" }
```

`destinationName` is optional and defaults to the source leaf name. Duplicate operations and two
steps targeting one path are reduced/warned at plan time, not at apply time.

### `PlannedStep`

```json
{
  "operation": { "kind": "move", "source": "/Users/me/Inbox/report.txt", "destinationDir": "/Users/me/Archive" },
  "source": "/Users/me/Inbox/report.txt",
  "destination": "/Users/me/Archive/report.txt",
  "conflict": "exists",
  "warning": null,
  "sourceBytes": 18432,
  "externalSource": false
}
```

- `source`/`destination` are absolute, resolved paths. `source` is empty for `mkdir`;
  `destination` is empty for `trash`.
- `conflict` is `null`, `"exists"`, `"caseOnly"`, `"crossVolume"`, or `"invalidName"`. `exists`
  and `invalidName` block apply until the caller re-plans; `caseOnly` and `crossVolume` are
  warnings with a defined strategy.
- `warning` is a human-readable note (`null` when none).
- `sourceBytes` is the regular-file source size, or `null` for folders, links, and `mkdir`.
  It is informational for the Plan Sheet and adapters; it is not used for validation.
- `externalSource`/`externalIndex` appear for steps planned from a recorded OS drop batch.

### `OperationPlan`

```json
{
  "planId": "6f0c2e2e-93c0-4f51-8c1b-0b9e2a0dbe41",
  "rootId": "root-8d3f9a0b2c4e6f80",
  "steps": [ /* PlannedStep[] */ ],
  "warnings": ["duplicate operation skipped: /Users/me/Inbox/a.txt"],
  "createdAt": 1765000000,
  "expiresAt": 1765000300
}
```

Plan ids are UUIDs. Plans live in memory, expire after **300 seconds** (`PLAN_TTL_SECONDS`), and
carry fingerprints of every affected directory. `apply_plan` revalidates all of that before the
first mutation: expiry, containment, source existence, destination absence, symlink resolution,
and the directory fingerprints. A plan whose tree changed is rejected with `plan is stale: …;
re-plan` and is returned to the store so the adapter can re-plan. A successful apply consumes the
plan.

### `ApplyResult` and `StepError`

```json
{
  "completed": 1,
  "failed": 0,
  "undoToken": "0b5e4a2c-6a7f-4f6f-b9b0-5b0d6f9c2f4a",
  "errors": []
}
```

Each `errors[]` entry is `{ "index": 0, "source": "…", "destination": "…", "error": "…" }`,
where `index` is the 0-based plan step. Per-step progress is emitted as `op-progress`:

```json
{ "planId": "…", "index": 0, "total": 3, "operation": "move", "source": "…", "destination": "…", "status": "completed", "error": null }
```

`status` is `completed`, `failed`, or `skipped` (a `stop_plan` request skips the remainder).
Trash steps never appear in an undo token because Trash is not undoable in v1.

### `JournalEntry`

```json
{
  "timestamp": "2026-12-12T08:49:12.345Z",
  "actor": "user",
  "planId": "…",
  "step": 0,
  "operation": "move",
  "source": "…",
  "destination": "…",
  "result": "completed",
  "error": null,
  "undoToken": "…"
}
```

One line is appended per attempted step after the batch runs, to
`<app data>/journal.jsonl`; the file rotates at 5 MB to `journal.1.jsonl`. `journal_tail(limit)`
reads only the current file, newest first, skipping corrupt lines. `actor` is the approval string
sent by the caller (`user` or `automation`). The journal is append-only and app-wide; the Journal
sheet is read-only.

### `GraphSnapshot`

`snapshot(rootId, depth)` walks at most `depth.min(4)` levels below the root, skips symlinks
entirely, and stops at 5,000 nodes. Traversal is sorted by name, so repeated calls on an unchanged
tree produce identical JSON.

```json
{
  "rootId": "root-8d3f9a0b2c4e6f80",
  "depth": 2,
  "truncated": false,
  "nodeCount": 3,
  "root": {
    "node": {
      "id": "/Users/me/Inbox",
      "parentId": null,
      "name": "Inbox",
      "path": "/Users/me/Inbox",
      "kind": "folder",
      "isSymlink": false,
      "isPackage": false,
      "isHidden": false,
      "hasChildren": true,
      "childCount": 2,
      "size": null,
      "modifiedAt": 1765000000,
      "error": null
    },
    "children": [ /* SnapshotNode[] */ ]
  }
}
```

A folder at the depth limit reports `hasChildren: null` and `childCount: null` rather than reading
a second directory. `truncated` is true when the 5,000-node cap was hit. `kind` is `"folder"` or
`"file"`; packages are files with `isPackage: true`.

### `RootSettings`

```json
{ "rootId": "root-8d3f9a0b2c4e6f80", "path": "/Users/me/Inbox", "automationEnabled": false }
```

## Approval and automation

`apply_plan(rootId, planId, approval)` accepts:

- **`"user"`** — a human reviewed this exact plan in the Plan Sheet and pressed Approve. An
  adapter must never synthesize this value; it exists so the UI's approval path is explicit.
- **`"automation"`** — the caller is acting on the user's standing opt-in for this root.

Automation is **off by default**. It is enabled only through `set_root_automation(rootId, true)`,
and only by user action (the Settings surface; the command exists now, the full Settings panel is
T8). The opt-in is persisted in `<app data>/settings.json` keyed by **canonical root path**, not
the transient `rootId` (root ids can take a `-2` suffix when two paths collide):

```json
{ "automationRoots": ["/Users/me/Inbox"] }
```

- Missing, empty, or corrupt `settings.json` means no automation roots — never "on".
- Disabling removes the path and persists immediately.
- `plan_ops`, `plan_import`, the Plan Sheet, and `apply_plan` can never enable automation.
- `apply_plan` resolves the root before checking approval, so an unknown root reports
  `unknown root` rather than an automation error.
- With automation disabled, an `"automation"` apply is rejected with
  `apply_plan: automation is not enabled for this root` and the plan stays available.

The automation gate is checked when the plan is applied, not when it is planned: the user can
enable automation after a plan exists and apply that same plan. Conversely, disabling it stops
any later automation apply.

## Undo

A successful apply returns one `undoToken` for the whole batch. `undo(rootId, token)` reverses
completed steps newest-first. Tokens are in-memory and belong to the root; a token is consumed
once the batch is fully reversed, and is kept while steps remain after a partial failure. Trash,
and the destructive Replace pre-step, are not undoable; replaced items are recoverable from the
system Trash.

## Security boundary

- **No server, no network.** There is no HTTP listener, no socket, no remote content, and no
  `fs`/`shell`/`http` Tauri plugin. Adding one would change the product's security posture.
- **One mutation path.** The UI and any adapter plan through `plan_ops`/`plan_import` and mutate
  only through `apply_plan`/`undo`. `src-tauri/src/core` never imports `tauri`, so the same rules
  can be linked into a local process.
- **Root containment.** Every source and destination is resolved against the canonical root.
  Symlinks are never followed for mutations or snapshots. OS drops are recorded by the window and
  exposed to callers only as an opaque `dropId` plus indices.
- **Approval is the trust boundary.** The Tauri bridge is trusted; the renderer is not given a
  filesystem API. An adapter that hands `user` approval to an automated decision has bypassed the
  product's approval semantics even though the command would accept it.
- **App data only.** Journal and settings files live under the app data directory, never next to
  user files. Errors are strings; logs stay local.

## Example client flow

```text
open_root("/Users/me/Inbox")                         -> RootInfo { rootId }
snapshot(rootId, 3)                                  -> GraphSnapshot
plan_ops(rootId, [
  Move { source: ".../report.txt", destinationDir: ".../Archive" },
])
                                                     -> OperationPlan (one step, conflict: exists)
# Surface the plan to the user. On Keep Both, re-plan with destinationName "report 2.txt".
plan_ops(rootId, [Move { ..., destinationName: "report 2.txt" }])
                                                     -> OperationPlan (no conflict)
apply_plan(rootId, plan.planId, "user")              -> ApplyResult { undoToken }
journal_tail(50)                                     -> JournalEntry[] (planId, result, undoToken)
undo(rootId, undoToken)                              -> restores the source
```

An MCP host would expose these as tools with the same argument names and pass through
`approval: "user"` only after the human approves the rendered plan; automation requires the
persisted per-root opt-in described above. There is no second planning or mutation path to
implement.
