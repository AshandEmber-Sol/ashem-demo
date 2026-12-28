// The Hearth — Token Report data. Default (no ?mint) = the $ASHEM mint.
// Runs the Token-2022 Inspector, the Liquidity Risk Scanner and the LP Lock Verifier on one mint.
// Protections: per-mint 5-min cache + best-effort per-IP cooldown on user-initiated lookups.

import { NextResponse } from 'next/server'
import { buildReport } from '@/lib/hearth/report'
import { ASHEM_MINT } from '@/lib/hearth/liquidity'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 30

const TTL = 5 * 60_000
const ADDR_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/

type Body = Record<string, unknown>
const cache = new Map<string, { ts: number; body: Body }>()

const KV_URL = process.env.KV_REST_API_URL
const KV_TOKEN = process.env.KV_REST_API_TOKEN
async function allowedByRateLimit(ip: string): Promise<boolean> {
  if (!KV_URL || !KV_TOKEN) return true
  const key = 'rl:report:' + ip.replace(/[^0-9a-zA-Z.:_-]/g, '')
  try {
    const r = await fetch(`${KV_URL}/set/${key}/1/PX/4000/NX`, {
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
  const mode = mint === ASHEM_MINT ? 'ashem' : 'mint'
  if (!ADDR_RE.test(mint)) return NextResponse.json({ ok: true, found: false, reason: 'invalid-address', mode })

  const hit = cache.get(mint)
  if (hit && Date.now() - hit.ts < TTL) return NextResponse.json({ ok: true, ...hit.body, mode, cached: true })

  if (mode === 'mint') {
    const ip = (req.headers.get('x-forwarded-for') || '').split(',')[0].trim() || 'anon'
    if (!(await allowedByRateLimit(ip))) return NextResponse.json({ ok: true, found: false, reason: 'too-fast', mode })
  }

  try {
    const body = (await buildReport(mint)) as unknown as Body
    if (body.found) {
      cache.set(mint, { ts: Date.now(), body })
      if (cache.size > 500) cache.delete(cache.keys().next().value as string)
    }
    return NextResponse.json({ ok: true, ...body, mode })
  } catch {
    if (hit) return NextResponse.json({ ok: true, ...hit.body, mode, stale: true })
    return NextResponse.json({ ok: true, found: false, reason: 'error', mode })
  }
}
