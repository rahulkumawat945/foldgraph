import type { JSX } from 'react'
import { AlertTriangle, Check, Circle, Loader2, Minus, OctagonX, X } from 'lucide-react'
import { baseName } from '../lib/paths'
import { useOperationStore } from '../state/operations'

function StatusIcon({ status }: { status: string }): JSX.Element {
  if (status === 'done') return <Check size={13} className="progress-row__ok" aria-hidden="true" />
  if (status === 'failed') return <AlertTriangle size={13} className="progress-row__fail" aria-hidden="true" />
  if (status === 'skipped') return <Minus size={13} aria-hidden="true" />
  if (status === 'running') return <Loader2 size={13} className="spin" aria-hidden="true" />
  return <Circle size={9} aria-hidden="true" />
}

export function ProgressSheet(): JSX.Element | null {
  const progress = useOperationStore((state) => state.progress)
  const stopBatch = useOperationStore((state) => state.stopBatch)
  const dismissProgress = useOperationStore((state) => state.dismissProgress)

  if (progress === null || !progress.visible) return null

  const done = progress.items.filter((item) => item.status === 'done').length
  const failed = progress.items.filter((item) => item.status === 'failed').length
  const skipped = progress.items.filter((item) => item.status === 'skipped').length
  const current = progress.items[progress.currentIndex]

  const copyError = (message: string): void => {
    void window.branch.copyText(message)
  }

  return (
    <div className="progress-dock">
      <div className="sheet progress-sheet" role="dialog" aria-labelledby="progress-title">
        <header className="sheet__header">
          <span className={`sheet__icon${failed > 0 ? ' sheet__icon--warning' : ''}`} aria-hidden="true">
            {progress.finished ? (
              failed > 0 ? <OctagonX size={16} /> : <Check size={16} />
            ) : (
              <Loader2 size={16} className="spin" />
            )}
          </span>
          <div className="sheet__titles">
            <h2 id="progress-title" className="sheet__title">
              {progress.title}
            </h2>
            <p className="sheet__subtitle" aria-live="polite">
              {done} of {progress.total} done
              {failed > 0 ? ` · ${failed} failed` : ''}
              {skipped > 0 ? ` · ${skipped} skipped` : ''}
            </p>
          </div>
          {progress.finished && (
            <button
              type="button"
              className="sheet__close"
              aria-label="Close progress sheet"
              onClick={dismissProgress}
            >
              <X size={15} aria-hidden="true" />
            </button>
          )}
        </header>

        {!progress.finished && current !== undefined && (
          <p className="progress-sheet__current" role="status">
            {current.step.operation.op === 'mkdir' ? 'Creating' : 'Working on'}{' '}
            <code>{baseName(current.step.source, window.branch.platform)}</code>
          </p>
        )}

        <ul className="progress-list">
          {progress.items.map((item, index) => (
            <li key={`${item.step.source}:${index}`} className={`progress-row progress-row--${item.status}`}>
              <StatusIcon status={item.status} />
              <span className="progress-row__name" title={item.step.source}>
                {baseName(item.step.source, window.branch.platform)}
              </span>
              <span className="progress-row__status">
                {item.status === 'pending'
                  ? 'Waiting'
                  : item.status === 'running'
                    ? 'Working…'
                    : item.status === 'done'
                      ? 'Done'
                      : item.status === 'skipped'
                        ? 'Skipped'
                        : 'Failed'}
              </span>
              {item.error !== undefined && (
                <span className="progress-row__error">
                  <code>{item.error.code}</code>
                  <span>{item.error.message}</span>
                  {item.error.path !== undefined && (
                    <code className="progress-row__path" title={item.error.path}>
                      {item.error.path}
                    </code>
                  )}
                  <button
                    type="button"
                    className="progress-row__copy"
                    onClick={() =>
                      copyError(`${item.error?.code ?? 'ERROR'}: ${item.error?.message ?? ''} — ${item.error?.path ?? item.step.source}`)
                    }
                  >
                    Copy error
                  </button>
                </span>
              )}
            </li>
          ))}
        </ul>

        {progress.finished && failed === 0 && skipped === 0 && (
          <p className="progress-sheet__done">All changes completed.</p>
        )}
        {progress.finished && skipped > 0 && (
          <p className="progress-sheet__note">
            The batch stopped after the current item. Completed items can be undone together.
          </p>
        )}

        <footer className="sheet__footer">
          {!progress.finished && (
            <button
              type="button"
              className="button"
              onClick={stopBatch}
              disabled={!progress.canCancel || progress.stopRequested}
            >
              {progress.stopRequested ? 'Stopping after this item…' : 'Stop after current item'}
            </button>
          )}
          {progress.finished && (
            <button type="button" className="button button--primary" onClick={dismissProgress}>
              Close
            </button>
          )}
        </footer>
      </div>
    </div>
  )
}
