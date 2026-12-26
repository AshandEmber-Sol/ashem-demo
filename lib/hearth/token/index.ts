// Token-2022 Inspector — on-chain reads + v2 enrichment (who holds each authority, holder totals).
// Classification lives in ./inspect.ts (pure). RPC via the shared LP-verifier client (URL never logged).

import { PublicKey } from '@solana/web3.js'
import { getMultiple, gpa, rpc, u16, u64, u8, pk, RpcError } from '../locks/rpc'
import { PROGRAMS } from '../locks/types'
import { classify, type EpochInfo, type MetaplexMeta, type ParsedMint, type Power, type FeeInfo } from './inspect'

const TOKEN_2022 = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'
const SPL_TOKEN = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'
const METAPLEX = 'metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s'
const SYSTEM = '11111111111111111111111111111111'
const LOADERS = new Set(['BPFLoaderUpgradeab1e11111111111111111111111', 'BPFLoader2111111111111111111111111111111111', 'BPFLoader1111111111111111111111111111111111'])
const SQUADS_V4 = 'SQDS4ep65T869zMMBKyuUq6aD6EgTu8psMjkvj52pCf'
const HOLDER_SCAN_MS = 6_000

/** Public, factual labels for addresses we can vouch for. */
const KNOWN: Record<string, string> = {
  DBj2zRbarj6J1DAnMmb47Wb1saEgLWPK8VFAuZCZFpmJ: '$ASHEM guard key — used by the public endgame workflow',
}

export type IdentityKind = 'known' | 'program' | 'pda' | 'multisig' | 'wallet' | 'account'
export interface Identity {
  kind: IdentityKind
  label: string
}

export interface HolderStats {
  accounts: number
  withBalance: number
  withheld: string | null // Token-2022 only
}

export interface TokenReport {
  found: true
  mint: string
  resolvedFrom?: string
  program: 'token-2022' | 'spl-token'
  name: string | null
  symbol: string | null
  decimals: number
  supply: string
  powers: (Power & { identity?: Identity })[]
  fee: FeeInfo | null
  holders: HolderStats | null
  unrecognized: string[]
  notes: string[]
  fetchedAt: number
}
export interface TokenFailure {
  found: false
  reason: 'not-found' | 'not-a-mint' | 'is-pool' | 'rpc-error' | 'error'
}

type ParsedAcct = { owner: string; data: { parsed?: { type: string; info: Record<string, unknown> }; program?: string } | [string, string] } | null

async function parsedAccount(address: string): Promise<ParsedAcct> {
  const r = await rpc<{ value: ParsedAcct }>('getAccountInfo', [address, { encoding: 'jsonParsed', commitment: 'confirmed' }])
  return r.value
}

function readBorshString(d: Buffer, o: number): [string, number] {
  const len = d.readUInt32LE(o)
  const s = d.subarray(o + 4, o + 4 + len).toString('utf8').replace(/\0+$/g, '').trim()
  return [s, o + 4 + len]
}

/** Metaplex Token Metadata: key u8 · update_authority · mint · name · symbol · uri · fee u16 · creators? · primary_sale u8 · is_mutable u8 */
async function metaplexMeta(mint: string): Promise<MetaplexMeta | null> {
  const [pda] = PublicKey.findProgramAddressSync(
    [Buffer.from('metadata'), new PublicKey(METAPLEX).toBuffer(), new PublicKey(mint).toBuffer()],
    new PublicKey(METAPLEX),
  )
  const [acct] = await getMultiple([pda.toBase58()])
  if (!acct || acct.owner !== METAPLEX || acct.data.length < 70) return null
  try {
    const d = acct.data
    const [name, afterName] = readBorshString(d, 65)
    const [symbol, afterSymbol] = readBorshString(d, afterName)
    let [, o] = readBorshString(d, afterSymbol) // uri
    o += 2 // seller_fee_basis_points
    if (u8(d, o) === 1) o += 1 + 4 + d.readUInt32LE(o + 1) * 34
    else o += 1
    o += 1 // primary_sale_happened
    return { address: pda.toBase58(), name, symbol, updateAuthority: pk(d, 1), isMutable: u8(d, o) === 1 }
  } catch {
    return null
  }
}

