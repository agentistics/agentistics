import React, { useState } from 'react'
import { UnmeasuredPill } from './BenchStyle'
import { Flag, Info, RotateCcw } from 'lucide-react'
import type { ComparisonKey, HistoryTaskRow, ObservedHistory } from '@agentistics/core/benchmark'
import { TabStrip } from '../sessions/formBits'
import { nf, type Lang, type Money } from '../../lib/benchmarkFormat'
import { acceptedText, durationText, historyRowScore, historyTaskRows, matches, moneyText, noVerdictQuality, reworkRows, sessionReworkRows, sizeLabel, type HistorySortKey, type SizeFilter } from '../../lib/benchmarkView'
import { TaskVerdictCell } from './BenchTasks'
import { BoardPager } from '../tasks/BoardPager'
import { BOARD_PAGE_SIZES, DEFAULT_BOARD_PAGE_SIZE, resolveBoardPage } from '../tasks/boardPaging'
import { statusLabel } from '../tasks/copy'
import { useTaskStatuses } from '../../lib/tasks'

const muted: React.CSSProperties = { color: 'var(--text-tertiary)', fontSize: 12, lineHeight: 1.45 }
const card: React.CSSProperties = { background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 14, padding: 14, minWidth: 0 }
const field: React.CSSProperties = { background: 'var(--bg-input, var(--bg-elevated))', border: '1px solid var(--border)', borderRadius: 8, color: 'var(--text-primary)', padding: '5px 10px', fontSize: 13, minWidth: 0 }
const SIZES: readonly SizeFilter[] = ['all', 'S', 'M', 'L']

const dash = '—'

/**
 * "Custo do retrabalho": what one extra QA round cost, by piece size, with n per bucket. It replaces the "1 round × 2+" and "1 session × 5+"
 * cards in the verdict area: their sides are defined by the outcome, so a verdict over them is structural. Same card, table and pill as "Por tarefa".
 */
export function BenchRework({ history, lang, money }: { history: ObservedHistory | null; lang: Lang; money: Money }) {
  const pt = lang === 'pt'
  const rows = reworkRows(history, lang, money), sess = sessionReworkRows(history, lang, money)
  const unm = (why: string) => <UnmeasuredPill lang={lang} testId="benchmark-rework-unmeasured" title={why} />
  const few = pt ? 'Menos de 3 peças medidas em um dos lados deste tamanho.' : 'Fewer than 3 measured pieces on one side of this size.'
  const cell = (v: string | null) => v === null ? unm(few) : v
  return <section style={card} data-testid="benchmark-rework" aria-label={pt ? 'Custo do retrabalho' : 'Cost of rework'}>
    <h3 className="bm-sec" style={{ marginBottom: 4 }}><RotateCcw size={15} /> {pt ? 'Custo do retrabalho' : 'Cost of rework'}</h3>
    <p style={{ ...muted, margin: '0 0 8px' }}>{pt ? 'Quanto uma rodada de QA a mais custou, no mesmo tamanho de peça. Não é nota nem veredito: peças com 2+ rodadas são as que deram trabalho.' : 'What one extra QA round cost, within the same piece size. It is not a score or a verdict: pieces with 2+ rounds are the ones that gave trouble.'}</p>
    {rows.length === 0 ? <div data-testid="benchmark-rework-empty" style={muted}>{pt ? 'Nenhuma peça entregue com rodadas de QA registradas neste período.' : 'No delivered piece with recorded QA rounds in this period.'}</div>
      : <div style={{ overflowX: 'auto' }}><table className="bm-tasks"><thead><tr>
        <th>{pt ? 'Tamanho' : 'Size'}</th><th className="bm-num">{pt ? 'Peças (1 rodada × 2+)' : 'Pieces (1 round × 2+)'}</th>
        <th className="bm-num">{pt ? 'Custo: 1 rodada → 2+' : 'Cost: 1 round → 2+'}</th><th className="bm-num">{pt ? 'Rodadas a mais' : 'Extra rounds'}</th>
        <th className="bm-num">{pt ? 'Custo por rodada a mais' : 'Cost per extra round'}</th><th className="bm-num">{pt ? 'Tempo por rodada a mais' : 'Time per extra round'}</th>
      </tr></thead><tbody>
        {rows.map(r => <tr key={r.size} className="bm-t" data-testid="benchmark-rework-row" data-size={r.size}>
          <td data-l={pt ? 'Tamanho' : 'Size'}>{r.size}</td>
          <td className="bm-num" data-l={pt ? 'Peças' : 'Pieces'} title={r.pieces}>{r.n}</td>
          <td className="bm-num" data-l={pt ? 'Custo' : 'Cost'}>{r.costA !== null && r.costB !== null ? `${r.costA} → ${r.costB}` : unm(few)}</td>
          <td className="bm-num" data-l={pt ? 'Rodadas' : 'Rounds'}>{cell(r.rounds)}</td>
          <td className="bm-num" data-l={pt ? 'Por rodada' : 'Per round'}><b>{cell(r.costPerRound)}</b></td>
          <td className="bm-num" data-l={pt ? 'Tempo' : 'Time'}>{cell(r.wallPerRound)}</td>
        </tr>)}
      </tbody></table></div>}
    {sess.length > 0 && <div data-testid="benchmark-rework-sessions" style={{ ...muted, marginTop: 8 }}>
      <strong style={{ color: 'var(--text-primary)' }}>{pt ? '1 sessão → 5+ sessões' : '1 session → 5+ sessions'}</strong>{pt ? ' (custo mediano · peças)' : ' (median cost · pieces)'}: {sess.map(s => `${s.size} ${s.cost} · ${s.n}`).join('; ')}.
    </div>}
    <div style={{ ...muted, fontSize: 11, marginTop: 6 }}>{pt ? 'n por tamanho = peças de 1 rodada × peças de 2+ rodadas. Associação, não causa.' : 'n per size = pieces with 1 round × pieces with 2+ rounds. An association, not a cause.'}</div>
  </section>
}

