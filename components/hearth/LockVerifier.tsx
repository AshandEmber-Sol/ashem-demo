'use client'

// The Hearth — LP Lock Verifier.
// Default view = the $ASHEM pool. Users can paste any supported Solana pool to see how much of its
// liquidity is burned, locked forever, time-locked or withdrawable — every number links to its proof.
// Data via /api/hearth/locks (server-side, on-chain reads).

import { useCallback, useEffect, useState, type FormEvent } from 'react'

interface LockEntry {
  kind: string
  pct: number
  until?: number | null
  cancelable?: boolean
  proof?: string
  label: string
}
interface Result {
  ok: boolean
  found: boolean
  mode?: 'ashem' | 'pool'
  reason?: string
  pool?: string
  poolLabel?: string
  basis?: 'lp-tokens' | 'liquidity' | 'position-value'
  buckets?: { burned: number; lockedForever: number; timeLocked: number; unlocked: number; unclassified: number }
  locks?: LockEntry[]
  unlockedTop?: { owner: string; pct: number }[]
  positions?: number
  notes?: string[]
  raydiumBurnPercent?: number | null
}

const REASONS: Record<string, string> = {
  'not-found': 'No account found at that address. Use the pool (pair) address — not the token mint.',
  unsupported: 'This pool type isn’t supported yet. Supported: Raydium CPMM / AMM v4 / CLMM, PumpSwap, Meteora DAMM v2 / DLMM.',
  'invalid-address': 'That doesn’t look like a Solana address.',
  'too-fast': 'Too many checks — wait a few seconds and try again.',
  'too-many-positions': 'This pool has too many positions to verify here.',
  'rpc-error': 'The Solana RPC is busy right now. Try again in a moment.',
  error: 'Something went wrong. Try again.',
}

const BASIS: Record<string, string> = {
  'lp-tokens': 'Measured in LP tokens',
  liquidity: 'Measured in pool liquidity',
  'position-value': 'Measured by position value',
}

const SEGMENTS = [
  { key: 'burned', label: 'Burned', cls: 'seg-forever' },
  { key: 'lockedForever', label: 'Locked forever', cls: 'seg-forever-2' },
  { key: 'timeLocked', label: 'Time-locked', cls: 'seg-time' },
  { key: 'unlocked', label: 'Unlocked', cls: 'seg-open' },
  { key: 'unclassified', label: 'Not classified', cls: 'seg-unknown' },
] as const

const fmtPct = (n: number) => (n > 0 && n < 0.01 ? '<0.01%' : `${n.toLocaleString('en-US', { maximumFractionDigits: 2 })}%`)
const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`
const solscan = (a: string) => `https://solscan.io/account/${a}`

function untilText(ts?: number | null): string {
  if (!ts) return ''
  const days = Math.round((ts * 1000 - Date.now()) / 86_400_000)
  const date = new Date(ts * 1000).toISOString().slice(0, 10)
  return days > 0 ? `unlocks ${date} (in ${days} day${days === 1 ? '' : 's'})` : `unlock date ${date} has passed`
}

