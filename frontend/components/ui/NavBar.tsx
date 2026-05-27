'use client'

import Link from 'next/link'
import Image from 'next/image'
import { memo, useCallback, useEffect, useState } from 'react'
import { useSession, signOut } from 'next-auth/react'
import { usePathname } from 'next/navigation'
import { users } from '@/lib/api'
import ThemeToggle from '@/components/ui/ThemeToggle'

const NAV_LINKS = [
  { href: '/problems',    label: 'Problems' },
  { href: '/leaderboard', label: 'Leaderboard' },
  { href: '/interview',   label: 'Interview' },
] as const

/** Memoised link — only re-renders when pathname changes, not on every session update */
const NavLink = memo(function NavLink({ href, label, active }: { href: string; label: string; active: boolean }) {
  return (
    <Link
      href={href}
      // aria-current="page" announces active state to screen readers (WCAG 4.1.2).
      aria-current={active ? 'page' : undefined}
      className={`text-sm font-medium transition-colors px-3 py-1.5 rounded-md ${
        active
          ? 'text-[var(--black)] bg-[var(--surface-2)]'
          : 'text-[var(--text-2)] hover:text-[var(--text)] hover:bg-[var(--surface-1)]'
      }`}
    >
      {label}
    </Link>
  )
})

export default function NavBar() {
  const { data: session } = useSession()
  const pathname = usePathname()

  const username = session?.user?.username || session?.user?.name || ''
  const token = session?.accessToken

  // Streak — fetched on session, cached in sessionStorage so route changes don't refetch.
  const [streak, setStreak] = useState<number | null>(null)

  useEffect(() => {
    if (!token || !username) { setStreak(null); return }

    const cacheKey = `streak:${username}`
    const cached = typeof window !== 'undefined' ? sessionStorage.getItem(cacheKey) : null
    if (cached !== null) { setStreak(Number(cached)); return }

    let cancelled = false
    users.me(token)
      .then(profile => {
        if (cancelled) return
        setStreak(profile.streak_days)
        sessionStorage.setItem(cacheKey, String(profile.streak_days))
      })
      .catch(() => { /* silent — streak is nice-to-have, not critical */ })
    return () => { cancelled = true }
  }, [token, username])

  const handleSignOut = useCallback(() => signOut({ callbackUrl: '/' }), [])

  return (
    <nav
      // semantic <nav> with aria-label disambiguates from any future side-nav.
      aria-label="Primary"
      className="border-b border-[var(--border)] bg-[var(--surface)] sticky top-0 z-50 flex items-center justify-between px-6 py-3"
      style={{ boxShadow: 'var(--shadow-sm)' }}
    >
      <div className="flex items-center gap-8">
        <Link href="/" className="flex items-center gap-2 group" aria-label="AgentCode — home">
          {/* Brand mark: "Agent" in foreground colour (auto-flips for dark mode
              via --black token), "Code" in brand accent. Two spans so the
              tokens cascade with the active theme without any JS. */}
          <span className="font-semibold text-base tracking-tight">
            <span className="text-[var(--black)] group-hover:text-[var(--text-2)] transition-colors">Agent</span>
            <span className="text-[var(--brand)] group-hover:opacity-80 transition-opacity">Code</span>
          </span>
        </Link>

        <div className="hidden md:flex items-center gap-1">
          {NAV_LINKS.map(l => (
            <NavLink key={l.href} href={l.href} label={l.label} active={pathname.startsWith(l.href)} />
          ))}
        </div>
      </div>

      <div className="flex items-center gap-3">
        {session?.user ? (
          <>
            {session.error === 'RefreshAccessTokenError' && (
              <span className="badge-fail">Session expired</span>
            )}
            {streak !== null && streak > 0 && (
              <span
                className="badge-warn hidden sm:inline-flex tabular-nums"
                title={`${streak}-day solving streak`}
                aria-label={`${streak}-day solving streak`}
              >
                <span aria-hidden="true">▲</span>
                {streak}d
              </span>
            )}
            <Link
              href={`/profile/${username}`}
              className="flex items-center gap-2 text-sm text-[var(--text-2)] hover:text-[var(--black)] transition-colors px-2 py-1 rounded-md hover:bg-[var(--surface-1)]"
            >
              {session.user.image && (
                <Image
                  src={session.user.image}
                  alt=""
                  width={24}
                  height={24}
                  className="rounded-full"
                />
              )}
              <span className="font-medium">{username}</span>
              {session.user.tier && session.user.tier !== 'free' && (
                <span className="badge-info text-[var(--purple)] border-[var(--purple-border)] bg-[var(--purple-dim)]">
                  {session.user.tier.toUpperCase()}
                </span>
              )}
            </Link>
            <Link
              href="/settings"
              className="btn-ghost btn-sm hidden sm:inline-flex"
              aria-label="Account settings"
              title="Account settings"
            >
              Settings
            </Link>
            <ThemeToggle />
            <button
              onClick={handleSignOut}
              className="btn-ghost btn-sm"
              aria-label="Sign out"
            >
              Sign out
            </button>
          </>
        ) : (
          <>
            <ThemeToggle />
            <Link href="/login" className="btn-primary btn-sm">
              Sign in
            </Link>
          </>
        )}
      </div>
    </nav>
  )
}
