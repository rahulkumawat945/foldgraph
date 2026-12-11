import type { JSX } from 'react'
import type { LucideIcon } from 'lucide-react'

interface EmptyStateProps {
  icon: LucideIcon
  title: string
  description?: string
  action?: { label: string; onClick: () => void }
  compact?: boolean
}

export function EmptyState({ icon: Icon, title, description, action, compact = false }: EmptyStateProps): JSX.Element {
  return (
    <div className={compact ? 'empty-state empty-state--compact' : 'empty-state'}>
      <span className="empty-state__icon" aria-hidden="true">
        <Icon size={compact ? 20 : 34} strokeWidth={1.5} />
      </span>
      <p className="empty-state__title">{title}</p>
      {description !== undefined && <p className="empty-state__description">{description}</p>}
      {action !== undefined && (
        <button type="button" className="button button--primary" onClick={action.onClick}>
          {action.label}
        </button>
      )}
    </div>
  )
}
