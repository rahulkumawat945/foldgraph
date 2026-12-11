import { describe, expect, it } from 'vitest'
import { createInvokeHandler } from '../src/main/ipc-handler'
import { IpcFailure, isTrustedRendererUrl, isTrustedSender, type AllowedOrigins } from '../src/main/security'

const allowed: AllowedOrigins = {
  devOrigin: 'http://localhost:5173',
  rendererUrl: 'file:///opt/foldgraph/out/renderer/index.html'
}

const trustedEvent = { senderFrame: { url: 'http://localhost:5173/', parent: null } }

describe('isTrustedRendererUrl', () => {
  it('accepts any page on the dev renderer origin', () => {
    expect(isTrustedRendererUrl('http://localhost:5173/', allowed)).toBe(true)
    expect(isTrustedRendererUrl('http://localhost:5173/index.html?query=1#hash', allowed)).toBe(true)
  })

  it('accepts the exact bundled renderer entry, ignoring hash and query', () => {
    expect(isTrustedRendererUrl('file:///opt/foldgraph/out/renderer/index.html', allowed)).toBe(true)
    expect(isTrustedRendererUrl('file:///opt/foldgraph/out/renderer/index.html#/root/abc', allowed)).toBe(true)
  })

  it('rejects foreign origins', () => {
    expect(isTrustedRendererUrl('https://example.com/', allowed)).toBe(false)
    expect(isTrustedRendererUrl('http://localhost:9999/', allowed)).toBe(false)
    expect(isTrustedRendererUrl('http://127.0.0.1:5173/', allowed)).toBe(false)
  })

  it('rejects a lookalike dev origin', () => {
    expect(isTrustedRendererUrl('http://localhost:51730/', allowed)).toBe(false)
    expect(isTrustedRendererUrl('http://localhost.evil.example:5173/', allowed)).toBe(false)
  })

  it('rejects file URLs outside the bundled renderer', () => {
    expect(isTrustedRendererUrl('file:///opt/foldgraph/out/renderer/other.html', allowed)).toBe(false)
    expect(isTrustedRendererUrl('file:///Users/someone/Downloads/evil.html', allowed)).toBe(false)
  })

  it('rejects blank, data, and malformed URLs', () => {
    expect(isTrustedRendererUrl(undefined, allowed)).toBe(false)
    expect(isTrustedRendererUrl('', allowed)).toBe(false)
    expect(isTrustedRendererUrl('about:blank', allowed)).toBe(false)
    expect(isTrustedRendererUrl('about:srcdoc', allowed)).toBe(false)
    expect(isTrustedRendererUrl('data:text/html,<script>1</script>', allowed)).toBe(false)
    expect(isTrustedRendererUrl('not a url', allowed)).toBe(false)
  })

  it('does not accept the dev origin in production', () => {
    const productionOnly: AllowedOrigins = { devOrigin: null, rendererUrl: allowed.rendererUrl }
    expect(isTrustedRendererUrl('http://localhost:5173/', productionOnly)).toBe(false)
  })
})

describe('isTrustedSender', () => {
  it('requires the app main frame', () => {
    expect(isTrustedSender({ url: 'http://localhost:5173/', isMainFrame: true }, allowed)).toBe(true)
    expect(isTrustedSender({ url: 'http://localhost:5173/', isMainFrame: false }, allowed)).toBe(false)
    expect(isTrustedSender({ url: 'https://example.com/', isMainFrame: true }, allowed)).toBe(false)
  })
})

describe('createInvokeHandler', () => {
  it('runs a handler for the app main frame and wraps the value', async () => {
    const handler = createInvokeHandler<{ name: string }, string>(allowed, (request) => `hello ${request.name}`)
    await expect(handler(trustedEvent, { name: 'foldgraph' })).resolves.toEqual({
      ok: true,
      value: 'hello foldgraph'
    })
  })

  it('rejects a call from a foreign origin', async () => {
    const handler = createInvokeHandler<unknown, string>(allowed, () => 'secret')
    const result = await handler({ senderFrame: { url: 'https://evil.example/', parent: null } }, null)

    expect(result).toEqual({
      ok: false,
      error: { code: 'UNTRUSTED_SENDER', message: expect.any(String) }
    })
  })

  it('rejects a call from an iframe even on the app origin', async () => {
    const handler = createInvokeHandler<unknown, string>(allowed, () => 'secret')
    const result = await handler({ senderFrame: { url: 'http://localhost:5173/', parent: {} } }, null)

    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error.code).toBe('UNTRUSTED_SENDER')
  })

  it('rejects a call with no sender frame', async () => {
    const handler = createInvokeHandler<unknown, string>(allowed, () => 'secret')
    const result = await handler({ senderFrame: null }, null)

    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error.code).toBe('UNTRUSTED_SENDER')
  })

  it('serializes a typed failure without a stack trace', async () => {
    const handler = createInvokeHandler<unknown, never>(allowed, () => {
      throw new IpcFailure('PATH_NOT_FOUND', 'The folder is gone.', '/tmp/foldgraph-missing')
    })

    const result = await handler(trustedEvent, null)
    expect(result).toEqual({
      ok: false,
      error: { code: 'PATH_NOT_FOUND', message: 'The folder is gone.', path: '/tmp/foldgraph-missing' }
    })
  })

  it('turns unexpected errors into a generic code and never leaks internals', async () => {
    const handler = createInvokeHandler<unknown, never>(allowed, () => {
      throw new Error('SECRET INTERNAL STACK')
    })

    const result = await handler(trustedEvent, null)
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.error.code).toBe('INTERNAL_ERROR')
      expect(result.error.message).not.toContain('SECRET')
    }
    expect(JSON.stringify(result)).not.toContain('SECRET')
  })
})
