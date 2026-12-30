/** PROTOTYPE ONLY (branch never merged). Three proposals for the Overview: A Placar, B Manchete, C Cockpit. */
import { useEffect, useState, type ReactNode } from 'react'
import { useOutletContext, useParams } from 'react-router-dom'
import {
  Activity, Bot, CheckCircle2, Clock, Coins, Crown, FileCode, Flag, Flame, GitCommit, Leaf, MessageSquare,
  Receipt, Target, TrendingUp, Trophy, Wrench, Zap,
} from 'lucide-react'
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis } from 'recharts'
import { fmt, fmtCost, planAllocation, totalTokens, type SurfaceHarnessId } from '@agentistics/core'
import type { AppContext } from '../../lib/app-context'
import { useIsMobile } from '../../hooks/useIsMobile'
import { HARNESS_COLORS, HARNESS_LABELS } from '../../lib/harness'
import { modelCostByHarness } from '../../lib/costBasis'
import { PageHeader } from '../../components/nav/PageHeader'
import { Section } from '../../components/Section'
import { StatCard } from '../../components/StatCard'
import { TokenStatCard } from '../../components/TokenStatCard'
import { ActivityChart } from '../../components/ActivityChart'
import { ActivityHeatmap } from '../../components/ActivityHeatmap'
import { HourChart } from '../../components/HourChart'
import { WeekHourHeatmap } from '../../components/charts/WeekHourHeatmap'
import { ProjectsList } from '../../components/ProjectsList'
import { HighlightsBoard } from '../../components/HighlightsBoard'
import { TopBoards } from '../../components/TopBoards'
import { PlanValuePanel } from '../../components/PlanValuePanel'
import { BudgetPanel } from '../../components/BudgetPanel'
import { CacheHitRatePanel } from '../../components/CacheHitRatePanel'
import { ModelBreakdown } from '../../components/ModelBreakdown'
import { ToolMetricsPanel } from '../../components/ToolMetricsPanel'
import { AgentMetricsPanel } from '../../components/AgentMetricsPanel'
import { TagCloud } from '../../components/TagCloud'
import { Disclosure } from '../../components/Disclosure'
import { HarnessMark } from '../../components/sessions/HarnessMark'
import { AssistantsRace, DeltaPill, HeroNumber, Kicker, ProtoFrame, RoundGauge, Spark } from './protoParts'
import { dayShort, delta, nDec, nInt, useScope, type Scope } from './protoData'

type P = { ctx: AppContext; s: Scope }
const nameOf = (h: string) => HARNESS_LABELS[h as SurfaceHarnessId] ?? h
const spark = (data: readonly number[], color: string) => <span style={{ display: 'block', width: 104, marginRight: 4 }}><Spark data={data} color={color} height={28} /></span>
const than = (pct: number | null) => (pct === null ? '' : `${nInt(Math.abs(pct))}% ${pct >= 0 ? 'mais' : 'menos'} que nos 30 dias antes`)

function Two({ children, cols = '3fr 2fr' }: { children: ReactNode; cols?: string }) {
  const isMobile = useIsMobile()
  return <div style={{ display: 'grid', gridTemplateColumns: isMobile ? 'minmax(0, 1fr)' : cols.replace(/(\S+)/g, 'minmax(0, $1)'), gap: isMobile ? 14 : 16, alignItems: 'stretch' }}>{children}</div>
}

/** Hours per day, on the app's own activity chart. */
function HoursChart({ s, ctx, height = 170 }: P & { height?: number }) {
  return <ActivityChart data={s.hoursByDay} theme={ctx.theme} height={height} forcedMetric="value" hideControls metricLabels={{ value: 'Horas de trabalho dos agentes, por dia' }} />
}

function period(s: Scope): string {
  const a = s.days[0], b = s.days[s.days.length - 1]
  return a && b ? `${dayShort(a)} a ${dayShort(b)}` : ''
}

