import { promises as fs } from 'node:fs'
import type { Dirent } from 'node:fs'
import path from 'node:path'
import type { NodeError } from '@shared/types'
import { PathSafetyError, resolveWithinRoot } from './path-safety'

/**
 * Directory scanning for the portable core. Everything here is asynchronous and
 * uses `fs.promises`; no synchronous filesystem call ever runs on the scan path.
 * Symlinks are listed but never followed, and packages (`.app`, `.bundle`, …)
 * are reported as files until opt-in package browsing lands in M2.
 */

export type ScanEntryKind = 'file' | 'folder'

export type ScanErrorCode =
  | 'EACCES'
  | 'EPERM'
  | 'ENOENT'
  | 'ENOTDIR'
  | 'ELOOP'
  | 'EINVAL'
  | 'EIO'

export class ScanError extends Error {
  readonly code: ScanErrorCode
  readonly path?: string

  constructor(code: ScanErrorCode, message: string, targetPath?: string) {
    super(message)
    this.name = 'ScanError'
    this.code = code
    if (targetPath !== undefined) this.path = targetPath
  }
}

export const DEFAULT_DIRECTORY_LIMIT = 500
export const DEFAULT_SCAN_DEPTH = 2

export const PACKAGE_EXTENSIONS = [
  '.app',
  '.bundle',
  '.framework',
  '.photoslibrary',
  '.fcpbundle',
  '.logicx',
  '.pkg'
] as const

/** macOS and Windows expose document packages as directories; Linux does not. */
export function isPackageName(name: string, platform: NodeJS.Platform = process.platform): boolean {
  if (platform !== 'darwin' && platform !== 'win32') return false
  const lower = name.toLowerCase()
  return PACKAGE_EXTENSIONS.some((extension) => lower.endsWith(extension))
}

export function isHiddenName(name: string): boolean {
  // POSIX convention. Node does not expose the Windows hidden attribute; the
  // dot-prefix rule is the portable best effort and never blocks a listing.
  return name.startsWith('.')
}

export interface ListDirectoryInput {
  rootPath: string
  dirPath: string
  /** Include non-directory entries. Defaults to true. */
  showFiles?: boolean
  /** Include dot-prefixed entries. Defaults to false. */
  showHidden?: boolean
  /** Maximum entries returned per directory. Defaults to 500. */
  limit?: number
}

export interface DirectoryEntry {
  name: string
  path: string
  kind: ScanEntryKind
  isSymlink: boolean
  isPackage: boolean
  hasChildren: boolean
  size?: number
  modifiedAt?: string
  error?: NodeError
}

export interface DirectoryListing {
  /** Real path of the listed directory. */
  path: string
  entries: DirectoryEntry[]
  /** Number of entries that survived the file/hidden filters. */
  total: number
  truncated: boolean
}

export interface ScanTreeOptions {
  /** Root is depth 0; children of a folder at `depth` are scanned. Defaults to 2. */
  depth?: number
  showFiles?: boolean
  showHidden?: boolean
  limitPerDir?: number
}

export interface ScanTreeNode extends DirectoryEntry {
  children?: ScanTreeNode[]
  total?: number
  truncated?: boolean
}

export interface ScanTreeResult {
  root: ScanTreeNode
  depth: number
}

const ENTRY_INSPECTION_CONCURRENCY = 32
const DIRECTORY_SCAN_CONCURRENCY = 8

function errorCode(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    return String((error as NodeJS.ErrnoException).code)
  }
  return ''
}

function friendlyMessage(code: string): string {
  switch (code) {
    case 'EACCES':
    case 'EPERM':
      return 'FoldGraph does not have permission to read this item.'
    case 'ENOENT':
      return 'The item no longer exists.'
    case 'ENOTDIR':
      return 'The path is not a folder.'
    case 'ELOOP':
      return 'The path contains a symbolic link loop.'
    case 'EINVAL':
      return 'The path is invalid.'
    default:
      return 'The item could not be inspected.'
  }
}

