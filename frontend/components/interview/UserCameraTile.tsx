'use client'

import { useEffect, useRef, useState, useCallback } from 'react'

/**
 * UserCameraTile — picture-in-picture self-view for the interview screen.
 *
 * Why it exists: real screen-shared interviews show your own face on the
 * call. Seeing yourself adds the "I'm being observed" cognitive load that
 * makes the experience feel like an actual interview. Trying to fake an
 * interviewer's face hits the uncanny valley; flipping the model — show
 * the user, leave the interviewer as voice + presence — sidesteps it.
 *
 * PRIVACY CONTRACT — this component MUST NOT:
 *   - request audio (`audio: false` is hardcoded — we don't need it, and
 *     prompting for mic would be a trust red flag)
 *   - upload, record, or buffer the stream
 *   - share the MediaStream object outside this component
 *   - leave camera tracks running after the user disables it or navigates
 *     away (the cleanup MUST call .stop() on every track or the camera
 *     light stays on, which destroys user trust permanently)
 *
 * Anything that wants to add server-side recording in the future has to
 * go through a new explicit opt-in flow and a separate component — this
 * file is the "local-only" guarantee surface.
 */
interface Props {
  /** True = stream is live; false = stream is stopped and tile hidden. */
  enabled: boolean
  /** Called when the user toggles off, OR when permission is denied. */
  onToggle: (next: boolean) => void
  /** Optional extra classes for positioning (e.g. `top-3 right-3`).
   *  Ignored when `inline` is true. */
  className?: string
  /** Layout mode. `inline` (default false) renders an absolutely-positioned
   *  floating PiP that needs a `relative` parent. With `inline=true` the
   *  tile sits in the normal flow as an avatar-sized block — used in the
   *  conversation header next to Jordan's presence so the UI feels like a
   *  real two-person video call. */
  inline?: boolean
}

