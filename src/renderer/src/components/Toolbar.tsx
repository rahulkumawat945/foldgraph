import { useEffect, useMemo, useRef, useState, type JSX } from 'react'
import {
  FolderInput,
  FolderOpen,
  FolderPlus,
  FoldVertical,
  Monitor,
  Moon,
  Network,
  PanelLeft,
  PanelRight,
  Redo2,
  Search,
  SlidersHorizontal,
  Sparkles,
  Sun,
  Undo2,
  X
} from 'lucide-react'
import type { ThemeMode } from '@shared/types'
import { findMatches } from '../state/model'
import { useGraphStore } from '../state/store'
import { useOperationStore } from '../state/operations'
import { Breadcrumbs } from './Breadcrumbs'
import { IconButton } from './IconButton'

function nextTheme(mode: ThemeMode, systemDark: boolean): ThemeMode {
  if (mode === 'system') return systemDark ? 'light' : 'dark'
  return mode === 'light' ? 'dark' : 'system'
}

function ThemeGlyph({ mode }: { mode: ThemeMode }): JSX.Element {
  if (mode === 'light') return <Sun size={16} strokeWidth={1.8} aria-hidden="true" />
  if (mode === 'dark') return <Moon size={16} strokeWidth={1.8} aria-hidden="true" />
  return <Monitor size={16} strokeWidth={1.8} aria-hidden="true" />
}

