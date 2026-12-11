import { useEffect, type JSX } from 'react'
import { useGraphStore } from '../state/store'
import { useOperationStore } from '../state/operations'

export function Toast(): JSX.Element | null {
  const toast = useGraphStore((state) => state.toast)
  const dismissToast = useGraphStore((state) => state.dismissToast)
  const undoLast = useOperationStore((state) => state.undoLast)
  const progress = useOperationStore((state) => state.progress)

  useEffect(() => {
    if (toast === null) return
    const timeout = toast.actions === undefined ? 4_000 : 6_000
    const timer = window.setTimeout(() => dismissToast(toast.token), timeout)
    return () => window.clearTimeout(timer)
  }, [toast, dismissToast])

  if (toast === null) return null

  const runAction = (kind: string): void => {
    dismissToast(toast.token)
    if (kind === 'undo') {
      void undoLast()
    } else if (kind === 'review' && progress !== null) {
      useOperationStore.setState({ progress: { ...progress, visible: true } })
    } else if (kind === 'open-trash') {
      void window.branch.openTrash()
    } else if (kind === 'reveal-trash') {
      void window.branch.revealTrash()
    }
  }

  return (
    <div className="toast" role="status">
      <span className="toast__message">{toast.message}</span>
      {toast.actions !== undefined && (
        <span className="toast__actions">
          {toast.actions.map((action) => (
            <button
              key={action.kind}
              type="button"
              className="toast__action"
              onClick={() => runAction(action.kind)}
            >
              {action.label}
            </button>
          ))}
        </span>
      )}
    </div>
  )
}
