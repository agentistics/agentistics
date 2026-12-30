/** PROTOTYPE ONLY (branch never merged). Three proposals for a Home: A Pergunte, B Mesa de trabalho, C Conversa com a Nay. */
import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useNavigate, useOutletContext, useParams } from 'react-router-dom'
import { ArrowRight, BarChart3, Bell, CheckCircle2, ClipboardList, Clock, CornerDownLeft, MessageCircle, Play, Plus, RotateCcw, Sun, Terminal, Zap } from 'lucide-react'
import type { SurfaceHarnessId } from '@agentistics/core'
import type { AppContext } from '../../lib/app-context'
import type { FleetRow } from '../../lib/fleet'
import { useIsMobile } from '../../hooks/useIsMobile'
import { HARNESS_LABELS } from '../../lib/harness'
import { brandAsset } from '../../lib/brand'
import { Section } from '../../components/Section'
import { StatTile } from '../../components/StatTile'
import { Pill } from '../../components/Pill'
import { ActivityChart } from "../../components/ActivityChart"
import { SessionLine } from '../../components/nav/SessionLine'
import { ApprovalCard } from '../../components/sessions/ApprovalCard'
import { PendingSessionCard } from '../../components/sessions/PendingSessionCard'
import { ChatBubble } from '../../components/sessions/ChatBubble'
import { HarnessMark } from '../../components/sessions/HarnessMark'
import {
  ComposerAttachButton, ComposerMicButton, ComposerSendButton, ComposerShell, ComposerToolbar, composerFieldStyle, fitComposerField,
} from '../../components/chat/ComposerShell'
import { dialogButtonStyle } from '../settings/primitives'
import { ProtoFrame } from './protoParts'
import { nInt, useProtoFleet, useToday, type ProtoRow } from './protoData'

type Fleet = ReturnType<typeof useProtoFleet>
type Today = ReturnType<typeof useToday>
interface P { ctx: AppContext; fleet: Fleet; today: Today }

