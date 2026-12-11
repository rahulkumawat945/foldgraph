import { describe, expect, it } from 'vitest'
import { utf8ByteLength, validateName } from '../src/shared/name-validation'

/**
 * The shared validator drives both the core planner and the inline rename
 * field. These are the UI-level platform cases the M2.3 ticket asks for.
 */
describe('shared name validation', () => {
  it('rejects empty, dot, dot-dot, separators, nulls, and over-long names', () => {
    for (const platform of ['darwin', 'linux', 'win32']) {
      expect(validateName('', { platform }).valid).toBe(false)
      expect(validateName('   ', { platform }).valid).toBe(false)
      expect(validateName('.', { platform }).valid).toBe(false)
      expect(validateName('..', { platform }).valid).toBe(false)
      expect(validateName('a/b', { platform }).valid).toBe(false)
      expect(validateName('a\0b', { platform }).valid).toBe(false)
    }
    expect(validateName('a'.repeat(255), { platform: 'linux' }).valid).toBe(true)
    expect(validateName('a'.repeat(256), { platform: 'linux' }).valid).toBe(false)
  })

  it('counts UTF-8 bytes rather than UTF-16 code units', () => {
    expect(utf8ByteLength('é')).toBe(2)
    expect(utf8ByteLength('😀')).toBe(4)
    expect(validateName('é'.repeat(127), { platform: 'darwin' }).valid).toBe(true)
    expect(validateName('é'.repeat(128), { platform: 'darwin' }).valid).toBe(false)
    expect(validateName('😀'.repeat(63), { platform: 'linux' }).valid).toBe(true)
    expect(validateName('😀'.repeat(64), { platform: 'linux' }).valid).toBe(false)
  })

  it('allows macOS colons with a warning and rejects Windows-only names', () => {
    const macColon = validateName('a:b', { platform: 'darwin' })
    expect(macColon.valid).toBe(true)
    expect(macColon.warnings[0]).toMatch(/Finder/)

    expect(validateName('a:b', { platform: 'linux' })).toEqual({
      valid: true,
      reason: null,
      warnings: []
    })

    for (const name of ['a:b', 'a\\b', 'a*b', 'folder.', 'folder ', 'CON', 'com1', 'LPT9.txt']) {
      expect(validateName(name, { platform: 'win32' }).valid, name).toBe(false)
    }
    expect(validateName('a\\b', { platform: 'linux' }).valid).toBe(true)
    expect(validateName('report.txt', { platform: 'win32' }).valid).toBe(true)
  })

  it('returns a user-facing reason for every rejection', () => {
    for (const name of ['', ' ', '.', '..', 'a/b', 'a\0b', 'a'.repeat(256)]) {
      const result = validateName(name, { platform: 'linux' })
      expect(result.valid).toBe(false)
      expect(result.reason?.length ?? 0).toBeGreaterThan(0)
    }
  })
})
