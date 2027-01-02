/**
 * Nay's "Limites" tab — every plan this machine knows: the ones whose harness reported its windows
 * (each window's % used, when it renews — absolute and "in X min" — the last update and the
 * source), and the ones registered in Settings → Billing that have reported nothing yet (named,
 * with NO meters: nothing observed is not nothing used). Same meter as the composer circle and the
 * new-session cards (`PlanLimitMeter.tsx`).
 */
import { useNavigate } from 'react-router-dom'
import { usePlanAgentUse } from '../../lib/usePlanAgentUse'
import { subscriptionRows, usePlanLimits } from '../../lib/planLimits'
import { AgentisticsLoader } from '../AgentisticsLoader'
import { PlanUsageCard } from '../PlanLimitMeter'
import { useApiUsage } from '../../lib/apiUsage'
import { accountsSectionTitle, ApiUsageSection, SectionTitle } from '../ApiUsageSection'
import { RecordCardAction } from '../../pages/settings/primitives'

export function NayLimitsTab({ lang, isMobile, onNavigate, embedded = false, manageAgentUse = false }: { manageAgentUse?: boolean; lang: 'pt' | 'en'; isMobile: boolean; onNavigate?: () => void; embedded?: boolean }) {
  const pt = lang === 'pt'
  const navigate = useNavigate()
  const { limits, registered, accountLabels, now } = usePlanLimits()
  const agentUse = usePlanAgentUse(manageAgentUse, lang)
  const rows = subscriptionRows(limits, registered, accountLabels, agentUse.accounts)
  const apis = useApiUsage().items
  const sectioned = !!apis && apis.length > 0
  return (
    <div data-nay-limits style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: embedded ? 0 : isMobile ? '8px 10px' : '10px 12px', display: 'flex', flexDirection: 'column', gap: 8 }}>
      {limits === null ? (
        <AgentisticsLoader size={14} />
      ) : rows.length === 0 ? (
        <p style={{ margin: 0, fontSize: 12, color: 'var(--text-tertiary)', lineHeight: 1.5 }}>
          {pt
            ? 'Nenhum limite de plano observado ainda. O Claude Code informa os limites nas sessões abertas pela web; o Codex, em toda sessão.'
            : 'No plan limits observed yet. Claude Code reports them in sessions started from the web; Codex in every session.'}
        </p>
      ) : (<>
        {sectioned && <SectionTitle>{accountsSectionTitle(lang)}</SectionTitle>}
        {rows.map(r => r.limits
          ? <PlanUsageCard key={`${r.harness}:${r.limits.account}`} limits={r.limits} accountLabel={r.accountLabel} agentUse={agentUse(r.harness, r.account)} isMobile={isMobile} now={now} lang={lang} />
          : <PlanUsageCard key={`${r.harness}:${r.account ?? r.plan}`} limits={null} accountLabel={r.accountLabel} agentUse={agentUse(r.harness, r.account)} isMobile={isMobile} pending={{ harness: r.harness, plan: r.plan ?? '' }} now={now} lang={lang} />)}
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', fontSize: 11.5, color: 'var(--text-tertiary)', padding: '2px 0 0' }}>
          <RecordCardAction inline label={pt ? 'Gerenciar planos' : 'Manage plans'} onClick={() => { onNavigate?.(); navigate('/usage/accounts#contas') }}>{pt ? 'Gerenciar planos' : 'Manage plans'}</RecordCardAction>
        </div>
      </>)}
      <ApiUsageSection items={apis} now={now} lang={lang} />
      {limits !== null && (
        <p data-nay-limits-opencode style={{ margin: 0, fontSize: 11.5, color: 'var(--text-tertiary)', lineHeight: 1.5 }}>
          {pt
            ? 'OpenCode: sem cota de plano — cada modelo cobra do próprio provedor (ou é gratuito), então não há janela para medir.'
            : 'OpenCode: no plan quota — each model bills its own provider (or is free), so there is no window to measure.'}
        </p>
      )}
    </div>
  )
}
