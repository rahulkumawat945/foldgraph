import { useEffect, type JSX } from 'react'
import { useGraphStore } from '../state/store'

export function Toast(): JSX.Element | null {
  const toast = useGraphStore((state) => state.toast)
  const dismissToast = useGraphStore((state) => state.dismissToast)

  useEffect(() => {
    if (toast === null) return
    const timer = window.setTimeout(() => dismissToast(toast.token), 4_000)
    return () => window.clearTimeout(timer)
  }, [toast, dismissToast])

  if (toast === null) return null
  return (
    <div className="toast" role="status">
      {toast.message}
    </div>
  )
}
