'use client'

import { memo, useEffect, useRef } from 'react'

/**
 * InterviewAvatar — stylized 2D face for the AI interviewer.
 *
 * Why 2D over photoreal: the uncanny valley is brutal during a stressful
 * interview. A clearly-stylized friendly face that lip-syncs to actual TTS
 * prosody feels MORE human than a 90%-real face that's slightly off — the
 * brain forgives stylization, not "almost-real."
 *
 * Animation sources (cheapest first):
 *   - Pure CSS keyframes  → blink, idle head sway, mouth resting wiggle
 *   - State-based attrs   → eye direction, eyebrow position, mouth base shape
 *   - One RAF loop        → jaw-drop / mouth aperture driven by live TTS amplitude
 *
 * State map:
 *   idle      — relaxed face, periodic blink, slow head sway
 *   listening — slightly raised brows (attentive), eyes locked forward, no blink delay
 *   thinking  — eyes look up-right (universal "thinking" cue), slight brow furrow
 *   speaking  — mouth morphs to amplitude in real-time, slight head bob
 *
 * Cost: zero recurring. AnalyserNode is passive in the audio graph; RAF only
 * runs while speaking; everything else is CSS. Updates `transform`/`d`/`ry`
 * which are GPU-friendly.
 */
interface Props {
  /** Visible only to screen readers — “Interviewer Jordan”. The face itself
   *  has no name letter; it's a face, not an avatar circle. */
  name: string
  /** Current state — drives expression + animation. */
  state: 'idle' | 'thinking' | 'listening' | 'speaking'
  /** Getter for live amplitude [0,1] from TTS analyser. Polled only when speaking. */
  getAmplitude?: () => number
  /** Render size in pixels. Defaults to 64 (header use). */
  size?: number
}

