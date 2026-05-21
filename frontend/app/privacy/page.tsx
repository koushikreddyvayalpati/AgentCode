// Privacy policy — written for GDPR Art. 13/14 disclosure requirements
// AND California CCPA. Plain language, no legalese, no surprises.
//
// This is a real policy describing what the product actually does, not a
// boilerplate. If the product changes (e.g. adds analytics, ML training on
// user data), this file must be updated BEFORE the change ships.

import type { Metadata } from 'next'

export const metadata: Metadata = {
  title: 'Privacy Policy',
  description: 'How AgentCode collects, uses, and protects your data.',
  robots: { index: true, follow: true },
}

export default function PrivacyPage() {
  return (
    <div className="page py-12">
      <article className="max-w-2xl mx-auto px-6 prose-interview text-[15px] leading-relaxed text-[var(--text)]">
        <h1 className="text-3xl font-semibold tracking-tight mb-2">Privacy Policy</h1>
        <p className="text-sm text-[var(--text-3)] mb-8">Last updated: 21 May 2026</p>

        <p>This document explains what we collect, why, and what we do with it.</p>

        <h2 className="text-xl font-semibold mt-8 mb-3">1. Who we are</h2>
        <p>
          AgentCode (&quot;we&quot;) operates the practice platform at agentcode.io.
          For privacy questions, email <a href="mailto:privacy@agentcode.io" className="text-[var(--brand)]">privacy@agentcode.io</a>.
        </p>

        <h2 className="text-xl font-semibold mt-8 mb-3">2. What we collect</h2>
        <ul className="list-disc ml-6 space-y-1">
          <li><strong>Account data:</strong> name, email, profile picture, GitHub/Google user ID (from OAuth)</li>
          <li><strong>Activity data:</strong> submissions you make, interview transcripts, scores, evaluation feedback</li>
          <li><strong>Billing data:</strong> Stripe customer ID and subscription status (Stripe holds card data; we never see it)</li>
          <li><strong>Technical data:</strong> IP address for rate limiting and abuse prevention, basic device/browser info from server logs</li>
        </ul>

        <h2 className="text-xl font-semibold mt-8 mb-3">3. What we DON&apos;T do</h2>
        <ul className="list-disc ml-6 space-y-1">
          <li>We don&apos;t sell your data. Ever.</li>
          <li>We don&apos;t use your submissions or interview transcripts to train AI models.</li>
          <li>We don&apos;t ship third-party analytics, advertising trackers, or behavioural tracking pixels.</li>
          <li>We don&apos;t share your data with employers, recruiters, or third parties beyond the processors listed below.</li>
        </ul>

        <h2 className="text-xl font-semibold mt-8 mb-3">4. Why we collect it</h2>
        <ul className="list-disc ml-6 space-y-1">
          <li>To operate the product (run interviews, score submissions, show your progress)</li>
          <li>To prevent abuse (rate limit by user, block obvious automation)</li>
          <li>To bill you, if you&apos;re a Pro subscriber</li>
          <li>To respond when you contact support</li>
        </ul>

        <h2 className="text-xl font-semibold mt-8 mb-3">5. Subprocessors</h2>
        <p>Your data passes through these services. Each handles a specific function and is contractually bound to protect it:</p>
        <ul className="list-disc ml-6 space-y-1 mt-2">
          <li><strong>Anthropic</strong> — evaluates your submissions and interviews. Anthropic does not train on API data.</li>
          <li><strong>Supabase (Postgres)</strong> — primary database, EU/US regions</li>
          <li><strong>Upstash (Redis)</strong> — caching and queues, EU/US regions</li>
          <li><strong>Fly.io</strong> — runs the API and worker processes</li>
          <li><strong>Vercel</strong> — serves the frontend</li>
          <li><strong>Stripe</strong> — payment processing (PCI-DSS Level 1)</li>
          <li><strong>Resend</strong> — transactional email (verdict-ready, receipts)</li>
          <li><strong>E2B</strong> — sandboxed code execution for Pro users (code only, no user data)</li>
          <li><strong>Sentry</strong> — error reporting; we strip PII before reports leave the server</li>
          <li><strong>GitHub / Google</strong> — OAuth sign-in</li>
        </ul>

        <h2 className="text-xl font-semibold mt-8 mb-3">6. How long we keep it</h2>
        <ul className="list-disc ml-6 space-y-1">
          <li><strong>Account + activity:</strong> until you delete your account, then it&apos;s purged within 30 days</li>
          <li><strong>Server logs:</strong> 30 days, then deleted</li>
          <li><strong>Billing records:</strong> 7 years (legal retention requirement)</li>
          <li><strong>Backup snapshots:</strong> 35 days, rotated daily</li>
        </ul>

        <h2 className="text-xl font-semibold mt-8 mb-3">7. Your rights (GDPR / CCPA)</h2>
        <p>You can:</p>
        <ul className="list-disc ml-6 space-y-1">
          <li><strong>Access</strong> a copy of everything we have on you — <a href="/settings" className="text-[var(--brand)]">Settings → Download your data</a></li>
          <li><strong>Delete</strong> your account and all associated data — <a href="/settings" className="text-[var(--brand)]">Settings → Delete account</a></li>
          <li><strong>Rectify</strong> incorrect data — email <a href="mailto:privacy@agentcode.io" className="text-[var(--brand)]">privacy@agentcode.io</a></li>
          <li><strong>Object</strong> to specific processing — same email</li>
          <li><strong>Lodge a complaint</strong> with your local data protection authority</li>
        </ul>

        <h2 className="text-xl font-semibold mt-8 mb-3">8. Cookies</h2>
        <p>
          We use three strictly-necessary cookies: session (auth), theme preference, and your cookie-banner choice.
          We do not use third-party analytics, advertising, or behavioural cookies.
        </p>

        <h2 className="text-xl font-semibold mt-8 mb-3">9. Security</h2>
        <p>
          Data is encrypted in transit (TLS 1.3) and at rest. Refresh tokens are SHA-256 hashed before storage.
          We use SOC 2 Type II compliant infrastructure providers (Supabase, Stripe, AWS via Fly.io).
        </p>

        <h2 className="text-xl font-semibold mt-8 mb-3">10. Changes</h2>
        <p>
          When we change this policy, we&apos;ll update the &quot;Last updated&quot; date and email you
          if the change affects how we handle your data. Continued use after a change means you accept it.
        </p>

        <hr className="my-8 border-[var(--border)]" />
        <p className="text-xs text-[var(--text-3)]">
          Questions? Email <a href="mailto:privacy@agentcode.io" className="text-[var(--brand)]">privacy@agentcode.io</a>.
          See also our <a href="/terms" className="text-[var(--brand)]">Terms of Service</a>.
        </p>
      </article>
    </div>
  )
}
