'use client'

/**
 * Cookie consent banner — minimum GDPR / ePrivacy / CCPA compliance.
 *
 * Design choices:
 *   - First-party only: we don't ship third-party trackers (no GA, no Meta
 *     pixel, no Hotjar), so the banner only needs to disclose strictly-
 *     necessary cookies (auth session, theme preference, this consent flag).
 *   - Two buttons (Accept / Decline) — even though declining changes nothing
 *     today, the choice itself is required under EU "freely given consent".
 *   - The decision is stored in localStorage (cookie-consent=accepted|declined).
 *     When we later add analytics, those scripts gate on this flag.
 *   - Banner is dismissible via a small × so it doesn't trap keyboard users.
 *   - role="dialog" + aria-labelledby makes it screen-reader compliant.
 *   - Renders nothing during SSR (localStorage is client-only) so we don't
 *     hydration-mismatch.
 */

import { useEffect, useState } from 'react'
import Link from 'next/link'

const STORAGE_KEY = 'cookie-consent'

type Decision = 'accepted' | 'declined' | null

export default function CookieBanner() {
  // Start hidden so we don't flash on hydration. We only show once we've
  // confirmed (client-side) that no decision is stored yet.
  const [open, setOpen] = useState(false)

  useEffect(() => {
    try {
      const v = window.localStorage.getItem(STORAGE_KEY) as Decision
      if (v !== 'accepted' && v !== 'declined') setOpen(true)
    } catch {
      // localStorage disabled — show banner regardless, accept is non-destructive.
      setOpen(true)
    }
  }, [])

  function decide(d: Exclude<Decision, null>) {
    try { window.localStorage.setItem(STORAGE_KEY, d) } catch { /* ignore */ }
    setOpen(false)
  }

  if (!open) return null

  return (
    <div
      role="dialog"
      aria-labelledby="cookie-banner-title"
      className="fixed bottom-4 left-4 right-4 sm:left-auto sm:right-6 sm:bottom-6 sm:max-w-md z-[100] border border-[var(--border)] bg-[var(--surface-1)] rounded-md shadow-lg p-4 text-sm"
    >
      <div className="flex items-start justify-between gap-3 mb-2">
        <h2 id="cookie-banner-title" className="text-sm font-semibold text-[var(--text)]">
          Cookies & your privacy
        </h2>
        <button
          onClick={() => decide('declined')}
          aria-label="Dismiss cookie banner"
          className="text-[var(--text-3)] hover:text-[var(--text)] -mt-1 -mr-1 text-base leading-none"
        >
          ×
        </button>
      </div>
      <p className="text-xs text-[var(--text-2)] leading-relaxed mb-3">
        We use strictly-necessary cookies for sign-in and your theme preference.
        We don&apos;t use third-party analytics or advertising trackers.
        See our <Link href="/privacy" className="text-[var(--brand)] hover:underline">privacy policy</Link>.
      </p>
      <div className="flex items-center gap-2">
        <button
          onClick={() => decide('accepted')}
          className="text-xs font-semibold px-3 py-1.5 bg-[var(--brand)] text-[var(--brand-fg)] rounded-sm hover:bg-[var(--brand-hover)] transition-colors"
        >
          Accept
        </button>
        <button
          onClick={() => decide('declined')}
          className="text-xs font-medium px-3 py-1.5 border border-[var(--border)] text-[var(--text-2)] rounded-sm hover:bg-[var(--surface-2)] transition-colors"
        >
          Decline
        </button>
      </div>
    </div>
  )
}
