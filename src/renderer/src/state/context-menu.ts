/**
 * Pure context-menu model: item construction, viewport clamping, and keyboard
 * indexing. The React component and zustand store are thin wrappers so the
 * menu's behaviour is testable without a DOM.
 */

export type ContextTargetKind = 'row' | 'group' | 'pane'

export interface ContextMenuTarget {
  path: string | null
  kind: ContextTargetKind
}

export interface ContextMenuState {
  open: boolean
  x: number
  y: number
  target: ContextMenuTarget | null
  items: ContextMenuItem[]
  activeIndex: number
}

export type ContextMenuItemId =
  | 'selection'
  | 'open'
  | 'reveal'
  | 'copy-path'
  | 'get-info'
  | 'rename'
  | 'new-folder'
  | 'duplicate'
  | 'move-to'
  | 'copy-to'
  | 'trash'

export interface ContextMenuItem {
  type: 'item' | 'separator'
  id: ContextMenuItemId
  label: string
  disabled: boolean
  reason?: string
  shortcut?: string
}

export interface ContextMenuBuildInput {
  target: ContextMenuTarget | null
  selectionSize: number
  rootPath: string
  targetIsFolder: boolean
  platform: string
  busy: boolean
}

export const CONTEXT_MENU_WIDTH = 180
export const CONTEXT_MENU_ITEM_HEIGHT = 28
export const CONTEXT_MENU_PADDING = 8

export function shortcutLabel(platform: string, key: string, modifiers: { shift?: boolean; alt?: boolean } = {}): string {
  const mac = platform === 'darwin'
  const prefix = mac ? '⌘' : 'Ctrl+'
  const shift = modifiers.shift === true ? (mac ? '⇧' : 'Shift+') : ''
  const alt = modifiers.alt === true ? (mac ? '⌥' : 'Alt+') : ''
  return `${prefix}${shift}${alt}${key}`
}

function item(
  id: ContextMenuItemId,
  label: string,
  options: { disabled?: boolean; reason?: string; shortcut?: string } = {}
): ContextMenuItem {
  return {
    type: 'item',
    id,
    label,
    disabled: options.disabled ?? false,
    ...(options.reason !== undefined ? { reason: options.reason } : {}),
    ...(options.shortcut !== undefined ? { shortcut: options.shortcut } : {})
  }
}

function separator(): ContextMenuItem {
  return { type: 'separator', id: 'selection', label: '', disabled: true }
}

