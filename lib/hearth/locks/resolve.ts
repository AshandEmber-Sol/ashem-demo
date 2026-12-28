// LP Lock Verifier — the user pasted a token mint instead of a pool: find the pool(s) for them.
// 1) pump.fun: bonding curve (pre-graduation) or its canonical PumpSwap pool — both derived on-chain.
// 2) Any other DEX: candidate pairs from DexScreener (free, no key; GeckoTerminal as fallback — it
//    indexes small pools DexScreener skips), then each candidate's owner program is checked on-chain
//    so we only ever scan pools we actually support.

import { Acct, getMultiple } from './rpc'
import { POOL_LABEL, PROGRAMS, PoolType } from './types'
import { curvePda, isCurve, pumpSwapPoolPda } from './pump'

export const isMint = (a: Acct) =>
  (a.owner === PROGRAMS.splToken && a.data.length === 82) ||
  (a.owner === PROGRAMS.token2022 && (a.data.length === 82 || (a.data.length > 165 && a.data[165] === 1)))

export const isTokenAccount = (a: Acct) =>
  (a.owner === PROGRAMS.splToken && a.data.length === 165) ||
  (a.owner === PROGRAMS.token2022 && a.data.length >= 165 && (a.data.length === 165 || a.data[165] === 2))

export interface Candidate {
  pool: string
  acct?: Acct
  type: PoolType
  liquidityUsd: number | null
}

async function dexScreenerPairs(mint: string): Promise<{ pool: string; liquidityUsd: number | null }[]> {
  try {
    const r = await fetch(`https://api.dexscreener.com/token-pairs/v1/solana/${mint}`, { cache: 'no-store', signal: AbortSignal.timeout(5000) })
    if (!r.ok) return []
    const j = (await r.json()) as { pairAddress?: string; liquidity?: { usd?: number } }[]
    if (!Array.isArray(j)) return []
    return j
      .filter((p) => typeof p.pairAddress === 'string')
      .map((p) => ({ pool: p.pairAddress!, liquidityUsd: typeof p.liquidity?.usd === 'number' ? p.liquidity.usd : null }))
      .sort((a, b) => (b.liquidityUsd ?? -1) - (a.liquidityUsd ?? -1))
      .slice(0, 15)
  } catch {
    return []
  }
}

async function geckoPools(mint: string): Promise<{ pool: string; liquidityUsd: number | null }[]> {
  try {
    const r = await fetch(`https://api.geckoterminal.com/api/v2/networks/solana/tokens/${mint}/pools?page=1`, {
      headers: { accept: 'application/json' },
      cache: 'no-store',
      signal: AbortSignal.timeout(5000),
    })
    if (!r.ok) return []
    const j = (await r.json()) as { data?: { attributes?: { address?: string; reserve_in_usd?: string } }[] }
    return (j.data ?? [])
      .filter((p) => typeof p.attributes?.address === 'string')
      .map((p) => {
        const usd = Number(p.attributes!.reserve_in_usd)
        return { pool: p.attributes!.address!, liquidityUsd: Number.isFinite(usd) ? usd : null }
      })
      .slice(0, 15)
  } catch {
    return []
  }
}

/** Supported pools of a mint, best first. `byProgram` maps an owner program to a pool type. */
export async function poolsForMint(mint: string, byProgram: Record<string, PoolType>): Promise<{ list: Candidate[]; source: 'pump' | 'index' }> {
  // pump.fun first: an active curve is the token's only liquidity.
  const curve = curvePda(mint)
  const swapPool = pumpSwapPoolPda(mint)
  let pairs = await dexScreenerPairs(mint)
  if (!pairs.length) pairs = await geckoPools(mint)
  const addrs = [curve, swapPool, ...pairs.map((p) => p.pool).filter((p) => p !== curve && p !== swapPool)]
  const accts = await getMultiple(addrs)
  const liq = new Map(pairs.map((p) => [p.pool, p.liquidityUsd]))

  const curveAcct = accts[0]
  if (curveAcct && isCurve(curveAcct) && curveAcct.data[48] !== 1)
    return { list: [{ pool: curve, acct: curveAcct, type: 'pumpfun-curve', liquidityUsd: null }], source: 'pump' }

  const list: Candidate[] = []
  addrs.forEach((pool, i) => {
    if (i === 0) return
    const a = accts[i]
    const type = a ? byProgram[a.owner] : undefined
    if (!a || !type || type === 'pumpfun-curve') return
    list.push({ pool, acct: a, type, liquidityUsd: liq.get(pool) ?? null })
  })
  list.sort((a, b) => (b.liquidityUsd ?? -1) - (a.liquidityUsd ?? -1))
  return { list, source: list[0]?.pool === swapPool ? 'pump' : 'index' }
}

export const labelOf = (t: PoolType) => POOL_LABEL[t]
