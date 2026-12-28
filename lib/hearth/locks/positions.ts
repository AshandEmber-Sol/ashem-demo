// LP Lock Verifier — pools whose liquidity lives in positions (NFTs / accounts), not a fungible LP token:
// Raydium CLMM, Meteora DAMM v2, Meteora DLMM.
// Offsets come from the official SDK layouts / IDLs (raydium-sdk-v2, @meteora-ag/cp-amm-sdk, @meteora-ag/dlmm).

import { createHash } from 'node:crypto'
import bs58 from 'bs58'
import { PublicKey } from '@solana/web3.js'
import { Acct, currentSlot, getMultiple, gpa, gpaCount, i32, pct, pk, u128, u16, u64, u8 } from './rpc'
import { LockEntry, LockReport, POOL_LABEL, PROGRAMS, emptyBuckets, round } from './types'

const MAX_NFT_CHECK = 12_000
const MAX_CLMM_POSITIONS = 20_000
const MAX_DLMM_POSITIONS = 400
const Q64 = 2 ** 64

const toNum = (x: bigint) => Number(x)

/** Value of the pool's two vaults in token-B raw units (price = B per A, raw). */
async function vaultValue(vaultA: string, vaultB: string, price: number): Promise<number> {
  const [a, b] = await getMultiple([vaultA, vaultB])
  const amt = (x: Acct | null) => (x && x.data.length >= 72 ? toNum(u64(x.data, 64)) : 0)
  return amt(a) * price + amt(b)
}

/** Honesty check: do the positions we measured add up to what the pool actually holds?
 *  `permanentPct` (optional) = share burned/locked forever among positions; when the vaults hold much
 *  more than the positions (uncollected fees, stray tokens), we also give that share over everything inside. */
function coverageNote(measured: number, inVaults: number, permanentPct = 0): string | null {
  if (inVaults <= 0) return null
  const c = measured / inVaults
  if (c > 0.9 && c < 1.1) return null
  let note = `Measured positions add up to ${Math.round(c * 100)}% of the tokens in the pool's vaults.`
  if (c < 0.9) {
    note += ' The rest is fees not yet collected or tokens not tied to any position.'
    if (permanentPct > 0) note += ` Counted against everything inside the vaults, the permanent share is about ${round(permanentPct * c)}%.`
  }
  return note
}

/** Converts a slot-or-timestamp activation point into unix seconds. */
async function pointToUnix(point: bigint, activationType: number): Promise<number> {
  if (activationType === 1) return Number(point) // timestamp
  const slot = await currentSlot()
  return Math.round(Date.now() / 1000 + (Number(point) - slot) * 0.4)
}

// ─────────────────────────── Raydium CLMM ───────────────────────────
// PoolInfoLayout: sqrtPriceX64@253 (u128). PersonalPositionLayout (281 B): poolId@41, tickLower@73, tickUpper@77, liquidity@81.
// Burn & Earn CLMM lock accounts (lock program): poolId@41, positionId@73.

function clmmValue(L: number, tl: number, tu: number, sp: number): number {
  const sa = Math.sqrt(1.0001 ** tl)
  const sb = Math.sqrt(1.0001 ** tu)
  let a = 0
  let b = 0
  if (sp <= sa) a = (L * (sb - sa)) / (sa * sb)
  else if (sp >= sb) b = L * (sb - sa)
  else {
    a = (L * (sb - sp)) / (sp * sb)
    b = L * (sp - sa)
  }
  return a * sp * sp + b // in token-B raw units
}