const InterviewAvatar = memo(function InterviewAvatar({
  name, state, getAmplitude, size = 64,
}: Props) {
  // Refs into the SVG so the RAF loop can mutate without re-rendering React.
  const mouthRef    = useRef<SVGEllipseElement | null>(null)
  const upperLipRef = useRef<SVGPathElement | null>(null)
  const headRef     = useRef<SVGGElement | null>(null)
  const rafRef      = useRef<number | null>(null)

  // RAF drives mouth aperture from live amplitude during `speaking`.
  useEffect(() => {
    if (state !== 'speaking' || !getAmplitude) return
    if (typeof window !== 'undefined' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      return
    }

    let smoothed = 0
    let bobPhase = 0
    const tick = () => {
      const a = getAmplitude()
      // Slew towards target so 60Hz amplitude jitter doesn't twitch the
      // mouth. 0.35 alpha = ~1-frame ease in real terms.
      smoothed = smoothed + (a - smoothed) * 0.35

      // Mouth aperture — ellipse rx stays constant, ry expands with vowels.
      // Floor at 1.2 so even at silence the mouth isn't pinched shut.
      const ry = 1.2 + smoothed * 6.5
      // Upper lip raises slightly with louder sounds (open-vowel cue).
      const lipLift = smoothed * 1.4

      if (mouthRef.current) {
        mouthRef.current.setAttribute('ry', String(ry))
      }
      if (upperLipRef.current) {
        // Two-control-point quadratic for upper lip; nudging Y gives an open-mouth cue
        upperLipRef.current.setAttribute(
          'd',
          `M 22 ${38 - lipLift} Q 32 ${36 - lipLift * 1.3} 42 ${38 - lipLift}`,
        )
      }
      // Subtle head bob — small vertical sway driven by amplitude envelope.
      // Use a phase counter so it keeps moving even during sustained tones.
      bobPhase += 0.04 + smoothed * 0.08
      if (headRef.current) {
        const bobY = Math.sin(bobPhase) * 0.6 * (0.3 + smoothed)
        headRef.current.setAttribute('transform', `translate(0 ${bobY.toFixed(2)})`)
      }

      rafRef.current = requestAnimationFrame(tick)
    }
    rafRef.current = requestAnimationFrame(tick)

    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current)
      // Reset mouth + head to neutral so a state flip doesn't leave us
      // stuck mid-vowel.
      if (mouthRef.current)    mouthRef.current.setAttribute('ry', '1.2')
      if (upperLipRef.current) upperLipRef.current.setAttribute('d', 'M 22 38 Q 32 36 42 38')
      if (headRef.current)     headRef.current.setAttribute('transform', 'translate(0 0)')
    }
  }, [state, getAmplitude])

  // Per-state non-RAF expression knobs. Eyes look in a direction;
  // eyebrows lift / furrow; mouth has a resting shape when not speaking.
  const expr = EXPRESSIONS[state]

  // Status ring colour matches the active state; visually anchors what
  // the face is doing without needing a separate badge.
  const ringColor = RING_COLOR[state]

  return (
    <div
      className="relative inline-block flex-shrink-0"
      style={{ width: size, height: size }}
      role="img"
      aria-label={`Interviewer ${name} — ${state}`}
    >
      {/* Halo — opacity already cycles via CSS for idle/listening; speaking
          deliberately leaves it static so attention goes to the face. */}
      <div
        aria-hidden
        className={`absolute inset-0 rounded-full ${
          state === 'idle'      ? 'animate-[ia-breathe_3.2s_ease-in-out_infinite]' :
          state === 'listening' ? 'animate-[ia-pulse_1.1s_ease-out_infinite]'      :
          ''
        }`}
        style={{
          background: `radial-gradient(circle, ${ringColor} 0%, transparent 65%)`,
          opacity: state === 'thinking' ? 0.25 : state === 'speaking' ? 0.45 : undefined,
          transform: 'scale(1.5)',
        }}
      />

      <svg
        viewBox="0 0 64 64"
        width={size}
        height={size}
        className="absolute inset-0 block"
        style={{
          filter: state === 'thinking' ? 'saturate(0.85)' : undefined,
          transition: 'filter 240ms ease-out',
        }}
        aria-hidden
      >
        <defs>
          <radialGradient id={`ia-skin-${name}`} cx="35%" cy="30%" r="75%">
            <stop offset="0%"   stopColor="color-mix(in oklch, var(--brand) 25%, white 75%)" />
            <stop offset="100%" stopColor="var(--brand-soft)" />
          </radialGradient>
        </defs>

        {/* Head — gentle CSS sway in idle so it doesn't feel embalmed */}
        <g
          ref={headRef}
          className={state === 'idle' ? 'animate-[ia-sway_4.6s_ease-in-out_infinite]' : ''}
          style={{ transformOrigin: '32px 38px' }}
        >
          {/* Head circle */}
          <circle
            cx="32" cy="32" r="26"
            fill={`url(#ia-skin-${name})`}
            stroke="var(--brand-border)"
            strokeWidth="1.5"
          />

          {/* Hair tuft — gives a top edge so the head doesn't read as a
              pure circle. Brand-darkened. */}
          <path
            d="M 12 22 Q 18 10 32 9 Q 46 10 52 22 Q 44 17 32 17 Q 20 17 12 22 Z"
            fill="color-mix(in oklch, var(--brand) 70%, black 30%)"
          />

          {/* Eyebrows — Y position shifts per expression */}
          <path
            d={`M 19 ${expr.browY} Q 23 ${expr.browY - 1.5} 27 ${expr.browY}`}
            stroke="color-mix(in oklch, var(--brand) 60%, black 40%)"
            strokeWidth="1.8"
            strokeLinecap="round"
            fill="none"
            style={{ transition: 'd 220ms ease-out' }}
          />
          <path
            d={`M 37 ${expr.browY} Q 41 ${expr.browY - 1.5} 45 ${expr.browY}`}
            stroke="color-mix(in oklch, var(--brand) 60%, black 40%)"
            strokeWidth="1.8"
            strokeLinecap="round"
            fill="none"
            style={{ transition: 'd 220ms ease-out' }}
          />

          {/* Eyes — pupil x/y shift per state; blink scales the eye on Y */}
          <g
            className={state === 'listening' ? '' : 'animate-[ia-blink_5.4s_step-end_infinite]'}
            style={{ transformOrigin: '23px 28px' }}
          >
            <circle cx="23" cy="28" r="2.4" fill="var(--text)" />
          </g>
          <g
            className={state === 'listening' ? '' : 'animate-[ia-blink_5.4s_step-end_infinite]'}
            style={{ transformOrigin: '41px 28px' }}
          >
            <circle cx="41" cy="28" r="2.4" fill="var(--text)" />
          </g>
          {/* Gaze offset — tiny white speck on each pupil that shifts to
              show direction. Cheap "where am I looking" cue. */}
          <circle cx={23 + expr.gazeX} cy={27.4 + expr.gazeY} r="0.7" fill="var(--surface)" />
          <circle cx={41 + expr.gazeX} cy={27.4 + expr.gazeY} r="0.7" fill="var(--surface)" />

          {/* Mouth — base path is the upper lip; the ellipse below opens
              to amplitude when speaking. */}
          <path
            ref={upperLipRef}
            d="M 22 38 Q 32 36 42 38"
            stroke="color-mix(in oklch, var(--brand) 50%, black 50%)"
            strokeWidth="1.8"
            strokeLinecap="round"
            fill="none"
          />
          <ellipse
            ref={mouthRef}
            cx="32"
            cy={state === 'speaking' ? 41 : 39}
            rx="6"
            ry={expr.mouthRy}
            fill="color-mix(in oklch, var(--brand) 30%, black 70%)"
            style={{ transition: state === 'speaking' ? 'none' : 'ry 240ms ease-out, cy 240ms ease-out' }}
          />

          {/* Subtle cheek tint — adds life, only visible on lighter heads */}
          <circle cx="20" cy="38" r="2.2" fill="var(--red-dim)" opacity="0.55" />
          <circle cx="44" cy="38" r="2.2" fill="var(--red-dim)" opacity="0.55" />

          {/* Thinking-mode hovering dots — appear above the head when
              the interviewer is composing a response. */}
          {state === 'thinking' && (
            <g>
              {[0, 150, 300].map((delay, i) => (
                <circle
                  key={i}
                  cx={26 + i * 6}
                  cy="6"
                  r="1.6"
                  fill="var(--text-3)"
                  style={{ animation: `ia-bounce 1.2s ease-in-out ${delay}ms infinite` }}
                />
              ))}
            </g>
          )}
        </g>
      </svg>

      {/* State pip — small dot bottom-right that anchors the colour
          semantically for users glancing at the avatar at a distance. */}
      <span
        aria-hidden
        className={`absolute -bottom-0.5 -right-0.5 w-3 h-3 rounded-full border-2 border-[var(--surface)] ${
          state === 'speaking'  ? 'bg-[var(--brand)] animate-pulse' :
          state === 'listening' ? 'bg-[var(--red)] animate-pulse'   :
          state === 'thinking'  ? 'bg-[var(--yellow)]'              :
                                  'bg-[var(--green)]'
        }`}
      />
    </div>
  )
})