async function identify(addresses: string[]): Promise<Map<string, Identity>> {
  const out = new Map<string, Identity>()
  const unknown = addresses.filter((a) => !KNOWN[a])
  for (const a of addresses) if (KNOWN[a]) out.set(a, { kind: 'known', label: KNOWN[a] })
  if (!unknown.length) return out
  const accts = await getMultiple(unknown)
  unknown.forEach((a, i) => {
    const acct = accts[i]
    const onCurve = PublicKey.isOnCurve(new PublicKey(a).toBytes())
    if (acct && (acct.owner === SPL_TOKEN || acct.owner === TOKEN_2022) && acct.data.length === 355 && u8(acct.data, 2) === 1)
      out.set(a, { kind: 'multisig', label: `Token-program multisig — needs ${u8(acct.data, 0)} of ${u8(acct.data, 1)} signers` })
    else if (acct && LOADERS.has(acct.owner)) out.set(a, { kind: 'program', label: 'A program — acts only as its code allows' })
    else if (acct && acct.owner === SQUADS_V4) out.set(a, { kind: 'multisig', label: 'Squads multisig account' })
    else if (!onCurve) out.set(a, { kind: 'pda', label: 'Program-controlled address (PDA) — signs only through its program, e.g. a multisig vault or a protocol' })
    else if (!acct || acct.owner === SYSTEM) out.set(a, { kind: 'wallet', label: 'Wallet — a single private key' })
    else out.set(a, { kind: 'account', label: 'Key-based account' })
  })
  return out
}

/** Token-2022 account slice from byte 64: amount u64 @0, account type @101 (=2), TLV from @102. TransferFeeAmount = type 2. */
async function holderStats(mint: string, program: 'token-2022' | 'spl-token'): Promise<HolderStats> {
  if (program === 'spl-token') {
    const rows = await gpa(SPL_TOKEN, [{ dataSize: 165 }, { memcmp: { offset: 0, bytes: mint } }], { offset: 64, length: 8 }, HOLDER_SCAN_MS)
    return { accounts: rows.length, withBalance: rows.filter((r) => u64(r.data, 0) > 0n).length, withheld: null }
  }
  const rows = await gpa(TOKEN_2022, [{ memcmp: { offset: 0, bytes: mint } }], { offset: 64, length: 142 }, HOLDER_SCAN_MS)
  let withBalance = 0
  let withheld = 0n
  for (const r of rows) {
    const d = r.data
    if (d.length >= 8 && u64(d, 0) > 0n) withBalance++
    if (d.length <= 102 || u8(d, 101) !== 2) continue
    let o = 102
    while (o + 4 <= d.length) {
      const t = u16(d, o)
      const l = u16(d, o + 2)
      if (t === 0) break
      if (t === 2 && o + 12 <= d.length) {
        withheld += u64(d, o + 4)
        break
      }
      o += 4 + l
    }
  }
  return { accounts: rows.length, withBalance, withheld: withheld.toString() }
}

export async function inspectToken(address: string): Promise<TokenReport | TokenFailure> {
  try {
    let mint = address
    let resolvedFrom: string | undefined
    let acct = await parsedAccount(address)
    if (!acct) return { found: false, reason: 'not-found' }
    if (acct.owner !== TOKEN_2022 && acct.owner !== SPL_TOKEN) {
      const pools = [PROGRAMS.raydiumCpmm, PROGRAMS.raydiumAmmV4, PROGRAMS.raydiumClmm, PROGRAMS.pumpSwap, PROGRAMS.meteoraDammV2, PROGRAMS.meteoraDlmm]
      return { found: false, reason: (pools as string[]).includes(acct.owner) ? 'is-pool' : 'not-a-mint' }
    }
    let parsed = Array.isArray(acct.data) ? undefined : acct.data.parsed
    if (parsed?.type === 'account' && typeof parsed.info.mint === 'string') {
      resolvedFrom = address
      mint = parsed.info.mint
      acct = await parsedAccount(mint)
      parsed = acct && !Array.isArray(acct.data) ? acct.data.parsed : undefined
    }
    if (!acct || parsed?.type !== 'mint') return { found: false, reason: 'not-a-mint' }
    const program = acct.owner === TOKEN_2022 ? 'token-2022' : 'spl-token'
    const info = parsed.info as unknown as ParsedMint

    const [epoch, metaplex] = await Promise.all([
      rpc<EpochInfo>('getEpochInfo', [{ commitment: 'confirmed' }]).catch(() => null),
      metaplexMeta(mint).catch(() => null),
    ])
    const c = classify(info, program, epoch, metaplex)
    const notes: string[] = []
    if (c.fee && !epoch) notes.push('Couldn’t read the current epoch, so a scheduled fee change may not be shown.')

    const live = [...new Set(c.powers.filter((p) => p.level !== 'off' && p.authority).map((p) => p.authority as string))]
    const [ids, holders] = await Promise.all([
      identify(live).catch(() => new Map<string, Identity>()),
      holderStats(mint, program).catch(() => {
        notes.push('Too many token accounts to count here, so holder totals are not shown.')
        return null
      }),
    ])

    return {
      found: true, mint, resolvedFrom, program,
      name: c.name, symbol: c.symbol,
      decimals: info.decimals, supply: info.supply,
      powers: c.powers.map((p) => (p.authority && ids.has(p.authority) ? { ...p, identity: ids.get(p.authority) } : p)),
      fee: c.fee, holders, unrecognized: c.unrecognized, notes,
      fetchedAt: Date.now(),
    }
  } catch (e) {
    return { found: false, reason: e instanceof RpcError ? 'rpc-error' : 'error' }
  }
}
