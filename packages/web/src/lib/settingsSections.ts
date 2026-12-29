/** Which settings sections a viewer can see. UX-only gate — the server enforces real authz. */
import { cloudSlot, onCloudSlotFill } from './cloudSlot'
import { cloudLaunched } from './cloudLaunch'

export type SettingsSectionId =
  | 'preferences' | 'accessibility' | 'sessions' | 'data-sources' | 'harnesses' | 'environment' | 'pricing' | 'install' | 'whatsnew'
  | 'chat' | 'browser' | 'providers' | 'memory' | 'notifications' | 'backup' | 'cloud'
  /** A section an optional host-provided slot adds (`cloudSlot.ts`), namespaced so it never shadows the app's own. */
  | `x-${string}`

export type SettingsGroup = 'personal'

export interface SettingsSection { id: SettingsSectionId; labelEn: string; labelPt: string; group: SettingsGroup }
export interface SettingsViewer {
  /** `CAPS.localChat` from /api/session. `false` means the exposure profile denies chat
   *  entirely, so the section has nothing to offer. `undefined` (not yet loaded) shows it —
   *  hiding a section on a slow fetch is worse than showing one that is briefly empty. */
  localChat?: boolean
  /** `CAPS.localShell` — the profile that gates the host-power browser, like the shell. `false` hides the section. */
  localShell?: boolean
  /** The `docker-env` experiment is on here: only then is there anything to choose. */
  dockerEnv?: boolean
  /** `GET /api/engine`'s `manifest.provides.nativeRuntime` (UI.2). `false` — a community build, no
   *  engine — means there is no native runtime to hold provider credentials for. `undefined` (not yet
   *  loaded) shows the section, the same reading `localChat` gets. */
  nativeRuntime?: boolean
}

// No `billing` section: plans are registered on each account's pencil in Usage → Accounts. The old
// `/settings/billing` route stays only as a redirect there, so bookmarks still land.
const BASE_SECTIONS: readonly SettingsSection[] = [
  { id: 'preferences', labelEn: 'Preferences', labelPt: 'Preferências', group: 'personal' },
  // Visible in BOTH modes: the magnifiers are stored per account and per machine
  // otherwise, so there is no mode in which this screen has nothing to configure.
  { id: 'accessibility', labelEn: 'Accessibility', labelPt: 'Acessibilidade', group: 'personal' },
  { id: 'notifications', labelEn: 'Notifications', labelPt: 'Notificações', group: 'personal' },
  { id: 'sessions', labelEn: 'Sessions', labelPt: 'Sessões', group: 'personal' },
  { id: 'data-sources', labelEn: 'Data & sources', labelPt: 'Dados & fontes', group: 'personal' },
  { id: 'backup', labelEn: 'Backup', labelPt: 'Backup', group: 'personal' },
  { id: 'cloud', labelEn: 'Cloud', labelPt: 'Cloud', group: 'personal' },
  { id: 'harnesses', labelEn: 'AI assistants', labelPt: 'Assistentes de IA', group: 'personal' },
  // Where agent commands run (Docker or the default isolation) and what the last cleanup removed.
  { id: 'environment', labelEn: 'Environment', labelPt: 'Ambiente', group: 'personal' },
  { id: 'pricing', labelEn: 'Pricing', labelPt: 'Preços', group: 'personal' },
  { id: 'install', labelEn: 'Install', labelPt: 'Instalação', group: 'personal' },
  { id: 'whatsnew', labelEn: "What's new", labelPt: 'Novidades', group: 'personal' },
  { id: 'chat', labelEn: 'Chat', labelPt: 'Chat', group: 'personal' },
  // Runtime provider credentials (Anthropic, OpenAI, OpenRouter, DeepSeek, LiteLLM, 9Router,
  // Ollama) — a machine-local secret store, same reason `connection`/`chat` are host-only.
  { id: 'browser', labelEn: 'Browser', labelPt: 'Navegador', group: 'personal' },
  { id: 'providers', labelEn: 'Providers', labelPt: 'Provedores', group: 'personal' },
  { id: 'memory', labelEn: 'Memory', labelPt: 'Memória', group: 'personal' },
]

/** PURE. A host slot's sections go FIRST (its own, e.g. an account page); one whose id is already taken is dropped. */
export function composeSettingsSections(base: readonly SettingsSection[], slot: Pick<typeof cloudSlot, 'settings'>): SettingsSection[] {
  const extra = (slot.settings ?? []).map(x => x.section).filter(s => !base.some(b => b.id === s.id))
  return [...extra, ...base]
}

/** Every settings section, in order. Filled in place, so it is the same array before and after a host slot is adopted. */
export const SETTINGS_SECTIONS: SettingsSection[] = composeSettingsSections(BASE_SECTIONS, cloudSlot)
onCloudSlotFill(() => { SETTINGS_SECTIONS.splice(0, SETTINGS_SECTIONS.length, ...composeSettingsSections(BASE_SECTIONS, cloudSlot)) })

export function visibleSettingsSections(v: SettingsViewer): SettingsSection[] {
  return SETTINGS_SECTIONS.filter(s => {
    if (cloudSlot.keepSettings && !cloudSlot.keepSettings(s.id)) return false
    switch (s.id) {
      case 'chat': return v.localChat !== false
      // The Cloud pairing is this machine's own (`/api/cloud`, `localShell`).
      case 'cloud': return cloudLaunched() && v.localShell !== false
      case 'browser': return v.localShell !== false
      case 'environment': return v.dockerEnv === true && v.localShell !== false
      case 'memory':
      case 'providers': return v.nativeRuntime === true
      default: return true
    }
  })
}
