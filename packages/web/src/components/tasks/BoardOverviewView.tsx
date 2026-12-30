/**
 * BoardOverviewView — the DEFAULT view of the board: what the work is costing.
 *
 * The kanban answers "which column is full", which is a tracking question. This answers "what is my
 * work costing me", which is the question the product exists for — so it opens here.
 *
 * Every card states TWO things, always: what the number MEANS (`help`, one line, always present —
 * the same rule `TOKEN_KINDS`'s `help` field applies to a token total, applied here to every KPI) and,
 * only when the population behind it is incomplete, WHY (`gap` — a task nobody could price, a metric
 * no linked session reported). A number with no account of what it counts reads as a fault; a gap left
 * unstated is a number that looks like a measurement and is not.
 *
 * Related metrics are grouped under a section heading (Delivery / Cost / Volume) rather than left as
 * one undifferentiated grid, and the whole screen — cards, chart and ranked lists — reflows to a
 * single narrow column under `useIsMobile()`, per this repo's mobile rule.
 */

import { useMemo, type ReactNode } from 'react'
import { useOutletContext } from 'react-router-dom'
import { CircleDashed, CircleCheck, CircleSlash, Coins, Timer, Activity } from 'lucide-react'
import type { TaskStatusDef } from '@agentistics/core'
import {
  NA, fmtInt, fmtTokens, harnessColor, liveStatusOrder, microLabel, numeric, statusStyle, surface,
} from './board'
import { useMoney } from './money'
import { fmtDuration, type BoardOverview, type Bucket } from '../../lib/tasks'
import { ActivityChart } from '../ActivityChart'
import { toBoardChartData } from '../../lib/boardActivity'
import { useIsMobile } from '../../hooks/useIsMobile'
import type { AppContext } from '../../lib/app-context'

/** A section heading over a group of related cards — bolder than a card's own `microLabel`, so the
 *  grouping reads at a glance instead of only through the gap between grids. */
const sectionLabel = {
  fontSize: 11,
  fontWeight: 650 as const,
  color: 'var(--text-secondary)',
  textTransform: 'uppercase' as const,
  letterSpacing: '0.04em',
}

type Lang = 'pt' | 'en'
const plural = (n: number, one: string, many: string) => (n === 1 ? one : many)

