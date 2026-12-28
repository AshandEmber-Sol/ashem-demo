// The Hearth — Token Report.
// One mint in, every check we have out: authorities and extensions (Token-2022 Inspector), liquidity
// depth (Liquidity Risk Scanner, GeckoTerminal) and liquidity locks (LP Lock Verifier, on-chain) —
// turned into plain-language flags. Deliberately no overall score: a number reads as "safe to buy",
// and these checks can't see everything (holders, team wallets, off-chain promises).

import { verifyLocks, type LockFailure, type LockReport } from '@/lib/hearth/locks'
import { scanLiquidity, ASHEM_MINT, type Result as LiqResult } from '@/lib/hearth/liquidity'
import { inspectToken, type TokenFailure, type TokenReport } from '@/lib/hearth/token'

export type FlagLevel = 'critical' | 'caution' | 'info' | 'ok'
export type FlagSource = 'token' | 'liquidity' | 'locks'

export interface Flag {
  level: FlagLevel
  source: FlagSource
  title: string
  detail: string
}

export interface ReportOk {
  found: true
  mint: string
  isAshem: boolean
  name: string | null
  symbol: string | null
  logoUrl: string | null
  program: 'token-2022' | 'spl-token'
  flags: Flag[]
  counts: Record<FlagLevel, number>
  pool: { address: string; label: string } | null
  notes: string[]
  fetchedAt: number
}
export type ReportFail = { found: false; reason: string }

