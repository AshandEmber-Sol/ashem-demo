'use client'

// The Hearth — Burn history. Every $ASHEM burn since deploy, reconciled with the live supply.
// Two views: "Supply" (1B → today, with the 300M floor) and "Guard burns" (the 2/3-of-fees burns,
// split into fees the team paid moving its own tokens vs. trading & transfers). SVG, no chart lib.

import { useEffect, useMemo, useRef, useState } from 'react'

interface BurnEvent { ts: number; kind: 'guard' | 'manual'; amount: number; teamBurn: number; label: string; tx: string }
interface Data {
  ok: boolean
  events?: BurnEvent[]
  totals?: {
    initial: number; floor: number; supply: number
    burnedManual: number; burnedGuard: number; burnedGuardTeam: number; burnedGuardOther: number
    toDev: number; unattributed: number
  }
  notes?: string[]
  fetchedAt?: number
}

const DEPLOY = Date.parse('2026-07-26T00:00:00Z')
const W = 620
const H = 270
const PAD = { l: 66, r: 10, t: 18, b: 34 }
const PW = W - PAD.l - PAD.r
const PH = H - PAD.t - PAD.b
const C_TEAM = '#5b9bd5'
const C_BURN = 'var(--orange)'

const fmtM = (n: number) => (Math.abs(n) >= 1e6 ? `${(n / 1e6).toLocaleString('en-US', { maximumFractionDigits: 2 })}M` : n.toLocaleString('en-US', { maximumFractionDigits: n < 10 ? 3 : 0 }))
const fmtFull = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: n < 10 ? 3 : 2 })
const fmtDate = (ts: number) => new Date(ts).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
const solscanTx = (s: string) => `https://solscan.io/tx/${s}`

type View = 'supply' | 'guard'

interface Point { ts: number; a: number; b?: number; ev?: BurnEvent }

