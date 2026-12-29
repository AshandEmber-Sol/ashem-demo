'use client'

// The Hearth — Token Report (ashem.xyz/report?mint=…).
// One mint in, every Hearth check out, as plain-language flags. Shareable: the URL carries the mint.
// No score and no verdict on purpose — flags state facts; they never say a token is safe.

import { useCallback, useEffect, useState, type FormEvent } from 'react'
import './hearth.css'
import { PriceChart } from './PriceChart'

type FlagLevel = 'critical' | 'caution' | 'info' | 'ok'
interface Flag { level: FlagLevel; source: 'token' | 'liquidity' | 'locks'; title: string; detail: string }
interface Result {
  ok: boolean
  found: boolean
  mode?: 'ashem' | 'mint'
  reason?: string
  mint?: string
  isAshem?: boolean
  name?: string | null
  symbol?: string | null
  logoUrl?: string | null
  program?: 'token-2022' | 'spl-token'
  flags?: Flag[]
  counts?: Record<FlagLevel, number>
  pool?: { address: string; label: string } | null
  notes?: string[]
}

const ASHEM_MINT = 'BGRvzRVpdPvzHQXPax5MqERsxZLprvWVTvUzpUUUhXot'
const LINKS = {
  home: '/', hearth: '/hearth', demo: '/demo', terms: '/terms',
  x: 'https://x.com/ashembersol',
  discord: 'https://discord.gg/x2EXHsztxp',
  reddit: 'https://www.reddit.com/r/AshAndEmber/',
  github: 'https://github.com/AshandEmber-Sol',
}

const LEVEL: Record<FlagLevel, { icon: string; text: string }> = {
  critical: { icon: '🔴', text: 'Can affect your tokens' },
  caution: { icon: '🟡', text: 'Worth knowing' },
  info: { icon: 'ℹ️', text: 'Context' },
  ok: { icon: '🟢', text: 'Checked' },
}
const SOURCE: Record<Flag['source'], string> = {
  token: 'Token-2022 Inspector',
  liquidity: 'Liquidity Risk Scanner',
  locks: 'LP Lock Verifier',
}

const REASONS: Record<string, string> = {
  'not-found': 'No account found at that address. Paste the token’s mint address.',
  'not-a-mint': 'That address isn’t a token mint. Paste the token’s mint (contract) address.',
  'is-pool': 'That’s a liquidity pool, not a token. Paste the token’s mint here, or check the pool in the LP Lock Verifier on The Hearth.',
  'invalid-address': 'That doesn’t look like a Solana address.',
  'too-fast': 'Too many reports — wait a few seconds and try again.',
  'rpc-error': 'The Solana RPC is busy right now. Try again in a moment.',
  error: 'Something went wrong. Try again.',
}

const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`
const solscan = (a: string) => `https://solscan.io/account/${a}`

async function fetchReport(mint: string): Promise<Result> {
  try {
    const r = await fetch(`/api/hearth/report${mint ? `?mint=${encodeURIComponent(mint)}` : ''}`, { cache: 'no-store' })
    return await r.json()
  } catch {
    return { ok: false, found: false, reason: 'error' }
  }
}