// ── Static lookup tables ─────────────────────────────────────────────────
// Keeping these out of render so they don't allocate per-frame.

const RING_COLOR: Record<Props['state'], string> = {
  idle:      'var(--brand-border)',
  thinking:  'var(--yellow)',
  listening: 'var(--red)',
  speaking:  'var(--brand)',
}

interface Expression {
  browY:    number   // y-coord of brow path
  gazeX:    number   // pupil x-offset
  gazeY:    number   // pupil y-offset
  mouthRy:  number   // resting mouth aperture (overridden by RAF when speaking)
}

const EXPRESSIONS: Record<Props['state'], Expression> = {
  idle:      { browY: 22,   gazeX:  0,   gazeY:  0,   mouthRy: 1.2 },
  // Slightly raised brows — "I'm paying attention to you."
  listening: { browY: 20.5, gazeX:  0,   gazeY:  0,   mouthRy: 1.2 },
  // Looking up-right — the universal "let me think" gaze.
  thinking:  { browY: 21,   gazeX:  0.8, gazeY: -0.6, mouthRy: 1.2 },
  // Mouth ry is overwritten by RAF every frame; this is just the initial value.
  speaking:  { browY: 21.5, gazeX:  0,   gazeY:  0,   mouthRy: 3.2 },
}

export default InterviewAvatar
