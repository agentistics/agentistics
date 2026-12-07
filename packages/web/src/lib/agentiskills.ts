/**
 * agentiskills.ts — J.7 P1: the Agentiskills picker's words, its catalog store and the small rules the picker, the
 * chips, the suggestion card and the "pack running" pill share. Mockup: agentistics-maestro
 * `docs/prototypes/agentiskills-picker.html` v3 (approved 28/11).
 *
 * What reaches this module is PUBLIC metadata only (`/api/fleet/packs/catalog`, projected by the server's
 * `packs-web.ts`): title, one line, what the agent can do, proofs and stage names. A pack's text never travels here,
 * and the chips go out as `packs: [ids]` METADATA on the message (never as prompt text).
 */
import { useSyncExternalStore } from 'react'

export type SkillLang = 'pt' | 'en'

/** The visible product name — the ONE place to rename it. */
export const AGENTISKILLS_PRODUCT_NAME: Record<SkillLang, string> = { pt: 'Habilidades', en: 'Skills' }

const PT = {
  'agentiskills.name': AGENTISKILLS_PRODUCT_NAME.pt,
  'agentiskills.tooltip': '{product} — o que o agente sabe fazer',
  'agentiskills.community': 'Disponível no agentistics oficial',
  'agentiskills.eyebrow': 'Exclusivo agentistics',
  'agentiskills.lede': 'Dê ao agente o padrão de quem já entregou. Cada uma vem com resultados reais feitos com ela.',
  'agentiskills.close': 'Fechar',
  'agentiskills.canDo': 'O agente consegue:',
  'agentiskills.proofs': 'Feito com ela',
  'agentiskills.proofSoon': 'em breve',
  'agentiskills.none': 'Nenhuma selecionada',
  'agentiskills.one': '{n} selecionada',
  'agentiskills.many': '{n} selecionadas',
  'agentiskills.cancel': 'Cancelar',
  'agentiskills.add': 'Adicionar',
  'agentiskills.addN': 'Adicionar ({n})',
  'agentiskills.remove': 'Remover {title}',
  'agentiskills.loading': 'Carregando as habilidades…',
  'agentiskills.empty': 'Nenhuma habilidade disponível nesta instalação ainda. Você pode escrever normalmente.',
  'agentiskills.offline': 'Não consegui carregar as habilidades agora. Você pode escrever normalmente e tentar de novo depois.',
  'agentiskills.communityBody': 'As habilidades vêm no agentistics oficial. Nesta versão você usa o agente normalmente.',
  'agentiskills.choose': 'Escolha as habilidades para esta conversa',
  'agentiskills.available.one': '{n} disponível',
  'agentiskills.available.many': '{n} disponíveis',
  'agentiskills.search': 'Buscar habilidades',
  'agentiskills.searchPlaceholder': 'Buscar por nome, descrição ou categoria…',
  'agentiskills.searchPlaceholderShort': 'Buscar habilidades…',
  'agentiskills.category.filter': 'Filtrar por categoria',
  'agentiskills.category.all': 'Todas',
  'agentiskills.category.interface': 'Interface',
  'agentiskills.category.video': 'Vídeo',
  'agentiskills.category.3d': 'Modelagem 3D',
  'agentiskills.filteredEmpty': 'Nenhuma habilidade corresponde à busca ou ao filtro.',
  'agentiskills.clearFilters': 'Limpar busca e filtros',
  'agentiskills.result.one': '{n} habilidade',
  'agentiskills.result.many': '{n} habilidades',
  'agentiskills.kind.site': 'Site',
  'agentiskills.kind.video': 'Vídeo',
  'agentiskills.kind.image': '3D',
  'agentiskills.art.kicker': 'Direção visual · 3D',
  'agentiskills.art.line': 'Ideias que\nganham forma',
  'agentiskills.suggested': 'Habilidade sugerida',
  'agentiskills.use': 'Usar',
  'agentiskills.notNow': 'Agora não',
  'agentiskills.details': 'Ver detalhes',
  'agentiskills.using': 'Usando ✓',
  'agentiskills.skipped': 'Ok, sigo sem',
  'agentiskills.useText': 'Usar a habilidade «{title}».',
  'agentiskills.declineText': 'Agora não — siga sem «{title}».',
  'agentiskills.running': 'em execução',
  'agentiskills.done': 'concluída',
  'agentiskills.elapsed.now': 'agora mesmo',
  'agentiskills.elapsed.min': 'há {n} min',
  'agentiskills.elapsed.h': 'há {h} h {m} min',
  'agentiskills.by.user': 'escolhida por você',
  'agentiskills.by.agent': 'escolhida pelo agente',
  'agentiskills.by.leader': 'escolhida pelo líder',
  'agentiskills.badge': 'Rodando: {titles}',
  'agentiskills.attached': 'Habilidades anexadas',
} as const

