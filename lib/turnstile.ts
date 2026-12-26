// Cloudflare Turnstile server-side verification.
// Docs: https://developers.cloudflare.com/turnstile/get-started/server-side-validation/
//
// Enforced only when TURNSTILE_SECRET_KEY is set, so the faucet keeps working
// until the keys are configured. Once set, every claim needs a valid token.

const SITEVERIFY = 'https://challenges.cloudflare.com/turnstile/v0/siteverify'

// Must match the `action` the widget is rendered with (components/ClaimButton.tsx).
export const TURNSTILE_ACTION = 'claim'

export const turnstileEnabled = () => Boolean(process.env.TURNSTILE_SECRET_KEY)

export type TurnstileResult =
  | { ok: true }
  | { ok: false; reason: 'missing-token' | 'invalid-token' | 'unavailable'; detail?: string }

export async function verifyTurnstile(token: unknown, remoteIp?: string): Promise<TurnstileResult> {
  const secret = process.env.TURNSTILE_SECRET_KEY
  if (!secret) return { ok: true }
  // Tokens are at most 2048 chars; anything else is not a real token.
  if (typeof token !== 'string' || token.length === 0 || token.length > 2048) {
    return { ok: false, reason: 'missing-token' }
  }

  const form = new URLSearchParams({ secret, response: token })
  if (remoteIp && remoteIp !== 'unknown') form.set('remoteip', remoteIp)

  let data: { success?: boolean; action?: string; 'error-codes'?: string[] }
  try {
    const res = await fetch(SITEVERIFY, {
      method: 'POST',
      body: form,
      signal: AbortSignal.timeout(5_000),
    })
    // siteverify answers 400 with a JSON body explaining the error; read it.
    data = await res.json().catch(() => ({}))
    if (!res.ok && !data['error-codes']) {
      return { ok: false, reason: 'unavailable', detail: `siteverify HTTP ${res.status}` }
    }
  } catch (e: unknown) {
    // Fail closed: if Cloudflare can't be reached, no claim goes through.
    return { ok: false, reason: 'unavailable', detail: e instanceof Error ? e.message : String(e) }
  }

  if (!data.success) {
    const codes = data['error-codes'] || []
    // A bad/missing secret is our misconfiguration, not the user's fault.
    const misconfigured = codes.some((c) => c.includes('secret'))
    return { ok: false, reason: misconfigured ? 'unavailable' : 'invalid-token', detail: codes.join(',') }
  }
  // Real keys echo the widget's action. Cloudflare's dummy test secrets
  // (1x/2x/3x0000…, used on Preview) report action "test" instead.
  const isTestSecret = /^[123]x0{20,}/.test(secret)
  const actionOk = isTestSecret
    ? data.action === undefined || data.action === TURNSTILE_ACTION || data.action === 'test'
    : data.action === TURNSTILE_ACTION
  if (!actionOk) {
    return { ok: false, reason: 'invalid-token', detail: `unexpected action ${data.action}` }
  }
  return { ok: true }
}
