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
import { ASHEM_MINT, scanAshem, scanLiquidity } from '@/lib/hearth/liquidity'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const TTL = 60_000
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
    const body = mode === 'ashem' ? await scanAshem() : await scanLiquidity(poolParam)
    if (body.found) cache.set(cacheKey, { ts: Date.now(), body }) // only cache successful reads
    return NextResponse.json({ ok: true, ...body, mode })
  } catch {
    if (hit) return NextResponse.json({ ok: true, ...hit.body, mode, stale: true })
    return NextResponse.json({ ok: true, found: false, reason: 'error', mode })
  }
}
