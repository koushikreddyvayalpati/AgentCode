/**
 * Sentry integration — opt-in, zero-cost when disabled.
 *
 * This module exposes a stable `captureError` API so callers (error
 * boundaries, async catches) don't have to know whether Sentry is wired up.
 *
 * Initialisation strategy:
 *   - If NEXT_PUBLIC_SENTRY_DSN is unset, every export is a no-op. No SDK
 *     bundle is loaded, no network calls. Local dev / preview stays clean.
 *   - If set, the SDK is dynamically imported on first call so the ~70 kB
 *     payload doesn't ship with the initial bundle on pages that never error.
 *
 * To enable in production:
 *   1. `npm install --save @sentry/nextjs`
 *   2. Set NEXT_PUBLIC_SENTRY_DSN in Vercel env
 *   3. (Optional) Run `npx @sentry/wizard` for full source-map upload support
 *
 * The dynamic import is intentionally untyped — we don't want to require the
 * @sentry/nextjs package as a hard dependency until you commit to the plan.
 */

const DSN = process.env.NEXT_PUBLIC_SENTRY_DSN

let initPromise: Promise<unknown> | null = null

async function getSentry(): Promise<{
  captureException: (e: unknown, ctx?: Record<string, unknown>) => void
} | null> {
  if (!DSN) return null
  if (!initPromise) {
    initPromise = (async () => {
      try {
        // The package name is built at runtime so webpack/Next's static
        // analysis can't follow it during the build. This is essential —
        // a literal `import('@sentry/nextjs')` triggers a "module not found"
        // build error when the optional dep is absent. The runtime-computed
        // form treats the dependency as truly optional.
        const pkg = ['@sentry', 'nextjs'].join('/')
        // Untyped because the optional dep isn't installed in default builds.
        // ts-ignore (not ts-expect-error) so this stays valid even after the
        // package IS installed and the cast becomes unnecessary.
        // @ts-ignore — dynamic optional dep
        const Sentry = await import(/* webpackIgnore: true */ pkg)
        Sentry.init({
          dsn: DSN,
          // 10% transaction sampling — adjust based on traffic / quota.
          tracesSampleRate: 0.1,
          environment: process.env.NEXT_PUBLIC_VERCEL_ENV ?? 'development',
        })
        return Sentry
      } catch {
        // Module not installed — silently fall back to no-op.
        return null
      }
    })()
  }
  return (await initPromise) as ReturnType<typeof getSentry> extends Promise<infer R> ? R : never
}

/**
 * Forward an error to Sentry. Safe to call from anywhere:
 *   - Returns void
 *   - Never throws (errors during reporting are swallowed)
 *   - No-op when DSN is unset
 */
export function captureError(err: unknown, context?: Record<string, unknown>) {
  if (!DSN) return
  void getSentry().then(s => {
    try {
      s?.captureException(err, context ? { extra: context } : undefined)
    } catch {
      // Reporting failure must never crash the caller.
    }
  })
}
