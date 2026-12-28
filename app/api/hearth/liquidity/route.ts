// The Hearth — Liquidity Risk Scanner data.
// Server-side proxy to the GeckoTerminal API (free, no key; attribution required in the UI).
// Two modes:
//   - default (no ?pool): $ASHEM — auto-discovers the token's top pool by mint.
//     Pre-liquidity there are no pools yet → { found:false, reason:'no-pool' } → honest empty state.
//   - ?pool=<addr>: scans any Solana pool the user pastes (user-initiated). If the address isn't a
//     pool, it's treated as a token mint: we show its top pool and list the others. A pump.fun
//     token that hasn't graduated has no listed pools → we try its bonding curve (PDA from the mint).
// Protections: per-pool ~60s cache (concurrent visitors share one upstream call) +
// best-effort per-IP cooldown via Upstash (same instance as the harvest cooldown).

import { NextResponse } from 'next/server'
import { curvePda } from '@/lib/hearth/locks/pump'
import { isMint } from '@/lib/hearth/locks/resolve'
import { getAccount } from '@/lib/hearth/locks/rpc'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const GT = 'https://api.geckoterminal.com/api/v2'
const NETWORK = 'solana'
const ASHEM_MINT = 'BGRvzRVpdPvzHQXPax5MqERsxZLprvWVTvUzpUUUhXot'
const TTL = 60_000
const LOW_ABSOLUTE_USD = 10_000 // below this, flag "very low absolute liquidity" regardless of ratio

// Solana base58 address, ~32-44 chars. Loose validation to reject junk before hitting GT.
const ADDR_RE = /^[1-9A-HJ-NP-Za-km-z]{32,50}$/

type Result = Record<string, unknown>
const cache = new Map<string, { ts: number; body: Result }>()

// ── best-effort per-IP rate limit (Upstash REST; skipped if not configured) ──
const KV_URL = process.env.KV_REST_API_URL
const KV_TOKEN = process.env.KV_REST_API_TOKEN
async function allowedByRateLimit(ip: string): Promise<boolean> {
  if (!KV_URL || !KV_TOKEN) return true // no KV in dev → don't block
  const key = 'rl:liq:' + ip.replace(/[^0-9a-zA-Z.:_-]/g, '')
  try {
    const r = await fetch(`${KV_URL}/set/${key}/1/PX/1500/NX`, {
      headers: { Authorization: `Bearer ${KV_TOKEN}` },
      cache: 'no-store',
      signal: AbortSignal.timeout(3000),
    })
    if (!r.ok) return true // KV hiccup → fail open
    const j = await r.json()
    return j?.result === 'OK' // OK = we set it (allowed); null = key existed (too soon)
  } catch {
    return true
  }
}

function num(v: unknown): number {
  const n = typeof v === 'string' ? parseFloat(v) : typeof v === 'number' ? v : NaN
  return Number.isFinite(n) ? n : 0
}

const DEX_LABEL: Record<string, string> = {
  orca: 'Orca',
  'pump-fun': 'pump.fun curve',
  pumpswap: 'PumpSwap',
  raydium: 'Raydium',
  'raydium-clmm': 'Raydium CLMM',
  'raydium-cp': 'Raydium CPMM',
  'meteora': 'Meteora',
  'meteora-damm-v2': 'Meteora DAMM v2',
}
const dexOf = (poolObj: Record<string, unknown>): string =>
  String((((poolObj?.relationships as Record<string, unknown>)?.dex as Record<string, unknown>)?.data as Record<string, unknown>)?.id || '')
const dexLabel = (id: string) => DEX_LABEL[id] || id.replace(/-/g, ' ')

