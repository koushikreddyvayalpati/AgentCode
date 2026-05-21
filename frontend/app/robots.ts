// robots.txt — Next 13+ MetadataRoute. Generated at build time, served at /robots.txt.
//
// Strategy:
//   - Allow indexing of marketing surfaces, problem listings, leaderboard, public profiles
//   - Disallow auth-only routes (settings, interview workspace, submissions detail)
//   - Always emit the sitemap URL so search engines discover problems for free
import type { MetadataRoute } from 'next'

const SITE_URL = process.env.NEXT_PUBLIC_SITE_URL ?? 'https://agentcode.io'

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      {
        userAgent: '*',
        allow: [
          '/',
          '/problems',
          '/problems/',
          '/leaderboard',
          '/profile/',
          '/pricing',
        ],
        disallow: [
          '/api/',
          '/settings',
          '/interview/',
          '/submissions/',
          '/login',
        ],
      },
    ],
    sitemap: `${SITE_URL}/sitemap.xml`,
  }
}
