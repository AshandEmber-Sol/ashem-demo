// LP Lock Verifier — pools whose liquidity is a fungible LP token:
// Raydium CPMM, Raydium AMM v4, PumpSwap.
//
// Every LP unit the pool has issued is in exactly one place:
//   burned        → issued by the pool but no longer in the LP mint supply (or held by a burn address)
//   burn-and-earn → held by Raydium's CPMM lock authority (permanent)
//   streamflow    → held by a Streamflow contract escrow (time-locked, maybe cancelable)
//   unlocked      → anywhere else (its holder can withdraw)

import { Acct, getAccount, gpa, largestHolders, ownerBalance, pct, pk, tokenSupply, u8, u64 } from './rpc'
import { BURN_OWNERS, LockEntry, LockReport, POOL_LABEL, PROGRAMS, PoolType, RAYDIUM_CPMM_LOCK_AUTH, emptyBuckets, round } from './types'

interface LpPool {
  lpMint: string
  /** LP units the pool itself accounts for (minted + permanently withheld at creation). */
  issued: bigint
}

function readLpPool(type: PoolType, a: Acct): LpPool | null {
  const d = a.data
  switch (type) {
    case 'raydium-cpmm':
      return d.length >= 341 ? { lpMint: pk(d, 136), issued: u64(d, 333) } : null
    case 'raydium-amm-v4':
      return d.length >= 728 ? { lpMint: pk(d, 464), issued: u64(d, 720) } : null
    case 'pumpswap':
      return d.length >= 211 ? { lpMint: pk(d, 107), issued: u64(d, 203) } : null
    default:
      return null
  }
}

// Streamflow contract layout (offsets from @streamflow/stream streamLayout).
const SF = { endTime: 33, mint: 177, escrow: 209, cancelableBySender: 457, closed: 671 }

async function streamflowLocks(lpMint: string) {
  const contracts = await gpa(PROGRAMS.streamflow, [{ memcmp: { offset: SF.mint, bytes: lpMint } }])
  const open = contracts.filter((c) => c.data.length > SF.closed && u8(c.data, SF.closed) === 0)
  const out: { escrow: string; contract: string; until: number; cancelable: boolean }[] = []
  for (const c of open) {
    out.push({
      contract: c.pubkey,
      escrow: pk(c.data, SF.escrow),
      until: Number(u64(c.data, SF.endTime)),
      cancelable: u8(c.data, SF.cancelableBySender) === 1,
    })
  }
  return out
}

async function tokenAccountAmount(address: string): Promise<bigint> {
  // Token-account layout is identical for SPL Token and Token-2022 for the first 165 bytes.
  const a = await getAccount(address)
  return a && a.data.length >= 72 ? u64(a.data, 64) : 0n
}

export async function scanFungible(pool: string, type: PoolType, acct: Acct): Promise<LockReport> {
  const p = readLpPool(type, acct)
  if (!p) throw new Error('bad-pool-data')
  const notes: string[] = []
  const supply = await tokenSupply(p.lpMint)
  const issued = p.issued > supply ? p.issued : supply // never below what exists

  const locks: LockEntry[] = []
  const b = emptyBuckets()

  // 1) Burned: issued but not in supply (includes Raydium's tiny initial lock).
  let burnedRaw = issued - supply
  for (const owner of BURN_OWNERS) {
    try {
      burnedRaw += (await ownerBalance(owner, p.lpMint)).amount
    } catch {
      /* ignore */
    }
  }

  // 2) Burn & Earn (CPMM only — Raydium doesn't offer it for AMM v4).
  let beRaw = 0n
  let bePositions = 0
  if (type === 'raydium-cpmm') {
    beRaw = (await ownerBalance(RAYDIUM_CPMM_LOCK_AUTH, p.lpMint)).amount
    try {
      bePositions = (await gpa(PROGRAMS.raydiumLock, [{ dataSize: 256 }, { memcmp: { offset: 64, bytes: pool } }], { offset: 0, length: 0 })).length
    } catch {
      /* count is cosmetic */
    }
  }

  // 3) Streamflow locks on the LP mint.
  let sfRaw = 0n
  const sfEntries: LockEntry[] = []
  const escrows = new Set<string>()
  try {
    const sf = await streamflowLocks(p.lpMint)
    for (const s of sf) {
      const amt = await tokenAccountAmount(s.escrow)
      if (amt === 0n) continue
      escrows.add(s.escrow)
      sfRaw += amt
      sfEntries.push({
        kind: 'streamflow',
        pct: round(pct(amt, issued)),
        until: s.until,
        cancelable: s.cancelable,
        proof: s.contract,
        label: s.cancelable ? 'Streamflow lock — cancelable by its creator' : 'Streamflow lock',
      })
    }
  } catch {
    notes.push('Streamflow locks could not be checked right now.')
  }

  const unlockedRaw = issued - burnedRaw - beRaw - sfRaw
  b.burned = round(pct(burnedRaw, issued))
  b.lockedForever = round(pct(beRaw, issued))
  // A cancelable Streamflow "lock" is not a lock: count it as unlocked.
  const sfFirm = sfEntries.filter((e) => !e.cancelable).reduce((s, e) => s + e.pct, 0)
  const sfCancelable = sfEntries.filter((e) => e.cancelable).reduce((s, e) => s + e.pct, 0)
  b.timeLocked = round(sfFirm)
  b.unlocked = round(Math.max(0, pct(unlockedRaw > 0n ? unlockedRaw : 0n, issued) + sfCancelable))

  if (burnedRaw > 0n) locks.push({ kind: 'burned', pct: b.burned, proof: p.lpMint, label: 'Burned LP — gone forever' })
  if (beRaw > 0n)
    locks.push({
      kind: 'burn-and-earn',
      pct: b.lockedForever,
      proof: RAYDIUM_CPMM_LOCK_AUTH,
      label: `Raydium Burn & Earn — locked forever${bePositions ? ` (${bePositions} position${bePositions === 1 ? '' : 's'})` : ''}`,
    })
  locks.push(...sfEntries)

  // Top unlocked holders (best effort — public RPCs rate-limit this call).
  const unlockedTop: { owner: string; pct: number }[] = []
  if (unlockedRaw > 0n) {
    try {
      const top = await largestHolders(p.lpMint)
      for (const h of top) {
        if (h.amount === 0n || h.owner === RAYDIUM_CPMM_LOCK_AUTH || BURN_OWNERS.includes(h.owner) || escrows.has(h.account)) continue
        unlockedTop.push({ owner: h.owner, pct: round(pct(h.amount, issued)) })
        if (unlockedTop.length >= 5) break
      }
    } catch {
      notes.push('Holder breakdown unavailable right now.')
    }
  }
  if (type === 'raydium-amm-v4') notes.push('Raydium AMM v4 has no Burn & Earn: only burned LP or third-party locks protect it.')

  return {
    found: true,
    pool,
    poolType: type,
    poolLabel: POOL_LABEL[type],
    basis: 'lp-tokens',
    buckets: b,
    locks,
    unlockedTop,
    positions: bePositions || undefined,
    notes,
    fetchedAt: Date.now(),
  }
}