export async function scanRaydiumClmm(pool: string, acct: Acct): Promise<LockReport> {
  const sp = toNum(u128(acct.data, 253)) / Q64
  const filters = [{ dataSize: 281 }, { memcmp: { offset: 41, bytes: pool } }]
  const count = await gpaCount(PROGRAMS.raydiumClmm, filters)
  if (count > MAX_CLMM_POSITIONS) throw new Error('too-many-positions')
  // Slice from nftMint (9) through liquidity (81..97): nftMint +0, tickLower +64, tickUpper +68, liquidity +72.
  const positions = await gpa(PROGRAMS.raydiumClmm, filters, { offset: 9, length: 88 })
  const locked = await gpa(PROGRAMS.raydiumLock, [{ memcmp: { offset: 41, bytes: pool } }], { offset: 73, length: 32 })
  const lockedIds = new Set(locked.map((l) => bs58.encode(l.data.subarray(0, 32))))

  // A position whose NFT was burned (mint supply 0, or mint closed) can never be withdrawn.
  let burnedChecked = false
  let burnedMint: boolean[] = []
  if (positions.length <= MAX_NFT_CHECK) {
    try {
      const mints = await getMultiple(positions.map((p) => pk(p.data, 0)), { dataSlice: { offset: 36, length: 8 }, concurrency: 3 })
      burnedMint = mints.map((m) => !m || u64(m.data, 0) === 0n)
      burnedChecked = true
    } catch { /* fall back to Burn & Earn only */ }
  }

  let total = 0
  let lockedV = 0
  let burnedV = 0
  let burnedN = 0
  positions.forEach((p, i) => {
    const v = clmmValue(toNum(u128(p.data, 72)), i32(p.data, 64), i32(p.data, 68), sp)
    total += v
    if (lockedIds.has(p.pubkey)) lockedV += v
    else if (burnedMint[i]) { burnedV += v; burnedN++ }
  })
  const notes = ['Shares are measured by the current value of each position.']
  try {
    const cov = coverageNote(total, await vaultValue(pk(acct.data, 137), pk(acct.data, 169), sp * sp), total > 0 ? ((lockedV + burnedV) / total) * 100 : 0)
    if (cov) notes.push(cov)
  } catch { /* cosmetic */ }
  if (!burnedChecked) notes.push('Positions whose NFT was burned weren’t checked for this pool, so the burned share may be understated.')
  const b = emptyBuckets()
  const share = (x: number) => (total > 0 ? round((x / total) * 100) : 0)
  b.lockedForever = share(lockedV)
  b.burned = share(burnedV)
  b.unlocked = round(Math.max(0, 100 - b.lockedForever - b.burned))
  const plural = (n: number) => `${n} position${n === 1 ? '' : 's'}`
  const locks: LockEntry[] = []
  if (burnedV > 0) locks.push({ kind: 'burned', pct: b.burned, label: `Position NFT burned — gone forever (${plural(burnedN)})` })
  if (lockedV > 0) locks.push({ kind: 'burn-and-earn', pct: b.lockedForever, proof: PROGRAMS.raydiumLock, label: `Raydium Burn & Earn — locked forever (${plural(lockedIds.size)})` })
  return {
    found: true, pool, poolType: 'raydium-clmm', poolLabel: POOL_LABEL['raydium-clmm'], basis: 'position-value',
    buckets: total > 0 ? b : { ...b, unlocked: 0, unclassified: 100 },
    locks, unlockedTop: [], positions: positions.length,
    notes,
    fetchedAt: Date.now(),
  }
}

// ─────────────────────────── Meteora DAMM v2 ───────────────────────────
// Pool: liquidity@360, activation_type@480, permanent_lock_liquidity@552 (u128).
// Position (408 B): pool@8, unlocked@152, vested@168, permanent@184, inner_vesting@312
//   inner_vesting: cliff_point+0 (u64), period_frequency+8 (u64), number_of_period+64 (u16).
// All positions share the pool's price range → liquidity units are directly comparable.

