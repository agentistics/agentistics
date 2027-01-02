import { useState } from 'react'
import type { SessionMeta, SurfaceHarnessId } from '@agentistics/core'
import { Navigate, useLocation, useOutletContext } from 'react-router-dom'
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
import { warmUsageAccounts } from '../../lib/usageWarmup'
import { accountsPath } from '../../lib/usagePaths'

export default function UsageNowPage() {
  const { lang, data } = useOutletContext<AppContext>()
  const { hash } = useLocation()
  // `/usage#contas` and `/usage#assistentes` are old links to what is now its own page.
  if (hash === '#contas' || hash === '#assistentes') return <Navigate to={{ pathname: accountsPath, hash }} replace />
  return <UsageNowContent lang={lang} sessions={data?.sessions} harnesses={data?.harnesses} accounts />
}

/**
 * Usage: only the metrics — the charts, the current quota of each account and the API balances. What is
 * configured lives on Accounts & assistants and Account schedule. Also rendered by fixture tests
 * without mounting the application shell (`accounts={false}` skips the account list).
 */
export function UsageNowContent({ lang, sessions = [], harnesses = [], accounts = true }: { lang: Lang; sessions?: SessionMeta[]; harnesses?: SurfaceHarnessId[]; accounts?: boolean }) {
  // Start the account list before the charts render: the rings wait on it, not on the charts. Idempotent.
  // Once per mount (lazy initial state), never on a re-render: an idle open tab must send nothing.
  useState(() => { if (accounts) warmUsageAccounts('open'); return 0 })
  const isMobile = useIsMobile()
  const { budgets, readings, now, limits, failure } = usePlanLimits()
  const rows = orderedBudgets(budgets)
  const apis = useApiUsage().items
  return <div style={{ minWidth: 0 }}>
    <PageHeader lang={lang} areaId="usage" pageId="now" isMobile={isMobile} status={usageHeadline(rows, now, lang) ?? undefined} />
    <div data-usage-charts style={{ marginBottom: 20 }}><UsageChartsPanel budgets={rows} readings={readings} status={usageLimitsStatus(limits, failure)} sessions={sessions} harnesses={harnesses} lang={lang} now={now} /></div>
    {accounts && <BillingAccountsPanel view="metrics" />}
    <ApiUsageSection view="metrics" items={apis} now={now} lang={lang} emptyNotice />
  </div>
}
