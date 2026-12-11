import { useEffect, useRef, useState, type JSX } from 'react'
import { validateName } from '@shared/name-validation'
import { splitFileExtension } from '../lib/paths'
import type { OperationOutcome } from '../state/operations'

/**
 * Inline rename/new-folder field.
 *
 * Return commits, Escape cancels, blur commits when the name is valid. Invalid
 * names keep the field open with the reason and never reach the engine. The
 * input is sized to the name and the extension is left unselected for files.
 */
export interface RenameFieldProps {
  initialName: string
  kind: 'file' | 'folder'
  /** Preselect just the base name (files) instead of the whole value. */
  selectBaseName?: boolean
  ariaLabel: string
  className?: string
  onCommit(name: string): Promise<OperationOutcome> | OperationOutcome
  onCancel(): void
}

export function RenameField({
  initialName,
  kind,
  selectBaseName = false,
  ariaLabel,
  className,
  onCommit,
  onCancel
}: RenameFieldProps): JSX.Element {
  const [value, setValue] = useState(initialName)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const platform = window.branch.platform

  const validation = validateName(value, { platform })
  const blockingReason = validation.valid ? null : validation.reason
  const warning = validation.valid ? (validation.warnings[0] ?? null) : null
  const reason = error ?? blockingReason ?? warning
  const isError = error !== null || blockingReason !== null

  useEffect(() => {
    const input = inputRef.current
    if (input === null) return
    input.focus()
    if (selectBaseName && kind === 'file') {
      const { base } = splitFileExtension(initialName)
      input.setSelectionRange(0, Math.max(base.length, 0))
    } else {
      input.select()
    }
  }, [initialName, kind, selectBaseName])

  const commit = async (): Promise<void> => {
    if (busy) return
    if (!validation.valid) {
      setError(validation.reason)
      inputRef.current?.focus()
      return
    }
    setBusy(true)
    setError(null)
    const outcome = await onCommit(value)
    if (!outcome.ok) {
      setBusy(false)
      setError(outcome.message ?? 'The name could not be used.')
      window.setTimeout(() => inputRef.current?.focus(), 0)
    }
  }

  const cancel = (): void => {
    if (busy) return
    onCancel()
  }

  return (
    <span className={`rename-field${className !== undefined ? ` ${className}` : ''}`}>
      <input
        ref={inputRef}
        className={`rename-field__input${isError ? ' rename-field__input--invalid' : ''}`}
        type="text"
        value={value}
        aria-label={ariaLabel}
        aria-invalid={isError}
        aria-describedby={reason !== null ? 'rename-reason' : undefined}
        spellCheck={false}
        autoComplete="off"
        style={{ width: `${Math.min(28, Math.max(6, value.length + 1))}ch` }}
        onChange={(event) => {
          setValue(event.target.value)
          setError(null)
        }}
        onKeyDown={(event) => {
          event.stopPropagation()
          if (event.key === 'Enter' || event.code === 'NumpadEnter') {
            event.preventDefault()
            void commit()
          } else if (event.key === 'Escape') {
            event.preventDefault()
            cancel()
          }
        }}
        onBlur={() => {
          if (busy) return
          if (!validation.valid) cancel()
          else void commit()
        }}
      />
      {reason !== null && (
        <span
          id="rename-reason"
          className={`rename-field__reason${isError ? ' rename-field__reason--error' : ''}`}
          role={isError ? 'alert' : 'status'}
        >
          {reason}
        </span>
      )}
    </span>
  )
}