const greeting = () => { const h = new Date().getHours(); return h < 5 ? 'Boa noite' : h < 12 ? 'Bom dia' : h < 18 ? 'Boa tarde' : 'Boa noite' }
const dateLine = () => { const s = new Date().toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long' }); return s[0]!.toUpperCase() + s.slice(1) }
const plural = (n: number, one: string, many: string) => `${nInt(n)} ${n === 1 ? one : many}`

// ── "O que você precisa?" ──

type Intent = { icon: ReactNode; lead: string; what: string; by: string; verb: string }

/** What pressing Enter would do, said before it is pressed. */
function intentOf(text: string, { fleet, today }: P): Intent {
  const t = text.toLowerCase()
  const hit = fleet.waiting.find(r => t.length > 4 && (r.session.title ?? '').toLowerCase().includes(t))
  if (hit) return { icon: <Terminal size={15} />, lead: 'Ir para a sessão', what: hit.session.title, by: HARNESS_LABELS[hit.session.harness as SurfaceHarnessId], verb: 'Abrir' }
  if (/\?$|^(quanto|quantas|quantos|qual|quais|quem|como|quando|onde|o que|por que)\b/.test(t)) return { icon: <MessageCircle size={15} />, lead: 'Perguntar à Nay', what: 'ela responde com os seus números', by: 'Nay', verb: 'Perguntar' }
  const project = today.projects.find(p => t.includes(p.toLowerCase())) ?? today.projects[0]
  return { icon: <Plus size={15} />, lead: 'Abrir uma sessão', what: project ? `no projeto ${project}` : 'em um projeto novo', by: HARNESS_LABELS.claude, verb: 'Abrir' }
}

/** NEW: the line under the box that says what Enter does. */
function ActionPreview({ intent, onGo }: { intent: Intent; onGo: () => void }) {
  const isMobile = useIsMobile()
  return (
    <div aria-live="polite" style={{ display: 'flex', alignItems: 'center', gap: 10, padding: isMobile ? '8px 8px 8px 12px' : '6px 6px 6px 14px', borderRadius: 'var(--radius-xl)', border: '1px solid var(--border)', background: 'var(--anthropic-orange-glow)', textAlign: 'left' }}>
      <span style={{ display: 'flex', color: 'var(--anthropic-orange)' }}>{intent.icon}</span>
      <span style={{ flex: 1, minWidth: 0, fontSize: 13, color: 'var(--text-secondary)', lineHeight: 1.4 }}>
        <strong style={{ fontWeight: 600, color: 'var(--text-primary)' }}>{intent.lead}</strong> {intent.what} · {intent.by}
      </span>
      <button type="button" onClick={onGo} style={{ ...dialogButtonStyle('primary', isMobile), display: 'inline-flex', alignItems: 'center', gap: 6 }}>{intent.verb}{!isMobile && <CornerDownLeft size={13} />}</button>
    </div>
  )
}

function Ask({ p, placeholder, chips, rows = 2 }: { p: P; placeholder: string; chips: readonly string[]; rows?: number }) {
  const isMobile = useIsMobile()
  const ref = useRef<HTMLTextAreaElement | null>(null)
  const [text, setText] = useState(() => new URLSearchParams(location.search).get('texto') ?? '')
  const [focused, setFocused] = useState(false)
  const [note, setNote] = useState('')
  const has = text.trim() !== ''
  const go = () => { if (has) setNote('Protótipo: nada foi enviado. No app, isto abriria agora.') }
  useLayoutEffect(() => { if (ref.current) fitComposerField(ref.current, 220) }, [text])
  const say = (msg: string) => () => setNote(msg)
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10, width: '100%' }}>
      <ComposerShell focused={focused}>
        <textarea ref={ref} rows={rows} value={text} aria-label="O que você precisa?" placeholder={placeholder}
          onChange={e => { setText(e.target.value); setNote('') }} onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
          onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !isMobile && !e.nativeEvent.isComposing) { e.preventDefault(); go() } }}
          style={{ ...composerFieldStyle, color: 'var(--text-primary)', fontSize: isMobile ? 16 : 15, minHeight: rows * 26 + 12, padding: '10px 8px 6px' }} />
        <ComposerToolbar>
          <ComposerAttachButton onClick={say('Protótipo: aqui abriria a escolha de arquivos.')} disabled={false} uploading={false} label="Anexar arquivo" />
          <ComposerMicButton onClick={say('Protótipo: aqui começaria o ditado.')} disabled={false} listening={false} label="Ditar" size={isMobile ? 44 : 34} />
          <span style={{ flex: 1 }} />
          <ComposerSendButton onClick={go} disabled={!has} sending={false} active={has} label="Enviar" />
        </ComposerToolbar>
      </ComposerShell>
      {has
        ? <ActionPreview intent={intentOf(text.trim(), p)} onGo={go} />
        : <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, justifyContent: 'inherit' }}>{chips.map(c => <button key={c} type="button" className="proto-chip" onClick={() => { setText(c); ref.current?.focus() }}>{c}</button>)}</div>}
      {note && <p role="status" style={{ margin: 0, fontSize: 12, color: 'var(--text-tertiary)' }}>{note}</p>}
    </div>
  )
}

// ── The blocks the three share ──

function Lines({ rows, empty, max = 5 }: { rows: readonly ProtoRow[]; empty: string; max?: number }) {
  const nav = useNavigate()
  const isMobile = useIsMobile()
  if (rows.length === 0) return <p style={{ margin: 0, fontSize: 13, lineHeight: 1.5, color: 'var(--text-tertiary)' }}>{empty}</p>
  return (
    <div style={{ display: 'flex', flexDirection: 'column', margin: '0 -6px' }}>
      {rows.slice(0, max).map(r => (
        <SessionLine key={r.session.id} session={r.session} selected={false} time={r.time} lang="pt" {...(isMobile ? { tap: 44 } : {})} onOpen={() => nav('/sessions')} facts={<span>{r.session.project}</span>} />
      ))}
    </div>
  )
}

const LinkButton = ({ to, children }: { to: string; children: ReactNode }) => {
  const nav = useNavigate()
  const isMobile = useIsMobile()
  return <button type="button" onClick={() => nav(to)} style={{ display: 'inline-flex', alignItems: 'center', gap: 5, minHeight: isMobile ? 44 : 24, padding: 0, border: 'none', background: 'transparent', cursor: 'pointer', fontFamily: 'inherit', fontSize: 12, fontWeight: 600, color: 'var(--anthropic-orange)' }}>{children}<ArrowRight size={13} /></button>
}

const Count = ({ n }: { n: number }) => <Pill tone={n > 0 ? 'warn' : 'muted'}>{n}</Pill>

