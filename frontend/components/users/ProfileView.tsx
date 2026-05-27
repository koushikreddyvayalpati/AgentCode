'use client'

import { useState } from 'react'
import Image from 'next/image'
import dynamic from 'next/dynamic'
import type { CalendarDay, UserProfile } from '@/lib/api'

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
  calendarDays?: CalendarDay[]
  isSelf?: boolean   // true when viewing your own profile — shows submission history + roadmap
}

const TABS = ['overview', 'submissions', 'roadmap'] as const
type Tab = typeof TABS[number]

export default function ProfileView({ profile, calendarDays = [], isSelf = false }: Props) {
  const [activeTab, setActiveTab] = useState<Tab>('overview')
  const [selectedTrack, setSelectedTrack] = useState(profile.selected_track ?? null)
  const joinDate = new Date(profile.created_at).toLocaleDateString('en-US', {
    month: 'short', year: 'numeric',
  })

  const stats = [
    { label: 'rank',   value: `#${profile.global_rank}` },
    { label: 'score',  value: profile.total_score.toLocaleString() },
    { label: 'solved', value: String(profile.problems_solved) },
    { label: 'streak', value: `${profile.streak_days}d` },
  ]

  const tableStats = [
    { label: 'problems_attempted', value: profile.problems_attempted },
    { label: 'problems_solved',    value: profile.problems_solved },
    { label: 'streak_current',     value: `${profile.streak_days} days` },
    { label: 'streak_longest',     value: `${profile.longest_streak} days` },
    { label: 'total_score',        value: profile.total_score.toLocaleString() },
    { label: 'global_rank',        value: `#${profile.global_rank}` },
  ]

  return (
    <div className="space-y-5">
      {/* Header card */}
      <div className="border border-[var(--border)] rounded-lg p-5 flex items-start gap-5 bg-[var(--surface-1)]">
        <div className="w-16 h-16 bg-[var(--surface-2)] overflow-hidden flex-shrink-0 border border-[var(--border)] rounded-md">
          {profile.avatar_url && (
            <Image src={profile.avatar_url} alt={profile.username} width={64} height={64} className="grayscale" />
          )}
        </div>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-3 mb-1">
            <h1 className="text-base font-bold text-[var(--black)]">{profile.username}</h1>
            {profile.tier === 'pro' && (
              <span className="text-[9px] px-1.5 border border-[var(--purple-border)] text-[var(--purple)] bg-[var(--purple-dim)]">
                pro
              </span>
            )}
            {selectedTrack && (
              <span className="text-[9px] px-1.5 border border-[var(--border)] text-[var(--text-3)] hidden sm:inline">
                📍 {selectedTrack.replace(/_/g, ' ')}
              </span>
            )}
          </div>
          <div className="text-[10px] text-[var(--text-3)] mb-4">joined {joinDate}</div>
          <div className="grid grid-cols-4 gap-4">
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
              className={`px-4 py-2 text-[11px] border-b-2 -mb-px transition-colors ${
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
        {/* Skill Radar */}
        <div className="border border-[var(--border)] rounded-lg p-5 bg-[var(--surface)]">
          <div className="text-[10px] text-[var(--text-3)] uppercase tracking-widest mb-4">skill_radar</div>
          <SkillRadar skills={profile.skill_breakdown || []} />
        </div>

        {/* Stats table */}
        <div className="border border-[var(--border)] rounded-lg p-5 bg-[var(--surface)]">
          <div className="text-[10px] text-[var(--text-3)] uppercase tracking-widest mb-4">statistics</div>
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

        {/* Streak calendar */}
        <div className="border border-[var(--border)] rounded-lg bg-[var(--surface)] p-5 md:col-span-2">
          <div className="text-[10px] text-[var(--text-3)] uppercase tracking-widest mb-4">activity_calendar</div>
          <StreakCalendar
            calendar={calendarDays}
            streakDays={profile.streak_days}
            longestStreak={profile.longest_streak}
          />
        </div>

        {/* Topic breakdown */}
        {profile.skill_breakdown && profile.skill_breakdown.length > 0 && (
          <div className="border border-[var(--border)] rounded-lg bg-[var(--surface)] md:col-span-2 overflow-hidden">
            <div className="px-5 py-3 border-b border-[var(--border)] bg-[var(--surface-1)]">
              <span className="text-[10px] text-[var(--text-3)] uppercase tracking-widest">topic_breakdown</span>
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
