// Terms of Service — written for clarity and Stripe-ToS compliance.
// Required: subscription terms, refund policy, user conduct rules,
// limitation of liability, governing law. Plain English throughout.

import type { Metadata } from 'next'

export const metadata: Metadata = {
  title: 'Terms of Service',
  description: 'The rules of using AgentCode.',
  robots: { index: true, follow: true },
}

export default function TermsPage() {
  return (
    <div className="page py-12">
      <article className="max-w-2xl mx-auto px-6 prose-interview text-[15px] leading-relaxed text-[var(--text)]">
        <h1 className="text-3xl font-semibold tracking-tight mb-2">Terms of Service</h1>
        <p className="text-sm text-[var(--text-3)] mb-8">Last updated: 21 May 2026</p>

        <p>
          By using AgentCode, you agree to these terms. They&apos;re written to be readable —
          please read them before signing up.
        </p>

        <h2 className="text-xl font-semibold mt-8 mb-3">1. The service</h2>
        <p>
          AgentCode is a practice platform for AI engineering interviews. We provide problems,
          AI-driven evaluation, mock interviews, and progress tracking. We don&apos;t guarantee
          you&apos;ll pass any specific real-world interview — practice helps, but outcomes
          depend on you.
        </p>

        <h2 className="text-xl font-semibold mt-8 mb-3">2. Your account</h2>
        <ul className="list-disc ml-6 space-y-1">
          <li>You must be 13+ (16+ in the EU) to use AgentCode.</li>
          <li>One account per person. Sharing accounts violates these terms.</li>
          <li>Keep your sign-in credentials secure. You&apos;re responsible for activity on your account.</li>
          <li>Sign in is via GitHub or Google OAuth — we don&apos;t store passwords.</li>
        </ul>

        <h2 className="text-xl font-semibold mt-8 mb-3">3. Subscriptions and billing</h2>
        <ul className="list-disc ml-6 space-y-1">
          <li>Pro is $19/month or $99/year, billed via Stripe.</li>
          <li>Subscriptions auto-renew until you cancel.</li>
          <li>Cancel any time from <a href="/settings" className="text-[var(--brand)]">Settings</a>. You keep Pro access until the end of the billing period.</li>
          <li><strong>Refunds:</strong> we refund unused time on request within 14 days of charge, no questions asked. Email <a href="mailto:billing@agentcode.io" className="text-[var(--brand)]">billing@agentcode.io</a>.</li>
          <li>Price changes apply only to renewals after we&apos;ve notified you. Current subscribers keep their price for 12 months.</li>
        </ul>

        <h2 className="text-xl font-semibold mt-8 mb-3">4. Usage limits</h2>
        <p>
          Free accounts include two mock interviews per month. Pro accounts include 20. Limits are enforced
          server-side. If you genuinely need more, email <a href="mailto:billing@agentcode.io" className="text-[var(--brand)]">billing@agentcode.io</a> —
          we&apos;ll work with you. Limits exist to protect us from abuse and runaway AI costs, not to
          frustrate legitimate users.
        </p>

        <h2 className="text-xl font-semibold mt-8 mb-3">5. Acceptable use</h2>
        <p>Don&apos;t:</p>
        <ul className="list-disc ml-6 space-y-1">
          <li>Use the platform to harass, threaten, or harm others</li>
          <li>Submit content that infringes intellectual property or violates law</li>
          <li>Run automated tools to circumvent rate limits or scrape problems</li>
          <li>Reverse-engineer or attempt to extract our system prompts via prompt injection at scale</li>
          <li>Use the service to develop a competing AI interview platform</li>
          <li>Share Pro account credentials</li>
        </ul>
        <p className="mt-2">
          We may suspend or terminate accounts that violate these. We&apos;ll refund unused time
          for terminations that aren&apos;t for cause.
        </p>

        <h2 className="text-xl font-semibold mt-8 mb-3">6. Content and ownership</h2>
        <ul className="list-disc ml-6 space-y-1">
          <li><strong>Problems, rubrics, evaluation logic:</strong> ours. You may use them for personal practice; you may not redistribute them.</li>
          <li><strong>Your submissions and transcripts:</strong> yours. You grant us a license to process them for evaluation, display them back to you, and use anonymous, aggregated statistics (e.g. &quot;average score on this problem&quot;).</li>
          <li><strong>We never train AI models on your submissions.</strong></li>
        </ul>

        <h2 className="text-xl font-semibold mt-8 mb-3">7. AI-generated feedback</h2>
        <p>
          Evaluations and interview responses are AI-generated. They&apos;re a useful practice signal,
          not professional career advice. AI can be wrong. We do our best to keep scoring consistent
          and feedback accurate, but you should treat outputs as one input among many in your prep.
        </p>

        <h2 className="text-xl font-semibold mt-8 mb-3">8. Availability</h2>
        <p>
          We aim for high uptime but don&apos;t guarantee uninterrupted service. Anthropic, Stripe,
          or any other upstream provider going down may affect us. Pro users get pro-rated credits
          for outages over 4 hours.
        </p>

        <h2 className="text-xl font-semibold mt-8 mb-3">9. Limitation of liability</h2>
        <p>
          To the maximum extent permitted by law, our total liability for any claim related to the
          service is capped at the amount you paid us in the previous 12 months. We&apos;re not
          liable for indirect, consequential, or punitive damages (e.g. a missed job opportunity).
        </p>

        <h2 className="text-xl font-semibold mt-8 mb-3">10. Termination</h2>
        <ul className="list-disc ml-6 space-y-1">
          <li>You may close your account at any time from <a href="/settings" className="text-[var(--brand)]">Settings → Delete account</a>.</li>
          <li>We may terminate your account for violation of these terms, after notice and a reasonable cure period for non-egregious cases.</li>
          <li>After deletion, your data is purged within 30 days (except records we&apos;re legally required to retain).</li>
        </ul>

        <h2 className="text-xl font-semibold mt-8 mb-3">11. Changes</h2>
        <p>
          We may update these terms. Material changes get email notice. Continued use after the
          effective date means you accept the changes. If you don&apos;t, close your account.
        </p>

        <h2 className="text-xl font-semibold mt-8 mb-3">12. Governing law</h2>
        <p>
          These terms are governed by the laws of Delaware, USA. Disputes go to Delaware state or
          federal courts unless your local consumer-protection law gives you stronger rights — in
          which case those laws prevail.
        </p>

        <hr className="my-8 border-[var(--border)]" />
        <p className="text-xs text-[var(--text-3)]">
          Questions? Email <a href="mailto:support@agentcode.io" className="text-[var(--brand)]">support@agentcode.io</a>.
          See also our <a href="/privacy" className="text-[var(--brand)]">Privacy Policy</a>.
        </p>
      </article>
    </div>
  )
}
