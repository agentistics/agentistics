import { useState } from 'react'
import { useOutletContext } from 'react-router-dom'
import type { AppContext } from '../../lib/app-context'
import { useIsMobile } from '../../hooks/useIsMobile'
import { PageHeader } from '../../components/nav/PageHeader'
import { useApiUsage } from '../../lib/apiUsage'
import { ApiUsageSection } from '../../components/ApiUsageSection'
import { BillingAccountsPanel } from '../settings/BillingSettings'
import { useChatHarnesses } from '../../hooks/useChatHarnesses'
import { warmUsageAccounts } from '../../lib/usageWarmup'
import { useAccountCounts } from '../../lib/useAccountCounts'
import { AssistantUpdateNotice, UsageAssistants, useAssistantActions } from './UsageAssistants'
import type { Lang } from './usageView'

export default function UsageAccountsPage() {
  const { lang } = useOutletContext<AppContext>()
  return <UsageAccountsContent lang={lang} />
}

/** Accounts & assistants: everything that is CONFIGURED — assistants, accounts, plans, providers, API keys. */
export function UsageAccountsContent({ lang }: { lang: Lang }) {
  useState(() => { warmUsageAccounts('open'); return 0 })
  const isMobile = useIsMobile()
  const { harnesses: catalog, loading, reload } = useChatHarnesses(true)
  const actions = useAssistantActions(reload)
  const accountCounts = useAccountCounts(true)
  const apis = useApiUsage().items
  return <div style={{ minWidth: 0 }}>
    <PageHeader lang={lang} areaId="usage" pageId="accounts" isMobile={isMobile} />
    <AssistantUpdateNotice lang={lang} catalog={catalog} actions={actions} />
    <UsageAssistants lang={lang} catalog={catalog} loading={loading} actions={actions} accountCounts={accountCounts} />
    <BillingAccountsPanel view="config" catalog={catalog} />
    {actions.dialogs(lang === 'pt')}
    <ApiUsageSection view="config" items={apis} now={Date.now()} lang={lang} />
  </div>
}