/** Every word this screen prints, in both languages — one table, so a pt reader never meets a fixed English label. */
function copyOf(lang: Lang) {
  const pt = lang === 'pt'
  return {
    sections: { task: pt ? 'Tarefa' : 'Task', cost: pt ? 'Custo' : 'Cost', volume: pt ? 'Volume' : 'Volume' },
    inFlight: pt ? 'Em andamento' : 'In flight',
    inFlightHelp: pt ? 'Trabalho aberto — ainda não entregue nem abandonado.' : 'Open work — not yet delivered or abandoned.',
    outOf: (n: number) => pt ? `De ${n} ${plural(n, 'tarefa', 'tarefas')} no quadro.` : `Out of ${n} task${n === 1 ? '' : 's'} on the board.`,
    delivered: pt ? 'Entregues' : 'Delivered',
    deliveredHelp: pt ? 'Tarefas concluídas.' : 'Tasks marked done.',
    abandoned: (n: number) => pt
      ? `Mais ${n} ${plural(n, 'tarefa abandonada', 'tarefas abandonadas')} — não contam como entregues.`
      : `${n} more task${n === 1 ? '' : 's'} abandoned — not counted as delivered.`,
    avgTime: pt ? 'Tempo médio de entrega' : 'Avg delivery time',
    avgTimeHelp: pt ? 'Tempo médio, no relógio, da criação da tarefa até ela ser entregue.' : "Mean wall-clock time from a task's creation to its task.",
    avgTimeNone: pt ? 'Nada entregue ainda — uma tarefa aberta não tem duração.' : 'Nothing delivered yet — an open task has no duration.',
    avgCost: pt ? 'Custo médio / tarefa' : 'Avg cost / task',
    avgCostDeliveredHelp: pt ? 'Gasto médio das tarefas entregues que puderam ser precificadas.' : 'Mean spend across delivered tasks that could be priced.',
    avgCostAllHelp: pt ? 'Gasto médio de todas as tarefas precificadas, abertas ou entregues.' : 'Mean spend across every priced task, open or delivered.',
    nothingDelivered: pt ? 'Nada entregue ainda.' : 'Nothing delivered yet.',
    noneDeliveredPriced: pt ? 'Nenhuma tarefa entregue pôde ser precificada.' : 'None of the delivered tasks could be priced.',
    total: pt ? 'Total gasto' : 'Total spent',
    totalHelp: (tokens: string) => pt ? `Soma de todas as tarefas precificadas — ${tokens} tokens no total.` : `Sum across every priced task — ${tokens} tokens in total.`,
    rounds: pt ? 'Rodadas / tarefa' : 'Rounds / task',
    roundsHelp: pt ? 'Média de turnos do usuário por tarefa, só nas sessões vinculadas que informaram turnos.' : 'Mean user turns per task, counting only linked sessions that reported a turn count.',
    roundsNone: pt ? 'Nenhuma sessão vinculada informou turnos ainda.' : 'No linked session has reported a turn count yet.',
    sessionsPer: pt ? 'Sessões / tarefa' : 'Sessions / task',
    sessionsPerHelp: pt ? 'Média de conversas distintas por tarefa — acima de 1 significa que o trabalho passou de uma conversa.' : 'Mean distinct conversations per task — above 1 means the work outgrew one conversation.',
    sessionsPerNone: pt ? 'Ainda não há tarefas no quadro.' : 'No task on the board yet.',
    filed: pt ? 'Sessões vinculadas' : 'Sessions filed',
    filedHelp: pt ? 'Conversas distintas vinculadas a todas as tarefas do quadro; reaberturas contam uma vez.' : 'Distinct conversations filed across every task on the board, reopens counted once.',
    boardGap: (n: number, t: number) => pt
      ? `${n} de ${t} ${plural(t, 'tarefa', 'tarefas')} ${plural(n, 'não tem', 'não têm')} sessões precificadas e ${plural(n, 'ficou', 'ficaram')} de fora.`
      : `${n} of ${t} task${t === 1 ? '' : 's'} have no priced sessions and are excluded.`,
    deliveredGap: (n: number, d: number) => pt
      ? `${n} de ${d} ${plural(d, 'tarefa entregue', 'tarefas entregues')} não ${plural(n, 'pôde', 'puderam')} ser precificada${n === 1 ? '' : 's'}.`
      : `${n} of ${d} delivered task${d === 1 ? '' : 's'} could not be priced.`,
    topModels: pt ? 'Modelos mais usados nas tarefas' : 'Top models across tasks',
    topModelsHelp: pt ? 'Ordenados por tokens em todas as sessões vinculadas. Só contam sessões que informaram o modelo.' : 'Ranked by tokens across every linked session. Only sessions that reported a model are counted.',
    harnesses: 'Harnesses',
    harnessesHelp: pt ? 'Ordenados por tokens em todas as sessões vinculadas, agrupados por harness.' : 'Ranked by tokens across every linked session, grouped by harness.',
    nothingReported: pt ? 'Nenhuma sessão informou.' : 'Nothing reported one.',
    chart: { overlay: pt ? 'Sobrepor tudo' : 'Overlay All', axes: pt ? 'Eixos' : 'Axes', legend: pt ? 'Legenda' : 'Legend', max: pt ? 'máx.' : 'max', empty: pt ? 'Sem dados neste período' : 'No data for this period' },
  }
}

