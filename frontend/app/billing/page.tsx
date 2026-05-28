'use client'

import { useState } from 'react'
import { useSession } from 'next-auth/react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import { billing } from '@/lib/api'

const PLANS = [
  {
    id: 'monthly' as const,
    label: 'Monthly',
    price: '$19',
    period: '/month',
    note: 'Cancel any time',
    highlight: false,
  },
  {
    id: 'annual' as const,
    label: 'Annual',
    price: '$99',
    period: '/year',
    note: '~$8.25/mo — save 17%',
    highlight: true,
  },
]

const PRO_FEATURES = [
  'All 30+ problems across every difficulty',
  'Unlimited text + code submissions',
  '30 E2B sandbox runs / day (real Python, Firecracker isolation)',
  'Interview simulation mode with Claude as interviewer',
  'Hire / no-hire verdict after each session',
  'All hints (3 progressive per problem)',
  'Model answers with expert code',
  'Skill radar — track your 10 topic gaps',
  'Daily challenge + nearby rank view',
]

export default function BillingPage() {
  const { data: session } = useSession()
  const router = useRouter()
  const [selectedPlan, setSelectedPlan] = useState<'monthly' | 'annual'>('annual')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  const handleUpgrade = async () => {
    if (!session?.accessToken) {
      router.push('/login')
      return
    }

    setLoading(true)
    setError('')

    try {
      const { url } = await billing.checkout(selectedPlan, session.accessToken)
      window.location.href = url
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Checkout failed. Try again.')
      setLoading(false)
    }
  }

  const handlePortal = async () => {
    if (!session?.accessToken) return
    setLoading(true)
    try {
      const { url } = await billing.portal(session.accessToken)
      window.location.href = url
    } catch {
      setError('Could not open billing portal.')
      setLoading(false)
    }
  }

  const isPro = session?.user?.tier === 'pro' || session?.user?.tier === 'team'

  return (
    <div className="min-h-screen bg-[var(--surface)]">
      <div className="max-w-2xl mx-auto px-6 py-16">

        <div className="mb-10">
          <Link href="/pricing" className="text-xs text-[var(--text-3)] hover:text-[var(--text)] transition-colors">
            ← pricing
          </Link>
          <h1 className="text-2xl font-bold tracking-tight text-[var(--text)] mt-4 mb-1">
            {isPro ? 'Manage subscription' : 'Upgrade to Pro'}
          </h1>
          <p className="text-[var(--text-3)] text-sm">
            {isPro
              ? 'You have an active Pro subscription.'
              : 'Unlock the full platform. Cancel any time.'}
          </p>
        </div>

        {isPro ? (
          <div className="border border-[var(--border)] rounded-lg bg-[var(--surface-1)] p-8 text-center" style={{ boxShadow: 'var(--shadow-sm)' }}>
            <div className="inline-flex items-center gap-2 mb-3 px-2.5 py-0.5 rounded-full border border-[var(--brand-border)] bg-[var(--brand-soft)] text-[var(--brand)] text-[10px] font-medium uppercase tracking-wider">
              <span className="w-1.5 h-1.5 rounded-full bg-[var(--brand)]" /> Pro active
            </div>
            <p className="text-sm text-[var(--text-2)] mb-6 max-w-sm mx-auto">
              Manage your subscription, update payment info, or cancel from the billing portal.
            </p>
            <button
              onClick={handlePortal}
              disabled={loading}
              className="text-xs font-medium border border-[var(--border-2)] text-[var(--text)] hover:bg-[var(--text)] hover:text-[var(--surface)] px-6 py-2.5 rounded-md transition-colors disabled:opacity-50"
            >
              {loading ? 'Opening…' : 'Manage billing →'}
            </button>
          </div>
        ) : (
          <>
            {/* Plan selector */}
            <div className="grid grid-cols-2 gap-3 mb-6">
              {PLANS.map(plan => {
                const active = selectedPlan === plan.id
                return (
                  <button
                    key={plan.id}
                    onClick={() => setSelectedPlan(plan.id)}
                    aria-pressed={active}
                    className={`text-left p-5 border rounded-lg transition-all ${
                      active
                        ? 'border-[var(--brand)] bg-[var(--brand-soft)] text-[var(--text)] ring-2 ring-[var(--brand)] ring-offset-2 ring-offset-[var(--surface)]'
                        : 'border-[var(--border)] bg-[var(--surface-1)] text-[var(--text-2)] hover:border-[var(--border-2)] hover:bg-[var(--surface-2)]'
                    }`}
                  >
                    <div className={`text-[10px] uppercase tracking-widest mb-2 font-medium ${active ? 'text-[var(--brand)]' : 'text-[var(--text-3)]'}`}>{plan.label}</div>
                    <div className="text-2xl font-bold tabular-nums">
                      {plan.price}
                      <span className="text-xs font-normal text-[var(--text-3)] ml-1">{plan.period}</span>
                    </div>
                    <div className="text-[11px] mt-1 text-[var(--text-3)]">{plan.note}</div>
                    {plan.highlight && (
                      <div className={`text-[10px] mt-2 font-medium ${active ? 'text-[var(--brand)]' : 'text-[var(--green)]'}`}>
                        best value
                      </div>
                    )}
                  </button>
                )
              })}
            </div>

            {/* Features */}
            <div className="border border-[var(--border)] rounded-lg bg-[var(--surface-1)] p-5 mb-6">
              <div className="text-[10px] text-[var(--text-3)] uppercase tracking-widest mb-3 font-medium">
                Everything in Pro
              </div>
              <ul className="space-y-2">
                {PRO_FEATURES.map(f => (
                  <li key={f} className="flex items-start gap-2 text-sm text-[var(--text-2)]">
                    <svg className="w-4 h-4 flex-shrink-0 mt-0.5 text-[var(--green)]" viewBox="0 0 20 20" fill="currentColor" aria-hidden>
                      <path fillRule="evenodd" d="M16.704 5.29a1 1 0 010 1.42l-7.5 7.5a1 1 0 01-1.42 0l-3.5-3.5a1 1 0 011.42-1.42L8.5 12.08l6.79-6.79a1 1 0 011.414 0z" clipRule="evenodd" />
                    </svg>
                    {f}
                  </li>
                ))}
              </ul>
            </div>

            {error && (
              <div className="mb-4 px-4 py-3 rounded-md bg-[var(--red-dim)] border border-[var(--red-border)] text-xs text-[var(--red)]">
                {error}
              </div>
            )}

            {!session ? (
              <Link
                href="/login"
                className="block text-center text-sm font-medium bg-[var(--brand)] text-[var(--brand-fg)] px-6 py-3 rounded-md hover:bg-[var(--brand-hover)] transition-colors"
              >
                Sign in to upgrade →
              </Link>
            ) : (
              <button
                onClick={handleUpgrade}
                disabled={loading}
                className="w-full text-sm font-medium bg-[var(--brand)] text-[var(--brand-fg)] px-6 py-3 rounded-md hover:bg-[var(--brand-hover)] transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {loading ? 'Redirecting to Stripe…' : `Upgrade — ${selectedPlan === 'annual' ? '$99/year' : '$19/month'} →`}
              </button>
            )}

            <p className="text-center text-[11px] text-[var(--text-3)] mt-4">
              Secured by Stripe · Cancel any time · No questions asked
            </p>
          </>
        )}
      </div>
    </div>
  )
}
