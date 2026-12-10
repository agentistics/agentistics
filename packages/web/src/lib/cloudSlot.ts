/**
 * cloudSlot — an optional host-provided slot, filled (at most once) BEFORE the app mounts.
 *
 * EMPTY on every local install, and then nothing here changes anything: no area, route, settings
 * section, footer control, filter, request or boot wait is added, and every helper below answers
 * exactly what the app said before the slot existed (`cloudSlot.empty.test.tsx` pins it against a
 * snapshot taken from the tree before this file landed).
 *
 * ONE CONTRACT: the global `__agxCloudSlot`. A host that BUNDLES its code ahead of the app sets it
 * before the app's modules evaluate, and it is read when this module loads. A host that ships a
 * separately-built module sets the same global as a side effect of being imported, and the boot
 * (`cloudSlotBoot.ts`, from `main.tsx`) adopts it before the first render. The global and not an
 * exported setter, because a module built apart from this bundle cannot import THIS module's
 * instance — it would get a copy of its own — while a global is the one thing both can name.
 *
 * FILLED ONCE, BEFORE MOUNT. After `sealCloudSlot()` (called by the boot right before the first
 * render) a late fill is ignored: a slot that arrives after the cap is picked up on the next reload,
 * never by repainting a running app under the person.
 *
 * The slot holds no rule of its own. Each field is read at its use point and documented there; the
 * helpers return today's behaviour when the field is absent.
 */
import type { ComponentType, ReactNode } from 'react'
import type { Area } from './appAreas'
import type { SettingsSection } from './settingsSections'
import type { VaultKey } from './vaultText'

type Lang = 'pt' | 'en'

/** A control of the aside's foot the host may withhold (a role with nothing to export). */
export type FootControl = 'plan-usage' | 'pdf'

export interface CloudSlot {
  /** Router basename when the app is served under a folder (`/app`). Also prefixes brand asset paths. */
  basename?: string
  /** Areas added to the menu, each placed before the area whose id is `before` (at the end when absent or unknown). */
  areas?: readonly { area: Area; before?: string }[]
  /** Routes added under the app's layout. `path` is relative, like the app's own (`org/*`). */
  routes?: readonly { path: string; element: ReactNode }[]
  /** Settings sections added at the TOP of Settings, each with the page its route mounts. */
  settings?: readonly { section: SettingsSection; element: ReactNode }[]
  /** Replaces the aside's account block at the very bottom of the foot; on a phone it opens the "More" sheet. */
  AsideFoot?: ComponentType<{ lang: Lang; collapsed: boolean }>
  /** A standing notice at the top of every page's panel, the sessions workspace included (the machine cannot be reached…). */
  PageBanner?: ComponentType<{ lang: Lang; pathname: string }>
  /** One more control in the filters bar, right after the date block. */
  FilterExtra?: ComponentType<{ lang: Lang; compact: boolean }>
  /** The widest `FilterExtra` gets, in px: the header budgets it before compacting the app's own filters. */
  filterExtraWidth?: number
  /** Pages the metric filters do not act on (the host's own): no filter strip, no totals tab. */
  plainChrome?: (pathname: string) => boolean
  /** Where a session row runs, appended to the row's facts; `null` adds nothing. */
  sessionWhere?: (row: { id: string; cwd?: string; project?: string }, lang: Lang) => string | null
  /** Where the sessions on screen live, replacing "nesta máquina" / "on this machine". */
  placeLabel?: (lang: Lang) => string
  /** Which areas this person gets (host ones included). Absent: all of them. */
  keepArea?: (id: string) => boolean
  /** Which Settings sections this person gets. Absent: all of them. */
  keepSettings?: (id: string) => boolean
  /** Where an address this person has no page for goes instead (`null`: it stays). Checked on every route. */
  redirect?: (pathname: string) => string | null
  /** Which of the aside foot's own controls this person gets. Absent: all. */
  keepFoot?: (id: FootControl) => boolean
  /** The host's own words for a sentence that is about "this machine" on a local install (by id); `null` keeps the app's. */
  copy?: (id: CopyId, lang: Lang) => string | null
}

