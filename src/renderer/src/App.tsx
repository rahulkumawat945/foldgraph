import { useCallback, useEffect, useState, type JSX } from 'react'
import type { RecentRoot, RootInfo } from '@shared/types'

function describeFailure(cause: unknown): string {
  return cause instanceof Error ? cause.message : 'Something went wrong.'
}

export default function App(): JSX.Element {
  const [root, setRoot] = useState<RootInfo | null>(null)
  const [recents, setRecents] = useState<RecentRoot[]>([])
  const [unavailablePath, setUnavailablePath] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const refreshRecents = useCallback(async () => {
    const result = await window.branch.recents()
    if (result.ok) setRecents(result.value)
  }, [])

  const adoptRoot = useCallback(
    async (nextRoot: RootInfo) => {
      setRoot(nextRoot)
      setUnavailablePath(null)
      await refreshRecents()
    },
    [refreshRecents]
  )

  const openPath = useCallback(
    async (folderPath: string) => {
      setBusy(true)
      setError(null)
      try {
        const result = await window.branch.openRoot(folderPath)
        if (result.ok) await adoptRoot(result.value)
        else setError(result.error.message)
      } catch (cause) {
        setError(describeFailure(cause))
      } finally {
        setBusy(false)
      }
    },
    [adoptRoot]
  )

  const chooseFolder = useCallback(async () => {
    setBusy(true)
    setError(null)
    try {
      const result = await window.branch.pickFolder()
      if (!result.ok) {
        setError(result.error.message)
        return
      }
      if (result.value !== null) await adoptRoot(result.value)
    } catch (cause) {
      setError(describeFailure(cause))
    } finally {
      setBusy(false)
    }
  }, [adoptRoot])

  const clearRecents = useCallback(async () => {
    setBusy(true)
    setError(null)
    try {
      const result = await window.branch.clearRecents()
      if (result.ok) {
        setRecents([])
        setUnavailablePath(null)
      } else {
        setError(result.error.message)
      }
    } catch (cause) {
      setError(describeFailure(cause))
    } finally {
      setBusy(false)
    }
  }, [])

  useEffect(() => {
    let cancelled = false

    window.branch
      .startup()
      .then((result) => {
        if (cancelled) return
        if (!result.ok) {
          setError(result.error.message)
          return
        }
        setRecents(result.value.recents)
        setUnavailablePath(result.value.lastRootUnavailablePath)
        setRoot(result.value.lastRoot)
      })
      .catch((cause: unknown) => {
        if (!cancelled) setError(describeFailure(cause))
      })

    return () => {
      cancelled = true
    }
  }, [])

  useEffect(
    () =>
      window.branch.onCommand((command) => {
        if (command === 'open-folder') void chooseFolder()
      }),
    [chooseFolder]
  )

  return (
    <main className="app">
      <header className="app__header">
        <div>
          <p className="app__eyebrow">FoldGraph</p>
          <h1>{root === null ? 'Welcome' : root.name}</h1>
        </div>
        <button type="button" className="button button--primary" onClick={chooseFolder} disabled={busy}>
          {root === null ? 'Open Folder…' : 'Open another folder…'}
        </button>
      </header>

      {error !== null && (
        <div className="banner banner--error" role="alert">
          {error}
        </div>
      )}

      {unavailablePath !== null && (
        <div className="banner banner--note" role="status">
          The last folder is unavailable: <code>{unavailablePath}</code>. Choose another folder to continue.
        </div>
      )}

      {root === null ? (
        <section className="panel" aria-labelledby="welcome-heading">
          <h2 id="welcome-heading">Open a folder to begin</h2>
          <p className="hint">FoldGraph reads directories locally. Nothing leaves this computer.</p>

          {recents.length > 0 && (
            <div className="recents">
              <div className="recents__header">
                <h3>Recent folders</h3>
                <button type="button" className="link-button" onClick={clearRecents} disabled={busy}>
                  Clear recents
                </button>
              </div>
              <ul>
                {recents.map((recent) => (
                  <li key={recent.path}>
                    <button
                      type="button"
                      className="recent"
                      onClick={() => void openPath(recent.path)}
                      disabled={busy}
                    >
                      <span className="recent__name">{recent.name}</span>
                      <span className="recent__path">{recent.path}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>
      ) : (
        <section className="panel" aria-labelledby="current-root-heading">
          <h2 id="current-root-heading">Current root</h2>
          <p className="root-name">{root.name}</p>
          <p className="root-path">
            <code>{root.path}</code>
          </p>
          <p className="hint">
            The graph canvas arrives in a later milestone. This shell proves the secure IPC bridge, the root registry,
            and the recents store.
          </p>
        </section>
      )}

      <footer className="app__footer">
        <span>Secure shell</span>
        <span>window.branch is the only bridge</span>
      </footer>
    </main>
  )
}
