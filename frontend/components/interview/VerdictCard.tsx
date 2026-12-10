'use client'

import { useState } from 'react'
import Link from 'next/link'
import { ArrowLeft, ArrowRight, ChevronDown } from 'lucide-react'
import { TRACK_CATEGORIES, type InterviewSession } from '@/lib/api'
import ShareVerdict from '@/components/interview/ShareVerdict'
import TranscriptDownload from '@/components/interview/TranscriptDownload'

interface Props {
  session: InterviewSession
  onRetake: () => void
}

const VERDICT = {
  strong_hire: { label: 'Strong hire', color: 'var(--green)', bg: 'var(--green-dim)', border: 'var(--green-border)' },
  hire: { label: 'Hire', color: 'var(--green)', bg: 'var(--green-dim)', border: 'var(--green-border)' },
  borderline: { label: 'Borderline', color: 'var(--yellow)', bg: 'var(--yellow-dim)', border: 'var(--yellow-border)' },
  no_hire: { label: 'No hire', color: 'var(--red)', bg: 'var(--red-dim)', border: 'var(--red-border)' },
}

function humanize(value: string) {
  const label = value.replace(/[_-]+/g, ' ').trim()
  return label.charAt(0).toUpperCase() + label.slice(1)
}

function duration(seconds: number) {
  const whole = Math.max(0, Math.floor(seconds))
  const minutes = Math.floor(whole / 60)
  const remainder = whole % 60
  return minutes === 0 ? `${remainder}s` : `${minutes}m ${remainder.toString().padStart(2, '0')}s`
}

