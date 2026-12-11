import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { listDirectory, scanTree as scanTreeCore, ScanError, type DirectoryEntry, type ScanTreeNode } from '@core/scan'
import { PathSafetyError, resolveWithinRoot } from '@core/path-safety'
import type {
  DiskSpaceInfo,
  GraphNode,
  ListChildrenResult,
  RootInfo,
  ScannedNode,
  ScannedTree
} from '@shared/types'
import { filesystemFailure, IpcFailure } from './security'
import { fileIconDataUrl } from './icons'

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

/** Map core scan errors onto the renderer-facing IPC error contract. */
export function scanIpcFailure(error: unknown): IpcFailure {
  if (error instanceof IpcFailure) return error
  if (error instanceof PathSafetyError) {
    switch (error.code) {
      case 'PATH_OUTSIDE_ROOT':
        return new IpcFailure('PATH_OUTSIDE_ROOT', error.message, error.path)
      case 'PATH_NOT_FOUND':
        return new IpcFailure('PATH_NOT_FOUND', error.message, error.path)
      case 'PERMISSION_DENIED':
        return new IpcFailure('PERMISSION_DENIED', error.message, error.path)
      case 'ELOOP':
        return new IpcFailure('SYMLINK_LOOP', error.message, error.path)
      default:
        return new IpcFailure('INVALID_PATH', error.message, error.path)
    }
  }
  if (error instanceof ScanError) {
    switch (error.code) {
      case 'EACCES':
      case 'EPERM':
        return new IpcFailure('PERMISSION_DENIED', error.message, error.path)
      case 'ENOENT':
        return new IpcFailure('PATH_NOT_FOUND', error.message, error.path)
      case 'ENOTDIR':
        return new IpcFailure('NOT_A_DIRECTORY', error.message, error.path)
      case 'ELOOP':
        return new IpcFailure('SYMLINK_LOOP', error.message, error.path)
      case 'EINVAL':
        return new IpcFailure('INVALID_PATH', error.message, error.path)
      default:
        return new IpcFailure('INTERNAL_ERROR', error.message, error.path)
    }
  }
  return filesystemFailure(error)
}

function toGraphNode(entry: DirectoryEntry, rootId: string, parentId: string | null): GraphNode {
  const node: GraphNode = {
    id: entry.path,
    rootId,
    parentId,
    path: entry.path,
    name: entry.name,
    kind: entry.kind,
    isSymlink: entry.isSymlink,
    isPackage: entry.isPackage,
    isHidden: entry.name.startsWith('.'),
    hasChildren: entry.hasChildren
  }
  if (entry.size !== undefined) node.size = entry.size
  if (entry.modifiedAt !== undefined) node.modifiedAt = entry.modifiedAt
  if (entry.error !== undefined) node.error = entry.error
  return node
}

function toScannedNode(node: ScanTreeNode, rootId: string, parentId: string | null): ScannedNode {
  const scanned: ScannedNode = {
    ...toGraphNode(node, rootId, parentId),
    children: node.children?.map((child) => toScannedNode(child, rootId, node.path))
  }
  if (node.total !== undefined) scanned.total = node.total
  if (node.truncated !== undefined) scanned.truncated = node.truncated
  return scanned
}

export interface ScanOptions {
  depth?: number
  showFiles?: boolean
  showHidden?: boolean
  limit?: number
}

export interface ListOptions {
  showFiles?: boolean
  showHidden?: boolean
  limit?: number
}

/**
 * Session-scoped root registry: `rootId -> resolved absolute path`. Recents are
 * persisted separately in the settings store. The registry also owns the
 * containment check for every scan, so a renderer can never ask for a path
 * outside the folder it opened.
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
    const id = this.requireRootId(rootId)
    const rootPath = this.pathById.get(id)
    if (rootPath === undefined) throw new IpcFailure('ROOT_NOT_FOUND', 'The folder is no longer open.')
    return rootPath
  }

  private requireRootId(rootId: unknown): string {
    if (typeof rootId !== 'string' || rootId.length === 0) {
      throw new IpcFailure('ROOT_NOT_FOUND', 'The folder is no longer open.')
    }
    if (!this.pathById.has(rootId)) {
      throw new IpcFailure('ROOT_NOT_FOUND', 'The folder is no longer open.')
    }
    return rootId
  }

  /** Depth-limited initial graph scan for a registered root. */
  async scanTree(rootId: unknown, options: ScanOptions = {}): Promise<ScannedTree> {
    const id = this.requireRootId(rootId)
    const rootPath = this.getRootPath(id)
    const showFiles = options.showFiles ?? true
    const showHidden = options.showHidden ?? false

    try {
      const result = await scanTreeCore(rootPath, {
        depth: options.depth,
        showFiles,
        showHidden,
        limitPerDir: options.limit
      })
      return {
        root: toScannedNode(result.root, id, null),
        depth: result.depth,
        showFiles,
        showHidden
      }
    } catch (error) {
      throw scanIpcFailure(error)
    }
  }

  /** List one directory lazily; the result is cached by the renderer. */
  async listChildren(rootId: unknown, dirPath: unknown, options: ListOptions = {}): Promise<ListChildrenResult> {
    const rootPath = this.getRootPath(rootId)
    if (typeof dirPath !== 'string' || dirPath.trim().length === 0) {
      throw new IpcFailure('INVALID_PATH', 'A folder path is required.')
    }

    // Prove containment before scanning so an escape keeps its precise code
    // instead of being flattened by the core scan's portable error mapping.
    try {
      await resolveWithinRoot(rootPath, dirPath, { followFinal: true })
    } catch (error) {
      throw scanIpcFailure(error)
    }

    try {
      const listing = await listDirectory({
        rootPath,
        dirPath,
        showFiles: options.showFiles ?? true,
        showHidden: options.showHidden ?? false,
        limit: options.limit
      })
      return {
        path: listing.path,
        entries: listing.entries.map((entry) => toGraphNode(entry, String(rootId), listing.path)),
        total: listing.total,
        truncated: listing.truncated
      }
    } catch (error) {
      throw scanIpcFailure(error)
    }
  }

  /** Resolve any item inside the root, rejecting symlink escapes. */
  async resolveItem(rootId: unknown, targetPath: unknown, followFinal = true): Promise<string> {
    const rootPath = this.getRootPath(rootId)
    if (typeof targetPath !== 'string' || targetPath.trim().length === 0) {
      throw new IpcFailure('INVALID_PATH', 'An item path is required.')
    }

    try {
      return await resolveWithinRoot(rootPath, targetPath, { followFinal })
    } catch (error) {
      throw scanIpcFailure(error)
    }
  }

  async icon(rootId: unknown, targetPath: unknown): Promise<string | null> {
    const resolved = await this.resolveItem(rootId, targetPath)
    let statsKey: string | undefined
    try {
      const stats = await fs.lstat(resolved)
      statsKey = `${stats.mtimeMs}:${stats.size}`
    } catch {
      // The icon may still work for a path that exists but cannot be stat'ed.
    }
    return fileIconDataUrl(resolved, statsKey)
  }

  async diskSpace(rootId: unknown): Promise<DiskSpaceInfo> {
    const rootPath = this.getRootPath(rootId)
    const stats = await fs.statfs(rootPath)
    const volumeName = path.basename(path.parse(rootPath).root) || path.basename(rootPath) || rootPath
    return {
      volumeName,
      freeBytes: Number(stats.bavail) * Number(stats.bsize),
      totalBytes: Number(stats.blocks) * Number(stats.bsize)
    }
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