/** Sentences a host may re-word. A closed list, so a typo is a compile error rather than a silent no-op. */
export type CopyId =
  | 'footer.history'
  /** The billing prompt's "it all stays on this machine". */
  | 'usage.stays'
  /** The "Add account" list of assistants not installed; `{labels}` in the answer is replaced by their names. */
  | 'usage.notInstalled'
  /** The line under the Tags title. */
  | 'tags.lead'
  /** Any answer removes the "create a vault here" form, leaving only the hint (`vault.createVaultHint`). */
  | 'vault.noCreate'
  /** Every word of the vault's table. */
  | `vault.${VaultKey}`

declare global {
  // eslint-disable-next-line no-var
  var __agxCloudSlot: CloudSlot | undefined
}

const FIELDS: readonly (keyof CloudSlot)[] = [
  'basename', 'areas', 'routes', 'settings', 'AsideFoot', 'PageBanner', 'FilterExtra','filterExtraWidth', 'plainChrome',
  'sessionWhere', 'placeLabel', 'keepArea', 'keepSettings', 'redirect', 'keepFoot', 'copy',
]

/**
 * PURE. Keep only the known fields whose value has the right SHAPE (an object from another bundle is
 * untrusted in type, never in origin). A malformed field is dropped, not the whole slot.
 */
export function sanitizeCloudSlot(raw: unknown): CloudSlot {
  if (!raw || typeof raw !== 'object') return {}
  const src = raw as Record<string, unknown>
  const out: Record<string, unknown> = {}
  for (const k of FIELDS) {
    const v = src[k]
    if (v === undefined || v === null) continue
    const ok = k === 'basename' ? typeof v === 'string' && /^\/[^?#\s]*[^/?#\s]$/.test(v)
      : k === 'filterExtraWidth' ? typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1000
      : k === 'areas' || k === 'routes' || k === 'settings' ? Array.isArray(v)
      : typeof v === 'function'
        || (typeof v === 'object' && !Array.isArray(v) && (k === 'AsideFoot' || k === 'PageBanner' || k === 'FilterExtra'))
    if (ok) out[k] = v
  }
  return out as CloudSlot
}

/** The slot the app reads. A stable object: filled in place, so every importer sees the same one. */
export const cloudSlot: CloudSlot = sanitizeCloudSlot(globalThis.__agxCloudSlot)

const refills: (() => void)[] = []
let sealed = false

/**
 * Lists the app derives ONCE from the slot (the areas, the settings sections) register here, so a
 * slot adopted at boot reaches them although their module already evaluated.
 */
export function onCloudSlotFill(recompute: () => void): void {
  refills.push(recompute)
}

/** Adopt `raw` as the slot (the boot calls it with the global). Ignored once sealed. `true` when it took effect. */
export function fillCloudSlot(raw: unknown): boolean {
  if (sealed) return false
  const next = sanitizeCloudSlot(raw)
  for (const k of FIELDS) delete (cloudSlot as Record<string, unknown>)[k]
  Object.assign(cloudSlot, next)
  for (const r of refills) r()
  return true
}

/** No fill after this point: the app is about to mount. */
export function sealCloudSlot(): void { sealed = true }

/** Whether the aside foot shows this control (every one on a local install). */
export const keepFoot = (id: FootControl): boolean => cloudSlot.keepFoot?.(id) ?? true

/** Whether `pathname` is a host page the metric filters do not act on (never, on a local install). */
export const isPlainChrome = (pathname: string): boolean => cloudSlot.plainChrome?.(pathname) === true

/** Extra px the header reserves in the filter strip for the host's `FilterExtra` (0 locally). */
export const filterExtraWidth = (): number => (cloudSlot.FilterExtra ? cloudSlot.filterExtraWidth ?? 0 : 0)

/** A sentence the host words differently (`null`: the app's own). */
export function cloudCopy(id: CopyId, lang: Lang): string | null {
  return cloudSlot.copy?.(id, lang) ?? null
}

/** "nesta máquina" on a local install; what the host says when it fills the slot. */
export function placeLabel(lang: Lang): string {
  return cloudSlot.placeLabel?.(lang) ?? (lang === 'pt' ? 'nesta máquina' : 'on this machine')
}

/** Test-only: put the slot back to empty and unsealed. */
export function resetCloudSlotForTests(): void {
  sealed = false
  fillCloudSlot({})
}
