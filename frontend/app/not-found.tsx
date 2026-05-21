import Link from 'next/link'

export const metadata = {
  title: 'Page not found',
}

/**
 * Global 404 page — renders for any route Next.js can't match.
 *
 * Design notes:
 *   - Plain page (no nav) so users land on a clean exit; routing is broken
 *     by definition, so we don't risk depending on layout assumptions.
 *   - Single CTA pointing back to /problems (the most likely user intent).
 *   - Marked role="alert" so screen readers announce the missing page state.
 */
export default function NotFound() {
  return (
    <div className="min-h-screen flex items-center justify-center px-6 bg-[var(--surface)]">
      <div role="alert" className="text-center max-w-md">
        <p className="text-xs font-mono uppercase tracking-widest text-[var(--brand)] mb-3">404</p>
        <h1 className="text-3xl md:text-4xl font-semibold tracking-tight mb-3">Page not found</h1>
        <p className="text-base text-[var(--text-2)] mb-8">
          The page you’re looking for doesn’t exist or was moved. Try one of the links below.
        </p>
        <div className="flex flex-wrap items-center justify-center gap-3">
          <Link href="/problems" className="btn-primary">Browse problems</Link>
          <Link href="/" className="btn-secondary">Back to home</Link>
        </div>
      </div>
    </div>
  )
}