export function Toolbar(): JSX.Element {
  const root = useGraphStore((state) => state.root)
  const primary = useGraphStore((state) => state.primary)
  const chooseFolder = useGraphStore((state) => state.chooseFolder)
  const busy = useGraphStore((state) => state.busy)
  const sidebarOpen = useGraphStore((state) => state.sidebarOpen)
  const toggleSidebar = useGraphStore((state) => state.toggleSidebar)
  const inspectorOpen = useGraphStore((state) => state.inspectorOpen)
  const toggleInspector = useGraphStore((state) => state.toggleInspector)
  const theme = useGraphStore((state) => state.theme)
  const systemDark = useGraphStore((state) => state.systemDark)
  const setTheme = useGraphStore((state) => state.setTheme)
  const requestFit = useGraphStore((state) => state.requestFit)
  const foldDeep = useGraphStore((state) => state.foldDeep)
  const search = useGraphStore((state) => state.search)
  const setSearch = useGraphStore((state) => state.setSearch)
  const cycleSearch = useGraphStore((state) => state.cycleSearch)
  const nodes = useGraphStore((state) => state.nodes)
  const showFiles = useGraphStore((state) => state.showFiles)
  const showHidden = useGraphStore((state) => state.showHidden)
  const animations = useGraphStore((state) => state.animations)
  const setSetting = useGraphStore((state) => state.setSetting)
  const selectionSize = useGraphStore((state) => state.selection.size)
  const confirmTrash = useGraphStore((state) => state.confirmTrash)
  const beginNewFolder = useGraphStore((state) => state.beginNewFolder)

  const undoStack = useOperationStore((state) => state.undoStack)
  const redoStack = useOperationStore((state) => state.redoStack)
  const lastBatchTrashOnly = useOperationStore((state) => state.lastBatchTrashOnly)
  const undoLast = useOperationStore((state) => state.undoLast)
  const redoLast = useOperationStore((state) => state.redoLast)
  const moveSelectionTo = useOperationStore((state) => state.moveSelectionTo)
  const phase = useOperationStore((state) => state.phase)

  const [optionsOpen, setOptionsOpen] = useState(false)
  const searchRef = useRef<HTMLInputElement>(null)

  const matches = useMemo(() => findMatches(nodes, search), [nodes, search])
  const matchIndex = matches.findIndex((node) => node.path === primary)

  const isMac = window.branch.platform === 'darwin'
  const shortcut = (key: string, modifiers: { shift?: boolean; alt?: boolean } = {}): string => {
    const prefix = isMac ? '⌘' : 'Ctrl+'
    const shift = modifiers.shift === true ? (isMac ? '⇧' : 'Shift+') : ''
    const alt = modifiers.alt === true ? (isMac ? '⌥' : 'Alt+') : ''
    return `${prefix}${shift}${alt}${key}`
  }

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      const modifier = event.metaKey || event.ctrlKey
      if (modifier && event.key.toLowerCase() === 'f') {
        event.preventDefault()
        searchRef.current?.focus()
        searchRef.current?.select()
      }
      if (modifier && event.key === '0') {
        event.preventDefault()
        requestFit()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [requestFit])

  return (
    <header className={`toolbar${isMac ? ' toolbar--mac' : ''}`} role="toolbar" aria-label="Main toolbar">
      <div className="toolbar__cluster toolbar__cluster--left">
        <IconButton
          icon={PanelLeft}
          label={sidebarOpen ? 'Hide sidebar' : 'Show sidebar'}
          active={sidebarOpen}
          onClick={toggleSidebar}
        />
        <span className="toolbar__divider" aria-hidden="true" />
        {root === null ? (
          <span className="toolbar__app-name">FoldGraph</span>
        ) : (
          <Breadcrumbs rootPath={root.path} rootName={root.name} primaryPath={primary} />
        )}
      </div>

      <div className="toolbar__cluster toolbar__cluster--right">
        <button type="button" className="button button--toolbar" onClick={() => void chooseFolder()} disabled={busy}>
          <FolderOpen size={15} strokeWidth={1.8} aria-hidden="true" />
          <span>Open Directory</span>
        </button>

        <div className="toolbar__group" role="group" aria-label="History">
          <IconButton
            icon={Undo2}
            label={`Undo (${shortcut('Z')})`}
            onClick={() => void undoLast()}
            disabled={(undoStack.length === 0 && !lastBatchTrashOnly) || phase !== 'idle'}
          />
          <IconButton
            icon={Redo2}
            label={`Redo (${shortcut('Z', { shift: true })})`}
            onClick={() => void redoLast()}
            disabled={redoStack.length === 0 || phase !== 'idle'}
          />
        </div>

        {phase !== 'idle' && (
          <span className="toolbar__status" role="status" aria-live="polite">
            {phase === 'undoing'
              ? 'Undoing…'
              : phase === 'redoing'
                ? 'Redoing…'
                : phase === 'planning'
                  ? 'Planning…'
                  : 'Applying…'}
          </span>
        )}

        <IconButton
          icon={FolderPlus}
          label={`New Folder (${shortcut('N', { shift: true })})`}
          onClick={() => beginNewFolder()}
          disabled={root === null || phase !== 'idle'}
        />

        <IconButton
          icon={FolderInput}
          label={`Move selection to… (${shortcut('M', { shift: true })})`}
          onClick={() => void moveSelectionTo()}
          disabled={selectionSize === 0 || root === null || phase !== 'idle'}
        />

        <div className="toolbar__group" role="group" aria-label="Graph layout">
          <IconButton icon={Network} label="Fit graph to window" onClick={requestFit} disabled={root === null} />
          <IconButton
            icon={FoldVertical}
            label="Collapse deep branches"
            onClick={() => {
              foldDeep()
            }}
            disabled={root === null}
          />
        </div>

        <div className="searchbar" role="search">
          <Search className="searchbar__icon" size={14} strokeWidth={1.8} aria-hidden="true" />
          <input
            ref={searchRef}
            type="search"
            className="searchbar__input"
            placeholder="Search files"
            aria-label="Search files and folders"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault()
                cycleSearch(event.shiftKey ? -1 : 1)
              }
              if (event.key === 'Escape') {
                setSearch('')
                event.currentTarget.blur()
              }
            }}
          />
          {search.length > 0 && (
            <span className="searchbar__count" aria-live="polite">
              {matches.length === 0 ? '0 of 0' : `${matchIndex < 0 ? 1 : matchIndex + 1} of ${matches.length}`}
            </span>
          )}
        </div>

        <button
          type="button"
          className="button button--toolbar button--ghost"
          title="Available with agent planning"
          aria-label="Organize (available with agent planning)"
          disabled
        >
          <Sparkles size={15} strokeWidth={1.8} aria-hidden="true" />
          <span>Organize</span>
        </button>

        <span className="toolbar__divider" aria-hidden="true" />

        <div className="toolbar__group">
          <button
            type="button"
            className="icon-button"
            aria-label={`Appearance: ${theme}`}
            title={`Appearance: ${theme}`}
            onClick={() => setTheme(nextTheme(theme, systemDark))}
          >
            <ThemeGlyph mode={theme} />
          </button>
          <IconButton
            icon={PanelRight}
            label={inspectorOpen ? 'Hide inspector' : 'Show inspector'}
            active={inspectorOpen}
            onClick={toggleInspector}
          />
          <div className="toolbar__popover-anchor">
            <IconButton
              icon={SlidersHorizontal}
              label="View options"
              active={optionsOpen}
              onClick={() => setOptionsOpen((open) => !open)}
            />
            {optionsOpen && (
              <div className="popover" role="dialog" aria-label="View options">
                <div className="popover__header">
                  <span>View options</span>
                  <IconButton icon={X} label="Close view options" iconSize={13} onClick={() => setOptionsOpen(false)} />
                </div>
                <label className="popover__check">
                  <input
                    type="checkbox"
                    checked={showFiles}
                    onChange={(event) => setSetting({ showFiles: event.target.checked })}
                  />
                  Show files
                </label>
                <label className="popover__check">
                  <input
                    type="checkbox"
                    checked={showHidden}
                    onChange={(event) => setSetting({ showHidden: event.target.checked })}
                  />
                  Show hidden items
                </label>
                <label className="popover__check">
                  <input
                    type="checkbox"
                    checked={animations}
                    onChange={(event) => setSetting({ animations: event.target.checked })}
                  />
                  Animate layout changes
                </label>
                <label className="popover__check">
                  <input
                    type="checkbox"
                    checked={confirmTrash}
                    onChange={(event) => setSetting({ confirmTrash: event.target.checked })}
                  />
                  Confirm before moving to Trash
                </label>
              </div>
            )}
          </div>
        </div>
      </div>
    </header>
  )
}
