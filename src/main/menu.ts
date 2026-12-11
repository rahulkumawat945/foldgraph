import { app, BrowserWindow, Menu, type MenuItemConstructorOptions } from 'electron'
import { IPC } from '@shared/ipc-contract'
import type { MenuCommand } from '@shared/types'

function sendCommand(command: MenuCommand): void {
  const window = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
  window?.webContents.send(IPC.menuCommand, command)
}

/**
 * Minimal M1 menu. M4.1 replaces this with the full native menu set.
 */
export function installApplicationMenu(options: { isDevelopment: boolean }): void {
  const isMac = process.platform === 'darwin'

  const template: MenuItemConstructorOptions[] = [
    ...(isMac
      ? [
          {
            label: app.name,
            submenu: [
              { role: 'about' as const },
              { type: 'separator' as const },
              { role: 'hide' as const },
              { role: 'hideOthers' as const },
              { role: 'unhide' as const },
              { type: 'separator' as const },
              { role: 'quit' as const }
            ]
          }
        ]
      : []),
    {
      label: 'File',
      submenu: [
        {
          label: 'Open Folder…',
          accelerator: 'CmdOrCtrl+O',
          click: () => sendCommand('open-folder')
        },
        ...(isMac ? [] : [{ type: 'separator' as const }, { role: 'quit' as const }])
      ]
    },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        ...(options.isDevelopment
          ? [{ role: 'reload' as const }, { role: 'toggleDevTools' as const }, { type: 'separator' as const }]
          : []),
        {
          label: 'Fit Graph',
          accelerator: 'CmdOrCtrl+0',
          click: () => sendCommand('fit-graph')
        },
        { type: 'separator' as const },
        { role: 'togglefullscreen' as const }
      ]
    },
    ...(isMac ? [{ role: 'windowMenu' as const }] : [])
  ]

  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}
