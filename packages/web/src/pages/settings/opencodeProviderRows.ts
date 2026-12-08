/**
 * opencodeProviderRows.ts — PURE. Each provider configured for OpenCode is an account in Usage →
 * Accounts. The list is the SAME union the new-session picker offers (`auth.json` plus the providers
 * connected in agentistics) and the figure is the provider's own balance; a provider that reports
 * none says so in words, never with a zero.
 */
import type { OpencodeConnected } from '../../lib/opencodeAccounts'
import { balanceView, type BalanceView, type ProviderBalance } from '../../lib/providerBalance'

export interface OpencodeProviderRow {
  id: string
  label: string
  /** The provider's balance in words; null when nothing reports one for it. */
  balance: BalanceView | null
  /** The server could not check whether OpenCode is installed. */
  installUnverified?: true
  /** The balances have not answered yet: nothing to say about this one either way. */
  waiting?: true
}

/**
 * OpenCode's own account row already stands for OpenCode's own product — Go, else Zen — with its plan
 * and agent switch, so that provider is not listed a second time. With no such row, every one is.
 */
export function opencodeProviderRows(
  connected: readonly OpencodeConnected[], balances: readonly ProviderBalance[] | null, pt: boolean, hasAccountRow: boolean,
): OpencodeProviderRow[] {
  const own = !hasAccountRow ? undefined : ['opencode-go', 'opencode'].find(id => connected.some(c => c.id === id))
  return connected.filter(c => c.id !== own).map(c => {
    const b = balances?.find(x => x.provider === c.id)
    return { id: c.id, label: c.label || c.id, balance: b ? balanceView(b, pt) : null, ...(balances === null ? { waiting: true as const } : {}) }
  })
}
