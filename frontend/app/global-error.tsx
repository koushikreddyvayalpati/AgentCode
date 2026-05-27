'use client'

/**
 * Root-layout error boundary. Next.js documents this as the only boundary
 * that catches errors thrown during root layout rendering — `app/error.tsx`
 * runs *inside* the root layout, so if the layout itself throws (e.g. a
 * provider crashes, the theme loader fails, env-dependent client code blows
 * up during hydration), `error.tsx` never gets to render.
 *
 * Must declare its own <html> and <body> because there's no surrounding
 * layout to provide them. Keep dependencies minimal — anything imported
 * here runs in the failure path, so a broken provider or stylesheet
 * import would defeat the boundary entirely.
 */

import { useEffect } from 'react'
import { captureError } from '@/lib/sentry'

interface Props {
  error: Error & { digest?: string }
  reset: () => void
}

export default function GlobalRootError({ error, reset }: Props) {
  useEffect(() => {
    captureError(error, { digest: error.digest, scope: 'global-error' })
  }, [error])

  return (
    <html lang="en">
      <body style={{
        margin: 0,
        minHeight: '100vh',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
        background: '#0a0a0a',
        color: '#fafafa',
        padding: '24px',
      }}>
        <div role="alert" style={{ maxWidth: '420px', textAlign: 'center' }}>
          <p style={{
            fontSize: '12px',
            textTransform: 'uppercase',
            letterSpacing: '0.15em',
            color: '#ef4444',
            margin: '0 0 12px',
          }}>
            Critical error
          </p>
          <h1 style={{ fontSize: '28px', fontWeight: 600, margin: '0 0 12px', lineHeight: 1.2 }}>
            The app failed to load
          </h1>
          <p style={{ fontSize: '15px', color: '#a3a3a3', margin: '0 0 8px' }}>
            A fatal error occurred before the page could render. The team has been notified.
          </p>
          {error.digest && (
            <p style={{
              fontSize: '12px',
              fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
              color: '#737373',
              margin: '0 0 24px',
            }}>
              Reference: <span style={{ color: '#a3a3a3' }}>{error.digest}</span>
            </p>
          )}
          <div style={{ display: 'flex', gap: '12px', justifyContent: 'center', flexWrap: 'wrap' }}>
            <button
              onClick={() => reset()}
              style={{
                background: '#fafafa',
                color: '#0a0a0a',
                border: 'none',
                padding: '10px 20px',
                borderRadius: '8px',
                fontSize: '14px',
                fontWeight: 500,
                cursor: 'pointer',
              }}
            >
              Try again
            </button>
            <a
              href="/"
              style={{
                background: 'transparent',
                color: '#fafafa',
                border: '1px solid #404040',
                padding: '10px 20px',
                borderRadius: '8px',
                fontSize: '14px',
                fontWeight: 500,
                textDecoration: 'none',
                display: 'inline-block',
              }}
            >
              Back to home
            </a>
          </div>
        </div>
      </body>
    </html>
  )
}