function Big({ label, value, help, gap, icon, accent }: {
  label: string
  value: string
  /** One-line explanation of what this number measures — always shown, never omitted. */
  help: string
  /** A caveat about an incomplete population behind the number — shown only when there is one. */
  gap?: string
  icon?: React.ReactNode
  accent?: boolean
}) {
  const absent = value === NA
  return (
    <div style={{ ...surface, padding: 14, display: 'grid', gap: 4, minWidth: 0 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        {icon}
        <span style={microLabel}>{label}</span>
      </div>
      <div style={{
        fontSize: 24, fontWeight: 650, fontVariantNumeric: 'tabular-nums', lineHeight: 1.1,
        color: absent ? 'var(--text-tertiary)' : accent ? 'var(--anthropic-orange)' : 'var(--text-primary)',
      }}>{value}</div>
      <div style={{ fontSize: 10.5, color: 'var(--text-tertiary)', lineHeight: 1.4 }}>{help}</div>
      {gap && (
        <div style={{ fontSize: 10.5, color: 'var(--text-secondary)', lineHeight: 1.4 }}>{gap}</div>
      )}
    </div>
  )
}

/** A heading over a group of `Big` cards, in the same responsive grid every group shares. */
function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div style={{ display: 'grid', gap: 8 }}>
      <div style={sectionLabel}>{title}</div>
      <div style={{ display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))' }}>
        {children}
      </div>
    </div>
  )
}

