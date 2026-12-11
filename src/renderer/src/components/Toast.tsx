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
    const timeout = toast.action === undefined ? 4_000 : 6_000
    const timer = window.setTimeout(() => dismissToast(toast.token), timeout)
    return () => window.clearTimeout(timer)
  }, [toast, dismissToast])

  if (toast === null) return null

  const runAction = (): void => {
    dismissToast(toast.token)
    if (toast.action?.kind === 'undo') {
      void undoLast()
    } else if (toast.action?.kind === 'review' && progress !== null) {
      useOperationStore.setState({ progress: { ...progress, visible: true } })
    }
  }

  return (
    <div className="toast" role="status">
      <span className="toast__message">{toast.message}</span>
      {toast.action !== undefined && (
        <button type="button" className="toast__action" onClick={runAction}>
          {toast.action.label}
        </button>
      )}
    </div>
  )
}