export async function scanMeteoraDammV2(pool: string, acct: Acct): Promise<LockReport> {
  const d = acct.data
  const total = u128(d, 360)
  const permanent = u128(d, 552)
  const activationType = u8(d, 480)
  const positions = await gpa(PROGRAMS.meteoraDammV2, [{ dataSize: 408 }, { memcmp: { offset: 8, bytes: pool } }], { offset: 152, length: 248 })

  let vested = 0n
  const vestEnds: number[] = []
  for (const p of positions) {
    const v = u128(p.data, 16)
    if (v === 0n) continue
    vested += v
    const cliff = u64(p.data, 160)
    const freq = u64(p.data, 168)
    const n = BigInt(u16(p.data, 224))
    if (cliff > 0n || n > 0n) vestEnds.push(await pointToUnix(cliff + freq * n, activationType))
  }
  const b = emptyBuckets()
  b.lockedForever = round(pct(permanent, total))
  b.timeLocked = round(pct(vested, total))
  b.unlocked = round(Math.max(0, 100 - b.lockedForever - b.timeLocked))
  const locks: LockEntry[] = []
  if (permanent > 0n) locks.push({ kind: 'permanent-lock', pct: b.lockedForever, proof: pool, label: 'Meteora permanent lock — locked forever' })
  if (vested > 0n)
    locks.push({
      kind: 'vesting', pct: b.timeLocked,
      until: vestEnds.length ? Math.max(...vestEnds) : null,
      proof: pool,
      label: vestEnds.length ? 'Meteora vesting — unlocks gradually' : 'Meteora vesting — schedule kept in a separate account',
    })
  return {
    found: true, pool, poolType: 'meteora-damm-v2', poolLabel: POOL_LABEL['meteora-damm-v2'], basis: 'liquidity',
    buckets: b, locks, unlockedTop: [], positions: positions.length, notes: [], fetchedAt: Date.now(),
  }
}

// ─────────────────────────── Meteora DLMM ───────────────────────────
// LbPair: activation_type@86. PositionV2 (≥8120 B): lb_pair@8, owner@40, liquidity_shares[70]@72 (u128),
//   lower_bin_id@7912, upper_bin_id@7916, lock_release_point@7992 (u64).
// BinArray: bins@56, 70 bins × 144 B: amount_x+0, amount_y+8, price+16 (Q64.64), liquidity_supply+32.

const BINS_PER_ARRAY = 70
const disc = (name: string) => createHash('sha256').update(`account:${name}`).digest().subarray(0, 8)

function binArrayPda(lbPair: string, index: number): string {
  const idx = Buffer.alloc(8)
  idx.writeBigInt64LE(BigInt(index))
  return PublicKey.findProgramAddressSync([Buffer.from('bin_array'), new PublicKey(lbPair).toBuffer(), idx], new PublicKey(PROGRAMS.meteoraDlmm))[0].toBase58()
}

