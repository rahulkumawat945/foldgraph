import type { ButtonHTMLAttributes, JSX } from 'react'
import type { LucideIcon } from 'lucide-react'

interface IconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> {
  icon: LucideIcon
  label: string
  active?: boolean
  iconSize?: number
}

/** A 26–28 px icon-only control with a real accessible name. */
export function IconButton({
  icon: Icon,
  label,
  active = false,
  iconSize = 15,
  className,
  type = 'button',
  ...rest
}: IconButtonProps): JSX.Element {
  const classes = ['icon-button', active ? 'icon-button--active' : '', className ?? ''].filter(Boolean).join(' ')
  return (
    <button {...rest} type={type} className={classes} aria-label={label} title={label}>
      <Icon size={iconSize} strokeWidth={1.8} aria-hidden="true" />
    </button>
  )
}
