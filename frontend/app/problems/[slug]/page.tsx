import { getServerSession } from 'next-auth/next'
import { authOptions } from '@/lib/auth'
import { problems } from '@/lib/api'
import ProblemDetail from '@/components/problems/ProblemDetail'
import { notFound } from 'next/navigation'

interface Props {
  params: { slug: string }
}

export async function generateMetadata({ params }: Props) {
  try {
    // Metadata fetch is anonymous — no token needed, hints/solution not used here.
    const problem = await problems.get(params.slug)
    return {
      title: `${problem.title} — AgentCode`,
      description: problem.description.slice(0, 160),
    }
  } catch {
    return { title: 'Problem — AgentCode' }
  }
}

export default async function ProblemPage({ params }: Props) {
  // Pass the auth token so Pro users receive hints and solutions from the API.
  // Without this token, the backend returns null for tier-gated fields even for Pro accounts.
  const session = await getServerSession(authOptions)
  const token = session?.accessToken

  let problem
  try {
    problem = await problems.get(params.slug, token)
  } catch {
    notFound()
  }

  return (
    <div className="page">
      <ProblemDetail problem={problem} />
    </div>
  )
}
