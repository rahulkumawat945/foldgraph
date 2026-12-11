import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { buildContentSecurityPolicy } from '../src/shared/csp'

describe('content security policy', () => {
  it('locks production to local resources', () => {
    const csp = buildContentSecurityPolicy('production')

    expect(csp).toContain("default-src 'self'")
    expect(csp).toContain("script-src 'self'")
    expect(csp).not.toContain("script-src 'self' 'unsafe-inline'")
    expect(csp).not.toContain('unsafe-eval')
    expect(csp).not.toContain('localhost')
    expect(csp).not.toMatch(/https?:/)
    expect(csp).toContain("connect-src 'self'")
  })

  it('allows only the local Vite websocket in development', () => {
    const csp = buildContentSecurityPolicy('development')

    expect(csp).toContain('ws://localhost:*')
    expect(csp).not.toContain('unsafe-eval')
    expect(csp).not.toMatch(/https?:/)
  })

  it('ships a placeholder in the renderer HTML for the build plugin', async () => {
    const html = await readFile(path.resolve('src/renderer/index.html'), 'utf8')

    expect(html).toContain('http-equiv="Content-Security-Policy"')
    expect(html).toContain('__FOLDGRAPH_CSP__')
  })
})
