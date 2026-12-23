import { HARNESS_CATALOG, HARNESS_LABELS, HARNESS_ORDER, foldAliases, harnessInstallKind, type HarnessId, type ModelOption } from '@agentistics/core'
import type { ChatDriver, HarnessChatStatus } from './types'
import { claudeDriver } from './claude'
import { codexDriver } from './codex'
import { geminiDriver } from './gemini'
import { copilotDriver } from './copilot'
import { modelCatalog } from '../model-catalog'
import { readHarnessDefaults } from '../sessions/harness-defaults'
import { readHarnessVersion, harnessUpdateAvailable } from '../sessions/harness-version'
import { harnessInstallation } from '../sessions/harness-available'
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

function shownModels(harness: HarnessId, models: ModelOption[], keep: string): { id: string; label: string; also?: string[] }[] {
  return foldAliases(harness, models, keep).map(({ id, label, also }) => ({ id, label, ...(also ? { also } : {}) }))
}

/**
 * Returns status for ALL known drivers (installed or not), with per-field
 * install/auth/ready flags and setup guidance. Used by GET /api/chat-harnesses.
 * The models come from the ONE catalog every model picker reads (`model-catalog.ts`).
 */
export async function chatHarnessStatus(all = false): Promise<HarnessChatStatus[]> {
  const byId = new Map(ALL_DRIVERS.map(d => [d.id, d]))
  const detected = all ? harnessInstallation() : null
  const installedIds = new Set(detected?.known ? detected.installed : [])
  // A detection that could not run is not "not installed": the row says so and no screen claims either.
  const unverified = detected && !detected.known ? { installUnverified: true as const } : {}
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
        ...unverified,
        canInstall: Object.hasOwn(HARNESS_INSTALLERS, id),
        installKind: harnessInstallKind(id, process.platform, libc),
        // Only a MANAGED install has a folder of agentistics' own to name; the web cannot compose it.
        ...(harnessInstallKind(id, process.platform, libc) === 'managed' ? { installDir: hermesManagedDir('~') } : {}),
        authReady: false,
        ready: false,
        ...(version ? { version } : {}),
        updateAvailable: await harnessUpdateAvailable(id, installed),
        models: shownModels(id, catalog.models, await chatDefaultModel(id)),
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
    const defaultModel = await chatDefaultModel(driver.id)
    return {
      id,
      label: HARNESS_LABELS[id],
      installed,
      ...unverified,
      canInstall: Object.hasOwn(HARNESS_INSTALLERS, id),
      authReady,
      ready: installed && authReady,
      ...(version ? { version } : {}),
      updateAvailable: await harnessUpdateAvailable(id, installed),
      models: shownModels(id, catalog.models, defaultModel),
      modelsSource: catalog.source,
      modelFreeText: catalog.freeText,
      defaultModel,
      setup: { ...driver.setup, docUrl: driver.setup.docUrl ?? HARNESS_CATALOG[id].docUrl },
      installKind: harnessInstallKind(id, process.platform, libc),
      chat: true,
      authKnown: true,
    }
  }))
}
