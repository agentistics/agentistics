/**
 * ToolActivity — a run of tool calls as ONE quiet line that opens into its steps (CHAT.ACTIVITY,
 * PROTOTYPE — not wired into `SessionChat` yet; the options page mounts it with mocked turns).
 *
 * Three looks over one model (`lib/toolActivity.ts`):
 *  - `divider` (option A): the shared `SystemLine` — centred between hairlines, like a system notice.
 *  - `inline`  (option B): left-aligned under the assistant's column, where `WorkingNote` already sits.
 *  - `live`    (A outside, C inside — owner 2026-12-23): while RUNNING one line that follows the current action
 *              (icon + loader, "action N · Xs"); finished, the summary line. Opened, the steps are grouped into
 *              consecutive runs by kind, with a duration bar per step.
 *
 * Every row with a `ref` opens that exact step in the Live feed (`openArtifacts('live', ref)`), which
 * is where the raw command and its output already live — the summary hides nothing that is not one
 * click away.
 */

import { useEffect, useState } from 'react'
import { AlertTriangle, ArrowUpRight, Check, ChevronDown, Loader, Minus } from 'lucide-react'
import { SystemLine, SYS_LINK, SYS_TEXT } from './ChatBubble'
import { ActivityIcon, KindIcon, runColor } from './ActivityIcon'
import { openArtifacts } from '../../lib/artifactsStore'
import { useIsMobile } from '../../hooks/useIsMobile'
import { diffCounts, fmtMs, fmtSpan, groupSpanMs, hasMcpVerb, isBrowserRun, isBrowserStep, outputLabel, outputLines, runCounts, runLabel, runsOf, stepObject, stepVerb, stripOf, summarize, type ActivityGroup, type ActivityRun, type ActivityStep } from '../../lib/toolActivity'

export type ToolActivityVariant = 'divider' | 'inline' | 'live'

const MONO = "'JetBrains Mono', 'Fira Code', Menlo, Consolas, monospace"
const CODEY = new Set(['run', 'search', 'web', 'mcp', 'other'])

function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) return
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [active])
  return now
}

/** Text that WRAPS to at most two lines and is cut only after that — a command or a path is never hidden behind "…" on one line. */
const CLAMP2: React.CSSProperties = {
  display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden', overflowWrap: 'anywhere',
}

/**
 * The bar and the time at the end of a row: bar length = this step's share of the longest one in the group. On a phone the
 * bar drops to its own line under the text (as the prototype's grid does) so it keeps its full length and the text keeps its room.
 */
