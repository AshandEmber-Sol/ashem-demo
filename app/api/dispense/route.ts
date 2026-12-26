import { NextRequest, NextResponse } from 'next/server'
import { PublicKey, SystemProgram, Transaction } from '@solana/web3.js'
import {
  getAssociatedTokenAddressSync,
  createAssociatedTokenAccountIdempotentInstruction,
  createTransferCheckedInstruction,
  TOKEN_2022_PROGRAM_ID,
  getAccount,
} from '@solana/spl-token'
import {
  connection, ASHEM_MINT, ASHEM_DECIMALS, getDispenser,
  DISPENSE_SOL_LAMPORTS, DISPENSE_ASHEM_UI, RATE_LIMIT_MS,
} from '@/lib/solana'
import { acquireCooldown, releaseCooldown, reserveSlot, releaseSlot, hasDurableCooldown } from '@/lib/cooldown'
import { verifyTurnstile } from '@/lib/turnstile'

export const runtime = 'nodejs'

// Per-IP window (defaults to the per-wallet window). Raises the cost of Sybil
// claims with fresh keypairs: each claim now also needs a fresh IP.
const IP_WINDOW_MS = Number(process.env.DISPENSE_IP_WINDOW_HOURS || RATE_LIMIT_MS / 3_600_000) * 3_600_000

// Global ceiling on successful claims per UTC day, across all wallets and IPs.
// Bounds the worst case (captcha farms, residential proxies) to a known daily
// outflow instead of "until the dispenser is empty".
const DAILY_CAP = Math.max(1, Number(process.env.DISPENSE_DAILY_CAP || 50))
const DAY_MS = 86_400_000

// On Vercel, x-real-ip / x-forwarded-for are set by the edge and can't be
// spoofed by the client. Missing header (local dev) collapses into one shared
// bucket, which is fail-closed rather than fail-open.
function clientIp(req: NextRequest): string {
  const real = req.headers.get('x-real-ip')?.trim()
  if (real) return real
  const fwd = (req.headers.get('x-forwarded-for') || '').split(',')[0].trim()
  return fwd || 'unknown'
}

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

function hours(ms: number) {
  return Math.max(1, Math.round(ms / 3_600_000))
}