/** Where the work went on the board: the tasks with most deliveries. */
function DoneTasks({ s }: { s: Scope }) {
  if (!s.doneReady) return <p style={{ margin: 0, fontSize: 13, color: 'var(--text-tertiary)' }}>Carregando as entregas…</p>
  if (s.doneTasks.length === 0) return <p style={{ margin: 0, fontSize: 13, color: 'var(--text-tertiary)' }}>Nenhuma entrega concluída neste período.</p>
  const max = s.doneTasks[0]!.count
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      {s.doneTasks.slice(0, 6).map(t => (
        <div key={t.task} title={t.task} style={{ display: 'flex', flexDirection: 'column', gap: 5, padding: '8px 10px', background: 'var(--bg-elevated)', borderRadius: 8, border: '1px solid var(--border-subtle)', minWidth: 0 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, fontSize: 12 }}>
            <span style={{ fontWeight: 600, color: 'var(--text-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{t.task}</span>
            <span style={{ color: 'var(--text-secondary)', fontVariantNumeric: 'tabular-nums', flexShrink: 0 }}>{t.count}</span>
          </div>
          <div style={{ height: 2, background: 'var(--bg-card)', borderRadius: 1 }}><div style={{ height: '100%', width: `${(t.count / max) * 100}%`, borderRadius: 1, background: 'linear-gradient(90deg, var(--accent-green), var(--accent-cyan))' }} /></div>
        </div>
      ))}
    </div>
  )
}

const Tokens = ({ ctx }: { ctx: AppContext }) => <TokenStatCard lang="pt" tokens={ctx.derived.tokenTotals} accent="var(--accent-blue)" />

function planYield(ctx: AppContext) {
  const b = ctx.planBasis.basis
  if (!b || !b.coverage.computable || b.multiple === null) return null
  const m = (v: number) => fmtCost(v, ctx.currency, ctx.brlRate)
  return { multiple: b.multiple, used: m(b.apiCostUSD), paid: m(b.planCostUSD) }
}

// ── A · Placar ──

function Placar({ ctx, s }: P) {
  const d = ctx.derived
  const isMobile = useIsMobile()
  const plan = planYield(ctx)
  const facts: [string, string][] = [
    [`${nInt(s.hours / 24)} dias`, 'de trabalho seguidos, se fosse um agente só'],
    [`${nInt(s.best.value)} h`, `no melhor dia, ${dayShort(s.best.date)}`],
    [`${nInt(s.hours / Math.max(1, s.days.length))} h`, 'por dia, em média'],
  ]
  return (
    <>
      <section className="proto-hero" style={{ padding: isMobile ? '20px 14px 12px' : '28px 28px 16px' }}>
        <div style={{ display: 'flex', gap: isMobile ? 20 : 32, flexWrap: 'wrap', alignItems: 'flex-end', justifyContent: 'space-between' }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12, alignItems: 'flex-start' }}>
            <Kicker>Seus agentes trabalharam</Kicker>
            <HeroNumber value={s.hours} unit="horas" />
            <DeltaPill pct={delta(s.hours, s.prev?.hours)} />
          </div>
          <dl style={{ margin: 0, display: 'flex', flexDirection: 'column', gap: 10, minWidth: 0 }}>
            {facts.map(([v, t]) => (
              <div key={t} style={{ display: 'grid', gridTemplateColumns: '88px minmax(0, 1fr)', gap: 12, alignItems: 'baseline' }}>
                <dt style={{ fontSize: 18, fontWeight: 700, color: 'var(--text-primary)', fontVariantNumeric: 'tabular-nums', textAlign: isMobile ? 'left' : 'right' }}>{v}</dt>
                <dd style={{ margin: 0, fontSize: 12.5, color: 'var(--text-secondary)', maxWidth: 210, lineHeight: 1.4 }}>{t}</dd>
              </div>
            ))}
          </dl>
        </div>
        <div style={{ marginTop: 22 }}><HoursChart ctx={ctx} s={s} /></div>
      </section>

      <div className="ag-grid cols-3 proto-stats">
        <StatCard lang="pt" label="Tarefas entregues" value={s.doneReady ? nInt(s.done.length) : '…'} sub={than(delta(s.done.length, s.prev?.done)) || 'concluídas no Agentask'} icon={<CheckCircle2 size={15} />} accent="var(--accent-green)" action={spark(s.series.done, 'var(--accent-green)')} />
        <StatCard lang="pt" label="Sessões" value={nInt(d.totalSessions)} sub={than(delta(d.totalSessions, s.prev?.sessions))} icon={<Zap size={15} />} accent="var(--accent-blue)" action={spark(s.series.sessions, 'var(--accent-blue)')} />
        <StatCard lang="pt" label="Mensagens" value={nInt(d.totalMessages)} sub={than(delta(d.totalMessages, s.prev?.messages))} icon={<MessageSquare size={15} />} accent="var(--anthropic-orange)" action={spark(s.series.messages, 'var(--anthropic-orange)')} />
        <StatCard lang="pt" label="Commits" value={nInt(d.gitCommits)} sub="feitos pelos assistentes" icon={<GitCommit size={15} />} accent="var(--accent-cyan)" />
        {plan
          ? <StatCard lang="pt" label="Seu plano rendeu" value={`${nDec(plan.multiple)}×`} sub={`${plan.used} de uso por ${plan.paid} de plano`} icon={<Receipt size={15} />} accent="var(--accent-purple)" />
          : <StatCard lang="pt" label="Custo estimado" value={fmtCost(d.totalCostUSD, ctx.currency, ctx.brlRate)} sub="pelo preço de tabela dos modelos" icon={<Receipt size={15} />} accent="var(--accent-purple)" action={spark(s.series.cost, 'var(--accent-purple)')} />}
        <StatCard lang="pt" label="Sequência" value={`${d.streak} dias`} sub={d.streak >= d.longestStreak ? 'seguidos: é o seu recorde' : `seguidos · recorde: ${d.longestStreak}`} icon={<Flame size={15} />} accent="#ef4444" />
      </div>

      <Section title={<><Flag size={14} /> Corrida dos assistentes</>}><AssistantsRace racers={s.racers} /></Section>

      <Section title={<><Activity size={14} /> Seu ritmo</>}>
        <Two cols="1fr 1fr">
          <div><p style={{ margin: '0 0 12px', fontSize: 12, color: 'var(--text-secondary)' }}>Dia da semana e hora</p><WeekHourHeatmap cells={s.cells} lang="pt" /><p style={{ margin: "22px 0 12px", fontSize: 12, color: "var(--text-secondary)" }}>Dia a dia</p><div style={{ height: 130 }}><ActivityHeatmap data={d.heatmapData} /></div></div>
          <div><p style={{ margin: '0 0 12px', fontSize: 12, color: 'var(--text-secondary)' }}>Hora do dia, no período</p><HourChart hourCounts={d.hourCounts} hourMeta={d.hourMeta} height={320} /></div>
        </Two>
      </Section>

      <Two cols="1fr 1fr">
        <Section style={{ height: '100%' }} title={<><FileCode size={14} /> Projetos com mais sessões</>}><ProjectsList projectStats={s.projects} /></Section>
        <Section style={{ height: '100%' }} title={<><CheckCircle2 size={14} /> Onde saíram as entregas</>}><DoneTasks s={s} /></Section>
      </Two>

      <Section title={<><Trophy size={14} /> Recordes do período</>}>
        <HighlightsBoard sessions={d.filteredSessions} projects={ctx.data.projects} lang="pt" />
      </Section>
      <Tokens ctx={ctx} />
    </>
  )
}

