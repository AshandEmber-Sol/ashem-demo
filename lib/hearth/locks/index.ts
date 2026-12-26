// LP Lock Verifier — entry point: detect the pool type by its owner program and dispatch.

import { scanFungible } from './fungible'
import { scanMeteoraDammV2, scanMeteoraDlmm, scanRaydiumClmm } from './positions'
import { getAccount, RpcError } from './rpc'
import { LockFailure, LockReport, PROGRAMS, PoolType } from './types'

export * from './types'

const BY_PROGRAM: Record<string, PoolType> = {
  [PROGRAMS.raydiumCpmm]: 'raydium-cpmm',
  [PROGRAMS.raydiumAmmV4]: 'raydium-amm-v4',
  [PROGRAMS.pumpSwap]: 'pumpswap',
  [PROGRAMS.raydiumClmm]: 'raydium-clmm',
  [PROGRAMS.meteoraDammV2]: 'meteora-damm-v2',
  [PROGRAMS.meteoraDlmm]: 'meteora-dlmm',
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

export async function verifyLocks(pool: string): Promise<LockReport | LockFailure> {
  let acct
  try {
    acct = await getAccount(pool)
  } catch (e) {
    return { found: false, reason: e instanceof RpcError ? 'rpc-error' : 'error' }
  }
  if (!acct) return { found: false, reason: 'not-found' }
  const type = BY_PROGRAM[acct.owner]
  if (!type) return { found: false, reason: 'unsupported' }

  try {
    let report: LockReport
    if (type === 'raydium-clmm') report = await scanRaydiumClmm(pool, acct)
    else if (type === 'meteora-damm-v2') report = await scanMeteoraDammV2(pool, acct)
    else if (type === 'meteora-dlmm') report = await scanMeteoraDlmm(pool, acct)
    else report = await scanFungible(pool, type, acct)
    if (RAYDIUM_TYPES.includes(type)) report.raydiumBurnPercent = await raydiumBurnPercent(pool)
    // Entries that round to 0% (e.g. the 100 LP units Raydium withholds at pool creation) are noise.
    report.locks = report.locks.filter((l) => l.pct > 0)
    return report
  } catch (e) {
    const msg = e instanceof Error ? e.message : ''
    if (msg === 'too-many-positions') return { found: false, reason: 'too-many-positions' }
    if (msg === 'bad-pool-data') return { found: false, reason: 'unsupported' }
    return { found: false, reason: e instanceof RpcError ? 'rpc-error' : 'error' }
  }
}