const ORDER: FlagLevel[] = ['critical', 'caution', 'info', 'ok']
const pct = (n: number) => `${n.toLocaleString('en-US', { maximumFractionDigits: n < 10 ? 2 : 1 })}%`
const usd = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`

function tokenFlags(t: TokenReport, isAshem: boolean): Flag[] {
  const out: Flag[] = []
  let revoked = 0
  for (const p of t.powers) {
    if (p.level === 'off') {
      if (p.key === 'mint') out.push({ level: 'ok', source: 'token', title: 'Mint authority revoked', detail: 'The supply can never grow.' })
      else if (p.key === 'freeze') out.push({ level: 'ok', source: 'token', title: 'Freeze authority revoked', detail: 'Nobody can freeze holders’ tokens.' })
      else revoked++
      continue
    }
    const level: FlagLevel = p.level === 'critical' ? 'critical' : p.level === 'limited' ? 'caution' : 'info'
    let detail = p.detail
    if (p.identity) detail += ` Held by: ${p.identity.label}.`
    if (isAshem && (p.key === 'fee-config' || p.key === 'withdraw-withheld'))
      detail += ' Live on purpose: it runs the public burn workflow and is revoked when the supply reaches its floor.'
    out.push({ level, source: 'token', title: `${p.label} is live`, detail })
  }
  if (revoked > 0)
    out.push({ level: 'ok', source: 'token', title: `${revoked} other ${revoked === 1 ? 'authority' : 'authorities'} revoked`, detail: 'See the Token-2022 Inspector for the full list.' })
  if (t.fee && t.fee.bps > 0)
    out.push({
      level: 'info', source: 'token',
      title: `${t.fee.bps / 100}% fee on every transfer`,
      detail: t.fee.maxFee === null ? 'No cap: every transfer pays the full percentage, including buys and sells.' : 'Capped per transfer.',
    })
  if (t.program === 'spl-token') out.push({ level: 'info', source: 'token', title: 'Classic SPL token', detail: 'No Token-2022 extensions are possible on this mint.' })
  return out
}

function liquidityFlags(l: LiqResult, isCurve: boolean): Flag[] {
  if (!l.found) {
    if (l.reason === 'quote-token')
      return [{ level: 'info', source: 'liquidity', title: 'Mostly the other side of trading pairs', detail: 'Like USDC: it has no single pool of its own to judge, so pool checks were skipped.' }]
    if (l.reason === 'no-pool' || l.reason === 'not-found')
      return [{ level: 'caution', source: 'liquidity', title: 'No trading pool found', detail: 'GeckoTerminal lists no pool for this token. It may not be tradable yet — or only somewhere we can’t see.' }]
    return [{ level: 'info', source: 'liquidity', title: 'Liquidity depth not checked', detail: 'The data source didn’t answer just now. Try again in a minute.' }]
  }
  const out: Flag[] = []
  const reserve = Number(l.reserveUsd) || 0
  const ratio = typeof l.ratioPct === 'number' ? l.ratioPct : null
  if (isCurve) {
    out.push({ level: 'info', source: 'liquidity', title: 'Still on its pump.fun bonding curve', detail: 'Price follows the curve, so liquidity vs. valuation isn’t a meaningful depth measure yet.' })
    return out
  }
  if (l.risk === 'anomaly')
    out.push({ level: 'caution', source: 'liquidity', title: 'Price data looks off', detail: `The top pool holds ${usd(reserve)}, more than the whole token is valued at. Usually a stale price or a nearly dead token.` })
  else if (l.veryLowAbsolute)
    out.push({ level: 'caution', source: 'liquidity', title: `Only ${usd(reserve)} of liquidity in its top pool`, detail: `Small trades move the price a lot${ratio !== null ? `, even though that’s ${pct(ratio)} of its valuation` : ''}.` })
  else if (l.largeCap && ratio !== null)
    out.push({ level: 'info', source: 'liquidity', title: `Top pool: ${pct(ratio)} of valuation`, detail: `${usd(reserve)} in it. Large-cap token: its liquidity is spread across many pools and exchanges, so one pool understates the real depth.` })
  else if (l.risk === 'very-thin' && ratio !== null)
    out.push({ level: 'caution', source: 'liquidity', title: `Very thin liquidity: ${pct(ratio)} of valuation`, detail: `${usd(reserve)} in its top pool. Small exits move the price hard.` })
  else if (l.risk === 'thin' && ratio !== null)
    out.push({ level: 'caution', source: 'liquidity', title: `Thin liquidity: ${pct(ratio)} of valuation`, detail: `${usd(reserve)} in its top pool. Expect meaningful slippage.` })
  else if (l.risk === 'healthy' && ratio !== null)
    out.push({ level: 'ok', source: 'liquidity', title: `Liquidity is ${pct(ratio)} of valuation`, detail: `${usd(reserve)} in its top pool.` })
  return out
}

function lockFlags(r: LockReport | LockFailure): Flag[] {
  if (!r.found) {
    if (r.reason === 'unsupported')
      return [{ level: 'info', source: 'locks', title: 'Liquidity locks not checked', detail: 'Its top pool is on a DEX the LP Lock Verifier doesn’t support yet.' }]
    if (r.reason === 'mint-no-pools') return []
    return [{ level: 'info', source: 'locks', title: 'Liquidity locks not checked', detail: 'The check couldn’t finish right now. Try again in a minute.' }]
  }
  if (r.poolType === 'pumpfun-curve')
    return [{ level: 'info', source: 'locks', title: 'No LP exists yet', detail: 'The liquidity sits in the bonding curve: the creator can’t pull it; it only moves by trading or when the curve migrates. (The pump.fun program itself can be upgraded by its team.)' }]
  const b = r.buckets
  const permanent = b.burned + b.lockedForever
  const where = `${r.poolLabel} pool`
  if (permanent >= 99.9)
    return [{ level: 'ok', source: 'locks', title: `${pct(permanent)} of the liquidity is burned or locked forever`, detail: `In its top ${where}. Nobody can withdraw it.` }]
  if (b.unlocked >= 50)
    return [{ level: 'caution', source: 'locks', title: `${pct(b.unlocked)} of the liquidity can be withdrawn`, detail: `In its top ${where}, whoever holds that share can pull it. Common for many pools, but worth knowing.` }]
  const parts = [permanent > 0 && `${pct(permanent)} permanent`, b.timeLocked > 0 && `${pct(b.timeLocked)} time-locked`, b.unlocked > 0 && `${pct(b.unlocked)} withdrawable`].filter(Boolean)
  return [{ level: 'info', source: 'locks', title: `Liquidity: ${parts.join(' · ')}`, detail: `In its top ${where}.` }]
}

export async function buildReport(address: string): Promise<ReportOk | ReportFail> {
  const [token, liq] = await Promise.all([inspectToken(address), scanLiquidity(address).catch((): LiqResult => ({ found: false, reason: 'error' }))])
  if (!token.found) return { found: false, reason: (token as TokenFailure).reason }
  const mint = token.mint
  const isAshem = mint === ASHEM_MINT

  // Locks are checked on the same pool the depth numbers come from, so both talk about one pool.
  const liqPool = liq.found && typeof liq.poolAddress === 'string' ? liq.poolAddress : null
  // A quote token (USDC, SOL…) has no pool of its own: checking some pair's LP would describe the pair, not it.
  const skipLocks = !liq.found && liq.reason === 'quote-token'
  let locks: LockReport | LockFailure = skipLocks
    ? { found: false, reason: 'mint-no-pools' }
    : liqPool ? await verifyLocks(liqPool) : await verifyLocks(mint)
  if (!locks.found && liqPool && locks.reason === 'unsupported') locks = await verifyLocks(mint)
  const isCurve = (locks.found && locks.poolType === 'pumpfun-curve') || liq.dex === 'pump-fun'

  const flags = [...tokenFlags(token, isAshem), ...lockFlags(locks), ...liquidityFlags(liq, isCurve)]
  flags.sort((a, b) => ORDER.indexOf(a.level) - ORDER.indexOf(b.level))
  const counts = { critical: 0, caution: 0, info: 0, ok: 0 } as Record<FlagLevel, number>
  for (const f of flags) counts[f.level]++

  const pool = locks.found
    ? { address: locks.pool, label: locks.poolLabel }
    : liqPool
      ? { address: liqPool, label: String(liq.dexLabel || 'Top pool') }
      : null

  return {
    found: true, mint, isAshem,
    name: token.name ?? (typeof liq.tokenName === 'string' ? liq.tokenName : null),
    symbol: token.symbol ?? (typeof liq.symbol === 'string' ? liq.symbol : null),
    logoUrl: typeof liq.logoUrl === 'string' ? liq.logoUrl : null,
    program: token.program,
    flags, counts, pool,
    notes: token.notes,
    fetchedAt: Date.now(),
  }
}
