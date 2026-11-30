import { HARNESS_CATALOG, HARNESS_LABELS, HARNESS_ORDER, harnessInstallKind, type HarnessId } from '@agentistics/core'
import type { ChatDriver, HarnessChatStatus } from './types'
import { claudeDriver } from './claude'
import { codexDriver } from './codex'
import { geminiDriver } from './gemini'
import { copilotDriver } from './copilot'
import { modelCatalog } from '../model-catalog'
import { readHarnessDefaults } from '../sessions/harness-defaults'
import { readHarnessVersion } from '../sessions/harness-version'
import { availableHarnesses } from '../sessions/harness-available'
import { hostLibc } from '../sessions/harness-install'
import { HARNESS_INSTALLERS, hermesManagedDir } from '../sessions/harness-install-plan'

/** Backends that can actually serve Nay chat. */
export const ALL_DRIVERS: ChatDriver[] = [claudeDriver, codexDriver, geminiDriver, copilotDriver]

export function getChatDriver(harness: HarnessId): ChatDriver | undefined {
  return ALL_DRIVERS.find(d => d.id === harness)
}

/**
 * The default model a chat with this harness runs when none is asked for: the one this machine's
 * CLI is configured with, or `''` (the CLI's own default — no `--model` flag at all). Never guessed.
 */
export async function chatDefaultModel(harness: HarnessId): Promise<string> {
  const configured = await readHarnessDefaults(harness).catch(() => ({} as { model?: string }))
  return configured.model ?? ''
}

/**
 * Returns status for ALL known drivers (installed or not), with per-field
 * install/auth/ready flags and setup guidance. Used by GET /api/chat-harnesses.
 * The models come from the ONE catalog every model picker reads (`model-catalog.ts`).
 */
export async function chatHarnessStatus(all = false): Promise<HarnessChatStatus[]> {
  const byId = new Map(ALL_DRIVERS.map(d => [d.id, d]))
  const detected = all ? availableHarnesses() : null
  const installedIds = new Set(detected && !detected.blind ? detected.ids : [])
  const ids = all ? HARNESS_ORDER : ALL_DRIVERS.map(d => d.id)
  const libc = await hostLibc()
  return Promise.all(ids.map(async id => {
    const driver = byId.get(id)
    const catalog = await modelCatalog(id)
    if (!driver) {
      const installed = installedIds.has(id)
      const version = installed ? await readHarnessVersion(HARNESS_CATALOG[id].bin) : undefined
      return {
        id,
        label: HARNESS_LABELS[id],
        installed,
        canInstall: Object.hasOwn(HARNESS_INSTALLERS, id),
        installKind: harnessInstallKind(id, process.platform, libc),
        // Only a MANAGED install has a folder of agentistics' own to name; the web cannot compose it.
        ...(harnessInstallKind(id, process.platform, libc) === 'managed' ? { installDir: hermesManagedDir('~') } : {}),
        authReady: false,
        ready: false,
        ...(version ? { version } : {}),
        updateAvailable: false,
        models: catalog.models.map(m => ({ id: m.id, label: m.label })),
        modelsSource: catalog.source,
        modelFreeText: catalog.freeText,
        defaultModel: '',
        setup: { docUrl: HARNESS_CATALOG[id].docUrl, note: 'This harness has no Nay chat driver.' },
        chat: false,
        authKnown: false,
      }
    }
    const installed = all ? installedIds.has(id) : driver.isAvailable()
    const authReady = driver.authReady()
    const version = installed ? await readHarnessVersion(driver.id) : undefined
    return {
      id,
      label: HARNESS_LABELS[id],
      installed,
      canInstall: Object.hasOwn(HARNESS_INSTALLERS, id),
      authReady,
      ready: installed && authReady,
      ...(version ? { version } : {}),
      updateAvailable: false,
      models: catalog.models.map(m => ({ id: m.id, label: m.label })),
      modelsSource: catalog.source,
      modelFreeText: catalog.freeText,
      defaultModel: await chatDefaultModel(driver.id),
      setup: { ...driver.setup, docUrl: driver.setup.docUrl ?? HARNESS_CATALOG[id].docUrl },
      installKind: harnessInstallKind(id, process.platform, libc),
      chat: true,
      authKnown: true,
    }
  }))
}
