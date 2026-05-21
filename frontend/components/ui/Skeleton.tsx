/**
 * Skeleton — shape-matching loading placeholder.
 *
 * Renders an `aria-hidden` block that pulses while data is in flight.
 * Always pair with `aria-busy="true"` on the parent so assistive tech
 * announces a single loading state instead of every skeleton individually.
 *
 * Use:
 *   <div aria-busy>
 *     <Skeleton className="h-6 w-40 mb-3" />
 *     <Skeleton lines={4} />
 *   </div>
 */

interface Props {
  className?: string
  /** When set, renders N stacked lines (use for paragraph placeholders). */
  lines?: number
  /** Round to a circle (avatar placeholder). */
  circle?: boolean
}

export function Skeleton({ className = '', lines, circle }: Props) {
  if (lines && lines > 1) {
    return (
      <div className="space-y-2">
        {Array.from({ length: lines }).map((_, i) => (
          <div
            key={i}
            // Last line is shorter to mimic real prose ragged edge.
            className={`skeleton h-3 ${i === lines - 1 ? 'w-2/3' : 'w-full'}`}
            aria-hidden="true"
          />
        ))}
      </div>
    )
  }
  return (
    <div
      aria-hidden="true"
      className={`skeleton ${circle ? 'rounded-full' : ''} ${className}`}
    />
  )
}
