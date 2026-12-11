import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'

/**
 * Path containment primitives for the portable core.
 *
 * The rules are intentionally explicit: a path is contained when its resolved
 * form is the root itself or lives below it, and existing ancestors may not
 * resolve (via symlinks) outside the real root. The final entry is never
 * followed by `resolveWithinRoot` unless the caller explicitly asks for it, so
 * renaming or trashing a symlink operates on the link, not its target.
 */

export type PathSafetyErrorCode =
  | 'INVALID_PATH'
  | 'PATH_OUTSIDE_ROOT'
  | 'PATH_NOT_FOUND'
  | 'PERMISSION_DENIED'
  | 'ELOOP'

export class PathSafetyError extends Error {
  readonly code: PathSafetyErrorCode
  readonly path?: string

  constructor(code: PathSafetyErrorCode, message: string, targetPath?: string) {
    super(message)
    this.name = 'PathSafetyError'
    this.code = code
    if (targetPath !== undefined) this.path = targetPath
  }
}

/** The subset of `node:path` the pure helpers need. `path.win32` fits it. */
export interface PathApi {
  resolve(...paths: string[]): string
  readonly sep: string
}

export interface PathComparisonOptions {
  /** Defaults to `node:path`; pass `path.win32` to unit-test Windows rules. */
  pathApi?: PathApi
  /** Defaults to true for `path.win32`, false for POSIX. */
  caseInsensitive?: boolean
}

function usesCaseInsensitiveComparison(pathApi: PathApi, override: boolean | undefined): boolean {
  if (override !== undefined) return override
  if (pathApi === path.win32) return true
  return pathApi === path && process.platform === 'win32'
}

function normalizeForComparison(candidate: string, caseInsensitive: boolean): string {
  // Never lower-case a whole path on POSIX; only Windows comparisons fold case.
  return caseInsensitive ? candidate.toLowerCase() : candidate
}

function pathSegments(pathApi: PathApi, candidate: string, caseInsensitive: boolean): string[] {
  const resolved = pathApi.resolve(candidate)
  return resolved
    .split(pathApi.sep)
    .filter((segment) => segment.length > 0)
    .map((segment) => normalizeForComparison(segment, caseInsensitive))
}

function hasSegmentPrefix(rootSegments: string[], candidateSegments: string[]): boolean {
  if (rootSegments.length > candidateSegments.length) return false
  for (let index = 0; index < rootSegments.length; index += 1) {
    if (rootSegments[index] !== candidateSegments[index]) return false
  }
  return true
}

/** True when `candidatePath` is the root or lives below it (lexical only). */
export function isPathWithin(rootPath: string, candidatePath: string, options: PathComparisonOptions = {}): boolean {
  const pathApi = options.pathApi ?? path
  const caseInsensitive = usesCaseInsensitiveComparison(pathApi, options.caseInsensitive)
  return hasSegmentPrefix(
    pathSegments(pathApi, rootPath, caseInsensitive),
    pathSegments(pathApi, candidatePath, caseInsensitive)
  )
}

/**
 * Strict descendant check used by the M2 "move a folder into itself" guard.
 * Returns false for the root itself and for anything outside it.
 */
export function isDescendant(rootPath: string, candidatePath: string, options: PathComparisonOptions = {}): boolean {
  const pathApi = options.pathApi ?? path
  const caseInsensitive = usesCaseInsensitiveComparison(pathApi, options.caseInsensitive)
  const rootSegments = pathSegments(pathApi, rootPath, caseInsensitive)
  const candidateSegments = pathSegments(pathApi, candidatePath, caseInsensitive)
  return candidateSegments.length > rootSegments.length && hasSegmentPrefix(rootSegments, candidateSegments)
}

export interface ResolveWithinRootOptions {
  /** Reject the root itself as well as outside paths. */
  requireChild?: boolean
  /**
   * Follow a symlink in the final path segment and require its target to stay
   * inside the root. Default false: the final entry is handled as-is.
   */
  followFinal?: boolean
}

function errorCode(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    return String((error as NodeJS.ErrnoException).code)
  }
  return ''
}

function isMissing(error: unknown): boolean {
  const code = errorCode(error)
  return code === 'ENOENT' || code === 'ENOTDIR'
}

function pathFailure(error: unknown, targetPath?: string): PathSafetyError {
  const code = errorCode(error)
  switch (code) {
    case 'ENOENT':
    case 'ENOTDIR':
      return new PathSafetyError(
        'PATH_NOT_FOUND',
        'The path does not exist or is no longer available.',
        targetPath
      )
    case 'EACCES':
    case 'EPERM':
      return new PathSafetyError(
        'PERMISSION_DENIED',
        'FoldGraph does not have permission to access this path.',
        targetPath
      )
    case 'ELOOP':
      return new PathSafetyError('ELOOP', 'The path contains a symbolic link loop.', targetPath)
    case 'EINVAL':
    case 'ENAMETOOLONG':
      return new PathSafetyError('INVALID_PATH', 'The path is invalid.', targetPath)
    default:
      return new PathSafetyError('INVALID_PATH', 'The path could not be resolved.', targetPath)
  }
}

