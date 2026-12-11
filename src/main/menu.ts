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
    {
      label: 'Edit',
      submenu: [
        // Do not register these accelerators with the OS menu: the renderer
        // needs the keydown first so Cmd/Ctrl+Z keeps working inside text
        // fields and only falls through to file undo elsewhere.
        {
          label: 'Undo',
          accelerator: 'CmdOrCtrl+Z',
          registerAccelerator: false,
          click: () => sendCommand('undo')
        },
        {
          label: 'Redo',
          accelerator: isMac ? 'Shift+Cmd+Z' : 'Ctrl+Y',
          registerAccelerator: false,
          click: () => sendCommand('redo')
        },
        { type: 'separator' as const },
        // Keep the native editing roles but do not register their
        // accelerators with the OS menu: the renderer needs the keydown to
        // distinguish a canvas file copy/paste from editing a text field.
        // Chromium still provides native clipboard editing inside inputs.
        { role: 'cut' as const, registerAccelerator: false },
        { role: 'copy' as const, registerAccelerator: false },
        { role: 'paste' as const, registerAccelerator: false },
        { role: 'selectAll' as const, registerAccelerator: false }
      ]
    },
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