const NeedYou = ({ p, max, children }: { p: P; max: number; children?: ReactNode }) => (
  <Section style={{ height: '100%' }} title={<><Bell size={14} /> Precisa de você <Count n={p.fleet.waiting.length} /></>} action={p.fleet.waiting.length > max ? <LinkButton to="/sessions">Todas</LinkButton> : undefined}>
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      {children}
      <Lines rows={p.fleet.waiting} max={max} empty={p.fleet.ready ? 'Nada esperando você. Pode seguir com o seu dia.' : 'Carregando as sessões…'} />
    </div>
  </Section>
)

const Now = ({ p }: { p: P }) => (
  <Section title={<><Zap size={14} /> Agora <Count n={p.fleet.working.length} /></>}>
    <PendingSessionCard lang="pt" />
    <Lines rows={p.fleet.working} empty="Nenhum agente trabalhando agora." />
  </Section>
)

const TodayBlock = ({ p }: { p: P }) => (
  <Section title={<><Sun size={14} /> Hoje</>} action={<LinkButton to="/proto/visao/a">Visão geral</LinkButton>}>
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 8 }}>
      <div style={{ gridColumn: "1 / -1", display: "grid" }}><StatTile label="horas de trabalho" value={nInt(p.today.hours)} accent /></div>
      <StatTile label="sessões" value={nInt(p.today.sessions)} />
      <StatTile label="entregas" value={nInt(p.today.done)} />
    </div>
  </Section>
)

function Resume({ p, max, grid = false }: { p: P; max: number; grid?: boolean }) {
  const nav = useNavigate()
  const isMobile = useIsMobile()
  const rows = p.fleet.recent.slice(0, max)
  return (
    <Section title={<><RotateCcw size={14} /> {grid ? "Continuar de onde parou" : "Continuar"}</>} action={<LinkButton to="/sessions">Todas</LinkButton>}>
      {rows.length === 0 && <p style={{ margin: 0, fontSize: 13, color: 'var(--text-tertiary)' }}>Nenhuma conversa recente.</p>}
      <div style={{ display: 'grid', gridTemplateColumns: grid && !isMobile ? 'repeat(2, minmax(0, 1fr))' : 'minmax(0, 1fr)', gap: 8 }}>
        {rows.map(r => (
          <button key={r.session.id} type="button" className="proto-row" onClick={() => nav('/sessions')} title={`Reabrir ${r.session.title}`}>
            <HarnessMark harness={r.session.harness} size={20} />
            <span style={{ flex: 1, minWidth: 0 }}>
              <span style={{ display: 'block', fontSize: 13, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{r.session.title}</span>
              <span style={{ display: 'block', fontSize: 11, marginTop: 2, color: 'var(--text-tertiary)' }}>{r.session.project} · há {r.time}</span>
            </span>
            <Play size={13} style={{ color: 'var(--text-tertiary)', flexShrink: 0 }} />
          </button>
        ))}
      </div>
    </Section>
  )
}

function Shortcuts() {
  const nav = useNavigate()
  const items: [ReactNode, string, string][] = [
    [<Plus size={15} />, 'Nova sessão', '/sessions'], [<ClipboardList size={15} />, 'Quadro de tarefas', '/tasks/board'],
    [<BarChart3 size={15} />, 'Visão geral', '/proto/visao/a'],
  ]
  return (
    <Section title="Atalhos">
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        {items.map(([icon, label, to]) => <button key={label} type="button" className="proto-row" onClick={() => nav(to)}><span style={{ display: 'flex', color: 'var(--anthropic-orange)' }}>{icon}</span><span style={{ fontSize: 13, fontWeight: 500 }}>{label}</span></button>)}
      </div>
    </Section>
  )
}

/** The app's own question card on a sample question: no session was asking anything when the data was copied. */
function SampleQuestion() {
  const row = {
    id: 'proto-exemplo', title: 'Ajustar o relatório mensal', harness: 'claude', cwd: '', project: 'exemplo', state: 'waiting-approval', stateLabel: '', actionable: true, attachCommand: '',
    approvalLines: ['O relatório está pronto. Como você quer receber?', '❯ 1. Só o resumo, em uma página', '  2. Completo, com os gráficos', '  3. Espere, quero revisar antes'],
    dialogOptions: [{ number: 1, label: 'Só o resumo, em uma página' }, { number: 2, label: 'Completo, com os gráficos' }, { number: 3, label: 'Espere, quero revisar antes' }],
    verbs: [{ action: 'approve', label: 'Aprovar', enabled: true }],
  } as unknown as FleetRow
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <span style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, color: 'var(--text-secondary)' }}><HarnessMark harness="claude" size={16} />{row.title} <Pill tone="muted">exemplo</Pill></span>
      <ApprovalCard row={row} lang="pt" act={async () => ({ ok: true, message: 'Exemplo: nenhuma sessão recebeu esta resposta.' })} />
    </div>
  )
}

