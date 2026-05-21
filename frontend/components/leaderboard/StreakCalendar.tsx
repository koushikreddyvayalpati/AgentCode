'use client'

import { memo, useMemo } from 'react'
import type { CalendarDay } from '@/lib/api'

interface Props {
  calendar: CalendarDay[]
  /** User's current streak (displayed in header) */
  streakDays?: number
  /** User's longest streak */
  longestStreak?: number
}

// Level → CSS background colour matching globals.css token names
const LEVEL_COLOR: Record<number, string> = {
  0: 'var(--surface-2, #e4e7ea)',
  1: 'var(--green-dim, #b7f3c8)',
  2: '#6bd48b',
  3: '#3bba6d',
  4: 'var(--green, #22a350)',
}

const DAY_LABELS = ['', 'Mon', '', 'Wed', '', 'Fri', '']
const MONTH_NAMES = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec']

// Build a 52-week grid anchored to today.
// Each cell is either a CalendarDay (active) or null (no submission / future).
function buildGrid(calendar: CalendarDay[]): {
  weeks: (CalendarDay | null)[][]
  monthLabels: { label: string; colIndex: number }[]
} {
  const today = new Date()
  today.setHours(0, 0, 0, 0)

  // Start from 364 days ago (52 weeks * 7 days - 1 + offset to Monday)
  const start = new Date(today)
  start.setDate(today.getDate() - 364)
  // Rewind to Monday of that week
  const dayOfWeek = (start.getDay() + 6) % 7 // Mon=0..Sun=6
  start.setDate(start.getDate() - dayOfWeek)

  const byDate = new Map<string, CalendarDay>()
  for (const d of calendar) {
    byDate.set(d.date, d)
  }

  const weeks: (CalendarDay | null)[][] = []
  const monthLabels: { label: string; colIndex: number }[] = []
  let lastMonth = -1

  // Format a Date as YYYY-MM-DD using LOCAL components — not
  // cursor.toISOString().slice(0,10), which is UTC and silently shifts dates
  // by one when the user is east of UTC (e.g. IST, CET). Backend stores
  // streak_date as CURRENT_DATE in server timezone (UTC on Supabase), so we
  // want to match against the user's locally-perceived day. Using local
  // components here keeps the cell aligned with what the user sees as "today".
  const localISO = (d: Date): string => {
    const y = d.getFullYear()
    const m = String(d.getMonth() + 1).padStart(2, '0')
    const day = String(d.getDate()).padStart(2, '0')
    return `${y}-${m}-${day}`
  }

  const cursor = new Date(start)
  for (let w = 0; w < 53; w++) {
    const week: (CalendarDay | null)[] = []
    for (let d = 0; d < 7; d++) {
      const iso = localISO(cursor)
      if (cursor > today) {
        week.push(null)
      } else {
        week.push(byDate.get(iso) ?? { date: iso, problems_solved: 0, score_earned: 0, level: 0 })
      }
      if (d === 0 && cursor.getMonth() !== lastMonth && cursor <= today) {
        lastMonth = cursor.getMonth()
        monthLabels.push({ label: MONTH_NAMES[lastMonth], colIndex: w })
      }
      cursor.setDate(cursor.getDate() + 1)
    }
    weeks.push(week)
  }

  return { weeks, monthLabels }
}

const StreakCalendar = memo(function StreakCalendar({ calendar, streakDays = 0, longestStreak = 0 }: Props) {
  const { weeks, monthLabels } = useMemo(() => buildGrid(calendar), [calendar])

  const totalProblems = useMemo(
    () => calendar.reduce((sum, d) => sum + d.problems_solved, 0),
    [calendar]
  )
  const activeDays = useMemo(
    () => calendar.filter(d => d.problems_solved > 0).length,
    [calendar]
  )

  return (
    <div className="space-y-3">
      {/* Stats strip */}
      <div className="flex flex-wrap items-center gap-x-6 gap-y-1 text-[11px] text-[var(--text-3)]">
        <span>
          <span className="text-[var(--text-2)] font-semibold">{streakDays}</span> day streak
        </span>
        <span>
          <span className="text-[var(--text-2)] font-semibold">{longestStreak}</span> longest
        </span>
        <span>
          <span className="text-[var(--text-2)] font-semibold">{activeDays}</span> active days
        </span>
        <span>
          <span className="text-[var(--text-2)] font-semibold">{totalProblems}</span> problems (last year)
        </span>
      </div>

      {/* Calendar grid */}
      <div className="overflow-x-auto">
        <div style={{ minWidth: 680 }}>
          {/* Month labels */}
          <div
            className="flex mb-1"
            style={{ paddingLeft: '2rem' }}
          >
            {monthLabels.map(({ label, colIndex }, i) => {
              const prevCol = i > 0 ? monthLabels[i - 1].colIndex : 0
              const gap = colIndex - prevCol
              return (
                <span
                  key={`${label}-${colIndex}`}
                  className="text-[9px] text-[var(--text-3)] select-none"
                  style={{ flex: `${i === 0 ? colIndex : gap} 0 0` }}
                >
                  {label}
                </span>
              )
            })}
          </div>

          {/* Day-of-week labels + grid */}
          <div className="flex gap-0.5">
            {/* Row labels */}
            <div className="flex flex-col gap-0.5 mr-1" style={{ width: '1.75rem' }}>
              {DAY_LABELS.map((label, i) => (
                <div
                  key={i}
                  className="text-[8px] text-[var(--text-3)] leading-none select-none"
                  style={{ height: 11, display: 'flex', alignItems: 'center' }}
                >
                  {label}
                </div>
              ))}
            </div>

            {/* Columns = weeks */}
            <div className="flex gap-0.5">
              {weeks.map((week, wi) => (
                <div key={wi} className="flex flex-col gap-0.5">
                  {week.map((day, di) => {
                    if (!day) {
                      return <div key={di} style={{ width: 11, height: 11 }} />
                    }
                    const color = LEVEL_COLOR[day.level] ?? LEVEL_COLOR[0]
                    const title =
                      day.problems_solved > 0
                        ? `${day.date}: ${day.problems_solved} problem${day.problems_solved !== 1 ? 's' : ''} solved`
                        : day.date
                    return (
                      <div
                        key={di}
                        title={title}
                        style={{
                          width: 11,
                          height: 11,
                          borderRadius: 2,
                          background: color,
                          cursor: day.problems_solved > 0 ? 'default' : 'default',
                        }}
                      />
                    )
                  })}
                </div>
              ))}
            </div>
          </div>

          {/* Legend */}
          <div className="flex items-center gap-1 mt-2 ml-8">
            <span className="text-[9px] text-[var(--text-3)] mr-1">Less</span>
            {[0, 1, 2, 3, 4].map(level => (
              <div
                key={level}
                style={{ width: 11, height: 11, borderRadius: 2, background: LEVEL_COLOR[level] }}
              />
            ))}
            <span className="text-[9px] text-[var(--text-3)] ml-1">More</span>
          </div>
        </div>
      </div>
    </div>
  )
})

export default StreakCalendar
