'use client'

// The Hearth — Token-2022 Inspector.
// Default view = the $ASHEM mint. Users can paste any Solana mint to see which powers over the token
// are still live, who holds them and what each one means. No score, no "safe" verdict — just facts.
// Data via /api/hearth/token (server-side, on-chain reads).

import { useCallback, useEffect, useState, type FormEvent } from 'react'

type Level = 'critical' | 'limited' | 'info' | 'off'
interface Power {
  key: string
  label: string
  level: Level
  authority?: string | null
  detail: string
  identity?: { kind: string; label: string }
}
interface Result {
  ok: boolean
  found: boolean
  mode?: 'ashem' | 'mint'
  reason?: string
  mint?: string
  resolvedFrom?: string
  program?: 'token-2022' | 'spl-token'
  name?: string | null
  symbol?: string | null
  decimals?: number
  supply?: string
  powers?: Power[]
  fee?: {
    bps: number
    maxFee: string | null
    withheldInMint: string
    scheduled?: { bps: number; maxFee: string | null; epoch: number; etaDays: number; increase: boolean }
  } | null
  holders?: { accounts: number; withBalance: number; withheld: string | null } | null
  unrecognized?: string[]
  notes?: string[]
}

const REASONS: Record<string, string> = {
  'not-found': 'No account found at that address. Paste the token’s mint address.',
  'not-a-mint': 'That address isn’t a token mint. Paste the token’s mint (contract) address.',
  'is-pool': 'That’s a liquidity pool, not a token. Check it in the LP Lock Verifier above, or paste the token’s mint here.',
  'invalid-address': 'That doesn’t look like a Solana address.',
  'too-fast': 'Too many checks — wait a few seconds and try again.',
  'rpc-error': 'The Solana RPC is busy right now. Try again in a moment.',
  error: 'Something went wrong. Try again.',
}

const LEVEL: Record<Level, { icon: string; text: string }> = {
  critical: { icon: '🔴', text: 'Can affect your tokens' },
  limited: { icon: '🟡', text: 'Active, limited' },
  info: { icon: 'ℹ️', text: 'Info' },
  off: { icon: '🟢', text: 'Off' },
}

const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`
const solscan = (a: string) => `https://solscan.io/account/${a}`

function units(raw: string, decimals: number): string {
  const n = BigInt(raw)
  const base = 10n ** BigInt(decimals)
  const whole = n / base
  const frac = Number(n % base) / Number(base)
  const v = Number(whole) + frac
  return v.toLocaleString('en-US', { maximumFractionDigits: v >= 1000 ? 0 : 4 })
}
const feePct = (bps: number) => `${(bps / 100).toLocaleString('en-US', { maximumFractionDigits: 2 })}%`

