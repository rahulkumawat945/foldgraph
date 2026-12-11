import type { GraphNode, IpcResult, MenuCommand, RecentRoot, RootInfo, StartupState } from './types'

export const IPC = {
  startup: 'app:startup',
  pickFolder: 'roots:pick-folder',
  openRoot: 'roots:open',
  listChildren: 'roots:list-children',
  recents: 'roots:recents',
  clearRecents: 'roots:clear-recents',
  menuCommand: 'menu:command'
} as const

export type IpcChannel = (typeof IPC)[keyof typeof IPC]

export interface OpenRootRequest {
  path: string
}

export interface ListChildrenRequest {
  rootId: string
  dirPath: string
}

/**
 * The complete surface exposed as `window.branch`. Nothing else is bridged:
 * no `ipcRenderer`, `fs`, `shell`, `process`, or `require`.
 */
export interface BranchApi {
  startup(): Promise<IpcResult<StartupState>>
  pickFolder(): Promise<IpcResult<RootInfo | null>>
  openRoot(path: string): Promise<IpcResult<RootInfo>>
  listChildren(rootId: string, dirPath: string): Promise<IpcResult<GraphNode[]>>
  recents(): Promise<IpcResult<RecentRoot[]>>
  clearRecents(): Promise<IpcResult<null>>
  pathForFile(file: File): string
  onCommand(callback: (command: MenuCommand) => void): () => void
}
