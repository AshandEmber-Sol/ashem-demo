import type { Metadata } from 'next'
import TokenReport from '@/components/hearth/TokenReport'

export const metadata: Metadata = {
  title: 'Token Report — The Hearth · $ASHEM',
  description:
    'One report for any Solana token: who can still change it, how deep its liquidity is and whether that liquidity can be pulled — read on-chain, in plain language.',
}

type Props = { searchParams: Promise<{ mint?: string | string[] }> }

export default async function Page({ searchParams }: Props) {
  const { mint } = await searchParams
  return <TokenReport initialMint={typeof mint === 'string' ? mint.trim() : ''} />
}
