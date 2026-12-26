// Token-2022 Inspector — pure classification of a mint's authorities and extensions.
// Input = the RPC's `jsonParsed` mint info (+ current epoch). No network calls here.
// Levels: off (revoked / not present) · limited (live, can't touch balances) ·
//         critical (live, can create, freeze, move or block tokens) · info (no power over balances).

export type Level = 'critical' | 'limited' | 'info' | 'off'

export interface Power {
  key: string
  label: string
  level: Level
  authority?: string | null
  detail: string
}

export interface FeeInfo {
  bps: number
  maxFee: string | null // null = no cap (u64::MAX)
  withheldInMint: string
  scheduled?: { bps: number; maxFee: string | null; epoch: number; etaDays: number; increase: boolean }
}

export interface MetaplexMeta {
  address: string
  name: string
  symbol: string
  updateAuthority: string
  isMutable: boolean
}

export interface EpochInfo {
  epoch: number
  slotIndex: number
  slotsInEpoch: number
}

interface Ext {
  extension: string
  state?: Record<string, unknown>
}

export interface ParsedMint {
  decimals: number
  supply: string
  mintAuthority: string | null
  freezeAuthority: string | null
  extensions?: Ext[]
}

const U64_MAX = '18446744073709551615'
const EPOCH_DAYS = (432_000 * 0.4) / 86_400 // ≈ 2 days per epoch on mainnet

const str = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null)

/** Extensions that carry no power and aren't worth a row (account-level markers etc.). */
const SILENT = new Set(['immutableOwner', 'memoTransfer', 'cpiGuard', 'transferFeeAmount', 'transferHookAccount', 'nonTransferableAccount', 'pausableAccount'])

