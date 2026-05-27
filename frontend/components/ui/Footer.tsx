/**
 * Global footer — surfaces the legal links + support contact required for
 * compliance (Stripe ToS, GDPR Art. 13, basic consumer trust).
 *
 * Renders on every page via the root layout. Kept compact: a single row of
 * links + a copyright line. Heavier marketing footers should go on the
 * marketing landing pages only.
 */
import Link from 'next/link'

export default function Footer() {
  const year = new Date().getFullYear()
  return (
    <footer className="border-t border-[var(--border)] bg-[var(--surface-1)] py-6 mt-12">
      <div className="max-w-6xl mx-auto px-6 flex flex-wrap items-center justify-between gap-4 text-xs text-[var(--text-3)]">
        <div className="flex items-center gap-4 flex-wrap">
          <span className="font-semibold">
            <span className="text-[var(--text-2)]">Agent</span>
            <span className="text-[var(--brand)]">Code</span>
          </span>
          <Link href="/problems"     className="hover:text-[var(--text)] transition-colors">Problems</Link>
          <Link href="/leaderboard"  className="hover:text-[var(--text)] transition-colors">Leaderboard</Link>
          <Link href="/pricing"      className="hover:text-[var(--text)] transition-colors">Pricing</Link>
        </div>
        <div className="flex items-center gap-4 flex-wrap">
          <Link href="/privacy"      className="hover:text-[var(--text)] transition-colors">Privacy</Link>
          <Link href="/terms"        className="hover:text-[var(--text)] transition-colors">Terms</Link>
          <a   href="mailto:support@agentcode.io" className="hover:text-[var(--text)] transition-colors">Support</a>
          <a   href="https://status.agentcode.io" target="_blank" rel="noopener noreferrer" className="hover:text-[var(--text)] transition-colors">Status ↗</a>
        </div>
        <div className="text-[var(--text-3)]">
          © {year} AgentCode
        </div>
      </div>
    </footer>
  )
}
