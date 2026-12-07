/**
 * Usage → Accounts → "Harnesses": the install state of every assistant, beside "Add account".
 *
 * It reuses the existing pieces and adds no control of its own: a not-installed assistant is the
 * picker's own chip (dashed, "Instalar") that opens `HarnessInstallDialog`; an installed one is the
 * same chip with the "Desinstalar" button (`UninstallButton`) that opens `HarnessUninstallDialog`.
 * Which verbs an assistant gets is `harnessRowActions` — the same answer Settings → AI assistants
 * gives — so Hermes and any harness agentistics cannot uninstall follow the registry.
 */
import { useState } from 'react'
import { HarnessPicker } from '../../components/sessions/HarnessPicker'
import { HarnessInstallDialog } from '../../components/HarnessInstallDialog'
import { HarnessUninstallDialog } from '../../components/HarnessUninstallDialog'
import { MetricNote } from '../../components/MetricNote'
import { harnessRowActions } from '../../lib/harnessRowActions'
import type { HarnessChatStatus } from '../../hooks/useChatHarnesses'

export function AccountsHarnesses({ lang, catalog, onChanged }: {
  lang: 'pt' | 'en'
  catalog: readonly HarnessChatStatus[]
  /** An install or an uninstall finished: re-read the catalog. */
  onChanged: () => void
}) {
  const pt = lang === 'pt'
  const [installing, setInstalling] = useState<{ id: string; label: string } | null>(null)
  const [removing, setRemoving] = useState<{ id: string; label: string } | null>(null)
  if (catalog.length === 0) return null
  const options = [...catalog.filter(h => h.installed), ...catalog.filter(h => !h.installed)].map(h => ({
    id: h.id, label: h.label, installed: h.installed, installUnverified: h.installUnverified,
    ...(h.installed ? { canUninstall: harnessRowActions(h).uninstall } : { canInstall: h.canInstall, ...(h.setup?.docUrl ? { docUrl: h.setup.docUrl } : {}) }),
  }))
  const named = (id: string) => ({ id, label: catalog.find(h => h.id === id)?.label ?? id })
  return <div data-accounts-harnesses style={{ marginTop: 14 }}>
    <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 6 }}>Harnesses</div>
    <HarnessPicker lang={lang} harnesses={options} value="" onChange={() => undefined}
      onInstall={id => setInstalling(named(id))} onUninstall={id => setRemoving(named(id))} />
    {catalog.some(h => h.installUnverified) && <MetricNote><span data-install-unverified>{pt
      ? 'Não foi possível verificar o que está instalado neste computador.'
      : 'Could not check what is installed on this computer.'}</span></MetricNote>}
    <HarnessInstallDialog target={installing} pt={pt} onClose={() => setInstalling(null)} onDone={onChanged} />
    <HarnessUninstallDialog target={removing} pt={pt} onClose={() => setRemoving(null)} onDone={onChanged} />
  </div>
}