const CHIPS = ['Continuar o que parei ontem', 'Quanto meus agentes trabalharam hoje?', 'Corrigir um erro no projeto', 'Revisar o que ficou pronto']

const Cols = ({ cols, children }: { cols: string; children: ReactNode }) => {
  const isMobile = useIsMobile()
  return <div style={{ display: 'grid', gridTemplateColumns: isMobile ? 'minmax(0, 1fr)' : cols, gap: isMobile ? 14 : 16, alignItems: 'start' }}>{children}</div>
}
const Stack = ({ children }: { children: ReactNode }) => <div style={{ display: 'flex', flexDirection: 'column', gap: 16, minWidth: 0 }}>{children}</div>

function summary({ fleet, today }: P): string {
  const w = fleet.waiting.length
  return `${w === 0 ? 'Nada espera você' : w === 1 ? '1 sessão espera você' : `${w} sessões esperam você`} e ${fleet.working.length === 0 ? 'nenhum agente está trabalhando' : plural(fleet.working.length, 'agente está trabalhando', 'agentes estão trabalhando')}. Hoje já foram ${plural(today.hours, 'hora', 'horas')} de trabalho.`
}

// ── A · Pergunte ──
function Pergunte({ p }: { p: P }) {
  const isMobile = useIsMobile()
  return (
    <>
      <section className="proto-hero" style={{ padding: isMobile ? '28px 14px 20px' : '56px 28px 44px', display: 'flex', flexDirection: 'column', alignItems: 'center', textAlign: 'center' }}>
        <img src={brandAsset('/minimalistLogo.png')} alt="" style={{ width: 44, height: 44, objectFit: 'contain' }} />
        <h1 style={{ margin: '16px 0 0', fontSize: isMobile ? 28 : 40, fontWeight: 700, letterSpacing: '-0.03em', lineHeight: 1.1, color: 'var(--text-primary)' }}>{greeting()}. O que você precisa?</h1>
        <p style={{ margin: '12px 0 26px', fontSize: 14, lineHeight: 1.55, color: 'var(--text-secondary)', maxWidth: 520, textWrap: 'balance' }}>{summary(p)}</p>
        <div style={{ width: '100%', maxWidth: 680, display: 'flex', justifyContent: 'center' }}><Ask p={p} placeholder="Peça, pergunte ou procure uma sessão…" chips={CHIPS} /></div>
      </section>
      <Cols cols="minmax(0, 1fr) minmax(0, 1fr) minmax(0, 1fr)">
        <NeedYou p={p} max={7} />
        <Stack><Now p={p} /><Resume p={p} max={3} /></Stack>
        <Stack><TodayBlock p={p} /><Shortcuts /></Stack>
      </Cols>
    </>
  )
}

// ── B · Mesa de trabalho ──
function Mesa({ p }: { p: P }) {
  const isMobile = useIsMobile()
  return (
    <>
      <header style={{ paddingTop: isMobile ? 0 : 4 }}>
        <div style={{ fontSize: 12, color: 'var(--text-tertiary)', marginBottom: 2 }}>{dateLine()}</div>
        <h1 style={{ margin: 0, fontSize: 22, fontWeight: 600, color: 'var(--text-primary)' }}>{greeting()}</h1>
        <p style={{ margin: '6px 0 0', fontSize: 14, color: 'var(--text-secondary)' }}>{summary(p)}</p>
      </header>
      <Ask p={p} placeholder="O que você precisa? Peça, pergunte ou procure uma sessão…" chips={CHIPS.slice(0, 3)} rows={1} />
      <Cols cols="minmax(0, 1fr) 290px">
        <Stack>
          <NeedYou p={p} max={5}><SampleQuestion /></NeedYou>
          <Resume p={p} max={6} grid />
        </Stack>
        <Stack><Now p={p} /><TodayBlock p={p} /><Shortcuts /></Stack>
      </Cols>
    </>
  )
}

