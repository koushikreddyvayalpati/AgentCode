// sitemap.xml — Next 13+ MetadataRoute. Built dynamically on each request so
// new problems are discoverable within minutes of being added (Next will
// revalidate the sitemap response based on its own caching rules).
//
// We include:
//   - Static marketing surfaces with priority weights
//   - Every public problem slug, fetched via the existing list endpoint
//
// What we DON'T include:
//   - Auth-only pages (settings, interview workspaces)
//   - User profiles (too many; let them be crawled organically via inbound links)
//
// On API failure we still return the static routes — a broken sitemap is
// worse than a thinner one.
import type { MetadataRoute } from 'next'

const SITE_URL = process.env.NEXT_PUBLIC_SITE_URL ?? 'https://agentcode.io'
const API_URL  = process.env.NEXT_PUBLIC_API_URL  ?? 'http://localhost:8080'

interface ProblemSitemapEntry { slug: string; updated_at?: string }

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const now = new Date()
  const staticRoutes: MetadataRoute.Sitemap = [
    { url: `${SITE_URL}/`,            lastModified: now, changeFrequency: 'weekly',  priority: 1.0 },
    { url: `${SITE_URL}/problems`,    lastModified: now, changeFrequency: 'daily',   priority: 0.9 },
    { url: `${SITE_URL}/leaderboard`, lastModified: now, changeFrequency: 'hourly',  priority: 0.7 },
    { url: `${SITE_URL}/pricing`,     lastModified: now, changeFrequency: 'monthly', priority: 0.6 },
  ]

  // Pull public problem slugs from the API. We rely on /api/v1/problems
  // returning everything visible to anonymous users (the backend already
  // filters by tier_required when no auth header is present).
  try {
    const res = await fetch(`${API_URL}/api/v1/problems?limit=500`, {
      next: { revalidate: 600 }, // 10 min — sitemap freshness budget
    })
    if (!res.ok) throw new Error(`status=${res.status}`)
    const data = await res.json() as { problems?: ProblemSitemapEntry[] }
    const problems = (data.problems ?? []).map(p => ({
      url: `${SITE_URL}/problems/${p.slug}`,
      lastModified: p.updated_at ? new Date(p.updated_at) : now,
      changeFrequency: 'weekly' as const,
      priority: 0.7,
    }))
    return [...staticRoutes, ...problems]
  } catch {
    // Static-only fallback. A thin sitemap still tells crawlers we exist;
    // a broken response would actively hurt indexing.
    return staticRoutes
  }
}
