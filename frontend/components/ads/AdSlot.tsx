'use client'

/**
 * AdSlot — primary monetisation surface for Free-tier users.
 *
 * Design contract:
 *   1. Reserved space NEVER causes layout shift. Each variant declares fixed
 *      min-width + min-height on the placeholder so CLS = 0 even before the
 *      ad network paints.
 *   2. Pro users see nothing — no DOM, no reserved space, no network calls.
 *      A subscription is the highest-value experience; ads must not pollute it.
 *   3. Until a real ad network is wired in, the placeholder shows a labeled
 *      "Sponsored slot" panel. This is intentional: empty fallbacks make the
 *      page look broken in dev/preview; a labeled placeholder communicates
 *      "this real estate is reserved" to internal reviewers.
 *
 * Variants are sized to the IAB universal ad units that 95 % of programmatic
 * networks (AdSense, Carbon, EthicalAds, Mediavine) bid on:
 *   - rect:    300×250  Medium Rectangle — sidebar / inline content
 *   - leader:  728×90   Leaderboard       — page top/bottom on desktop
 *   - skyscr:  160×600  Wide Skyscraper   — sticky sidebar
 *   - native:  variable Native Sponsored  — text-only, blends with UI
 *
 * Ads only render below the fold of the *primary task* on each page so the
 * core product flow (write → run → submit → see feedback) is never interrupted.
 */

import { useSession } from 'next-auth/react'
import { ReactNode } from 'react'

type AdVariant = 'rect' | 'leader' | 'skyscr' | 'native'

interface Props {
  variant: AdVariant
  /** Page-level label for analytics (e.g. "leaderboard-sidebar"). */
  slot: string
  /** Optional className for outer wrapper alignment. */
  className?: string
}

const DIMS: Record<AdVariant, { w: number; h: number; label: string }> = {
  rect:   { w: 300, h: 250, label: 'Sponsored · 300×250' },
  leader: { w: 728, h: 90,  label: 'Sponsored · 728×90'  },
  skyscr: { w: 160, h: 600, label: 'Sponsored · 160×600' },
  native: { w: 0,   h: 80,  label: 'Sponsored'           },
}

export default function AdSlot({ variant, slot, className = '' }: Props) {
  // Pro users see no ads — and crucially, no reserved space either.
  // Returning null here removes the slot from the layout entirely.
  const tier = useSession().data?.user?.tier
  if (tier === 'pro' || tier === 'team') return null

  const dim = DIMS[variant]
  const fixedSize = variant === 'native'
    ? { minHeight: dim.h }
    : { minWidth: dim.w, minHeight: dim.h, maxWidth: dim.w }

  return (
    <aside
      data-ad-slot={slot}
      data-ad-variant={variant}
      className={`relative flex items-center justify-center border border-dashed border-[var(--border)] bg-[var(--surface-1)] rounded-md text-[var(--text-3)] ${className}`}
      style={fixedSize}
      aria-label="Sponsored content"
    >
      {/*
        Placeholder visible only when no ad has loaded. Once the ad network
        injects markup into a child <div id={`ad-${slot}`}>, it will visually
        cover this label without affecting layout.
      */}
      <span className="text-xs uppercase tracking-widest opacity-70">
        {dim.label}
      </span>
      <div id={`ad-${slot}`} className="absolute inset-0" />
    </aside>
  )
}

/**
 * NativeSponsorRow — text-only sponsored line, blends with content.
 * Use at top of long lists (problems, leaderboard) where a banner would
 * feel intrusive. Always honours `tier === 'pro'` hide.
 */
export function NativeSponsorRow({
  text,
  href,
  ctaLabel = 'Learn more',
}: {
  text: ReactNode
  href: string
  ctaLabel?: string
}) {
  const tier = useSession().data?.user?.tier
  if (tier === 'pro' || tier === 'team') return null

  return (
    <a
      href={href}
      target="_blank"
      rel="sponsored noopener"
      className="flex items-center justify-between gap-4 px-4 py-2.5 border border-[var(--border)] bg-[var(--surface-1)] rounded-md hover:bg-[var(--surface-2)] transition-colors"
    >
      <div className="flex items-center gap-3 min-w-0">
        <span className="text-[10px] uppercase tracking-widest text-[var(--text-3)] shrink-0">
          Sponsored
        </span>
        <span className="text-sm text-[var(--text-2)] truncate">{text}</span>
      </div>
      <span className="text-xs font-medium text-[var(--blue)] shrink-0">{ctaLabel} →</span>
    </a>
  )
}
