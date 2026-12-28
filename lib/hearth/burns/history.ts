// The Hearth — Burn history: every burn since deploy, its origin and its proof, reconciled with the chain.
// Sources (all public): the guard's harvest ledger and the manual-burns list in the -ASHEM repo,
// plus the live supply on-chain. The curve is rebuilt from events (supply-history.csv lags one run).

import { tokenSupply } from '../locks/rpc'

const RAW = 'https://raw.githubusercontent.com/AshandEmber-Sol/-ASHEM/main/state/mainnet'
const LEDGER_URL = `${RAW}/harvest-ledger.csv`
const MANUAL_URL = `${RAW}/manual-burns.csv`
const MINT = 'BGRvzRVpdPvzHQXPax5MqERsxZLprvWVTvUzpUUUhXot'
const UNIT = 1e9
export const INITIAL = 1_000_000_000
export const FLOOR = 300_000_000
/** The official pool went live on 2026-09-07; before that no one but the team could move $ASHEM. */
const POOL_OPENED = Date.parse('2026-09-07T00:00:00Z')

/** Used only if manual-burns.csv can't be read. Same rows as the public file. */
const MANUAL_FALLBACK: ManualRow[] = [
  { ts: '2026-09-07T19:50:59Z', raw: 350000000000000000n, tx: '3NCYDya3zHdUGhcJKBBzUhgw4rkTBWYSodJ2xjaBw6sJktkyidyjXirCmZWpQM2gzBkx1iqd2sHRhQv11BPv7oPR', label: 'One-time upfront burn from the treasury (bucket A)' },
  { ts: '2026-09-09T22:10:01Z', raw: 985000000n, tx: '4en7dh2Cb9V3F45jPg8P4DWN6sDwn24zvPwqKLkCkdwVuQU5Cv8vbQCtwS99gkwytwgrJFr6xah7vGEGu86hFd2q', label: 'Ember Reserve signing test (dust)' },
]

/**
 * Harvests whose fees came (mostly) from the team moving its own tokens. Every transfer pays 1.5%,
 * so a move of X withholds 0.015·X; a deposit into the pool withholds (sent − received).
 * The guard burns 2/3 of each harvest → teamBurn = 2/3 · teamFees (capped at the harvest's burn).
 * On top of these, every harvest also carries the "echo" of the one before it: the guard's transfer
 * of the dev's 1/3 pays 1.5% like any transfer, and that fee is collected on the next run (see below).
 */
const TEAM_FEES: Record<string, { teamFees: number; label: string }> = {
  '2026-09-07T21:36:06Z': { teamFees: 120_000_000 * 0.015 + (118_200_000 - 116_427_000.97), label: 'Launch day: team hop to Fee-Key + pool deposit, plus launch trading' },
  '2026-09-10T04:54:57Z': { teamFees: 500_000_000 * 0.015 + (30_000_000 - 29_549_998.03), label: 'Treasury split into Ember Reserve + operating wallet' },
  '2026-09-12T04:44:33Z': { teamFees: 9_500_000 * 0.015 + (8_843_957 - 8_711_297), label: 'Liquidity week 1: Reserve hop + pool deposit' },
  '2026-12-25T18:51:39Z': { teamFees: 15_300_000 * 0.015 + (15_027_619.913939572 - 14_802_205.615), label: 'Liquidity week 2: Reserve hop + pool deposit' },
  // Transfer fee withheld at the Streamflow escrow when 466,875,228.43 left the Reserve (program log).
  '2026-12-27T22:28:55Z': { teamFees: 7_003_128.42639594, label: 'Ember Reserve vesting: deposit into the Streamflow escrow' },
}

/** Fee the guard's own transfer of the dev's 1/3 pays (1.5%); it shows up in the next harvest. */
const DEV_CUT_FEE = 0.015
const ECHO_LABEL = 'Fee on the dev’s 1/3 of the previous harvest (paid by the guard’s transfer)'

interface ManualRow { ts: string; raw: bigint; tx: string; label: string }

export interface BurnEvent {
  ts: number // unix ms
  kind: 'guard' | 'manual'
  amount: number // ASHEM burned
  teamBurn: number // part of a guard burn paid by team moves (0 for manual)
  label: string
  tx: string
}