export type SkillKey = keyof typeof PT

const EN: Record<SkillKey, string> = {
  'agentiskills.name': AGENTISKILLS_PRODUCT_NAME.en,
  'agentiskills.tooltip': '{product} — what the agent knows how to do',
  'agentiskills.community': 'Available in the official agentistics',
  'agentiskills.eyebrow': 'Only in agentistics',
  'agentiskills.lede': 'Give the agent the standard of someone who has already delivered. Each one comes with real results made with it.',
  'agentiskills.close': 'Close',
  'agentiskills.canDo': 'The agent can:',
  'agentiskills.proofs': 'Made with it',
  'agentiskills.proofSoon': 'soon',
  'agentiskills.none': 'None selected',
  'agentiskills.one': '{n} selected',
  'agentiskills.many': '{n} selected',
  'agentiskills.cancel': 'Cancel',
  'agentiskills.add': 'Add',
  'agentiskills.addN': 'Add ({n})',
  'agentiskills.remove': 'Remove {title}',
  'agentiskills.loading': 'Loading skills…',
  'agentiskills.empty': 'No skills are available on this install yet. You can write as usual.',
  'agentiskills.offline': 'Could not load the skills right now. You can write as usual and try again later.',
  'agentiskills.communityBody': 'Skills come with the official agentistics. In this version you use the agent as usual.',
  'agentiskills.choose': 'Choose skills for this conversation',
  'agentiskills.available.one': '{n} available',
  'agentiskills.available.many': '{n} available',
  'agentiskills.search': 'Search skills',
  'agentiskills.searchPlaceholder': 'Search by name, description or category…',
  'agentiskills.searchPlaceholderShort': 'Search skills…',
  'agentiskills.category.filter': 'Filter by category',
  'agentiskills.category.all': 'All',
  'agentiskills.category.interface': 'Interface',
  'agentiskills.category.video': 'Video',
  'agentiskills.category.3d': '3D modeling',
  'agentiskills.filteredEmpty': 'No skills match this search or filter.',
  'agentiskills.clearFilters': 'Clear search and filters',
  'agentiskills.result.one': '{n} skill',
  'agentiskills.result.many': '{n} skills',
  'agentiskills.kind.site': 'Site',
  'agentiskills.kind.video': 'Video',
  'agentiskills.kind.image': '3D',
  'agentiskills.art.kicker': 'Visual direction · 3D',
  'agentiskills.art.line': 'Ideas that\ntake shape',
  'agentiskills.suggested': 'Suggested skill',
  'agentiskills.use': 'Use',
  'agentiskills.notNow': 'Not now',
  'agentiskills.details': 'See details',
  'agentiskills.using': 'Using ✓',
  'agentiskills.skipped': 'Ok, going without',
  'agentiskills.useText': 'Use the skill «{title}».',
  'agentiskills.declineText': 'Not now — go on without «{title}».',
  'agentiskills.running': 'running',
  'agentiskills.done': 'done',
  'agentiskills.elapsed.now': 'just now',
  'agentiskills.elapsed.min': '{n} min ago',
  'agentiskills.elapsed.h': '{h} h {m} min ago',
  'agentiskills.by.user': 'picked by you',
  'agentiskills.by.agent': 'picked by the agent',
  'agentiskills.by.leader': 'picked by the leader',
  'agentiskills.badge': 'Running: {titles}',
  'agentiskills.attached': 'Attached skills',
}

export const AGENTISKILLS_TEXT: Record<SkillLang, Record<SkillKey, string>> = { pt: PT, en: EN }

export function skillText(lang: SkillLang, key: SkillKey, vars: Record<string, string | number> = {}): string {
  return AGENTISKILLS_TEXT[lang][key].replace(/\{(\w+)\}/g, (_, k: string) => String(k === 'product' ? AGENTISKILLS_PRODUCT_NAME[lang] : vars[k] ?? ''))
}

