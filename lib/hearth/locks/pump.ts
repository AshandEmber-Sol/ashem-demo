// LP Lock Verifier — pump.fun.
// Before graduation a pump.fun token trades against a bonding curve: there is no LP token at all,
// the SOL and tokens sit in the curve account and only the pump.fun program can move them (by trading
// or by migrating them when the curve completes). After graduation the liquidity lives in a PumpSwap
// pool whose address is a PDA we can derive from the mint.
// BondingCurve: real_token_reserves@24 (u64), real_sol_reserves@32 (u64), complete@48 (bool).

import { PublicKey } from '@solana/web3.js'
import { Acct, rpc, u64, u8 } from './rpc'
import { LockReport, POOL_LABEL, PROGRAMS, WSOL, emptyBuckets, round } from './types'

/** Tokens a fresh curve starts with for sale (793.1M at 6 decimals). */
const INITIAL_REAL_TOKENS = 793_100_000_000_000n

export function curvePda(mint: string): string {
  return PublicKey.findProgramAddressSync([Buffer.from('bonding-curve'), new PublicKey(mint).toBuffer()], new PublicKey(PROGRAMS.pumpFun))[0].toBase58()
}

/** Canonical PumpSwap pool a graduated pump.fun token migrated into (index 0, quote = WSOL). */
export function pumpSwapPoolPda(mint: string): string {
  const m = new PublicKey(mint)
  const [auth] = PublicKey.findProgramAddressSync([Buffer.from('pool-authority'), m.toBuffer()], new PublicKey(PROGRAMS.pumpFun))
  return PublicKey.findProgramAddressSync(
    [Buffer.from('pool'), Buffer.alloc(2), auth.toBuffer(), m.toBuffer(), new PublicKey(WSOL).toBuffer()],
    new PublicKey(PROGRAMS.pumpSwap),
  )[0].toBase58()
}

export const isCurve = (a: Acct) => a.owner === PROGRAMS.pumpFun && a.data.length >= 49
export const curveComplete = (a: Acct) => u8(a.data, 48) === 1

/** The curve doesn't store its mint; its token account does. */
export async function curveMint(curve: string): Promise<string | null> {
  for (const programId of [PROGRAMS.token2022, PROGRAMS.splToken]) {
    try {
      const r = await rpc<{ value: { account: { data: { parsed: { info: { mint: string } } } } }[] }>(
        'getTokenAccountsByOwner',
        [curve, { programId }, { encoding: 'jsonParsed', commitment: 'confirmed' }],
      )
      const m = r.value[0]?.account.data.parsed.info.mint
      if (m) return m
    } catch { /* try the other program */ }
  }
  return null
}

export async function scanPumpCurve(curve: string, acct: Acct, mint?: string): Promise<LockReport> {
  const d = acct.data
  const complete = curveComplete(acct)
  const realTokens = u64(d, 24)
  const realSol = Number(u64(d, 32)) / 1e9
  const sold = INITIAL_REAL_TOKENS > realTokens ? INITIAL_REAL_TOKENS - realTokens : 0n
  const progressPct = complete ? 100 : round(Math.min(100, (Number(sold) / Number(INITIAL_REAL_TOKENS)) * 100))
  const b = emptyBuckets()
  b.protocol = 100
  const notes = [
    'No LP token exists yet, so the creator can’t pull this liquidity: it only moves by trading against the curve or when the curve migrates. (The pump.fun program itself can be upgraded by its team.)',
    'When the curve completes, the liquidity migrates to a PumpSwap pool. Check that pool after graduation.',
  ]
  return {
    found: true, pool: curve, poolType: 'pumpfun-curve', poolLabel: POOL_LABEL['pumpfun-curve'], basis: 'liquidity',
    buckets: b,
    locks: [{ kind: 'bonding-curve', pct: 100, proof: curve, label: `Held by the bonding curve — ${realSol.toLocaleString('en-US', { maximumFractionDigits: 2 })} SOL inside` }],
    unlockedTop: [],
    notes,
    curve: { mint: mint ?? (await curveMint(curve)), progressPct, realSol, complete },
    fetchedAt: Date.now(),
  }
}
