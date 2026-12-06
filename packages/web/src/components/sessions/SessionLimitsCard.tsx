/**
 * The session panel's "Usage limits" body — the plan-usage list plus the switch right where the
 * limits are (CONTA.LIMITES). ONE component for both homes: the phone drawer's section and the
 * desktop side panel's Metrics tab, so the two can never disagree about what the card holds.
 *
 * OPENCODE.PROVEDOR-COMO-CONTA: an OpenCode session running on a provider that publishes a balance
 * (DeepSeek) also shows what that provider still has, refreshed every minute while it is used.
 */
import { usePlanLimits } from '../../lib/planLimits'
import { PlanUsageSummary } from '../PlanLimitMeter'
import { AccountSwitchInline } from './AccountSwitch'
import { useFleet } from '../../lib/fleet'
import { useProviderBalances } from '../../hooks/useProviderBalances'
import { balanceView, sessionBalance } from '../../lib/providerBalance'

export function SessionLimitsCard({ sessionId, lang, onSwitched, onOpenAll }: {
  sessionId: string
  lang: 'pt' | 'en'
  onSwitched: (newId: string) => void
  /** Opens the full "Plan usage" modal. */
  onOpenAll: () => void
}) {
  const plan = usePlanLimits()
  const { fleet } = useFleet(lang)
  const row = fleet.sessions.find(r => r.id === sessionId || r.conversationId === sessionId)
  const isOpencode = row?.harness === 'opencode'
  const balances = useProviderBalances(isOpencode, row?.model)
  const bal = isOpencode ? sessionBalance(balances, row?.model) : null
  const v = bal ? balanceView(bal, lang === 'pt') : null
  return (
    <AccountSwitchInline sessionId={sessionId} lang={lang} onSwitched={onSwitched}>
      {v && (
        <div data-session-balance={v.provider} style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto', gap: '0 10px', padding: '6px 2px 8px', fontSize: 12.5 }}>
          <div style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
            <div style={{ fontWeight: 600 }}>{lang === 'pt' ? `Saldo ${v.label}` : `${v.label} balance`}</div>
            <div style={{ fontSize: 11.5, color: v.empty ? 'var(--accent-red)' : 'var(--text-secondary)' }}>{v.detail}</div>
          </div>
          <div style={{ fontVariantNumeric: 'tabular-nums', textAlign: 'right', fontWeight: 600 }}>{v.amount ?? '—'}</div>
        </div>
      )}
      <button
        type="button"
        onClick={onOpenAll}
        aria-label={lang === 'pt' ? 'Ver todos os limites' : 'See every limit'}
        style={{ all: 'unset', boxSizing: 'border-box', display: 'block', width: '100%', cursor: 'pointer' }}
      >
        <PlanUsageSummary limits={plan.limits} registered={plan.registered} accountLabels={plan.accountLabels} now={plan.now} lang={lang} embedded />
      </button>
    </AccountSwitchInline>
  )
}