/**
 * The one count on the picker's label line: what is available, or — once the person narrows the list —
 * how many skills matched. Singular for exactly one.
 */
export function catalogCountText(n: number, narrowed: boolean, lang: SkillLang): string {
  const form = n === 1 ? 'one' : 'many'
  return skillText(lang, narrowed ? `agentiskills.result.${form}` : `agentiskills.available.${form}`, { n })
}

// ---- the catalog (public metadata) -----------------------------------------------------------------------------

export interface PackProof { label: string; kind: 'image' | 'video' | 'site'; url: string; thumb: string }
export interface PackCard { id: string; title: string; oneLiner: string; category?: string; canDo: string[]; proofs: PackProof[]; stages: string[]; status: string }
export type PackCatalogState = 'loading' | 'ready' | 'empty' | 'community' | 'unavailable' | 'offline'
export interface PackCatalog { state: PackCatalogState; packs: PackCard[] }

export const ALL_PACK_CATEGORIES = ''
const LEGACY_CATEGORY_KEYS: Record<PackProof['kind'], 'agentiskills.category.interface' | 'agentiskills.category.video' | 'agentiskills.category.3d'> = {
  site: 'agentiskills.category.interface',
  video: 'agentiskills.category.video',
  image: 'agentiskills.category.3d',
}

/** What a known pack is when its catalog entry publishes no category. */
const PACK_ID_CATEGORY: Record<string, '3d' | 'video' | 'site'> = { 'character-3d': '3d', 'video-local': 'video', 'site-builder': 'site' }

/** The category of a known pack that published none — the id's word, ahead of the proofs' kind. */
export function packIdCategory(pack: { id?: string; category?: string }): '3d' | 'video' | 'site' | undefined {
  return !pack.category?.trim() && pack.id && Object.hasOwn(PACK_ID_CATEGORY, pack.id) ? PACK_ID_CATEGORY[pack.id] : undefined
}

export function packCategoryOf(pack: Pick<PackCard, 'category' | 'proofs'> & { id?: string }): string {
  // TODO: remove the id and proof-kind fallbacks once every engine pack publishes its own category.
  return pack.category?.trim() || packIdCategory(pack) || pack.proofs[0]?.kind || 'other'
}

export function packCategoryLabel(category: string, lang: SkillLang): string {
  const normalized = normalizePackSearch(category)
  const legacyKind = normalized === 'interface' ? 'site' : normalized === '3d' || normalized === 'modelagem 3d' || normalized === '3d modeling' ? 'image' : normalized
  const key = LEGACY_CATEGORY_KEYS[legacyKind as PackProof['kind']]
  return key ? skillText(lang, key) : category
}

export function packCategories(packs: readonly PackCard[]): string[] {
  const found = new Map<string, string>()
  for (const pack of packs) {
    const category = packCategoryOf(pack)
    const key = normalizePackSearch(category)
    if (key && !found.has(key)) found.set(key, category)
  }
  return [...found.values()]
}

export function normalizePackSearch(value: string): string {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase().trim()
}

export function filterPackCards(packs: readonly PackCard[], search: string, category: string, lang: SkillLang): PackCard[] {
  const query = normalizePackSearch(search)
  const selectedCategory = normalizePackSearch(category)
  return packs.filter(pack => {
    const packCategory = packCategoryOf(pack)
    if (selectedCategory && selectedCategory !== ALL_PACK_CATEGORIES && normalizePackSearch(packCategory) !== selectedCategory) return false
    const searchable = normalizePackSearch([pack.title, pack.oneLiner, packCategory, packCategoryLabel(packCategory, lang)].join(' '))
    return !query || searchable.includes(query)
  })
}

/** The server's answer → a catalog; anything unexpected is `offline` (a sentence, never a block). */
export function parseCatalog(raw: unknown): PackCatalog {
  if (!raw || typeof raw !== 'object') return { state: 'offline', packs: [] }
  const r = raw as { state?: unknown; packs?: unknown }
  const state = r.state === 'ready' || r.state === 'empty' || r.state === 'community' || r.state === 'unavailable' ? r.state : 'offline'
  const packs = Array.isArray(r.packs) ? r.packs.filter((p): p is PackCard => !!p && typeof p === 'object' && typeof (p as PackCard).id === 'string' && typeof (p as PackCard).title === 'string') : []
  return { state: state === 'ready' && packs.length === 0 ? 'empty' : state, packs: state === 'ready' ? packs : [] }
}