// ── B · Manchete ──

/** NEW: a headline card — the finding first, in words, over the look of the app's own record cards. */
function Story({ icon, kicker, accent, children, foot }: { icon: ReactNode; kicker: string; accent: string; children: ReactNode; foot?: ReactNode }) {
  const isMobile = useIsMobile()
  return (
    <article style={{
      display: 'flex', flexDirection: 'column', gap: 12, minWidth: 0, padding: isMobile ? 14 : '20px 22px', borderRadius: 'var(--radius-lg)',
      border: '1px solid var(--border)', borderLeft: `3px solid ${accent}`, boxSizing: 'border-box',
      background: `linear-gradient(135deg, color-mix(in srgb, ${accent} 12%, var(--bg-card)), var(--bg-card) 60%)`,
    }}>
      <span style={{ display: 'flex', alignItems: 'center', gap: 8, color: accent }}>{icon}<Kicker>{kicker}</Kicker></span>
      <p style={{ margin: 0, fontSize: isMobile ? 18 : 20, fontWeight: 600, lineHeight: 1.35, letterSpacing: '-0.01em', color: 'var(--text-primary)', textWrap: 'balance' }}>{children}</p>
      {foot && <div style={{ marginTop: 'auto', fontSize: 12, color: 'var(--text-secondary)' }}>{foot}</div>}
    </article>
  )
}

