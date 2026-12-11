import type {
  ApplyResult,
  DiskSpaceInfo,
  IpcResult,
  JournalQuery,
  JournalRecord,
  ListChildrenResult,
  MenuCommand,
  Operation,
  OperationPlan,
  ProgressEvent,
  RecentRoot,
  RootInfo,
  ScannedTree,
  SettingsPatch,
  StartupSettings,
  StartupState,
  TrashInfo,
  UndoResult
} from './types'

export const IPC = {
  startup: 'app:startup',
  pickFolder: 'roots:pick-folder',
  openRoot: 'roots:open',
  scanTree: 'roots:scan-tree',
  listChildren: 'roots:list-children',
  icon: 'roots:icon',
  diskSpace: 'roots:disk-space',
  revealItem: 'items:reveal',
  openItem: 'items:open',
  copyPath: 'items:copy-path',
  copyText: 'app:copy-text',
  trashInfo: 'trash:info',
  openTrash: 'trash:open',
  revealTrash: 'trash:reveal',
  recents: 'roots:recents',
  clearRecents: 'roots:clear-recents',
  updateSettings: 'settings:update',
  menuCommand: 'menu:command',
  themeChanged: 'theme:changed',
  planOperations: 'operations:plan',
  applyOperations: 'operations:apply',
  undoOperations: 'operations:undo',
  redoOperations: 'operations:redo',
  journalOperations: 'operations:journal',
  cancelOperations: 'operations:cancel',
  pickDestination: 'operations:pick-destination',
  operationProgress: 'operations:progress'
} as const

export type IpcChannel = (typeof IPC)[keyof typeof IPC]

export interface OpenRootRequest {
  path: string
}

export interface ScanTreeRequest {
  rootId: string
  depth?: number
  showFiles?: boolean
  showHidden?: boolean
  limitPerDir?: number
}

export interface ListChildrenRequest {
  rootId: string
  dirPath: string
  showFiles?: boolean
  showHidden?: boolean
  limit?: number
}

export interface ItemRequest {
  rootId: string
  path: string
}

export interface ThemeChangedEvent {
  shouldUseDarkColors: boolean
}

export interface PlanOperationsRequest {
  rootId: string
  operations: Operation[]
}

export interface ApplyOperationsRequest {
  rootId: string
  planId: string
}

export interface UndoOperationsRequest {
  rootId: string
  token: string
}

export interface JournalOperationsRequest extends JournalQuery {
  rootId: string
}

export interface CancelOperationsRequest {
  rootId: string
}

export interface PickDestinationRequest {
  rootId: string
  mode: 'move' | 'copy'
}

/** Progress is broadcast on a channel rather than returned from `apply`. */
export interface OperationProgressEvent {
  rootId: string
  progress: ProgressEvent
}

/**
 * The complete surface exposed as `window.branch`. Nothing else is bridged:
 * no `ipcRenderer`, `fs`, `shell`, `process`, or `require`.
 */
export interface BranchApi {
  /** `process.platform`, used only to reserve space for native window controls. */
  platform: string
  startup(): Promise<IpcResult<StartupState>>
  pickFolder(): Promise<IpcResult<RootInfo | null>>
  openRoot(path: string): Promise<IpcResult<RootInfo>>
  scanTree(request: ScanTreeRequest): Promise<IpcResult<ScannedTree>>
  listChildren(request: ListChildrenRequest): Promise<IpcResult<ListChildrenResult>>
  icon(rootId: string, path: string): Promise<IpcResult<string>>
  diskSpace(rootId: string): Promise<IpcResult<DiskSpaceInfo>>
  revealItem(rootId: string, path: string): Promise<IpcResult<null>>
  openItem(rootId: string, path: string): Promise<IpcResult<null>>
  copyPath(rootId: string, path: string): Promise<IpcResult<null>>
  copyText(text: string): Promise<IpcResult<null>>
  trashInfo(): Promise<IpcResult<TrashInfo>>
  openTrash(): Promise<IpcResult<null>>
  revealTrash(): Promise<IpcResult<null>>
  updateSettings(patch: SettingsPatch): Promise<IpcResult<StartupSettings>>
  recents(): Promise<IpcResult<RecentRoot[]>>
  clearRecents(): Promise<IpcResult<null>>
  pathForFile(file: File): string
  onCommand(callback: (command: MenuCommand) => void): () => void
  onThemeChange(callback: (event: ThemeChangedEvent) => void): () => void

  /** Plan a batch. Read-only: no disk mutation happens here. */
  plan(request: PlanOperationsRequest): Promise<IpcResult<OperationPlan>>
  /** Apply a planned batch with `actor: 'user'`. */
  apply(request: ApplyOperationsRequest): Promise<IpcResult<ApplyResult>>
  undo(request: UndoOperationsRequest): Promise<IpcResult<UndoResult>>
  redo(request: UndoOperationsRequest): Promise<IpcResult<ApplyResult>>
  journal(request: JournalOperationsRequest): Promise<IpcResult<JournalRecord[]>>
  /** Stop the current batch after the in-flight item. */
  cancel(rootId: string): Promise<IpcResult<null>>
  /** Native folder picker restricted to the open root (Move To…/Copy To…). */
  pickDestination(rootId: string, mode: 'move' | 'copy'): Promise<IpcResult<string | null>>
  onOperationProgress(callback: (event: OperationProgressEvent) => void): () => void
}
