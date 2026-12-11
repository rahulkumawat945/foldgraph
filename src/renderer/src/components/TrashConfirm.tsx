import { useEffect, useRef, type JSX } from 'react'
import { Trash2, X } from 'lucide-react'
import { baseName } from '../lib/paths'
import { useOperationStore } from '../state/operations'

/**
 * Confirmation for moving one or more items to the OS Trash. Folders and
 * multi-selections always pass through here; a single file may skip it when
 * the `confirmTrash` setting is off.
 */
export function TrashConfirm(): JSX.Element | null {
  const prompt = useOperationStore((state) => state.trashPrompt)
  const confirmTrash = useOperationStore((state) => state.confirmTrash)
  const cancelTrash = useOperationStore((state) => state.cancelTrash)
  const phase = useOperationStore((state) => state.phase)
  const cancelRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (prompt !== null) cancelRef.current?.focus()
  }, [prompt])

  useEffect(() => {
    if (prompt === null) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && phase === 'idle') {
        event.preventDefault()
        cancelTrash()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [prompt, phase, cancelTrash])

  if (prompt === null) return null

  const platform = window.branch.platform
  const count = prompt.items.length
  const folders = prompt.items.filter((item) => item.kind === 'folder').length

  return (
    <div className="sheet-backdrop" role="presentation">
      <div
        className="sheet trash-sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="trash-title"
        aria-describedby="trash-description"
      >
        <header className="sheet__header">
          <span className="sheet__icon sheet__icon--warning" aria-hidden="true">
            <Trash2 size={16} />
          </span>
          <div className="sheet__titles">
            <h2 id="trash-title" className="sheet__title">
              Move {count === 1 ? baseName(prompt.paths[0], platform) : `${count} items`} to Trash?
            </h2>
            <p className="sheet__subtitle">
              {folders > 0
                ? `${folders} ${folders === 1 ? 'folder' : 'folders'} with everything inside will be moved.`
                : 'The selected items will be moved.'}
            </p>
          </div>
          <button
            type="button"
            className="sheet__close"
            aria-label="Close trash confirmation"
            onClick={() => cancelTrash()}
            disabled={phase !== 'idle'}
          >
            <X size={15} aria-hidden="true" />
          </button>
        </header>

        <ul className="trash-sheet__list">
          {prompt.items.slice(0, 8).map((item) => (
            <li key={item.path} className="trash-sheet__item">
              <span className="trash-sheet__name">{item.name}</span>
              <span className="trash-sheet__kind">{item.kind === 'folder' ? 'Folder' : 'File'}</span>
            </li>
          ))}
          {count > 8 && <li className="trash-sheet__item trash-sheet__more">and {count - 8} more…</li>}
        </ul>

        <p id="trash-description" className="trash-sheet__warning">
          Items go to Trash and can be recovered from Finder/Explorer. This cannot be undone here.
        </p>

        <footer className="sheet__footer">
          <button
            ref={cancelRef}
            type="button"
            className="button"
            onClick={() => cancelTrash()}
            disabled={phase !== 'idle'}
          >
            Cancel
          </button>
          <button
            type="button"
            className="button button--danger"
            onClick={() => void confirmTrash()}
            disabled={phase !== 'idle'}
          >
            {phase === 'planning' ? 'Preparing…' : 'Move to Trash'}
          </button>
        </footer>
      </div>
    </div>
  )
}
