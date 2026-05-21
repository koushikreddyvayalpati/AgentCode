'use client'

import { useMemo, useEffect, useState } from 'react'
import { RadarChart, PolarGrid, PolarAngleAxis, Radar, ResponsiveContainer } from 'recharts'
import type { SkillEntry } from '@/lib/api'

interface Props {
  skills: SkillEntry[]
}

const topicLabel: Record<string, string> = {
  react_agent:        'ReAct',
  tool_use:           'Tools',
  prompt_engineering: 'Prompts',
  memory_systems:     'Memory',
  multi_agent:        'Multi-Agent',
  evaluation:         'Eval',
  safety_guardrails:  'Safety',
  production_scaling: 'Scaling',
  rag:                'RAG',
  workflow_design:    'Workflow',
}

/** Read a CSS custom property from :root at runtime so Recharts (which uses inline SVG
 *  attributes, not CSS classes) respects the active theme token. */
function getCssVar(name: string, fallback: string): string {
  if (typeof window === 'undefined') return fallback
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback
}

export default function SkillRadar({ skills }: Props) {
  // Re-read colours whenever the data-theme attribute changes (dark/light toggle).
  const [theme, setTheme] = useState<string>('light')
  useEffect(() => {
    const read = () => setTheme(document.documentElement.dataset.theme ?? 'light')
    read()
    const obs = new MutationObserver(read)
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    return () => obs.disconnect()
  }, [])

  // Re-derive colour tokens when theme changes.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const gridColor  = useMemo(() => getCssVar('--border',   '#e4e4e4'), [theme])
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const tickColor  = useMemo(() => getCssVar('--text-3',   '#94a3b8'), [theme])
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const radarColor = useMemo(() => getCssVar('--blue',     '#6366f1'), [theme])

  const data = useMemo(() => skills.map(s => ({
    topic:    topicLabel[s.topic] || s.topic,
    score:    s.score,
    fullMark: 100,
  })), [skills])

  if (data.length === 0) {
    return (
      <div className="text-center py-8">
        <p className="text-[var(--text-3)] text-sm">
          Submit answers to build your skill radar
        </p>
      </div>
    )
  }

  return (
    <ResponsiveContainer width="100%" height={300}>
      <RadarChart data={data}>
        <PolarGrid stroke={gridColor} />
        <PolarAngleAxis
          dataKey="topic"
          tick={{ fill: tickColor, fontSize: 11, fontFamily: 'var(--font-mono, monospace)' }}
        />
        <Radar
          name="Score"
          dataKey="score"
          stroke={radarColor}
          fill={radarColor}
          fillOpacity={0.15}
          strokeWidth={2}
        />
      </RadarChart>
    </ResponsiveContainer>
  )
}
