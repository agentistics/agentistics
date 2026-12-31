import { useState } from 'react'
import type { SessionMeta, SurfaceHarnessId } from '@agentistics/core'
import { useOutletContext } from 'react-router-dom'
import type { AppContext } from '../../lib/app-context'
import { useIsMobile } from '../../hooks/useIsMobile'
import { PageHeader } from '../../components/nav/PageHeader'
import { usePlanLimits } from '../../lib/planLimits'
import { usageHeadline } from '../../lib/usagePlan'
import { useApiUsage } from '../../lib/apiUsage'
import { ApiUsageSection } from '../../components/ApiUsageSection'
import { BillingAccountsPanel } from '../settings/BillingSettings'
import { UsageChartsPanel, usageLimitsStatus } from './UsageChartsPanel'
import { orderedBudgets, type Lang } from './usageView'
import { useChatHarnesses } from '../../hooks/useChatHarnesses'
import { warmUsageAccounts } from '../../lib/usageWarmup'
import { useAccountCounts } from '../../lib/useAccountCounts'
import { AssistantUpdateNotice, UsageAssistants, useAssistantActions } from './UsageAssistants'

export default function UsageNowPage() {
  const { lang, data } = useOutletContext<AppContext>()
  return <UsageNowContent lang={lang} sessions={data?.sessions} harnesses={data?.harnesses} accounts />
}

/**
 * Usage: the charts, then ONE compact row per account (rings, agent switch, pencil) and the billing
 * notes — what used to be split across "Now", "Plan", "Limits" and Settings → Billing. Also rendered
 * by fixture tests without mounting the application shell (`accounts={false}` skips the registry).
 */
export function UsageNowContent({ lang, sessions = [], harnesses = [], accounts = true }: { lang: Lang; sessions?: SessionMeta[]; harnesses?: SurfaceHarnessId[]; accounts?: boolean }) {
  // Start the account list before the charts render: the rings wait on it, not on the charts. Idempotent.
  // Once per mount (lazy initial state), never on a re-render: an idle open tab must send nothing.
  useState(() => { if (accounts) warmUsageAccounts('open'); return 0 })
  const isMobile = useIsMobile()
  const { budgets, readings, now, limits, failure } = usePlanLimits()
  const { harnesses: chatHarnesses, loading: catalogLoading, reload } = useChatHarnesses(true)
  const actions = useAssistantActions(reload)
  const accountCounts = useAccountCounts(accounts)
  const rows = orderedBudgets(budgets)
  const apis = useApiUsage().items
  return <div style={{ minWidth: 0 }}>
    <PageHeader lang={lang} areaId="usage" pageId="now" isMobile={isMobile} status={usageHeadline(rows, now, lang) ?? undefined} />
    {accounts && <AssistantUpdateNotice lang={lang} catalog={chatHarnesses} actions={actions} />}
    <div data-usage-charts style={{ marginBottom: 20 }}><UsageChartsPanel budgets={rows} readings={readings} status={usageLimitsStatus(limits, failure)} sessions={sessions} harnesses={harnesses} lang={lang} now={now} /></div>
    {accounts && <UsageAssistants lang={lang} catalog={chatHarnesses} loading={catalogLoading} actions={actions} accountCounts={accountCounts} />}
    {accounts && <BillingAccountsPanel catalog={chatHarnesses} />}
    {accounts && actions.dialogs(lang === 'pt')}
    <ApiUsageSection items={apis} now={now} lang={lang} emptyNotice />
  </div>
}
