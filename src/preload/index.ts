import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron'
import {
  IPC,
  type BranchApi,
  type ListChildrenRequest,
  type OpenRootRequest
} from '@shared/ipc-contract'
import type { MenuCommand } from '@shared/types'

/**
 * The only bridge into the renderer. Everything else stays inside the
 * sandboxed preload; `window.require`, `window.fs`, `window.process`, and
 * `window.ipcRenderer` are never defined.
 */
const api: BranchApi = {
  startup: () => ipcRenderer.invoke(IPC.startup),
  pickFolder: () => ipcRenderer.invoke(IPC.pickFolder),
  openRoot: (path) => ipcRenderer.invoke(IPC.openRoot, { path } satisfies OpenRootRequest),
  listChildren: (rootId, dirPath) =>
    ipcRenderer.invoke(IPC.listChildren, { rootId, dirPath } satisfies ListChildrenRequest),
  recents: () => ipcRenderer.invoke(IPC.recents),
  clearRecents: () => ipcRenderer.invoke(IPC.clearRecents),
  pathForFile: (file) => webUtils.getPathForFile(file),
  onCommand: (callback) => {
    const listener = (_event: IpcRendererEvent, command: MenuCommand): void => callback(command)
    ipcRenderer.on(IPC.menuCommand, listener)
    return () => {
      ipcRenderer.removeListener(IPC.menuCommand, listener)
    }
  }
}

contextBridge.exposeInMainWorld('branch', api)
