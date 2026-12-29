import type { Metadata } from 'next'

// Scopes the devnet-demo title/description to /demo (the old root metadata).

export const metadata: Metadata = {
  title: 'Ash & Ember ($ASHEM) — Devnet Demo',
  description:
    'Practice demo of the $ASHEM mechanism on Solana devnet, with test tokens that have no value. The real $ASHEM token is live on Solana mainnet: see ashem.xyz.',
  alternates: { canonical: 'https://ashem.xyz/demo' },
}

export default function DemoLayout({ children }: { children: React.ReactNode }) {
  return children
}