// ── C · Conversa com a Nay ──
function Conversa({ p }: { p: P }) {
  const isMobile = useIsMobile()
  const { fleet, today } = p
  const peak = today.perHour.indexOf(Math.max(...today.perHour))
  const next = fleet.waiting[0]
  const at = useMemo(() => new Date().toISOString(), [])
  const say = (text: string) => <ChatBubble turn={{ role: 'assistant', text, at } as never} lang="pt" harness="agentistics" sessionId="proto-nay" />
  return (
    <>
      <div className="proto-hero" style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: isMobile ? 10 : 18, padding: isMobile ? 14 : '14px 22px' }}>
        {([[<Zap size={14} />, fleet.working.length, 'trabalhando'], [<Bell size={14} />, fleet.waiting.length, 'esperando você'], [<Clock size={14} />, Math.round(today.hours), 'horas hoje'], [<CheckCircle2 size={14} />, today.done, 'entregas hoje']] as const).map(([icon, n, label]) => (
          <span key={label} style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 12.5, color: 'var(--text-secondary)', flex: isMobile ? '1 1 40%' : undefined }}><span style={{ display: 'flex', color: 'var(--anthropic-orange)' }}>{icon}</span><strong style={{ fontSize: 18, fontWeight: 700, color: 'var(--text-primary)', fontVariantNumeric: 'tabular-nums' }}>{nInt(n)}</strong>{label}</span>
        ))}
        <span style={{ marginLeft: isMobile ? 0 : 'auto' }}><LinkButton to="/sessions">Ver as sessões</LinkButton></span>
      </div>
      <Cols cols="minmax(0, 1fr) 290px">
        <Section title={<><img src={brandAsset('/minimalistLogo.png')} alt="" style={{ width: 20, height: 20, objectFit: 'contain' }} /> Nay</>} action={<span style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>{dateLine()}</span>} style={{ minHeight: isMobile ? undefined : 620 }} contentStyle={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {say(`**${greeting()}.** Seu dia até agora: seus agentes somaram **${plural(today.hours, 'hora', 'horas')}** de trabalho em **${plural(today.sessions, 'sessão', 'sessões')}**${today.projects[0] ? `, quase tudo em **${today.projects[0]}**` : ''}.${today.done ? ` Ficaram prontas **${plural(today.done, 'entrega', 'entregas')}**.` : ''}`)}
          <div style={{ border: '1px solid var(--border-subtle)', borderRadius: 'var(--radius-lg)', padding: isMobile ? 12 : '14px 16px', background: 'var(--bg-elevated)' }}>
            <p style={{ margin: '0 0 10px', fontSize: 12, color: 'var(--text-secondary)' }}>Hoje, ao lado das últimas duas semanas. O pico de hoje foi às {peak}h.</p>
            <ActivityChart data={today.fortnight} theme={p.ctx.theme} height={130} forcedMetric="value" hideControls metricLabels={{ value: "Horas de trabalho dos agentes, por dia" }} />
          </div>
          {fleet.waiting.length > 0 && say(`${plural(fleet.waiting.length, 'sessão espera', 'sessões esperam')} você.${next ? ` A mais recente é **${next.session.title}**, em ${next.session.project}.` : ''} Quer começar por ela?`)}
          <div style={{ marginTop: 'auto', paddingTop: 8 }}>
            <Ask p={p} placeholder="Responda à Nay ou peça outra coisa…" chips={['Sim, abrir essa', 'O que ficou pronto hoje?', 'Quanto usei do meu plano?']} rows={1} />
          </div>
        </Section>
        <Stack><NeedYou p={p} max={5} /><Shortcuts /></Stack>
      </Cols>
    </>
  )
}

export default function InicioProto() {
  const ctx = useOutletContext<AppContext>()
  const { option = 'a' } = useParams()
  const p: P = { ctx, fleet: useProtoFleet(ctx), today: useToday(ctx) }
  const Body = option === 'b' ? Mesa : option === 'c' ? Conversa : Pergunte
  return <ProtoFrame screen="inicio" option={option}><Body p={p} /></ProtoFrame>
}
