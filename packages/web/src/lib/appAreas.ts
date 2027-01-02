/**
 * appAreas.ts — the ONE description of the app's navigation.
 *
 * The desktop tree, the Sessions icon rail, the mobile sheet, the page header crumb and the page
 * search all render from this list. A second list anywhere is a second answer to "where is this
 * page", which is how the old SideNav `items` and the mobile `navTiles` drifted apart.
 *
 * Matching is by SEGMENT boundary (same rule the old `modeOfPath` had): `/sessions-report` is not the
 * Sessions area.
 */
import { SETTINGS_SECTIONS } from './settingsSections'
import { cloudSlot, onCloudSlotFill } from './cloudSlot'
import { homeScreenStore } from './appFlags'

/** An area an optional host-provided slot adds (`cloudSlot.ts`): its id is namespaced so it can never shadow the app's own. */
export type HostAreaId = `x-${string}`

export type AreaId = 'home' | 'sessions' | 'tasks' | 'usage' | 'metrics' | 'repositories' | 'vault' | 'settings' | HostAreaId

/** lucide-react icon names; the components map them, so this module stays React-free. `building` is for a host area. */
export type AreaIcon = 'home' | 'terminal' | 'clipboard' | 'gauge' | 'chart' | 'git' | 'lock' | 'settings' | 'building'

export interface AreaPage {
  id: string
  /** The page's own route — what the tree links to. */
  path: string
  /** Extra route prefixes this page owns (`/repo` for the repository list). */
  also?: readonly string[]
  labelPt: string
  labelEn: string
  beta?: boolean
  /** Settings sections only: the heading the tree groups them under. */
  group?: 'personal'
}

export interface Area {
  id: AreaId
  icon: AreaIcon
  labelPt: string
  labelEn: string
  /** Empty for an area that is ONE page (Cofre). */
  pages: readonly AreaPage[]
  /** The area's own root when it has no pages. */
  root?: string
  beta?: boolean
}

const BASE_AREAS: readonly Area[] = [
  { id: 'metrics', icon: 'chart', labelPt: 'Métricas', labelEn: 'Metrics', pages: [
    { id: 'overview', path: '/', labelPt: 'Visão geral', labelEn: 'Overview' },
    { id: 'costs', path: '/costs', labelPt: 'Custos', labelEn: 'Costs' },
    { id: 'top', path: '/top', labelPt: 'Top de uso', labelEn: 'Top usage' },
    { id: 'compare', path: '/compare', labelPt: 'Comparar', labelEn: 'Compare' },
    { id: 'benchmark', path: '/benchmark', labelPt: 'Benchmark', labelEn: 'Benchmark', beta: true },
    { id: 'tools', path: '/tools', labelPt: 'Ferramentas', labelEn: 'Tools' },
    { id: 'custom', path: '/custom', labelPt: 'Personalizado', labelEn: 'Custom' },
    { id: 'tags', path: '/tags', labelPt: 'Tags', labelEn: 'Tags' },
  ] },
  { id: 'sessions', icon: 'terminal', labelPt: 'Sessões', labelEn: 'Sessions', pages: [
    { id: 'workspace', path: '/sessions', labelPt: 'Lista', labelEn: 'List' },
    { id: 'leaders', path: '/leadership', labelPt: 'Líderes', labelEn: 'Leaders' },
    { id: 'checkins', path: '/leadership/checkins', labelPt: 'Check-ins', labelEn: 'Check-ins' },
    { id: 'handoffs', path: '/leadership/handoffs', labelPt: 'Passagens', labelEn: 'Hand-offs' },
    { id: 'away', path: '/leadership/away', labelPt: 'Modo autônomo', labelEn: 'Autonomous mode' },
  ] },
  { id: 'tasks', icon: 'clipboard', labelPt: 'Agentask', labelEn: 'Agentask', pages: [
    { id: 'board', path: '/tasks/board', also: ['/tasks'], labelPt: 'Quadro', labelEn: 'Board' },
    { id: 'metrics', path: '/tasks/metrics', labelPt: 'Métricas', labelEn: 'Metrics' },
    { id: 'table', path: '/tasks/table', labelPt: 'Tabela', labelEn: 'Table' },
    { id: 'live', path: '/tasks/live', labelPt: 'Live', labelEn: 'Live' },
    { id: 'calendar', path: '/tasks/calendar', labelPt: 'Calendário', labelEn: 'Calendar', beta: true },
    { id: 'activity', path: '/tasks/activity', labelPt: 'Atividade', labelEn: 'Activity' },
  ] },
  { id: 'usage', icon: 'gauge', beta: true, labelPt: 'Uso', labelEn: 'Usage', pages: [
    { id: 'now', path: '/usage', labelPt: 'Uso', labelEn: 'Usage' },
    { id: 'accounts', path: '/usage/accounts', labelPt: 'Contas e assistentes', labelEn: 'Accounts & assistants' },
    { id: 'schedule', path: '/usage/schedule', labelPt: 'Agenda das contas', labelEn: 'Account schedule' },
  ] },
  { id: 'repositories', icon: 'git', labelPt: 'Repositórios', labelEn: 'Repositories', pages: [
    { id: 'list', path: '/repositories', also: ['/repo'], labelPt: 'Lista', labelEn: 'List' },
    { id: 'workflows', path: '/workflows', labelPt: 'Workflows', labelEn: 'Workflows' },
  ] },
  { id: 'vault', icon: 'lock', labelPt: 'Cofre', labelEn: 'Vault', pages: [], root: '/vault' },
  // Amendment A1: the settings sections ARE the tree's Ajustes subpages. Listed here unfiltered so
  // routing/search know every path; the tree hides the ones `visibleSettingsSections(viewer)` hides.
  { id: 'settings', icon: 'settings', labelPt: 'Ajustes', labelEn: 'Settings', root: '/settings', pages: [] },
]

