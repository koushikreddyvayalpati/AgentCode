import Link from 'next/link'
import { redirect } from 'next/navigation'
import { getServerSession } from 'next-auth/next'
import { authOptions } from '@/lib/auth'

/**
 * Landing page — sales-funnel structure.
 *
 *  1. Hero            → answer "what is this + why care"
 *  2. Trust strip     → "this is for serious candidates"
 *  3. How it works    → answer "what does using it actually look like"
 *  4. Features (4)    → answer "what do I get"
 *  5. Result preview  → answer "what comes back to me" — simplified, no rubric overload
 *  6. Differentiator  → answer "why not just ChatGPT"
 *  7. Pricing         → answer "what does it cost"
 *  8. FAQ             → handle remaining objections
 *  9. Final CTA       → close
 */

const features = [
  { n: '01', label: 'Production-grade problems',  desc: 'Infinite loops. Context bleed. Prompt injection. Tool permission failures. The bugs you’ll actually be asked to fix in an Anthropic, OpenAI, or DeepMind loop.' },
  { n: '02', label: 'Expert rubric scoring',      desc: 'Every submission graded by Claude against a four-axis rubric: root cause, fix, safeguard, production detection. Same scale, every problem.' },
  { n: '03', label: 'Live interview simulator',   desc: 'Get two free mock interviews each month. Claude asks follow-ups, probes edge cases, and gives a hire / no-hire verdict.' },
  { n: '04', label: 'Real code sandbox',          desc: 'Run your agent in-browser (Pyodide) on free tier or in a Firecracker microVM (E2B) on Pro. Build it, don’t describe it.' },
]

const sampleProblems = [
  { n: '01', title: 'The Infinite Loop Debug',                    diff: 'easy',   topic: 'ReAct',       avg: 71, tag: 'anthropic' },
  { n: '02', title: 'The Confidence Calibration Problem',         diff: 'medium', topic: 'ReAct',       avg: 54, tag: 'google' },
  { n: '03', title: 'ReAct at Scale: Context Window Bleed',       diff: 'hard',   topic: 'ReAct',       avg: 0,  tag: 'anthropic', pro: true },
  { n: '04', title: 'Tool Chaining Gone Wrong',                   diff: 'medium', topic: 'Tool Use',    avg: 48, tag: 'amazon' },
  { n: '05', title: 'Designing a Tool Permission & Audit System', diff: 'hard',   topic: 'Tool Use',    avg: 0,  tag: 'microsoft', pro: true },
]

const DIFF_COLOR: Record<string, string> = {
  easy:   'var(--green)',
  medium: 'var(--yellow)',
  hard:   'var(--red)',
}

const steps = [
  { n: 1, title: 'Pick a problem',         desc: 'Sorted by topic, difficulty, or company track. Browse like a real interview prep ladder.' },
  { n: 2, title: 'Write your solution',    desc: 'Code in Monaco, run it in the sandbox. No theory — actually build the agent.' },
  { n: 3, title: 'Get hired-grade feedback', desc: 'AI evaluation against expert rubric in 8 seconds. Score, fix suggestions, hire/no-hire verdict.' },
]

const faqs = [
  {
    q: 'Why not just practice with ChatGPT?',
    a: 'ChatGPT will tell you "yes that’s a good answer" to almost anything. AgentCode grades against a fixed expert rubric — the same questions get the same score whether you’re a junior or a staff engineer. That consistency is what hiring managers calibrate against.',
  },
  {
    q: 'How is this different from LeetCode?',
    a: 'LeetCode tests algorithms. We test agentic-AI design: ReAct loops, tool use, context engineering, prompt injection defence, multi-agent coordination, evaluation pipelines. None of that exists on LeetCode.',
  },
  {
    q: 'What languages and tools are supported?',
    a: 'The sandbox runs Python (free + Pro), plus JavaScript, TypeScript, Go, Rust, Java, R, C++, and Bash on Pro via E2B microVMs. Mock tools (web_search, call_llm, execute_sql) inject realistic responses on free tier.',
  },
  {
    q: 'How long does an interview simulation take?',
    a: 'Default 45 minutes — same as a real Anthropic technical loop. You can pause and resume. Verdict + transcript are saved to your profile.',
  },
  {
    q: 'Will my work be used to train AI models?',
    a: 'No. Submissions are evaluated by Claude via Anthropic’s API with the no-training opt-out. Your code is yours.',
  },
]

