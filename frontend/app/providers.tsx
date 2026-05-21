'use client'

import { SessionProvider } from 'next-auth/react'
import AppNavBar from '@/components/ui/AppNavBar'

// AppNavBar lives here so it is mounted once for the entire session and persists
// across route navigations. Placing it inside each page caused unmount/remount
// on every navigation, re-running all effects (streak fetch, sessionStorage, etc.).
// AppNavBar internally suppresses itself on marketing/login routes that have their own nav.
export function Providers({ children }: { children: React.ReactNode }) {
  return (
    <SessionProvider refetchOnWindowFocus={false} refetchInterval={5 * 60}>
      <AppNavBar />
      {children}
    </SessionProvider>
  )
}