function assertPathInput(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.trim().length === 0 || value.includes('\0')) {
    throw new PathSafetyError('INVALID_PATH', `${label} must be a non-empty path.`)
  }
  return value
}

/**
 * Resolve an existing ancestor of `targetPath` without ever following the final
 * segment. Missing tail segments are preserved and joined back afterwards.
 */
async function resolveExistingAncestor(targetPath: string): Promise<string> {
  const tail: string[] = [path.basename(targetPath)]
  let cursor = path.dirname(targetPath)

  for (;;) {
    try {
      const realBase = await fs.realpath(cursor)
      return path.join(realBase, ...tail)
    } catch (error) {
      if (!isMissing(error)) throw pathFailure(error, cursor)
      const parent = path.dirname(cursor)
      if (parent === cursor) throw pathFailure(error, cursor)
      tail.unshift(path.basename(cursor))
      cursor = parent
    }
  }
}

/**
 * Resolve `targetPath` (absolute, or relative to `rootPath`) and prove it stays
 * inside the root, resolving symlinks for existing ancestors.
 */
export async function resolveWithinRoot(
  rootPath: string,
  targetPath: string,
  options: ResolveWithinRootOptions = {}
): Promise<string> {
  const rootInput = assertPathInput(rootPath, 'The root path')
  const targetInput = assertPathInput(targetPath, 'The target path')

  const root = path.resolve(rootInput)
  const target = path.isAbsolute(targetInput) ? path.resolve(targetInput) : path.resolve(root, targetInput)
  const targetIsLexicalRoot = target === root

  if (!targetIsLexicalRoot && !isPathWithin(root, target)) {
    throw new PathSafetyError('PATH_OUTSIDE_ROOT', 'The path is outside the open root.', target)
  }
  if (options.requireChild && targetIsLexicalRoot) {
    throw new PathSafetyError('PATH_OUTSIDE_ROOT', 'The root folder itself cannot be used here.', target)
  }

  let realRoot: string
  try {
    realRoot = await fs.realpath(root)
  } catch (error) {
    throw pathFailure(error, root)
  }

  let resolvedTarget: string
  if (targetIsLexicalRoot) {
    resolvedTarget = realRoot
  } else {
    resolvedTarget = await resolveExistingAncestor(target)
  }

  if (!isPathWithin(realRoot, resolvedTarget)) {
    throw new PathSafetyError('PATH_OUTSIDE_ROOT', 'The path is outside the open root.', resolvedTarget)
  }

  if (options.followFinal) {
    try {
      resolvedTarget = await fs.realpath(resolvedTarget)
    } catch (error) {
      if (!isMissing(error)) throw pathFailure(error, resolvedTarget)
    }
    if (!isPathWithin(realRoot, resolvedTarget)) {
      throw new PathSafetyError('PATH_OUTSIDE_ROOT', 'The path is outside the open root.', resolvedTarget)
    }
  }

  if (options.requireChild && isPathWithin(realRoot, resolvedTarget) && path.relative(realRoot, resolvedTarget) === '') {
    throw new PathSafetyError('PATH_OUTSIDE_ROOT', 'The root folder itself cannot be used here.', resolvedTarget)
  }

  return resolvedTarget
}

interface CaseSensitivityProbe {
  promise: Promise<boolean>
}

const caseSensitivityCache = new Map<string, CaseSensitivityProbe>()

/** Test hook: probes are cached per real directory for the life of the process. */
export function clearCaseSensitivityCache(): void {
  caseSensitivityCache.clear()
}

async function runCaseSensitivityProbe(directory: string): Promise<boolean> {
  const token = `.foldgraph-case-probe-${randomUUID()}`
  const created = path.join(directory, token)
  const alternate = path.join(directory, token.toUpperCase())

  try {
    await fs.writeFile(created, '', { flag: 'wx' })
  } catch (error) {
    throw pathFailure(error, created)
  }

  try {
    try {
      await fs.access(alternate)
      return false
    } catch (error) {
      if (isMissing(error)) return true
      throw pathFailure(error, alternate)
    }
  } finally {
    await fs.rm(created, { force: true }).catch(() => undefined)
  }
}

/**
 * Detect whether the volume holding `dirPath` compares names case-insensitively.
 * Writes and removes one hidden probe file; results are cached per real path.
 */
export async function probeCaseSensitivity(dirPath: string): Promise<boolean> {
  const input = assertPathInput(dirPath, 'The directory path')
  const absolute = path.resolve(input)

  let realDirectory: string
  try {
    realDirectory = await fs.realpath(absolute)
  } catch (error) {
    throw pathFailure(error, absolute)
  }

  const cached = caseSensitivityCache.get(realDirectory)
  if (cached !== undefined) return cached.promise

  const probe: CaseSensitivityProbe = { promise: runCaseSensitivityProbe(absolute) }
  caseSensitivityCache.set(realDirectory, probe)

  try {
    return await probe.promise
  } catch (error) {
    caseSensitivityCache.delete(realDirectory)
    throw error
  }
}
