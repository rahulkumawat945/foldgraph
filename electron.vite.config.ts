import { resolve } from 'node:path'
import react from '@vitejs/plugin-react'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import type { Plugin } from 'vite'
import { buildContentSecurityPolicy } from './src/shared/csp'

const alias = {
  '@core': resolve('src/core'),
  '@shared': resolve('src/shared'),
  '@renderer': resolve('src/renderer/src')
}

/**
 * The renderer HTML ships a placeholder instead of a hard-coded policy so the
 * dev build can allow Vite's React-refresh bootstrap and HMR socket, while the
 * production build stays locked to `'self'`.
 */
function contentSecurityPolicyPlugin(): Plugin {
  return {
    name: 'foldgraph:csp',
    transformIndexHtml(html, context) {
      const mode = context.server ? 'development' : 'production'
      return html.replaceAll('__FOLDGRAPH_CSP__', buildContentSecurityPolicy(mode))
    }
  }
}

export default defineConfig({
  main: {
    resolve: { alias },
    plugins: [externalizeDepsPlugin()]
  },
  preload: {
    resolve: { alias },
    plugins: [externalizeDepsPlugin()]
  },
  renderer: {
    resolve: { alias },
    plugins: [react(), contentSecurityPolicyPlugin()]
  }
})
