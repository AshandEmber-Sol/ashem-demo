'use client'

// The Hearth — candle chart for one pool (TradingView Lightweight Charts, loaded on demand).
// Price pane + a separate volume pane: each pane has a single axis. Only real candles are drawn;
// a token that stopped trading shows where it stopped instead of a made-up flat line.

import { useEffect, useMemo, useRef, useState } from 'react'

type Candle = [number, number, number, number, number, number]
type Tf = '15m' | '1h' | '4h' | '1d'
const TFS: { id: Tf; label: string }[] = [
  { id: '15m', label: '15m' },
  { id: '1h', label: '1H' },
  { id: '4h', label: '4H' },
  { id: '1d', label: '1D' },
]

const UP = '#5fbf86'
const DOWN = '#ef7d5c'
const STALE_AFTER = 7 * 86_400 // seconds without a candle before we say so

function decimalsFor(p: number): number {
  if (!(p > 0)) return 2
  return Math.min(14, Math.max(2, 3 - Math.floor(Math.log10(p))))
}
function price(p: number, dec: number): string {
  return '$' + p.toFixed(dec)
}
function usdShort(v: number): string {
  if (v >= 1e9) return '$' + (v / 1e9).toFixed(2) + 'B'
  if (v >= 1e6) return '$' + (v / 1e6).toFixed(2) + 'M'
  if (v >= 1e3) return '$' + (v / 1e3).toFixed(1) + 'K'
  return '$' + v.toFixed(v < 10 ? 2 : 0)
}
function when(t: number, tf: Tf): string {
  const d = new Date(t * 1000)
  const date = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
  if (tf === '1d') return date
  const time = d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'UTC' })
  return `${date} ${time} UTC`
}

