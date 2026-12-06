/**
 * providerBalance.ts — PURE. The balance a provider configured in OpenCode (DeepSeek) still has, as
 * `GET /api/opencode/balance` answers it, in words for the Usage card and the session meter. The
 * server's error CODES become sentences here; a provider with no figure says why, never "0".
 */
export interface BalanceAmount { currency: string; total: number; granted: number; toppedUp: number }
export interface ProviderBalance {
  provider: string
  label: string
  available?: boolean
  amounts: BalanceAmount[]
  at: number
  error?: 'unauthorized' | 'unreachable' | 'bad_reply' | 'no_key' | 'key_unavailable'
}

export const BALANCE_POLL_MS = 60_000

const ERR = {
  unauthorized: { pt: 'A chave foi recusada pelo provedor — confira-a em Configurações → OpenCode.', en: 'The provider refused the key — check it in Settings → OpenCode.' },
  unreachable: { pt: 'Não foi possível consultar o saldo agora.', en: "Couldn't read the balance right now." },
  bad_reply: { pt: 'O provedor respondeu num formato inesperado.', en: 'The provider answered in an unexpected format.' },
  no_key: { pt: 'Este provedor não tem chave de API no OpenCode.', en: 'This provider has no API key in OpenCode.' },
  key_unavailable: { pt: 'A chave guardada no agentistics não pôde ser aberta agora (o cofre está trancado?).', en: "The key stored in agentistics couldn't be opened right now (is the vault locked?)." },
} as const

export function fmtMoney(amount: number, currency: string, pt: boolean): string {
  try {
    return new Intl.NumberFormat(pt ? 'pt-BR' : 'en-US', { style: 'currency', currency }).format(amount)
  } catch { return `${amount.toFixed(2)} ${currency}` }
}

export interface BalanceView {
  provider: string
  label: string
  /** "US$ 110,00" — or null when there is no figure. */
  amount: string | null
  /** "10,00 bônus + 100,00 recarga" / the reason in words. */
  detail: string
  /** The provider says it cannot serve requests (out of credit). */
  empty: boolean
}

export function balanceView(b: ProviderBalance, pt: boolean): BalanceView {
  if (b.error || b.amounts.length === 0) {
    const why = b.error ? ERR[b.error][pt ? 'pt' : 'en'] : (pt ? 'O provedor não informou saldo.' : 'The provider reported no balance.')
    return { provider: b.provider, label: b.label, amount: null, detail: why, empty: false }
  }
  const amount = b.amounts.map(a => fmtMoney(a.total, a.currency, pt)).join(' · ')
  const parts = b.amounts.flatMap(a => [
    ...(a.toppedUp > 0 ? [`${fmtMoney(a.toppedUp, a.currency, pt)} ${pt ? 'de recarga' : 'topped up'}`] : []),
    ...(a.granted > 0 ? [`${fmtMoney(a.granted, a.currency, pt)} ${pt ? 'de bônus' : 'granted'}`] : []),
  ])
  const empty = b.available === false || b.amounts.every(a => a.total <= 0)
  const detail = empty
    ? (pt ? 'Sem saldo — recarregue no site do provedor para continuar usando.' : 'No balance — top up on the provider\'s site to keep using it.')
    : parts.join(' + ') || (pt ? 'Saldo disponível' : 'Available balance')
  return { provider: b.provider, label: b.label, amount, detail, empty }
}

/** The balance of the provider an OpenCode session's model runs on (`deepseek/…` → DeepSeek), or null. */
export function sessionBalance(rows: readonly ProviderBalance[], model: string | undefined): ProviderBalance | null {
  const i = model ? model.indexOf('/') : -1
  if (!model || i <= 0) return null
  const provider = model.slice(0, i)
  return rows.find(r => r.provider === provider) ?? null
}

/** Reads the reply body; anything else is an empty list. */
export function balancesFrom(body: unknown): ProviderBalance[] {
  const list = body && typeof body === 'object' ? (body as { balances?: unknown }).balances : null
  return Array.isArray(list) ? list.filter((b): b is ProviderBalance => !!b && typeof b === 'object' && typeof (b as ProviderBalance).provider === 'string' && Array.isArray((b as ProviderBalance).amounts)) : []
}
