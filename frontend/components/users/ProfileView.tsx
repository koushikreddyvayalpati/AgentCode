'use client'

import { useState } from 'react'
import Image from 'next/image'
import dynamic from 'next/dynamic'
import Link from 'next/link'
import type { CalendarDay, UsageSnapshot, UserProfile } from '@/lib/api'

const SkillRadar = dynamic(() => import('@/components/feedback/SkillRadar'), {
  ssr: false,
  loading: () => (
    <div className="h-[300px] flex items-center justify-center text-[11px] text-[var(--text-3)]" aria-busy="true">
      Loading chart…
    </div>
  ),
})

import StreakCalendar from '@/components/leaderboard/StreakCalendar'
import SubmissionHistory from '@/components/users/SubmissionHistory'
import RoadmapSelector from '@/components/users/RoadmapSelector'

interface Props {
  profile: UserProfile
  calendarDays: CalendarDay[] | null
  isSelf: boolean
  usage: UsageSnapshot | null
  today: string
}

const TABS = ['overview', 'submissions', 'roadmap'] as const
type Tab = typeof TABS[number]

export default function ProfileView({ profile, calendarDays, isSelf, usage, today }: Props) {
  const [activeTab, setActiveTab] = useState<Tab>('overview')
  const [selectedTrack, setSelectedTrack] = useState(profile.selected_track ?? null)
  const joinDate = new Date(profile.created_at).toLocaleDateString('en-US', {
    month: 'short', year: 'numeric',
  })
  const rank = profile.global_rank > 0 ? `#${profile.global_rank.toLocaleString()}` : 'Unranked'

  const stats = [
    { label: 'rank',   value: rank },
    { label: 'score',  value: profile.total_score.toLocaleString() },
    { label: 'solved', value: String(profile.problems_solved) },
    { label: 'streak', value: `${profile.streak_days}d` },
  ]

  const tableStats = [
    { label: 'Problems attempted', value: profile.problems_attempted },
    { label: 'Problems solved',    value: profile.problems_solved },
    { label: 'Current streak',     value: `${profile.streak_days} days` },
    { label: 'Longest streak',     value: `${profile.longest_streak} days` },
    { label: 'Total score',        value: profile.total_score.toLocaleString() },
    { label: 'Global rank',        value: rank },
  ]

  return (
    <div className="space-y-5">
      {/* Header card */}
      <div className="border border-[var(--border)] rounded-lg p-4 sm:p-5 flex items-start gap-3 sm:gap-5 bg-[var(--surface-1)]">
        <div className="w-16 h-16 bg-[var(--surface-2)] overflow-hidden flex-shrink-0 border border-[var(--border)] rounded-md">
          {profile.avatar_url && (
            <Image src={profile.avatar_url} alt={profile.username} width={64} height={64} className="grayscale" />
          )}
        </div>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-3 mb-1">
            <h1 className="break-all text-xl font-semibold text-[var(--text)]">{profile.username}</h1>
            {profile.tier === 'pro' && (
              <span className="rounded-sm border border-[var(--purple-border)] bg-[var(--purple-dim)] px-1.5 text-xs text-[var(--purple)]">Pro</span>
            )}
            {selectedTrack && (
              <span className="text-[9px] px-1.5 border border-[var(--border)] text-[var(--text-3)] hidden sm:inline">
                📍 {selectedTrack.replace(/_/g, ' ')}
              </span>
            )}
          </div>
          <div className="text-[10px] text-[var(--text-3)] mb-4">joined {joinDate}</div>
          <div className="grid grid-cols-2 gap-x-3 gap-y-2 sm:grid-cols-4">
            {stats.map(s => (
              <div key={s.label}>
                <div className="text-lg font-bold text-[var(--black)]">{s.value}</div>
                <div className="text-[9px] text-[var(--text-3)] uppercase tracking-widest mt-0.5">{s.label}</div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Tab bar — only shown on own profile */}
      {isSelf && (
        <div className="flex border-b border-[var(--border)]">
          {TABS.map(tab => (
            <button
              key={tab}
              onClick={() => setActiveTab(tab)}
              aria-pressed={activeTab === tab}
              className={`px-4 py-2 text-sm capitalize border-b-2 -mb-px transition-colors ${
                activeTab === tab
                  ? 'border-[var(--black)] text-[var(--black)]'
                  : 'border-transparent text-[var(--text-3)] hover:text-[var(--text-2)]'
              }`}
            >
              {tab}
            </button>
          ))}
        </div>
      )}

      {/* Submissions tab */}
      {isSelf && activeTab === 'submissions' && (
        <SubmissionHistory />
      )}

      {/* Roadmap tab */}
      {isSelf && activeTab === 'roadmap' && (
        <RoadmapSelector
          currentTrack={selectedTrack}
          onUpdate={(t) => setSelectedTrack(t)}
        />
      )}

      {/* Overview tab (default, also shown on public profiles) */}
      {(!isSelf || activeTab === 'overview') && (
      <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
        {isSelf && <ProfileUsage usage={usage} tier={profile.tier} today={today} />}

        <div className="min-w-0 rounded-lg border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5 md:col-span-2">
          {calendarDays ? (
            <StreakCalendar calendar={calendarDays} today={today} isSelf={isSelf} />
          ) : (
            <section>
              <h2 className="text-lg font-semibold text-[var(--text)]">Activity calendar</h2>
              <p className="text-sm text-[var(--text-2)]">Activity couldn’t be loaded. Refresh to try again.</p>
            </section>
          )}
        </div>

        {/* Skill Radar */}
        <div className="border border-[var(--border)] rounded-lg p-5 bg-[var(--surface)]">
          <h2 className="mb-4 text-base font-semibold text-[var(--text)]">Skill radar</h2>
          <SkillRadar skills={profile.skill_breakdown || []} />
        </div>

        {/* Stats table */}
        <div className="border border-[var(--border)] rounded-lg p-5 bg-[var(--surface)]">
          <h2 className="mb-4 text-base font-semibold text-[var(--text)]">Practice stats</h2>
          <div>
            {tableStats.map((s, i) => (
              <div
                key={s.label}
                className={`flex justify-between items-center py-2.5 text-xs ${i < tableStats.length - 1 ? 'border-b border-[var(--border)]' : ''}`}
              >
                <span className="text-[var(--text-3)]">{s.label}</span>
                <span className="text-[var(--black)] font-medium tabular-nums">{s.value}</span>
              </div>
            ))}
          </div>
        </div>

        {/* Topic breakdown */}
        {profile.skill_breakdown && profile.skill_breakdown.length > 0 && (
          <div className="border border-[var(--border)] rounded-lg bg-[var(--surface)] md:col-span-2 overflow-hidden">
            <div className="px-5 py-3 border-b border-[var(--border)] bg-[var(--surface-1)]">
              <h2 className="text-base font-semibold text-[var(--text)]">Topic breakdown</h2>
            </div>
            <div className="grid grid-cols-2 md:grid-cols-5 divide-x divide-y divide-[var(--border)]">
              {profile.skill_breakdown.map(skill => (
                <div key={skill.topic} className="px-4 py-4 text-center">
                  <div className={`text-xl font-bold ${
                    skill.score >= 80 ? 'text-[var(--green)]' :
                    skill.score >= 60 ? 'text-[var(--yellow)]' : 'text-[var(--text-3)]'
                  }`}>
                    {skill.score}
                  </div>
                  <div className="text-[9px] text-[var(--text-3)] mt-1 uppercase tracking-wider">
                    {skill.topic.replace(/_/g, ' ')}
                  </div>
                  <div className="text-[9px] text-[var(--text-3)] mt-0.5">{skill.solved} solved</div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
      )} {/* end overview conditional */}
    </div>
  )
}

function ProfileUsage({ usage, tier, today }: { usage: UsageSnapshot | null; tier: string; today: string }) {
  const now = new Date(`${today}T00:00:00Z`)
  const nextMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1))
  const resetDate = nextMonth.toLocaleDateString('en-US', { month: 'long', day: 'numeric', timeZone: 'UTC' })
  const plan = usage?.tier ?? tier
  const allowances = usage ? [
    { label: 'Mock interviews this month', used: usage.interviews_used, limit: usage.interviews_limit },
    { label: 'Submissions today', used: usage.submissions_today_used, limit: usage.submissions_today_limit },
    { label: 'Submissions this month', used: usage.submissions_month_used, limit: usage.submissions_month_limit },
  ] : []

  return (
    <section className="rounded-lg border border-[var(--border)] bg-[var(--surface-1)] p-4 sm:p-5 md:col-span-2">
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-[var(--text)]">Practice allowance</h2>
          <p className="text-sm text-[var(--text-2)]">
            <span className="capitalize">{plan}</span> plan · Monthly limits reset {resetDate} at 00:00 UTC
          </p>
        </div>
        {usage && (usage.interviews_used < usage.interviews_limit ? (
          <Link href="/interview" className="btn-primary btn-sm">Practice an interview</Link>
        ) : plan === 'free' && (
          <Link href="/pricing" className="btn-secondary btn-sm">See Pro plans</Link>
        ))}
      </div>
      {usage ? (
        <div className="grid gap-3 sm:grid-cols-3">
          {allowances.map(({ label, used, limit }) => {
            const left = Math.max(0, limit - used)
            const percent = limit > 0 ? Math.min(100, used * 100 / limit) : 0
            return (
              <div key={label} className="rounded-md border border-[var(--border)] bg-[var(--surface)] p-3">
                <h3 className="text-sm font-medium text-[var(--text)]">{label}</h3>
                <p className="mt-1 text-lg font-semibold tabular-nums text-[var(--text)]">{left.toLocaleString()} left</p>
                <div role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={Math.max(1, limit)}
                  aria-valuenow={Math.min(used, limit)} aria-valuetext={`${used} of ${limit} used`}
                  className="my-2 h-1.5 overflow-hidden rounded-full bg-[var(--surface-3)]">
                  <div className="h-full rounded-full bg-[var(--brand)]" style={{ width: `${percent}%` }} />
                </div>
                <p className="text-xs tabular-nums text-[var(--text-2)]">{used.toLocaleString()} of {limit.toLocaleString()} used</p>
              </div>
            )
          })}
        </div>
      ) : <p className="text-sm text-[var(--text-2)]">Usage couldn’t be loaded. Refresh to try again.</p>}
    </section>
  )
}
