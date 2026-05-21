import GlobalLeaderboard from '@/components/leaderboard/GlobalLeaderboard'
import NearbyRank from '@/components/leaderboard/NearbyRank'
import DailyChallenge from '@/components/leaderboard/DailyChallenge'
import AdSlot from '@/components/ads/AdSlot'

export const metadata = {
  title: 'Leaderboard — AgentCode',
  description: 'Top AI engineers ranked by score, problems solved, and streak.',
}

export default function LeaderboardPage() {
  return (
    <div
      className="flex bg-[var(--surface)]"
      style={{ height: 'calc(100vh - 49px)' }}
    >
      {/* ── Main list — independently scrollable ─────────────────────────── */}
      <div className="flex-1 overflow-y-auto min-w-0">
        <div className="max-w-3xl mx-auto px-6 py-8">

          {/* Header */}
          <header className="mb-6 pb-5 border-b border-[var(--border)]">
            <div className="flex items-start justify-between gap-4 flex-wrap">
              <div>
                <h1 className="text-2xl font-bold text-[var(--text)] tracking-tight">
                  Leaderboard
                </h1>
                <p className="text-sm text-[var(--text-3)] mt-1.5">
                  Top engineers ranked by total score · refreshed every 10 minutes
                </p>
              </div>
              <div className="hidden sm:flex items-center gap-2 text-xs text-[var(--text-3)]">
                <span className="w-1.5 h-1.5 rounded-full bg-[var(--green)] animate-pulse" />
                <span>Live</span>
              </div>
            </div>
          </header>

          <GlobalLeaderboard />
        </div>
      </div>

      {/* ── Sidebar — sticky, full-height ─────────────────────────────────
          Order: NearbyRank (most personal) → DailyChallenge (engagement)
          → Ad (lowest priority, only for free tier). */}
      <aside className="hidden lg:flex flex-col w-80 shrink-0 border-l border-[var(--border)] bg-[var(--surface-1)] overflow-y-auto">
        <NearbyRank />
        <DailyChallenge />
        <div className="p-4 mt-auto">
          <AdSlot variant="rect" slot="leaderboard-sidebar" className="mx-auto" />
        </div>
      </aside>
    </div>
  )
}
