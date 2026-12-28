// The Hearth — Token Report preview image (1200×630), shown by X, Discord, Telegram… when a
// /report?mint=… link is pasted. Same data as the report, same rules: flags with words next to
// every color, no score, no verdict. CDN-cached so link previews don't re-run the checks.

import { ImageResponse } from 'next/og'
import { buildReport, type Flag, type FlagLevel, type ReportOk } from '@/lib/hearth/report'
import { ASHEM_MINT } from '@/lib/hearth/liquidity'

export const runtime = 'nodejs'
export const maxDuration = 30

const ADDR_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/
const TTL = 10 * 60_000
const cache = new Map<string, { ts: number; report: ReportOk | null }>()

const C = {
  bg: '#080807', panel: '#12110f', line: '#282522', text: '#f4f1ea', muted: '#8a8078', dim: '#6f675e', orange: '#ea580c',
}
const LEVEL: Record<FlagLevel, { color: string; label: string }> = {
  critical: { color: '#ef7d5c', label: 'can affect your tokens' },
  caution: { color: '#e0b84e', label: 'worth knowing' },
  info: { color: '#8fb3d9', label: 'context' },
  ok: { color: '#7fce93', label: 'checked' },
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)
const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`

async function getReport(mint: string): Promise<ReportOk | null> {
  const hit = cache.get(mint)
  if (hit && Date.now() - hit.ts < TTL) return hit.report
  const r = await buildReport(mint).catch(() => null)
  const report = r && r.found ? r : null
  if (report) {
    cache.set(mint, { ts: Date.now(), report })
    if (cache.size > 300) cache.delete(cache.keys().next().value as string)
  }
  return report
}

async function mascot(origin: string): Promise<string | null> {
  try {
    const r = await fetch(`${origin}/mascot-round.png`, { signal: AbortSignal.timeout(3000) })
    if (!r.ok) return null
    return `data:image/png;base64,${Buffer.from(await r.arrayBuffer()).toString('base64')}`
  } catch {
    return null
  }
}

function Dot({ color, size = 14 }: { color: string; size?: number }) {
  return <div style={{ width: size, height: size, borderRadius: size, background: color, flexShrink: 0 }} />
}

function Header({ logo }: { logo: string | null }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
        {logo ? <img src={logo} width={44} height={44} style={{ borderRadius: 44 }} alt="" /> : <Dot color={C.orange} size={18} />}
        <div style={{ display: 'flex', fontSize: 24, color: C.text, fontWeight: 600 }}>Ash &amp; Ember</div>
        <div style={{ display: 'flex', fontSize: 20, color: C.dim, letterSpacing: 4 }}>THE HEARTH · TOKEN REPORT</div>
      </div>
    </div>
  )
}

function Footer() {
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 20, color: C.dim, borderTop: `1px solid ${C.line}`, paddingTop: 22 }}>
      <div style={{ display: 'flex', color: C.muted }}>ashem.xyz/report</div>
      <div style={{ display: 'flex' }}>Read on-chain · no score · not financial advice</div>
    </div>
  )
}

function ReportCard({ r, logo }: { r: ReportOk; logo: string | null }) {
  const title = clip(r.name || 'Unnamed token', 34)
  const shown: Flag[] = r.flags.filter((f) => f.level !== 'ok').slice(0, 4)
  if (shown.length < 4) shown.push(...r.flags.filter((f) => f.level === 'ok').slice(0, 4 - shown.length))
  return (
    <div style={{ display: 'flex', flexDirection: 'column', width: '100%', height: '100%', background: C.bg, padding: '48px 60px', justifyContent: 'space-between' }}>
      <Header logo={logo} />

      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 18 }}>
          <div style={{ display: 'flex', fontSize: 60, fontWeight: 700, color: C.text }}>{title}</div>
          {r.symbol && <div style={{ display: 'flex', fontSize: 34, color: C.muted }}>{clip(r.symbol, 12)}</div>}
        </div>
        <div style={{ display: 'flex', fontSize: 22, color: r.isAshem ? C.orange : C.dim, letterSpacing: 2 }}>
          {r.isAshem ? 'OFFICIAL $ASHEM MINT' : `MINT ${short(r.mint)}`}
        </div>
      </div>

      <div style={{ display: 'flex', gap: 16 }}>
        {(['critical', 'caution', 'info', 'ok'] as FlagLevel[]).map((l) => (
          <div key={l} style={{ display: 'flex', flexDirection: 'column', flex: 1, gap: 6, padding: '16px 20px', background: C.panel, border: `1px solid ${C.line}`, borderRadius: 16 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              <Dot color={LEVEL[l].color} />
              <div style={{ display: 'flex', fontSize: 42, fontWeight: 700, color: C.text }}>{r.counts[l]}</div>
            </div>
            <div style={{ display: 'flex', fontSize: 19, color: C.muted }}>{LEVEL[l].label}</div>
          </div>
        ))}
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {shown.map((f, i) => (
          <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 14, fontSize: 25, color: '#d8cfc4' }}>
            <Dot color={LEVEL[f.level].color} size={12} />
            <div style={{ display: 'flex' }}>{clip(f.title, 70)}</div>
          </div>
        ))}
      </div>

      <Footer />
    </div>
  )
}

function GenericCard({ logo }: { logo: string | null }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', width: '100%', height: '100%', background: C.bg, padding: '48px 60px', justifyContent: 'space-between' }}>
      <Header logo={logo} />
      <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
        <div style={{ display: 'flex', fontSize: 64, fontWeight: 700, color: C.text }}>Check any Solana token.</div>
        <div style={{ display: 'flex', fontSize: 30, color: C.muted, lineHeight: 1.4 }}>
          Who can still change it, how deep its liquidity is and whether that liquidity can be pulled — read on-chain, in plain language.
        </div>
      </div>
      <Footer />
    </div>
  )
}

export async function GET(req: Request) {
  const url = new URL(req.url)
  const param = (url.searchParams.get('mint') || '').trim()
  const mint = param || ASHEM_MINT
  const [report, logo] = await Promise.all([ADDR_RE.test(mint) ? getReport(mint) : Promise.resolve(null), mascot(url.origin)])

  return new ImageResponse(report ? <ReportCard r={report} logo={logo} /> : <GenericCard logo={logo} />, {
    width: 1200,
    height: 630,
    headers: {
      // A good report is cached at the edge for 15 min; a failed lookup only briefly, so it retries.
      'Cache-Control': report ? 'public, max-age=0, s-maxage=900, stale-while-revalidate=86400' : 'public, max-age=0, s-maxage=60',
    },
  })
}
