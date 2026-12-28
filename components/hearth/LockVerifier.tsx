'use client'

// The Hearth — LP Lock Verifier.
// Default view = the $ASHEM pool. Users can paste any supported Solana pool — or a token mint, and we find
// its pools — to see how much of its liquidity is burned, locked forever, time-locked or withdrawable.
// Every number links to its proof.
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
  poolType?: string
  buckets?: { burned: number; lockedForever: number; timeLocked: number; unlocked: number; protocol: number; unclassified: number }
  locks?: LockEntry[]
  unlockedTop?: { owner: string; pct: number }[]
  positions?: number
  notes?: string[]
  raydiumBurnPercent?: number | null
  curve?: { mint: string | null; progressPct: number; realSol: number; complete: boolean }
  resolvedFrom?: { mint: string; source: 'pump' | 'index' }
  otherPools?: { pool: string; label: string; liquidityUsd: number | null }[]
}

const REASONS: Record<string, string> = {
  'not-found': 'No account found at that address on Solana mainnet.',
  unsupported: 'That address isn’t a pool we support yet. Supported: Raydium CPMM / AMM v4 / CLMM, Orca Whirlpool, PumpSwap, pump.fun bonding curves, Meteora DAMM v2 / DLMM — or paste the token mint.',
  'mint-no-pools': 'That’s a token mint, but none of its pools is on a supported DEX (or it has no pool yet).',
  'token-account': 'That’s a token account (a wallet’s balance), not a pool. Paste the pool address or the token mint.',
  'curve-complete': 'This pump.fun curve has graduated, but its PumpSwap pool couldn’t be found. Paste the token mint instead.',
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
  { key: 'protocol', label: 'Held by the curve (no LP yet)', cls: 'seg-protocol' },
  { key: 'unclassified', label: 'Not classified', cls: 'seg-unknown' },
] as const

const fmtPct = (n: number) => (n > 0 && n < 0.01 ? '<0.01%' : `${n.toLocaleString('en-US', { maximumFractionDigits: 2 })}%`)
const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`
const solscan = (a: string) => `https://solscan.io/account/${a}`
const fmtUsd = (n: number) => `$${n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : n.toFixed(0)}`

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
  const showPool = (pool: string) => { setInput(pool); run(pool) }

  const b = res?.buckets
  const permanent = b ? b.burned + b.lockedForever : 0
  const isCurve = res?.poolType === 'pumpfun-curve'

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
          placeholder="Paste a pool address or token mint…"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          aria-label="Solana pool address or token mint"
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
                <span className="scanner-token">{isCurve ? res.poolLabel : `${res.poolLabel} pool`}</span>
                {res.mode === 'ashem' ? <span className="scanner-tag">official $ASHEM pool</span> : (
                  <a className="scanner-tag" href={solscan(res.pool!)} target="_blank" rel="noreferrer">{short(res.pool!)}</a>
                )}
              </span>
            </div>
            {isCurve ? (
              <span className="risk-badge risk-nodata">curve {fmtPct(res.curve?.progressPct ?? 0)} filled</span>
            ) : (
              <span className={`risk-badge ${permanent >= 99.9 ? 'risk-healthy' : b.unlocked > 50 ? 'risk-very-thin' : 'risk-thin'}`}>
                {fmtPct(permanent)} permanent
              </span>
            )}
          </div>

          {res.resolvedFrom && (
            <p className="scanner-info lock-resolved">
              ℹ You pasted a token mint (<a href={solscan(res.resolvedFrom.mint)} target="_blank" rel="noreferrer">{short(res.resolvedFrom.mint)}</a>)
              {isCurve ? ' — it hasn’t graduated, so its only liquidity is the pump.fun bonding curve.' : ' — showing its largest supported pool.'}
            </p>
          )}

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

          {res.otherPools && res.otherPools.length > 0 && (
            <div className="lock-holders">
              <span className="eyebrow">OTHER POOLS OF THIS TOKEN — TAP TO CHECK</span>
              <ul>
                {res.otherPools.map((p) => (
                  <li key={p.pool}>
                    <button type="button" className="lock-alt" onClick={() => showPool(p.pool)}>{p.label} · {short(p.pool)}</button>
                    <strong>{p.liquidityUsd != null ? fmtUsd(p.liquidityUsd) : '—'}</strong>
                  </li>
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
          <li><strong>Held by the curve</strong> (pump.fun, before graduation) isn’t LP at all: the program holds the reserves and nobody can withdraw them, only trade. Once the curve fills, the liquidity moves to PumpSwap.</li>
          <li>Paste the <strong>pool (pair) address</strong> or the <strong>token mint</strong> — with a mint we check its largest supported pool and list the others. Supported: Raydium CPMM, AMM v4 and CLMM · Orca Whirlpool · PumpSwap · pump.fun bonding curves · Meteora DAMM v2 and DLMM.</li>
        </ol>
      </details>

      <p className="scanner-disclaimer">
        Checks liquidity locks only — not mint/freeze authorities, holder concentration or other risks. Not financial
        advice. Data read on-chain via Solana RPC; Raydium pools cross-checked with the Raydium API. Pools of a token mint
        are found via DexScreener or GeckoTerminal, then verified on-chain.
      </p>
    </section>
  )
}
