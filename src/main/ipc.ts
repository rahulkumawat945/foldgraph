import { BrowserWindow, dialog, ipcMain } from 'electron'
import { IPC } from '@shared/ipc-contract'
import type { GraphNode, RecentRoot, RootInfo, StartupState } from '@shared/types'
import { createInvokeHandler } from './ipc-handler'
import { pickFolder, type DirectoryPicker, type RootRegistry } from './roots'
import { IpcFailure, type AllowedOrigins } from './security'
import type { SettingsStore } from './settings'

interface IpcDependencies {
  settings: SettingsStore
  roots: RootRegistry
  allowed: AllowedOrigins
}

function requestRecord(request: unknown): Record<string, unknown> {
  if (typeof request !== 'object' || request === null || Array.isArray(request)) {
    throw new IpcFailure('INVALID_PATH', 'The request is malformed.')
  }
  return request as Record<string, unknown>
}

function readString(request: Record<string, unknown>, field: string): string {
  const value = request[field]
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new IpcFailure('INVALID_PATH', `The request is missing "${field}".`)
  }
  return value
}

export function registerIpcHandlers({ settings, roots, allowed }: IpcDependencies): () => void {
  const registered: string[] = []

  const directoryPicker: DirectoryPicker = {
    showOpenDialog: async (options) => {
      const focusedWindow = BrowserWindow.getFocusedWindow()
      if (focusedWindow !== null && !focusedWindow.isDestroyed()) {
        return dialog.showOpenDialog(focusedWindow, options)
      }
      return dialog.showOpenDialog(options)
    }
  }

  const invoke = <TResponse>(channel: string, handler: (request: unknown) => TResponse | Promise<TResponse>): void => {
    registered.push(channel)
    ipcMain.handle(channel, createInvokeHandler<unknown, TResponse>(allowed, handler))
  }

  invoke<StartupState>(IPC.startup, async () => {
    const recents = await settings.recents()
    const lastRootPath = settings.get().lastRootPath

    if (lastRootPath === null) {
      return { lastRoot: null, lastRootUnavailablePath: null, recents }
    }

    try {
      const lastRoot = await roots.openRoot(lastRootPath)
      await settings.addRecent(lastRoot.path, lastRoot.name)
      return {
        lastRoot,
        lastRootUnavailablePath: null,
        recents: await settings.recents()
      }
    } catch {
      // Missing or unreadable last root is a non-blocking welcome note, not an error.
      return { lastRoot: null, lastRootUnavailablePath: lastRootPath, recents }
    }
  })

  invoke<RootInfo | null>(IPC.pickFolder, async () => {
    const root = await pickFolder(roots, directoryPicker)
    if (root !== null) await settings.addRecent(root.path, root.name)
    return root
  })

  invoke<RootInfo>(IPC.openRoot, async (request) => {
    const rootPath = readString(requestRecord(request), 'path')
    const root = await roots.openRoot(rootPath)
    await settings.addRecent(root.path, root.name)
    return root
  })

  invoke<GraphNode[]>(IPC.listChildren, async (request) => {
    const record = requestRecord(request)
    const rootId = readString(record, 'rootId')
    const dirPath = readString(record, 'dirPath')
    return roots.listChildren(rootId, dirPath)
  })

  invoke<RecentRoot[]>(IPC.recents, () => settings.recents())

  invoke<null>(IPC.clearRecents, async () => {
    await settings.clearRecents()
    return null
  })

  return () => {
    for (const channel of registered) ipcMain.removeHandler(channel)
  }
}
