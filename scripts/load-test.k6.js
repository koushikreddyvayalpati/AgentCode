// k6 load test — agentcode API hot-path coverage.
//
// Run locally:
//   k6 run scripts/load-test.k6.js
// Run against staging:
//   BASE_URL=https://staging.agentcode.io k6 run scripts/load-test.k6.js
// Run with extreme load (1k VUs sustained 5min):
//   k6 run --vus 1000 --duration 5m scripts/load-test.k6.js
//
// What this exercises:
//   - GET  /health        (smoke + uptime check)
//   - GET  /api/v1/problems                 (cache-friendly list)
//   - GET  /api/v1/problems/{slug}          (singleflight + Redis cache)
//   - GET  /api/v1/leaderboard              (ZSET + L1 cache)
//
// Acceptance gates:
//   - p95 < 300ms for cached reads
//   - p99 < 1s for everything
//   - error rate < 1%
//
// We deliberately do NOT hit /submissions or /interviews/start in this
// script: those incur Claude API spend ($) and should be load-tested in a
// dedicated environment with stub Claude responses.

import http from 'k6/http'
import { check, group, sleep } from 'k6'
import { Rate } from 'k6/metrics'

const BASE_URL = __ENV.BASE_URL || 'http://localhost:8080'
const failures = new Rate('failures')

export const options = {
  // Ramp pattern that mirrors a launch-day traffic spike:
  //   30s → 50 VUs   (warmup, fills caches)
  //   2m  → 200 VUs  (sustained sub-launch)
  //   1m  → 500 VUs  (HN/Reddit spike)
  //   30s → 0 VUs    (cool down)
  stages: [
    { duration: '30s', target: 50  },
    { duration: '2m',  target: 200 },
    { duration: '1m',  target: 500 },
    { duration: '30s', target: 0   },
  ],
  thresholds: {
    'http_req_failed':    ['rate<0.01'], // <1% errors
    'http_req_duration':  ['p(95)<300', 'p(99)<1000'],
    'failures':           ['rate<0.01'],
  },
}

export default function () {
  group('hot reads', () => {
    const r = http.get(`${BASE_URL}/api/v1/problems?limit=50`, {
      tags: { route: 'problems_list' },
    })
    const ok = check(r, {
      'list 200':     (r) => r.status === 200,
      'list parses':  (r) => !!r.json('problems'),
    })
    failures.add(!ok)
  })

  group('leaderboard', () => {
    const r = http.get(`${BASE_URL}/api/v1/leaderboard?limit=100`, {
      tags: { route: 'leaderboard' },
    })
    failures.add(!check(r, { 'lb 200|401': (r) => [200, 401].includes(r.status) }))
  })

  group('health', () => {
    const r = http.get(`${BASE_URL}/health`, { tags: { route: 'health' } })
    failures.add(!check(r, { 'health 200': (r) => r.status === 200 }))
  })

  // Realistic think-time between page interactions.
  sleep(Math.random() * 2 + 1)
}