export function classify(
  info: ParsedMint,
  program: 'token-2022' | 'spl-token',
  epoch: EpochInfo | null,
  metaplex: MetaplexMeta | null,
): { powers: Power[]; fee: FeeInfo | null; unrecognized: string[]; name: string | null; symbol: string | null } {
  const powers: Power[] = []
  const unrecognized: string[] = []
  let fee: FeeInfo | null = null
  let name: string | null = null
  let symbol: string | null = null
  let hasTokenMetadata = false

  powers.push(
    info.mintAuthority
      ? { key: 'mint', label: 'Mint authority', level: 'critical', authority: info.mintAuthority, detail: 'Can create new tokens at any time, diluting every holder.' }
      : { key: 'mint', label: 'Mint authority', level: 'off', detail: 'Revoked. The supply can never grow.' },
  )
  powers.push(
    info.freezeAuthority
      ? { key: 'freeze', label: 'Freeze authority', level: 'critical', authority: info.freezeAuthority, detail: 'Can freeze any wallet’s tokens so they can’t be moved or sold.' }
      : { key: 'freeze', label: 'Freeze authority', level: 'off', detail: 'Revoked. Nobody can freeze your tokens.' },
  )

  for (const e of info.extensions ?? []) {
    const s = e.state ?? {}
    switch (e.extension) {
      case 'transferFeeConfig': {
        const older = s.olderTransferFee as { epoch: number; maximumFee: number | string; transferFeeBasisPoints: number }
        const newer = s.newerTransferFee as typeof older
        const cur = epoch && epoch.epoch < newer.epoch ? older : newer
        const cap = (v: number | string) => (String(v) === U64_MAX || Number(v) >= 1.8e19 ? null : String(v))
        fee = { bps: cur.transferFeeBasisPoints, maxFee: cap(cur.maximumFee), withheldInMint: String(s.withheldAmount ?? '0') }
        if (epoch && newer.epoch > epoch.epoch && (newer.transferFeeBasisPoints !== older.transferFeeBasisPoints || String(newer.maximumFee) !== String(older.maximumFee))) {
          const left = newer.epoch - epoch.epoch - epoch.slotIndex / Math.max(1, epoch.slotsInEpoch)
          fee.scheduled = {
            bps: newer.transferFeeBasisPoints,
            maxFee: cap(newer.maximumFee),
            epoch: newer.epoch,
            etaDays: Math.max(0, Math.round(left * EPOCH_DAYS * 10) / 10),
            increase: newer.transferFeeBasisPoints > older.transferFeeBasisPoints,
          }
        }
        const cfgAuth = str(s.transferFeeConfigAuthority)
        const wdAuth = str(s.withdrawWithheldAuthority)
        powers.push(
          cfgAuth
            ? {
                key: 'fee-config', label: 'Transfer-fee config authority', level: fee.scheduled?.increase ? 'critical' : 'limited', authority: cfgAuth,
                detail: fee.scheduled?.increase
                  ? 'Has already scheduled a higher fee (see below). Changes apply ~2 epochs after they are set.'
                  : 'Can change the transfer fee. A change only applies ~2 epochs later and is visible on-chain before it does.',
              }
            : { key: 'fee-config', label: 'Transfer-fee config authority', level: 'off', detail: 'Revoked. The fee is fixed forever.' },
        )
        powers.push(
          wdAuth
            ? { key: 'withdraw-withheld', label: 'Withdraw-withheld authority', level: 'limited', authority: wdAuth, detail: 'Collects the fees withheld on transfers. Can’t touch anyone’s balance.' }
            : { key: 'withdraw-withheld', label: 'Withdraw-withheld authority', level: 'off', detail: 'Revoked. Withheld fees can no longer be collected.' },
        )
        break
      }
      case 'permanentDelegate': {
        const d = str(s.delegate)
        powers.push(
          d
            ? { key: 'permanent-delegate', label: 'Permanent delegate', level: 'critical', authority: d, detail: 'Can transfer or burn tokens from any wallet, without the holder’s permission.' }
            : { key: 'permanent-delegate', label: 'Permanent delegate', level: 'off', detail: 'Not set.' },
        )
        break
      }
      case 'pausableConfig': {
        const a = str(s.authority)
        const paused = s.paused === true
        powers.push(
          a || paused
            ? { key: 'pausable', label: 'Pause authority', level: 'critical', authority: a, detail: paused ? 'Transfers are PAUSED right now.' : 'Can pause all transfers of the token.' }
            : { key: 'pausable', label: 'Pause authority', level: 'off', detail: 'Revoked. Transfers can’t be paused.' },
        )
        break
      }
      case 'defaultAccountState': {
        const frozen = s.accountState === 'frozen'
        powers.push({
          key: 'default-state', label: 'Default account state', level: frozen ? 'critical' : 'info',
          detail: frozen ? 'New token accounts start frozen: someone must unfreeze yours before you can move tokens.' : 'New token accounts start unfrozen (normal).',
        })
        break
      }
      case 'transferHook': {
        const prog = str(s.programId)
        const a = str(s.authority)
        if (prog) powers.push({ key: 'transfer-hook', label: 'Transfer hook', level: 'critical', authority: prog, detail: 'Every transfer runs this custom program, which can block transfers (for example, selling).' })
        else if (a) powers.push({ key: 'transfer-hook', label: 'Transfer hook authority', level: 'limited', authority: a, detail: 'No hook program today, but this authority can add one later.' })
        else powers.push({ key: 'transfer-hook', label: 'Transfer hook', level: 'off', detail: 'No hook program, and nobody can add one.' })
        break
      }
      case 'mintCloseAuthority': {
        const a = str(s.closeAuthority)
        powers.push(
          a
            ? { key: 'close', label: 'Mint close authority', level: 'limited', authority: a, detail: 'Can close the mint account once the supply is 0.' }
            : { key: 'close', label: 'Mint close authority', level: 'off', detail: 'Not set.' },
        )
        break
      }
      case 'interestBearingConfig':
      case 'scaledUiAmountConfig': {
        const a = str(s.rateAuthority) ?? str(s.authority)
        const label = e.extension === 'interestBearingConfig' ? 'Interest-rate authority' : 'Display-multiplier authority'
        powers.push(
          a
            ? { key: e.extension, label, level: 'limited', authority: a, detail: 'Can change how balances are displayed in wallets. The real token amount doesn’t change.' }
            : { key: e.extension, label, level: 'off', detail: 'Revoked. The display rule is fixed.' },
        )
        break
      }
      case 'confidentialTransferMint': {
        const a = str(s.authority)
        const auditor = str(s.auditorElgamalPubkey)
        powers.push({
          key: 'confidential', label: 'Confidential transfers', level: a || auditor ? 'limited' : 'info', authority: a,
          detail: `Transfers can hide amounts.${auditor ? ' An auditor key can see them.' : ''}${a ? ' This authority can change the settings.' : ''}`,
        })
        break
      }
      case 'confidentialTransferFeeConfig':
      case 'confidentialMintBurn':
        powers.push({ key: e.extension, label: 'Confidential fee / mint settings', level: 'info', detail: 'Supporting settings for confidential transfers.' })
        break
      case 'nonTransferable':
        powers.push({ key: 'non-transferable', label: 'Non-transferable', level: 'info', detail: 'Tokens can’t be transferred at all (soulbound).' })
        break
      case 'metadataPointer': {
        const a = str(s.authority)
        powers.push(
          a
            ? { key: 'metadata-pointer', label: 'Metadata pointer authority', level: 'limited', authority: a, detail: 'Can point the token to different metadata (name, symbol, image).' }
            : { key: 'metadata-pointer', label: 'Metadata pointer authority', level: 'off', detail: 'Revoked. The metadata location is fixed.' },
        )
        break
      }
      case 'tokenMetadata': {
        hasTokenMetadata = true
        name = str(s.name)
        symbol = str(s.symbol)
        const a = str(s.updateAuthority)
        powers.push(
          a
            ? { key: 'metadata', label: 'Metadata update authority', level: 'limited', authority: a, detail: 'Can change the token’s name, symbol or image.' }
            : { key: 'metadata', label: 'Metadata update authority', level: 'off', detail: 'Revoked. Name, symbol and image are permanent.' },
        )
        break
      }
      case 'groupPointer':
      case 'groupMemberPointer':
      case 'tokenGroup':
      case 'tokenGroupMember':
        if (!powers.some((p) => p.key === 'group')) powers.push({ key: 'group', label: 'Group / collection info', level: 'info', detail: 'Collection or grouping data. No power over balances.' })
        break
      default:
        if (!SILENT.has(e.extension)) unrecognized.push(e.extension)
    }
  }

  // Classic tokens (and some Token-2022 ones) keep metadata in Metaplex instead of the mint.
  if (!hasTokenMetadata && metaplex) {
    name = metaplex.name || name
    symbol = metaplex.symbol || symbol
    powers.push(
      metaplex.isMutable
        ? { key: 'metadata', label: 'Metadata update authority (Metaplex)', level: 'limited', authority: metaplex.updateAuthority, detail: 'Can change the token’s name, symbol or image.' }
        : { key: 'metadata', label: 'Metadata update authority (Metaplex)', level: 'off', detail: 'Metadata is immutable. Name, symbol and image are permanent.' },
    )
  }

  const order: Record<Level, number> = { critical: 0, limited: 1, info: 2, off: 3 }
  powers.sort((a, b) => order[a.level] - order[b.level])
  void program
  return { powers, fee, unrecognized, name, symbol }
}
