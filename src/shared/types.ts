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
  animations: boolean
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
  animations?: boolean
}

export type MenuCommand = 'open-folder' | 'fit-graph'

/*
 * Operation contract for M2/M3. No executor exists yet; the types are declared
 * now so later milestones extend rather than churn the renderer contract.
 */

export type Operation =
  | { kind: 'move'; sourcePath: string; destinationDir: string }
  | { kind: 'copy'; sourcePath: string; destinationDir: string }
  | { kind: 'rename'; sourcePath: string; newName: string }
  | { kind: 'create-folder'; parentPath: string; name: string }
  | { kind: 'trash'; targetPath: string }

export type OperationKind = Operation['kind']

export interface PlanConflict {
  kind: 'exists' | 'case-only' | 'cross-volume' | 'invalid-name' | 'descendant'
  message: string
  blocking: boolean
}

export interface PlannedOperation {
  id: string
  operation: Operation
  sourcePath: string
  destinationPath: string | null
  conflicts: PlanConflict[]
}

export interface OperationPlan {
  id: string
  rootId: string
  actor: 'user' | 'automation'
  operations: PlannedOperation[]
  warnings: string[]
  createdAt: string
  expiresAt: string
}
