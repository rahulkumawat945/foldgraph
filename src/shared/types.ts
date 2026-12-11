/**
 * The shape of every value that crosses the preload bridge. Keep this file
 * free of Electron and Node imports: both the renderer and the main process
 * compile it.
 */

export type ThemeMode = 'system' | 'light' | 'dark'

export interface RecentRoot {
  path: string
  name: string
  lastOpenedAt: string
}

export interface RootInfo {
  /** Session-scoped id. It is not persisted. */
  id: string
  /** Absolute, real (symlink-resolved) path. */
  path: string
  name: string
}

export type FileKind = 'file' | 'folder'

export interface NodeError {
  code: string
  message: string
}

export interface GraphNode {
  id: string
  rootId: string
  parentId: string | null
  path: string
  name: string
  kind: FileKind
  isSymlink: boolean
  isPackage: boolean
  isHidden: boolean
  hasChildren: boolean
  size?: number
  modifiedAt?: string
  error?: NodeError
}

/** A directory scan node: a `GraphNode` whose loaded children are attached. */
export interface ScannedNode extends GraphNode {
  children?: ScannedNode[]
  /** Entries that survived the filters before the per-directory limit. */
  total?: number
  /** True when the directory had more entries than the limit. */
  truncated?: boolean
}

export interface ScannedTree {
  root: ScannedNode
  depth: number
  showFiles: boolean
  showHidden: boolean
}

export interface ListChildrenResult {
  /** Real path of the listed directory. */
  path: string
  entries: GraphNode[]
  total: number
  truncated: boolean
}

export type FsChangeType = 'add' | 'change' | 'unlink' | 'addDir' | 'unlinkDir'

export interface FsChangeEvent {
  rootId: string
  type: FsChangeType
  path: string
  oldPath?: string
}

export type IpcErrorCode =
  | 'INVALID_PATH'
  | 'PATH_NOT_FOUND'
  | 'NOT_A_DIRECTORY'
  | 'PATH_OUTSIDE_ROOT'
  | 'ROOT_NOT_FOUND'
  | 'PERMISSION_DENIED'
  | 'SYMLINK_LOOP'
  | 'UNTRUSTED_SENDER'
  | 'INTERNAL_ERROR'
  | OperationErrorCode

/** Renderer-safe error. Never contains a stack trace or a raw Node error. */
export interface IpcError {
  code: IpcErrorCode
  message: string
  path?: string
}

export type IpcResult<T> = { ok: true; value: T } | { ok: false; error: IpcError }

export interface WindowState {
  x?: number
  y?: number
  width: number
  height: number
  isMaximized?: boolean
  isFullScreen?: boolean
}

export interface AppSettings {
  version: 1
  recents: RecentRoot[]
  lastRootPath: string | null
  theme: ThemeMode
  scanDepth: number
  showFiles: boolean
  showHidden: boolean
  confirmTrash: boolean
  animations: boolean
  automationRoots: string[]
  windowState: WindowState | null
}

export interface StartupSettings {
  theme: ThemeMode
  scanDepth: number
  showFiles: boolean
  showHidden: boolean
  confirmTrash: boolean
  animations: boolean
}

/**
 * Where the platform keeps trashed items. `path` is null when FoldGraph cannot
 * name a Trash location (Windows, or a Linux home without an XDG trash dir);
 * the toast then hides its Open Trash/Reveal actions.
 */
export interface TrashInfo {
  path: string | null
  label: string
}

export interface FavoriteLocation {
  label: string
  path: string
}

export interface StartupState {
  lastRoot: RootInfo | null
  /** Set when a last root was stored but can no longer be opened. */
  lastRootUnavailablePath: string | null
  recents: RecentRoot[]
  settings: StartupSettings
  favorites: FavoriteLocation[]
  /** Current OS appearance, used when the saved theme is `system`. */
  systemDark: boolean
}

export interface DiskSpaceInfo {
  volumeName: string
  freeBytes: number
  totalBytes: number
}

export interface SettingsPatch {
  theme?: ThemeMode
  scanDepth?: number
  showFiles?: boolean
  showHidden?: boolean
  confirmTrash?: boolean
  animations?: boolean
}

export type MenuCommand = 'open-folder' | 'fit-graph' | 'undo' | 'redo'

