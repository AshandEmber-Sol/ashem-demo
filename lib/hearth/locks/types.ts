// LP Lock Verifier — shared types and known on-chain addresses.

export const PROGRAMS = {
  raydiumCpmm: 'CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C',
  raydiumAmmV4: '675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8',
  raydiumClmm: 'CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK',
  raydiumLock: 'LockrWmn6K5twhz3y9w1dQERbmgSaRkfnTeTKbpofwE', // Burn & Earn (CPMM + CLMM)
  pumpSwap: 'pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA',
  meteoraDammV2: 'cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG',
  meteoraDlmm: 'LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo',
  streamflow: 'strmRqUCoQUgGUan5YhzUZa6KqdzwX5L6FpUxfmKg5m',
  orcaWhirlpool: 'whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc',
  pumpFun: '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P', // bonding curves (pre-graduation)
  splToken: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
  token2022: 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb',
} as const

export const WSOL = 'So11111111111111111111111111111111111111112'

/** Authority that holds LP tokens locked through Raydium CPMM Burn & Earn. */
export const RAYDIUM_CPMM_LOCK_AUTH = '3f7GcQFG397GAaEnv51zR6tsTVihYRydnydDD1cXekxH'

/** Addresses nobody can spend from: LP sent here is gone for good. */
export const BURN_OWNERS = ['1nc1nerator11111111111111111111111111111111', '11111111111111111111111111111111']

export type PoolType =
  | 'raydium-cpmm'
  | 'raydium-amm-v4'
  | 'pumpswap'
  | 'raydium-clmm'
  | 'meteora-damm-v2'
  | 'meteora-dlmm'
  | 'orca-whirlpool'
  | 'pumpfun-curve'

export const POOL_LABEL: Record<PoolType, string> = {
  'raydium-cpmm': 'Raydium CPMM',
  'raydium-amm-v4': 'Raydium AMM v4',
  pumpswap: 'PumpSwap',
  'raydium-clmm': 'Raydium CLMM',
  'meteora-damm-v2': 'Meteora DAMM v2',
  'meteora-dlmm': 'Meteora DLMM',
  'orca-whirlpool': 'Orca Whirlpool',
  'pumpfun-curve': 'pump.fun bonding curve',
}

export type LockKind =
  | 'burned' // LP destroyed or never minted
  | 'burn-and-earn' // Raydium Burn & Earn (permanent)
  | 'permanent-lock' // Meteora DAMM v2 native permanent lock
  | 'vesting' // Meteora DAMM v2 vesting (time-locked)
  | 'dlmm-lock' // Meteora DLMM position lock (time-locked)
  | 'streamflow' // Streamflow token lock / vesting (time-locked)
  | 'orca-lock' // Orca Whirlpool position lock (permanent)
  | 'bonding-curve' // pump.fun bonding curve: no LP exists, the program holds the reserves

export interface LockEntry {
  kind: LockKind
  pct: number
  /** Unix seconds when it unlocks (time-locks only). */
  until?: number | null
  /** True when the creator can cancel it → not a real lock. */
  cancelable?: boolean
  /** Account to inspect on an explorer. */
  proof?: string
  label: string
}

export interface Buckets {
  burned: number
  lockedForever: number
  timeLocked: number
  unlocked: number
  /** Held by a program with no withdraw path (pump.fun bonding curve): not LP at all. */
  protocol: number
  unclassified: number
}

export interface LockReport {
  found: true
  pool: string
  poolType: PoolType
  poolLabel: string
  /** What the percentages measure. */
  basis: 'lp-tokens' | 'liquidity' | 'position-value'
  buckets: Buckets
  locks: LockEntry[]
  unlockedTop: { owner: string; pct: number }[]
  positions?: number
  notes: string[]
  raydiumBurnPercent?: number | null
  /** pump.fun bonding curve state (poolType 'pumpfun-curve' only). */
  curve?: { mint: string | null; progressPct: number; realSol: number; complete: boolean }
  /** Set when the user pasted a token mint and we picked the pool for them. */
  resolvedFrom?: { mint: string; source: 'pump' | 'index' }
  /** Other supported pools of that mint (largest first). */
  otherPools?: { pool: string; label: string; liquidityUsd: number | null }[]
  fetchedAt: number
}

export type LockFailure = { found: false; reason: string }

export const emptyBuckets = (): Buckets => ({ burned: 0, lockedForever: 0, timeLocked: 0, unlocked: 0, protocol: 0, unclassified: 0 })

export const round = (n: number) => Math.round(n * 100) / 100
