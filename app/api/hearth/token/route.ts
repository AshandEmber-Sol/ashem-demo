// The Hearth — Token-2022 Inspector.
// Reads any Solana mint (Token-2022 or classic SPL) and reports which authorities and extensions
// are still live, who holds them, and holder totals. Default (no ?mint) = the $ASHEM mint.
// Protections: per-mint 5-min cache + best-effort per-IP cooldown on user-initiated lookups.

import { NextResponse } from 'next/server'
import { inspectToken } from '@/lib/hearth/token'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 20

const ASHEM_MINT = 'BGRvzRVpdPvzHQXPax5MqERsxZLprvWVTvUzpUUUhXot'
const TTL = 5 * 60_000
const ADDR_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/

type Body = Record<string, unknown>
const cache = new Map<string, { ts: number; body: Body }>()

const KV_URL = process.env.KV_REST_API_URL
const KV_TOKEN = process.env.KV_REST_API_TOKEN
async function allowedByRateLimit(ip: string): Promise<boolean> {
  if (!KV_URL || !KV_TOKEN) return true
  const key = 'rl:token:' + ip.replace(/[^0-9a-zA-Z.:_-]/g, '')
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
  const param = (new URL(req.url).searchParams.get('mint') || '').trim()
  const mint = param || ASHEM_MINT
  const mode = param && param !== ASHEM_MINT ? 'mint' : 'ashem'

  if (!ADDR_RE.test(mint)) return NextResponse.json({ ok: true, found: false, reason: 'invalid-address', mode })

  const hit = cache.get(mint)
  if (hit && Date.now() - hit.ts < TTL) return NextResponse.json({ ok: true, ...hit.body, mode, cached: true })

  if (mode === 'mint') {
    const ip = (req.headers.get('x-forwarded-for') || '').split(',')[0].trim() || 'anon'
    if (!(await allowedByRateLimit(ip))) return NextResponse.json({ ok: true, found: false, reason: 'too-fast', mode })
  }

  const body = (await inspectToken(mint)) as unknown as Body
  if (body.found) cache.set(mint, { ts: Date.now(), body })
  else if (hit) return NextResponse.json({ ok: true, ...hit.body, mode, stale: true })
  return NextResponse.json({ ok: true, ...body, mode })
}
