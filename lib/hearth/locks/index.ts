// LP Lock Verifier — entry point: detect the pool type by its owner program and dispatch.
// Also accepts a token mint (finds its pools) and a pump.fun bonding curve.

import { scanFungible } from './fungible'
import { scanMeteoraDammV2, scanMeteoraDlmm, scanOrcaWhirlpool, scanRaydiumClmm } from './positions'
import { curveComplete, curveMint, isCurve, scanPumpCurve } from './pump'
import { isMint, isTokenAccount, labelOf, poolsForMint } from './resolve'
import { Acct, getAccount, RpcError } from './rpc'
import { LockFailure, LockReport, PROGRAMS, PoolType } from './types'

export * from './types'

const BY_PROGRAM: Record<string, PoolType> = {
  [PROGRAMS.raydiumCpmm]: 'raydium-cpmm',
  [PROGRAMS.raydiumAmmV4]: 'raydium-amm-v4',
  [PROGRAMS.pumpSwap]: 'pumpswap',
  [PROGRAMS.raydiumClmm]: 'raydium-clmm',
  [PROGRAMS.meteoraDammV2]: 'meteora-damm-v2',
  [PROGRAMS.meteoraDlmm]: 'meteora-dlmm',
  [PROGRAMS.orcaWhirlpool]: 'orca-whirlpool',
  [PROGRAMS.pumpFun]: 'pumpfun-curve',
}

const RAYDIUM_TYPES: PoolType[] = ['raydium-cpmm', 'raydium-amm-v4', 'raydium-clmm']

async function raydiumBurnPercent(pool: string): Promise<number | null> {
  try {
    const r = await fetch(`https://api-v3.raydium.io/pools/info/ids?ids=${pool}`, { cache: 'no-store', signal: AbortSignal.timeout(5000) })
    if (!r.ok) return null
    const j = (await r.json()) as { data?: ({ burnPercent?: number } | null)[] }
    const v = j?.data?.[0]?.burnPercent
    return typeof v === 'number' ? v : null
  } catch {
    return null
  }
}

async function scanPool(pool: string, type: PoolType, acct: Acct, mint?: string): Promise<LockReport> {
  let report: LockReport
  if (type === 'raydium-clmm') report = await scanRaydiumClmm(pool, acct)
  else if (type === 'meteora-damm-v2') report = await scanMeteoraDammV2(pool, acct)
  else if (type === 'meteora-dlmm') report = await scanMeteoraDlmm(pool, acct)
  else if (type === 'orca-whirlpool') report = await scanOrcaWhirlpool(pool, acct)
  else if (type === 'pumpfun-curve') report = await scanPumpCurve(pool, acct, mint)
  else report = await scanFungible(pool, type, acct)
  if (RAYDIUM_TYPES.includes(type)) report.raydiumBurnPercent = await raydiumBurnPercent(pool)
  // Entries that round to 0% (e.g. the 100 LP units Raydium withholds at pool creation) are noise.
  report.locks = report.locks.filter((l) => l.pct > 0)
  return report
}

function failure(e: unknown): LockFailure {
  const msg = e instanceof Error ? e.message : ''
  if (msg === 'too-many-positions') return { found: false, reason: 'too-many-positions' }
  if (msg === 'bad-pool-data') return { found: false, reason: 'unsupported' }
  return { found: false, reason: e instanceof RpcError ? 'rpc-error' : 'error' }
}

export async function verifyLocks(address: string): Promise<LockReport | LockFailure> {
  let acct
  try {
    acct = await getAccount(address)
  } catch (e) {
    return { found: false, reason: e instanceof RpcError ? 'rpc-error' : 'error' }
  }
  if (!acct) return { found: false, reason: 'not-found' }

  try {
    // A completed pump.fun curve is empty: jump to the PumpSwap pool it migrated into.
    if (isCurve(acct) && curveComplete(acct)) {
      const mint = await curveMint(address)
      if (!mint) return { found: false, reason: 'curve-complete' }
      return await fromMint(mint)
    }
    const type = BY_PROGRAM[acct.owner]
    if (type) return await scanPool(address, type, acct)
    if (isMint(acct)) return await fromMint(address)
    if (isTokenAccount(acct)) return { found: false, reason: 'token-account' }
    return { found: false, reason: 'unsupported' }
  } catch (e) {
    return failure(e)
  }
}

async function fromMint(mint: string): Promise<LockReport | LockFailure> {
  const { list, source } = await poolsForMint(mint, BY_PROGRAM)
  if (!list.length) return { found: false, reason: 'mint-no-pools' }
  const [top, ...rest] = list
  const report = await scanPool(top.pool, top.type, top.acct!, mint)
  report.resolvedFrom = { mint, source }
  report.otherPools = rest.slice(0, 5).map((c) => ({ pool: c.pool, label: labelOf(c.type), liquidityUsd: c.liquidityUsd }))
  return report
}
