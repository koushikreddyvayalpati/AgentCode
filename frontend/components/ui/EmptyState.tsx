import { ReactNode } from 'react'

/**
 * EmptyState — what a list, search, or table renders when it has no data.
 *
 * The "what to render when there's nothing" path is where amateur products
 * get exposed: blank screens, broken layouts, no path forward. EmptyState
 * gives the user a centred icon, a one-line heading, a one-line explanation,
 * and an optional CTA to do *something*.
 *
 * Compose with any lucide icon:
 *   <EmptyState
 *     icon={<Inbox />}
 *     title="No submissions yet"
 *     description="Solve your first problem to see it appear here."
 *     action={<Button>Browse problems</Button>}
 *   />
 */

interface Props {
  icon?: ReactNode
  title: string
  description?: string
  action?: ReactNode
  className?: string
}

export function EmptyState({ icon, title, description, action, className = '' }: Props) {
  return (
    <div
      role="status"
      // aria-live ensures screen readers announce the empty state when it
      // appears (e.g. after a filter clears the list).
      aria-live="polite"
      className={`empty-state ${className}`}
    >
      {icon && (
        <span
          aria-hidden="true"
          className="flex items-center justify-center w-12 h-12 rounded-full bg-[var(--surface-2)] text-[var(--text-3)] [&>svg]:w-6 [&>svg]:h-6"
        >
          {icon}
        </span>
      )}
      <h3>{title}</h3>
      {description && <p>{description}</p>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  )
}