/** NEW: the month in one chart, one band per assistant (the activity chart's axes, tooltip and type). */
function MonthByAssistant({ s }: { s: Scope }) {
  const keys = s.racers.filter(r => r.hours >= 1).map(r => r.harness).slice(0, 6)
  return (
    <>
      <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', marginBottom: 12 }}>
        {keys.map(k => <span key={k} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--text-secondary)' }}><span style={{ width: 8, height: 8, borderRadius: 2, background: HARNESS_COLORS[k as SurfaceHarnessId] }} />{nameOf(k)}</span>)}
      </div>
      <ResponsiveContainer width="100%" height={260}>
        <AreaChart data={s.stacked} margin={{ left: 4, right: 4, top: 6 }}>
          <defs>{keys.map(k => <linearGradient key={k} id={`proto-${k}`} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor={HARNESS_COLORS[k as SurfaceHarnessId]} stopOpacity=".55" /><stop offset="1" stopColor={HARNESS_COLORS[k as SurfaceHarnessId]} stopOpacity=".08" /></linearGradient>)}</defs>
          <CartesianGrid stroke="var(--border)" vertical={false} />
          <XAxis dataKey="date" tick={{ fill: 'var(--text-tertiary)', fontSize: 10 }} axisLine={false} tickLine={false} tickFormatter={dayShort} interval="preserveStartEnd" minTickGap={28} />
          <Tooltip cursor={{ stroke: 'var(--border)' }} content={({ active, payload, label }) => active && payload?.length ? (
            <div style={{ background: 'var(--bg-elevated)', border: '1px solid var(--border)', borderRadius: 10, padding: '10px 14px', fontSize: 12, boxShadow: 'var(--shadow-elevated)', color: 'var(--text-secondary)' }}>
              <div style={{ fontWeight: 600, color: 'var(--text-primary)', marginBottom: 6 }}>{dayShort(String(label))}</div>
              {payload.map(p => <div key={String(p.dataKey)} style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 2 }}><span style={{ width: 6, height: 6, borderRadius: '50%', background: p.stroke }} />{nameOf(String(p.dataKey))}: <strong style={{ color: 'var(--text-primary)' }}>{nInt(Number(p.value ?? 0))} h</strong></div>)}
            </div>) : null} />
          {[...keys].reverse().map(k => <Area key={k} type="monotone" stackId="h" dataKey={(r: Record<string, number>) => r[k] ?? 0} name={k} stroke={HARNESS_COLORS[k as SurfaceHarnessId]} strokeWidth={1.5} fill={`url(#proto-${k})`} dot={false} />)}
        </AreaChart>
      </ResponsiveContainer>
    </>
  )
}

