'use client'

/**
 * Scratchpad — Excalidraw-powered whiteboard for system-design problems.
 *
 * Why this exists:
 *   System-design questions ("design a multi-agent orchestration system",
 *   "diagram the tool-permission flow") are a core part of every senior
 *   AI-engineer loop. Candidates draw boxes-and-arrows on a real whiteboard
 *   in person; on Zoom they use Excalidraw / Miro. AgentCode is the only
 *   practice tool that pairs that whiteboard with AI grading.
 *
 * Design contract:
 *   - Loads ONLY when opened (dynamic import) — Excalidraw bundle is ~600 kB.
 *   - Drawing is local-only on free tier; the snapshot is *not* sent to the
 *     interviewer. Pro tier (in a follow-up patch) can attach the snapshot
 *     PNG to the next user turn so Claude can grade the diagram.
 *   - Open/close is fully controlled by the parent — keeps the active
 *     interview page aware of whether the user has the whiteboard up.
 */

import dynamic from 'next/dynamic'
import { useState } from 'react'

// Excalidraw v0.17 (currently installed) bundles its CSS inline into the
// component module — no separate `@excalidraw/excalidraw/index.css` import
// is needed. v0.18+ split the CSS into a sub-path export, so if you
// upgrade you'll need to add `import '@excalidraw/excalidraw/index.css'`
// back in here.

// Dynamic import: the Excalidraw module references `window` in its module
// scope, so importing at the top level breaks Next.js SSR. ssr:false defers
// loading to the browser. The ~600 kB chunk only ships when the user opens
// the scratchpad — interview page initial load remains fast.
const Excalidraw = dynamic(
  async () => (await import('@excalidraw/excalidraw')).Excalidraw,
  {
    ssr: false,
    loading: () => (
      <div className="flex items-center justify-center h-full text-sm text-[var(--text-3)]">
        Loading whiteboard…
      </div>
    ),
  },
)

interface Props {
  open: boolean
  onClose: () => void
}

export default function Scratchpad({ open, onClose }: Props) {
  // We retain the Excalidraw API instance only if the parent later wants to
  // export the scene (e.g., to attach a PNG to a Pro-tier interviewer turn).
  // Currently unused — kept for the Phase 3 attach-to-turn feature.
  const [, setApi] = useState<unknown>(null)

  if (!open) return null

  return (
    <div
      role="dialog"
      aria-label="Whiteboard scratchpad"
      aria-modal="false"
      className="absolute inset-0 z-30 flex flex-col bg-[var(--surface)] border-l border-[var(--border)]"
    >
      <div className="flex items-center justify-between px-4 py-2 border-b border-[var(--border)] bg-[var(--surface-1)] shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <span className="text-xs font-mono uppercase tracking-widest text-[var(--text-3)] shrink-0">Scratchpad</span>
          {/* Honest disclosure: the sketch is a thinking aid, not graded.
              Without this, candidates assume Claude sees their drawing and
              waste time perfecting the diagram instead of articulating the
              answer in writing — where the actual grading happens.            */}
          <span className="text-xs text-[var(--text-3)] truncate">
            Thinking aid · only your written / spoken answer is graded
          </span>
        </div>
        <button
          onClick={onClose}
          className="btn-ghost btn-sm shrink-0"
          aria-label="Close scratchpad"
        >
          Close
        </button>
      </div>
      <div className="flex-1 min-h-0">
        <Excalidraw
          /* No theme-prop binding yet — Excalidraw's theme system is its own
             ecosystem; we let it use its default (which respects OS dark
             scheme well enough). Forcing it to track our --text variable
             would require recompiling its CSS. Acceptable for v1.            */
          excalidrawAPI={(api) => setApi(api)}
          UIOptions={{
            canvasActions: {
              // Hide load/save panels — this is a transient sketch, not a
              // file the user owns. Keeping the UI minimal so it doesn't
              // compete with the interview chrome.
              loadScene: false,
              saveAsImage: false,
              saveToActiveFile: false,
              export: false,
              clearCanvas: true,
              changeViewBackgroundColor: false,
            },
          }}
        />
      </div>
    </div>
  )
}
