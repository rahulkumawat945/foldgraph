import { app, BrowserWindow, clipboard, dialog, ipcMain, nativeTheme, shell, type OpenDialogOptions } from 'electron'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { IPC } from '@shared/ipc-contract'
import type {
  ApplyResult,
  DiskSpaceInfo,
  FavoriteLocation,
  JournalRecord,
  ListChildrenResult,
  OperationPlan,
  RecentRoot,
  RootInfo,
  ScannedTree,
  SettingsPatch,
  StartupSettings,
  StartupState,
  ThemeMode,
  TrashInfo,
  UndoResult
} from '@shared/types'
import { createInvokeHandler } from './ipc-handler'
import type { OperationsService } from './operations'
import { pickFolder, type DirectoryPicker, type RootRegistry } from './roots'
import { IpcFailure, type AllowedOrigins } from './security'
import type { SettingsStore } from './settings'

interface IpcDependencies {
  settings: SettingsStore
  roots: RootRegistry
  operations: OperationsService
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

function readOptionalBoolean(request: Record<string, unknown>, field: string): boolean | undefined {
  const value = request[field]
  return typeof value === 'boolean' ? value : undefined
}

function readOptionalNumber(request: Record<string, unknown>, field: string): number | undefined {
  const value = request[field]
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function readOptionalString(request: Record<string, unknown>, field: string): string | undefined {
  const value = request[field]
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

function startupSettings(settings: SettingsStore): StartupSettings {
  const current = settings.get()
  return {
    theme: current.theme,
    scanDepth: current.scanDepth,
    showFiles: current.showFiles,
    showHidden: current.showHidden,
    confirmTrash: current.confirmTrash,
    animations: current.animations
  }
}

function validTheme(value: unknown): ThemeMode | undefined {
  return value === 'light' || value === 'dark' || value === 'system' ? value : undefined
}

/**
 * The item-trash directory for the current platform. Windows has no stable
 * path to the Recycle Bin, so Open Trash/Reveal are hidden there.
 */
async function trashLocation(): Promise<TrashInfo> {
  let candidate: string | null = null
  let label = 'Trash'
  if (process.platform === 'darwin') {
    candidate = path.join(app.getPath('home'), '.Trash')
  } else if (process.platform === 'linux') {
    const dataHome = process.env['XDG_DATA_HOME'] ?? path.join(app.getPath('home'), '.local', 'share')
    candidate = path.join(dataHome, 'Trash', 'files')
  } else {
    label = 'Recycle Bin'
  }

  if (candidate === null) return { path: null, label }
  try {
    const stats = await fs.stat(candidate)
    return stats.isDirectory() ? { path: candidate, label } : { path: null, label }
  } catch {
    return { path: null, label }
  }
}

async function favoriteLocations(): Promise<FavoriteLocation[]> {
  const candidates: FavoriteLocation[] = [
    { label: 'Desktop', path: app.getPath('desktop') },
    { label: 'Documents', path: app.getPath('documents') },
    { label: 'Downloads', path: app.getPath('downloads') }
  ]

  const existing: FavoriteLocation[] = []
  for (const candidate of candidates) {
    try {
      const stats = await fs.stat(candidate.path)
      if (stats.isDirectory()) existing.push(candidate)
    } catch {
      // A missing OS favorite is simply not shown.
    }
  }
  return existing
}

export function registerIpcHandlers({ settings, roots, operations, allowed }: IpcDependencies): () => void {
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
    const base = {
      settings: startupSettings(settings),
      favorites: await favoriteLocations(),
      systemDark: nativeTheme.shouldUseDarkColors
    }

    if (lastRootPath === null) {
      return { ...base, lastRoot: null, lastRootUnavailablePath: null, recents }
    }

    try {
      const lastRoot = await roots.openRoot(lastRootPath)
      await settings.addRecent(lastRoot.path, lastRoot.name)
      return {
        ...base,
        lastRoot,
        lastRootUnavailablePath: null,
        recents: await settings.recents()
      }
    } catch {
      // Missing or unreadable last root is a non-blocking welcome note, not an error.
      return { ...base, lastRoot: null, lastRootUnavailablePath: lastRootPath, recents }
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

  invoke<ScannedTree>(IPC.scanTree, async (request) => {
    const record = requestRecord(request)
    const rootId = readString(record, 'rootId')
    const current = settings.get()
    return roots.scanTree(rootId, {
      depth: readOptionalNumber(record, 'depth') ?? current.scanDepth,
      showFiles: readOptionalBoolean(record, 'showFiles') ?? current.showFiles,
      showHidden: readOptionalBoolean(record, 'showHidden') ?? current.showHidden,
      limit: readOptionalNumber(record, 'limitPerDir')
    })
  })

  invoke<ListChildrenResult>(IPC.listChildren, async (request) => {
    const record = requestRecord(request)
    const rootId = readString(record, 'rootId')
    const dirPath = readString(record, 'dirPath')
    const current = settings.get()
    return roots.listChildren(rootId, dirPath, {
      showFiles: readOptionalBoolean(record, 'showFiles') ?? current.showFiles,
      showHidden: readOptionalBoolean(record, 'showHidden') ?? current.showHidden,
      limit: readOptionalNumber(record, 'limit')
    })
  })

  invoke<string>(IPC.icon, async (request) => {
    const record = requestRecord(request)
    const rootId = readString(record, 'rootId')
    const targetPath = readString(record, 'path')
    return (await roots.icon(rootId, targetPath)) ?? ''
  })

  invoke<DiskSpaceInfo>(IPC.diskSpace, async (request) => {
    const record = requestRecord(request)
    return roots.diskSpace(readString(record, 'rootId'))
  })

  invoke<null>(IPC.revealItem, async (request) => {
    const record = requestRecord(request)
    const rootId = readString(record, 'rootId')
    const targetPath = readString(record, 'path')
    const resolved = await roots.resolveItem(rootId, targetPath, false)
    shell.showItemInFolder(resolved)
    return null
  })

  invoke<null>(IPC.openItem, async (request) => {
    const record = requestRecord(request)
    const rootId = readString(record, 'rootId')
    const targetPath = readString(record, 'path')
    const resolved = await roots.resolveItem(rootId, targetPath, false)
    const failure = await shell.openPath(resolved)
    if (failure.length > 0) {
      throw new IpcFailure('INTERNAL_ERROR', 'The item could not be opened.', resolved)
    }
    return null
  })

  invoke<TrashInfo>(IPC.trashInfo, () => trashLocation())

  invoke<null>(IPC.openTrash, async () => {
    const info = await trashLocation()
    if (info.path === null) {
      throw new IpcFailure('TRASH_UNAVAILABLE', `${info.label} is not available on this system.`)
    }
    const failure = await shell.openPath(info.path)
    if (failure.length > 0) {
      throw new IpcFailure('TRASH_UNAVAILABLE', `${info.label} could not be opened.`, info.path)
    }
    return null
  })

  invoke<null>(IPC.revealTrash, async () => {
    const info = await trashLocation()
    if (info.path === null) {
      throw new IpcFailure('TRASH_UNAVAILABLE', `${info.label} is not available on this system.`)
    }
    shell.showItemInFolder(info.path)
    return null
  })

  invoke<null>(IPC.copyPath, async (request) => {
    const record = requestRecord(request)
    const rootId = readString(record, 'rootId')
    const targetPath = readString(record, 'path')
    const resolved = await roots.resolveItem(rootId, targetPath, false)
    clipboard.writeText(resolved)
    return null
  })

  invoke<StartupSettings>(IPC.updateSettings, async (request) => {
    const record = requestRecord(request)
    const patch: SettingsPatch = {}
    const theme = validTheme(record.theme)
    if (theme !== undefined) patch.theme = theme
    if (typeof record.showFiles === 'boolean') patch.showFiles = record.showFiles
    if (typeof record.showHidden === 'boolean') patch.showHidden = record.showHidden
    if (typeof record.confirmTrash === 'boolean') patch.confirmTrash = record.confirmTrash
    if (typeof record.animations === 'boolean') patch.animations = record.animations
    if (typeof record.scanDepth === 'number' && Number.isInteger(record.scanDepth)) {
      patch.scanDepth = record.scanDepth
    }

    await settings.update(patch)
    return startupSettings(settings)
  })

  invoke<RecentRoot[]>(IPC.recents, () => settings.recents())

  invoke<null>(IPC.clearRecents, async () => {
    await settings.clearRecents()
    return null
  })

  /**
   * Operation handlers. The approval actor is fixed to `user` here: automation
   * plans belong to the M3 CommandBus and never arrive through this bridge.
   */
  invoke<OperationPlan>(IPC.planOperations, (request) => {
    const record = requestRecord(request)
    return operations.plan(readString(record, 'rootId'), record['operations'])
  })

  invoke<ApplyResult>(IPC.applyOperations, (request) => {
    const record = requestRecord(request)
    return operations.apply(readString(record, 'rootId'), readString(record, 'planId'), 'user')
  })

  invoke<UndoResult>(IPC.undoOperations, (request) => {
    const record = requestRecord(request)
    return operations.undo(readString(record, 'rootId'), readString(record, 'token'))
  })

  invoke<ApplyResult>(IPC.redoOperations, (request) => {
    const record = requestRecord(request)
    return operations.redo(readString(record, 'rootId'), readString(record, 'token'))
  })

  invoke<JournalRecord[]>(IPC.journalOperations, (request) => {
    const record = requestRecord(request)
    return operations.journal(readString(record, 'rootId'), {
      since: readOptionalString(record, 'since'),
      limit: readOptionalNumber(record, 'limit')
    })
  })

  invoke<null>(IPC.cancelOperations, (request) => {
    const record = requestRecord(request)
    operations.cancel(readString(record, 'rootId'))
    return null
  })

  invoke<string | null>(IPC.pickDestination, async (request) => {
    const record = requestRecord(request)
    const rootId = readString(record, 'rootId')
    const mode = record['mode'] === 'copy' ? 'copy' : 'move'
    const rootPath = roots.getRootPath(rootId)
    const options: OpenDialogOptions = {
      properties: ['openDirectory'],
      defaultPath: rootPath,
      title: mode === 'copy' ? 'Copy to folder' : 'Move to folder'
    }
    const focusedWindow = BrowserWindow.getFocusedWindow()
    const result =
      focusedWindow !== null && !focusedWindow.isDestroyed()
        ? await dialog.showOpenDialog(focusedWindow, options)
        : await dialog.showOpenDialog(options)

    if (result.canceled || result.filePaths.length === 0) return null
    // The chosen folder must still be inside the open root.
    return roots.resolveItem(rootId, result.filePaths[0], true)
  })

  invoke<null>(IPC.copyText, (request) => {
    const record = requestRecord(request)
    const text = record['text']
    if (typeof text !== 'string') {
      throw new IpcFailure('INTERNAL_ERROR', 'There is no text to copy.')
    }
    clipboard.writeText(text.slice(0, 20_000))
    return null
  })

  return () => {
    for (const channel of registered) ipcMain.removeHandler(channel)
  }
}
