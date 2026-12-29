/**
 * dataCoverage.ts — PURE. What Settings → Data & sources says: for each assistant, which metrics
 * agentistics measures, how completely, and how fresh the data is.
 *
 * The states come from `HARNESS_CAPABILITIES` (today's surfaces) narrowed by `CAPABILITY_REFINEMENTS`
 * (the canonical model's honest "partial"), never from a hand-written list of assistants. A refinement may
 * turn a legacy `false` into `partial` (the canonical replay measures what the legacy meta could not),
 * and a legacy `true` into `partial` (narrower than its name). Nothing here ever invents a measurement:
 * an unknown figure is "not available", never a zero.
 *
 * Paths, file formats and file names are deliberately absent — the person cannot act on them. What they
 * need to know is whether they can trust the number.
 */
import {
  CAPABILITY_REFINEMENTS, HARNESS_CAPABILITIES, NATIVE_HARNESS_ID, surfaceHarnesses,
  type HarnessId, type SurfaceHarnessId,
} from '@agentistics/core'

export type CoverageState = 'measured' | 'partial' | 'unavailable'

/** The eight metrics the matrix shows, in reading order. Keys of `HarnessCapabilities`. */
export const COVERAGE_METRICS = ['tokens', 'cost', 'model', 'tools', 'agents', 'gitLines', 'activeTime', 'contextWindow'] as const
export type CoverageMetric = typeof COVERAGE_METRICS[number]

export function coverageState(harness: SurfaceHarnessId, metric: CoverageMetric): CoverageState {
  const refined = harness === NATIVE_HARNESS_ID ? undefined : CAPABILITY_REFINEMENTS[harness as HarnessId]?.[metric]
  if (refined) return 'partial'
  return HARNESS_CAPABILITIES[harness][metric] ? 'measured' : 'unavailable'
}

export interface CoverageText { pt: string; en: string }

export const METRIC_LABELS: Record<CoverageMetric, CoverageText> = {
  tokens: { pt: 'Tokens', en: 'Tokens' },
  cost: { pt: 'Custo', en: 'Cost' },
  model: { pt: 'Modelo', en: 'Model' },
  tools: { pt: 'Ferramentas', en: 'Tools' },
  agents: { pt: 'Subagentes', en: 'Subagents' },
  gitLines: { pt: 'Linhas alteradas', en: 'Lines changed' },
  activeTime: { pt: 'Tempo ativo', en: 'Active time' },
  contextWindow: { pt: 'Contexto', en: 'Context' },
}

export const STATE_LABELS: Record<CoverageState, CoverageText> = {
  measured: { pt: 'medido', en: 'measured' },
  partial: { pt: 'parcial', en: 'partial' },
  unavailable: { pt: 'não disponível', en: 'not available' },
}

/** One plain sentence per metric and state: why. Generic on purpose — it never names a file or a format. */
const WHY: Record<CoverageMetric, { partial: CoverageText; unavailable: CoverageText }> = {
  tokens: {
    partial: { pt: 'Medimos parte dos tokens deste assistente; algum contador que ele registra ainda não é lido.', en: 'We measure part of this assistant’s tokens; one counter it records is not read yet.' },
    unavailable: { pt: 'Este assistente não informa quantos tokens usou.', en: 'This assistant does not say how many tokens it used.' },
  },
  cost: {
    partial: { pt: 'O custo é estimado só sobre a parte dos tokens que medimos.', en: 'Cost is estimated only over the part of the tokens we measure.' },
    unavailable: { pt: 'Sem tokens medidos não há como estimar o custo.', en: 'Without measured tokens there is no way to estimate cost.' },
  },
  model: {
    partial: { pt: 'Descobrimos o modelo na maioria das conversas, mas nem sempre.', en: 'We find the model in most conversations, but not always.' },
    unavailable: { pt: 'Este assistente não diz qual modelo usou.', en: 'This assistant does not say which model it used.' },
  },
  tools: {
    partial: { pt: 'Contamos só parte das ferramentas que este assistente usa.', en: 'We count only some of the tools this assistant uses.' },
    unavailable: { pt: 'Este assistente não registra quais ferramentas usou.', en: 'This assistant does not record which tools it used.' },
  },
  agents: {
    partial: { pt: 'Medimos tokens, custo e ferramentas de cada subagente; duração e tipo ainda não.', en: 'We measure each subagent’s tokens, cost and tools; duration and type are not available yet.' },
    unavailable: { pt: 'Este assistente não registra o trabalho de subagentes separado da conversa.', en: 'This assistant does not record subagent work separately from the conversation.' },
  },
  gitLines: {
    partial: { pt: 'As linhas vêm das edições registradas, não do controle de versão, e podem ser só um total.', en: 'Lines come from the recorded edits, not from version control, and may be a single total.' },
    unavailable: { pt: 'Este assistente não registra quantas linhas cada edição mudou.', en: 'This assistant does not record how many lines each edit changed.' },
  },
  activeTime: {
    partial: { pt: 'O tempo ativo é reconstruído a partir das mensagens, com menos precisão.', en: 'Active time is rebuilt from the messages, with less precision.' },
    unavailable: { pt: 'Este assistente não registra quando cada resposta começou e terminou.', en: 'This assistant does not record when each answer started and ended.' },
  },
  contextWindow: {
    partial: { pt: 'Medimos o tamanho da conversa só em parte das respostas.', en: 'We measure the conversation size on only some of the answers.' },
    unavailable: { pt: 'Este assistente não informa o tamanho da conversa a cada resposta.', en: 'This assistant does not report the conversation size on each answer.' },
  },
}