let catalog: PackCatalog = { state: 'loading', packs: [] }
let fetchedAt = 0
let inflight: Promise<void> | null = null
const subs = new Set<() => void>()
const RETRY_MS = 60_000
const emit = () => { for (const s of subs) s() }

export function loadPackCatalog(force = false): Promise<void> {
  if (inflight) return inflight
  const settled = catalog.state === 'ready' || catalog.state === 'empty' || catalog.state === 'community'
  // A settled answer is kept; a failed one is asked again, but at most once a minute.
  if (!force && (settled || (catalog.state !== 'loading' && Date.now() - fetchedAt < RETRY_MS))) return Promise.resolve()
  inflight = (async () => {
    try {
      const res = await fetch('/api/fleet/packs/catalog')
      catalog = res.ok ? parseCatalog(await res.json().catch(() => null)) : { state: 'offline', packs: [] }
    } catch { catalog = { state: 'offline', packs: [] } }
    fetchedAt = Date.now()
    inflight = null
    emit()
  })()
  return inflight
}

export function usePackCatalog(): PackCatalog {
  return useSyncExternalStore(
    cb => { subs.add(cb); void loadPackCatalog(); return () => { subs.delete(cb) } },
    () => catalog,
    () => catalog,
  )
}

/** Tests only. */
export function __setPackCatalogForTests(c: PackCatalog): void { catalog = c; fetchedAt = Date.now(); emit() }

export const packTitleOf = (packs: readonly PackCard[], id: string): string => packs.find(p => p.id === id)?.title ?? id

// ---- the picker -------------------------------------------------------------------------------------------------

export function toggleDraft(draft: readonly string[], id: string): string[] {
  return draft.includes(id) ? draft.filter(x => x !== id) : [...draft, id]
}
export function selectionSummary(n: number, lang: SkillLang): string {
  return n === 0 ? skillText(lang, 'agentiskills.none') : skillText(lang, n === 1 ? 'agentiskills.one' : 'agentiskills.many', { n })
}
export function addLabel(n: number, lang: SkillLang): string {
  return n ? skillText(lang, 'agentiskills.addN', { n }) : skillText(lang, 'agentiskills.add')
}
/** Mockup v3: [Adicionar] is off only when nothing is picked AND nothing was attached (OK with 0 clears the chips). */
export const addDisabled = (draft: number, chosen: number): boolean => draft === 0 && chosen === 0
/** Chips only for ids the catalog still carries (a stale draft must not send a pack that no longer exists). */
export const keptChips = (chips: readonly string[], packs: readonly PackCard[]): string[] => chips.filter(id => packs.some(p => p.id === id))
/**
 * The composer's prompt request. The chosen packs ride as METADATA (`packs: [ids]`, read by the server's
 * `EnginePacks.userTurn`) and NEVER as words in `text`: the text is exactly what the person typed.
 * `SessionChat` sends through this and nothing else (pinned by `SessionChat.packsMetadata.lint.test.ts`).
 */
export function promptActRequest<E extends object>(id: string, text: string, extra: E, packs: readonly string[]):
  { id: string; action: 'prompt'; text: string; packs?: string[] } & E {
  return { id, action: 'prompt', text, ...extra, ...(packs.length ? { packs: [...packs] } : {}) }
}

// ---- the suggestion card (0.2 §B) ------------------------------------------------------------------------------

export interface PackSuggestion { packId: string; reason: string; at: string; card: PackCard | null; answer?: 'accepted' | 'declined' }
export interface PackActive { packId: string; title: string; by: 'user' | 'agent' | 'leader'; stage?: string; index?: number; of: number; done: boolean; since?: string }
export interface SessionPacks { suggestions: PackSuggestion[]; active: PackActive[] }