function scoreFromAttributes(a: Record<string, unknown>, poolAddress: string): Result {
  const reserveUsd = num(a.reserve_in_usd)
  const fdvUsd = num(a.fdv_usd)
  const marketCapUsd = num(a.market_cap_usd) // may be 0/null; FDV is the reliable denominator
  const priceUsd = num(a.base_token_price_usd)
  const volObj = (a.volume_usd as Record<string, unknown>) || {}
  const volume24h = num(volObj.h24)

  const ratioPct = reserveUsd > 0 && fdvUsd > 0 ? (reserveUsd / fdvUsd) * 100 : null
  let risk: 'very-thin' | 'thin' | 'healthy' | 'anomaly' | 'nodata'
  if (ratioPct === null) risk = 'nodata'
  // Pool worth more than the whole token: stale price or a near-dead token with quote left in the pool.
  // Not "healthy" — the ratio stops meaning depth.
  else if (ratioPct > 100) risk = 'anomaly'
  else if (ratioPct < 3) risk = 'very-thin'
  else if (ratioPct < 6) risk = 'thin'
  else risk = 'healthy'

  return {
    found: true,
    tokenName: (a.name as string) || 'Unknown pool',
    poolAddress,
    reserveUsd,
    fdvUsd,
    marketCapUsd,
    priceUsd,
    volume24h,
    ratioPct,
    risk,
    veryLowAbsolute: reserveUsd > 0 && reserveUsd < LOW_ABSOLUTE_USD,
    // Large-cap: a single pool's liquidity understates real depth (spread across pools/CEXes).
    largeCap: fdvUsd >= 50_000_000,
    source: 'geckoterminal',
    fetchedAt: Date.now(),
  }
}

async function gtFetch(path: string): Promise<Response> {
  return fetch(`${GT}${path}`, {
    cache: 'no-store',
    signal: AbortSignal.timeout(8000),
    headers: { Accept: 'application/json', 'User-Agent': 'ashem-hearth' },
  })
}

// Official token logo + symbol from the pool's base_token (via ?include=base_token).
// GeckoTerminal sometimes returns a "missing.png" placeholder → treat as no logo.
function pickBaseToken(poolObj: Record<string, unknown>, included: unknown): Result {
  const rel = (poolObj?.relationships as Record<string, unknown>) || {}
  const baseId = ((rel.base_token as Record<string, unknown>)?.data as Record<string, unknown>)?.id
  const list = Array.isArray(included) ? (included as Record<string, unknown>[]) : []
  const tok = list.find((x) => x?.id === baseId && x?.type === 'token')
  const a = (tok?.attributes as Record<string, unknown>) || {}
  const raw = a.image_url as string | undefined
  const logoUrl = raw && !/missing/i.test(raw) ? raw : null
  return { logoUrl, symbol: (a.symbol as string) || null }
}

async function scanPool(pool: string): Promise<Result> {
  const r = await gtFetch(`/networks/${NETWORK}/pools/${pool}?include=base_token`)
  if (r.status === 404) return { found: false, reason: 'not-found' }
  if (r.status === 429) return { found: false, reason: 'rate-limited' }
  if (!r.ok) return { found: false, reason: 'upstream-error' }
  const j = await r.json()
  const attrs = j?.data?.attributes
  if (!attrs) return { found: false, reason: 'not-found' }
  return { ...scoreFromAttributes(attrs, pool), ...pickBaseToken(j?.data, j?.included), dex: dexOf(j?.data), dexLabel: dexLabel(dexOf(j?.data)) }
}

type Pool = Record<string, unknown>
const attrsOf = (p: Pool) => (p?.attributes as Record<string, unknown>) || {}
const addrOf = (p: Pool) => (attrsOf(p).address as string) || String(p?.id || '').replace(`${NETWORK}_`, '')

const baseOf = (p: Pool): string =>
  String((((p?.relationships as Record<string, unknown>)?.base_token as Record<string, unknown>)?.data as Record<string, unknown>)?.id || '')

/** Pools of a token in GeckoTerminal's own ranking (volume + liquidity), plus the score of the top one.
 *  Pools where the token is the base come first; we don't re-sort by reserve, because a fake pool can
 *  report an absurd reserve and would win a pure "deepest" contest. */
