'use client'

import { useEffect } from 'react'
import { useSession } from 'next-auth/react'
import { useRouter } from 'next/navigation'

// Dashboard redirects authenticated users to the problems page.
// It exists so Stripe success/cancel URLs don't 404.
export default function DashboardPage() {
  const { data: session, status } = useSession()
  const router = useRouter()

  useEffect(() => {
    if (status === 'loading') return
    if (!session) {
      router.replace('/login')
    } else {
      router.replace('/problems')
    }
  }, [session, status, router])

  return (
    <div className="min-h-screen flex items-center justify-center bg-[var(--surface)]">
      <div className="text-xs text-[var(--text-3)]">Redirecting...</div>
    </div>
  )
}
