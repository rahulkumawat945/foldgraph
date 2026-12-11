import { describe, expect, it } from 'vitest'
import { IpcFailure, toIpcError } from '../src/main/security'

describe('toIpcError', () => {
  it('keeps typed failures intact', () => {
    expect(toIpcError(new IpcFailure('NOT_A_DIRECTORY', 'Not a folder.', '/tmp/file.txt'))).toEqual({
      code: 'NOT_A_DIRECTORY',
      message: 'Not a folder.',
      path: '/tmp/file.txt'
    })
  })

  it('maps raw filesystem errors to safe codes', () => {
    expect(toIpcError(Object.assign(new Error('EACCES: permission denied, scandir /secret'), { code: 'EACCES' }))).toEqual(
      {
        code: 'PERMISSION_DENIED',
        message: expect.any(String)
      }
    )
    expect(toIpcError(Object.assign(new Error('ELOOP: too many links'), { code: 'ELOOP' }))).toMatchObject({
      code: 'SYMLINK_LOOP'
    })
    expect(toIpcError(Object.assign(new Error('ENOENT: missing'), { code: 'ENOENT' }))).toMatchObject({
      code: 'PATH_NOT_FOUND'
    })
  })

  it('never leaks a stack trace or raw message', () => {
    const error = new Error('SECRET STACK DETAILS')
    error.stack = 'SECRET STACK DETAILS\n    at /Users/someone/private/file.ts:1:1'

    const payload = toIpcError(error)
    expect(payload.code).toBe('INTERNAL_ERROR')
    expect(payload.message).not.toContain('SECRET')
    expect(JSON.stringify(payload)).not.toContain('SECRET')
    expect(JSON.stringify(payload)).not.toContain('at ')
  })

  it('handles non-error throws', () => {
    expect(toIpcError('boom')).toEqual({ code: 'INTERNAL_ERROR', message: 'The folder could not be read.' })
    expect(toIpcError(undefined)).toEqual({ code: 'INTERNAL_ERROR', message: 'The folder could not be read.' })
  })
})