const MEASURED_WHY: CoverageText = { pt: 'Medido em todas as conversas.', en: 'Measured in every conversation.' }

export function coverageWhy(state: CoverageState, metric: CoverageMetric, lang: 'pt' | 'en'): string {
  return (state === 'measured' ? MEASURED_WHY : WHY[metric][state])[lang]
}

export interface CoverageRow {
  harness: SurfaceHarnessId
  cells: { metric: CoverageMetric; state: CoverageState }[]
  /** How many of the eight metrics are fully measured. */
  measured: number
  /** Conversations of this assistant in the data; 0 when none were read yet. */
  conversations: number
  /** Epoch ms of the newest thing read from it, or null when nothing was. */
  lastDataMs: number | null
}

interface SessionLike { harness?: SurfaceHarnessId; start_time?: string; end_time?: string }

function ms(iso: string | undefined): number | null {
  if (!iso) return null
  const t = Date.parse(iso)
  return Number.isFinite(t) ? t : null
}

/** One row per assistant the product knows (from the registry), present or not — a freshly
 *  installed one with no conversation yet is listed saying so, rather than missing. Assistants with data come first. */
export function coverageRows(sessions: readonly SessionLike[], harnesses: readonly SurfaceHarnessId[]): CoverageRow[] {
  const counts = new Map<SurfaceHarnessId, { n: number; last: number | null }>()
  for (const s of sessions) {
    const h = s.harness ?? 'claude'
    const cur = counts.get(h) ?? { n: 0, last: null }
    cur.n += 1
    const t = ms(s.end_time) ?? ms(s.start_time)
    if (t !== null && (cur.last === null || t > cur.last)) cur.last = t
    counts.set(h, cur)
  }
  const order = surfaceHarnesses(harnesses.includes(NATIVE_HARNESS_ID))
  const rows = order.map((harness): CoverageRow => {
    const cells = COVERAGE_METRICS.map(metric => ({ metric, state: coverageState(harness, metric) }))
    const c = counts.get(harness)
    return {
      harness, cells, measured: cells.filter(x => x.state === 'measured').length,
      conversations: c?.n ?? 0, lastDataMs: c?.last ?? null,
    }
  })
  return [...rows.filter(r => r.conversations > 0 || harnesses.includes(r.harness)), ...rows.filter(r => !(r.conversations > 0 || harnesses.includes(r.harness)))]
}

/** "há 2 min" / "2 min ago" — coarse on purpose: the person asks "is it alive?", not "to the second". */
export function freshness(lastMs: number | null, nowMs: number, lang: 'pt' | 'en'): string {
  if (lastMs === null) return lang === 'pt' ? 'sem dados ainda' : 'no data yet'
  const min = Math.max(0, Math.round((nowMs - lastMs) / 60_000))
  const n = min < 1 ? 0 : min < 60 ? min : min < 1440 ? Math.floor(min / 60) : Math.floor(min / 1440)
  const unit = min < 1 ? null : min < 60 ? 'min' : min < 1440 ? 'h' : 'd'
  if (unit === null) return lang === 'pt' ? 'atualizado agora' : 'updated just now'
  const u = unit === 'd' ? (lang === 'pt' ? (n === 1 ? 'dia' : 'dias') : (n === 1 ? 'day' : 'days')) : unit
  return lang === 'pt' ? `atualizado há ${n} ${u}` : `updated ${n} ${u} ago`
}

export function conversationsLabel(n: number, lang: 'pt' | 'en'): string {
  return lang === 'pt' ? `${n} ${n === 1 ? 'conversa' : 'conversas'}` : `${n} ${n === 1 ? 'conversation' : 'conversations'}`
}