export function buildContextMenuItems(input: ContextMenuBuildInput): ContextMenuItem[] {
  const busyReason = input.busy ? 'Wait for the current change to finish.' : undefined
  const noTargetReason = input.target?.path === null ? 'Select an item first.' : undefined
  const multi = input.selectionSize > 1
  const isRoot = input.target?.path !== null && input.target?.path === input.rootPath
  const singleReason = multi ? 'Select one item first.' : noTargetReason
  const platform = input.platform

  const items: ContextMenuItem[] = []

  if (multi) {
    items.push(item('selection', `${input.selectionSize} items`, { disabled: true }))
  }

  items.push(
    item('open', 'Open', {
      disabled: multi || noTargetReason !== undefined || busyReason !== undefined,
      ...(multi ? { reason: singleReason } : noTargetReason !== undefined ? { reason: noTargetReason } : {}),
      ...(busyReason !== undefined ? { reason: busyReason } : {})
    }),
    item('reveal', 'Reveal in Finder/Explorer', {
      disabled: noTargetReason !== undefined || busyReason !== undefined,
      ...(noTargetReason !== undefined ? { reason: noTargetReason } : {}),
      ...(busyReason !== undefined ? { reason: busyReason } : {})
    }),
    item('copy-path', 'Copy Path', {
      disabled: noTargetReason !== undefined || busyReason !== undefined,
      ...(noTargetReason !== undefined ? { reason: noTargetReason } : {}),
      ...(busyReason !== undefined ? { reason: busyReason } : {})
    })
  )

  // Finder hides Rename/Get Info for a multi-selection instead of disabling them.
  if (!multi) {
    items.push(
      item('get-info', 'Get Info', {
        disabled: noTargetReason !== undefined || busyReason !== undefined,
        ...(noTargetReason !== undefined ? { reason: noTargetReason } : {}),
        ...(busyReason !== undefined ? { reason: busyReason } : {})
      })
    )
  }

  items.push(separator())

  if (!multi) {
    items.push(
      item('rename', 'Rename', {
        disabled: isRoot || noTargetReason !== undefined || busyReason !== undefined,
        ...(isRoot ? { reason: "The root folder can't be renamed." } : noTargetReason !== undefined ? { reason: noTargetReason } : {}),
        ...(busyReason !== undefined ? { reason: busyReason } : {}),
        shortcut: 'Return'
      })
    )
  }

  items.push(
    item('new-folder', 'New Folder', {
      disabled: busyReason !== undefined,
      ...(busyReason !== undefined ? { reason: busyReason } : {}),
      shortcut: shortcutLabel(platform, 'N', { shift: true })
    }),
    item('duplicate', 'Duplicate', {
      disabled: noTargetReason !== undefined || busyReason !== undefined || isRoot,
      ...(isRoot ? { reason: "The root folder can't be duplicated." } : noTargetReason !== undefined ? { reason: noTargetReason } : {}),
      ...(busyReason !== undefined ? { reason: busyReason } : {})
    })
  )

  items.push(
    separator(),
    item('move-to', 'Move To…', {
      disabled: noTargetReason !== undefined || busyReason !== undefined,
      ...(noTargetReason !== undefined ? { reason: noTargetReason } : {}),
      ...(busyReason !== undefined ? { reason: busyReason } : {})
    }),
    item('copy-to', 'Copy To…', {
      disabled: noTargetReason !== undefined || busyReason !== undefined,
      ...(noTargetReason !== undefined ? { reason: noTargetReason } : {}),
      ...(busyReason !== undefined ? { reason: busyReason } : {})
    }),
    separator(),
    item('trash', 'Move to Trash', {
      disabled: isRoot || noTargetReason !== undefined || busyReason !== undefined,
      ...(isRoot ? { reason: "The root folder can't be moved to Trash." } : noTargetReason !== undefined ? { reason: noTargetReason } : {}),
      ...(busyReason !== undefined ? { reason: busyReason } : {}),
      shortcut: shortcutLabel(platform, 'Delete')
    })
  )

  return items
}

export function estimatedMenuHeight(items: readonly ContextMenuItem[]): number {
  const rows = items.filter((entry) => entry.type === 'item').length
  const separators = items.length - rows
  return rows * CONTEXT_MENU_ITEM_HEIGHT + separators * 7 + CONTEXT_MENU_PADDING
}

export function clampMenuPosition(
  x: number,
  y: number,
  width: number,
  height: number,
  viewportWidth: number,
  viewportHeight: number
): { x: number; y: number } {
  const margin = 6
  const maxX = Math.max(margin, viewportWidth - width - margin)
  const maxY = Math.max(margin, viewportHeight - height - margin)
  return {
    x: Math.min(Math.max(margin, x), maxX),
    y: Math.min(Math.max(margin, y), maxY)
  }
}

/** First enabled, non-separator index, or -1 when the menu has no actions. */
export function firstEnabledIndex(items: readonly ContextMenuItem[]): number {
  return items.findIndex((entry) => entry.type === 'item' && !entry.disabled)
}

/** Next enabled index in `direction`, wrapping around like a native menu. */
export function nextEnabledIndex(
  items: readonly ContextMenuItem[],
  from: number,
  direction: 1 | -1
): number {
  if (items.length === 0) return -1
  let index = from
  for (let step = 0; step < items.length; step += 1) {
    index = (index + direction + items.length) % items.length
    const entry = items[index]
    if (entry.type === 'item' && !entry.disabled) return index
  }
  return firstEnabledIndex(items)
}

export function openContextMenu(
  target: ContextMenuTarget,
  x: number,
  y: number,
  items: readonly ContextMenuItem[],
  viewport: { width: number; height: number }
): ContextMenuState {
  const position = clampMenuPosition(
    x,
    y,
    CONTEXT_MENU_WIDTH,
    estimatedMenuHeight(items),
    viewport.width,
    viewport.height
  )
  return {
    open: true,
    x: position.x,
    y: position.y,
    target,
    items: [...items],
    activeIndex: firstEnabledIndex(items)
  }
}

export function moveActive(
  state: ContextMenuState,
  direction: 1 | -1
): ContextMenuState {
  if (!state.open) return state
  return { ...state, activeIndex: nextEnabledIndex(state.items, state.activeIndex, direction) }
}

export function closeContextMenu(): ContextMenuState {
  return { open: false, x: 0, y: 0, target: null, items: [], activeIndex: -1 }
}