function scanFailure(error: unknown, targetPath?: string): ScanError {
  if (error instanceof ScanError) return error
  if (error instanceof PathSafetyError) {
    switch (error.code) {
      case 'PATH_OUTSIDE_ROOT':
      case 'INVALID_PATH':
        return new ScanError('EINVAL', 'The folder is outside the open root.', error.path ?? targetPath)
      case 'PATH_NOT_FOUND':
        return new ScanError('ENOENT', 'The folder does not exist or is no longer available.', error.path ?? targetPath)
      case 'PERMISSION_DENIED':
        return new ScanError(
          'EACCES',
          'FoldGraph does not have permission to read this folder.',
          error.path ?? targetPath
        )
      case 'ELOOP':
        return new ScanError('ELOOP', 'The folder path contains a symbolic link loop.', error.path ?? targetPath)
    }
  }

  const code = errorCode(error)
  switch (code) {
    case 'EACCES':
    case 'EPERM':
    case 'ENOENT':
    case 'ENOTDIR':
    case 'ELOOP':
    case 'EINVAL':
      return new ScanError(code, friendlyMessage(code), targetPath)
    default:
      return new ScanError('EIO', 'The folder could not be read.', targetPath)
  }
}

function entryError(error: unknown): NodeError {
  const code = errorCode(error) || 'EIO'
  return { code, message: friendlyMessage(code) }
}

function normalizeLimit(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return DEFAULT_DIRECTORY_LIMIT
  const limit = Math.floor(value)
  return limit > 0 ? limit : DEFAULT_DIRECTORY_LIMIT
}

function normalizeDepth(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return DEFAULT_SCAN_DEPTH
  return Math.max(0, Math.floor(value))
}

async function mapWithConcurrency<TItem, TResult>(
  items: TItem[],
  concurrency: number,
  run: (item: TItem, index: number) => Promise<TResult>
): Promise<TResult[]> {
  const results = new Array<TResult>(items.length)
  let nextIndex = 0

  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    for (;;) {
      const index = nextIndex
      nextIndex += 1
      if (index >= items.length) return
      results[index] = await run(items[index], index)
    }
  })

  await Promise.all(workers)
  return results
}

/**
 * Resolve and validate the directory a listing was requested for. The directory
 * itself is allowed to resolve through a symlink; entry symlinks below it are
 * never followed.
 */
async function resolveListingDirectory(rootPath: string, dirPath: string): Promise<string> {
  let resolved: string
  try {
    resolved = await resolveWithinRoot(rootPath, dirPath, { followFinal: true })
  } catch (error) {
    throw scanFailure(error, dirPath)
  }

  let stats
  try {
    stats = await fs.stat(resolved)
  } catch (error) {
    throw scanFailure(error, resolved)
  }
  if (!stats.isDirectory()) {
    throw new ScanError('ENOTDIR', 'The path is not a folder.', resolved)
  }

  return resolved
}

function classify(
  name: string,
  dirent: Dirent,
  stats: Awaited<ReturnType<typeof fs.lstat>> | null
): { kind: ScanEntryKind; isSymlink: boolean; isPackage: boolean } {
  const isSymlink = stats !== null ? stats.isSymbolicLink() : dirent.isSymbolicLink()
  const isDirectory = stats !== null ? stats.isDirectory() : dirent.isDirectory()
  const isPackage = isPackageName(name)
  return {
    kind: isDirectory && !isSymlink && !isPackage ? 'folder' : 'file',
    isSymlink,
    isPackage
  }
}

async function inspectEntry(directory: string, dirent: Dirent): Promise<DirectoryEntry> {
  const entryPath = path.join(directory, dirent.name)

  try {
    const stats = await fs.lstat(entryPath)
    const { kind, isSymlink, isPackage } = classify(dirent.name, dirent, stats)
    const entry: DirectoryEntry = {
      name: dirent.name,
      path: entryPath,
      kind,
      isSymlink,
      isPackage,
      hasChildren: kind === 'folder',
      modifiedAt: stats.mtime.toISOString()
    }
    // Symlink size is the length of the link text, not the target, so it is not
    // a useful file size for the inspector.
    if (kind === 'file' && stats.isFile()) entry.size = stats.size
    return entry
  } catch (error) {
    const { kind, isSymlink, isPackage } = classify(dirent.name, dirent, null)
    return {
      name: dirent.name,
      path: entryPath,
      kind,
      isSymlink,
      isPackage,
      hasChildren: kind === 'folder',
      error: entryError(error)
    }
  }
}

