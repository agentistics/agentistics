/**
 * Explicit, one-message task registration; absence never authorizes a board write.
 *
 * CHAT.TAREFA-ALTERNAR (owner, 2026-12-01): the composer's clipboard is an on/off switch, not a form. An empty
 * `{}` is the ordinary request — priority and due date come from the message itself (`composerTaskHints`) and,
 * where the message is silent, the session's LEADER decides them (the subtask is flagged `triage`). The two
 * optional fields stay so an older client and a scripted caller can still state them outright.
 */
export interface ComposerTaskOptions {
  priority?: ComposerTaskPriority
  /** ISO calendar day, optionally followed by local wall-clock time (YYYY-MM-DDTHH:mm). */
  dueDate?: string
}
export type ComposerTaskPriority = 'urgent' | 'high' | 'medium' | 'low'
const PRIORITIES: readonly ComposerTaskPriority[] = ['urgent', 'high', 'medium', 'low']

function validDay(day: string): boolean {
  const ms = Date.parse(day + 'T12:00:00Z')
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === day
}

export function validComposerTask(value: unknown): value is ComposerTaskOptions {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const v = value as Record<string, unknown>
  if (v.priority !== undefined && !PRIORITIES.includes(v.priority as ComposerTaskPriority)) return false
  if (v.dueDate === undefined) return true
  if (typeof v.dueDate !== 'string' || !/^\d{4}-\d{2}-\d{2}(?:T(?:[01]\d|2[0-3]):[0-5]\d)?$/.test(v.dueDate)) return false
  return validDay(v.dueDate.slice(0, 10))
}

/** The calendar's own day rule (BRT): the same day on a UTC server and on a São Paulo laptop. */
function brtDay(ms: number): string {
  return new Date(ms).toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' })
}
function addDays(day: string, n: number): string {
  const d = new Date(Date.parse(day + 'T12:00:00Z') + n * 86_400_000)
  return d.toISOString().slice(0, 10)
}

const fold = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()

/**
 * PURE: what the message itself SAYS about priority and due date. Only explicit statements count — a word that
 * merely appears ("alta" in "alta disponibilidade") is not a priority, and a date with no deadline word in front
 * of it ("o log de 05/12") is not a due date. Silence is `{}`, never a guess: the leader decides those.
 */
export function composerTaskHints(text: string, nowMs: number): { priority?: ComposerTaskPriority; dueDate?: string } {
  const t = fold(text)
  const out: { priority?: ComposerTaskPriority; dueDate?: string } = {}
  if (/\burgent[ea]?\b|\burgencia\b|\basap\b/.test(t)) out.priority = 'urgent'
  else {
    const named = /\bprioridade\s*(?:[:=]\s*|e\s+|eh\s+)?(alta|media|baixa)\b|\b(alta|media|baixa)\s+prioridade\b|\bpriority\s*(?:[:=]\s*|is\s+)?(high|medium|low)\b|\b(high|medium|low)\s+priority\b/.exec(t)
    const word = named ? (named[1] ?? named[2] ?? named[3] ?? named[4]) : undefined
    if (word) out.priority = ({ alta: 'high', high: 'high', media: 'medium', medium: 'medium', baixa: 'low', low: 'low' } as const)[word as 'alta']
  }
  const today = brtDay(nowMs)
  // A deadline word, then the day: "até 05/12", "prazo: 2026-12-05", "para amanhã", "due tomorrow", "by 12/05".
  const lead = String.raw`(?:\bate(?:\s+(?:o\s+dia|dia))?|\bprazo(?:\s+(?:ate|para|e|eh))?\s*:?|\bentrega(?:r)?\s+(?:ate|em|para)|\bpara(?:\s+o\s+dia)?|\bdue(?:\s+(?:date|on|by))?\s*:?|\bdeadline\s*:?|\bby)\s+`
  const rel = new RegExp(lead + String.raw`(hoje|today|amanha|tomorrow|depois\s+de\s+amanha)\b`).exec(t)
  const iso = new RegExp(lead + String.raw`(\d{4})-(\d{2})-(\d{2})\b`).exec(t)
  const dm = new RegExp(lead + String.raw`(\d{1,2})/(\d{1,2})(?:/(\d{2}|\d{4}))?\b`).exec(t)
  if (rel) {
    const w = rel[1]!.replace(/\s+/g, ' ')
    out.dueDate = addDays(today, w === 'hoje' || w === 'today' ? 0 : w === 'depois de amanha' ? 2 : 1)
  } else if (iso && validDay(`${iso[1]}-${iso[2]}-${iso[3]}`)) {
    out.dueDate = `${iso[1]}-${iso[2]}-${iso[3]}`
  } else if (dm) {
    // dd/mm — the owner writes dates the Brazilian way. No year: this year, or next when that day already passed.
    const d = dm[1]!.padStart(2, '0'), m = dm[2]!.padStart(2, '0')
    let y = dm[3] ? (dm[3].length === 2 ? `20${dm[3]}` : dm[3]) : today.slice(0, 4)
    if (!dm[3] && `${y}-${m}-${d}` < today) y = String(Number(y) + 1)
    if (validDay(`${y}-${m}-${d}`)) out.dueDate = `${y}-${m}-${d}`
  }
  return out
}

/** The columns a registration had to fill by default — the leader's to-do on that subtask. */
export type ComposerTriageField = 'priority' | 'dueDate'
