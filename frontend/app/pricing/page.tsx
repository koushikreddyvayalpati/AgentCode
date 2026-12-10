import Link from 'next/link'
import { redirect } from 'next/navigation'
import { getServerSession } from 'next-auth/next'
import { authOptions } from '@/lib/auth'
import type { Metadata } from 'next'

export const metadata: Metadata = {
  title: 'Pricing — AgentCode',
  description: 'Simple, transparent pricing. Free to start, Pro for serious practice.',
}

const FEATURES = {
  free: [
    '10 problems (easy → medium)',
    '5 text submissions / day',
    '3 sandbox runs / day (browser Pyodide)',
    'Score + Claude feedback',
    '2 text-based mock interviews per month',
    '1 hint per problem',
    'Global leaderboard access',
  ],
  pro: [
    'All 30+ problems (easy → hard)',
    'Unlimited submissions',
    '30 E2B sandbox runs / day (real Python)',
    '20 mock interviews per month with voice',
    'All hints + model answers',
    'Skill radar (10 topics)',
    'Nearby rank view',
    'Daily challenge entries',
    'Priority evaluation queue',
  ],
}

export default async function PricingPage() {
  // Server-side gate: a Pro user landing on /pricing has nothing useful to do
  // here, so send them to billing where they can manage their subscription.
  // Free users and signed-out visitors see the full pricing page.
  const session = await getServerSession(authOptions)
  if (session?.user?.tier === 'pro') {
    redirect('/billing')
  }
  const signedIn = !!session?.accessToken

  return (
    <div className="min-h-screen bg-[var(--surface)]">
      <div className="max-w-4xl mx-auto px-6 py-20">

        <div className="text-center mb-14">
          <h1 className="text-4xl font-bold text-[var(--text)] tracking-tight mb-3">
            Simple pricing
          </h1>
          <p className="text-[var(--text-3)] text-sm leading-relaxed max-w-md mx-auto">
            Start with two free mock interviews per month. Upgrade for more interviews, voice, and the full problem ladder.
          </p>
        </div>

        <div className="grid md:grid-cols-2 gap-5 max-w-3xl mx-auto">
          {/* Free tier */}
          <div className="border border-[var(--border)] bg-[var(--surface-1)] rounded-md p-7 flex flex-col">
            <div className="mb-6">
              <div className="text-xs uppercase tracking-wider text-[var(--text-3)] font-medium mb-1.5">Free</div>
              <div className="flex items-baseline gap-2">
                <span className="text-4xl font-bold text-[var(--text)] tabular-nums">$0</span>
                <span className="text-sm text-[var(--text-3)]">forever</span>
              </div>
            </div>
            <ul className="space-y-2.5 mb-7 flex-1">
              {FEATURES.free.map(f => (
                <li key={f} className="flex items-start gap-2.5 text-sm text-[var(--text-2)]">
                  <span className="text-[var(--text-3)] mt-1 flex-shrink-0">•</span>
                  <span>{f}</span>
                </li>
              ))}
            </ul>
            <Link
              href={signedIn ? '/problems' : '/login'}
              className="block text-center text-sm font-medium border border-[var(--border)] text-[var(--text)] px-4 py-2.5 rounded-sm hover:bg-[var(--surface-2)] transition-colors"
            >
              {signedIn ? 'Continue with Free' : 'Start free →'}
            </Link>
          </div>

          {/* Pro tier — featured */}
          <div className="border-2 border-[var(--brand)] bg-[var(--surface-1)] rounded-md p-7 relative flex flex-col shadow-lg">
            <div
              className="absolute -top-3 right-5 text-xs font-semibold bg-[var(--brand)] text-[var(--brand-fg)] px-3 py-1 rounded-sm"
            >
              MOST POPULAR
            </div>
            <div className="mb-6">
              <div className="text-xs uppercase tracking-wider text-[var(--brand)] font-medium mb-1.5">Pro</div>
              <div className="flex items-baseline gap-2">
                <span className="text-4xl font-bold text-[var(--text)] tabular-nums">$19</span>
                <span className="text-sm text-[var(--text-3)]">/month</span>
              </div>
              <div className="text-xs text-[var(--text-3)] mt-1.5">
                or <span className="font-semibold text-[var(--text-2)]">$99/year</span> (~$8.25/mo) — save 17%
              </div>
            </div>
            <ul className="space-y-2.5 mb-7 flex-1">
              {FEATURES.pro.map(f => (
                <li key={f} className="flex items-start gap-2.5 text-sm text-[var(--text)]">
                  <svg className="w-4 h-4 mt-0.5 flex-shrink-0 text-[var(--green)]" viewBox="0 0 20 20" fill="currentColor" aria-hidden>
                    <path fillRule="evenodd" d="M16.704 5.295a1 1 0 010 1.41l-7.5 7.5a1 1 0 01-1.41 0l-3.5-3.5a1 1 0 011.41-1.41L8.5 12.085l6.795-6.79a1 1 0 011.41 0z" clipRule="evenodd" />
                  </svg>
                  <span>{f}</span>
                </li>
              ))}
            </ul>
            <Link
              href={signedIn ? '/billing' : '/login?callbackUrl=/billing'}
              className="block text-center text-sm font-semibold bg-[var(--brand)] text-[var(--brand-fg)] px-4 py-2.5 rounded-sm hover:bg-[var(--brand-hover)] transition-colors shadow-sm"
            >
              {signedIn ? 'Upgrade to Pro →' : 'Sign in & upgrade →'}
            </Link>
          </div>
        </div>

        {/* FAQ */}
        <div className="mt-20">
          <h2 className="text-xl font-semibold text-[var(--text)] mb-8 text-center">Frequently asked</h2>
          <div className="grid md:grid-cols-2 gap-4 max-w-3xl mx-auto">
            {FAQ.map(({ q, a }) => (
              <div key={q} className="border border-[var(--border)] bg-[var(--surface-1)] rounded-md p-5">
                <div className="text-sm font-semibold text-[var(--text)] mb-2">{q}</div>
                <div className="text-sm text-[var(--text-2)] leading-relaxed">{a}</div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  )
}

const FAQ = [
  {
    q: 'What makes this different from just using Claude?',
    a: 'Structured progress tracking, consistent rubric scoring, curated problem ladder, and a leaderboard. Claude gives you a one-off answer; AgentCode gives you a gym.',
  },
  {
    q: 'Can I cancel anytime?',
    a: 'Yes. Cancel from the billing portal and your Pro access continues until the period ends. No questions asked.',
  },
  {
    q: 'What is the sandbox?',
    a: 'Free: Python runs in your browser via Pyodide (WebAssembly) — zero cost, instant. Pro: E2B Firecracker microVMs for real execution with real tool calls.',
  },
  {
    q: 'Is there a student discount?',
    a: 'Email us with your .edu address. We offer 50% off for verified students.',
  },
]