export interface BurnHistory {
  ok: true
  events: BurnEvent[]
  totals: {
    initial: number
    floor: number
    supply: number
    burnedManual: number
    burnedGuard: number
    burnedGuardTeam: number
    burnedGuardOther: number
    toDev: number
    unattributed: number
  }
  notes: string[]
  fetchedAt: number
}

async function fetchText(url: string): Promise<string | null> {
  try {
    const r = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(6000) })
    return r.ok ? await r.text() : null
  } catch {
    return null
  }
}

const rows = (csv: string) => csv.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((l) => l.split(','))

export async function burnHistory(): Promise<BurnHistory> {
  const notes: string[] = []
  const [ledgerCsv, manualCsv, supplyRaw] = await Promise.all([
    fetchText(LEDGER_URL),
    fetchText(MANUAL_URL),
    tokenSupply(MINT).catch(() => null),
  ])

  const events: BurnEvent[] = []
  let toDev = 0

  if (ledgerCsv) {
    let prevDevCut = 0
    for (const [ts, total, burnCut, devCut, burnSig] of rows(ledgerCsv)) {
      if (!/^\d{4}-/.test(ts)) continue // header
      const burn = Number(BigInt(burnCut)) / UNIT
      const fees = Number(BigInt(total)) / UNIT
      const dev = Number(BigInt(devCut)) / UNIT
      toDev += dev
      const echo = Math.min(fees, prevDevCut * DEV_CUT_FEE)
      prevDevCut = dev
      if (burn <= 0) continue
      const ann = TEAM_FEES[ts]
      const preLaunch = Date.parse(ts) < POOL_OPENED // no pool yet → only the team's own test transfers paid fees
      const teamFees = Math.min(fees, (ann?.teamFees ?? 0) + echo)
      const mostlyEcho = !ann && fees > 0 && echo / fees >= 0.99
      events.push({
        ts: Date.parse(ts), kind: 'guard', amount: burn,
        teamBurn: preLaunch ? burn : Math.min(burn, (teamFees * 2) / 3),
        label: preLaunch ? 'Pre-launch test transfers (team)' : ann?.label ?? (mostlyEcho ? ECHO_LABEL : 'Fees from trading and transfers'),
        tx: burnSig,
      })
    }
  } else notes.push('The guard ledger couldn’t be read right now, so guard burns are missing from this view.')

  let manual: ManualRow[] = MANUAL_FALLBACK
  if (manualCsv) {
    // Tolerant parse: comma- or tab-separated; header and malformed lines are skipped, never fatal.
    const parsed: ManualRow[] = []
    for (const line of manualCsv.split(/\r?\n/)) {
      const m = line.trim().match(/^(\S+?Z)[,\t]\s*(\d+)[,\t]\s*([1-9A-HJ-NP-Za-km-z]{64,90})[,\t]\s*(.+)$/)
      if (m && !Number.isNaN(Date.parse(m[1]))) parsed.push({ ts: m[1], raw: BigInt(m[2]), tx: m[3], label: m[4].trim() })
    }
    if (parsed.length) manual = parsed
  }
  for (const m of manual) {
    events.push({ ts: Date.parse(m.ts), kind: 'manual', amount: Number(m.raw) / UNIT, teamBurn: 0, label: m.label, tx: m.tx })
  }
  events.sort((a, b) => a.ts - b.ts)

  const burnedManual = events.filter((e) => e.kind === 'manual').reduce((s, e) => s + e.amount, 0)
  const guard = events.filter((e) => e.kind === 'guard')
  const burnedGuard = guard.reduce((s, e) => s + e.amount, 0)
  const burnedGuardTeam = guard.reduce((s, e) => s + e.teamBurn, 0)
  const expected = INITIAL - burnedManual - burnedGuard
  const supply = supplyRaw === null ? expected : Number(supplyRaw) / UNIT
  if (supplyRaw === null) notes.push('Couldn’t read the live supply, so it isn’t cross-checked right now.')
  // A harvest can land on-chain a few seconds before its ledger commit → tolerate dust, flag the rest.
  const gap = expected - supply
  const unattributed = Math.abs(gap) > 1 ? gap : 0

  return {
    ok: true,
    events,
    totals: {
      initial: INITIAL, floor: FLOOR, supply,
      burnedManual, burnedGuard, burnedGuardTeam, burnedGuardOther: burnedGuard - burnedGuardTeam,
      toDev, unattributed,
    },
    notes,
    fetchedAt: Date.now(),
  }
}
