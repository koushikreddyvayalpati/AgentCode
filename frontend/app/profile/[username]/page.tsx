import { users, type UserProfile, type CalendarDay } from '@/lib/api'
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
  // Fetch profile, calendar, and session in parallel.
  const [profileResult, calendarResult, session] = await Promise.allSettled([
    users.getByUsername(username),
    users.calendarByUsername(username),
    getServerSession(),
  ])

  if (profileResult.status === 'rejected') notFound()

  const profile = (profileResult as PromiseFulfilledResult<UserProfile>).value
  const calendarDays: CalendarDay[] =
    calendarResult.status === 'fulfilled' ? (calendarResult.value.calendar ?? []) : []

  // isSelf: viewer is the profile owner — unlocks submission history + roadmap tabs.
  const sessionData = session.status === 'fulfilled' ? session.value : null
  const isSelf = sessionData?.user?.name === username

  return (
    <div className="page">
      <div className="max-w-4xl mx-auto px-6 py-8">
        <ProfileView profile={profile} calendarDays={calendarDays} isSelf={isSelf} />
      </div>
    </div>
  )
}