export default function LockVerifier() {
  const [input, setInput] = useState('')
  const [loading, setLoading] = useState(true)
  const [res, setRes] = useState<Result | null>(null)

  const fetchResult = useCallback(async (pool?: string): Promise<Result> => {
    try {
      const url = pool ? `/api/hearth/locks?pool=${encodeURIComponent(pool)}` : '/api/hearth/locks'
      return (await (await fetch(url, { cache: 'no-store' })).json()) as Result
    } catch {
      return { ok: false, found: false, reason: 'error' }
    }
  }, [])

  const run = useCallback(async (pool?: string) => {
    setLoading(true)
    setRes(await fetchResult(pool))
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

  const b = res?.buckets
  const permanent = b ? b.burned + b.lockedForever : 0

  return (
    <section className="dashboard-panel scanner-panel" id="locks" aria-labelledby="locks-title">
      <div className="panel-heading">
        <h2 id="locks-title">LP Lock Verifier</h2>
        <span className="eyebrow">BURNED · LOCKED · OPEN</span>
      </div>
      <p className="scanner-sub">
        Can the liquidity be pulled? Check how much of a pool is burned, locked forever, time-locked or
        withdrawable — read straight from the chain, with a link to every proof.
      </p>

      <form className="scanner-form" onSubmit={onSubmit}>
        <input
          type="text"
          spellCheck={false}
          placeholder="Paste a Solana pool address…"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          aria-label="Solana pool address"
        />
        <button type="submit" className="scan-btn" disabled={loading}>{loading ? 'Verifying…' : 'Verify'}</button>
        {res?.mode === 'pool' && <button type="button" className="scan-reset" onClick={showAshem}>Show $ASHEM</button>}
      </form>

      {loading ? (
        <div className="scanner-skeleton" aria-hidden="true"><span /><span /><span /></div>
      ) : res?.found && b ? (
        <div className="scanner-result">
          <div className="scanner-head">
            <div className="scanner-idn">
              <span className="scanner-names">
                <span className="scanner-token">{res.poolLabel} pool</span>
                {res.mode === 'ashem' ? <span className="scanner-tag">official $ASHEM pool</span> : (
                  <a className="scanner-tag" href={solscan(res.pool!)} target="_blank" rel="noreferrer">{short(res.pool!)}</a>
                )}
              </span>
            </div>
            <span className={`risk-badge ${permanent >= 99.9 ? 'risk-healthy' : b.unlocked > 50 ? 'risk-very-thin' : 'risk-thin'}`}>
              {fmtPct(permanent)} permanent
            </span>
          </div>

          <div className="lock-bar" role="img" aria-label={SEGMENTS.map((s) => `${s.label} ${fmtPct(b[s.key])}`).join(', ')}>
            {SEGMENTS.map((s) => (b[s.key] > 0 ? <span key={s.key} className={s.cls} style={{ width: `${Math.max(1, b[s.key])}%` }} /> : null))}
          </div>

          <ul className="lock-legend">
            {SEGMENTS.filter((s) => b[s.key] > 0).map((s) => (
              <li key={s.key}><span className={`lock-dot ${s.cls}`} />{s.label} <strong>{fmtPct(b[s.key])}</strong></li>
            ))}
          </ul>

          {res.locks && res.locks.length > 0 && (
            <ul className="lock-list">
              {res.locks.map((l, i) => (
                <li key={i}>
                  <span>{l.label}{l.until ? <em> · {untilText(l.until)}</em> : null}</span>
                  <span className="lock-proof">
                    <strong>{fmtPct(l.pct)}</strong>
                    {l.proof && <a href={solscan(l.proof)} target="_blank" rel="noreferrer">proof ↗</a>}
                  </span>
                </li>
              ))}
            </ul>
          )}

          {res.unlockedTop && res.unlockedTop.length > 0 && (
            <div className="lock-holders">
              <span className="eyebrow">TOP UNLOCKED HOLDERS — THEY CAN WITHDRAW</span>
              <ul>
                {res.unlockedTop.map((h) => (
                  <li key={h.owner}><a href={solscan(h.owner)} target="_blank" rel="noreferrer">{short(h.owner)}</a><strong>{fmtPct(h.pct)}</strong></li>
                ))}
              </ul>
            </div>
          )}

          <p className="risk-note">
            {BASIS[res.basis || 'lp-tokens']}{res.positions ? ` · ${res.positions.toLocaleString('en-US')} position${res.positions === 1 ? '' : 's'}` : ''}
            {typeof res.raydiumBurnPercent === 'number' ? ` · Raydium API reports ${res.raydiumBurnPercent}% burned/locked` : ''}
          </p>
          {res.notes?.map((n) => <p key={n} className="scanner-info">ℹ {n}</p>)}
        </div>
      ) : (
        <div className="scanner-msg">{REASONS[res?.reason || 'error'] || REASONS.error}</div>
      )}

      <details className="scanner-guide">
        <summary>How to read it</summary>
        <ol>
          <li><strong>Burned</strong> and <strong>locked forever</strong> liquidity can never be withdrawn — not by the team, not by anyone.</li>
          <li><strong>Time-locked</strong> liquidity comes back to its owner on the date shown. A lock its creator can cancel is counted as unlocked.</li>
          <li><strong>Unlocked</strong> means whoever holds that share can withdraw it. That’s normal for many pools — it isn’t proof of a scam, just something to know.</li>
          <li>Paste the <strong>pool (pair) address</strong>, not the token mint. Supported: Raydium CPMM, AMM v4 and CLMM · PumpSwap · Meteora DAMM v2 and DLMM.</li>
        </ol>
      </details>

      <p className="scanner-disclaimer">
        Checks liquidity locks only — not mint/freeze authorities, holder concentration or other risks. Not financial
        advice. Data read on-chain via Solana RPC; Raydium pools cross-checked with the Raydium API.
      </p>
    </section>
  )
}