export async function POST(req: NextRequest) {
  let recipient: PublicKey
  let turnstileToken: unknown
  try {
    const body = await req.json()
    recipient = new PublicKey(body.wallet)
    turnstileToken = body.turnstileToken
  } catch {
    return NextResponse.json({ error: 'invalid wallet' }, { status: 400 })
  }

  // This endpoint moves funds: without an atomic, cross-instance lock store we
  // refuse instead of degrading to the per-instance in-memory fallback.
  if (!hasDurableCooldown && process.env.NODE_ENV === 'production') {
    return NextResponse.json({ error: 'faucet temporarily unavailable' }, { status: 503 })
  }

  // Human check (Cloudflare Turnstile) before any lock is taken, so a failed
  // or missing captcha doesn't burn the wallet/IP slot. No-op until
  // TURNSTILE_SECRET_KEY is configured.
  const ipAddr = clientIp(req)
  const human = await verifyTurnstile(turnstileToken, ipAddr)
  if (!human.ok) {
    if (human.reason === 'unavailable') {
      return NextResponse.json({ error: 'human check unavailable — try again shortly' }, { status: 503 })
    }
    return NextResponse.json({ error: 'human check failed — please complete the challenge and retry' }, { status: 403 })
  }

  const walletKey = `dispense:wallet:${recipient.toBase58()}`
  const ipKey = `dispense:ip:${ipAddr}`
  const dayKey = `dispense:daily:${new Date().toISOString().slice(0, 10)}`
  const held: Array<() => Promise<void>> = []
  const releaseAll = async () => {
    await Promise.allSettled(held.map((release) => release()))
  }

  // Atomic locks (Redis SET NX) BEFORE any check or send: concurrent requests
  // for the same wallet/IP race on the lock and exactly one proceeds. This
  // replaces the old on-chain history read, which was non-atomic (TOCTOU) and
  // only looked at the 25 newest signatures (bypassable by flooding).
  try {
    const w = await acquireCooldown(walletKey, RATE_LIMIT_MS)
    if (!w.ok) {
      return NextResponse.json(
        { error: `already claimed — one claim per wallet every ${hours(RATE_LIMIT_MS)}h` },
        { status: 429 },
      )
    }
    held.push(() => releaseCooldown(walletKey))

    const ip = await acquireCooldown(ipKey, IP_WINDOW_MS)
    if (!ip.ok) {
      await releaseAll() // this wallet didn't claim — don't burn its slot
      return NextResponse.json(
        { error: `a claim was already made from this network — try again in ~${hours(ip.waitMs)}h` },
        { status: 429 },
      )
    }
    held.push(() => releaseCooldown(ipKey))

    // Taken last, so a wallet/IP rejection never consumes a daily slot.
    const day = await reserveSlot(dayKey, DAILY_CAP, 2 * DAY_MS)
    if (!day.ok) {
      await releaseAll() // nothing was claimed — free the wallet/IP slots too
      return NextResponse.json(
        { error: 'daily faucet limit reached — resets at 00:00 UTC' },
        { status: 429 },
      )
    }
    held.push(() => releaseSlot(dayKey))
  } catch (e: unknown) {
    await releaseAll()
    // Fail closed: if the lock store is down, nothing is sent.
    return NextResponse.json({ error: 'rate-limit check failed', detail: errMsg(e) }, { status: 503 })
  }

  let tx: Transaction
  let dispenser: ReturnType<typeof getDispenser>
  try {
    dispenser = getDispenser()
    const srcAta = getAssociatedTokenAddressSync(ASHEM_MINT, dispenser.publicKey, false, TOKEN_2022_PROGRAM_ID)
    const ashemRaw = BigInt(DISPENSE_ASHEM_UI) * 10n ** BigInt(ASHEM_DECIMALS)

    const solBal = await connection.getBalance(dispenser.publicKey)
    let ashemBal = 0n
    try { ashemBal = (await getAccount(connection, srcAta, 'confirmed', TOKEN_2022_PROGRAM_ID)).amount } catch {}
    if (solBal < DISPENSE_SOL_LAMPORTS + 5_000_000 || ashemBal < ashemRaw) {
      await releaseAll()
      return NextResponse.json({ error: 'test funds refilling — check back soon' }, { status: 503 })
    }

    const destAta = getAssociatedTokenAddressSync(ASHEM_MINT, recipient, false, TOKEN_2022_PROGRAM_ID)
    tx = new Transaction().add(
      SystemProgram.transfer({ fromPubkey: dispenser.publicKey, toPubkey: recipient, lamports: DISPENSE_SOL_LAMPORTS }),
      createAssociatedTokenAccountIdempotentInstruction(dispenser.publicKey, destAta, recipient, ASHEM_MINT, TOKEN_2022_PROGRAM_ID),
      createTransferCheckedInstruction(srcAta, ASHEM_MINT, destAta, dispenser.publicKey, ashemRaw, ASHEM_DECIMALS, [], TOKEN_2022_PROGRAM_ID),
    )
  } catch (e: unknown) {
    await releaseAll() // nothing was sent
    return NextResponse.json({ error: 'dispense failed', detail: errMsg(e) }, { status: 500 })
  }

  let sig: string
  try {
    sig = await connection.sendTransaction(tx, [dispenser])
  } catch (e: unknown) {
    await releaseAll() // send rejected (e.g. preflight) — no funds moved, allow retry
    return NextResponse.json({ error: 'dispense failed', detail: errMsg(e) }, { status: 500 })
  }

  const solscan = `https://solscan.io/tx/${sig}?cluster=devnet`
  try {
    const conf = await connection.confirmTransaction(sig, 'confirmed')
    if (conf.value.err) {
      await releaseAll() // landed but failed on-chain — no funds moved, allow retry
      return NextResponse.json(
        { error: 'dispense failed', detail: JSON.stringify(conf.value.err), signature: sig, solscan },
        { status: 500 },
      )
    }
  } catch {
    // The tx was broadcast and may still land. Keep the locks: releasing here
    // would let the same wallet/IP be paid twice.
    return NextResponse.json(
      { error: 'claim sent but not yet confirmed — check Solscan', signature: sig, solscan },
      { status: 504 },
    )
  }

  return NextResponse.json({
    ok: true, signature: sig,
    sol: DISPENSE_SOL_LAMPORTS / 1e9, ashem: DISPENSE_ASHEM_UI,
    solscan,
  })
}