export default function BurnHistory() {
  const [data, setData] = useState<Data | null>(null)
  const [view, setView] = useState<View>('supply')
  const [hover, setHover] = useState<Point | null>(null)
  const svgRef = useRef<SVGSVGElement>(null)

  useEffect(() => {
    let alive = true
    fetch('/api/hearth/burn-history', { cache: 'no-store' })
      .then((r) => r.json())
      .then((j: Data) => { if (alive) setData(j) })
      .catch(() => { if (alive) setData({ ok: false }) })
    return () => { alive = false }
  }, [])

  // "Now" = when the server read the data (keeps render pure and the chart end consistent with the numbers).
  const now = data?.fetchedAt ?? DEPLOY
  const t = data?.totals
  const events = useMemo(() => data?.events ?? [], [data])

  // Series as step points: value right after each event.
  const series = useMemo(() => {
    if (!t) return [] as Point[]
    if (view === 'supply') {
      let s = t.initial
      const pts: Point[] = [{ ts: DEPLOY, a: s }]
      for (const e of events) { s -= e.amount; pts.push({ ts: e.ts, a: s, ev: e }) }
      return pts
    }
    let team = 0
    let other = 0
    const pts: Point[] = [{ ts: DEPLOY, a: 0, b: 0 }]
    for (const e of events.filter((x) => x.kind === 'guard')) {
      team += e.teamBurn
      other += e.amount - e.teamBurn
      pts.push({ ts: e.ts, a: team, b: other, ev: e })
    }
    return pts
  }, [events, t, view])

  const yMax = view === 'supply' ? (t?.initial ?? 1e9) : Math.max(1, ...series.map((p) => Math.max(p.a, p.b ?? 0))) * 1.22
  const x = (ts: number) => PAD.l + ((ts - DEPLOY) / Math.max(1, now - DEPLOY)) * PW
  const y = (v: number) => PAD.t + PH - (v / yMax) * PH

  const stepPath = (pick: (p: Point) => number) => {
    if (!series.length) return ''
    let d = `M${x(series[0].ts)},${y(pick(series[0]))}`
    for (let i = 1; i < series.length; i++) d += ` H${x(series[i].ts)} V${y(pick(series[i]))}`
    return d + ` H${x(now)}`
  }

  const yTicks = view === 'supply' ? [0, 250e6, 500e6, 750e6, 1e9] : [0, 0.25, 0.5, 0.75, 1].map((f) => (yMax / 1.22) * f)
  const months = useMemo(() => {
    const out: { ts: number; label: string }[] = []
    const d = new Date(DEPLOY)
    d.setUTCDate(1)
    d.setUTCMonth(d.getUTCMonth() + 1)
    while (d.getTime() < now) {
      out.push({ ts: d.getTime(), label: d.toLocaleDateString('en-US', { month: 'short', timeZone: 'UTC' }) })
      d.setUTCMonth(d.getUTCMonth() + 1)
    }
    return out
  }, [now])

  const onMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const svg = svgRef.current
    if (!svg || series.length < 2) return
    const r = svg.getBoundingClientRect()
    const px = ((e.clientX - r.left) / r.width) * W
    const ts = DEPLOY + ((px - PAD.l) / PW) * (now - DEPLOY)
    let best: Point | null = null
    for (const p of series) if (p.ev && p.ev.amount >= 1 && (!best || Math.abs(p.ts - ts) < Math.abs(best.ts - ts))) best = p
    setHover(best)
  }

  const big = events.filter((e) => e.amount >= 1)
  const dust = events.filter((e) => e.amount < 1)
  const burnedTotal = t ? t.burnedManual + t.burnedGuard : 0
  const pct = t ? ((t.initial - t.supply) / (t.initial - t.floor)) * 100 : 0

  return (
    <section className="dashboard-panel scanner-panel" id="burn-history" aria-labelledby="bh-title">
      <div className="panel-heading">
        <h2 id="bh-title">Burn history</h2>
        <span className="eyebrow">1B → 300M FLOOR</span>
      </div>
      <p className="scanner-sub">
        Every burn since deploy, where its fees came from, and its transaction. The total matches the live supply on-chain.
      </p>

      {!data ? (
        <div className="scanner-skeleton" aria-hidden="true"><span /><span /><span /></div>
      ) : !data.ok || !t ? (
        <div className="scanner-msg">Burn history isn’t available right now. Try again in a moment.</div>
      ) : (
        <div className="scanner-result">
          <div className="bh-toggle" role="tablist" aria-label="Chart view">
            <button role="tab" aria-selected={view === 'supply'} className={view === 'supply' ? 'on' : ''} onClick={() => { setView('supply'); setHover(null) }}>Supply</button>
            <button role="tab" aria-selected={view === 'guard'} className={view === 'guard' ? 'on' : ''} onClick={() => { setView('guard'); setHover(null) }}>Guard burns</button>
          </div>

          {view === 'guard' && (
            <ul className="bh-legend">
              <li><span className="bh-swatch" style={{ background: C_TEAM }} />Fees the team paid moving its own tokens</li>
              <li><span className="bh-swatch" style={{ background: C_BURN }} />Fees from trading &amp; transfers</li>
            </ul>
          )}

          <div className="bh-chart">
            <svg
              ref={svgRef}
              viewBox={`0 0 ${W} ${H}`}
              role="img"
              aria-label={view === 'supply'
                ? `Supply from ${fmtM(t.initial)} to ${fmtM(t.supply)}; floor ${fmtM(t.floor)}`
                : `Guard burns: ${fmtM(t.burnedGuardTeam)} from team-paid fees, ${fmtM(t.burnedGuardOther)} from trading and transfers`}
              onPointerMove={onMove}
              onPointerLeave={() => setHover(null)}
            >
              {yTicks.map((v) => (
                <g key={v}>
                  <line x1={PAD.l} x2={PAD.l + PW} y1={y(v)} y2={y(v)} className="bh-grid" />
                  <text x={PAD.l - 8} y={y(v) + 4} textAnchor="end" className="bh-axis">{v >= 1e9 ? "1B" : fmtM(v)}</text>
                </g>
              ))}
              {months.map((m) => (
                <text key={m.ts} x={x(m.ts)} y={H - 8} textAnchor="middle" className="bh-axis">{m.label}</text>
              ))}

              {view === 'supply' ? (
                <>
                  <line x1={PAD.l} x2={PAD.l + PW} y1={y(t.floor)} y2={y(t.floor)} className="bh-floor" />
                  <text x={PAD.l + PW - 4} y={y(t.floor) - 7} textAnchor="end" className="bh-label">Floor 300M</text>
                  <path d={stepPath((p) => p.a)} className="bh-line" style={{ stroke: C_BURN }} />
                  <text x={PAD.l + PW - 4} y={y(t.supply) - 7} textAnchor="end" className="bh-label bh-strong">{fmtM(t.supply)} today</text>
                  {events.filter((e) => e.kind === 'manual' && e.amount >= 1e6).map((e) => (
                    <text key={e.tx} x={x(e.ts) + 8} y={y(t.initial - e.amount / 2)} className="bh-label">−{fmtM(e.amount)} one-time upfront burn</text>
                  ))}
                </>
              ) : (
                <>
                  <path d={stepPath((p) => p.a)} className="bh-line" style={{ stroke: C_TEAM }} />
                  <path d={stepPath((p) => p.b ?? 0)} className="bh-line" style={{ stroke: C_BURN }} />
                  <text x={PAD.l + PW - 4} y={y(t.burnedGuardTeam) - 7} textAnchor="end" className="bh-label">Team-paid {fmtM(t.burnedGuardTeam)}</text>
                  <text x={PAD.l + PW - 4} y={y(t.burnedGuardOther) - 7} textAnchor="end" className="bh-label">Trading {fmtM(t.burnedGuardOther)}</text>
                </>
              )}

              {hover && (
                <g pointerEvents="none">
                  <line x1={x(hover.ts)} x2={x(hover.ts)} y1={PAD.t} y2={PAD.t + PH} className="bh-cross" />
                  <circle cx={x(hover.ts)} cy={y(hover.a)} r={4.5} className="bh-dot" style={{ fill: view === 'supply' ? C_BURN : C_TEAM }} />
                  {hover.b !== undefined && <circle cx={x(hover.ts)} cy={y(hover.b)} r={4.5} className="bh-dot" style={{ fill: C_BURN }} />}
                </g>
              )}
              <rect x={PAD.l} y={PAD.t} width={PW} height={PH} fill="transparent" />
            </svg>

            {hover?.ev && (
              <div className="bh-tip" style={{ left: `${(x(hover.ts) / W) * 100}%` }}>
                <strong>{fmtDate(hover.ev.ts)}</strong>
                <span>{fmtFull(hover.ev.amount)} ASHEM burned</span>
                {hover.ev.teamBurn > 0 && <span className="bh-tip-sub">{fmtM(hover.ev.teamBurn)} from team-paid fees</span>}
                <span className="bh-tip-sub">{hover.ev.label}</span>
                <span className="bh-tip-sub">{view === 'supply' ? `Supply after: ${fmtM(hover.a)}` : `Cumulative: ${fmtM(hover.a + (hover.b ?? 0))}`}</span>
              </div>
            )}
          </div>

          <div className="bh-progress" aria-label={`${pct.toFixed(2)}% of the 700M burnable gone`}>
            <span style={{ width: `${Math.min(100, pct)}%` }} />
          </div>

          <div className="scanner-metrics">
            <div><span className="eyebrow">BURNED</span><strong>{fmtM(burnedTotal)}</strong></div>
            <div><span className="eyebrow">OF 700M BURNABLE</span><strong>{pct.toFixed(2)}%</strong></div>
            <div><span className="eyebrow">SUPPLY NOW</span><strong>{fmtM(t.supply)}</strong></div>
            <div><span className="eyebrow">TO THE FLOOR</span><strong>{fmtM(Math.max(0, t.supply - t.floor))}</strong></div>
          </div>

          <ul className="lock-list bh-breakdown">
            <li><span>One-time upfront burn from the treasury</span><strong>{fmtM(t.burnedManual)}</strong></li>
            <li><span>Guard burns (2/3 of every fee harvested)</span><strong>{fmtM(t.burnedGuard)}</strong></li>
            <li className="bh-sub"><span>— from fees the team paid moving its own tokens</span><strong>{fmtM(t.burnedGuardTeam)}</strong></li>
            <li className="bh-sub"><span>— from fees on trading &amp; transfers</span><strong>{fmtM(t.burnedGuardOther)}</strong></li>
            <li><span>Sent to dev (the other 1/3 of fees)</span><strong>{fmtM(t.toDev)}</strong></li>
          </ul>

          {t.unattributed !== 0 && (
            <p className="scanner-warn">⚠ {fmtFull(Math.abs(t.unattributed))} ASHEM {t.unattributed > 0 ? 'burned outside the guard and the manual list' : 'missing from the supply'} — not yet attributed.</p>
          )}
          {data.notes?.map((n) => <p key={n} className="scanner-info">ℹ {n}</p>)}

          <details className="scanner-guide">
            <summary>All burns ({big.length}{dust.length ? ` + ${dust.length} dust harvests` : ''})</summary>
            <div className="bh-table-wrap">
              <table className="bh-table">
                <thead><tr><th>Date</th><th>Burned</th><th>Origin</th><th>Proof</th></tr></thead>
                <tbody>
                  {[...big].reverse().map((e) => (
                    <tr key={e.tx}>
                      <td>{fmtDate(e.ts)}</td>
                      <td>{fmtFull(e.amount)}</td>
                      <td>{e.label}</td>
                      <td><a href={solscanTx(e.tx)} target="_blank" rel="noreferrer">{e.tx.slice(0, 6)}… ↗</a></td>
                    </tr>
                  ))}
                  {dust.length > 0 && (
                    <tr><td colSpan={4} className="bh-dust">{dust.length} dust harvests under 1 ASHEM ({fmtFull(dust.reduce((s, e) => s + e.amount, 0))} total) — all in the public ledger.</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </details>
        </div>
      )}

      <p className="scanner-disclaimer">
        Read from the public{' '}
        <a href="https://github.com/AshandEmber-Sol/-ASHEM/blob/main/state/mainnet/harvest-ledger.csv" target="_blank" rel="noreferrer">guard ledger</a>
        {' '}and{' '}
        <a href="https://github.com/AshandEmber-Sol/-ASHEM/blob/main/state/mainnet/manual-burns.csv" target="_blank" rel="noreferrer">manual-burns list</a>, cross-checked with the live supply. Every burn links to its transaction. Team-paid shares are computed from the 1.5% fee on each documented team move.
      </p>
    </section>
  )
}