export default function TokenInspector() {
  const [input, setInput] = useState('')
  const [loading, setLoading] = useState(true)
  const [res, setRes] = useState<Result | null>(null)

  const fetchResult = useCallback(async (mint?: string): Promise<Result> => {
    try {
      const url = mint ? `/api/hearth/token?mint=${encodeURIComponent(mint)}` : '/api/hearth/token'
      return (await (await fetch(url, { cache: 'no-store' })).json()) as Result
    } catch {
      return { ok: false, found: false, reason: 'error' }
    }
  }, [])

  const run = useCallback(async (mint?: string) => {
    setLoading(true)
    setRes(await fetchResult(mint))
    setLoading(false)
  }, [fetchResult])

  // Initial load ($ASHEM): state is only set from the async callback.
  useEffect(() => {
    let alive = true
    fetchResult().then((r) => {
      if (!alive) return
      setRes(r)
      setLoading(false)
    })
    return () => { alive = false }
  }, [fetchResult])

  const onSubmit = (e: FormEvent) => {
    e.preventDefault()
    const v = input.trim()
    if (v) run(v)
  }
  const showAshem = () => { setInput(''); run() }

  const powers = res?.powers ?? []
  const count = (l: Level) => powers.filter((p) => p.level === l).length
  const dec = res?.decimals ?? 0

  return (
    <section className="dashboard-panel scanner-panel" id="token" aria-labelledby="token-title">
      <div className="panel-heading">
        <h2 id="token-title">Token-2022 Inspector</h2>
        <span className="eyebrow">AUTHORITIES · EXTENSIONS</span>
      </div>
      <p className="scanner-sub">
        Who can still change this token? See which powers are live, who holds them and what each one can do —
        read straight from the mint, with a link to every authority.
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
        <button type="submit" className="scan-btn" disabled={loading}>{loading ? 'Inspecting…' : 'Inspect'}</button>
        {res?.mode === 'mint' && <button type="button" className="scan-reset" onClick={showAshem}>Show $ASHEM</button>}
      </form>

      {loading ? (
        <div className="scanner-skeleton" aria-hidden="true"><span /><span /><span /></div>
      ) : res?.found ? (
        <div className="scanner-result">
          <div className="scanner-head">
            <div className="scanner-idn">
              <span className="scanner-names">
                <span className="scanner-token">{res.name || 'Unnamed token'}{res.symbol ? ` · ${res.symbol}` : ''}</span>
                {res.mode === 'ashem' ? <span className="scanner-tag">official $ASHEM mint</span> : (
                  <a className="scanner-tag" href={solscan(res.mint!)} target="_blank" rel="noreferrer">{short(res.mint!)}</a>
                )}
              </span>
            </div>
            <span className="risk-badge risk-nodata">{res.program === 'token-2022' ? 'Token-2022' : 'Classic SPL'}</span>
          </div>

          {res.resolvedFrom && <p className="scanner-info">ℹ You pasted a token account — showing its mint.</p>}

          <p className="token-summary">
            <span><strong>{count('critical')}</strong> can affect your tokens</span>
            <span><strong>{count('limited')}</strong> active, limited</span>
            <span><strong>{count('off')}</strong> off</span>
          </p>

          {res.fee?.scheduled && (
            <p className={res.fee.scheduled.increase ? 'scanner-warn' : 'scanner-info'}>
              {res.fee.scheduled.increase ? '⚠' : 'ℹ'} Transfer fee changes from {feePct(res.fee.bps)} to {feePct(res.fee.scheduled.bps)} at epoch{' '}
              {res.fee.scheduled.epoch} (~{res.fee.scheduled.etaDays} days).
            </p>
          )}

          <ul className="lock-list token-powers">
            {powers.map((p) => (
              <li key={p.key + p.label} className={`power-${p.level}`}>
                <span className="power-main">
                  <span className="power-label">{LEVEL[p.level].icon} <strong>{p.label}</strong> <em>· {LEVEL[p.level].text}</em></span>
                  <span className="power-detail">{p.detail}</span>
                  {p.identity && <span className="power-who">{p.identity.label}</span>}
                </span>
                {p.authority && (
                  <span className="lock-proof"><a href={solscan(p.authority)} target="_blank" rel="noreferrer">{short(p.authority)} ↗</a></span>
                )}
              </li>
            ))}
          </ul>

          <div className="scanner-metrics">
            <div><span className="eyebrow">SUPPLY</span><strong>{res.supply ? units(res.supply, dec) : '—'}</strong></div>
            {res.fee && <div><span className="eyebrow">TRANSFER FEE</span><strong>{feePct(res.fee.bps)}{res.fee.maxFee ? '' : ' · no cap'}</strong></div>}
            {res.holders && <div><span className="eyebrow">HOLDERS</span><strong>{res.holders.withBalance.toLocaleString('en-US')}</strong></div>}
            {res.fee && res.holders?.withheld != null && (
              <div><span className="eyebrow">FEES WITHHELD</span><strong>{units((BigInt(res.holders.withheld) + BigInt(res.fee.withheldInMint)).toString(), dec)}</strong></div>
            )}
          </div>

          {res.mode === 'ashem' && (
            <p className="scanner-info">
              ℹ The two live authorities are kept on purpose: the public guard uses them to harvest fees (2/3 burn, 1/3 dev)
              and revokes both at the endgame. ·{' '}
              <a href="https://github.com/AshandEmber-Sol/-ASHEM/blob/main/.github/workflows/endgame-mainnet.yml" target="_blank" rel="noreferrer">See the workflow ↗</a>
            </p>
          )}
          {res.unrecognized && res.unrecognized.length > 0 && (
            <p className="scanner-warn">⚠ Unrecognized extension{res.unrecognized.length === 1 ? '' : 's'}: {res.unrecognized.join(', ')}. Check it before trusting this token.</p>
          )}
          {res.notes?.map((n) => <p key={n} className="scanner-info">ℹ {n}</p>)}
        </div>
      ) : (
        <div className="scanner-msg">{REASONS[res?.reason || 'error'] || REASONS.error}</div>
      )}

      <details className="scanner-guide">
        <summary>How to read it</summary>
        <ol>
          <li>🔴 <strong>Can affect your tokens</strong>: someone can create more tokens, freeze wallets, move or burn tokens from any wallet, or block transfers.</li>
          <li>🟡 <strong>Active, limited</strong>: someone holds the power, but it can’t touch anyone’s balance — for example changing the fee or the name.</li>
          <li>🟢 <strong>Off</strong>: revoked. Nobody can turn it back on.</li>
          <li>🔴 isn’t proof of a scam. Stablecoins and regulated tokens often keep freeze or delegate powers by design. It tells you who you’re trusting.</li>
          <li>Paste the token’s <strong>mint</strong> address. Works with Token-2022 and classic SPL tokens.</li>
        </ol>
      </details>

      <p className="scanner-disclaimer">
        Shows what a token’s authorities can do and who holds them — not the liquidity (use the LP Lock Verifier),
        not holder concentration. Not financial advice. Data read on-chain via Solana RPC.
      </p>
    </section>
  )
}