async function scanToken(mint: string): Promise<Result> {
  const r = await gtFetch(`/networks/${NETWORK}/tokens/${mint}/pools?include=base_token`)
  if (r.status === 404) return { found: false, reason: 'no-pool' }
  if (r.status === 429) return { found: false, reason: 'rate-limited' }
  if (!r.ok) return { found: false, reason: 'upstream-error' }
  const j = await r.json()
  const pools: Pool[] = (Array.isArray(j?.data) ? j.data : []).slice()
  if (pools.length === 0) return { found: false, reason: 'no-pool' }
  const asBase = pools.filter((p) => baseOf(p) === `${NETWORK}_${mint}`)
  // Only ever the quote side (USDC, USDT…): "its pool" has no meaning, and the list is full of junk pairs.
  if (!asBase.length) return { found: false, reason: 'quote-token' }
  pools.splice(0, pools.length, ...asBase)
  const [top, ...rest] = pools
  return {
    ...scoreFromAttributes(attrsOf(top), addrOf(top)),
    ...pickBaseToken(top, j?.included),
    dex: dexOf(top),
    dexLabel: dexLabel(dexOf(top)),
    otherPools: rest
      // A token has one bonding curve; extra "pump-fun" rows GeckoTerminal lists aren't its pools.
      .filter((p) => num(attrsOf(p).reserve_in_usd) > 0 && dexOf(p) !== 'pump-fun')
      .slice(0, 4)
      .map((p) => ({ pool: addrOf(p), label: dexLabel(dexOf(p)), liquidityUsd: num(attrsOf(p).reserve_in_usd) })),
  }
}

async function scanAshem(): Promise<Result> {
  return { ...(await scanToken(ASHEM_MINT)), mode: 'ashem' }
}

/** The address isn't a pool → try it as a token mint, then as a pump.fun token on its curve. */
async function scanAsMint(mint: string): Promise<Result> {
  const t = await scanToken(mint)
  if (t.found) return { ...t, resolvedFrom: mint }
  if (t.reason !== 'no-pool') return t
  let curve: string
  try {
    curve = curvePda(mint)
  } catch {
    return { found: false, reason: 'not-found' }
  }
  const c = await scanPool(curve)
  return c.found ? { ...c, resolvedFrom: mint } : { found: false, reason: 'not-found' }
}

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url)
  const poolParam = (searchParams.get('pool') || '').trim()
  const mode = poolParam && poolParam !== ASHEM_MINT ? 'pool' : 'ashem'

  if (mode === 'pool' && !ADDR_RE.test(poolParam)) {
    return NextResponse.json({ ok: true, found: false, reason: 'invalid-address', mode }, { status: 200 })
  }

  const cacheKey = mode === 'pool' ? `pool:${poolParam}` : 'ashem'
  const hit = cache.get(cacheKey)
  if (hit && Date.now() - hit.ts < TTL) return NextResponse.json({ ok: true, ...hit.body, mode, cached: true })

  // Rate-limit only user-initiated arbitrary scans (the $ASHEM default is cached & shared).
  if (mode === 'pool') {
    const ip = (req.headers.get('x-forwarded-for') || '').split(',')[0].trim() || 'anon'
    if (!(await allowedByRateLimit(ip))) {
      return NextResponse.json({ ok: true, found: false, reason: 'too-fast', mode }, { status: 200 })
    }
  }

  try {
    let body: Result
    if (mode === 'ashem') body = await scanAshem()
    else {
      // One cheap RPC read tells a mint from a pool, so we don't spend a GeckoTerminal call on a 404.
      let mint = false
      try {
        const a = await getAccount(poolParam)
        mint = !!a && isMint(a)
      } catch { /* RPC hiccup → just try it as a pool */ }
      body = mint ? await scanAsMint(poolParam) : await scanPool(poolParam)
      if (!mint && !body.found && body.reason === 'not-found') body = await scanAsMint(poolParam)
    }
    if (body.found) cache.set(cacheKey, { ts: Date.now(), body }) // only cache successful reads
    return NextResponse.json({ ok: true, ...body, mode })
  } catch {
    if (hit) return NextResponse.json({ ok: true, ...hit.body, mode, stale: true })
    return NextResponse.json({ ok: true, found: false, reason: 'error', mode })
  }
}
