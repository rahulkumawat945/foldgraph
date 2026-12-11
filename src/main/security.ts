import { OperationsError } from '@core/operations'
import type { IpcError, IpcErrorCode, IpcResult } from '@shared/types'

export interface AllowedOrigins {
  /** Dev server origin, e.g. `http://localhost:5173`. Null in production. */
  devOrigin: string | null
  /** Exact bundled renderer entry URL, e.g. `file:///.../out/renderer/index.html`. */
  rendererUrl: string
}

export interface SenderIdentity {
  url: string | null | undefined
  isMainFrame: boolean
}

/**
 * A failure that is safe to hand to the renderer. The IPC layer only ever
 * serializes `code`, `message`, and an optional `path`; stack traces never
 * cross the bridge.
 */
export class IpcFailure extends Error {
  readonly code: IpcErrorCode
  readonly path?: string

  constructor(code: IpcErrorCode, message: string, path?: string) {
    super(message)
    this.name = 'IpcFailure'
    this.code = code
    if (path !== undefined) this.path = path
  }
}

function safeUrl(value: string): URL | null {
  try {
    return new URL(value)
  } catch {
    return null
  }
}

/**
 * True when `rawUrl` is the bundled renderer, or—during development—any page
 * on the Vite dev origin. A path on a foreign host is never trusted, and a
 * `file:` URL must match the exact renderer entry (hash/query ignored).
 */
export function isTrustedRendererUrl(rawUrl: string | null | undefined, allowed: AllowedOrigins): boolean {
  if (!rawUrl) return false

  const candidate = safeUrl(rawUrl)
  if (!candidate) return false

  if (allowed.devOrigin) {
    const devOrigin = safeUrl(allowed.devOrigin)
    if (devOrigin && candidate.origin === devOrigin.origin) return true
  }

  if (candidate.protocol !== 'file:') return false

  const renderer = safeUrl(allowed.rendererUrl)
  if (!renderer || renderer.protocol !== 'file:') return false

  return candidate.host === renderer.host && candidate.pathname === renderer.pathname
}

/** Main-frame requests from the app's own renderer only; iframes are rejected. */
export function isTrustedSender(sender: SenderIdentity, allowed: AllowedOrigins): boolean {
  return sender.isMainFrame && isTrustedRendererUrl(sender.url, allowed)
}

const FILESYSTEM_ERRORS: Record<string, { code: IpcErrorCode; message: string }> = {
  ENOENT: { code: 'PATH_NOT_FOUND', message: 'The folder does not exist or is no longer available.' },
  ENOTDIR: { code: 'NOT_A_DIRECTORY', message: 'The selected path is not a folder.' },
  EACCES: { code: 'PERMISSION_DENIED', message: 'FoldGraph does not have permission to open this folder.' },
  EPERM: { code: 'PERMISSION_DENIED', message: 'FoldGraph does not have permission to open this folder.' },
  ELOOP: { code: 'SYMLINK_LOOP', message: 'The folder path contains a symbolic link loop.' },
  EINVAL: { code: 'INVALID_PATH', message: 'The folder path is invalid.' },
  ENAMETOOLONG: { code: 'INVALID_PATH', message: 'The folder path is too long.' }
}

/** Convert a filesystem error without leaking Node's message or stack. */
export function filesystemFailure(error: unknown, targetPath?: string): IpcFailure {
  const nodeCode =
    typeof error === 'object' && error !== null && 'code' in error ? String((error as NodeJS.ErrnoException).code) : ''
  const mapped = FILESYSTEM_ERRORS[nodeCode]
  if (mapped) return new IpcFailure(mapped.code, mapped.message, targetPath)
  return new IpcFailure('INTERNAL_ERROR', 'The folder could not be read.', targetPath)
}

export function toIpcError(error: unknown): IpcError {
  if (error instanceof IpcFailure) {
    return error.path === undefined
      ? { code: error.code, message: error.message }
      : { code: error.code, message: error.message, path: error.path }
  }

  if (error instanceof OperationsError) {
    return error.path === undefined
      ? { code: error.code, message: error.message }
      : { code: error.code, message: error.message, path: error.path }
  }

  const failure = filesystemFailure(error)
  return { code: failure.code, message: failure.message }
}

export function ok<T>(value: T): IpcResult<T> {
  return { ok: true, value }
}

export function fail(error: unknown): IpcResult<never> {
  return { ok: false, error: toIpcError(error) }
}
