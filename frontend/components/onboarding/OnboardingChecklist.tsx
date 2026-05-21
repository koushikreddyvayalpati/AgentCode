'use client'

/**
 * OnboardingChecklist — first-visit guide for new users.
 *
 * Why a checklist (not a tour overlay):
 *   - Tour overlays interrupt and are universally dismissed without reading.
 *   - A persistent checklist is non-modal, lets users self-pace, and gives
 *     a sense of progression — strong day-1 retention signal.
 *
 * Persistence: completion state lives in localStorage under a single key.
 * That keeps the back end stateless and avoids a write per click. Trade-off:
 * users on a different device see the checklist again — acceptable for a
 * 5-step onboarding.
 *
 * Fully dismissible (top-right ✕) and feature-flagged so we can A/B test
 * removing it entirely without a deploy.
 */

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { useFlag } from '@/lib/flags'

const STORAGE_KEY = 'agentcode:onboarding:v1'

interface Step {
  id:    string
  label: string
  href:  string
  hint:  string
}

const STEPS: Step[] = [
  { id: 'browse',     label: 'Browse the problem ladder', href: '/problems',                  hint: '30+ problems sorted by difficulty and topic' },
  { id: 'submit',     label: 'Solve and submit your first problem', href: '/problems',         hint: 'Get AI-graded feedback in 8 seconds' },
  { id: 'interview',  label: 'Try a mock interview', href: '/interview',                       hint: 'Claude plays a senior engineer at Anthropic / OpenAI / DeepMind' },
  { id: 'leaderboard',label: 'See where you rank', href: '/leaderboard',                       hint: 'Global leaderboard updates every 10 minutes' },
  { id: 'profile',    label: 'Track your skill radar', href: '/dashboard',                     hint: 'Your dashboard shows progress across 10 topic axes' },
]

export default function OnboardingChecklist() {
  const enabled = useFlag('onboarding-tour')
  const [done, setDone] = useState<Set<string>>(new Set())
  const [dismissed, setDismissed] = useState(false)
  const [hydrated, setHydrated] = useState(false)

  // Read persisted state once on mount. SSR returns nothing; avoids hydration
  // mismatch by gating the entire render on `hydrated`.
  useEffect(() => {
    try {
      const raw = localStorage.getItem(STORAGE_KEY)
      if (raw) {
        const parsed = JSON.parse(raw) as { done?: string[]; dismissed?: boolean }
        if (parsed.done) setDone(new Set(parsed.done))
        if (parsed.dismissed) setDismissed(true)
      }
    } catch { /* corrupted state — start fresh */ }
    setHydrated(true)
  }, [])

  function persist(nextDone: Set<string>, nextDismissed: boolean) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({
        done: Array.from(nextDone),
        dismissed: nextDismissed,
      }))
    } catch { /* quota exhausted — non-fatal */ }
  }

  function toggle(id: string) {
    const next = new Set(done)
    if (next.has(id)) next.delete(id); else next.add(id)
    setDone(next)
    persist(next, dismissed)
  }

  function dismiss() {
    setDismissed(true)
    persist(done, true)
  }

  // Not enabled, hidden by user, or already complete → render nothing.
  if (!enabled || !hydrated || dismissed) return null
  const allDone = STEPS.every(s => done.has(s.id))
  if (allDone) return null

  const completed = STEPS.filter(s => done.has(s.id)).length

  return (
    <section
      aria-label="Onboarding checklist"
      className="card shadow-sm mb-6"
      style={{ borderColor: 'var(--brand-border)' }}
    >
      <div className="card-header flex items-center justify-between" style={{ background: 'var(--brand-soft)' }}>
        <div>
          <h2 className="text-base font-semibold" style={{ color: 'var(--brand)' }}>Get set up</h2>
          <p className="text-xs text-[var(--text-3)] mt-0.5">
            {completed} of {STEPS.length} done · check items as you go
          </p>
        </div>
        <button
          onClick={dismiss}
          className="btn-ghost btn-sm"
          aria-label="Dismiss onboarding checklist"
        >
          Dismiss
        </button>
      </div>
      <ul className="divide-y divide-[var(--border)]">
        {STEPS.map(s => {
          const isDone = done.has(s.id)
          return (
            <li key={s.id} className="flex items-center gap-3 px-5 py-3 hover:bg-[var(--surface-2)] transition-colors">
              <input
                type="checkbox"
                checked={isDone}
                onChange={() => toggle(s.id)}
                className="w-4 h-4 shrink-0 accent-[var(--brand)] cursor-pointer"
                aria-label={`Mark "${s.label}" as ${isDone ? 'incomplete' : 'complete'}`}
              />
              <div className="flex-1 min-w-0">
                <Link
                  href={s.href}
                  className={`text-sm font-medium block transition-colors ${
                    isDone ? 'text-[var(--text-3)] line-through' : 'text-[var(--text)] hover:text-[var(--brand)]'
                  }`}
                >
                  {s.label}
                </Link>
                <p className="text-xs text-[var(--text-3)] mt-0.5">{s.hint}</p>
              </div>
              <span aria-hidden="true" className="text-[var(--text-3)] text-sm">→</span>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
