'use client'

import { useState, useRef, useCallback } from 'react'
import { useSession } from 'next-auth/react'
import { users, TRACK_CATEGORIES, TRACK_COMPANIES } from '@/lib/api'

interface Props {
  currentTrack: string | null
  onUpdate?: (track: string | null) => void
}

const CATEGORY_DESCRIPTIONS: Record<string, string> = {
  react_agent:        'Build reasoning + acting loops, plan-execute cycles',
  tool_use:           'Connect LLMs to APIs, functions, and external services',
  prompt_engineering: 'Craft instructions that reliably guide model behaviour',
  memory_systems:     'Short-term, long-term, episodic and semantic memory',
  multi_agent:        'Orchestrate fleets of specialised agents',
  evaluation:         'Measure, score and improve agentic pipelines',
  safety_guardrails:  'Prevent prompt injection, hallucination and misuse',
  production_scaling: 'Latency, cost, observability and reliability at scale',
  rag:                'Retrieval-augmented generation and grounding',
  workflow_design:    'DAGs, state machines and deterministic agent flows',
}

// Debounce delay: user must stop clicking for 600ms before we write to the DB.
// Without this, every click fires a ~350ms Supabase round-trip immediately.
const DEBOUNCE_MS = 600

export default function RoadmapSelector({ currentTrack, onUpdate }: Props) {
  const token = useSession().data?.accessToken
  const [selected, setSelected]   = useState<string | null>(currentTrack)
  const [saving,   setSaving]     = useState(false)
  const [saved,    setSaved]      = useState(false)
  const [error,    setError]      = useState(false)

  // Ref holds the pending debounce timer so we can cancel it on rapid clicks.
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  // Ref holds the last intended value so the debounced write uses the most recent selection.
  const pendingRef  = useRef<string | null>(currentTrack)

  const persistTrack = useCallback(async (track: string | null) => {
    if (!token) return
    setSaving(true)
    setSaved(false)
    setError(false)
    try {
      await users.updateTrack(token, track ?? '')
      setSaved(true)
      onUpdate?.(track)
      setTimeout(() => setSaved(false), 2000)
    } catch (e) {
      console.error('track update failed', e)
      setError(true)
      // Revert UI to last persisted value on failure.
      setSelected(currentTrack)
      setTimeout(() => setError(false), 3000)
    } finally {
      setSaving(false)
    }
  }, [token, onUpdate, currentTrack])

  function handleSelect(track: string) {
    const next = selected === track ? null : track   // toggle off if same
    setSelected(next)
    pendingRef.current = next
    setSaved(false)

    // Cancel any pending debounced write and start a fresh timer.
    if (debounceRef.current) clearTimeout(debounceRef.current)
    debounceRef.current = setTimeout(() => {
      persistTrack(pendingRef.current)
    }, DEBOUNCE_MS)
  }

  return (
    <div className="border border-[var(--border)] bg-[var(--surface)]">
      <div className="px-5 py-3 border-b border-[var(--border)] bg-[var(--surface-1)] flex items-center justify-between">
        <div>
          <span className="text-[10px] text-[var(--text-3)] uppercase tracking-widest">roadmap</span>
          {selected && (
            <span className="ml-3 text-[10px] text-[var(--green)] border border-[var(--green-border)] bg-[var(--green-dim)] rounded-md px-1.5 py-0.5">
              {[...TRACK_CATEGORIES, ...TRACK_COMPANIES].find(t => t.value === selected)?.label ?? selected}
            </span>
          )}
        </div>
        {saving && (
          <span className="text-[9px] text-[var(--text-3)] animate-pulse">saving…</span>
        )}
        {saved && !saving && (
          <span className="text-[9px] text-[var(--green)]">✓ saved</span>
        )}
        {error && (
          <span className="text-[9px] text-[var(--red)]">save failed — retry</span>
        )}
      </div>

      <div className="p-5 space-y-5">
        {/* Skill tracks */}
        <div>
          <div className="text-[9px] text-[var(--text-3)] uppercase tracking-widest mb-3">
            skill tracks
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {TRACK_CATEGORIES.map(t => {
              const isActive = selected === t.value
              return (
                <button
                  key={t.value}
                  onClick={() => handleSelect(t.value)}
                  disabled={saving}
                  className={`text-left px-3 py-2.5 border transition-colors disabled:opacity-50 ${
                    isActive
                      ? 'border-[var(--black)] bg-[var(--surface-2)]'
                      : 'border-[var(--border)] hover:border-[var(--text-2)] bg-[var(--surface)]'
                  }`}
                >
                  <div className="flex items-center gap-2 mb-1">
                    {isActive && <div className="w-1.5 h-1.5 rounded-full bg-[var(--green)] shrink-0" />}
                    <span className={`text-xs font-medium ${isActive ? 'text-[var(--black)]' : 'text-[var(--text-2)]'}`}>
                      {t.label}
                    </span>
                  </div>
                  <div className="text-[9px] text-[var(--text-3)] leading-relaxed">
                    {CATEGORY_DESCRIPTIONS[t.value]}
                  </div>
                </button>
              )
            })}
          </div>
        </div>

        {/* Company tracks */}
        <div>
          <div className="text-[9px] text-[var(--text-3)] uppercase tracking-widest mb-3">
            company tracks
          </div>
          <div className="flex flex-wrap gap-2">
            {TRACK_COMPANIES.map(t => {
              const isActive = selected === t.value
              return (
                <button
                  key={t.value}
                  onClick={() => handleSelect(t.value)}
                  disabled={saving}
                  className={`px-3 py-1.5 text-xs border transition-colors disabled:opacity-50 ${
                    isActive
                      ? 'border-[var(--black)] bg-[var(--surface-2)] text-[var(--black)]'
                      : 'border-[var(--border)] text-[var(--text-3)] hover:border-[var(--text-2)] hover:text-[var(--text-2)]'
                  }`}
                >
                  {isActive && <span className="mr-1.5 text-[var(--green)]">✓</span>}
                  {t.label}
                </button>
              )
            })}
          </div>
          <p className="mt-2 text-[9px] text-[var(--text-3)]">
            Company tracks filter problems by which firms are known to ask them.
          </p>
        </div>

        {selected && (
          <button
            onClick={() => handleSelect(selected)}
            disabled={saving}
            className="text-[10px] text-[var(--text-3)] hover:text-[var(--red)] transition-colors disabled:opacity-50"
          >
            ✕ clear roadmap
          </button>
        )}
      </div>
    </div>
  )
}
