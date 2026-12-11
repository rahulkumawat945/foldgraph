import { useEffect, useMemo, useRef, useState, type JSX } from 'react'
import { AlertTriangle, ArrowRight, ShieldAlert, X } from 'lucide-react'
import type { PlannedStep } from '@shared/types'
import { canReplaceStep, blockingSteps, type ConflictChoice } from '../lib/operations'
import { baseName, dirName } from '../lib/paths'
import { useGraphStore } from '../state/store'
import { useOperationStore } from '../state/operations'

const CHOICE_LABEL: Record<ConflictChoice, string> = {
  'keep-both': 'Keep Both',
  replace: 'Replace',
  skip: 'Skip'
}

function conflictType(step: PlannedStep): string {
  if (step.conflict === 'invalid-name') return 'Invalid name'
  return 'Already exists'
}

function destinationLabel(step: PlannedStep, platform: string): string {
  if (step.destination === null) return '—'
  return `${baseName(dirName(step.destination, platform), platform)}/${baseName(step.destination, platform)}`
}

export function ConflictSheet(): JSX.Element | null {
  const plan = useOperationStore((state) => state.conflict)
  const conflictError = useOperationStore((state) => state.conflictError)
  const resolveConflicts = useOperationStore((state) => state.resolveConflicts)
  const dismissConflicts = useOperationStore((state) => state.dismissConflicts)
  const phase = useOperationStore((state) => state.phase)
  const nodes = useGraphStore((state) => state.nodes)

  const panelRef = useRef<HTMLDivElement>(null)
  const [choices, setChoices] = useState<Record<string, ConflictChoice>>({})
  const [replaceConfirmed, setReplaceConfirmed] = useState<Set<string>>(new Set())

  const platform = window.branch.platform
  const steps = useMemo(() => (plan === null ? [] : blockingSteps(plan)), [plan])
  const crossVolume =
    plan === null ? [] : plan.steps.filter((step) => step.conflict === 'cross-volume')

  useEffect(() => {
    if (plan === null) return
    const next: Record<string, ConflictChoice> = {}
    for (const step of blockingSteps(plan)) {
      next[step.source] = step.conflict === 'exists' ? 'keep-both' : 'skip'
    }
    setChoices(next)
    setReplaceConfirmed(new Set())
    panelRef.current?.focus()
  }, [plan])

  useEffect(() => {
    if (plan === null) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && phase === 'idle') {
        event.preventDefault()
        dismissConflicts()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [plan, phase, dismissConflicts])

  if (plan === null) return null

  const blockingReplace = steps.some(
    (step) => choices[step.source] === 'replace' && !replaceConfirmed.has(step.source)
  )

  const choose = (step: PlannedStep, choice: ConflictChoice): void => {
    setChoices((current) => ({ ...current, [step.source]: choice }))
    if (choice !== 'replace') {
      setReplaceConfirmed((current) => {
        const next = new Set(current)
        next.delete(step.source)
        return next
      })
    }
  }

  const applyAllChoice = (choice: ConflictChoice): void => {
    const next: Record<string, ConflictChoice> = {}
    for (const other of steps) next[other.source] = choice
    setChoices(next)
    if (choice !== 'replace') setReplaceConfirmed(new Set())
  }

  const allShareChoice = (choice: ConflictChoice): boolean => {
    return steps.every((other) => choices[other.source] === choice)
  }

  const submit = (): void => {
    if (blockingReplace) return
    const resolutions = steps.map((step) => ({
      source: step.source,
      choice: choices[step.source] ?? 'keep-both'
    }))
    void resolveConflicts(resolutions)
  }

  return (
    <div className="sheet-backdrop" role="presentation">
      <div
        ref={panelRef}
        className="sheet conflict-sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="conflict-title"
        tabIndex={-1}
      >
        <header className="sheet__header">
          <span className="sheet__icon sheet__icon--warning" aria-hidden="true">
            <AlertTriangle size={16} />
          </span>
          <div className="sheet__titles">
            <h2 id="conflict-title" className="sheet__title">
              {steps.length} {steps.length === 1 ? 'conflict' : 'conflicts'}
            </h2>
            <p className="sheet__subtitle">Choose what happens to each item before applying.</p>
          </div>
          <button
            type="button"
            className="sheet__close"
            aria-label="Close conflict sheet"
            onClick={() => dismissConflicts()}
            disabled={phase !== 'idle'}
          >
            <X size={15} aria-hidden="true" />
          </button>
        </header>

        <div className="conflict-list">
          {steps.map((step) => {
            const choice = choices[step.source] ?? 'keep-both'
            const replaceAllowed = canReplaceStep(step, nodes)
            const isReplace = choice === 'replace'
            return (
              <section key={step.source} className="conflict-row" aria-label={`Conflict for ${baseName(step.source, platform)}`}>
                <div className="conflict-row__paths">
                  <span className="conflict-row__source" title={step.source}>
                    {baseName(step.source, platform)}
                  </span>
                  <ArrowRight size={12} aria-hidden="true" />
                  <span className="conflict-row__destination" title={step.destination ?? undefined}>
                    {destinationLabel(step, platform)}
                  </span>
                  <span className="conflict-row__badge">{conflictType(step)}</span>
                </div>
                {step.warning !== undefined && <p className="conflict-row__warning">{step.warning}</p>}

                <div className="conflict-row__choices" role="radiogroup" aria-label={`Action for ${baseName(step.source, platform)}`}>
                  <label className="conflict-choice">
                    <input
                      type="radio"
                      name={`conflict-${step.source}`}
                      checked={choice === 'keep-both'}
                      disabled={step.conflict !== 'exists'}
                      onChange={() => choose(step, 'keep-both')}
                    />
                    <span>Keep Both</span>
                    <span className="conflict-choice__hint">
                      {step.conflict === 'exists' ? 'keeps both copies' : 'unavailable'}
                    </span>
                  </label>

                  <label className="conflict-choice" title={replaceAllowed ? undefined : 'Only files and empty folders can be replaced.'}>
                    <input
                      type="radio"
                      name={`conflict-${step.source}`}
                      checked={isReplace}
                      disabled={!replaceAllowed}
                      onChange={() => choose(step, 'replace')}
                    />
                    <span>Replace</span>
                    <span className="conflict-choice__hint">deletes the existing item</span>
                  </label>

                  <label className="conflict-choice">
                    <input
                      type="radio"
                      name={`conflict-${step.source}`}
                      checked={choice === 'skip'}
                      onChange={() => choose(step, 'skip')}
                    />
                    <span>Skip</span>
                  </label>
                </div>

                {isReplace && (
                  <label className="conflict-row__confirm">
                    <input
                      type="checkbox"
                      checked={replaceConfirmed.has(step.source)}
                      onChange={(event) => {
                        setReplaceConfirmed((current) => {
                          const next = new Set(current)
                          if (event.target.checked) next.add(step.source)
                          else next.delete(step.source)
                          return next
                        })
                      }}
                    />
                    <ShieldAlert size={12} aria-hidden="true" />
                    I understand the existing item will be deleted
                  </label>
                )}

                <div className="conflict-row__apply-all" role="group" aria-label="Apply a choice to all conflicts">
                  <span className="conflict-row__apply-all-label">Apply to all:</span>
                  {(Object.keys(CHOICE_LABEL) as ConflictChoice[]).map((option) => (
                    <label key={option} className="conflict-row__apply-option">
                      <input
                        type="checkbox"
                        checked={allShareChoice(option)}
                        onChange={() => applyAllChoice(option)}
                      />
                      {CHOICE_LABEL[option]}
                    </label>
                  ))}
                </div>
              </section>
            )
          })}
        </div>

        {crossVolume.length > 0 && (
          <p className="conflict-note">
            {crossVolume.length === 1 ? 'One move crosses' : `${crossVolume.length} moves cross`} volumes and will
            copy to the new volume, then remove the original.
          </p>
        )}

        {conflictError !== null && (
          <p className="sheet__error" role="alert">
            {conflictError}
          </p>
        )}

        <footer className="sheet__footer">
          <button type="button" className="button" onClick={() => dismissConflicts()} disabled={phase !== 'idle'}>
            Cancel
          </button>
          <button
            type="button"
            className="button button--primary"
            onClick={submit}
            disabled={phase !== 'idle' || blockingReplace}
            title={blockingReplace ? 'Confirm each Replace choice first' : undefined}
          >
            {phase === 'planning' ? 'Preparing…' : 'Apply changes'}
          </button>
        </footer>
      </div>
    </div>
  )
}
