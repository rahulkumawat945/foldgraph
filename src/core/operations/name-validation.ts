/**
 * Platform-aware file-name validation for the operation engine.
 *
 * The same rules drive planning here and the inline rename field in M2.3, so
 * the message wording is user-facing. macOS is deliberately permissive (`:` is
 * allowed with a warning) because APFS/HFS accept it; Windows rejects the
 * reserved device names and trailing dots/spaces that make a name unusable.
 */

export interface NameValidationOptions {
  /** Defaults to `process.platform`. Tests pass each platform explicitly. */
  platform?: NodeJS.Platform
  /** UTF-8 byte limit. Defaults to 255 bytes (the POSIX/ext4 ceiling). */
  byteLimit?: number
}

export interface NameValidationResult {
  valid: boolean
  /** Human-readable reason when `valid` is false. */
  reason: string | null
  /** Non-blocking notes (for example macOS `:`). */
  warnings: string[]
}

const DEFAULT_BYTE_LIMIT = 255

/** `< > : " / \ | ? *` and C0 control characters. */
// eslint-disable-next-line no-control-regex
const WINDOWS_FORBIDDEN = /[<>:"/\\|?*\u0000-\u001f]/
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i

export const WINDOWS_RESERVED_NAMES = [
  'con',
  'prn',
  'aux',
  'nul',
  'com1',
  'com2',
  'com3',
  'com4',
  'com5',
  'com6',
  'com7',
  'com8',
  'com9',
  'lpt1',
  'lpt2',
  'lpt3',
  'lpt4',
  'lpt5',
  'lpt6',
  'lpt7',
  'lpt8',
  'lpt9'
] as const

function reject(reason: string): NameValidationResult {
  return { valid: false, reason, warnings: [] }
}

/**
 * Validate one path segment. This never touches the filesystem; callers decide
 * whether an invalid name is a blocking plan conflict or an inline UI error.
 */
export function validateName(name: string, options: NameValidationOptions = {}): NameValidationResult {
  const platform = options.platform ?? process.platform
  const byteLimit = options.byteLimit ?? DEFAULT_BYTE_LIMIT
  const warnings: string[] = []

  if (typeof name !== 'string' || name.length === 0) {
    return reject("A name can't be empty.")
  }
  if (name.trim().length === 0) {
    return reject("A name can't be only spaces.")
  }
  if (name === '.' || name === '..') {
    return reject('The names "." and ".." are reserved.')
  }
  if (name.includes('\0')) {
    return reject('A name cannot contain a null character.')
  }
  if (name.includes('/')) {
    return reject('A name cannot contain "/".')
  }
  if (Buffer.byteLength(name, 'utf8') > byteLimit) {
    return reject(`Names must be ${byteLimit} bytes or fewer.`)
  }

  if (platform === 'win32') {
    if (name.includes('\\')) {
      return reject('A name cannot contain "\\".')
    }
    if (WINDOWS_FORBIDDEN.test(name)) {
      return reject('A name cannot contain < > : " / \\ | ? or *.')
    }
    if (name.endsWith('.') || name.endsWith(' ')) {
      return reject('A name cannot end with a dot or a space on Windows.')
    }
    if (WINDOWS_RESERVED.test(name)) {
      return reject(`"${name}" is a reserved device name on Windows.`)
    }
  } else if (platform === 'darwin') {
    if (name.includes(':')) {
      warnings.push('macOS displays ":" as "/" in Finder.')
    }
  }

  return { valid: true, reason: null, warnings }
}

/** Convenience boolean for callers that do not need the reason. */
export function isValidName(name: string, options: NameValidationOptions = {}): boolean {
  return validateName(name, options).valid
}
