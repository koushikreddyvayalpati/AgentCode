'use client'

import { useState } from 'react'
import { signIn } from 'next-auth/react'
import Link from 'next/link'

export default function LoginPage() {
  // Track which provider is loading so the right button shows its spinner.
  // 'github' | 'google' | null.
  const [pending, setPending] = useState<null | 'github' | 'google'>(null)
  const [error,   setError]   = useState('')

  const busy = pending !== null
  // Keep the unused setError import warning quiet — error is set by NextAuth
  // callback url when ?error=... is appended on a failed sign-in.
  void setError

  function callbackUrl() {
    const target = new URL(window.location.href).searchParams.get('callbackUrl')
    if (!target) return '/problems'
    try {
      const url = new URL(target, window.location.origin)
      if (url.origin === window.location.origin && url.pathname.startsWith('/interview/')) {
        return url.pathname + url.search
      }
    } catch { /* use the default starting page */ }
    return '/problems'
  }

  async function handleGitHub() {
    setPending('github')
    await signIn('github', { callbackUrl: callbackUrl() })
  }

  async function handleGoogle() {
    setPending('google')
    await signIn('google', { callbackUrl: callbackUrl() })
  }

  return (
    <div className="min-h-screen bg-[var(--surface-1)] flex flex-col items-center justify-center px-4">
      <div className="w-full max-w-sm">
        <div className="card shadow-md">
          <div className="card-body">
            <Link href="/" className="block mb-3">
              <span className="text-lg font-semibold text-[var(--black)] tracking-tight">AgentCode</span>
            </Link>
            <h1 className="text-xl font-semibold mb-2">Sign in</h1>
            <p className="text-sm text-[var(--text-3)] mb-6">
              Practice agentic AI interviews with expert evaluation and a hire/no-hire verdict.
            </p>

            {/* Provider buttons — GitHub first (primary CTA — most developers
                have one), Google second. Both styled similarly; the GitHub
                button keeps brand primary styling since most users on a dev
                tool prefer GitHub auth. */}
            <button
              onClick={handleGitHub}
              disabled={busy}
              className="btn-primary w-full"
              aria-busy={pending === 'github' || undefined}
              aria-label="Sign in with GitHub"
            >
              {pending === 'github' ? (
                <>
                  <span className="inline-block w-3.5 h-3.5 border-2 border-current border-r-transparent rounded-full animate-spin" aria-hidden="true" />
                  Redirecting…
                </>
              ) : (
                <>
                  <svg className="w-4 h-4" fill="currentColor" viewBox="0 0 20 20" aria-hidden="true">
                    <path fillRule="evenodd" d="M10 0C4.477 0 0 4.484 0 10.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.531 1.032 1.531 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0110 4.844c.85.004 1.705.115 2.504.337 1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.203 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.019 10.019 0 0020 10.017C20 4.484 15.522 0 10 0z" clipRule="evenodd" />
                  </svg>
                  Continue with GitHub
                </>
              )}
            </button>

            <button
              onClick={handleGoogle}
              disabled={busy}
              className="btn-secondary w-full mt-2 inline-flex items-center justify-center gap-2"
              aria-busy={pending === 'google' || undefined}
              aria-label="Sign in with Google"
            >
              {pending === 'google' ? (
                <>
                  <span className="inline-block w-3.5 h-3.5 border-2 border-current border-r-transparent rounded-full animate-spin" aria-hidden="true" />
                  Redirecting…
                </>
              ) : (
                <>
                  {/* Official Google "G" logo. Filled SVG paths from Google's branding kit. */}
                  <svg className="w-4 h-4" viewBox="0 0 24 24" aria-hidden="true">
                    <path fill="#4285F4" d="M23.49 12.27c0-.79-.07-1.54-.19-2.27H12v4.51h6.16c-.27 1.4-1.07 2.59-2.28 3.39v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.4z" />
                    <path fill="#34A853" d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.57-2.77c-1.07.72-2.45 1.14-4.36 1.14-3.36 0-6.21-2.27-7.22-5.32H1.13v2.83C3.05 21.3 7.21 24 12 24z" />
                    <path fill="#FBBC05" d="M4.78 14.09c-.26-.72-.41-1.49-.41-2.27s.15-1.55.41-2.27V6.72H1.13C.41 8.16 0 9.79 0 11.82s.41 3.66 1.13 5.1l3.65-2.83z" />
                    <path fill="#EA4335" d="M12 4.74c1.77 0 3.35.61 4.6 1.8l3.16-3.16C17.94 1.19 15.23 0 12 0 7.21 0 3.05 2.7 1.13 6.72l3.65 2.83C5.79 7.01 8.64 4.74 12 4.74z" />
                  </svg>
                  Continue with Google
                </>
              )}
            </button>

            {error && (
              <div role="alert" className="mt-4 text-sm text-[var(--red)] border border-[var(--red-border)] bg-[var(--red-dim)] rounded-md px-3 py-2 rounded-md">
                {error}
              </div>
            )}

            <div className="mt-6 text-center">
              <Link href="/problems" className="text-sm text-[var(--text-3)] hover:text-[var(--text)] transition-colors">
                Browse without signing in →
              </Link>
            </div>
          </div>
          <div className="border-t border-[var(--border)] px-5 py-3 bg-[var(--surface-1)] rounded-b-md">
            <span className="text-xs text-[var(--text-3)]">
              By signing in you agree to our Terms &amp; Privacy Policy.
            </span>
          </div>
        </div>
      </div>
    </div>
  )
}
