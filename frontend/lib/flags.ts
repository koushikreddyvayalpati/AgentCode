/**
 * Feature flags — minimal client-side scaffold.
 *
 * Strategy: every flag has a typed key, a default value, and an optional
 * env override (NEXT_PUBLIC_FF_<KEY>). When we’re ready for real targeting
 * (LaunchDarkly / GrowthBook / Vercel Edge Config), we replace the body of
 * `useFlag` — the rest of the app stays unchanged.
 *
 * Why not just process.env? Because:
 *   - Centralised list = one place to audit which flags exist.
 *   - Hook form lets us swap to a per-user provider later without touching
 *     call sites (e.g. LD evaluates rules per user, not per build).
 *   - Default is explicit, never "undefined → falsey by accident".
 */

export type FlagKey =
  | 'onboarding-tour'        // show first-visit checklist on dashboard
  | 'referral-share'         // show "share your verdict" CTA after end
  | 'whiteboard'             // expose the Excalidraw scratchpad button
  | 'voice-interview'        // show voice mic button in interview
  | 'replay-with-model-answer' // Phase 3 Pro feature

const DEFAULTS: Record<FlagKey, boolean> = {
  'onboarding-tour':          true,
  'referral-share':           true,
  'whiteboard':               true,
  'voice-interview':          true,
  'replay-with-model-answer': false, // Pro-only, off by default until shipped
}

/**
 * Resolve a flag at runtime. Order: env override → default.
 * Pure function — safe to call in server components, client components,
 * and during SSR.
 */
export function flag(key: FlagKey): boolean {
  // NEXT_PUBLIC_FF_REFERRAL_SHARE = "false" wins over the default.
  // Webpack inlines NEXT_PUBLIC_* at build time so this is a constant after
  // bundling — no runtime overhead, easy to verify in source maps.
  const envKey = `NEXT_PUBLIC_FF_${key.toUpperCase().replace(/-/g, '_')}`
  const v = (process.env as Record<string, string | undefined>)[envKey]
  if (v === 'true')  return true
  if (v === 'false') return false
  return DEFAULTS[key]
}

/** Hook form for symmetry with future per-user providers. */
export function useFlag(key: FlagKey): boolean {
  return flag(key)
}
