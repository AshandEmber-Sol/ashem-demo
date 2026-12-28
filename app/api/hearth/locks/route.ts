// The Hearth — LP Lock Verifier.
// Reads any supported Solana pool (or the pools of a token mint) on-chain and reports how much of its liquidity is burned,
// locked forever, time-locked or withdrawable. Default (no ?pool) = the $ASHEM pool.
// Protections: per-pool 5-min cache + best-effort per-IP cooldown on user-initiated scans.

import { NextResponse } from 'next/server'
import { verifyLocks } from '@/lib/hearth/locks'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 30

const ASHEM_POOL = 'HGbXLfdyadNCT591B3RYPVNBHvv9gVV3Eubg6uZ9WrR6'
const TTL = 5 * 60_000
const ADDR_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/

type Body = Record<string, unknown>
const cache = new Map<string, { ts: number; body: Body }>()

const KV_URL = process.env.KV_REST_API_URL
const KV_TOKEN = process.env.KV_REST_API_TOKEN
async function allowedByRateLimit(ip: string): Promise<boolean> {
  if (!KV_URL || !KV_TOKEN) return true
  const key = 'rl:locks:' + ip.replace(/[^0-9a-zA-Z.:_-]/g, '')
  try {
    const r = await fetch(`${KV_URL}/set/${key}/1/PX/3000/NX`, {
      headers: { Authorization: `Bearer ${KV_TOKEN}` },
      cache: 'no-store',
      signal: AbortSignal.timeout(3000),
    })
    if (!r.ok) return true
    return (await r.json())?.result === 'OK'
  } catch {
    return true
  }
}

export async function GET(req: Request) {
  const param = (new URL(req.url).searchParams.get('pool') || '').trim()
  const pool = param || ASHEM_POOL
  const mode = param && param !== ASHEM_POOL ? 'pool' : 'ashem'

  if (!ADDR_RE.test(pool)) return NextResponse.json({ ok: true, found: false, reason: 'invalid-address', mode })

  const hit = cache.get(pool)
  if (hit && Date.now() - hit.ts < TTL) return NextResponse.json({ ok: true, ...hit.body, mode, cached: true })

  if (mode === 'pool') {
    const ip = (req.headers.get('x-forwarded-for') || '').split(',')[0].trim() || 'anon'
    if (!(await allowedByRateLimit(ip))) return NextResponse.json({ ok: true, found: false, reason: 'too-fast', mode })
  }

  const body = (await verifyLocks(pool)) as unknown as Body
  if (body.found) cache.set(pool, { ts: Date.now(), body })
  else if (hit) return NextResponse.json({ ok: true, ...hit.body, mode, stale: true })
  return NextResponse.json({ ok: true, ...body, mode })
}