/*
 * Operation contract shared by the core engine, the main process and the
 * renderer. Promoted from `src/core/operations/types.ts` when the engine was
 * wired over IPC; `src/core` stays Electron-free because this module has no
 * runtime dependencies.
 *
 * `destinationName` lets the conflict sheet resolve "Keep Both" without a
 * second engine call: the move/copy keeps its source but lands under a new
 * base name. `overwrite` is the explicit destructive "Replace" choice and is
 * never set by default.
 */

export type Operation =
  | {
      op: 'move'
      source: string
      destinationDir: string
      destinationName?: string
      overwrite?: boolean
    }
  | {
      op: 'copy'
      source: string
      destinationDir: string
      destinationName?: string
      overwrite?: boolean
    }
  | { op: 'rename'; path: string; newName: string }
  | { op: 'mkdir'; parentDir: string; name: string }
  | { op: 'trash'; path: string }

export type OperationKind = Operation['op']

export type ConflictKind = 'exists' | 'case-only' | 'cross-volume' | 'invalid-name'

export type Actor = 'user' | 'automation'

/**
 * One validated unit of a plan. `destination` is null for trash and for names
 * that failed validation (the step is reported as a blocking conflict so the
 * caller can re-plan with a corrected name).
 */
export interface PlannedStep {
  operation: Operation
  source: string
  destination: string | null
  conflict: ConflictKind | null
  warning?: string
}

/** Directory fingerprint used to detect a plan going stale between plan/apply. */
export interface DirectorySnapshot {
  path: string
  mtimeMs: number
  size: number
}

export const PLAN_TTL_MS = 5 * 60 * 1000
export const MAX_PLANS = 20

export interface OperationPlan {
  planId: string
  rootId: string
  /** Absolute root the plan is bound to; never crosses into the renderer as fs. */
  rootPath: string
  actor: Actor
  steps: PlannedStep[]
  warnings: string[]
  createdAt: number
  expiresAt: number
  /** One entry per affected directory, captured after validation. */
  snapshot: DirectorySnapshot[]
}

export type OperationErrorCode =
  | 'INVALID_OPERATION'
  | 'INVALID_PATH'
  | 'PATH_OUTSIDE_ROOT'
  | 'SOURCE_NOT_FOUND'
  | 'MOVE_INTO_DESCENDANT'
  | 'NOT_A_DIRECTORY'
  | 'PLAN_EXPIRED'
  | 'PLAN_STALE'
  | 'PLAN_NOT_FOUND'
  | 'PLAN_CONFLICT'
  | 'TREE_CHANGED'
  | 'NOT_UNDONE'
  | 'TRASH_UNAVAILABLE'
  | 'EACCES'
  | 'EPERM'
  | 'EBUSY'
  | 'ENOSPC'
  | 'ENOTEMPTY'
  | 'EEXIST'
  | 'ENOENT'
  | 'EXDEV'
  | 'ENOTDIR'
  | 'EIO'

export interface OperationError {
  code: OperationErrorCode
  message: string
  path?: string
}

export type StepStatus = 'pending' | 'running' | 'done' | 'failed' | 'skipped'

export interface StepResult {
  step: PlannedStep
  status: StepStatus
  error?: OperationError
}

export interface ApplyResult {
  planId: string
  completed: StepResult[]
  failed: StepResult[]
  /** Steps never attempted because `shouldStop()` returned true. */
  skipped: StepResult[]
  undoToken: string
}

export interface ProgressEvent {
  step: PlannedStep
  index: number
  total: number
  status: StepStatus
  error?: OperationError
}

/** One reversible completed step, recorded in reverse order by undo. */
export interface UndoEntry {
  step: PlannedStep
  completedAt: number
}

export interface UndoRecord {
  token: string
  rootId: string
  rootPath: string
  planId: string
  actor: Actor
  operations: Operation[]
  entries: UndoEntry[]
  createdAt: number
  undoneAt?: number
}

export interface UndoResult {
  token: string
  completed: StepResult[]
  failed: StepResult[]
  skipped: StepResult[]
}

export type JournalAction = 'apply' | 'undo' | 'redo'
export type JournalResult = 'success' | 'failure' | 'skipped'

export interface JournalRecord {
  timestamp: string
  actor: Actor
  action: JournalAction
  planId: string
  undoToken: string
  operation: Operation
  source: string
  destination: string | null
  result: JournalResult
  error: OperationError | null
}

/** Input to `journal.append` / `appendMany`; the journal stamps `timestamp`. */
export type JournalRecordInput = Omit<JournalRecord, 'timestamp'> & { timestamp?: string }

export interface JournalQuery {
  since?: string
  limit?: number
}
