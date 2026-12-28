// The Hearth — price candles for the Token Report chart.
// Source: GeckoTerminal OHLCV (free, no key) for one pool, priced in USD for the given token.
// Protections: per (pool, mint, timeframe) in-memory cache + CDN cache. Only real candles are
// returned — GeckoTerminal emits a candle only for intervals with trades, so gaps stay gaps.

import { NextResponse } from 'next/server'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 15

const ADDR_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/

const TIMEFRAMES = {
  '15m': { tf: 'minute', aggregate: 15, ttl: 60_000 },
  '1h': { tf: 'hour', aggregate: 1, ttl: 120_000 },
  '4h': { tf: 'hour', aggregate: 4, ttl: 300_000 },
  '1d': { tf: 'day', aggregate: 1, ttl: 900_000 },
} as const
type Tf = keyof typeof TIMEFRAMES

// [time (s), open, high, low, close, volume (USD)]
type Candle = [number, number, number, number, number, number]
type Body = { found: true; candles: Candle[] } | { found: false; reason: string }

const cache = new Map<string, { ts: number; body: Body }>()

export async function GET(req: Request) {
  const q = new URL(req.url).searchParams
  const pool = (q.get('pool') || '').trim()
  const mint = (q.get('mint') || '').trim()
  const tf = (q.get('tf') || '1h') as Tf
  if (!ADDR_RE.test(pool) || !ADDR_RE.test(mint) || !(tf in TIMEFRAMES))
    return NextResponse.json({ ok: true, found: false, reason: 'invalid' })

  const cfg = TIMEFRAMES[tf]
  const key = `${pool}:${mint}:${tf}`
  const hit = cache.get(key)
  const headers = { 'Cache-Control': `public, s-maxage=${cfg.ttl / 1000}, stale-while-revalidate=600` }
  if (hit && Date.now() - hit.ts < cfg.ttl) return NextResponse.json({ ok: true, ...hit.body, cached: true }, { headers })

  try {
    const url =
      `https://api.geckoterminal.com/api/v2/networks/solana/pools/${pool}/ohlcv/${cfg.tf}` +
      `?aggregate=${cfg.aggregate}&limit=300&currency=usd&token=${mint}`
    const r = await fetch(url, {
      headers: { Accept: 'application/json' },
      cache: 'no-store',
      signal: AbortSignal.timeout(8000),
    })
    if (r.status === 404) return NextResponse.json({ ok: true, found: false, reason: 'not-found' }, { headers })
    if (!r.ok) throw new Error(`gt ${r.status}`)
    const j = await r.json()
    const list: unknown = j?.data?.attributes?.ohlcv_list
    const candles: Candle[] = Array.isArray(list)
      ? (list as unknown[][])
          .map((c) => c.map(Number) as Candle)
          .filter((c) => c.length === 6 && c.every(Number.isFinite) && c[2] > 0)
          .sort((a, b) => a[0] - b[0])
      : []
    // GeckoTerminal can repeat a timestamp at the edge of a page; the chart needs strictly increasing times.
    const unique = candles.filter((c, i) => i === 0 || c[0] !== candles[i - 1][0])
    const body: Body = unique.length ? { found: true, candles: unique } : { found: false, reason: 'no-candles' }
    cache.set(key, { ts: Date.now(), body })
    if (cache.size > 300) cache.delete(cache.keys().next().value as string)
    return NextResponse.json({ ok: true, ...body }, { headers })
  } catch {
    if (hit) return NextResponse.json({ ok: true, ...hit.body, stale: true })
    return NextResponse.json({ ok: true, found: false, reason: 'error' })
  }
}