export async function scanMeteoraDlmm(pool: string, acct: Acct): Promise<LockReport> {
  const activationType = u8(acct.data, 86)
  const filters = [{ memcmp: { offset: 0, bytes: bs58.encode(disc('PositionV2')) } }, { memcmp: { offset: 8, bytes: pool } }]
  const count = await gpaCount(PROGRAMS.meteoraDlmm, filters)
  if (count > MAX_DLMM_POSITIONS) throw new Error('too-many-positions')
  // Full data: positions wider than 70 bins keep the extra bins after the 8120-byte base,
  // as PositionBinData (112 B each, liquidity_share first).
  const positions = await gpa(PROGRAMS.meteoraDlmm, filters)
  const OFF = (abs: number) => abs
  const BASE = 8120
  const EXT_BIN = 112
  const shareAt = (d: Buffer, k: number): number => {
    if (k < BINS_PER_ARRAY) return toNum(u128(d, OFF(72) + k * 16))
    const o = BASE + (k - BINS_PER_ARRAY) * EXT_BIN
    return o + 16 <= d.length ? toNum(u128(d, o)) : 0
  }

  // Load every bin array the positions touch.
  const arrays = new Map<number, string>()
  for (const p of positions) {
    const lo = i32(p.data, OFF(7912))
    const hi = i32(p.data, OFF(7916))
    for (let i = Math.floor(lo / BINS_PER_ARRAY); i <= Math.floor(hi / BINS_PER_ARRAY); i++) if (!arrays.has(i)) arrays.set(i, binArrayPda(pool, i))
  }
  const idxs = [...arrays.keys()]
  const accts = await getMultiple(idxs.map((i) => arrays.get(i)!))
  const binData = new Map<number, Buffer>()
  idxs.forEach((i, k) => { const a = accts[k]; if (a) binData.set(i, a.data) })

  const nowUnix = Date.now() / 1000
  let total = 0
  let lockedV = 0
  let latestUnlock = 0
  for (const p of positions) {
    const lo = i32(p.data, OFF(7912))
    const hi = i32(p.data, OFF(7916))
    let v = 0
    for (let bin = lo; bin <= hi; bin++) {
      const share = shareAt(p.data, bin - lo)
      if (!share) continue
      const ai = Math.floor(bin / BINS_PER_ARRAY)
      const arr = binData.get(ai)
      if (!arr) continue
      const o = 56 + (bin - ai * BINS_PER_ARRAY) * 144
      const supply = toNum(u128(arr, o + 32))
      if (!supply) continue
      const x = toNum(u64(arr, o)), y = toNum(u64(arr, o + 8)), price = toNum(u128(arr, o + 16)) / Q64
      v += (share / supply) * (x * price + y)
    }
    total += v
    const release = u64(p.data, OFF(7992))
    if (release > 0n) {
      const until = await pointToUnix(release, activationType)
      if (until > nowUnix) {
        lockedV += v
        latestUnlock = Math.max(latestUnlock, until)
      }
    }
  }
  const notes = ['Shares are measured by the current value of each position.']
  // Same per-bin valuation for both sides, so the check isolates the share math.
  let binsValue = 0
  for (const arr of binData.values())
    for (let i = 0; i < BINS_PER_ARRAY; i++) {
      const o = 56 + i * 144
      binsValue += toNum(u64(arr, o)) * (toNum(u128(arr, o + 16)) / Q64) + toNum(u64(arr, o + 8))
    }
  const cov = coverageNote(total, binsValue)
  if (cov) notes.push(cov)
  const b = emptyBuckets()
  b.timeLocked = total > 0 ? round((lockedV / total) * 100) : 0
  b.unlocked = total > 0 ? round(100 - b.timeLocked) : 0
  if (total === 0) b.unclassified = 100
  const locks: LockEntry[] = lockedV > 0
    ? [{ kind: 'dlmm-lock', pct: b.timeLocked, until: latestUnlock, proof: pool, label: 'Meteora DLMM position lock' }]
    : []
  return {
    found: true, pool, poolType: 'meteora-dlmm', poolLabel: POOL_LABEL['meteora-dlmm'], basis: 'position-value',
    buckets: b, locks, unlockedTop: [], positions: positions.length,
    notes,
    fetchedAt: Date.now(),
  }
}


// ─────────────────────────── Orca Whirlpool ───────────────────────────
// Whirlpool (653 B): sqrt_price@65 (u128), token_vault_a@133, token_vault_b@213.
// Position (216 B): whirlpool@8, position_mint@40, liquidity@72 (u128), tick_lower@88, tick_upper@92.
// LockConfig (Orca's native position lock): position@8, position_owner@40, whirlpool@72,
//   locked_timestamp@104 (u64), lock_type@112 (0 = permanent — the only type Orca offers today).

const MAX_ORCA_POSITIONS = 25_000

