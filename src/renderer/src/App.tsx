import { useEffect, type JSX } from 'react'
import { AlertTriangle } from 'lucide-react'
import { ConflictSheet } from './components/ConflictSheet'
import { GraphCanvas } from './components/GraphCanvas'
import { Inspector } from './components/Inspector'
import { ProgressSheet } from './components/ProgressSheet'
import { Sidebar } from './components/Sidebar'
import { Toast } from './components/Toast'
import { Toolbar } from './components/Toolbar'
import { useGraphStore } from './state/store'
import { useOperationStore } from './state/operations'

export default function App(): JSX.Element {
  const bootstrap = useGraphStore((state) => state.bootstrap)
  const chooseFolder = useGraphStore((state) => state.chooseFolder)
  const setSystemDark = useGraphStore((state) => state.setSystemDark)
  const clearSelection = useGraphStore((state) => state.clearSelection)
  const requestFit = useGraphStore((state) => state.requestFit)
  const sidebarOpen = useGraphStore((state) => state.sidebarOpen)
  const inspectorOpen = useGraphStore((state) => state.inspectorOpen)
  const animations = useGraphStore((state) => state.animations)
  const status = useGraphStore((state) => state.status)
  const error = useGraphStore((state) => state.error)
  const setError = useGraphStore((state) => state.setError)
  const undoLast = useOperationStore((state) => state.undoLast)
  const redoLast = useOperationStore((state) => state.redoLast)
  const moveSelectionTo = useOperationStore((state) => state.moveSelectionTo)

  useEffect(() => {
    void bootstrap()
  }, [bootstrap])

  useEffect(
    () =>
      window.branch.onCommand((command) => {
        if (command === 'open-folder') void chooseFolder()
        if (command === 'fit-graph') requestFit()
        if (command === 'undo') void useOperationStore.getState().undoLast()
        if (command === 'redo') void useOperationStore.getState().redoLast()
      }),
    [chooseFolder, requestFit]
  )

  useEffect(
    () =>
      window.branch.onThemeChange((event) => {
        setSystemDark(event.shouldUseDarkColors)
      }),
    [setSystemDark]
  )

  useEffect(() => {
    document.documentElement.dataset['animations'] = animations ? 'on' : 'off'
  }, [animations])

  useEffect(
    () =>
      window.branch.onOperationProgress((payload) => {
        if (useGraphStore.getState().root?.id !== payload.rootId) return
        useOperationStore.getState().handleProgress(payload.progress)
      }),
    []
  )

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      const target = event.target
      const typing =
        target instanceof HTMLElement &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)

      const operations = useOperationStore.getState()
      const sheetOpen = operations.conflict !== null
      const modifier = event.metaKey || event.ctrlKey
      if (modifier && !typing && !sheetOpen) {
        if (event.key.toLowerCase() === 'z') {
          event.preventDefault()
          if (event.shiftKey) void redoLast()
          else void undoLast()
          return
        }
        if (event.key.toLowerCase() === 'y') {
          event.preventDefault()
          void redoLast()
          return
        }
        if (event.shiftKey && event.key.toLowerCase() === 'm') {
          event.preventDefault()
          void moveSelectionTo()
          return
        }
      }

      if (event.key !== 'Escape' || typing) return
      clearSelection()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [clearSelection, undoLast, redoLast, moveSelectionTo])

  return (
    <div className="app">
      <Toolbar />
      <div className="app__body">
        {sidebarOpen && <Sidebar />}
        <GraphCanvas />
        {inspectorOpen && <Inspector />}
      </div>

      {status === 'welcome' && error !== null && (
        <div className="app__banner" role="alert">
          <AlertTriangle size={14} aria-hidden="true" />
          <span>{error}</span>
          <button type="button" className="app__banner-close" aria-label="Dismiss" onClick={() => setError(null)}>
            Dismiss
          </button>
        </div>
      )}

      <Toast />
      <ConflictSheet />
      <ProgressSheet />
    </div>
  )
}