function Manchete({ ctx, s }: P) {
  const d = ctx.derived
  const isMobile = useIsMobile()
  const plan = planYield(ctx)
  const lead = s.racers[0]
  const second = s.racers[1]
  const top = s.doneTasks[0]
  const bestDone = s.done.filter(x => new Date(x.at).toLocaleDateString('sv') === s.best.date).length
  return (
    <>
      <section className="proto-hero" style={{ padding: isMobile ? '24px 16px' : '40px 40px 36px' }}>
        <Kicker>{period(s)}</Kicker>
        <p style={{ margin: '14px 0 0', fontSize: isMobile ? 30 : 46, fontWeight: 700, lineHeight: 1.12, letterSpacing: '-0.03em', color: 'var(--text-primary)', maxWidth: 780, textWrap: 'balance' }}>
          Seus agentes entregaram <span className="proto-hot">{s.doneReady ? nInt(s.done.length) : '…'} tarefas</span> em <span className="proto-hot">{nInt(s.hours)} horas</span> de trabalho.
        </p>
        <p style={{ margin: '16px 0 0', fontSize: isMobile ? 14 : 16, lineHeight: 1.6, color: 'var(--text-secondary)', maxWidth: 640 }}>
          Foram {nInt(d.totalSessions)} sessões e {nInt(d.totalMessages)} mensagens.{top ? ` O que mais andou foi “${top.task}”, com ${top.count} entregas.` : ''}
        </p>
        <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 14, marginTop: 24 }}>
          <span style={{ display: 'flex', gap: 10 }}>{s.racers.map(r => <span key={r.harness} title={nameOf(r.harness)}><HarnessMark harness={r.harness} size={22} /></span>)}</span>
          <DeltaPill pct={delta(s.done.length, s.prev?.done)} suffix="entregas que nos 30 dias antes" />
        </div>
      </section>

      <Two cols="1fr 1fr">
        <Story icon={<Trophy size={14} />} kicker="Dia recorde" accent="var(--anthropic-orange)" foot={<Spark data={s.series.hours} color="var(--anthropic-orange)" height={44} />}>
          {dayShort(s.best.date)} foi o dia mais cheio: {nInt(s.best.value)} horas de agente{bestDone ? ` e ${bestDone} ${bestDone === 1 ? "entrega" : "entregas"}` : ''}.
        </Story>
        {lead && <Story icon={<Crown size={14} />} kicker="Quem trabalhou" accent={HARNESS_COLORS[lead.harness as SurfaceHarnessId]} foot={
          <span style={{ display: 'flex', height: 10, borderRadius: 20, overflow: 'hidden', gap: 2 }}>{s.racers.filter(r => r.hours > 0).map(r => <span key={r.harness} title={`${nameOf(r.harness)}: ${nInt(r.hours)} h`} style={{ flex: r.hours, background: HARNESS_COLORS[r.harness as SurfaceHarnessId] }} />)}</span>}>
          {nameOf(lead.harness)} fez {nInt((lead.hours / Math.max(1, s.hours)) * 100)}% das horas{second ? `. ${nameOf(second.harness)} veio em seguida, com ${nInt(second.hours)} horas` : ''}.
        </Story>}
        {plan
          ? <Story icon={<Receipt size={14} />} kicker="Seu plano" accent="var(--accent-purple)" foot="Uso calculado pelo preço de tabela dos modelos.">Cada R$ 1 do seu plano virou R$ {nDec(plan.multiple)} de uso: {plan.used} por {plan.paid}.</Story>
          : <Story icon={<Receipt size={14} />} kicker="Custo" accent="var(--accent-purple)" foot="Preço de tabela dos modelos. Cadastre seu plano para ver quanto ele rendeu.">O trabalho do período custaria {fmtCost(d.totalCostUSD, ctx.currency, ctx.brlRate)} pago por uso.</Story>}
        <Story icon={<Flame size={14} />} kicker="Sequência" accent="var(--accent-red)" foot={`Recorde: ${d.longestStreak} dias.`}>
          {d.streak >= d.longestStreak ? `${d.streak} dias seguidos sem parar. É o seu recorde.` : `${d.streak} dias seguidos. Faltam ${d.longestStreak - d.streak} para o recorde.`}
        </Story>
      </Two>

      <Section title={<><Activity size={14} /> O período em um gráfico</>}><MonthByAssistant s={s} /></Section>
      <Section title={<><Crown size={14} /> Quem lidera</>}>
        <TopBoards sessions={d.filteredSessions} historicalUsage={d.historicalUsage} lang="pt" currency={ctx.currency} brlRate={ctx.brlRate} onSelectSession={ctx.setSelectedSession} />
      </Section>
      <Section title={<><Leaf size={14} /> Isso equivale a…</>}><Tokens ctx={ctx} /></Section>
    </>
  )
}