// Signed-in users land here only if they typed "/" — auto-route them to the
// actual product surface. The marketing page is intentionally for unsigned
// visitors (acquisition funnel), not authenticated users (retention path).
export default async function LandingPage() {
  const session = await getServerSession(authOptions)
  if (session?.accessToken && !session?.error) {
    redirect('/problems')
  }

  return (
    <div className="page">

      {/* ── Nav ─────────────────────────────────────────────────────────── */}
      <nav
        aria-label="Marketing"
        className="sticky top-0 z-50 border-b border-[var(--border)] bg-[var(--surface)]/85 backdrop-blur flex items-center justify-between px-6 h-14"
      >
        <div className="flex items-center gap-6">
          <Link href="/" className="font-semibold text-base text-[var(--black)] tracking-tight">AgentCode</Link>
          <div className="hidden md:flex items-center gap-1">
            <Link href="/problems"    className="px-3 py-1.5 rounded-md text-sm text-[var(--text-2)] hover:text-[var(--text)] hover:bg-[var(--surface-2)] transition-colors">Problems</Link>
            <Link href="/leaderboard" className="px-3 py-1.5 rounded-md text-sm text-[var(--text-2)] hover:text-[var(--text)] hover:bg-[var(--surface-2)] transition-colors">Leaderboard</Link>
            <Link href="/pricing"     className="px-3 py-1.5 rounded-md text-sm text-[var(--text-2)] hover:text-[var(--text)] hover:bg-[var(--surface-2)] transition-colors">Pricing</Link>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Link href="/login" className="btn-ghost btn-sm">Sign in</Link>
          <Link href="/login" className="btn-primary btn-sm">Get started</Link>
        </div>
      </nav>

      {/* ── 1. Hero ─────────────────────────────────────────────────────── */}
      <section className="hero-bg">
        <div className="max-w-6xl mx-auto px-6 pt-10 pb-12 md:pt-16 md:pb-20">
          <div className="flex flex-col lg:flex-row gap-10 lg:gap-16 items-start">

            <div className="flex-1 min-w-0 max-w-xl">
              <div className="inline-flex items-center gap-2 mb-5 text-xs font-medium text-[var(--brand)] border border-[var(--brand-border)] px-3 py-1.5 bg-[var(--brand-soft)] rounded-full">
                <span className="w-1.5 h-1.5 rounded-full bg-[var(--brand)] inline-block animate-pulse" aria-hidden="true" />
                Now in early access
              </div>

              <h1 className="text-4xl md:text-5xl lg:text-6xl font-semibold text-[var(--black)] leading-[1.05] tracking-tight mb-5">
                Land your AI engineer offer.<br />
                <span style={{ color: 'var(--brand)' }}>Practice the interview, don’t just read about it.</span>
              </h1>

              <p className="text-lg text-[var(--text-2)] mb-6 leading-relaxed">
                AgentCode is the first platform where AI engineers <em>practice</em> agentic-AI interviews — production-grade problems, AI-graded against expert rubrics, with hire/no-hire verdicts.
              </p>

              {/* Value props — three scannable reasons to choose AgentCode
                  over reading another blog post. Token-driven check icon so
                  dark mode keeps semantic green. */}
              <ul className="space-y-2.5 mb-7" aria-label="Why AgentCode">
                {[
                  { k: 'AI-graded in 8 seconds', v: 'Same Claude model the top labs use, scoring you against a 5-criterion rubric — not a thumbs-up.' },
                  { k: 'Real interview simulation', v: 'Practice with 45-minute mocks, follow-up questions, and a hire / no-hire verdict. Two interviews are free each month.' },
                  { k: 'Built around production work', v: '60+ problems modelled on actual interviews at Anthropic, OpenAI, Google, and Cohere.' },
                ].map(b => (
                  <li key={b.k} className="flex items-start gap-2.5 text-sm">
                    <svg className="w-4 h-4 flex-shrink-0 mt-0.5 text-[var(--brand)]" viewBox="0 0 20 20" fill="currentColor" aria-hidden>
                      <path fillRule="evenodd" d="M16.704 5.29a1 1 0 010 1.42l-7.5 7.5a1 1 0 01-1.42 0l-3.5-3.5a1 1 0 011.42-1.42L8.5 12.08l6.79-6.79a1 1 0 011.414 0z" clipRule="evenodd" />
                    </svg>
                    <div className="min-w-0">
                      <span className="font-semibold text-[var(--text)]">{b.k}.</span>{' '}
                      <span className="text-[var(--text-2)]">{b.v}</span>
                    </div>
                  </li>
                ))}
              </ul>

              <div className="flex flex-wrap items-center gap-3 mb-3">
                <Link href="/login"    className="btn-primary btn-lg">Start practicing free</Link>
                <Link href="/problems" className="btn-secondary btn-lg">See sample problems</Link>
              </div>
              <p className="text-sm text-[var(--text-3)]">
                Free tier · 10 problems · No credit card · Sign in with GitHub
              </p>
            </div>

            {/* Right: product preview card — kept; it shows the *menu*. */}
            <div className="flex-1 min-w-0 w-full lg:max-w-md">
              <div className="card shadow-lg overflow-hidden">
                <div className="card-header flex items-center justify-between">
                  <span className="text-[10px] font-mono text-[var(--text-3)] uppercase tracking-widest">Problem ladder</span>
                  <div className="flex items-center gap-3 text-xs">
                    <span style={{ color: 'var(--green)' }}>5 easy</span>
                    <span style={{ color: 'var(--yellow)' }}>4 medium</span>
                    <span style={{ color: 'var(--red)' }}>3 hard</span>
                  </div>
                </div>
                {sampleProblems.map((p) => (
                  <div
                    key={p.n}
                    className="flex items-center gap-3 px-4 py-3 border-b border-[var(--border)] border-l-2 last:border-b-0 hover:bg-[var(--surface-2)] transition-colors"
                    style={{ borderLeftColor: DIFF_COLOR[p.diff] }}
                  >
                    <span className="text-xs font-mono text-[var(--text-3)] tabular-nums w-5 flex-shrink-0">{p.n}</span>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="text-sm text-[var(--text)] truncate">{p.title}</span>
                        {p.pro && (
                          <span className="text-[9px] font-mono uppercase tracking-widest px-1.5 py-px rounded-sm border border-[var(--brand-border)] text-[var(--brand)] bg-[var(--brand-soft)] flex-shrink-0">
                            Pro
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-2 mt-1">
                        <span className="text-xs capitalize" style={{ color: DIFF_COLOR[p.diff] }}>{p.diff}</span>
                        <span className="text-xs text-[var(--text-3)]">·</span>
                        <span className="text-xs text-[var(--text-3)]">{p.topic}</span>
                        <span className="text-[10px] font-mono text-[var(--text-3)] border border-[var(--border)] px-1 rounded-sm bg-[var(--surface-2)]">{p.tag}</span>
                      </div>
                    </div>
                    <div className="flex-shrink-0 text-right">
                      {p.avg > 0 ? (
                        <span className="text-base tabular-nums font-semibold" style={{ color: p.avg >= 70 ? 'var(--green)' : 'var(--yellow)' }}>{p.avg}</span>
                      ) : (
                        <span className="text-sm text-[var(--text-3)]">—</span>
                      )}
                    </div>
                  </div>
                ))}
                <div className="px-4 py-3 bg-[var(--surface-1)] text-center">
                  <Link href="/problems" className="text-sm text-[var(--text-2)] hover:text-[var(--brand)] transition-colors font-medium">
                    + 25 more problems →
                  </Link>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* ── 2. Trust strip — replaces feature-stats with target-company proof ─ */}
      <section className="border-y border-[var(--border)] bg-[var(--surface-1)]">
        <div className="max-w-6xl mx-auto px-6 py-8">
          <p className="text-center text-xs font-mono uppercase tracking-widest text-[var(--text-3)] mb-4">
            Built for candidates targeting
          </p>
          <div className="flex flex-wrap items-center justify-center gap-x-10 gap-y-4">
            {['Anthropic', 'OpenAI', 'Google DeepMind', 'Cohere', 'Meta AI', 'xAI'].map(co => (
              <span key={co} className="text-base md:text-lg font-semibold text-[var(--text-2)] opacity-60 hover:opacity-100 transition-opacity">
                {co}
              </span>
            ))}
          </div>
        </div>
      </section>

      {/* ── 3. How it works — 3-step with brand-numbered medallions ──────── */}
      <section className="bg-[var(--surface)]">
        <div className="max-w-6xl mx-auto px-6 py-16 md:py-20">
          <div className="text-center mb-12">
            <span className="text-xs font-mono uppercase tracking-widest text-[var(--brand)]">How it works</span>
            <h2 className="text-3xl md:text-4xl font-semibold tracking-tight mt-2">
              From problem to hire-grade feedback in 3 steps.
            </h2>
          </div>
          <ol className="grid grid-cols-1 md:grid-cols-3 gap-6">
            {steps.map((s, i) => (
              <li key={s.n} className="card card-body shadow-sm relative">
                <div
                  className="inline-flex items-center justify-center w-10 h-10 rounded-full mb-4 font-semibold tabular-nums"
                  style={{ background: 'var(--brand)', color: 'var(--brand-fg)' }}
                  aria-hidden="true"
                >
                  {s.n}
                </div>
                <h3 className="text-lg font-semibold mb-2">{s.title}</h3>
                <p className="text-sm text-[var(--text-3)] leading-relaxed">{s.desc}</p>
                {/* Connector arrow on desktop, hidden on mobile */}
                {i < steps.length - 1 && (
                  <span aria-hidden="true" className="hidden md:block absolute -right-3 top-1/2 -translate-y-1/2 text-[var(--text-3)] text-xl select-none">
                    →
                  </span>
                )}
              </li>
            ))}
          </ol>
        </div>
      </section>

      {/* ── 4. Features ─────────────────────────────────────────────────── */}
      <section className="border-t border-[var(--border)] bg-[var(--surface-1)]">
        <div className="max-w-6xl mx-auto px-6 py-16">
          <div className="mb-10 max-w-2xl">
            <span className="text-xs font-mono uppercase tracking-widest text-[var(--brand)]">What you get</span>
            <h2 className="text-3xl md:text-4xl font-semibold tracking-tight mt-2">
              Everything you need to walk in already prepared.
            </h2>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {features.map((f) => (
              <article key={f.n} className="card card-body shadow-sm hover:shadow-md transition-all">
                <div className="flex items-center gap-3 mb-3">
                  <span
                    className="inline-flex items-center justify-center w-8 h-8 rounded-md font-mono text-xs font-semibold tabular-nums"
                    style={{ background: 'var(--brand-soft)', color: 'var(--brand)', border: '1px solid var(--brand-border)' }}
                    aria-hidden="true"
                  >
                    {f.n}
                  </span>
                  <h3 className="text-lg font-semibold text-[var(--black)]">{f.label}</h3>
                </div>
                <p className="text-sm text-[var(--text-3)] leading-relaxed">{f.desc}</p>
              </article>
            ))}
          </div>
        </div>
      </section>

      {/* ── 5. Result preview — SIMPLIFIED ──────────────────────────────────
          Old version showed full rubric breakdown + "avg score 61". This was
          anti-sales. New version: one verdict card with score, pass badge, and
          a single human sentence. Visitor sees the *outcome*, not the engine. */}
      <section className="bg-[var(--surface)]">
        <div className="max-w-6xl mx-auto px-6 py-16">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-12 items-center">
            <div>
              <span className="text-xs font-mono uppercase tracking-widest text-[var(--brand)]">What comes back</span>
              <h2 className="text-3xl md:text-4xl font-semibold tracking-tight mt-2 mb-4">
                Hire-grade feedback. In 8 seconds.
              </h2>
              <p className="text-base text-[var(--text-2)] leading-relaxed mb-6">
                Submit your solution and get a real interviewer-style verdict back: a calibrated score, the rubric breakdown, the gap that’d hurt you in the loop, and a clear pass/no-pass call. Not "yes that’s a great answer."
              </p>
              <ul className="space-y-2.5 mb-6">
                {[
                  'Same rubric every time — your 74 means the same thing as someone else’s 74',
                  'Specific actionable fixes, not generic praise',
                  'Pass / Borderline / No-pass verdict — like a real loop',
                ].map(b => (
                  <li key={b} className="text-sm text-[var(--text-2)] flex items-start gap-2.5">
                    <span aria-hidden="true" className="mt-0.5 flex-shrink-0" style={{ color: 'var(--brand)' }}>✓</span>
                    {b}
                  </li>
                ))}
              </ul>
              <Link href="/login" className="btn-primary">Try it free →</Link>
            </div>

            {/* Simplified verdict card */}
            <div className="card shadow-lg overflow-hidden">
              <div className="card-header flex items-center justify-between">
                <span className="text-sm text-[var(--text-2)] font-medium">The Infinite Loop Debug</span>
                <span className="text-xs text-[var(--text-3)] tabular-nums font-mono">8.2s</span>
              </div>
              <div className="px-6 py-6">
                <div className="flex items-baseline gap-2 mb-4">
                  <span className="text-6xl font-semibold text-[var(--black)] tracking-tight tabular-nums">74</span>
                  <span className="text-lg text-[var(--text-3)]">/100</span>
                  <span className="ml-3 badge-pass">Pass</span>
                </div>
                <p className="text-sm text-[var(--text-2)] leading-relaxed">
                  Strong root-cause identification. Your safeguard works but isn’t generalised — make the step limit configurable at the agent constructor instead of hard-coded. The{' '}
                  <code className="px-1 py-0.5 bg-[var(--surface-2)] border border-[var(--border)] text-[var(--text)] rounded-sm text-xs">
                    repeat_tool_call
                  </code>{' '}
                  detection signal is exactly the right alert.
                </p>
                <div className="mt-5 pt-5 border-t border-[var(--border)] grid grid-cols-4 gap-3">
                  {[['Root cause', 18], ['Fix', 20], ['Safeguard', 18], ['Detection', 18]].map(([l, v]) => (
                    <div key={String(l)} className="text-center">
                      <div className="text-lg font-semibold tabular-nums">{v}<span className="text-[var(--text-3)] text-xs">/25</span></div>
                      <div className="text-[10px] text-[var(--text-3)] uppercase tracking-wider mt-0.5">{l}</div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* ── 6. Differentiator ───────────────────────────────────────────── */}
      <section className="border-t border-[var(--border)] bg-[var(--surface-1)]">
        <div className="max-w-4xl mx-auto px-6 py-16 text-center">
          <span className="text-xs font-mono uppercase tracking-widest text-[var(--brand)]">The category</span>
          <h2 className="text-3xl md:text-4xl font-semibold tracking-tight mt-2 mb-4">
            LeetCode for the AI-engineer interview.
          </h2>
          <p className="text-lg text-[var(--text-2)] leading-relaxed">
            Algorithm interviews have LeetCode. System-design interviews have Hello Interview.<br />
            Agentic-AI interviews had nothing — until now. <strong className="text-[var(--brand)]">AgentCode is the only place</strong> to actually <em>solve</em> the problems Anthropic, OpenAI, and DeepMind candidates get asked.
          </p>
        </div>
      </section>

      {/* ── 7. Pricing ───────────────────────────────────────────────────── */}
      <section className="bg-[var(--surface)]">
        <div className="max-w-6xl mx-auto px-6 py-16">
          <div className="mb-10 text-center">
            <span className="text-xs font-mono uppercase tracking-widest text-[var(--brand)]">Pricing</span>
            <h2 className="text-3xl md:text-4xl font-semibold tracking-tight mt-2">Start free. Upgrade when it pays for itself.</h2>
            <p className="text-base text-[var(--text-3)] mt-3 max-w-md mx-auto">
              One offer at one of the labs covers Pro for a decade.
            </p>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 max-w-3xl mx-auto">
            <div className="card card-body shadow-sm">
              <div className="text-xs font-mono text-[var(--text-3)] uppercase tracking-widest mb-3">Free</div>
              <div className="flex items-baseline gap-2 mb-5">
                <span className="text-3xl font-semibold tracking-tight">$0</span>
                <span className="text-sm text-[var(--text-3)]">forever</span>
              </div>
              <ul className="space-y-2 mb-6">
                {['10 problems', '5 submissions / day', '3 sandbox runs / day', '1 hint / problem', 'Global leaderboard'].map(f => (
                  <li key={f} className="text-sm text-[var(--text-2)] flex items-start gap-2">
                    <span aria-hidden="true" className="text-[var(--green)] mt-px">✓</span>
                    {f}
                  </li>
                ))}
              </ul>
              <Link href="/login" className="btn-secondary w-full">Get started free</Link>
            </div>

            <div
              className="card card-body shadow-lg relative"
              style={{ borderColor: 'var(--brand-border)', borderWidth: 2 }}
            >
              <span
                className="absolute -top-3 left-6 text-xs font-medium px-3 py-1 rounded-full"
                style={{ background: 'var(--brand)', color: 'var(--brand-fg)' }}
              >
                Most popular
              </span>
              <div className="text-xs font-mono uppercase tracking-widest mb-3" style={{ color: 'var(--brand)' }}>Pro</div>
              <div className="flex items-baseline gap-2 mb-5">
                <span className="text-3xl font-semibold tracking-tight">$19</span>
                <span className="text-sm text-[var(--text-3)]">/ month</span>
                <span className="text-sm text-[var(--text-3)] ml-2">or $99/yr</span>
              </div>
              <ul className="space-y-2 mb-6">
                {[
                  'All 30+ problems',
                  'Unlimited submissions',
                  'E2B sandbox — 30 runs / day',
                  'Live interview simulator',
                  'Hints + reference solutions',
                  'Skill radar &amp; history',
                ].map(f => (
                  <li key={f} className="text-sm text-[var(--text)] flex items-start gap-2">
                    <span aria-hidden="true" style={{ color: 'var(--brand)' }} className="mt-px font-semibold">✓</span>
                    <span dangerouslySetInnerHTML={{ __html: f }} />
                  </li>
                ))}
              </ul>
              <Link href="/login" className="btn-primary w-full">Start Pro trial →</Link>
            </div>
          </div>
        </div>
      </section>

      {/* ── 8. FAQ — handles objections ─────────────────────────────────── */}
      <section className="border-t border-[var(--border)] bg-[var(--surface-1)]">
        <div className="max-w-3xl mx-auto px-6 py-16">
          <div className="mb-8 text-center">
            <span className="text-xs font-mono uppercase tracking-widest text-[var(--brand)]">FAQ</span>
            <h2 className="text-3xl md:text-4xl font-semibold tracking-tight mt-2">Common questions</h2>
          </div>
          <div className="space-y-3">
            {faqs.map((f, i) => (
              <details
                key={i}
                className="card card-body shadow-sm cursor-pointer group"
              >
                <summary className="text-base font-semibold text-[var(--text)] flex items-center justify-between list-none">
                  <span>{f.q}</span>
                  <span aria-hidden="true" className="text-[var(--text-3)] text-xl group-open:rotate-45 transition-transform select-none">+</span>
                </summary>
                <p className="text-sm text-[var(--text-2)] leading-relaxed mt-3">{f.a}</p>
              </details>
            ))}
          </div>
        </div>
      </section>

      {/* ── 9. Final CTA ────────────────────────────────────────────────── */}
      <section className="bg-[var(--surface)]">
        <div className="max-w-3xl mx-auto px-6 py-20 text-center">
          <h2 className="text-3xl md:text-5xl font-semibold tracking-tight mb-4">
            Stop reading interview prep.<br />
            <span style={{ color: 'var(--brand)' }}>Start practicing it.</span>
          </h2>
          <p className="text-lg text-[var(--text-2)] mb-8 max-w-xl mx-auto">
            Free tier opens 10 problems and the AI evaluator. No credit card. Sign in with GitHub.
          </p>
          <div className="flex flex-wrap items-center justify-center gap-3">
            <Link href="/login"   className="btn-primary btn-lg">Start practicing free</Link>
            <Link href="/pricing" className="btn-secondary btn-lg">See Pro features</Link>
          </div>
        </div>
      </section>

      {/* ── Footer ──────────────────────────────────────────────────────── */}
      <footer className="border-t border-[var(--border)] bg-[var(--surface-1)]">
        <div className="max-w-6xl mx-auto px-6 py-8 grid grid-cols-2 md:grid-cols-4 gap-6">
          <div className="col-span-2 md:col-span-2">
            <div className="font-semibold text-[var(--black)] mb-2">AgentCode</div>
            <p className="text-sm text-[var(--text-3)] max-w-xs">
              The first practice platform for agentic-AI engineer interviews.
            </p>
          </div>
          <div>
            <div className="text-xs font-mono uppercase tracking-widest text-[var(--text-3)] mb-3">Product</div>
            <ul className="space-y-1.5 text-sm">
              <li><Link href="/problems" className="text-[var(--text-2)] hover:text-[var(--brand)]">Problems</Link></li>
              <li><Link href="/leaderboard" className="text-[var(--text-2)] hover:text-[var(--brand)]">Leaderboard</Link></li>
              <li><Link href="/pricing" className="text-[var(--text-2)] hover:text-[var(--brand)]">Pricing</Link></li>
            </ul>
          </div>
          <div>
            <div className="text-xs font-mono uppercase tracking-widest text-[var(--text-3)] mb-3">Account</div>
            <ul className="space-y-1.5 text-sm">
              <li><Link href="/login" className="text-[var(--text-2)] hover:text-[var(--brand)]">Sign in</Link></li>
              <li><Link href="/login" className="text-[var(--text-2)] hover:text-[var(--brand)]">Get started</Link></li>
            </ul>
          </div>
        </div>
        <div className="border-t border-[var(--border)] py-4 text-center">
          <span className="text-xs text-[var(--text-3)]">© {new Date().getFullYear()} AgentCode · Built for AI engineers, by AI engineers.</span>
        </div>
      </footer>
    </div>
  )
}
