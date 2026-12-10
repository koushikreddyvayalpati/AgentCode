'use client'

import { useState } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import type { CalendarDay } from '@/lib/api'

interface Props {
  calendar: CalendarDay[]
  today: string
  isSelf: boolean
}

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
const MONTH_FORMAT = new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' })
const DAY_FORMAT = new Intl.DateTimeFormat('en-US', { dateStyle: 'full', timeZone: 'UTC' })
const LEVEL_COLORS = [
  'var(--surface-3)',
  'color-mix(in srgb, var(--green) 35%, var(--surface-2))',
  'color-mix(in srgb, var(--green) 55%, var(--surface-2))',
  'color-mix(in srgb, var(--green) 75%, var(--surface-2))',
  'var(--green)',
]

function isoDay(date: Date) {
  return date.toISOString().slice(0, 10)
}

export default function StreakCalendar({ calendar, today, isSelf }: Props) {
  const [monthOffset, setMonthOffset] = useState(0)
  const [selectedDate, setSelectedDate] = useState<string | null>(null)
  const now = new Date(`${today}T00:00:00Z`)
  const year = now.getUTCFullYear()
  const month = now.getUTCMonth()
  const earliest = new Date(Date.UTC(year, month, now.getUTCDate() - 364))
  const firstDay = new Date(Date.UTC(year, month + monthOffset, 1))
  const lastDay = new Date(Date.UTC(year, month + monthOffset + 1, 0))
  const active = calendar.filter(day => day.level > 0)
  const byDate = new Map(active.map(day => [day.date, day]))
  const monthActivity = active.filter(day => day.date.startsWith(isoDay(firstDay).slice(0, 7)))
  const selected = selectedDate ? byDate.get(selectedDate) : monthActivity.at(-1)
  const leadingDays = (firstDay.getUTCDay() + 6) % 7

  function changeMonth(offset: number) {
    setMonthOffset(offset)
    setSelectedDate(null)
  }

  return (
    <section aria-label="Activity calendar" className="space-y-4">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <div>
          <h2 className="text-lg font-semibold text-[var(--text)]">Activity calendar</h2>
          <p className="text-sm text-[var(--text-2)]">{active.length} active {active.length === 1 ? 'day' : 'days'} in the last 365 days</p>
        </div>
        <span className="text-xs text-[var(--text-2)]">Dates in UTC</span>
      </div>

      <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_minmax(11rem,0.6fr)]">
        <div>
          <div className="mb-2 flex items-center justify-between gap-2">
            <button type="button" onClick={() => changeMonth(monthOffset - 1)}
              disabled={earliest >= firstDay} aria-label="Previous month"
              className="grid size-9 place-items-center rounded-md border border-[var(--border)] hover:bg-[var(--surface-2)] disabled:opacity-40">
              <ChevronLeft size={17} aria-hidden="true" />
            </button>
            <h3 aria-live="polite" className="text-sm font-semibold text-[var(--text)]">{MONTH_FORMAT.format(firstDay)}</h3>
            <button type="button" onClick={() => changeMonth(monthOffset + 1)}
              disabled={monthOffset === 0} aria-label="Next month"
              className="grid size-9 place-items-center rounded-md border border-[var(--border)] hover:bg-[var(--surface-2)] disabled:opacity-40">
              <ChevronRight size={17} aria-hidden="true" />
            </button>
          </div>
          <div className="grid grid-cols-7 gap-1 text-center">
            {WEEKDAYS.map(day => <span key={day} className="py-1 text-[11px] text-[var(--text-2)]">{day}</span>)}
            {Array.from({ length: leadingDays }, (_, index) => <span key={`blank-${index}`} aria-hidden="true" />)}
            {Array.from({ length: lastDay.getUTCDate() }, (_, index) => {
              const date = new Date(Date.UTC(year, month + monthOffset, index + 1))
              const iso = isoDay(date)
              const item = byDate.get(iso)
              const cell = 'flex min-h-9 items-center justify-center gap-1 rounded-md text-xs tabular-nums'
              if (item) {
                const count = item.problems_solved + (item.interviews_completed ?? 0)
                return (
                  <button key={iso} type="button" onClick={() => setSelectedDate(iso)} aria-pressed={selected?.date === iso}
                    aria-label={`${DAY_FORMAT.format(date)}, ${count} ${count === 1 ? 'activity' : 'activities'}`}
                    aria-current={iso === today ? 'date' : undefined}
                    className={`${cell} border border-[var(--green-border)] bg-[var(--green-dim)] text-[var(--text)] hover:border-[var(--green)] aria-pressed:ring-2 aria-pressed:ring-inset aria-pressed:ring-[var(--green)]`}>
                    {index + 1}
                    <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full" style={{ background: LEVEL_COLORS[item.level] }} />
                  </button>
                )
              }
              return (
                <span key={iso} aria-current={iso === today ? 'date' : undefined}
                  className={`${cell} ${iso === today ? 'border border-[var(--brand)] font-semibold text-[var(--text)]' : 'bg-[var(--surface-2)] text-[var(--text-2)]'} ${date < earliest || date > now ? 'opacity-35' : ''}`}>
                  {index + 1}
                </span>
              )
            })}
          </div>
        </div>

        <div className="rounded-md border border-[var(--border)] bg-[var(--surface-1)] p-4" aria-live="polite">
          {selected ? (
            <>
              <h3 className="mb-3 text-sm font-semibold text-[var(--text)]">{DAY_FORMAT.format(new Date(`${selected.date}T00:00:00Z`))}</h3>
              <dl className="space-y-2 text-sm text-[var(--text-2)]">
                <div className="flex justify-between gap-3"><dt>Graded submissions</dt><dd>{selected.problems_solved}</dd></div>
                {isSelf && <div className="flex justify-between gap-3"><dt>Completed interviews</dt><dd>{selected.interviews_completed ?? 0}</dd></div>}
              </dl>
            </>
          ) : (
            <p className="text-sm text-[var(--text-2)]">
              {isSelf
                ? 'No activity this month. Graded submissions and completed interviews appear here.'
                : 'No graded submissions this month.'}
            </p>
          )}
        </div>
      </div>
    </section>
  )
}
