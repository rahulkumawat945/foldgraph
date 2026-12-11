import { app } from 'electron'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import type { AllowedOrigins } from './security'

export function isDevelopment(): boolean {
  return !app.isPackaged
}

export function rendererEntryFile(): string {
  return path.join(__dirname, '../renderer/index.html')
}

export function rendererEntryUrl(): string {
  return pathToFileURL(rendererEntryFile()).href
}

/** electron-vite sets this only while `electron-vite dev` is running. */
export function devRendererUrl(): string | null {
  if (!isDevelopment()) return null
  return process.env['ELECTRON_RENDERER_URL'] ?? null
}

export function getAllowedOrigins(): AllowedOrigins {
  return {
    devOrigin: devRendererUrl(),
    rendererUrl: rendererEntryUrl()
  }
}
