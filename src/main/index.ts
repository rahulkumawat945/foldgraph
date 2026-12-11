import { app, BrowserWindow, nativeTheme, shell } from 'electron'
import path from 'node:path'
import { IPC } from '@shared/ipc-contract'
import { getAllowedOrigins } from './app-origin'
import { registerIpcHandlers } from './ipc'
import { installApplicationMenu } from './menu'
import { OperationsService } from './operations'
import { RootRegistry } from './roots'
import { SettingsStore } from './settings'
import { createMainWindow } from './window'

app.setName('FoldGraph')

const hasSingleInstanceLock = app.requestSingleInstanceLock()

if (!hasSingleInstanceLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    const window = BrowserWindow.getAllWindows()[0]
    if (window === undefined) return
    if (window.isMinimized()) window.restore()
    window.show()
    window.focus()
  })

  app
    .whenReady()
    .then(async () => {
      const settings = new SettingsStore(app.getPath('userData'))
      await settings.load()

      const roots = new RootRegistry()
      const allowed = getAllowedOrigins()

      const operations = new OperationsService({
        roots,
        trashItem: (absolutePath) => shell.trashItem(absolutePath),
        journalPath: path.join(app.getPath('userData'), 'journal.jsonl'),
        onProgress: (rootId, progress) => {
          for (const window of BrowserWindow.getAllWindows()) {
            if (!window.isDestroyed()) {
              window.webContents.send(IPC.operationProgress, { rootId, progress })
            }
          }
        }
      })

      registerIpcHandlers({ settings, roots, operations, allowed })
      installApplicationMenu({ isDevelopment: !app.isPackaged })

      nativeTheme.on('updated', () => {
        const shouldUseDarkColors = nativeTheme.shouldUseDarkColors
        for (const window of BrowserWindow.getAllWindows()) {
          if (!window.isDestroyed()) {
            window.webContents.send(IPC.themeChanged, { shouldUseDarkColors })
          }
        }
      })

      createMainWindow(allowed)

      app.on('activate', () => {
        if (BrowserWindow.getAllWindows().length === 0) createMainWindow(allowed)
      })
    })
    .catch((error: unknown) => {
      console.error('FoldGraph failed to start', error)
      app.quit()
    })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })
}
