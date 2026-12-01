/**
 * packs-web.ts — J.7 P1: what the web is told about Agentiskills (the engine's capability packs).
 *
 * THE WEB SEES PUBLIC METADATA ONLY, BY CONSTRUCTION. Every card the engine hands over goes through
 * `projectPackCard`, which COPIES the named public keys (`id title oneLiner canDo proofs stages status`) and nothing
 * else — so a pack's text, a reference, an encoded blob or a canary the engine might ever put on an entry cannot reach
 * a payload by being present. A proof URL that is not http(s) (or is the catalog's `TODO`) becomes no link.
 *
 * Three doors, all under `/api/fleet` (the `localShell` capability, authenticated):
 *   GET /api/fleet/packs/catalog       → `{state, packs}` — ready | empty | community | unavailable
 *   GET /api/fleet/packs?id=<session>  → `{suggestions, active}` — the cards the session asked for + the running pill
 * A suggestion's click is NOT a door of its own: it is a `prompt` with `packAnswer` (fleet-web), which the engine
 * records (`EnginePacks.userTurn`); `noteAnswer` keeps the answer here so the card shows it.
 *
 * The chips on a SENT bubble: the host types the engine's one load line in front of the person's text. That line is
 * noted in `packTurnBook` (line → ids, bounded, in memory) — and after a restart recognised by the engine's own pure
 * `turnLine` (`engineLineLookup`, exact match only) — and `annotatePackTurns` strips it back off a user turn and
 * states the ids on `ChatTurn.packs`: the harness saw the line, the person sees their words and the chips.
 */
import type { ChatTurn } from '@agentistics/core'

export const PACK_ID_RE = /^[a-z0-9][a-z0-9-]{1,39}$/

export interface PackProofView { label: string; kind: 'image' | 'video' | 'site'; url: string; thumb: string }
export interface PackCard {
  id: string
  title: string
  oneLiner: string
  category: string
  canDo: string[]
  proofs: PackProofView[]
  stages: string[]
  status: string
}
export type PackCatalogState = 'ready' | 'empty' | 'community' | 'unavailable'
export interface PackCatalogPayload { state: PackCatalogState; packs: PackCard[] }

export interface PackActiveView { packId: string; title: string; by: 'user' | 'agent' | 'leader'; stage?: string; index?: number; of: number; done: boolean; /** when it was loaded (ISO) — the pill's elapsed time while no stage was reported */ since?: string }
export interface PackSuggestionView { packId: string; reason: string; at: string; card: PackCard | null; answer?: 'accepted' | 'declined' }
export interface PackSessionPayload { suggestions: PackSuggestionView[]; active: PackActiveView[] }

const str = (v: unknown, max: number): string | null => typeof v === 'string' ? v.slice(0, max) : null
const strs = (v: unknown, maxItems: number, maxLen: number): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, maxItems).map(x => x.slice(0, maxLen)) : []
/** Only an absolute http(s) URL is a link; `TODO`, a `javascript:`/`data:` URL or junk is no link at all. */
function httpUrl(v: unknown): string {
  if (typeof v !== 'string' || v.length > 2000) return ''
  try { const u = new URL(v); return u.protocol === 'https:' || u.protocol === 'http:' ? v : '' } catch { return '' }
}
const KINDS = new Set(['image', 'video', 'site'])

/** One catalog entry → its public card, or null when it is not one. Copies named keys only. */
export function projectPackCard(e: unknown): PackCard | null {
  if (!e || typeof e !== 'object') return null
  const r = e as Record<string, unknown>
  const id = str(r.id, 40)
  const title = str(r.title, 120)
  if (!id || !PACK_ID_RE.test(id) || !title) return null
  const proofs = (Array.isArray(r.proofs) ? r.proofs : []).slice(0, 8).flatMap((p): PackProofView[] => {
    if (!p || typeof p !== 'object') return []
    const q = p as Record<string, unknown>
    const label = str(q.label, 120)
    if (!label) return []
    const kind = typeof q.kind === 'string' && KINDS.has(q.kind) ? q.kind as PackProofView['kind'] : 'site'
    return [{ label, kind, url: httpUrl(q.url), thumb: httpUrl(q.thumb) }]
  })
  return {
    id,
    title,
    oneLiner: str(r.oneLiner, 300) ?? '',
    category: str(r.category, 80)?.trim() ?? '',
    canDo: strs(r.canDo, 8, 200),
    proofs,
    stages: strs(r.stages, 12, 60),
    status: str(r.status, 20) ?? '',
  }
}

export interface PackCatalogInput {
  present: boolean
  reason?: string
  packs?: { catalog(): unknown[] } | undefined
}

