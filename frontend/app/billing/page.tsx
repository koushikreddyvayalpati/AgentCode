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
          <Link href="/pricing" className="text-[10px] text-[#aaa] hover:text-black">← pricing</Link>
          <h1 className="text-xl font-bold text-black mt-4 mb-1">
            {isPro ? 'Manage subscription' : 'Upgrade to Pro'}
          </h1>
          <p className="text-[#888] text-xs">
            {isPro
              ? 'You have an active Pro subscription.'
              : 'Unlock the full platform. Cancel any time.'}
          </p>
        </div>

        {isPro ? (
          <div className="border border-[#e4e4e4] p-8 text-center">
            <div className="text-sm font-semibold text-black mb-2">Pro Active</div>
            <p className="text-xs text-[#888] mb-6">
              Manage your subscription, update payment info, or cancel from the billing portal.
            </p>
            <button
              onClick={handlePortal}
              disabled={loading}
              className="text-xs border border-black text-black px-6 py-2.5 hover:bg-black hover:text-white transition-colors disabled:opacity-50"
            >
              {loading ? 'Opening...' : 'Manage billing →'}
            </button>
          </div>
        ) : (
          <>
            {/* Plan selector */}
            <div className="grid grid-cols-2 gap-3 mb-8">
              {PLANS.map(plan => (
                <button
                  key={plan.id}
                  onClick={() => setSelectedPlan(plan.id)}
                  className={`text-left p-5 border transition-all ${
                    selectedPlan === plan.id
                      ? 'border-black bg-black text-white'
                      : 'border-[#e4e4e4] text-[#333] hover:border-[#888]'
                  }`}
                >
                  <div className="text-[10px] mb-2 opacity-60">{plan.label}</div>
                  <div className="text-xl font-bold">
                    {plan.price}
                    <span className="text-xs font-normal opacity-60 ml-1">{plan.period}</span>
                  </div>
                  <div className="text-[10px] mt-1 opacity-60">{plan.note}</div>
                  {plan.highlight && selectedPlan !== plan.id && (
                    <div className="text-[9px] mt-2 text-[#16a34a]">best value</div>
                  )}
                </button>
              ))}
            </div>

            {/* Features */}
            <div className="border border-[#f0f0f0] p-5 mb-6">
              <div className="text-[10px] text-[#aaa] uppercase tracking-widest mb-3">
                Everything in Pro
              </div>
              <ul className="space-y-2">
                {PRO_FEATURES.map(f => (
                  <li key={f} className="flex items-start gap-2 text-xs text-[#444]">
                    <span className="text-[#16a34a] flex-shrink-0 mt-0.5 text-[10px]">✓</span>
                    {f}
                  </li>
                ))}
              </ul>
            </div>

            {error && (
              <div className="mb-4 px-4 py-3 bg-[#fff1f2] border border-[#fca5a5] text-xs text-[#dc2626]">
                {error}
              </div>
            )}

            {!session ? (
              <Link
                href="/login"
                className="block text-center text-xs bg-black text-white px-6 py-3 hover:bg-[#222] transition-colors"
              >
                Sign in to upgrade →
              </Link>
            ) : (
              <button
                onClick={handleUpgrade}
                disabled={loading}
                className="w-full text-xs bg-black text-white px-6 py-3 hover:bg-[#222] transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {loading ? 'Redirecting to Stripe...' : `Upgrade — ${selectedPlan === 'annual' ? '$99/year' : '$19/month'} →`}
              </button>
            )}

            <p className="text-center text-[10px] text-[#aaa] mt-4">
              Secured by Stripe · Cancel any time · No questions asked
            </p>
          </>
        )}
      </div>
    </div>
  )
}
