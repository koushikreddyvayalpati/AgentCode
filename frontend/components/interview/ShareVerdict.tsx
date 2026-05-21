'use client'

/**
 * ShareVerdict — post-interview share CTA.
 *
 * Drives organic growth: a candidate who scored well will share to LinkedIn /
 * X / their group chat — every share is a free top-of-funnel impression. We
 * generate a pre-filled tweet/share intent so the user doesn’t have to type.
 *
 * No tracking parameters yet — when we wire analytics we’ll add `?ref=xxx` so
 * we can measure share-driven signups, but the share works without it today.
 *
 * Hidden behind the `referral-share` flag so we can A/B-test removing it.
 */

import { useState } from 'react'
import { useFlag } from '@/lib/flags'

interface Props {
  score:    number
  verdict:  string
  problemTitle: string
}

export default function ShareVerdict({ score, verdict, problemTitle }: Props) {
  const enabled = useFlag('referral-share')
  const [copied, setCopied] = useState(false)
  if (!enabled) return null

  const verdictLabel = verdict.replace(/_/g, ' ')
  const text = `I just scored ${score}/100 (${verdictLabel}) on "${problemTitle}" on AgentCode — practising real agentic-AI interview problems with AI grading.`
  const url  = typeof window !== 'undefined' ? `${window.location.origin}` : 'https://agentcode.io'

  function copyLink() {
    if (typeof navigator === 'undefined') return
    navigator.clipboard.writeText(`${text} ${url}`).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    })
  }

  const tweetHref    = `https://twitter.com/intent/tweet?text=${encodeURIComponent(text)}&url=${encodeURIComponent(url)}`
  const linkedInHref = `https://www.linkedin.com/sharing/share-offsite/?url=${encodeURIComponent(url)}`

  return (
    <div className="card card-body shadow-sm" aria-label="Share your verdict">
      <h3 className="text-base font-semibold mb-1">Share your result</h3>
      <p className="text-sm text-[var(--text-3)] mb-4">
        Help other engineers find AgentCode. Every share gets us one step closer to a richer leaderboard.
      </p>
      <div className="flex flex-wrap gap-2">
        <a href={tweetHref}    target="_blank" rel="noopener noreferrer" className="btn-secondary btn-sm">Share on X</a>
        <a href={linkedInHref} target="_blank" rel="noopener noreferrer" className="btn-secondary btn-sm">Share on LinkedIn</a>
        <button onClick={copyLink} className="btn-ghost btn-sm" aria-live="polite">
          {copied ? 'Copied!' : 'Copy link'}
        </button>
      </div>
    </div>
  )
}
