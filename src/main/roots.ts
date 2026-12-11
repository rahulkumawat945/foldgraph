import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { GraphNode, RootInfo } from '@shared/types'
import { filesystemFailure, IpcFailure } from './security'

export function normalizePathInput(input: unknown): string {
  if (typeof input !== 'string' || input.trim().length === 0) {
    throw new IpcFailure('INVALID_PATH', 'A folder path is required.')
  }
  if (input.includes('\0')) {
    throw new IpcFailure('INVALID_PATH', 'The folder path is invalid.')
  }
  return path.resolve(input)
}

/**
 * Resolve a directory path to its real location. Rejects missing paths,
 * non-directories, permission failures, and symlink loops with typed errors.
 */
export async function resolveDirectory(input: unknown): Promise<string> {
  const absolute = normalizePathInput(input)

  let realPath: string
  try {
    realPath = await fs.realpath(absolute)
  } catch (error) {
    throw filesystemFailure(error, absolute)
  }

  let stats
  try {
    stats = await fs.stat(realPath)
  } catch (error) {
    throw filesystemFailure(error, realPath)
  }

  if (!stats.isDirectory()) {
    throw new IpcFailure('NOT_A_DIRECTORY', 'The selected path is not a folder.', realPath)
  }

  return realPath
}

export function rootInfo(id: string, realPath: string): RootInfo {
  return {
    id,
    path: realPath,
    name: path.basename(realPath) || realPath
  }
}

/**
 * The narrow slice of Electron's `dialog` used by the picker. Injecting it keeps
 * the root lifecycle testable in a plain Node process.
 */
export interface DirectoryPicker {
  showOpenDialog(options: { properties: ['openDirectory'] }): Promise<{ canceled: boolean; filePaths: string[] }>
}

/** Show the native folder picker and register the chosen folder, if any. */
export async function pickFolder(registry: RootRegistry, picker: DirectoryPicker): Promise<RootInfo | null> {
  const result = await picker.showOpenDialog({ properties: ['openDirectory'] })
  if (result.canceled || result.filePaths.length === 0) return null
  return registry.openRoot(result.filePaths[0])
}

/**
 * Session-scoped root registry: `rootId -> resolved absolute path`. Recents are
 * persisted separately in the settings store.
 */
export class RootRegistry {
  private readonly idByPath = new Map<string, string>()
  private readonly pathById = new Map<string, string>()

  /** Register a folder, reusing the id when the same real path is opened again. */
  async openRoot(input: unknown): Promise<RootInfo> {
    const realPath = await resolveDirectory(input)
    const existingId = this.idByPath.get(realPath)
    if (existingId !== undefined) return rootInfo(existingId, realPath)

    const id = randomUUID()
    this.idByPath.set(realPath, id)
    this.pathById.set(id, realPath)
    return rootInfo(id, realPath)
  }

  getRootPath(rootId: unknown): string {
    if (typeof rootId !== 'string' || rootId.length === 0) {
      throw new IpcFailure('ROOT_NOT_FOUND', 'The folder is no longer open.')
    }
    const rootPath = this.pathById.get(rootId)
    if (rootPath === undefined) {
      throw new IpcFailure('ROOT_NOT_FOUND', 'The folder is no longer open.')
    }
    return rootPath
  }

  /**
   * M1.4 replaces the body with a real scan backed by `src/core/scan.ts`. The
   * containment contract is final: the target must resolve inside the root's
   * real path.
   */
  async listChildren(rootId: unknown, dirPath: unknown): Promise<GraphNode[]> {
    const rootPath = this.getRootPath(rootId)
    await this.requireDirectoryWithinRoot(rootPath, dirPath)
    return []
  }

  async requireDirectoryWithinRoot(rootPath: string, rawTarget: unknown): Promise<string> {
    if (typeof rawTarget !== 'string' || rawTarget.trim().length === 0) {
      throw new IpcFailure('INVALID_PATH', 'A folder path is required.')
    }
    if (rawTarget.includes('\0')) {
      throw new IpcFailure('INVALID_PATH', 'The folder path is invalid.')
    }

    const target = path.resolve(rootPath, rawTarget)

    let realRoot: string
    let realTarget: string
    try {
      realRoot = await fs.realpath(rootPath)
      realTarget = await fs.realpath(target)
    } catch (error) {
      throw filesystemFailure(error, target)
    }

    const relative = path.relative(realRoot, realTarget)
    if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
      throw new IpcFailure('PATH_OUTSIDE_ROOT', 'The folder is outside the open root.', realTarget)
    }

    let stats
    try {
      stats = await fs.stat(realTarget)
    } catch (error) {
      throw filesystemFailure(error, realTarget)
    }

    if (!stats.isDirectory()) {
      throw new IpcFailure('NOT_A_DIRECTORY', 'The selected path is not a folder.', realTarget)
    }

    return realTarget
  }
}