export default function UserCameraTile({ enabled, onToggle, className = '', inline = false }: Props) {
  const videoRef  = useRef<HTMLVideoElement | null>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [ready, setReady] = useState(false)

  const stopStream = useCallback(() => {
    streamRef.current?.getTracks().forEach(t => t.stop())
    streamRef.current = null
    if (videoRef.current) videoRef.current.srcObject = null
    setReady(false)
  }, [])

  useEffect(() => {
    if (!enabled) {
      stopStream()
      return
    }

    let cancelled = false
    setError(null)

    // Modest resolution — this is a small PiP tile, no point pulling a 4K
    // feed. Lower res also means lower thermal load on laptops during a
    // 45-minute interview.
    navigator.mediaDevices
      .getUserMedia({
        video: { width: { ideal: 480 }, height: { ideal: 360 }, facingMode: 'user' },
        audio: false, // hardcoded; see PRIVACY CONTRACT above
      })
      .then(stream => {
        // Component unmounted or toggled off between request and grant —
        // immediately release the camera so the green light doesn't blink
        // on for a frame after we no longer want it.
        if (cancelled) {
          stream.getTracks().forEach(t => t.stop())
          return
        }
        streamRef.current = stream
        if (videoRef.current) videoRef.current.srcObject = stream
        setReady(true)
      })
      .catch((err: Error) => {
        if (cancelled) return
        const denied = err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError'
        const msg =
          denied
            ? "Camera permission was previously blocked. Click the camera icon in the address bar, set it to 'Allow', then reload the page."
          : err.name === 'NotFoundError' || err.name === 'DevicesNotFoundError'
            ? 'No camera detected on this device.'
          : err.name === 'NotReadableError'
            ? 'Camera is busy. Another app may be using it.'
          : `Could not start camera (${err.name}).`
        setError(msg)
        // Flip parent state back off so the toggle UI reflects reality.
        onToggle(false)
      })

    return () => {
      cancelled = true
      stopStream()
    }
  }, [enabled, onToggle, stopStream])

  if (!enabled && !error) return null

  // Error banner. In inline mode the banner inherits the avatar slot so it
  // doesn't shift the surrounding layout; in floating mode it overlays the
  // parent pane just like the live tile would.
  if (error) {
    return inline ? (
      <div
        className="ml-2 max-w-xs px-3 py-2 border border-[var(--red-border)] bg-[var(--red-dim)] rounded-md text-[11px] text-[var(--red)] leading-snug"
        role="alert"
      >
        <div className="font-semibold mb-0.5">Camera unavailable</div>
        <div>{error}</div>
        <button
          onClick={() => setError(null)}
          className="mt-1 text-[10px] underline opacity-80 hover:opacity-100"
        >
          Dismiss
        </button>
      </div>
    ) : (
      <div
        className={`absolute z-30 w-56 p-3 border border-[var(--red-border)] bg-[var(--red-dim)] rounded-md text-[11px] text-[var(--red)] leading-snug shadow-md ${className}`}
        role="alert"
      >
        <div className="font-semibold mb-1">Camera unavailable</div>
        <div>{error}</div>
        <button
          onClick={() => setError(null)}
          className="mt-2 text-[10px] underline opacity-80 hover:opacity-100"
        >
          Dismiss
        </button>
      </div>
    )
  }

  // Inline mode sizes to match the 64px InterviewAvatar so the two tiles
  // read as a paired video-call layout. Square keeps Jordan and you on
  // the same baseline — easier on the eye than a mismatched aspect.
  const sizingCls = inline
    ? 'group relative w-16 h-16 rounded-full overflow-hidden border-2 border-[var(--brand-border)] bg-black shadow-sm'
    : `group absolute z-30 w-40 sm:w-48 aspect-[4/3] border border-[var(--border)] rounded-lg overflow-hidden bg-black shadow-lg ${className}`

  return (
    <div
      className={`${sizingCls} transition-opacity ${ready ? 'opacity-100' : 'opacity-60'}`}
      title="Your camera — local only, never recorded"
    >
      <video
        ref={videoRef}
        autoPlay
        playsInline
        muted  /* defence-in-depth: no audio track is ever requested anyway */
        className="w-full h-full object-cover"
        // Mirror the preview horizontally. Every selfie-cam app does this
        // because raw camera feed is non-mirrored and looks "wrong" to the
        // user. Mirroring is purely cosmetic on the <video> element and
        // does not affect any (hypothetical, future) recording.
        style={{ transform: 'scaleX(-1)' }}
        aria-label="Your camera preview — local only, never recorded"
      />

      {/* Inline mode: minimal chrome — single red dot in bottom-right as
          the "I'm live" cue (mirrors Jordan's status pip on the other
          avatar). Close button only on hover so it doesn't crowd 64×64.
          Floating mode keeps the labelled badge since there's room. */}
      {inline ? (
        <>
          <span
            className="absolute bottom-0.5 right-0.5 w-2.5 h-2.5 rounded-full bg-[var(--red)] border-2 border-[var(--surface)] animate-pulse"
            aria-label="Camera live, local only"
          />
          <button
            type="button"
            onClick={() => onToggle(false)}
            className="absolute top-0.5 right-0.5 w-4 h-4 rounded-full bg-black/70 hover:bg-black text-white text-[10px] leading-none flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity"
            aria-label="Turn camera off"
          >
            ×
          </button>
        </>
      ) : (
        <>
          <div className="absolute top-1.5 left-1.5 flex items-center gap-1.5 px-1.5 py-0.5 rounded-full bg-black/60 backdrop-blur-sm text-[9px] font-medium tracking-wider uppercase text-white">
            <span className="w-1.5 h-1.5 rounded-full bg-[var(--red)] animate-pulse" aria-hidden />
            Live
            <span className="opacity-50 mx-0.5">·</span>
            <span className="text-[var(--green)] font-semibold">local only</span>
          </div>
          <button
            type="button"
            onClick={() => onToggle(false)}
            className="absolute top-1 right-1 w-5 h-5 rounded-full bg-black/60 hover:bg-black/80 backdrop-blur-sm text-white text-xs flex items-center justify-center transition-colors"
            aria-label="Turn camera off"
            title="Turn camera off"
          >
            ×
          </button>
        </>
      )}

      {/* Loading shimmer while permission resolves */}
      {!ready && (
        <div className="absolute inset-0 flex items-center justify-center text-[10px] text-white/70">
          …
        </div>
      )}
    </div>
  )
}