/** What the picker draws. Community → the disabled icon; empty/unavailable → a sentence, never a block. */
export function packCatalogPayload(input: PackCatalogInput): PackCatalogPayload {
  if (!input.present) return { state: input.reason === 'community-build' ? 'community' : 'unavailable', packs: [] }
  if (!input.packs) return { state: 'empty', packs: [] }
  let raw: unknown[]
  try { raw = input.packs.catalog() } catch { return { state: 'unavailable', packs: [] } }
  const packs = (Array.isArray(raw) ? raw : []).map(projectPackCard).filter((c): c is PackCard => c !== null)
  return { state: packs.length ? 'ready' : 'empty', packs }
}

function projectActive(a: unknown): PackActiveView | null {
  if (!a || typeof a !== 'object') return null
  const r = a as Record<string, unknown>
  const packId = str(r.packId, 40)
  if (!packId || !PACK_ID_RE.test(packId)) return null
  const by = r.by === 'user' || r.by === 'leader' ? r.by : 'agent'
  const stage = str(r.stage, 60)
  const index = typeof r.index === 'number' && Number.isFinite(r.index) ? r.index : undefined
  const of = typeof r.of === 'number' && Number.isFinite(r.of) ? r.of : 0
  const sinceRaw = str(r.since, 40)
  const since = sinceRaw && Number.isFinite(Date.parse(sinceRaw)) ? sinceRaw : null
  return {
    packId, title: str(r.title, 120) ?? packId, by,
    ...(stage !== null ? { stage } : {}), ...(index !== undefined ? { index } : {}),
    of, done: r.done === true, ...(since ? { since } : {}),
  }
}

export interface PackSessionInput {
  packs?: { catalog(): unknown[]; suggestions(id: string): unknown[]; activeAll(): Record<string, unknown[]> } | undefined
  /** The ids the session is known by (managed id first, then its conversation id). */
  ids: string[]
  /** `${sessionId}\0${packId}` → the person's answer (`noteAnswer`). */
  answers: ReadonlyMap<string, 'accepted' | 'declined'>
}

/** The cards a session asked for and the packs it runs. Never throws; a broken engine is "nothing". */
export function packSessionPayload(input: PackSessionInput): PackSessionPayload {
  const p = input.packs
  if (!p) return { suggestions: [], active: [] }
  const safe = <T>(f: () => T, d: T): T => { try { return f() } catch { return d } }
  const cards = new Map(safe(() => p.catalog(), [] as unknown[]).map(projectPackCard).filter((c): c is PackCard => !!c).map(c => [c.id, c]))
  const all = safe(() => p.activeAll(), {} as Record<string, unknown[]>)
  const key = input.ids.find(id => Array.isArray(all?.[id]) && all[id]!.length > 0)
  const active = key ? all[key]!.map(projectActive).filter((a): a is PackActiveView => !!a) : []
  const running = new Set(active.map(a => a.packId))
  const seen = new Set<string>()
  const suggestions: PackSuggestionView[] = []
  for (const id of input.ids) {
    for (const s of safe(() => p.suggestions(id), [] as unknown[])) {
      if (!s || typeof s !== 'object') continue
      const r = s as Record<string, unknown>
      const packId = str(r.packId, 40)
      if (!packId || !PACK_ID_RE.test(packId)) continue
      const at = str(r.at, 40) ?? ''
      if (seen.has(`${packId}\0${at}`)) continue
      seen.add(`${packId}\0${at}`)
      const answer = input.answers.get(`${input.ids[0]}\0${packId}`) ?? (running.has(packId) ? 'accepted' : undefined)
      suggestions.push({ packId, reason: str(r.reason, 300) ?? '', at, card: cards.get(packId) ?? null, ...(answer ? { answer } : {}) })
    }
  }
  return { suggestions, active }
}

/** Process memory of the person's answers: the engine records them; this only lets the card say which. */
const answers = new Map<string, 'accepted' | 'declined'>()
export function noteAnswer(sessionId: string, packId: string, accepted: boolean): void {
  if (!sessionId || !PACK_ID_RE.test(packId)) return
  answers.set(`${sessionId}\0${packId}`, accepted ? 'accepted' : 'declined')
  if (answers.size > 2000) answers.delete(answers.keys().next().value as string)
}
export function packAnswers(): ReadonlyMap<string, 'accepted' | 'declined'> { return answers }

// ---- the chips on a sent bubble -------------------------------------------------------------------------------

export interface PackTurnBook {
  note(line: string, packs: readonly string[]): void
  lookup(line: string): string[] | null
  entries(): [string, string[]][]
}

export function createPackTurnBook(max = 300, initial: [string, string[]][] = []): PackTurnBook {
  const m = new Map<string, string[]>()
  for (const [l, p] of initial) if (typeof l === 'string' && Array.isArray(p)) m.set(l, p.filter(x => typeof x === 'string' && PACK_ID_RE.test(x)))
  return {
    note(line, packs) {
      const ids = [...new Set(packs)].filter(x => PACK_ID_RE.test(x))
      if (!line || line.includes('\n') || ids.length === 0) return
      m.delete(line)
      m.set(line, ids)
      while (m.size > max) m.delete(m.keys().next().value as string)
    },
    lookup: line => m.get(line) ?? null,
    entries: () => [...m],
  }
}

