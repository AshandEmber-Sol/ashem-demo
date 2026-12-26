// LP Lock Verifier — minimal Solana JSON-RPC client + byte readers.
// Plain fetch (no web3.js Connection) so it stays light inside a serverless route.
// The RPC URL may embed an API key (Helius) → it is NEVER included in errors or logs.

import bs58 from 'bs58'

const RPC_URL = process.env.ASHEM_RPC_URL || process.env.SOLANA_RPC_URL || 'https://api.mainnet-beta.solana.com'

export class RpcError extends Error {
  constructor(public method: string, public code: number | string) {
    super(`RPC ${method} failed (${code})`)
  }
}

export async function rpc<T = unknown>(method: string, params: unknown[], attempt = 0, timeoutMs = 15_000): Promise<T> {
  let res: Response
  try {
    res = await fetch(RPC_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      cache: 'no-store',
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch {
    throw new RpcError(method, 'network')
  }
  if (res.status === 429 && attempt < 3) {
    await new Promise((r) => setTimeout(r, 600 * (attempt + 1)))
    return rpc<T>(method, params, attempt + 1, timeoutMs)
  }
  if (!res.ok) throw new RpcError(method, res.status)
  const j = (await res.json()) as { result?: T; error?: { code: number } }
  if (j.error) {
    if (j.error.code === 429 && attempt < 3) {
      await new Promise((r) => setTimeout(r, 600 * (attempt + 1)))
      return rpc<T>(method, params, attempt + 1, timeoutMs)
    }
    throw new RpcError(method, j.error.code)
  }
  return j.result as T
}

export interface Acct {
  owner: string
  data: Buffer
  lamports: number
}

type RawAcct = { owner: string; lamports: number; data: [string, string] } | null

const toAcct = (v: RawAcct): Acct | null =>
  v ? { owner: v.owner, lamports: v.lamports, data: Buffer.from(v.data[0], 'base64') } : null

export async function getAccount(address: string): Promise<Acct | null> {
  const r = await rpc<{ value: RawAcct }>('getAccountInfo', [address, { encoding: 'base64', commitment: 'confirmed' }])
  return toAcct(r.value)
}

export async function getMultiple(
  addresses: string[],
  opts: { dataSlice?: { offset: number; length: number }; concurrency?: number } = {},
): Promise<(Acct | null)[]> {
  const chunks: string[][] = []
  for (let i = 0; i < addresses.length; i += 100) chunks.push(addresses.slice(i, i + 100))
  const results: (Acct | null)[][] = new Array(chunks.length)
  const cfg = { encoding: 'base64', commitment: 'confirmed', ...(opts.dataSlice ? { dataSlice: opts.dataSlice } : {}) }
  let next = 0
  const worker = async () => {
    while (next < chunks.length) {
      const i = next++
      const r = await rpc<{ value: RawAcct[] }>('getMultipleAccounts', [chunks[i], cfg])
      results[i] = r.value.map(toAcct)
    }
  }
  await Promise.all(Array.from({ length: Math.min(opts.concurrency ?? 1, chunks.length) }, worker))
  return results.flat()
}

export type Filter = { dataSize: number } | { memcmp: { offset: number; bytes: string } }

export async function gpa(
  program: string,
  filters: Filter[],
  dataSlice?: { offset: number; length: number },
  timeoutMs?: number,
): Promise<{ pubkey: string; data: Buffer }[]> {
  const cfg: Record<string, unknown> = { encoding: 'base64', commitment: 'confirmed', filters }
  if (dataSlice) cfg.dataSlice = dataSlice
  const r = await rpc<{ pubkey: string; account: { data: [string, string] } }[]>('getProgramAccounts', [program, cfg], 0, timeoutMs)
  return r.map((x) => ({ pubkey: x.pubkey, data: Buffer.from(x.account.data[0], 'base64') }))
}

/** Count matching accounts without downloading their data. */
export async function gpaCount(program: string, filters: Filter[]): Promise<number> {
  return (await gpa(program, filters, { offset: 0, length: 0 })).length
}

export async function tokenSupply(mint: string): Promise<bigint> {
  const r = await rpc<{ value: { amount: string } }>('getTokenSupply', [mint, { commitment: 'confirmed' }])
  return BigInt(r.value.amount)
}

/** Balance a given owner holds of a given mint (sum over its token accounts). */
export async function ownerBalance(owner: string, mint: string): Promise<{ amount: bigint; accounts: string[] }> {
  const r = await rpc<{ value: { pubkey: string; account: { data: { parsed: { info: { tokenAmount: { amount: string } } } } } }[] }>(
    'getTokenAccountsByOwner',
    [owner, { mint }, { encoding: 'jsonParsed', commitment: 'confirmed' }],
  )
  let amount = 0n
  for (const a of r.value) amount += BigInt(a.account.data.parsed.info.tokenAmount.amount)
  return { amount, accounts: r.value.map((a) => a.pubkey) }
}

/** Top-20 token accounts of a mint with their owners. Public RPCs often rate-limit this → callers must tolerate failure. */
export async function largestHolders(mint: string): Promise<{ account: string; owner: string; amount: bigint }[]> {
  const r = await rpc<{ value: { address: string; amount: string }[] }>('getTokenLargestAccounts', [mint, { commitment: 'confirmed' }])
  const accts = await rpc<{ value: ({ data: { parsed: { info: { owner: string } } } } | null)[] }>('getMultipleAccounts', [
    r.value.map((v) => v.address),
    { encoding: 'jsonParsed', commitment: 'confirmed' },
  ])
  return r.value.map((v, i) => ({ account: v.address, owner: accts.value[i]?.data?.parsed?.info?.owner ?? '', amount: BigInt(v.amount) }))
}

export async function currentSlot(): Promise<number> {
  return rpc<number>('getSlot', [{ commitment: 'confirmed' }])
}

// ── byte readers (little-endian) ──
export const pk = (d: Buffer, o: number) => bs58.encode(d.subarray(o, o + 32))
export const u8 = (d: Buffer, o: number) => d.readUInt8(o)
export const u16 = (d: Buffer, o: number) => d.readUInt16LE(o)
export const i32 = (d: Buffer, o: number) => d.readInt32LE(o)
export const u64 = (d: Buffer, o: number) => d.readBigUInt64LE(o)
export const u128 = (d: Buffer, o: number) => d.readBigUInt64LE(o) | (d.readBigUInt64LE(o + 8) << 64n)

/** a / b as a percentage, safe for huge bigints. */
export function pct(a: bigint, b: bigint): number {
  if (b <= 0n) return 0
  return Number((a * 1_000_000n) / b) / 10_000
}