/**
 * PURE. The app's areas plus what a host slot adds, in order: each host area goes before the area
 * named by `before` (at the end when absent or unknown), then `keepArea` filters. With no slot this
 * is `base` with the settings pages filled in — the exact list the app always had.
 */
export function composeAreas(
  base: readonly Area[],
  settings: readonly { id: string; labelPt: string; labelEn: string; group: 'personal' }[],
  slot: Pick<typeof cloudSlot, 'areas' | 'keepArea'>,
): Area[] {
  const out: Area[] = base.map(a => a.id === 'settings'
    ? { ...a, pages: settings.map(x => ({ id: x.id, path: '/settings/' + x.id, labelPt: x.labelPt, labelEn: x.labelEn, group: x.group })) }
    : a)
  for (const x of slot.areas ?? []) {
    if (out.some(a => a.id === x.area.id)) continue
    const at = x.before ? out.findIndex(a => a.id === x.before) : -1
    if (at < 0) out.push(x.area); else out.splice(at, 0, x.area)
  }
  return slot.keepArea ? out.filter(a => slot.keepArea!(a.id)) : out
}

/** The Home screen: one page, listed first, and only while its experimental switch is on. */
const HOME_AREA: Area = { id: 'home', icon: 'home', labelPt: 'Início', labelEn: 'Home', pages: [], root: '/home' }

/** PURE. The base list with Home in front when it is on; the approved order of the others never changes. */
export function baseAreas(homeOn: boolean): readonly Area[] {
  return homeOn ? [HOME_AREA, ...BASE_AREAS] : BASE_AREAS
}

const compose = () => composeAreas(baseAreas(homeScreenStore.get()), SETTINGS_SECTIONS, cloudSlot)
const areas: Area[] = compose()
const refill = () => { areas.splice(0, areas.length, ...compose()) }
// `settingsSections.ts` registered its own refill first (it is imported above), so it is current here.
onCloudSlotFill(refill)
// Subscribed at import, so the list is current before any component hears about the switch.
homeScreenStore.subscribe(refill)

/** Every area of the app, in menu order. Filled in place, so it is the same array before and after a host slot is adopted. */
export const APP_AREAS: readonly Area[] = areas

/** Routes that are deliberately in no area: redirects, the footer's settings, export, and Home while its switch is off. */
export const UNLISTED_ROUTES: readonly string[] = ['home', 'projects', 'hardware', 'export', 'x/:surfaceId', 'cloud-sessions', 'cloud-sessions/:id']

function under(pathname: string, prefix: string): boolean {
  if (prefix === '/') return pathname === '/'
  return pathname === prefix || pathname.startsWith(prefix + '/')
}

/** The terminal/chat canvas has its own layout; other pages in Sessions remain scrollable documents. */
export function isSessionsWorkspace(pathname: string): boolean {
  return under(pathname, '/sessions')
}

/**
 * Which area and page a URL belongs to. The MOST SPECIFIC prefix wins, so `/tasks/activity` is the
 * activity page while `/tasks/t-123` is the board.
 */
export function areaOfPath(pathname: string): { area: Area; page: AreaPage | null } | null {
  let best: { area: Area; page: AreaPage | null; len: number } | null = null
  for (const area of APP_AREAS) {
    if (area.root && under(pathname, area.root)) {
      if (!best || area.root.length > best.len) best = { area, page: null, len: area.root.length }
    }
    for (const page of area.pages) {
      for (const prefix of [page.path, ...(page.also ?? [])]) {
        if (under(pathname, prefix) && (!best || prefix.length > best.len)) best = { area, page, len: prefix.length }
      }
    }
  }
  return best ? { area: best.area, page: best.page } : null
}

export function pageLabel(x: { labelPt: string; labelEn: string }, lang: 'pt' | 'en'): string {
  return lang === 'pt' ? x.labelPt : x.labelEn
}

const fold = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim()

/** Pages whose label (either language) or area label contains the query. */
export function searchAreas(query: string, _lang: 'pt' | 'en'): { area: Area; page: AreaPage }[] {
  const q = fold(query)
  if (!q) return []
  const out: { area: Area; page: AreaPage }[] = []
  for (const area of APP_AREAS) {
    const pages: AreaPage[] = area.pages.length
      ? [...area.pages]
      : [{ id: area.id, path: area.root!, labelPt: area.labelPt, labelEn: area.labelEn }]
    for (const page of pages) {
      const hay = [page.labelPt, page.labelEn, area.labelPt, area.labelEn].map(fold)
      if (hay.some(h => h.includes(q))) out.push({ area, page })
    }
  }
  return out
}

/**
 * Areas whose HEADER always lands on one fixed page instead of the last page visited in them.
 * Sessões used to resume the last open conversation, which dropped people into a screen rather than a
 * listing; its header now opens the sessions list. It must NEVER land on another area's page (it briefly
 * pointed at /usage, which read as "Sessions throws me to Usage").
 */
export const AREA_HEADER_PATH: Partial<Record<AreaId, string>> = { sessions: '/sessions' }

/** Where clicking an area's header goes: its fixed landing page when it has one, else `firstPath`. */
export function areaHeaderPath(area: Area, remembered?: string | null): string {
  return AREA_HEADER_PATH[area.id] ?? firstPath(area, remembered)
}

/** Where clicking an area goes: the remembered page of THAT area, else its first page. */
export function firstPath(area: Area, remembered?: string | null): string {
  const r = (remembered ?? '').trim()
  if (r && areaOfPath(r)?.area.id === area.id) return r
  return area.pages[0]?.path ?? area.root ?? '/'
}