/** A user turn that OPENS with noted load lines: those lines out, their ids on `packs`. Anything else untouched. */
export function annotatePackTurns(turns: ChatTurn[], lookup: (line: string) => string[] | null): ChatTurn[] {
  return turns.map(turn => {
    if (turn.role !== 'user' || !turn.text) return turn
    const lines = turn.text.split('\n')
    const ids: string[] = []
    let n = 0
    while (n < lines.length - 1) {
      const hit = lookup(lines[n]!)
      if (!hit) break
      for (const id of hit) if (!ids.includes(id)) ids.push(id)
      n++
    }
    if (n === 0) return turn
    return { ...turn, text: lines.slice(n).join('\n'), packs: ids }
  })
}

/** The process's book (memory only: lines + ids, no person's text). After a restart `engineLineLookup` takes over. */
const book: PackTurnBook = createPackTurnBook()
export function packTurnBook(): PackTurnBook { return book }

/**
 * A line the ENGINE would have written, recognised without any record: the catalog ids it names (in the order it
 * names them) are handed back to the engine's own PURE `turnLine`, and only an EXACT match counts. That is what keeps
 * chips on a bubble sent before a restart — and it can never strip a line the engine did not write.
 */
export function engineLineLookup(packs: { catalog(): unknown[]; turnLine(ids: string[], lang: 'pt' | 'en'): string | null } | undefined): (line: string) => string[] | null {
  if (!packs) return () => null
  let ids: string[] = []
  try { ids = (packs.catalog() ?? []).map(projectPackCard).filter((c): c is PackCard => !!c).map(c => c.id) } catch { return () => null }
  return line => {
    if (!line.startsWith('[') || line.length > 600) return null
    const named = ids.filter(id => line.includes(id)).sort((a, b) => line.indexOf(a) - line.indexOf(b))
    if (named.length === 0) return null
    try {
      for (const l of ['pt', 'en'] as const) if (packs.turnLine(named, l) === line) return named
    } catch { /* an engine that throws recognises nothing */ }
    return null
  }
}

/** The book first (this process typed it), then the engine's own line. */
export function packLineLookup(packs: Parameters<typeof engineLineLookup>[0]): (line: string) => string[] | null {
  const engineSide = engineLineLookup(packs)
  return line => book.lookup(line) ?? engineSide(line)
}

/**
 * REWIND of a message sent with chips: the harness's FIRST line of that prompt is the load line, not the person's
 * words (the menu row claude draws is that first line), so the anchor the rewind compares rows against is the load
 * line that was typed for exactly these ids — the newest noted one (this process typed it), else the engine's own
 * PURE `turnLine` in the current language. Null when nothing can be named: the caller keeps the person's text.
 */
export function packRewindAnchor(
  packs: readonly string[],
  lang: 'pt' | 'en',
  noted: readonly [string, string[]][],
  engine: { turnLine(ids: string[], lang: 'pt' | 'en'): string | null } | undefined,
): string | null {
  const ids = packs.filter(id => PACK_ID_RE.test(id))
  if (ids.length === 0) return null
  const same = (a: readonly string[]) => a.length === ids.length && a.every((x, i) => x === ids[i])
  for (let i = noted.length - 1; i >= 0; i--) if (same(noted[i]![1])) return noted[i]![0]
  try { return engine?.turnLine([...ids], lang) ?? null } catch { return null }
}

/**
 * PACKS.BALAO-PENDENTE — the chips a message typed with `packLine` in front will show once DELIVERED, read through the
 * very lookup the delivered bubble is annotated with, so the pending bubble can never show a different set. Ids only.
 */
export function packIdsOfLine(packLine: string | null, lookup: (line: string) => string[] | null = book.lookup): string[] {
  if (!packLine) return []
  const ids: string[] = []
  for (const line of packLine.split('\n')) for (const id of lookup(line) ?? []) if (!ids.includes(id)) ids.push(id)
  return ids
}

/** The load line fleet-web typed is made of the engine's lines, one per `\n`; each names the ids it was built for. */
export function notePackLines(packLine: string, req: { packs?: string[]; packAnswer?: { packId: string; accepted: boolean } }): void {
  const lines = packLine.split('\n').filter(Boolean)
  const b = book
  for (const line of lines) {
    const ids = [...(req.packs ?? []), ...(req.packAnswer?.accepted ? [req.packAnswer.packId] : [])].filter(id => line.includes(id))
    if (ids.length) b.note(line, ids)
  }
}