export default function TokenReport({ initialMint }: { initialMint: string }) {
  const [input, setInput] = useState(initialMint && initialMint !== ASHEM_MINT ? initialMint : '')
  const [res, setRes] = useState<Result | null>(null)
  const [loading, setLoading] = useState(true)
  const [copied, setCopied] = useState(false)

  const run = useCallback(async (mint: string) => {
    setLoading(true)
    setCopied(false)
    const r = await fetchReport(mint)
    setRes(r)
    setLoading(false)
  }, [])

  useEffect(() => {
    let live = true
    fetchReport(initialMint).then((r) => {
      if (!live) return
      setRes(r)
      setLoading(false)
    })
    return () => { live = false }
  }, [initialMint])

  const go = (mint: string) => {
    const url = mint && mint !== ASHEM_MINT ? `/report?mint=${encodeURIComponent(mint)}` : '/report'
    window.history.replaceState(null, '', url)
    run(mint)
  }
  const onSubmit = (e: FormEvent) => {
    e.preventDefault()
    const v = input.trim()
    if (v) go(v)
  }
  const showAshem = () => {
    setInput('')
    go('')
  }
  const copyLink = async () => {
    // Warm the preview image at the CDN, so X / Discord get it at once when the link is pasted.
    fetch(`/api/og/report${window.location.search}`).catch(() => {})
    try {
      await navigator.clipboard.writeText(window.location.href)
      setCopied(true)
    } catch { /* clipboard blocked — the URL bar still has it */ }
  }

  const flags = res?.flags ?? []
  const c = res?.counts ?? { critical: 0, caution: 0, info: 0, ok: 0 }

  return (
    <div id="top" className="app-shell ashem-hearth">
      <header className="site-header">
        <a className="brand" href={LINKS.home} aria-label="Ash and Ember home">
          <span className="ember-mark" aria-hidden="true" />
          <span>Ash &amp; Ember</span>
          <span className="brand-code">$ASHEM</span>
        </a>
        <nav aria-label="Primary navigation" className="nav-links">
          <a href={LINKS.home}>Home</a>
          <a href={LINKS.hearth}>The Hearth</a>
          <a href={LINKS.demo}>Demo</a>
        </nav>
      </header>

      <main>
        <section className="dashboard-panel scanner-panel report-panel" aria-labelledby="report-title">
          <div className="panel-heading">
            <h1 id="report-title">Token Report</h1>
            <span className="eyebrow">THE HEARTH · ON-CHAIN</span>
          </div>
          <p className="scanner-sub">
            Paste any Solana token. One report runs every check from The Hearth — who can still change the token,
            how deep its liquidity is and whether that liquidity can be pulled — and says what each finding means.
          </p>

          <form className="scanner-form" onSubmit={onSubmit}>
            <input
              type="text"
              spellCheck={false}
              placeholder="Paste a token mint address…"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              aria-label="Solana token mint address"
            />
            <button type="submit" className="scan-btn" disabled={loading}>{loading ? 'Checking…' : 'Run report'}</button>
            {res?.mode === 'mint' && <button type="button" className="scan-reset" onClick={showAshem}>Show $ASHEM</button>}
          </form>

          {loading ? (
            <div className="scanner-skeleton" aria-hidden="true"><span /><span /><span /></div>
          ) : res?.found ? (
            <div className="scanner-result">
              <div className="scanner-head">
                <div className="scanner-idn">
                  {res.logoUrl && (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img className="scanner-logo" src={res.logoUrl} alt="" width={30} height={30} />
                  )}
                  <span className="scanner-names">
                    <span className="scanner-token">{res.name || 'Unnamed token'}{res.symbol ? ` · ${res.symbol}` : ''}</span>
                    {res.isAshem ? <span className="scanner-tag">official $ASHEM mint</span> : (
                      <a className="scanner-tag" href={solscan(res.mint!)} target="_blank" rel="noreferrer">{short(res.mint!)} ↗</a>
                    )}
                  </span>
                </div>
                <button type="button" className="scan-reset report-share" onClick={copyLink}>{copied ? 'Link copied ✓' : 'Copy link'}</button>
              </div>

              <p className="token-summary">
                <span><strong>{c.critical}</strong> can affect your tokens</span>
                <span><strong>{c.caution}</strong> worth knowing</span>
                <span><strong>{c.ok}</strong> checked</span>
              </p>

              <ul className="lock-list report-flags">
                {flags.map((f, i) => (
                  <li key={i} className={`flag-${f.level}`}>
                    <span className="power-main">
                      <span className="power-label">{LEVEL[f.level].icon} <strong>{f.title}</strong></span>
                      <span className="power-detail">{f.detail}</span>
                      <span className="power-who">{SOURCE[f.source]} · {LEVEL[f.level].text}</span>
                    </span>
                  </li>
                ))}
              </ul>

              {res.pool && res.mint && <PriceChart pool={res.pool.address} mint={res.mint} poolLabel={res.pool.label} />}

              {res.pool && (
                <p className="scanner-info">
                  ℹ Liquidity checks use its top pool ({res.pool.label}):{' '}
                  <a href={solscan(res.pool.address)} target="_blank" rel="noreferrer">{short(res.pool.address)} ↗</a>
                </p>
              )}
              {res.notes?.map((n) => <p key={n} className="scanner-info">ℹ {n}</p>)}
            </div>
          ) : (
            <p className="scanner-msg">{REASONS[res?.reason || 'error'] || REASONS.error}</p>
          )}

          <details className="scanner-guide">
            <summary>What this report covers — and what it doesn’t</summary>
            <ol>
              <li><strong>Covered:</strong> every authority and Token-2022 extension on the mint, the depth of its top pool against its valuation, how much of that pool’s liquidity is burned, locked or withdrawable, and its price history there.</li>
              <li><strong>Not covered:</strong> who holds the supply, team or insider wallets, off-chain promises, and liquidity on exchanges we don’t read.</li>
              <li>There’s no overall score on purpose. A green flag means one thing was checked — not that the token is safe or worth buying.</li>
              <li>Each flag names the tool it came from. Open that tool on <a href={`${LINKS.hearth}#hearth`}>The Hearth</a> for the full detail.</li>
            </ol>
          </details>

          <p className="scanner-disclaimer">
            Read-only and informational, not financial advice. Data comes from Solana on-chain reads and the
            {' '}<a href="https://www.geckoterminal.com" target="_blank" rel="noreferrer">GeckoTerminal</a> API, and can be
            delayed or incomplete. Always verify before you act. · <a href={LINKS.terms}>Terms &amp; Risk</a>
          </p>
        </section>
      </main>

      <footer>
        <nav aria-label="Footer navigation">
          <a href={LINKS.home}>Home</a>
          <a href={LINKS.hearth}>The Hearth</a>
          <a href={LINKS.x} target="_blank" rel="noreferrer">X</a>
          <a href={LINKS.discord} target="_blank" rel="noreferrer">Discord</a>
          <a href={LINKS.reddit} target="_blank" rel="noreferrer">Reddit</a>
          <a href={LINKS.github} target="_blank" rel="noreferrer">GitHub</a>
          <a href={LINKS.terms}>Terms &amp; Risk</a>
        </nav>
        <p>$ASHEM · verifiable on-chain · we publish proof</p>
      </footer>
    </div>
  )
}
