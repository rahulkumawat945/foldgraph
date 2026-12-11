import type {
  DiskSpaceInfo,
  IpcResult,
  ListChildrenResult,
  MenuCommand,
  RecentRoot,
  RootInfo,
  ScannedTree,
  SettingsPatch,
  StartupSettings,
  StartupState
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
  copyPath: 'items:copy-path',
  recents: 'roots:recents',
  clearRecents: 'roots:clear-recents',
  updateSettings: 'settings:update',
  menuCommand: 'menu:command',
  themeChanged: 'theme:changed'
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
  copyPath(rootId: string, path: string): Promise<IpcResult<null>>
  updateSettings(patch: SettingsPatch): Promise<IpcResult<StartupSettings>>
  recents(): Promise<IpcResult<RecentRoot[]>>
  clearRecents(): Promise<IpcResult<null>>
  pathForFile(file: File): string
  onCommand(callback: (command: MenuCommand) => void): () => void
  onThemeChange(callback: (event: ThemeChangedEvent) => void): () => void
}