// ── C · Cockpit ──

/** NEW: one line per number, now against before. */
function Changes({ rows }: { rows: { label: string; now: number; before: number; show: (v: number) => string }[] }) {
  const isMobile = useIsMobile()
  return (
    <div style={{ display: 'flex', flexDirection: 'column' }}>
      {rows.map((r, i) => {
        const max = Math.max(r.now, r.before, 1)
        return (
          <div key={r.label} style={{ display: 'grid', gridTemplateColumns: isMobile ? 'minmax(0, 1fr) auto' : '130px minmax(0, 1fr) 100px', gap: isMobile ? '8px 12px' : 16, alignItems: 'center', padding: '12px 0', borderTop: i ? '1px solid var(--border-subtle)' : undefined }}>
            <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-primary)' }}>{r.label}</span>
            <span style={{ display: 'grid', gap: 5, gridColumn: isMobile ? '1 / -1' : undefined, gridRow: isMobile ? 2 : undefined }}>
              {([['agora', r.now, 'var(--anthropic-orange)'], ['antes', r.before, 'var(--ag-tint-5)']] as const).map(([k, v, c]) => (
                <span key={k} style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) 92px', gap: 10, alignItems: 'center' }}>
                  <span style={{ height: 6, borderRadius: 4, background: 'var(--bg-elevated)' }}><span style={{ display: 'block', height: '100%', width: `${(v / max) * 100}%`, borderRadius: 4, background: c }} /></span>
                  <span style={{ fontSize: 12, color: k === 'agora' ? 'var(--text-primary)' : 'var(--text-tertiary)', fontWeight: k === 'agora' ? 700 : 500, fontVariantNumeric: 'tabular-nums' }}>{r.show(v)}</span>
                </span>
              ))}
            </span>
            <span style={{ justifySelf: 'end' }}><DeltaPill pct={delta(r.now, r.before)} suffix="" /></span>
          </div>
        )
      })}
    </div>
  )
}

