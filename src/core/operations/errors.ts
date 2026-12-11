import type { OperationError, OperationErrorCode } from './types'
import { OperationsError } from './types'

const CODE_ALIASES: Record<string, OperationErrorCode> = {
  ERR_FS_CP_EEXIST: 'EEXIST',
  ERR_FS_CP_ENOENT: 'ENOENT',
  ERR_FS_CP_EINVAL: 'EIO',
  ELOOP: 'EIO',
  EISDIR: 'ENOTDIR'
}

const KNOWN_CODES = new Set<OperationErrorCode>([
  'EACCES',
  'EPERM',
  'EBUSY',
  'ENOSPC',
  'ENOTEMPTY',
  'EEXIST',
  'ENOENT',
  'EXDEV',
  'ENOTDIR',
  'EIO'
])

export function errorCodeOf(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    return String((error as NodeJS.ErrnoException).code)
  }
  return ''
}

export function normalizeErrorCode(rawCode: string): OperationErrorCode {
  if (rawCode in CODE_ALIASES) return CODE_ALIASES[rawCode]
  if (rawCode === 'EIO' || rawCode === 'ENOMEM' || rawCode === 'EFAULT') return 'EIO'
  const candidate = rawCode as OperationErrorCode
  return KNOWN_CODES.has(candidate) ? candidate : 'EIO'
}

export function friendlyMessage(code: OperationErrorCode): string {
  switch (code) {
    case 'EACCES':
    case 'EPERM':
      return 'FoldGraph does not have permission to modify this item.'
    case 'EBUSY':
      return 'The item is in use by another app.'
    case 'ENOSPC':
      return 'The disk is full.'
    case 'ENOTEMPTY':
      return 'The folder is not empty.'
    case 'EEXIST':
      return 'An item with that name already exists.'
    case 'ENOENT':
      return 'The item no longer exists.'
    case 'EXDEV':
      return 'The item cannot be moved across volumes.'
    case 'ENOTDIR':
      return 'The path is not a folder.'
    case 'TRASH_UNAVAILABLE':
      return 'Moving items to Trash is not available on this system.'
    default:
      return 'The operation could not be completed.'
  }
}

/** Convert any thrown value into the renderer-safe shape used by StepResult. */
export function toOperationError(error: unknown, targetPath?: string): OperationError {
  if (error instanceof OperationsError) {
    const mapped: OperationError = { code: error.code, message: error.message }
    const errorPath = error.path ?? targetPath
    if (errorPath !== undefined) mapped.path = errorPath
    return mapped
  }

  const rawCode = errorCodeOf(error)
  const code = normalizeErrorCode(rawCode)
  const mapped: OperationError = {
    code,
    message: error instanceof Error && rawCode === '' ? error.message : friendlyMessage(code)
  }
  const nodePath =
    typeof error === 'object' &&
    error !== null &&
    'path' in error &&
    typeof (error as { path?: unknown }).path === 'string'
      ? ((error as { path: string }).path)
      : undefined
  const resolvedPath = nodePath ?? targetPath
  if (resolvedPath !== undefined) mapped.path = resolvedPath
  return mapped
}

/** Convert any thrown value into an `OperationsError` for pre-flight failures. */
export function toOperationsError(error: unknown, targetPath?: string): OperationsError {
  if (error instanceof OperationsError) return error
  const mapped = toOperationError(error, targetPath)
  return new OperationsError(mapped.code, mapped.message, mapped.path)
}
