import { BrowserWindow, nativeTheme } from 'electron'
import { join } from 'node:path'
import { devRendererUrl, rendererEntryFile } from './app-origin'
import { isTrustedRendererUrl, type AllowedOrigins } from './security'

const isMac = process.platform === 'darwin'
const isWindows = process.platform === 'win32'

export function createMainWindow(allowed: AllowedOrigins): BrowserWindow {
  const fallbackBackground = nativeTheme.shouldUseDarkColors ? '#1e1e1e' : '#f6f6f6'

  const window = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 640,
    show: false,
    title: 'FoldGraph',
    backgroundColor: isMac ? '#00000000' : fallbackBackground,
    ...(isMac
      ? {
          titleBarStyle: 'hiddenInset' as const,
          vibrancy: 'sidebar' as const,
          visualEffectState: 'active' as const
        }
      : {}),
    ...(isWindows ? { backgroundMaterial: 'mica' as const } : {}),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: false
    }
  })

  window.once('ready-to-show', () => window.show())

  // The renderer may only navigate within its own app origin. New windows and
  // webviews are never allowed.
  window.webContents.on('will-navigate', (event, url) => {
    if (!isTrustedRendererUrl(url, allowed)) event.preventDefault()
  })
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-attach-webview', (event) => event.preventDefault())

  const devUrl = devRendererUrl()
  if (devUrl) void window.loadURL(devUrl)
  else void window.loadFile(rendererEntryFile())

  return window
}
