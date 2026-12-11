import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron'
import {
  IPC,
  type ApplyOperationsRequest,
  type BranchApi,
  type ItemRequest,
  type JournalOperationsRequest,
  type ListChildrenRequest,
  type OpenRootRequest,
  type OperationProgressEvent,
  type PlanOperationsRequest,
  type ScanTreeRequest,
  type ThemeChangedEvent,
  type UndoOperationsRequest
} from '@shared/ipc-contract'
import type { MenuCommand, SettingsPatch } from '@shared/types'

/**
 * The only bridge into the renderer. Everything else stays inside the
 * sandboxed preload; `window.require`, `window.fs`, `window.process`, and
 * `window.ipcRenderer` are never defined.
 */
const api: BranchApi = {
  platform: process.platform,
  startup: () => ipcRenderer.invoke(IPC.startup),
  pickFolder: () => ipcRenderer.invoke(IPC.pickFolder),
  openRoot: (path) => ipcRenderer.invoke(IPC.openRoot, { path } satisfies OpenRootRequest),
  scanTree: (request) => ipcRenderer.invoke(IPC.scanTree, request satisfies ScanTreeRequest),
  listChildren: (request) => ipcRenderer.invoke(IPC.listChildren, request satisfies ListChildrenRequest),
  icon: (rootId, path) => ipcRenderer.invoke(IPC.icon, { rootId, path } satisfies ItemRequest),
  diskSpace: (rootId) => ipcRenderer.invoke(IPC.diskSpace, { rootId }),
  revealItem: (rootId, path) => ipcRenderer.invoke(IPC.revealItem, { rootId, path } satisfies ItemRequest),
  openItem: (rootId, path) => ipcRenderer.invoke(IPC.openItem, { rootId, path } satisfies ItemRequest),
  copyPath: (rootId, path) => ipcRenderer.invoke(IPC.copyPath, { rootId, path } satisfies ItemRequest),
  copyText: (text) => ipcRenderer.invoke(IPC.copyText, { text }),
  trashInfo: () => ipcRenderer.invoke(IPC.trashInfo),
  openTrash: () => ipcRenderer.invoke(IPC.openTrash),
  revealTrash: () => ipcRenderer.invoke(IPC.revealTrash),
  updateSettings: (patch: SettingsPatch) => ipcRenderer.invoke(IPC.updateSettings, patch),
  recents: () => ipcRenderer.invoke(IPC.recents),
  clearRecents: () => ipcRenderer.invoke(IPC.clearRecents),
  pathForFile: (file) => webUtils.getPathForFile(file),
  plan: (request: PlanOperationsRequest) => ipcRenderer.invoke(IPC.planOperations, request),
  apply: (request: ApplyOperationsRequest) => ipcRenderer.invoke(IPC.applyOperations, request),
  undo: (request: UndoOperationsRequest) => ipcRenderer.invoke(IPC.undoOperations, request),
  redo: (request: UndoOperationsRequest) => ipcRenderer.invoke(IPC.redoOperations, request),
  journal: (request: JournalOperationsRequest) => ipcRenderer.invoke(IPC.journalOperations, request),
  cancel: (rootId) => ipcRenderer.invoke(IPC.cancelOperations, { rootId }),
  pickDestination: (rootId, mode) => ipcRenderer.invoke(IPC.pickDestination, { rootId, mode }),
  onOperationProgress: (callback) => {
    const listener = (_event: IpcRendererEvent, payload: OperationProgressEvent): void => callback(payload)
    ipcRenderer.on(IPC.operationProgress, listener)
    return () => {
      ipcRenderer.removeListener(IPC.operationProgress, listener)
    }
  },
  onCommand: (callback) => {
    const listener = (_event: IpcRendererEvent, command: MenuCommand): void => callback(command)
    ipcRenderer.on(IPC.menuCommand, listener)
    return () => {
      ipcRenderer.removeListener(IPC.menuCommand, listener)
    }
  },
  onThemeChange: (callback) => {
    const listener = (_event: IpcRendererEvent, event: ThemeChangedEvent): void => callback(event)
    ipcRenderer.on(IPC.themeChanged, listener)
    return () => {
      ipcRenderer.removeListener(IPC.themeChanged, listener)
    }
  }
}

contextBridge.exposeInMainWorld('branch', api)