export async function scanOrcaWhirlpool(pool: string, acct: Acct): Promise<LockReport> {
  if (acct.data.length < 245) throw new Error('bad-pool-data')
  const sp = toNum(u128(acct.data, 65)) / Q64
  const filters = [{ dataSize: 216 }, { memcmp: { offset: 8, bytes: pool } }]
  const count = await gpaCount(PROGRAMS.orcaWhirlpool, filters)
  if (count > MAX_ORCA_POSITIONS) throw new Error('too-many-positions')
  // Slice 40..96: position_mint +0, liquidity +32, tick_lower +48, tick_upper +52.
  const positions = await gpa(PROGRAMS.orcaWhirlpool, filters, { offset: 40, length: 56 })
  const lockCfgs = await gpa(PROGRAMS.orcaWhirlpool, [
    { memcmp: { offset: 0, bytes: bs58.encode(disc('LockConfig')) } },
    { memcmp: { offset: 72, bytes: pool } },
  ], { offset: 8, length: 105 })
  const lockType = new Map<string, number>()
  for (const l of lockCfgs) lockType.set(pk(l.data, 0), u8(l.data, 104))

  let burnedChecked = false
  let burnedMint: boolean[] = []
  if (positions.length <= MAX_NFT_CHECK) {
    try {
      // Supply sits at byte 36 of a mint for both SPL Token and Token-2022.
      const mints = await getMultiple(positions.map((p) => pk(p.data, 0)), { dataSlice: { offset: 36, length: 8 }, concurrency: 3 })
      burnedMint = mints.map((m) => !m || u64(m.data, 0) === 0n)
      burnedChecked = true
    } catch { /* fall back to locks only */ }
  }

  let total = 0, lockedV = 0, otherLockV = 0, burnedV = 0
  let lockedN = 0, burnedN = 0
  positions.forEach((p, i) => {
    const v = clmmValue(toNum(u128(p.data, 32)), i32(p.data, 48), i32(p.data, 52), sp)
    total += v
    const lt = lockType.get(p.pubkey)
    if (lt === 0) { lockedV += v; lockedN++ }
    else if (lt !== undefined) otherLockV += v
    else if (burnedMint[i]) { burnedV += v; burnedN++ }
  })
  const notes = ['Shares are measured by the current value of each position.']
  try {
    const cov = coverageNote(total, await vaultValue(pk(acct.data, 133), pk(acct.data, 213), sp * sp), total > 0 ? ((lockedV + burnedV) / total) * 100 : 0)
    if (cov) notes.push(cov)
  } catch { /* cosmetic */ }
  if (!burnedChecked) notes.push('Positions whose NFT was burned weren’t checked for this pool, so the burned share may be understated.')
  if (otherLockV > 0) notes.push('Some positions use an Orca lock type this tool doesn’t recognize yet; they are shown as not classified.')

  const b = emptyBuckets()
  const share = (x: number) => (total > 0 ? round((x / total) * 100) : 0)
  b.lockedForever = share(lockedV)
  b.burned = share(burnedV)
  b.unclassified = share(otherLockV)
  b.unlocked = round(Math.max(0, 100 - b.lockedForever - b.burned - b.unclassified))
  const plural = (n: number) => `${n} position${n === 1 ? '' : 's'}`
  const locks: LockEntry[] = []
  if (burnedV > 0) locks.push({ kind: 'burned', pct: b.burned, label: `Position NFT burned — gone forever (${plural(burnedN)})` })
  if (lockedV > 0) {
    // Single lock → link straight to its LockConfig owner position; many → the pool.
    const only = lockedN === 1 ? [...lockType.entries()].find(([, t]) => t === 0)?.[0] : undefined
    locks.push({ kind: 'orca-lock', pct: b.lockedForever, proof: only || pool, label: `Orca position lock — locked forever (${plural(lockedN)})` })
  }
  return {
    found: true, pool, poolType: 'orca-whirlpool', poolLabel: POOL_LABEL['orca-whirlpool'], basis: 'position-value',
    buckets: total > 0 ? b : { ...b, unlocked: 0, unclassified: 100 },
    locks, unlockedTop: [], positions: positions.length,
    notes,
    fetchedAt: Date.now(),
  }
}