export default function VerdictCard({ session, onRetake }: Props) {
  const [transcriptOpen, setTranscriptOpen] = useState(false)
  const score = session.final_score
  const outcome = session.verdict ? VERDICT[session.verdict] : undefined
  const question = session.problem
  const title = question?.title || humanize(session.problem_slug ?? 'Mock interview')
  const topic = TRACK_CATEGORIES.find(category => category.value === question?.category)?.label
    ?? (question?.category ? humanize(question.category) : undefined)
  const transcript = session.transcript ?? []
  const userTurns = transcript.filter(turn => turn.role === 'user')
  const nudges = userTurns.filter(turn => turn.is_nudge).length
  const scoreEntries = Object.entries(session.dimension_scores ?? {})
    .sort(([left], [right]) => left.localeCompare(right))
  const feedback = session.feedback
  const strengths = feedback?.strengths ?? []
  const improvements = feedback?.improvements ?? []
  const ended = session.ended_at ? new Date(session.ended_at) : null
  const date = ended && Number.isFinite(ended.getTime())
    ? new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'UTC' }).format(ended) : null

  const hasFeedback = Boolean(session.verdict_reason || strengths.length || improvements.length || feedback?.next_step)

  return (
    <div className="space-y-4 sm:space-y-5">
      <Link href="/interview" className="inline-flex items-center gap-2 text-sm font-medium text-[var(--text-2)] underline-offset-4 hover:underline">
        <ArrowLeft size={16} aria-hidden="true" /> Interview questions
      </Link>

      <header className="flex flex-col gap-4 rounded-lg border border-[var(--border)] bg-[var(--surface-1)] p-4 sm:p-6 md:flex-row md:items-center md:justify-between">
        <div className="min-w-0">
          <p className="text-xs font-semibold text-[var(--text-2)]">Interview results</p>
          <h1 className="mt-1 text-2xl font-semibold leading-tight tracking-tight text-[var(--text)] sm:text-3xl">{title}</h1>
          <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-[var(--text-2)]">
            {question?.difficulty && <span className="capitalize">{question.difficulty}</span>}
            {question?.type && <span className="capitalize">{question.type}</span>}
            {topic && <span>{topic}</span>}
            {date && ended && <time dateTime={ended.toISOString()}>{date}</time>}
          </div>
        </div>
        <div className="flex shrink-0 items-center justify-between gap-5 self-start rounded-lg border border-[var(--border)] px-4 py-2.5 md:self-center"
          style={{ background: outcome?.bg ?? 'var(--surface-2)', borderColor: outcome?.border }} aria-label="Overall verdict">
          <span className="text-sm font-semibold" style={{ color: outcome?.color }}>{outcome?.label ?? 'Verdict unavailable'}</span>
          {typeof score === 'number' && <p className="whitespace-nowrap font-semibold tabular-nums text-[var(--text)]"><span className="text-3xl tracking-tight">{score}</span><span className="ml-1 text-sm text-[var(--text-2)]">/ 100</span></p>}
        </div>
      </header>

      <div className={`grid items-start gap-4 ${hasFeedback ? 'lg:grid-cols-[minmax(0,1.65fr)_minmax(19rem,1fr)]' : ''}`}>
        {hasFeedback && (
          <section aria-labelledby="result-feedback" className="min-w-0 space-y-5 rounded-lg border border-[var(--border)] bg-[var(--surface-1)] p-4 sm:p-6">
            <div>
              <h2 id="result-feedback" className="text-lg font-semibold text-[var(--text)]">Interview feedback</h2>
              {session.verdict_reason && <p className="mt-2 whitespace-pre-wrap break-words text-sm leading-relaxed text-[var(--text-2)]">{session.verdict_reason}</p>}
            </div>
            {(strengths.length > 0 || improvements.length > 0) && (
              <div className={`grid gap-5 border-t border-[var(--border)] pt-4 ${strengths.length > 0 && improvements.length > 0 ? 'sm:grid-cols-2' : ''}`}>
                {strengths.length > 0 && <FeedbackList title="What went well" items={strengths} />}
                {improvements.length > 0 && <FeedbackList title="Where to improve" items={improvements} />}
              </div>
            )}
            {feedback?.next_step && (
              <div className="rounded-md border border-[var(--brand-border)] bg-[var(--brand-soft)] px-4 py-3">
                <h3 className="font-semibold text-[var(--text)]">What to practice next</h3>
                <p className="mt-1 break-words text-sm leading-relaxed text-[var(--text-2)]">{feedback.next_step}</p>
              </div>
            )}
          </section>
        )}

        <aside aria-label="Scores and session details" className="min-w-0 overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--surface-1)]">
          {scoreEntries.length > 0 && (
            <section className="p-4 sm:p-5">
              <h2 className="mb-4 text-lg font-semibold text-[var(--text)]">Rubric breakdown</h2>
              <dl className={`grid gap-3.5 ${hasFeedback ? 'sm:grid-cols-2 lg:grid-cols-1' : 'sm:grid-cols-2 lg:grid-cols-3'}`}>
                {scoreEntries.map(([name, raw]) => {
                  const value = Math.max(0, Math.min(100, raw))
                  return (
                    <div key={name} className="min-w-0">
                      <div className="mb-1.5 flex items-baseline justify-between gap-3 text-sm">
                        <dt className="break-words font-medium text-[var(--text)]">{humanize(name)}</dt>
                        <dd className="shrink-0 tabular-nums text-[var(--text-2)]">{value}/100</dd>
                      </div>
                      <div className="h-1.5 overflow-hidden rounded-full bg-[var(--surface-3)]" aria-hidden="true">
                        <div className="h-full rounded-full bg-[var(--brand)]" style={{ width: `${value}%` }} />
                      </div>
                    </div>
                  )
                })}
              </dl>
            </section>
          )}
          <dl aria-label="Session details" className={`grid grid-cols-3 divide-x divide-[var(--border)] bg-[var(--surface)] text-sm ${scoreEntries.length ? 'border-t border-[var(--border)]' : ''}`}>
            <div className="p-3"><dt className="text-xs text-[var(--text-2)]">Time used</dt><dd className="mt-1 font-semibold tabular-nums">{typeof session.time_used_secs === 'number' ? duration(session.time_used_secs) : '—'}</dd></div>
            <div className="p-3"><dt className="text-xs text-[var(--text-2)]">Answers</dt><dd className="mt-1 font-semibold tabular-nums">{userTurns.length - nudges}</dd></div>
            <div className="p-3"><dt className="text-xs text-[var(--text-2)]">Nudges</dt><dd className="mt-1 font-semibold tabular-nums">{nudges}</dd></div>
          </dl>
        </aside>
      </div>

      <section aria-labelledby="result-transcript" className="rounded-lg border border-[var(--border)] bg-[var(--surface-1)]">
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <h2 id="result-transcript" className="text-lg font-semibold text-[var(--text)]">Transcript</h2>
          <TranscriptDownload sessionId={session.id} />
        </div>
        {transcript.length > 0 && (
          <details className="group border-t border-[var(--border)]" onToggle={event => setTranscriptOpen(event.currentTarget.open)}>
            <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 px-4 py-2 text-sm font-medium text-[var(--text)] hover:bg-[var(--surface-2)] sm:px-6 [&::-webkit-details-marker]:hidden">
              Read conversation <ChevronDown size={17} className="shrink-0 group-open:rotate-180" aria-hidden="true" />
            </summary>
            {transcriptOpen && (
              <ol className="max-h-[30rem] space-y-3 overflow-auto border-t border-[var(--border)] p-4 sm:p-6">
                {transcript.map((entry, index) => (
                  <li key={`${entry.ts}-${index}`} className="rounded-md bg-[var(--surface)] px-4 py-3 text-sm">
                    <p className="mb-1 font-semibold text-[var(--text)]">{entry.role === 'user' ? (entry.is_nudge ? 'You · nudge request' : 'You') : 'Interviewer'}</p>
                    <p className="whitespace-pre-wrap break-words leading-relaxed text-[var(--text-2)]">{entry.content}</p>
                  </li>
                ))}
              </ol>
            )}
          </details>
        )}
      </section>

      <div className="flex flex-wrap gap-3">
        <button type="button" onClick={onRetake} className="btn-primary">Practice this question again <ArrowRight size={16} aria-hidden="true" /></button>
        <Link href="/leaderboard" className="btn-secondary">View practice rankings</Link>
      </div>
      {typeof score === 'number' && session.verdict && <ShareVerdict score={score} verdict={session.verdict} problemTitle={title} />}
    </div>
  )
}

function FeedbackList({ title, items }: { title: string; items: string[] }) {
  return (
    <div className="min-w-0">
      <h3 className="mb-2 font-semibold text-[var(--text)]">{title}</h3>
      <ul className="list-disc space-y-2 pl-5 text-sm leading-relaxed text-[var(--text-2)]">
        {items.map((item, index) => <li key={`${index}-${item}`} className="break-words">{item}</li>)}
      </ul>
    </div>
  )
}