function DurationBar({ ms, max, color, pt, isMobile }: { ms: number | null; max: number; color: string; pt: boolean; isMobile: boolean }) {
  const pct = ms !== null && max > 0 ? Math.max(6, Math.round((ms / max) * 100)) : 0
  const bar = (
    <span aria-hidden style={{
      height: 5, borderRadius: 3, background: 'var(--border)', overflow: 'hidden',
      ...(isMobile ? { order: 10, flex: '0 0 auto', width: 'calc(100% - 22px)', margin: '0 0 6px 22px' } : { width: 92, flexShrink: 0 }),
    }}>
      {ms !== null && <span data-duration-bar style={{ display: 'block', height: '100%', width: `${pct}%`, borderRadius: 3, background: color }} />}
    </span>
  )
  const time = <span style={{ minWidth: 44, textAlign: 'right', fontSize: 11, color: 'var(--text-tertiary)', whiteSpace: 'nowrap' }}>{fmtMs(ms, pt) ?? ''}</span>
  return isMobile
    ? <>{bar}<span style={{ marginLeft: 'auto', flexShrink: 0 }}>{time}</span></>
    : <span style={{ marginLeft: 'auto', display: 'inline-flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>{bar}{time}</span>
}

function StepRow({ step, pt, timing }: { step: ActivityStep; pt: boolean; timing?: { ms: number | null; max: number; color: string } }) {
  const isMobile = useIsMobile()
  const object = stepObject(step, pt)
  const counts = diffCounts(step)
  const icon = step.status === 'running'
    ? <Loader size={12} className="ag-working-spin" style={{ color: SYS_TEXT }} />
    : step.status === 'error'
      ? <AlertTriangle size={12} style={{ color: 'var(--accent-red)' }} />
      : step.status === 'unfinished'
        ? <Minus size={12} style={{ color: 'var(--text-tertiary)' }} />
        : <Check size={12} style={{ color: 'var(--text-tertiary)' }} />
  const body = (
    <>
      <span aria-hidden style={{ width: 14, display: 'inline-flex', justifyContent: 'center', flexShrink: 0 }}>{icon}</span>
      <span style={{ color: step.status === 'error' ? 'var(--accent-red)' : 'var(--text-tertiary)', flexShrink: 0, whiteSpace: 'nowrap' }}>
        {stepVerb(step, pt)}
      </span>
      {hasMcpVerb(step) && <span aria-hidden style={{ color: 'var(--text-tertiary)', flexShrink: 0 }}>›</span>}
      <span title={step.detail ?? object} style={{
        color: 'var(--text-primary)', fontWeight: 500, minWidth: 0, ...CLAMP2,
        ...(isMobile ? { flex: '1 1 120px' } : {}),
        ...(CODEY.has(step.kind) ? { fontFamily: MONO, fontSize: 11, fontWeight: 400 } : {}),
      }}>{object}</span>
      {/* The diff counts are a desktop detail, as in the prototype: at 390 they would squeeze the file name. */}
      {counts && !isMobile && (
        <span data-diff-counts style={{ flexShrink: 0, fontSize: 11, whiteSpace: 'nowrap' }}>
          <span style={{ color: 'var(--accent-green, #22c55e)' }}>+{counts.added}</span>{' '}
          <span style={{ color: 'var(--accent-red, #ef4444)' }}>−{counts.removed}</span>
        </span>
      )}
      {step.ref && step.kind === 'edit' && !isMobile && (
        <span data-live-chip style={{ display: 'inline-flex', alignItems: 'center', gap: 3, flexShrink: 0, fontSize: 11, color: SYS_LINK, padding: '1px 7px', borderRadius: 99, background: 'var(--anthropic-orange-dim)', whiteSpace: 'nowrap' }}>
          Live <ArrowUpRight size={11} aria-hidden />
        </span>
      )}
      {step.ref && !(step.kind === 'edit' && !isMobile) && <ArrowUpRight data-act-go className="ag-act-go" size={12} style={{ marginLeft: step.ref && !timing ? 'auto' : 0, flexShrink: 0, color: SYS_LINK }} />}
      {timing && <DurationBar ms={timing.ms} max={timing.max} color={timing.color} pt={pt} isMobile={isMobile} />}
    </>
  )
  const row: React.CSSProperties = {
    display: 'flex', alignItems: 'center', gap: 8, width: '100%', minWidth: 0,
    padding: isMobile ? '6px 10px 0' : '3px 10px', minHeight: isMobile ? 44 : 24,
    ...(isMobile ? { flexWrap: 'wrap' as const, rowGap: 4 } : {}),
    fontSize: 12, lineHeight: 1.4, textAlign: 'left',
    border: 'none', background: 'none', font: 'inherit', color: 'inherit',
  }
  const main = step.ref
    ? <button type="button" className="ag-act-row" onClick={() => openArtifacts('live', step.ref)}
        aria-label={`${stepVerb(step, pt)} ${object} — ${pt ? 'abrir no Live' : 'open in Live'}`}
        style={{ ...row, cursor: 'pointer', borderRadius: 6 }}>{body}</button>
    : <div style={row}>{body}</div>
  const errorText = step.status === 'error' && step.output ? step.output.trim().split('\n')[0] : ''
  const withError = errorText ? (
    <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
      {main}
      <div data-step-error style={{ padding: '0 10px 4px 32px', fontFamily: MONO, fontSize: 11, color: 'var(--accent-red)', overflowWrap: 'anywhere' }}>{errorText}</div>
    </div>
  ) : main
  if (!step.output || errorText) return withError
  if (step.kind === 'delegate' || step.kind === 'mcp') return <StepDetail step={step} pt={pt} isMobile={isMobile} main={main} object={object} />
  return <StepWithOutput step={step} pt={pt} isMobile={isMobile} main={main} object={object} />
}

/**
 * A step that carries what it PRINTED (item 35: "the command and its output, not just 'execute'"): the row as always, plus
 * a quiet "output" toggle beside it that opens the output below — collapsed by default, its own scroll, the tail already
 * trimmed by the source. The toggle is a sibling of the row, never inside it (the row is itself a button when it has a ref).
 */
/** A worker / MCP step opens its detail IN PLACE: what it was asked (ARGUMENTOS) and what it answered (RESPOSTA). */
function StepDetail({ step, pt, isMobile, main, object }: { step: ActivityStep; pt: boolean; isMobile: boolean; main: React.ReactNode; object: string }) {
  const [open, setOpen] = useState(false)
  const block: React.CSSProperties = {
    margin: '0 10px 6px 32px', padding: '6px 8px', maxHeight: 180, overflow: 'auto', fontFamily: MONO, fontSize: 11, lineHeight: 1.45,
    whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', color: 'var(--text-secondary)', background: 'var(--bg-base, transparent)',
    border: '1px solid var(--border)', borderRadius: 6,
  }
  const head: React.CSSProperties = { margin: '2px 10px 2px 32px', fontSize: 10, letterSpacing: '0.08em', textTransform: 'uppercase', color: 'var(--text-tertiary)' }
  return (
    <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
      <div style={{ display: 'flex', alignItems: 'center', minWidth: 0 }}>
        <div style={{ flex: 1, minWidth: 0, display: 'flex' }}>{main}</div>
        <button type="button" className="ag-tap-icon" onClick={() => setOpen(!open)} aria-expanded={open}
          aria-label={`${open ? (pt ? 'Ocultar' : 'Hide') : (pt ? 'Mostrar' : 'Show')} ${pt ? 'detalhes' : 'details'}: ${object}`}
          style={{ display: 'inline-flex', alignItems: 'center', border: 'none', background: 'none', color: SYS_LINK, cursor: 'pointer', padding: isMobile ? '0 10px' : '0 8px', minHeight: 24, minWidth: 24, justifyContent: 'center' }}>
          <ChevronDown size={12} aria-hidden style={{ transition: 'transform 140ms', transform: open ? 'rotate(180deg)' : 'none' }} />
        </button>
      </div>
      {open && (
        <>
          {step.detail && <><div style={head}>{pt ? 'Argumentos' : 'Arguments'}</div><pre data-testid="step-args" style={block}>{step.detail}</pre></>}
          {step.output && <><div style={head}>{pt ? 'Resposta' : 'Answer'}</div><pre data-testid="tool-output" style={block}>{step.output}</pre></>}
        </>
      )}
    </div>
  )
}

function StepWithOutput({ step, pt, isMobile, main, object }: { step: ActivityStep; pt: boolean; isMobile: boolean; main: React.ReactNode; object: string }) {
  const [open, setOpen] = useState(false)
  const label = outputLabel(step.kind, pt, step.output)
  const diff = step.output ? outputLines(step.kind, step.output) : null
  return (
    <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
      <div style={{ display: 'flex', alignItems: 'center', minWidth: 0 }}>
        <div style={{ flex: 1, minWidth: 0, display: 'flex' }}>{main}</div>
        <button type="button" onClick={() => setOpen(!open)} aria-expanded={open}
          aria-label={`${open ? (pt ? 'Ocultar' : 'Hide') : (pt ? 'Mostrar' : 'Show')} ${label}: ${object}`}
          style={{
            display: 'inline-flex', alignItems: 'center', gap: 3, flexShrink: 0,
            border: 'none', background: 'none', font: 'inherit', fontSize: 11, color: SYS_LINK, cursor: 'pointer',
            padding: isMobile ? '0 10px' : '0 10px 0 4px', minHeight: isMobile ? 44 : 24, ...(isMobile ? { minWidth: 44 } : {}),
          }}>
          {label}
          <ChevronDown size={12} aria-hidden style={{ transition: 'transform 140ms', transform: open ? 'rotate(180deg)' : 'none' }} />
        </button>
      </div>
      {open && (
        <pre data-testid="tool-output" style={{
          margin: '2px 10px 6px 32px', padding: '6px 8px', maxHeight: 220, overflow: 'auto',
          fontFamily: MONO, fontSize: 11, lineHeight: 1.45, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere',
          // Neutral even on a failed step: the row's icon and verb already say it failed, and most of a failing
          // command's output is ordinary text — painting all of it in the fault colour drowns the line that matters.
          color: 'var(--text-secondary)',
          background: 'var(--bg-base, transparent)', border: '1px solid var(--border)', borderRadius: 6,
        }}>{diff
          // A change reads as a diff: added lines green, removed red, the hunk header dim — the step's own colours, never a fault.
          ? diff.map((l, i) => (
              <span key={i} data-mark={l.mark ?? undefined} style={{ display: 'block', color: l.mark === 'add' ? 'var(--accent-green, #22c55e)' : l.mark === 'del' ? 'var(--accent-red, #ef4444)' : l.mark === 'hunk' ? 'var(--text-tertiary, var(--text-secondary))' : undefined }}>{l.text || ' '}</span>
            ))
          : step.output}</pre>
      )}
    </div>
  )
}

/** The opened detail: steps grouped into CONSECUTIVE runs by kind — a coloured header per run, one row per step. */
function RunsCard({ group, pt, now }: { group: ActivityGroup; pt: boolean; now: number }) {
  const runs: ActivityRun[] = runsOf(group, now)
  const max = Math.max(0, ...runs.flatMap(r => r.steps.map(t => t.ms ?? 0)))
  return (
    <div style={{
      display: 'flex', flexDirection: 'column', padding: '4px 0', width: '100%', minWidth: 0,
      background: 'color-mix(in srgb, var(--bg-surface) 70%, transparent)',
      border: '1px solid var(--border)', borderRadius: 'var(--radius-md)',
    }}>
      {runs.map((run, i) => {
        const color = runColor(run.kind, isBrowserRun(run))
        return (
          <div key={i} data-run-kind={run.kind} style={{ display: 'flex', flexDirection: 'column', paddingBottom: 4 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 10px 2px', color, minWidth: 0 }}>
              <KindIcon kind={run.kind} size={13} color={color} browser={isBrowserRun(run)} />
              <span data-run-label style={{ fontSize: 11, fontWeight: 600, letterSpacing: '0.08em', textTransform: 'uppercase', minWidth: 0, overflowWrap: 'anywhere' }}>{runLabel(run, pt)}</span>
              <span style={{ marginLeft: 'auto', flexShrink: 0, fontSize: 11, color: 'var(--text-tertiary)', whiteSpace: 'nowrap' }}>{runCounts(run, pt)}</span>
            </div>
            {run.steps.map((t, j) => <StepRow key={`${t.step.ref ?? ''}${j}`} step={t.step} pt={pt} timing={{ ms: t.ms, max, color }} />)}
          </div>
        )
      })}
    </div>
  )
}

/** The closed line while the run is live: it follows the CURRENT action by itself — icon with its loader, verb + object, "action N · Xs". */
function LiveLine({ group, pt, span, open, onToggle }: { group: ActivityGroup; pt: boolean; span: string | null; open: boolean; onToggle: () => void }) {
  const isMobile = useIsMobile()
  const step = group.steps[group.steps.length - 1]!
  const color = runColor(step.kind, isBrowserStep(step))
  const object = stepObject(step, pt)
  return (
    <button type="button" onClick={onToggle} aria-expanded={open} data-live-line style={{
      display: 'inline-flex', alignItems: 'center', gap: 8, minWidth: 0, maxWidth: '100%', border: 'none', background: 'none', padding: 0,
      font: 'inherit', color: 'inherit', cursor: 'pointer', ...(isMobile ? { minHeight: 44 } : {}),
    }}>
      <span style={{ position: 'relative', display: 'inline-flex', width: 22, height: 22, alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
        <Loader size={22} strokeWidth={1.5} className="ag-working-spin" style={{ position: 'absolute', color }} />
        <KindIcon kind={step.kind} size={12} color={color} browser={isBrowserStep(step)} />
      </span>
      <span style={{ flexShrink: 0, whiteSpace: 'nowrap', color: 'var(--text-tertiary)' }}>{stepVerb(step, pt)}</span>
      <span title={step.detail ?? object} style={{ minWidth: 0, ...CLAMP2, color: 'var(--text-primary)', fontWeight: 500 }}>{object}</span>
      <span style={{ flexShrink: 0, whiteSpace: 'nowrap', opacity: 0.8 }}>
        {pt ? 'ação' : 'action'} {group.steps.length}{span && ` · ${span}`}
      </span>
      <ChevronDown size={13} style={{ flexShrink: 0, transition: 'transform 140ms', transform: open ? 'rotate(180deg)' : 'none' }} />
    </button>
  )
}

export function ToolActivity({ group, lang, variant, defaultOpen = false, now: nowProp }: {
  group: ActivityGroup
  lang: 'pt' | 'en'
  variant: ToolActivityVariant
  defaultOpen?: boolean
  /** Fixed clock for screenshots; absent = live clock while running. */
  now?: number
}) {
  const pt = lang === 'pt'
  const isMobile = useIsMobile()
  /**
   * THE READER'S CHOICE, kept apart from the default. `null` = nobody has clicked: the line follows
   * the run (the live tail while it runs, `defaultOpen` once it has ended). Once clicked it is the
   * reader's, and it STAYS theirs through every live update and after the run finishes. It used to
   * be one boolean that the live tail was derived from (`!open`) and that was reset when the run
   * ended: collapsing a running group only swapped the full list for the same tail card — so the
   * click looked ignored — and the choice was thrown away the moment the run finished.
   */
  const [choice, setChoice] = useState<boolean | null>(null)
  const open = choice ?? defaultOpen
  const setOpen = (v: boolean) => setChoice(v)
  const ticking = useNow(group.running && nowProp === undefined)
  const now = nowProp ?? ticking
  const span = fmtSpan(groupSpanMs(group, now))
  const errors = group.steps.filter(s => s.status === 'error').length
  const unfinished = group.steps.some(s => s.status === 'unfinished')
  const summary = summarize(group.steps, group.running, pt)
  
  const label = (
    <>
      <ActivityIcon steps={group.steps} />
      <span title={summary} style={{ minWidth: 0, ...CLAMP2 }}>{summary}</span>
      {group.running
        ? <Loader size={12} className="ag-working-spin" style={{ flexShrink: 0 }} />
        : errors > 0 ? <AlertTriangle size={12} style={{ flexShrink: 0, color: 'var(--accent-red)' }} />
          : unfinished ? <Minus size={12} style={{ flexShrink: 0 }} /> : null}
      <span style={{ flexShrink: 0, whiteSpace: 'nowrap', opacity: 0.8 }}>
        {errors > 0 && <span style={{ color: 'var(--accent-red)' }}>{' · '}{errors} {pt ? (errors === 1 ? 'falhou' : 'falharam') : 'failed'}</span>}
        {span && ` · ${span}`}
      </span>
      <ChevronDown size={13} style={{ flexShrink: 0, transition: 'transform 140ms', transform: open ? 'rotate(180deg)' : 'none' }} />
    </>
  )
  const toggle: React.CSSProperties = {
    display: 'inline-flex', flexDirection: 'column', alignItems: 'stretch', gap: 5, minWidth: 0, maxWidth: '100%',
    border: 'none', background: 'none', padding: 0, font: 'inherit', color: 'inherit', cursor: 'pointer', textAlign: 'left',
    ...(isMobile ? { minHeight: 44, justifyContent: 'center' } : {}),
  }
  // The strip under the summary: one segment per step, kind colour, width by duration (a step with no time keeps a minimum).
  const segments = variant === 'divider' ? [] : stripOf(group, now)
  const strip = segments.length > 0 && (
    <span data-activity-strip aria-hidden style={{ display: 'flex', gap: 2, height: 4, marginLeft: 19, maxWidth: 320 }}>
      {segments.map((g, i) => (
        <i key={i} data-strip-seg={g.kind} style={{
          flex: `${g.weight} 1 0`, minWidth: 4, borderRadius: 99, opacity: g.status === 'error' ? 1 : 0.75,
          background: g.status === 'error' ? 'var(--accent-red)' : g.status === 'unfinished' ? 'var(--border-strong, var(--border))' : runColor(g.kind, g.browser),
        }} />
      ))}
    </span>
  )
  const button = (
    <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} style={toggle}>
      <span style={{ display: 'flex', alignItems: 'center', gap: 5, minWidth: 0 }}>{label}</span>
      {strip}
    </button>
  )

  if (variant === 'divider') {
    return (
      <SystemLine isMobile={isMobile} below={open && (
        <div style={{ width: isMobile ? '100%' : '88%', paddingBottom: 6 }}><RunsCard group={group} pt={pt} now={now} /></div>
      )}>
        {button}
      </SystemLine>
    )
  }

  // inline + live. LIVE while running and nobody has chosen: ONE line that follows the current action (option A);
  // opened (by the reader, or once finished with `defaultOpen`) the steps are grouped into runs by kind (the C detail).
  const liveLine = variant === 'live' && group.running && group.steps.length > 0
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0, fontSize: 11, color: SYS_TEXT }}>
      <div style={{ display: 'flex', minWidth: 0 }}>
        {liveLine ? <LiveLine group={group} pt={pt} span={span} open={open} onToggle={() => setOpen(!open)} /> : button}
      </div>
      {open && <RunsCard group={group} pt={pt} now={now} />}
    </div>
  )
}