export function parseSessionPacks(raw: unknown): SessionPacks {
  if (!raw || typeof raw !== 'object') return { suggestions: [], active: [] }
  const r = raw as { suggestions?: unknown; active?: unknown }
  return {
    suggestions: Array.isArray(r.suggestions) ? r.suggestions.filter((s): s is PackSuggestion => !!s && typeof (s as PackSuggestion).packId === 'string') : [],
    active: Array.isArray(r.active) ? r.active.filter((a): a is PackActive => !!a && typeof (a as PackActive).packId === 'string') : [],
  }
}

/**
 * Which assistant turn a card belongs to: the LAST assistant turn recorded at or before the suggestion (+ a few seconds
 * of clock slack — the tool call and its turn are written moments apart), else the last assistant turn. Index → cards.
 */
export function placeSuggestions(turns: readonly { role: string; at?: string }[], suggestions: readonly PackSuggestion[], slackMs = 10_000): Map<number, PackSuggestion[]> {
  const out = new Map<number, PackSuggestion[]>()
  const assistants = turns.map((t, i) => ({ t, i })).filter(x => x.t.role === 'assistant')
  if (assistants.length === 0) return out
  for (const s of suggestions) {
    const at = Date.parse(s.at)
    let pick = assistants[assistants.length - 1]!.i
    if (Number.isFinite(at)) {
      const before = assistants.filter(x => { const ta = Date.parse(x.t.at ?? ''); return Number.isFinite(ta) && ta <= at + slackMs })
      if (before.length) pick = before[before.length - 1]!.i
    }
    out.set(pick, [...(out.get(pick) ?? []), s])
  }
  return out
}

/** The words a click sends (the person's turn); the structured answer rides as `packAnswer`. */
export function answerText(title: string, accepted: boolean, lang: SkillLang): string {
  return skillText(lang, accepted ? 'agentiskills.useText' : 'agentiskills.declineText', { title })
}

// ---- the running pill (0.2 §C) ---------------------------------------------------------------------------------

/** `stage` is '' when there is nothing true to say after the status (the pill then draws no trailing " · "). */
export interface PillParts { title: string; status: string; stage: string; dots: ('on' | 'cur' | '')[] }

/** "há 12 min" / "12 min ago" since `since`; '' when the instant is unknown. Minutes round DOWN, never ahead. */
export function elapsedLabel(since: string | undefined, nowMs: number, lang: SkillLang): string {
  const t = since ? Date.parse(since) : NaN
  if (!Number.isFinite(t)) return ''
  const min = Math.max(0, Math.floor((nowMs - t) / 60_000))
  if (min < 1) return skillText(lang, 'agentiskills.elapsed.now')
  if (min < 60) return skillText(lang, 'agentiskills.elapsed.min', { n: String(min) })
  return skillText(lang, 'agentiskills.elapsed.h', { h: String(Math.floor(min / 60)), m: String(min % 60) })
}

/**
 * What the running pill says — and it never claims progress nobody reported (owner 29/11: the pill sat on
 * "começando" over five empty dashes for an hour while the work went on). No stage reported yet → "em execução" +
 * the elapsed time and NO dashes (an empty track reads as "stuck at zero", which is a measurement we do not have);
 * a stage reported → "<stage> (n/m)" with the track; done → the dashes that were actually reached, all of them only
 * when the last stage was reported.
 */
export function pillParts(a: PackActive, lang: SkillLang, nowMs: number = Date.now()): PillParts {
  const of = Math.max(0, a.of)
  const i = a.index && a.index > 0 && a.stage ? Math.min(a.index, of || a.index) : 0
  const track = (cur: boolean) => i === 0 ? [] : Array.from({ length: of }, (_, k) => (k < i - 1 || (!cur && k === i - 1) ? 'on' : cur && k === i - 1 ? 'cur' : '') as 'on' | 'cur' | '')
  if (a.done) {
    return { title: a.title, status: skillText(lang, 'agentiskills.done'), stage: a.stage && i ? `${a.stage} ✓` : '', dots: track(false) }
  }
  return {
    title: a.title,
    status: skillText(lang, 'agentiskills.running'),
    stage: i ? `${a.stage} (${i}/${of})` : elapsedLabel(a.since, nowMs, lang),
    dots: track(true),
  }
}

export function byLine(by: PackActive['by'], lang: SkillLang): string {
  return skillText(lang, by === 'user' ? 'agentiskills.by.user' : by === 'leader' ? 'agentiskills.by.leader' : 'agentiskills.by.agent')
}
