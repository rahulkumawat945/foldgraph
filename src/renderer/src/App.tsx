import { useEffect, type JSX } from 'react'
import { AlertTriangle } from 'lucide-react'
import { GraphCanvas } from './components/GraphCanvas'
import { Inspector } from './components/Inspector'
import { Sidebar } from './components/Sidebar'
import { Toast } from './components/Toast'
import { Toolbar } from './components/Toolbar'
import { useGraphStore } from './state/store'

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

  useEffect(() => {
    void bootstrap()
  }, [bootstrap])

  useEffect(
    () =>
      window.branch.onCommand((command) => {
        if (command === 'open-folder') void chooseFolder()
        if (command === 'fit-graph') requestFit()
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

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      const target = event.target
      if (
        target instanceof HTMLElement &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
      ) {
        return
      }
      clearSelection()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [clearSelection])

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
    </div>
  )
}