/** "Por tarefa" over the OBSERVED history: one row per task, a row opens its subtasks. Cost is tokens × price of priced sessions; `*` = some session had no price. */
export function BenchHistoryTasks({ tasks, lang, money, sides = 'qa', initialOpen = null }: { tasks: HistoryTaskRow[]; lang: Lang; money: Money; sides?: ComparisonKey; initialOpen?: string | null }) {
  const pt = lang === 'pt'
  const { statuses } = useTaskStatuses()
  const st = (s: string) => statusLabel(s, lang, statuses)
  const [size, setSize] = useState<SizeFilter>('all')
  const [sort, setSort] = useState<{ key: HistorySortKey; dir: 1 | -1 }>({ key: 'score', dir: 1 })
  const [open, setOpen] = useState<string | null>(initialOpen)
  const [subNeedle, setSubNeedle] = useState('')
  const [pageSize, setPageSize] = useState<number>(DEFAULT_BOARD_PAGE_SIZE)
  const [pageAt, setPageAt] = useState(0)
  const all = historyTaskRows(tasks, { size, needle: '', key: sort.key, dir: sort.dir, sides })
  const pg = resolveBoardPage(all.length, pageSize, pageAt)
  const rows = all.slice(pg.start, pg.end)
  const cost = (v: number | null, partial: boolean) => v === null ? dash : `${moneyText(v, lang, money)}${partial ? '*' : ''}`
  const ms = (v: number | null) => v === null ? dash : durationText(v, lang)
  const q = (v: number | null) => v === null ? dash : nf(v, lang, 0)
  /** The prototype's "um → outro": side A, then side B, "—" for a side with nothing measured. */
  const noData = (why: string) => <UnmeasuredPill lang={lang} testId="benchmark-task-unmeasured" title={why} />
  const whyPieces = pt ? 'Nenhuma peça desta tarefa tem esse número medido.' : 'No piece of this task has this figure measured.'
  /** Both sides empty: show the task's own median (all its pieces), marked as NOT a comparison; only without even that does the column say nothing was measured. */
  const pair = (v: readonly [number | null, number | null], f: (n: number | null, side: 0 | 1 | 2) => string, overall: number | null = null, why = whyPieces) => {
    if (v[0] !== null || v[1] !== null) return `${f(v[0], 0)} → ${f(v[1], 1)}`
    if (overall === null) return noData(why)
    return <span data-testid="benchmark-task-overall" title={pt ? 'Mediana das peças da tarefa inteira. Não é uma comparação: nenhum dos dois lados tem peças medidas.' : 'Median of the whole task\'s pieces. Not a comparison: neither side has measured pieces.'}>{f(overall, 2)} <span style={{ ...muted, fontSize: 10.5 }}>{pt ? 'tarefa' : 'task'}</span></span>
  }
  const whyDefects = pt ? 'Defeitos ainda não são registrados: falta o registro estruturado do QA (defeito, gravidade, peça reaberta).' : 'Defects are not recorded yet: the structured QA record (defect, severity, reopened piece) does not exist.'
  const whyAccepted = pt ? 'Aceita vem da validação do dono (subtarefa concluída): esta tarefa ainda não foi validada.' : 'Accepted comes from the owner\'s validation (subtask done): this task has not been validated yet.'
  const whyQa = pt ? 'Nenhuma rodada de revisão registrada nas peças desta tarefa.' : 'No review round is recorded for this task\'s pieces.'
  const sz = (s: 'S' | 'M' | 'L' | null) => s === null ? dash : sizeLabel(s, lang)
  const head = (key: HistorySortKey, label: string, num = false) =>
    <th className={num ? 'bm-num' : undefined} aria-sort={sort.key === key ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none'}>
      <button type="button" onClick={() => { setPageAt(0); setSort(s => ({ key, dir: s.key === key ? (s.dir === 1 ? -1 : 1) : (key === 'title' ? 1 : -1) })) }}>{label}{sort.key === key ? (sort.dir === 1 ? ' ↑' : ' ↓') : ''}</button></th>
  return <section style={card} data-testid="benchmark-tasks" aria-label={pt ? 'Por tarefa' : 'By task'}>
    <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 8 }}>
      <h3 className="bm-sec"><Flag size={15} /> {pt ? 'Por tarefa' : 'By task'}</h3>
      {tasks.length > 0 && <span style={muted}>{all.length} {pt ? (all.length === 1 ? 'tarefa' : 'tarefas') : (all.length === 1 ? 'task' : 'tasks')}</span>}
      {tasks.length > 0 && <div style={{ marginLeft: 'auto', display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <TabStrip tabs={SIZES} value={size} onPick={v => { setSize(v); setPageAt(0) }} label={s => s === 'all' ? (pt ? 'Todas' : 'All') : sizeLabel(s, lang)} ariaLabel={pt ? 'Tamanho' : 'Size'} natural />
      </div>}
    </div>
    {tasks.length === 0
      ? <div data-testid="benchmark-tasks-empty" style={{ ...muted, padding: '6px 0' }}>{pt ? 'Nenhuma peça entregue com sessão vinculada neste período.' : 'No delivered piece with a linked session in this period.'}</div>
      : <>
        <div style={{ overflowX: 'auto' }}>
          <table className="bm-tasks"><thead><tr>
            {head('title', pt ? 'Tarefa' : 'Task')}<th>{pt ? 'Tamanho' : 'Size'}</th>{head('sessions', pt ? 'Sessões' : 'Sessions', true)}
            {head('cost', pt ? 'Custo' : 'Cost', true)}{head('wall', pt ? 'Tempo' : 'Time', true)}{head('qa', pt ? 'Rodadas QA' : 'QA rounds', true)}
            <th className="bm-num">{pt ? 'Defeitos' : 'Defects'}</th><th>{pt ? 'Aceita' : 'Accepted'}</th>{head('score', pt ? 'Compensou?' : 'Paid off?')}
          </tr></thead><tbody>
            {rows.map(({ task: t, sides: sd }) => {
              const subs = t.subtasks.filter(s => matches(s.title, subNeedle))
              return <React.Fragment key={t.id}>
                <tr className="bm-t" data-testid="benchmark-task-row" data-task={t.id} onClick={() => { setOpen(open === t.id ? null : t.id); setSubNeedle('') }} aria-expanded={open === t.id}>
                  <td><div className="bm-clamp" title={t.title}>{t.title}</div></td><td data-l={pt ? 'Tamanho' : 'Size'}>{sz(t.size)}</td>
                  <td className="bm-num" data-l={pt ? 'Sessões' : 'Sessions'}>{pair(sd.sessions, q, t.overall?.sessions ?? null)}</td>
                  <td className="bm-num" data-l={pt ? 'Custo' : 'Cost'}>{pair(sd.costUSD, (v, i) => cost(v, i === 2 ? (t.overall?.costPartial ?? false) : sd.costPartial[i]), t.overall?.costUSD ?? null)}</td>
                  <td className="bm-num" data-l={pt ? 'Tempo' : 'Time'}>{pair(sd.wallMs, ms, t.overall?.wallMs ?? null)}</td>
                  <td className="bm-num" data-l="QA">{pair(sd.qaRounds, q, t.overall?.qaRounds ?? null, whyQa)}</td>
                  <td className="bm-num" data-l={pt ? 'Defeitos' : 'Defects'}>{pair(sd.defects, q, null, whyDefects)}</td>
                  <td data-l={pt ? 'Aceita' : 'Accepted'} style={{ whiteSpace: 'nowrap' }}>{sd.accepted[0] === null && sd.accepted[1] === null ? noData(whyAccepted) : acceptedText(sd.accepted, lang)}</td>
                  <TaskVerdictCell score={historyRowScore(sd)} lang={lang} noScore={noVerdictQuality(lang)} />
                </tr>
                {open === t.id && <tr className="bm-d" data-testid="benchmark-task-detail"><td className="bm-d" colSpan={9}>
                  <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}><Info size={13} /> {pt ? `${t.pieces} peças, ${t.sessions} sessões${t.lines === null ? '' : `, ${nf(t.lines, lang, 0)} linhas alteradas`}; ${sd.nA} no lado A e ${sd.nB} no lado B.` : `${t.pieces} pieces, ${t.sessions} sessions${t.lines === null ? '' : `, ${nf(t.lines, lang, 0)} lines changed`}; ${sd.nA} on side A and ${sd.nB} on side B.`}</div>
                  <div style={{ marginTop: 8, maxHeight: 340, overflowY: 'auto' }}>
                    <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 4 }}>
                      <strong style={{ color: 'var(--text-primary)' }}>{pt ? 'Subtarefas' : 'Subtasks'}</strong>
                      <input type="search" value={subNeedle} onClick={e => e.stopPropagation()} onChange={e => setSubNeedle(e.target.value)} placeholder={pt ? 'Filtrar subtarefa…' : 'Filter subtask…'} aria-label={pt ? 'Filtrar subtarefa' : 'Filter subtask'} style={{ ...field, width: 170 }} />
                    </div>
                    {subs.length === 0 ? <div style={muted}>{pt ? 'Nenhuma subtarefa com esse nome.' : 'No subtask with that name.'}</div>
                      : subs.map(s => <div key={s.id} data-testid="benchmark-subtask-row" style={{ display: 'flex', gap: 12, flexWrap: 'wrap', padding: '4px 0', borderTop: '1px solid var(--border)' }}>
                        <span style={{ flex: '1 1 220px', color: 'var(--text-primary)' }}>{s.title}</span>
                        <span>{sz(s.size)}</span><span>{s.sessions} {pt ? (s.sessions === 1 ? 'sessão' : 'sessões') : (s.sessions === 1 ? 'session' : 'sessions')}</span><span>{cost(s.costUSD, s.costPartial)}</span><span>{ms(s.wallMs)}</span>
                        <span>QA {q(s.qaRounds)}</span><span>{st(s.status)}</span>
                      </div>)}
                  </div>
                </td></tr>}
              </React.Fragment>
            })}
          </tbody></table>
        </div>
        {all.length > BOARD_PAGE_SIZES[0] && <BoardPager info={pg} pageSize={pageSize} lang={lang} onPage={setPageAt} onPageSize={n => { setPageSize(n); setPageAt(0) }} />}
        <div data-testid="benchmark-sides" style={{ ...muted, fontSize: 11, marginTop: 6 }}>
          {pt ? 'Cada coluna mostra os dois lados: "um → outro". Clique na linha para ver as subtarefas.' : 'Each column shows both sides: "one → other". Click a row for its subtasks.'}
        </div>
      </>}
  </section>
}