export function PriceChart({ pool, mint, poolLabel }: { pool: string; mint: string; poolLabel: string }) {
  const box = useRef<HTMLDivElement>(null)
  const [tf, setTf] = useState<Tf>('1h')
  const key = `${pool}:${mint}:${tf}`
  const [data, setData] = useState<{ key: string; status: 'ok' | 'empty' | 'error'; candles: Candle[] | null; stale: boolean } | null>(null)
  const [hover, setHover] = useState<Candle | null>(null)
  const state = data?.key === key ? data.status : 'loading'
  const candles = data?.key === key ? data.candles : null

  useEffect(() => {
    let off = false
    fetch(`/api/hearth/chart?pool=${pool}&mint=${mint}&tf=${tf}`)
      .then((r) => r.json())
      .then((j) => {
        if (off) return
        if (j?.found && Array.isArray(j.candles) && j.candles.length) {
          const c = j.candles as Candle[]
          setData({ key, status: 'ok', candles: c, stale: Date.now() / 1000 - c[c.length - 1][0] > STALE_AFTER })
        } else {
          setData({ key, status: j?.reason === 'error' ? 'error' : 'empty', candles: null, stale: false })
        }
      })
      .catch(() => !off && setData({ key, status: 'error', candles: null, stale: false }))
    return () => {
      off = true
    }
  }, [key, pool, mint, tf])

  const dec = useMemo(() => {
    if (!candles?.length) return 2
    const lows = candles.map((c) => c[3]).filter((x) => x > 0)
    return decimalsFor(Math.min(...lows))
  }, [candles])

  useEffect(() => {
    if (state !== 'ok' || !candles || !box.current) return
    let dispose: (() => void) | undefined
    let cancelled = false
    import('lightweight-charts').then(({ createChart, CandlestickSeries, HistogramSeries, ColorType, CrosshairMode }) => {
      if (cancelled || !box.current) return
      const chart = createChart(box.current, {
        autoSize: true,
        layout: {
          background: { type: ColorType.Solid, color: 'transparent' },
          textColor: 'rgba(240,236,228,0.55)',
          fontFamily: 'var(--font-mono, ui-monospace, monospace)',
          fontSize: 11,
          attributionLogo: true,
          panes: { separatorColor: 'rgba(255,255,255,0.06)', separatorHoverColor: 'rgba(234,88,12,0.25)' },
        },
        grid: { vertLines: { color: 'rgba(255,255,255,0.03)' }, horzLines: { color: 'rgba(255,255,255,0.04)' } },
        rightPriceScale: { borderColor: 'rgba(255,255,255,0.08)' },
        timeScale: { borderColor: 'rgba(255,255,255,0.08)', timeVisible: tf !== '1d', secondsVisible: false },
        crosshair: {
          mode: CrosshairMode.Normal,
          vertLine: { color: 'rgba(234,88,12,0.35)', labelBackgroundColor: '#2a1a12' },
          horzLine: { color: 'rgba(234,88,12,0.35)', labelBackgroundColor: '#2a1a12' },
        },
      })
      const series = chart.addSeries(CandlestickSeries, {
        upColor: UP,
        downColor: DOWN,
        borderUpColor: UP,
        borderDownColor: DOWN,
        wickUpColor: UP,
        wickDownColor: DOWN,
        priceFormat: { type: 'custom', minMove: Math.pow(10, -dec), formatter: (p: number) => price(p, dec) },
      })
      const vol = chart.addSeries(
        HistogramSeries,
        { priceFormat: { type: 'custom', formatter: (v: number) => usdShort(v) }, priceLineVisible: false, lastValueVisible: false },
        1,
      )
      type T = import('lightweight-charts').UTCTimestamp
      series.setData(candles.map((c) => ({ time: c[0] as T, open: c[1], high: c[2], low: c[3], close: c[4] })))
      vol.setData(
        candles.map((c) => ({ time: c[0] as T, value: c[5], color: c[4] >= c[1] ? 'rgba(95,191,134,0.45)' : 'rgba(239,125,92,0.45)' })),
      )
      chart.panes()[1]?.setHeight(70)
      chart.timeScale().fitContent()

      const byTime = new Map(candles.map((c) => [c[0], c]))
      chart.subscribeCrosshairMove((p) => {
        const t = typeof p.time === 'number' ? p.time : null
        setHover(t !== null ? byTime.get(t) || null : null)
      })
      dispose = () => chart.remove()
    })
    return () => {
      cancelled = true
      dispose?.()
    }
  }, [state, candles, dec, tf])

  const last = candles?.[candles.length - 1] || null
  const shown = hover || last
  const stale = data?.key === key && data.stale
  const summary = useMemo(() => {
    if (!candles?.length) return null
    const hi = Math.max(...candles.map((c) => c[2]))
    const lo = Math.min(...candles.map((c) => c[3]))
    const ch = ((candles[candles.length - 1][4] - candles[0][1]) / candles[0][1]) * 100
    return { hi, lo, ch, from: candles[0][0], to: candles[candles.length - 1][0] }
  }, [candles])

  return (
    <div className="report-chart">
      <div className="chart-head">
        <span className="chart-title">Price · {poolLabel} pool · USD</span>
        <div className="chart-tfs" role="group" aria-label="Candle size">
          {TFS.map((t) => (
            <button key={t.id} type="button" className={t.id === tf ? 'on' : ''} aria-pressed={t.id === tf} onClick={() => { setHover(null); setTf(t.id) }}>
              {t.label}
            </button>
          ))}
        </div>
      </div>

      {state === 'ok' && shown && (
        <p className="chart-readout" aria-live="polite">
          <span>{when(shown[0], tf)}</span>
          <span>O <b>{price(shown[1], dec)}</b></span>
          <span>H <b>{price(shown[2], dec)}</b></span>
          <span>L <b>{price(shown[3], dec)}</b></span>
          <span>C <b className={shown[4] >= shown[1] ? 'up' : 'down'}>{price(shown[4], dec)}</b></span>
          <span>Vol <b>{usdShort(shown[5])}</b></span>
        </p>
      )}

      {state === 'loading' && <div className="chart-box chart-skeleton" aria-hidden="true" />}
      {state === 'ok' && <div className="chart-box" ref={box} role="img" aria-label="Candlestick price chart with volume" />}
      {state === 'empty' && <p className="scanner-msg">No trades recorded for this pool at this candle size yet.</p>}
      {state === 'error' && <p className="scanner-msg">Couldn’t load price data right now. Try again in a minute.</p>}

      {state === 'ok' && summary && (
        <p className="scanner-info">
          ℹ {candles!.length} candles · {when(summary.from, tf)} → {when(summary.to, tf)} · high {price(summary.hi, dec)} · low{' '}
          {price(summary.lo, dec)} · {summary.ch >= 0 ? '+' : ''}
          {summary.ch.toFixed(1)}% over the range. Only periods with trades get a candle.
        </p>
      )}
      {state === 'ok' && stale && last && (
        <p className="scanner-info chart-stale">
          ⚠ No trades in this pool since {when(last[0], '1d')}. The chart ends there — the price shown is the last traded one.
        </p>
      )}
    </div>
  )
}
