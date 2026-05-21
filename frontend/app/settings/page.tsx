'use client'

/**
 * /settings — account-level controls.
 *
 * GDPR-required actions live here together so they're discoverable on a
 * single page (a regulator looking for "right to erasure" should find both
 * delete and export within one click of /settings).
 *
 * Sections:
 *   • Account — display info (read-only for now).
 *   • Data — export and delete (the GDPR pair).
 *   • Danger zone — irreversible actions, requires typed confirmation.
 */

import { useEffect, useState } from 'react'
import { useSession, signOut } from 'next-auth/react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import { users, type UsageSnapshot } from '@/lib/api'

export default function SettingsPage() {
  const { data: session } = useSession()
  const router = useRouter()

  const [exportBusy, setExportBusy] = useState(false)
  const [exportErr,  setExportErr]  = useState('')
  const [deleteBusy, setDeleteBusy] = useState(false)
  const [confirmText, setConfirmText] = useState('')
  const [confirmOpen, setConfirmOpen] = useState(false)

  const username = session?.user?.username ?? session?.user?.name ?? ''
  const tier = (session?.user?.tier ?? 'free') as string

  // Live usage snapshot. Refreshes whenever settings mounts — users rarely
  // revisit settings, so cache-staleness isn't an issue.
  const [usage, setUsage] = useState<UsageSnapshot | null>(null)
  useEffect(() => {
    if (!session?.accessToken) return
    let cancelled = false
    users.myUsage(session.accessToken)
      .then(u => { if (!cancelled) setUsage(u) })
      .catch(() => {/* ignore — meter falls back to a quiet "loading" state */})
    return () => { cancelled = true }
  }, [session?.accessToken])

  async function handleExport() {
    if (!session?.accessToken) return
    setExportBusy(true); setExportErr('')
    try {
      const blob = await users.exportMe(session.accessToken)
      // Build an object URL and click a hidden anchor — most reliable cross-
      // browser way to trigger a save-as dialog from an XHR response.
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `agentcode-export-${new Date().toISOString().slice(0, 10)}.json`
      document.body.appendChild(a)
      a.click()
      a.remove()
      URL.revokeObjectURL(url)
    } catch (err) {
      setExportErr(err instanceof Error ? err.message : 'Export failed')
    } finally {
      setExportBusy(false)
    }
  }

  async function handleDelete() {
    if (!session?.accessToken) return
    setDeleteBusy(true)
    try {
      await users.deleteMe(session.accessToken)
      // Account is gone — sign out cleans NextAuth state and refresh cookie.
      await signOut({ redirect: false })
      router.push('/?deleted=1')
    } catch {
      setDeleteBusy(false)
    }
  }

  if (!session) {
    return (
      <div className="page flex items-center justify-center" style={{ minHeight: 'calc(100vh - 49px)' }}>
        <Link href="/login" className="btn-primary">Sign in to manage your account</Link>
      </div>
    )
  }

  return (
    <div className="page">
      <div className="max-w-3xl mx-auto px-6 py-10">
        <header className="mb-8 pb-4 border-b border-[var(--border)]">
          <h1 className="text-2xl font-semibold tracking-tight">Settings</h1>
          <p className="text-sm text-[var(--text-3)] mt-1">Manage your account, data, and privacy.</p>
        </header>

        {/* Account ─────────────────────────────────────── */}
        <section className="card mb-6">
          <div className="card-header">
            <h2 className="text-base font-semibold">Account</h2>
          </div>
          <div className="card-body space-y-3">
            <Row label="Username" value={username} />
            <Row label="Email"    value={session.user?.email ?? '—'} />
            <Row label="Tier"     value={(session.user?.tier ?? 'free').toUpperCase()} />
          </div>
        </section>

        {/* Usage ────────────────────────────────────────── */}
        <section className="card mb-6">
          <div className="card-header">
            <h2 className="text-base font-semibold">Your usage</h2>
            <p className="text-xs text-[var(--text-3)] mt-1">
              Tracks your monthly mock interviews and submissions. Resets on the 1st of each month (00:00 UTC).
            </p>
          </div>
          <div className="card-body space-y-5">
            <UsageMeter
              label={tier === 'free' ? 'Mock interviews (Pro only)' : 'Mock interviews this month'}
              used={usage?.interviews_used ?? 0}
              limit={usage?.interviews_limit ?? 0}
              loading={!usage}
              unit="interviews"
            />
            <UsageMeter
              label="Submissions today"
              used={usage?.submissions_today_used ?? 0}
              limit={usage?.submissions_today_limit ?? 0}
              loading={!usage}
              unit="submissions"
            />
            <UsageMeter
              label="Submissions this month"
              used={usage?.submissions_month_used ?? 0}
              limit={usage?.submissions_month_limit ?? 0}
              loading={!usage}
              unit="submissions"
            />

            {tier === 'free' && (
              <div className="mt-2 p-4 border border-[var(--brand-border)] bg-[var(--brand-soft)] rounded-md flex items-start justify-between gap-4">
                <div className="text-sm leading-relaxed">
                  <p className="font-semibold text-[var(--text)] mb-1">Why Pro at $19/mo</p>
                  <ul className="text-xs text-[var(--text-2)] space-y-1 ml-3 list-disc">
                    <li><strong>20 mock interviews/month</strong> with verdict + scoring</li>
                    <li><strong>300 submissions/month</strong> — practice without limits</li>
                    <li>Full problem library + company tracks</li>
                    <li>Voice-mode interviews, skill radar, transcript exports</li>
                  </ul>
                  <p className="text-xs text-[var(--text-3)] mt-2">
                    Claude Pro is $20/mo for chat. AgentCode Pro is $19/mo for chat-equivalent practice <strong>plus the whole platform</strong>.
                  </p>
                </div>
                <Link href="/pricing" className="text-xs font-semibold px-3 py-2 bg-[var(--brand)] text-[var(--brand-fg)] rounded-sm hover:bg-[var(--brand-hover)] transition-colors shrink-0 whitespace-nowrap">
                  Upgrade →
                </Link>
              </div>
            )}

            {tier === 'pro' && usage && usage.interviews_used / Math.max(1, usage.interviews_limit) >= 0.8 && (
              <div className="mt-2 p-3 border border-[var(--yellow-border)] bg-[var(--yellow-dim)] rounded-md">
                <p className="text-xs text-[var(--text)] leading-relaxed">
                  You've used <strong>{usage.interviews_used}</strong> of your <strong>{usage.interviews_limit}</strong> monthly interviews.
                  Your limit resets on the 1st. If you need more before then, reply to your billing email — we can bump your limit ad-hoc.
                </p>
              </div>
            )}
          </div>
        </section>

        {/* Data ────────────────────────────────────────── */}
        <section className="card mb-6">
          <div className="card-header">
            <h2 className="text-base font-semibold">Your data</h2>
            <p className="text-xs text-[var(--text-3)] mt-1">Export everything we have on you, any time.</p>
          </div>
          <div className="card-body">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-medium">Download a copy of your data</h3>
                <p className="text-xs text-[var(--text-3)] mt-1 max-w-md">
                  A single JSON file with your profile, all submissions and feedback,
                  interview transcripts, and code-execution history. GDPR Article 15.
                </p>
              </div>
              <button
                onClick={handleExport}
                disabled={exportBusy}
                className="btn-secondary"
                aria-busy={exportBusy || undefined}
              >
                {exportBusy ? 'Preparing…' : 'Export data'}
              </button>
            </div>
            {exportErr && (
              <div role="alert" className="mt-3 text-sm text-[var(--red)] border border-[var(--red-border)] bg-[var(--red-dim)] rounded-md px-3 py-2">
                {exportErr}
              </div>
            )}
          </div>
        </section>

        {/* Danger zone ─────────────────────────────────── */}
        <section className="card" style={{ borderColor: 'var(--red-border)' }}>
          <div className="card-header" style={{ background: 'var(--red-dim)' }}>
            <h2 className="text-base font-semibold text-[var(--red)]">Danger zone</h2>
          </div>
          <div className="card-body">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-medium">Delete account</h3>
                <p className="text-xs text-[var(--text-3)] mt-1 max-w-md">
                  Permanently removes your profile, submissions, interview transcripts,
                  and stats. This action cannot be undone.
                </p>
              </div>
              <button onClick={() => setConfirmOpen(true)} className="btn-danger">
                Delete account
              </button>
            </div>
          </div>
        </section>
      </div>

      {/* Typed-confirmation modal — destructive actions need friction so an
          accidental click can't wipe an account. We require the user to type
          their username; only then is the Delete button enabled. */}
      {confirmOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="del-title"
          className="fixed inset-0 z-[100] flex items-center justify-center px-4"
          onKeyDown={(e) => { if (e.key === 'Escape') setConfirmOpen(false) }}
        >
          <div className="absolute inset-0 bg-black/40" onClick={() => setConfirmOpen(false)} aria-hidden="true" />
          <div className="relative card shadow-lg max-w-md w-full">
            <div className="card-body">
              <h2 id="del-title" className="text-lg font-semibold mb-2">Delete account?</h2>
              <p className="text-sm text-[var(--text-2)] mb-3">
                This permanently removes your account and all associated data.
                Active Pro subscriptions are not auto-cancelled — manage that in
                <Link href="/billing" className="text-[var(--brand)] underline mx-1">billing</Link>
                first if relevant.
              </p>
              <p className="text-sm text-[var(--text-2)] mb-2">
                Type <strong className="font-mono">{username}</strong> to confirm:
              </p>
              <input
                type="text"
                value={confirmText}
                onChange={e => setConfirmText(e.target.value)}
                className="w-full text-sm bg-[var(--surface-1)] border border-[var(--border)] rounded-md px-3 py-2 text-[var(--text)] focus:outline-none focus:ring-2 focus:ring-[var(--red)] focus:border-transparent"
                placeholder={username}
                aria-label={`Type your username (${username}) to confirm deletion`}
              />
              <div className="flex justify-end gap-2 mt-5">
                <button onClick={() => setConfirmOpen(false)} className="btn-secondary btn-sm" autoFocus>
                  Cancel
                </button>
                <button
                  onClick={handleDelete}
                  disabled={confirmText !== username || deleteBusy}
                  className="btn-danger btn-sm"
                >
                  {deleteBusy ? 'Deleting…' : 'Delete forever'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between py-2 border-b border-[var(--border)] last:border-0">
      <span className="text-sm text-[var(--text-3)]">{label}</span>
      <span className="text-sm text-[var(--text)] font-medium">{value}</span>
    </div>
  )
}

// UsageMeter — labelled progress bar with count + unit and percent.
// Color shifts from neutral → warning → danger as the user approaches their
// cap. Tabular nums keep the numeric columns aligned across rows.
function UsageMeter({
  label,
  used,
  limit,
  loading,
  unit,
}: {
  label: string
  used: number
  limit: number
  loading?: boolean
  unit: string
}) {
  const pct = limit > 0 ? Math.min(100, (used / limit) * 100) : 0
  const barColor =
    pct >= 90 ? 'bg-[var(--red)]' :
    pct >= 70 ? 'bg-[var(--yellow)]' :
    'bg-[var(--brand)]'
  return (
    <div>
      <div className="flex items-baseline justify-between mb-1.5">
        <span className="text-sm font-medium text-[var(--text)]">{label}</span>
        <span className="text-xs text-[var(--text-3)] tabular-nums">
          {loading
            ? '— / —'
            : limit === 0
            ? <span className="text-[var(--text-3)]">Not available on your plan</span>
            : <>
                <span className="text-[var(--text)] font-medium">{used.toLocaleString()}</span>
                <span className="mx-1">/</span>
                {limit.toLocaleString()} {unit}
                <span className="ml-2 text-[var(--text-3)]">({pct.toFixed(0)}%)</span>
              </>
          }
        </span>
      </div>
      <div className="h-2 bg-[var(--surface-2)] rounded-sm overflow-hidden">
        <div
          className={`h-full ${barColor} transition-all duration-500 rounded-sm`}
          style={{ width: loading || limit === 0 ? '0%' : `${pct}%` }}
        />
      </div>
    </div>
  )
}
