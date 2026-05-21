'use client'

/**
 * Global error boundary — catches any uncaught error in the React tree.
 *
 * Next.js requires this file to be a client component. The `reset` callback
 * re-renders the segment, which is the cheapest recovery path before asking
 * the user to reload.
 *
 * We also forward the error to Sentry (when wired). The Sentry SDK is
 * conditionally loaded — if NEXT_PUBLIC_SENTRY_DSN is unset (e.g., local dev),
 * the captureException call is a no-op via the dynamic require pattern in
 * lib/sentry.ts.
 */

import { useEffect } from 'react'
import Link from 'next/link'
import { captureError } from '@/lib/sentry'

interface Props {
  error: Error & { digest?: string }
  reset: () => void
}

export default function GlobalError({ error, reset }: Props) {
  useEffect(() => {
    // Forward to Sentry (no-op if DSN unset). The `digest` is Next's stable
    // hash per build — useful for correlating with server logs.
    captureError(error, { digest: error.digest })
  }, [error])

  return (
    <div className="min-h-screen flex items-center justify-center px-6 bg-[var(--surface)]">
      <div role="alert" className="text-center max-w-md">
        <p className="text-xs font-mono uppercase tracking-widest text-[var(--red)] mb-3">Error</p>
        <h1 className="text-3xl md:text-4xl font-semibold tracking-tight mb-3">Something went wrong</h1>
        <p className="text-base text-[var(--text-2)] mb-2">
          An unexpected error occurred. The team has been notified.
        </p>
        {error.digest && (
          <p className="text-xs text-[var(--text-3)] font-mono mb-6">
            Reference: <span className="text-[var(--text-2)]">{error.digest}</span>
          </p>
        )}
        <div className="flex flex-wrap items-center justify-center gap-3">
          <button onClick={() => reset()} className="btn-primary">Try again</button>
          <Link href="/" className="btn-secondary">Back to home</Link>
        </div>
      </div>
    </div>
  )
}
