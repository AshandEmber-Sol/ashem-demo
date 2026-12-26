// The Hearth — Burn history of $ASHEM (guard ledger + manual burns, reconciled with the live supply).
// Single fixed view → 5-min in-memory cache, no per-IP limit needed.

import { NextResponse } from 'next/server'
import { burnHistory, type BurnHistory } from '@/lib/hearth/burns/history'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 15

const TTL = 5 * 60_000
let cache: { ts: number; body: BurnHistory } | null = null

export async function GET() {
  if (cache && Date.now() - cache.ts < TTL) return NextResponse.json({ ...cache.body, cached: true })
  try {
    const body = await burnHistory()
    if (!body.notes.length) cache = { ts: Date.now(), body }
    return NextResponse.json(body)
  } catch {
    if (cache) return NextResponse.json({ ...cache.body, stale: true })
    return NextResponse.json({ ok: false })
  }
}