function Ranked({ title, help, items, color, empty }: {
  empty: string
  title: string
  help: string
  items: Bucket[]
  color?: (key: string) => string
}) {
  const top = Math.max(...items.map(i => i.tokens ?? 0), 1)
  return (
    <div style={{ ...surface, padding: 14, display: 'grid', gap: 10, minWidth: 0 }}>
      <div style={{ display: 'grid', gap: 3 }}>
        <div style={microLabel}>{title}</div>
        <div style={{ fontSize: 10.5, color: 'var(--text-tertiary)', lineHeight: 1.4 }}>{help}</div>
      </div>
      {items.length === 0
        ? <div style={{ fontSize: 11.5, color: 'var(--text-tertiary)' }}>{empty}</div>
        : items.slice(0, 6).map(i => {
          const pct = i.tokens === null ? 0 : Math.round((i.tokens / top) * 100)
          return (
            <div key={i.key} style={{ display: 'grid', gap: 4 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                <span style={{
                  fontSize: 11.5, color: 'var(--text-secondary)', minWidth: 0,
                  overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                }}>{i.key}</span>
                <span style={{ ...numeric, fontSize: 11.5, flexShrink: 0 }}>
                  {fmtTokens(i.tokens)}
                  <span style={{ color: 'var(--text-tertiary)' }}> · {i.sessions}s</span>
                </span>
              </div>
              <div style={{ height: 5, borderRadius: 3, background: 'var(--bg-elevated)' }}>
                <div style={{
                  width: `${pct}%`, height: '100%', borderRadius: 3,
                  background: color ? color(i.key) : 'var(--anthropic-orange)',
                }} />
              </div>
            </div>
          )
        })}
    </div>
  )
}

/**
 * The board's own activity-over-time chart — reuses `ActivityChart` (the same one the dashboard's
 * heatmap and repo/tag detail pages already draw) rather than a bespoke chart, per this repo's
 * "reuse, don't reinvent" rule. See `lib/boardActivity.ts` for why the three series are all plain
 * counts and never a dollar figure.
 *
 * On mobile the metric pills/Overlay/Axes/Legend toggle row is HIDDEN (`hideControls`) and every
 * series is drawn overlaid instead (`forcedOverlay`) — the same locked-compact mode
 * `componentCatalog.tsx`'s own catalog variants already use — because that toggle row's buttons
 * are well under the 44px mobile touch target and a phone-width column has no room for five of
 * them anyway. Overlaying loses nothing: all three series are still visible at once.
 */
function BoardActivity({ daily, isMobile }: { daily: BoardOverview['daily']; isMobile: boolean }) {
  const ctx = useOutletContext<AppContext | null>()
  const theme = ctx?.theme === 'light' ? 'light' : 'dark'
  const chartData = useMemo(() => toBoardChartData(daily), [daily])
  const pt = ctx?.lang === 'pt'
  const chartCopy = copyOf(pt ? 'pt' : 'en').chart
  const labels = pt
    ? { value: 'Sessões iniciadas', sessions: 'Entregues', tools: 'Criadas' }
    : { value: 'Sessions started', sessions: 'Delivered', tools: 'Created' }

  return (
    <div style={{ ...surface, padding: 14, display: 'grid', gap: 8 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <Activity size={13} style={{ color: 'var(--anthropic-orange)' }} />
        <span style={sectionLabel}>{pt ? 'Atividade do quadro ao longo do tempo' : 'Board activity over time'}</span>
      </div>
      <div style={{ fontSize: 10.5, color: 'var(--text-tertiary)', lineHeight: 1.4 }}>
        {pt
          ? 'Sessões iniciadas, tarefas entregues e tarefas criadas, por dia, em todas as tarefas do quadro. Um dia sem atividade fica fora do gráfico, em vez de aparecer como um falso zero.'
          : 'Sessions started, tasks delivered and tasks created, by day, across every task on the board. A day with no board activity is left out of the chart rather than drawn as a false zero.'}
      </div>
      {isMobile ? (
        <ActivityChart data={chartData} theme={theme} height={160} forcedOverlay hideControls metricLabels={labels} copy={chartCopy} lang={pt ? 'pt' : 'en'} />
      ) : (
        <ActivityChart data={chartData} theme={theme} height={220} metricLabels={labels} copy={chartCopy} lang={pt ? 'pt' : 'en'} />
      )}
    </div>
  )
}

export function BoardOverviewView({ o, statuses }: {
  o: BoardOverview
  /** The board's LIVE status list (`lib/tasks.ts`'s `useTaskStatuses`) — `null` while it loads. */
  statuses: readonly TaskStatusDef[] | null
}) {
  const money = useMoney()
  const isMobile = useIsMobile()
  const ctxLang = useOutletContext<AppContext | null>()?.lang

  const c = copyOf(ctxLang === 'pt' ? 'pt' : 'en')
  // The population behind "avg cost / task" and "total spent" is every task on the board; the
  // population behind "avg cost / delivery" is delivered tasks only. Conflating the two used to
  // caption both cards with the same board-wide count, which overstated the gap on the delivered
  // figure whenever an OPEN task (never priced because it never had sessions filed yet) was mixed in.
  const boardGap = o.tasksWithoutCost > 0 ? c.boardGap(o.tasksWithoutCost, o.tasks) : undefined
  const deliveredGap = o.deliveredWithoutCost > 0 ? c.deliveredGap(o.deliveredWithoutCost, o.delivered) : undefined

  return (
    <div style={{ display: 'grid', gap: 16 }}>
      <Section title={c.sections.task}>
        <Big
          label={c.inFlight} value={String(o.inFlight)}
          icon={<CircleDashed size={13} style={{ color: 'var(--anthropic-orange)' }} />}
          help={c.inFlightHelp}
          gap={c.outOf(o.tasks)}
        />
        <Big
          label={c.delivered} value={String(o.delivered)}
          icon={<CircleCheck size={13} style={{ color: 'var(--accent-green)' }} />}
          help={c.deliveredHelp}
          gap={o.abandoned > 0 ? c.abandoned(o.abandoned) : undefined}
        />
        <Big
          label={c.avgTime} value={fmtDuration(o.avgDeliveryMs) ?? NA}
          icon={<Timer size={13} style={{ color: 'var(--accent-blue)' }} />}
          help={c.avgTimeHelp}
          gap={o.avgDeliveryMs === null ? c.avgTimeNone : undefined}
        />
      </Section>

      <Section title={c.sections.cost}>
        <Big
          label={c.avgCost} value={money(o.avgCostPerDelivered, o.deliveredCostByHarness)} accent
          icon={<Coins size={13} style={{ color: 'var(--anthropic-orange)' }} />}
          help={c.avgCostDeliveredHelp}
          gap={o.avgCostPerDelivered === null
            ? (o.delivered === 0 ? c.nothingDelivered : c.noneDeliveredPriced)
            : deliveredGap}
        />
        <Big
          label={c.avgCost} value={money(o.avgCostPerTask, o.costByHarness)}
          icon={<Coins size={13} style={{ color: 'var(--text-tertiary)' }} />}
          help={c.avgCostAllHelp}
          gap={boardGap}
        />
        <Big
          label={c.total} value={money(o.totalCostUSD, o.costByHarness)}
          icon={<Coins size={13} style={{ color: 'var(--text-tertiary)' }} />}
          help={c.totalHelp(fmtTokens(o.totalTokens))}
          gap={boardGap}
        />
      </Section>

      <Section title={c.sections.volume}>
        <Big
          label={c.rounds} value={o.avgRoundsPerTask === null ? NA : o.avgRoundsPerTask.toFixed(1)}
          help={c.roundsHelp}
          gap={o.avgRoundsPerTask === null ? c.roundsNone : undefined}
        />
        <Big
          label={c.sessionsPer} value={o.avgSessionsPerTask === null ? NA : o.avgSessionsPerTask.toFixed(1)}
          help={c.sessionsPerHelp}
          gap={o.avgSessionsPerTask === null ? c.sessionsPerNone : undefined}
        />
        <Big
          label={c.filed} value={fmtInt(o.totalSessions)}
          help={c.filedHelp}
        />
      </Section>

      <div style={{ ...surface, padding: 14, display: 'grid', gap: 8 }}>
        <div style={microLabel}>{ctxLang === 'pt' ? 'Onde o trabalho está' : 'Where the work stands'}</div>
        <div style={{ fontSize: 10.5, color: 'var(--text-tertiary)', lineHeight: 1.4 }}>
          {ctxLang === 'pt'
            ? 'Quantas tarefas estão em cada coluna agora. Uma coluna zerada aparece esmaecida, em vez de ficar de fora.'
            : 'How many tasks currently sit in each column. A column at zero is shown, dimmed, rather than left off the row.'}
        </div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {/*
           * The LIVE list's own order, plus any id `statusCounts` carries that the live list does
           * not (a status since DELETED — deletable only once nothing points at it, but a task
           * counted under it before that could still be closed and sitting in history). Appending
           * rather than dropping it: a status count is real work that happened, and hiding it would
           * make the total above it stop matching the sum of the chips below.
           */}
          {[...liveStatusOrder(statuses), ...Object.keys(o.statusCounts).filter(
            id => !liveStatusOrder(statuses).includes(id),
          )].map(st => {
            const c = statusStyle(statuses, st, ctxLang === 'pt' ? 'pt' : 'en')
            const n = o.statusCounts[st] ?? 0
            return (
              <div key={st} style={{
                display: 'flex', alignItems: 'center', gap: 7, padding: '5px 11px', borderRadius: 8,
                background: n > 0 ? c.dim : 'transparent',
                border: `1px solid ${n > 0 ? c.color : 'var(--border)'}`,
                opacity: n > 0 ? 1 : 0.5,
              }}>
                <span style={{ fontSize: 11.5, color: n > 0 ? c.color : 'var(--text-tertiary)' }}>{c.label}</span>
                <span style={{ ...numeric, fontSize: 13, color: n > 0 ? c.color : 'var(--text-tertiary)' }}>{n}</span>
              </div>
            )
          })}
        </div>
      </div>

      <BoardActivity daily={o.daily} isMobile={isMobile} />

      <div style={{ display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))' }}>
        <Ranked
          title={c.topModels} help={c.topModelsHelp} empty={c.nothingReported}
          items={o.topModels}
        />
        <Ranked
          title={c.harnesses} help={c.harnessesHelp} empty={c.nothingReported}
          items={o.topHarnesses} color={harnessColor}
        />
      </div>

      {o.tasks === 0 && (
        <div style={{ ...surface, padding: 16, fontSize: 12.5, color: 'var(--text-tertiary)', display: 'flex', gap: 8, alignItems: 'center' }}>
          <CircleSlash size={15} /> {ctxLang === 'pt'
            ? 'Ainda não há tarefas — os números acima estão vazios porque não há nada para medir, não porque a medição falhou.'
            : 'No tasks yet — the numbers above are empty because there is nothing to measure, not because the measuring failed.'}
        </div>
      )}
    </div>
  )
}