function Fold({ id, title, icon, children }: { id: string; title: string; icon: ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  const isMobile = useIsMobile()
  return (
    <div style={{ background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 'var(--radius-lg)' }}>
      <Disclosure open={open} onToggle={() => setOpen(o => !o)} panelId={`proto-${id}`}
        buttonStyle={{ width: '100%', minHeight: 48, padding: isMobile ? '0 14px' : '0 22px', background: 'transparent', border: 'none', cursor: 'pointer', fontFamily: 'inherit', color: 'var(--text-primary)' }}
        panelStyle={{ padding: isMobile ? '0 14px 14px' : '4px 22px 20px' }}
        header={chevron => <span style={{ display: 'flex', alignItems: 'center', gap: 8, width: "100%", fontSize: 13, fontWeight: 600 }}>{icon}{title}<span style={{ marginLeft: 'auto', display: 'flex' }}>{chevron}</span></span>}>
        {children}
      </Disclosure>
    </div>
  )
}

function Cockpit({ ctx, s }: P) {
  const d = ctx.derived
  const isMobile = useIsMobile()
  const plan = planYield(ctx)
  const peak = Array.from({ length: 24 }, (_, h) => h).reduce((a, h) => ((d.hourCounts as Record<number, number>)[h]! > ((d.hourCounts as Record<number, number>)[a] ?? 0) ? h : a), 0)
  const alloc = ctx.planBasis.basis ? planAllocation(ctx.planBasis.basis) : null
  const onPlan = ctx.costBasis === 'plan'
  return (
    <>
      <section className="proto-hero" style={{ padding: isMobile ? '20px 10px' : '26px 22px', display: 'grid', gridTemplateColumns: isMobile ? 'repeat(2, minmax(0, 1fr))' : 'repeat(4, minmax(0, 1fr))', gap: isMobile ? '22px 8px' : 16 }}>
        <RoundGauge value={s.hours} show={nInt} label="Horas dos agentes" full={s.prev ? (s.hours >= s.prev.hours ? "Volta cheia: passou o período anterior" : `Volta cheia: as ${nInt(s.prev.hours)} h do período anterior`) : "No período"} fill={s.prev ? s.hours / Math.max(s.prev.hours, s.hours, 1) : 1} accent="var(--anthropic-orange)" />
        <RoundGauge value={s.done.length} show={nInt} label="Tarefas entregues" full={s.prev ? (s.done.length >= s.prev.done ? "Volta cheia: passou o período anterior" : `Volta cheia: as ${nInt(s.prev.done)} do período anterior`) : "No período"} fill={s.prev ? s.done.length / Math.max(s.prev.done, s.done.length, 1) : 1} accent="var(--accent-green)" />
        {plan
          ? <RoundGauge value={plan.multiple} show={v => `${nDec(v)}×`} label="Rendimento do plano" full={plan.multiple >= 1 ? 'Volta cheia: o plano já se pagou' : 'Volta cheia: o plano se paga'} fill={plan.multiple} accent="var(--accent-purple)" />
          : <RoundGauge value={d.cacheHitRate * 100} show={v => `${nInt(v)}%`} label="Contexto reaproveitado" full="Volta cheia: tudo veio do cache" fill={d.cacheHitRate} accent="var(--accent-purple)" />}
        <RoundGauge value={d.streak} show={nInt} label="Dias seguidos" full={`Volta cheia: seu recorde, ${d.longestStreak} dias`} fill={d.streak / Math.max(1, d.longestStreak)} accent="var(--accent-red)" />
      </section>

      <Two cols="5fr 3fr">
        <Section style={{ height: '100%' }} title={<><Activity size={14} /> Horas por dia</>}><HoursChart ctx={ctx} s={s} height={210} /></Section>
        <Tokens ctx={ctx} />
      </Two>
      <div className="ag-grid cols-4">
        <StatCard lang="pt" label="Commits" value={nInt(d.gitCommits)} sub="feitos pelos assistentes" icon={<GitCommit size={15} />} accent="var(--accent-cyan)" />
        <StatCard lang="pt" label="Hora de pico" value={`${peak}h`} sub="quando há mais mensagens" icon={<Clock size={15} />} accent="var(--accent-purple)" />
        <StatCard lang="pt" label="Custo estimado" value={fmtCost(d.totalCostUSD, ctx.currency, ctx.brlRate)} sub="pelo preço de tabela" icon={<TrendingUp size={15} />} accent="var(--anthropic-orange)" />
        <StatCard lang="pt" label="Arquivos" value={nInt(d.filesModified)} sub={`+${fmt(d.linesAdded)} / -${fmt(d.linesRemoved)} linhas`} icon={<FileCode size={15} />} accent="var(--accent-green)" />
      </div>
      <Two cols="1fr 1fr">
        <Section style={{ height: '100%' }} title={<><Flag size={14} /> Quem trabalhou</>}><AssistantsRace racers={s.racers} compact /></Section>
        <Section style={{ height: '100%' }} title={<><Activity size={14} /> Semana por hora</>}><WeekHourHeatmap cells={s.cells} lang="pt" /></Section>
      </Two>

      {s.prev && (
        <Section title={<><TrendingUp size={14} /> O que mudou</>} action={<span style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>estes 30 dias e os 30 antes</span>}>
          <Changes rows={[
            { label: 'Horas', now: s.hours, before: s.prev.hours, show: v => `${nInt(v)} h` },
            { label: 'Entregas', now: s.done.length, before: s.prev.done, show: nInt },
            { label: 'Sessões', now: d.totalSessions, before: s.prev.sessions, show: nInt },
            { label: 'Mensagens', now: d.totalMessages, before: s.prev.messages, show: nInt },
            { label: 'Tokens', now: totalTokens(d.tokenTotals), before: s.prev.tokens ? totalTokens(s.prev.tokens) : 0, show: fmt },
            { label: 'Custo estimado', now: d.totalCostUSD, before: s.prev.cost, show: v => fmtCost(v, ctx.currency, ctx.brlRate) },
          ]} />
        </Section>
      )}

      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <Kicker>Detalhes</Kicker>
        <Fold id="models" title="Modelos" icon={<TrendingUp size={14} />}><ModelBreakdown modelUsage={d.modelUsage} currency={ctx.currency} brlRate={ctx.brlRate} lang="pt" planFactor={onPlan ? alloc?.aggregateFactor ?? null : null} planFactors={onPlan ? alloc?.byHarness ?? null : null} costByHarness={modelCostByHarness(d.modelUsage, d.filteredSessions)} /></Fold>
        {ctx.planBasis.basis?.coverage.computable && <Fold id="plan" title="Seu plano" icon={<Receipt size={14} />}><PlanValuePanel planBasis={ctx.planBasis} currency={ctx.currency} brlRate={ctx.brlRate} lang="pt" /></Fold>}
        <Fold id="budget" title="Orçamento" icon={<Target size={14} />}><BudgetPanel statsCache={ctx.statsCache} budgetUSD={ctx.monthlyBudgetUSD} onBudgetChange={ctx.updateBudget} currency={ctx.currency} brlRate={ctx.brlRate} lang="pt" monthlyCommitmentUSD={ctx.monthCommitment?.usd ?? null} commitmentPartial={ctx.monthCommitment?.partial ?? false} /></Fold>
        <Fold id="cache" title="Contexto reaproveitado (cache)" icon={<Coins size={14} />}><CacheHitRatePanel hitRate={d.cacheHitRate} cacheTotals={d.cacheTotals} grossSavedUSD={d.cacheGrossSavedUSD} writeOverheadUSD={d.cacheWriteOverheadUSD} netSavedUSD={d.cacheNetSavedUSD} perModel={d.cachePerModel} currency={ctx.currency} brlRate={ctx.brlRate} costBasis={ctx.costBasis} lang="pt" /></Fold>
        <Fold id="tools" title="Ferramentas" icon={<Wrench size={14} />}><ToolMetricsPanel toolCounts={d.toolCounts} toolOutputTokens={d.toolOutputTokens} agentFileReads={d.agentFileReads} lang="pt" /></Fold>
        <Fold id="agents" title="Subagentes" icon={<Bot size={14} />}><AgentMetricsPanel invocations={d.agentInvocations} agentTypeBreakdown={d.agentTypeBreakdown} totalInvocations={d.totalAgentInvocations} totalTokens={d.totalAgentTokens} totalCostUSD={d.totalAgentCostUSD} totalDurationMs={d.totalAgentDurationMs} currency={ctx.currency} brlRate={ctx.brlRate} planFactor={onPlan ? alloc?.byHarness.claude ?? null : null} lang="pt" /></Fold>
        <Fold id="calendar" title="Calendário e linguagens" icon={<FileCode size={14} />}><Two><ActivityHeatmap data={d.heatmapData} /><TagCloud data={d.langCounts} color="var(--accent-blue)" /></Two></Fold>
      </div>
    </>
  )
}

export default function VisaoProto() {
  const ctx = useOutletContext<AppContext>()
  const { option = 'a' } = useParams()
  const isMobile = useIsMobile()
  const { setFilters } = ctx
  // The proposal opens on 30 days; the app's own filter stays in charge afterwards.
  useEffect(() => { setFilters(f => (f.dateRange === 'all' && !f.customStart && !f.customEnd ? { ...f, dateRange: '30d' } : f)) }, [setFilters])
  const s = useScope(ctx)
  const Body = option === 'b' ? Manchete : option === 'c' ? Cockpit : Placar
  return (
    <ProtoFrame screen="visao" option={option}>
      <PageHeader lang="pt" areaId="metrics" pageId="overview" isMobile={isMobile} status={`O que seus agentes fizeram de ${period(s)}.`} />
      <Body ctx={ctx} s={s} />
    </ProtoFrame>
  )
}