function compareEntries(a: DirectoryEntry, b: DirectoryEntry): number {
  if (a.kind !== b.kind) return a.kind === 'folder' ? -1 : 1

  const localized = a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })
  if (localized !== 0) return localized

  // `sensitivity: 'base'` treats "Report" and "report" as equal. Keep the order
  // stable with a case-sensitive tie-break, then the full name.
  if (a.name !== b.name) return a.name < b.name ? -1 : 1
  if (a.path !== b.path) return a.path < b.path ? -1 : 1
  return 0
}

/** List one directory, tolerating per-entry races and permission failures. */
export async function listDirectory(input: ListDirectoryInput): Promise<DirectoryListing> {
  const showFiles = input.showFiles ?? true
  const showHidden = input.showHidden ?? false
  const limit = normalizeLimit(input.limit)
  const directory = await resolveListingDirectory(input.rootPath, input.dirPath)

  let dirents: Dirent[]
  try {
    dirents = await fs.readdir(directory, { withFileTypes: true })
  } catch (error) {
    throw scanFailure(error, directory)
  }

  const visible = dirents.filter((dirent) => {
    if (!showHidden && isHiddenName(dirent.name)) return false
    if (!showFiles) {
      const isDirectory = dirent.isDirectory() && !dirent.isSymbolicLink() && !isPackageName(dirent.name)
      return isDirectory
    }
    return true
  })

  const inspected = await mapWithConcurrency(visible, ENTRY_INSPECTION_CONCURRENCY, (dirent) =>
    inspectEntry(directory, dirent)
  )
  const entries = inspected.sort(compareEntries)

  return {
    path: directory,
    entries: entries.slice(0, limit),
    total: entries.length,
    truncated: entries.length > limit
  }
}

/**
 * Breadth-first, depth-limited preload for the initial graph view. Root is
 * depth 0. Folders at the depth limit are not read: their `hasChildren` stays
 * optimistic until the UI expands them.
 */
export async function scanTree(rootPath: string, options: ScanTreeOptions = {}): Promise<ScanTreeResult> {
  const depth = normalizeDepth(options.depth)
  const showFiles = options.showFiles ?? true
  const showHidden = options.showHidden ?? false
  const limitPerDir = normalizeLimit(options.limitPerDir)

  const realRoot = await resolveListingDirectory(rootPath, rootPath)
  const rootName = path.basename(realRoot) || realRoot
  const root: ScanTreeNode = {
    name: rootName,
    path: realRoot,
    kind: 'folder',
    isSymlink: false,
    isPackage: false,
    hasChildren: true
  }

  let currentLevel: ScanTreeNode[] = [root]

  for (let level = 0; level < depth && currentLevel.length > 0; level += 1) {
    type LevelResult =
      | { node: ScanTreeNode; listing: DirectoryListing }
      | { node: ScanTreeNode; failure: ScanError }
    const listings = await mapWithConcurrency<ScanTreeNode, LevelResult>(
      currentLevel,
      DIRECTORY_SCAN_CONCURRENCY,
      async (node) => {
        try {
          const listing = await listDirectory({
            rootPath: realRoot,
            dirPath: node.path,
            showFiles,
            showHidden,
            limit: limitPerDir
          })
          return { node, listing }
        } catch (error) {
          // The root listing is the whole scan; deeper failures are rendered on
          // the individual folder so one unreadable child never blanks the graph.
          if (node === root) throw error
          return { node, failure: scanFailure(error, node.path) }
        }
      }
    )

    const nextLevel: ScanTreeNode[] = []
    for (const result of listings) {
      const node = result.node
      if ('failure' in result) {
        node.error = { code: result.failure.code, message: result.failure.message }
        continue
      }

      const children = result.listing.entries.map((entry) => ({ ...entry }))
      node.children = children
      node.total = result.listing.total
      node.truncated = result.listing.truncated
      node.hasChildren = children.length > 0

      for (const child of children) {
        if (child.kind === 'folder' && !child.isSymlink && !child.isPackage) nextLevel.push(child)
      }
    }

    currentLevel = nextLevel
  }

  return { root, depth }
}
