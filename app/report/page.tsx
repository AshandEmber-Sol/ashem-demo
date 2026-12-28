import type { Metadata } from 'next'
import TokenReport from '@/components/hearth/TokenReport'

type Props = { searchParams: Promise<{ mint?: string | string[] }> }

const ADDR_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/
const TITLE = 'Token Report — The Hearth · $ASHEM'
const DESCRIPTION =
  'One report for any Solana token: who can still change it, how deep its liquidity is and whether that liquidity can be pulled — read on-chain, in plain language.'

// Absolute URLs for link previews: production → ashem.xyz, previews → their own deployment.
const BASE =
  process.env.VERCEL_ENV === 'production'
    ? 'https://ashem.xyz'
    : process.env.VERCEL_URL
      ? `https://${process.env.VERCEL_URL}`
      : 'http://localhost:3000'

const mintOf = (m: string | string[] | undefined) => {
  const v = typeof m === 'string' ? m.trim() : ''
  return ADDR_RE.test(v) ? v : ''
}

export async function generateMetadata({ searchParams }: Props): Promise<Metadata> {
  const mint = mintOf((await searchParams).mint)
  const q = mint ? `?mint=${mint}` : ''
  const image = { url: `/api/og/report${q}`, width: 1200, height: 630, alt: 'Token Report: authority, liquidity and lock flags' }
  return {
    metadataBase: new URL(BASE),
    title: TITLE,
    description: DESCRIPTION,
    alternates: { canonical: `/report${q}` },
    openGraph: { type: 'website', siteName: 'Ash & Ember · $ASHEM', title: TITLE, description: DESCRIPTION, url: `/report${q}`, images: [image] },
    twitter: { card: 'summary_large_image', site: '@ashembersol', title: TITLE, description: DESCRIPTION, images: [image] },
  }
}

export default async function Page({ searchParams }: Props) {
  const { mint } = await searchParams
  return <TokenReport initialMint={typeof mint === 'string' ? mint.trim() : ''} />
}
