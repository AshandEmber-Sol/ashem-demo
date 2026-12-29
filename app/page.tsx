import type { Metadata } from 'next'
import TokenProof from '@/components/landing/TokenProof'
import { getTokenSupply, getMintInfo } from '@/lib/ashem/solana'
import { MINT, INITIAL_SUPPLY, LINKS, discordInvite, solscanToken } from '@/lib/ashem/config'

// New home = the mainnet landing. The devnet demo now lives at /demo.

export const metadata: Metadata = {
  title: 'Ash & Ember ($ASHEM) — live on Solana mainnet, verifiable on-chain',
  description:
    `$ASHEM is a Token-2022 memecoin live on Solana mainnet since July 2026. Mint: ${MINT}. Supply, fee, authorities and every burn can be checked on-chain.`,
  alternates: { canonical: 'https://ashem.xyz/' },
}

// Server-render the live on-chain supply into the HTML so crawlers and social cards see
// the real, post-burn numbers instead of a placeholder. Revalidate every 30s to keep it
// fresh while throttling the RPC read — same budget idea as the /api/mainnet-state cache.
export const revalidate = 30

async function getInitialState() {
  try {
    const [supply, mint] = await Promise.all([getTokenSupply(MINT), getMintInfo(MINT)])
    return {
      supply: supply.ui,
      burned: INITIAL_SUPPLY - supply.ui,
      mintAuthority: mint.mintAuthority,
      freezeAuthority: mint.freezeAuthority,
      feeAuthority: mint.transferFee?.transferFeeConfigAuthority ?? null,
      ts: Date.now(),
    }
  } catch {
    return null
  }
}

// Machine-readable identity for search engines and AI assistants.
const structuredData = () => ({
  '@context': 'https://schema.org',
  '@type': 'Organization',
  name: 'Ash & Ember',
  alternateName: '$ASHEM',
  url: LINKS.website,
  logo: `${LINKS.website}/mascot-round.png`,
  description: `Ash & Ember ($ASHEM) is a Token-2022 memecoin live on Solana mainnet since 2026-07-26. Mint address: ${MINT}.`,
  sameAs: [LINKS.x, LINKS.reddit, LINKS.github, discordInvite(), solscanToken()],
})

export default async function Page() {
  const initial = await getInitialState()
  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(structuredData()).replace(/</g, '\\u003c') }}
      />
      <TokenProof initial={initial} />
    </>
  )
}