import { users, type CalendarDay, type UsageSnapshot } from '@/lib/api'
import { authOptions } from '@/lib/auth'
import ProfileView from '@/components/users/ProfileView'
import { notFound } from 'next/navigation'
import { getServerSession } from 'next-auth'

// Next 15+: params is a Promise and must be awaited before field access.
interface Props {
  params: Promise<{ username: string }>
}

export async function generateMetadata({ params }: Props) {
  const { username } = await params
  return { title: `${username} — AgentCode` }
}

export default async function ProfilePage({ params }: Props) {
  const { username } = await params
  const [profileResult, sessionResult] = await Promise.allSettled([
    users.getByUsername(username),
    getServerSession(authOptions),
  ])

  if (profileResult.status === 'rejected') notFound()

  const profile = profileResult.value
  const session = sessionResult.status === 'fulfilled' ? sessionResult.value : null
  const isSelf = session?.user?.id === profile.id
  const ownerToken = isSelf && !session?.error ? session?.accessToken : undefined
  const [calendarResult, usageResult] = await Promise.allSettled([
    ownerToken ? users.myCalendar(ownerToken) : users.calendarByUsername(username),
    ownerToken ? users.myUsage(ownerToken) : null,
  ])
  const calendarDays: CalendarDay[] | null =
    calendarResult.status === 'fulfilled' ? calendarResult.value.calendar : null
  const usage: UsageSnapshot | null = usageResult.status === 'fulfilled' ? usageResult.value : null

  return (
    <div className="page">
      <div className="max-w-4xl mx-auto px-4 sm:px-6 py-8">
        <ProfileView profile={profile} calendarDays={calendarDays} isSelf={isSelf} usage={usage} today={new Date().toISOString().slice(0, 10)} />
      </div>
    </div>
  )
}
