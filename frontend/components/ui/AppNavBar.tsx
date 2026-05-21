'use client'

import { usePathname } from 'next/navigation'
import NavBar from '@/components/ui/NavBar'

// Pages that render their own custom nav (marketing / login).
// NavBar is suppressed on these routes to avoid duplication.
const NO_NAV_ROUTES = ['/', '/login']

export default function AppNavBar() {
  const pathname = usePathname()
  if (NO_NAV_ROUTES.includes(pathname)) return null
  return <NavBar />
}
