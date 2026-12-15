/**
 * SessionFiling — the ONE dialog that answers "where does this session belong", end to end.
 *
 * It replaces a picker that could only ever name a DELIVERY, and it exists because of two things
 * that were wrong at once:
 *
 *  - **A delivery does not take sessions.** The delivery is the unit of delivery; the subtask is
 *    the unit of work, and a session does work. So filing is a delivery AND a subtask, always, and
 *    a dialog that asked only the first half left the second to a control on another screen.
 *  - **A session that is already filed was shown a list of OTHER deliveries.** Opening the filing
 *    control on filed work should show THAT work — where it sits, what else is in it, and the way
 *    out — not a search field over everything else, with the current one as a row among strangers.
 *
 * So there are two faces, decided by one fact:
 *
 *  - FILED: the delivery itself. Its name, its status, its subtasks with this session's own marked,
 *    and the verbs. Moving between subtasks is one click, here. Changing DELIVERY is a deliberate
 *    second gesture, because it is a different question and it is rarely the one being asked.
 *  - UNFILED: pick the delivery, then the subtask — two steps in one dialog, with "create" on both,
 *    so filing new work never means visiting the board.
 */

import { useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { ArrowLeft, Check, CornerDownRight, ExternalLink, Plus, Search, Unlink, Users, X } from 'lucide-react'
import { useIsMobile } from '../../hooks/useIsMobile'
import { overlayPadding } from '../../lib/mobileOverlay'
import { useDismissOverlay } from '../../lib/dismissOverlay'
import { HARNESS_LABELS } from '../../lib/harness'
import type { HarnessId } from '@agentistics/core'
import {
  addSubtask, attachSession, createTask, detachSession, useTaskDetail, useTaskList, useTaskStatuses,
  type AttachRefusalReason, type Subtask, type TaskListRow,
} from '../../lib/tasks'
import { BlockedSubtaskResolve } from './BlockedSubtaskResolve'
import { classifyForFiling, filterFilingRows, FILING_SEARCH_MIN, type FilingRow } from './subtaskFiling'
import {
  ALL, filterRowsByHarness, filterRowsByRepo, harnessFilterOptions, harnessTabLabel,
  repoFilterOptions, repoTabLabel,
} from './deliveryPickerFilter'
import { TabStrip } from '../sessions/formBits'
import { button, field, microLabel, pill, statusStyle, surface } from './board'
import { boardCopy, statusLabel, type Lang } from './copy'

/**
 * The sentence for a refusal `fileInto` does not open a dedicated dialog for. `blocked` is handled
 * separately (`BlockedSubtaskResolve`) and never reaches this. `subtask_in_group` names the actual
 * rule (§F.1); everything else this endpoint could still answer (a stale reference, a dropped
 * request) gets an honest "nothing changed" rather than pretending to explain a cause the client
 * cannot actually distinguish.
 */
function attachRefusalMessage(reason: AttachRefusalReason, pt: boolean): string {
  if (reason === 'subtask_in_group') {
    return pt
      ? 'Esta subtarefa pertence a um grupo e não pode receber uma sessão diretamente — filie no grupo em vez dela.'
      : 'This subtask belongs to a group and cannot hold a session directly — file it on the group instead.'
  }
  return pt
    ? 'Não foi possível filiar a sessão aqui. Nada mudou — tente de novo.'
    : 'Could not file the session here. Nothing changed — try again.'
}

export interface SessionFilingProps {
  session: { id: string; title: string; harness?: string; task?: string }
  lang: Lang
  onClose: () => void
  /** The filing changed — the caller re-reads whatever it draws. */
  onChanged: () => void | Promise<void>
  /** Open the delivery's own page. Absent where there is nowhere to navigate. */
  onOpenTask?: (taskId: string) => void
}

export function SessionFiling(p: SessionFilingProps) {
  const isMobile = useIsMobile()
  const copy = boardCopy(p.lang)
  const pt = p.lang === 'pt'
  const dismiss = useDismissOverlay(p.onClose)
  const { rows, reload } = useTaskList()
  const { statuses } = useTaskStatuses()

  /**
   * The delivery this session is filed under, matched by NAME — what the fleet row carries. The id
   * lives on the server's record, not on the wire, so this is the honest join this side can make.
   */
  const filed = useMemo(
    () => (p.session.task ? (rows ?? []).find(r => r.task.title === p.session.task) : undefined),
    [rows, p.session.task],
  )

  /** The delivery being LOOKED AT: the one it is filed under, or the one just picked. */
  const [chosen, setChosen] = useState<TaskListRow | null>(null)
  /** True while the reader deliberately asked to change delivery on already-filed work. */
  const [moving, setMoving] = useState(false)
  const target = moving ? chosen : (filed ?? chosen)

  const { detail, reload: reloadDetail } = useTaskDetail(target?.task.id)
  const [q, setQ] = useState('')
  /** The FILED branch's own search, over this delivery's subtasks — separate state from `q`
   *  (the delivery-picker's own search box) because the two lists never show at once. */
  const [subtaskQuery, setSubtaskQuery] = useState('')
  /** The delivery-picker's repo/harness tabs (`ALL` = no filter on that dimension). Typed `string`,
   *  not the narrow literal `ALL` would otherwise infer, since `TabStrip` hands back any of the
   *  dynamic repo/harness values on a pick. */
  const [repoFilter, setRepoFilter] = useState<string>(ALL)
  const [harnessFilter, setHarnessFilter] = useState<string>(ALL)
  const [busy, setBusy] = useState(false)
  const [draft, setDraft] = useState('')
  const [adding, setAdding] = useState(false)
  /** Set when the server refuses an attach because the subtask is still blocked. */
  const [blocked, setBlocked] = useState<{ taskId: string; subtaskId: string; blockedBy: string[] } | null>(null)
  /**
   * Any OTHER refusal — `blocked` opens its own dialog above; every other reason (most notably
   * `subtask_in_group`, §F.1: the target is a group MEMBER, which can never hold a session) used to
   * fall through here with nothing shown, so the dialog looked as if the file had succeeded while
   * the session stayed exactly where it was. Same lightweight pattern `BlockedSubtaskResolve` uses
   * for its own non-blocked refusal, rather than a second modal component for one sentence.
   */
  const [fileError, setFileError] = useState<string | null>(null)

  const refresh = async () => { await reload(); await reloadDetail(); await p.onChanged() }

  const filedRow = detail?.sessions.find(s => s.id === p.session.id)
  const here = filedRow?.subtaskId ?? null
  /** True only when the session is actually filed on THIS delivery directly — not merely absent
   *  from it, which also reads `subtaskId` as `null` via the fallback above. */
  const directOn = filedRow != null && filedRow.subtaskId == null

  // A different delivery is now being looked at — the FILED branch's own search is over ITS
  // subtasks, and stale text from the last delivery would silently hide every row of the new one.
  useEffect(() => { setSubtaskQuery('') }, [target?.task.id])

  const allRows = useMemo(() => rows ?? [], [rows])

  /** The delivery-picker's text search, over EVERY delivery — unaffected by the repo/harness tabs,
   *  so "create X" below can tell "X exists somewhere" from "X exists in the tab I'm looking at". */
  const searched = useMemo(() => {
    const needle = q.trim().toLowerCase()
    return needle ? allRows.filter(r => r.task.title.toLowerCase().includes(needle)) : allRows
  }, [allRows, q])

  const repoOptions = useMemo(() => repoFilterOptions(allRows), [allRows])
  const harnessOptions = useMemo(() => harnessFilterOptions(allRows), [allRows])

  const byHarness = useMemo(() => filterRowsByHarness(searched, harnessFilter), [searched, harnessFilter])
  /** The delivery-picker's actual list — search, then harness, then repo. */
  const shown = useMemo(() => filterRowsByRepo(byHarness, repoFilter), [byHarness, repoFilter])

  /** `subtaskId` omitted files the session directly on the delivery — see spec §4.1/§4.4. */
  const fileInto = async (taskId: string, subtaskId?: string) => {
    setBusy(true)
    setFileError(null)
    const result = await attachSession(taskId, p.session.id, subtaskId)
    setBusy(false)
    if (!result.ok) {
      if (result.reason === 'blocked' && subtaskId) {
        // The dialog it opens is HANDED the answer, never asked to guess it — the ids `planAttach`
        // named are exactly what it needs. A direct-on-the-delivery file can never come back
        // `blocked` — only a subtask carries `blockedBy` — so this branch only ever fires with one.
        setBlocked({ taskId, subtaskId, blockedBy: result.blockedBy ?? [] })
        return
      }
      // Every OTHER refusal (most notably `subtask_in_group`, §F.1) used to fall through here
      // silently — the dialog just sat there as if nothing had been asked, with the session left
      // exactly where it was and no reason on screen for why the radio never moved.
      setFileError(attachRefusalMessage(result.reason, pt))
      return
    }
    setMoving(false)
    await refresh()
  }

  /** Create a subtask in the delivery being looked at and file this session into it. */
  const createAndFile = async () => {
    const title = draft.trim()
    if (!title || !target) return
    setBusy(true)
    const ok = await addSubtask(target.task.id, title)
    if (ok) {
      const res = await fetch(`/api/tasks/${encodeURIComponent(target.task.id)}`)
      const body = res.ok ? await res.json() as { task: { subtasks: Subtask[] } } : null
      const made = body?.task.subtasks.filter(s => s.title === title).slice(-1)[0]
      // A subtask that cannot be found again is still CREATED — the session simply stays where it
      // was, and the row above is one click away. Filing into a guess would be worse.
      if (made) await attachSession(target.task.id, p.session.id, made.id)
    }
    setBusy(false); setDraft(''); setAdding(false); setMoving(false)
    await refresh()
  }

  const newDelivery = async () => {
    const title = q.trim()
    if (!title) return
    setBusy(true)
    const made = await createTask(title)
    setBusy(false)
    if (!made) return
    await reload()
    // Straight to step two: a delivery with no subtask cannot hold this session yet, and saying so
    // is the whole point of the rule.
    setChosen({ task: made } as TaskListRow)
    setQ('')
    setAdding(true)
  }

  const head = (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
      {(moving || (chosen && !filed)) && (
        <button
          onClick={() => { setChosen(null); setMoving(false) }}
          title={pt ? 'Voltar' : 'Back'}
          style={{ ...button(isMobile), height: isMobile ? 44 : 26, padding: '0 8px' }}
        ><ArrowLeft size={13} /></button>
      )}
      <span style={microLabel}>
        {target && !moving ? copy.delivery : copy.fileUnder}
      </span>
      <span style={{ flex: 1 }} />
      <button
        onClick={p.onClose}
        aria-label={pt ? 'Fechar' : 'Close'}
        className="ag-tap-icon"
        style={{
          background: 'none', border: 'none', color: 'var(--text-tertiary)', cursor: 'pointer',
          display: 'flex', width: 22, height: 22, alignItems: 'center', justifyContent: 'center',
        }}
      ><X size={16} /></button>
    </div>
  )

  /**
   * One PICKABLE row of the subtask list — a radio, because exactly one of them is true. Covers
   * both a loose subtask and a GROUP (§F.1: a group is a normal filing target, just like a loose
   * subtask), which is why it takes a `group` flag rather than being two near-identical copies —
   * the only difference is the small marker that tells the two apart.
   */
  const subtaskRow = (st: Subtask, opts?: { group?: boolean }) => {
    const on = here === st.id
    return (
      <button data-agx-write
        key={st.id}
        onClick={() => void fileInto(target!.task.id, st.id)}
        disabled={busy || on}
        aria-pressed={on}
        style={{
          display: 'flex', alignItems: 'center', gap: 8, width: '100%', minWidth: 0, textAlign: 'left',
          minHeight: isMobile ? 44 : 32, padding: isMobile ? '8px 10px' : '6px 9px',
          borderRadius: 7, font: 'inherit', fontSize: 12.5,
          border: `1px solid ${on ? 'var(--anthropic-orange)' : 'transparent'}`,
          background: on ? 'var(--anthropic-orange-dim)' : 'transparent',
          color: on ? 'var(--anthropic-orange)' : 'var(--text-secondary)',
          cursor: on || busy ? 'default' : 'pointer',
        }}
      >
        <span style={{
          width: 12, height: 12, borderRadius: 6, flexShrink: 0,
          border: `1px solid ${on ? 'var(--anthropic-orange)' : 'var(--border)'}`,
          background: on ? 'radial-gradient(circle, var(--anthropic-orange) 0 3px, transparent 4px)' : 'transparent',
        }} />
        {opts?.group
          ? <Users size={11} style={{ opacity: 0.7, flexShrink: 0 }} />
          : <CornerDownRight size={11} style={{ opacity: 0.6, flexShrink: 0 }} />}
        <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {st.title}
        </span>
        {opts?.group && (
          <span style={{ ...pill('var(--text-tertiary)'), fontSize: 9, padding: '1px 6px', flexShrink: 0 }}>
            {pt ? 'grupo' : 'group'}
          </span>
        )}
        <span style={{ marginLeft: 'auto', ...microLabel, fontSize: 9.5, flexShrink: 0 }}>
          {statusLabel(st.status, p.lang, statuses)}
        </span>
      </button>
    )
  }

  /**
   * A group MEMBER (§F.1) — never pickable, the server refuses it outright (`subtask_in_group`).
   * Drawn inert (dimmed, no radio, `disabled`) rather than omitted: the reader still sees this piece
   * of work exists and where it sits, but nothing here invites a click that would only round-trip to
   * a refusal. The explanation is ON the row (not only in a hover `title`, which a phone never
   * shows) — naming the group is what makes "why can't I pick this" answer itself.
   */
  const memberRow = (st: Subtask, groupTitle: string | undefined) => (
    <div
      key={st.id}
      aria-disabled="true"
      title={pt
        ? `Faz parte do grupo${groupTitle ? ` "${groupTitle}"` : ''} — sessões vão no grupo, não aqui.`
        : `Part of the group${groupTitle ? ` "${groupTitle}"` : ''} — sessions go to the group, not here.`}
      style={{
        display: 'flex', alignItems: 'center', gap: 8, width: '100%', minWidth: 0, textAlign: 'left',
        minHeight: isMobile ? 44 : 32, padding: isMobile ? '8px 10px' : '6px 9px',
        borderRadius: 7, fontSize: 12.5, border: '1px solid transparent',
        color: 'var(--text-tertiary)', opacity: 0.6, cursor: 'not-allowed',
      }}
    >
      <span style={{ width: 12, flexShrink: 0 }} />
      <CornerDownRight size={11} style={{ opacity: 0.5, flexShrink: 0 }} />
      <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
        {st.title}
      </span>
      <span style={{
        marginLeft: 'auto', display: 'inline-flex', alignItems: 'center', gap: 3, flexShrink: 0,
        ...pill('var(--text-tertiary)'), fontSize: 9, padding: '1px 6px', maxWidth: 130,
      }}>
        <Users size={9} style={{ flexShrink: 0 }} />
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {groupTitle ?? (pt ? 'grupo' : 'group')}
        </span>
      </span>
    </div>
  )

  /** Render one classified row (`subtaskFiling.ts`) — a loose subtask and a group share the
   *  pickable row; a group member gets its own inert one. */
  const filingRow = (row: FilingRow) => {
    if (row.kind === 'group') return subtaskRow(row.subtask, { group: true })
    if (row.kind === 'member') return memberRow(row.subtask, row.groupTitle)
    return subtaskRow(row.subtask)
  }

  /**
   * The "no breakdown" option — file straight on the delivery, no subtask. Drawn like a subtask
   * row (same radio, same icon, same list) because it is one more place the session can sit, not
   * a lesser control — it leads the list because it is the simplest of the three shapes a task can
   * take (spec §4.4, diagram #1).
   */
  const directRow = () => (
    <button data-agx-write
      key="__direct__"
      onClick={() => void fileInto(target!.task.id)}
      disabled={busy || directOn}
      aria-pressed={directOn}
      style={{
        display: 'flex', alignItems: 'center', gap: 8, width: '100%', minWidth: 0, textAlign: 'left',
        minHeight: isMobile ? 44 : 32, padding: isMobile ? '8px 10px' : '6px 9px',
        borderRadius: 7, font: 'inherit', fontSize: 12.5, fontStyle: 'italic',
        border: `1px solid ${directOn ? 'var(--anthropic-orange)' : 'transparent'}`,
        background: directOn ? 'var(--anthropic-orange-dim)' : 'transparent',
        color: directOn ? 'var(--anthropic-orange)' : 'var(--text-secondary)',
        cursor: directOn || busy ? 'default' : 'pointer',
      }}
    >
      <span style={{
        width: 12, height: 12, borderRadius: 6, flexShrink: 0,
        border: `1px solid ${directOn ? 'var(--anthropic-orange)' : 'var(--border)'}`,
        background: directOn ? 'radial-gradient(circle, var(--anthropic-orange) 0 3px, transparent 4px)' : 'transparent',
      }} />
      <CornerDownRight size={11} style={{ opacity: 0.6, flexShrink: 0 }} />
      <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
        {pt ? '— direto na tarefa —' : '— directly on the task —'}
      </span>
    </button>
  )

  const body = target
    ? (
      // ── THE DELIVERY ITSELF ────────────────────────────────────────────────────────────────
      <div style={{ display: 'grid', gap: 10, minWidth: 0 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <span style={{ fontSize: 14, fontWeight: 650, color: 'var(--text-primary)', minWidth: 0 }}>
            {target.task.title}
          </span>
          <span style={{
            ...pill(statusStyle(statuses, target.task.status).color),
            background: statusStyle(statuses, target.task.status).dim,
          }}>
            {statusLabel(target.task.status, p.lang, statuses)}
          </span>
        </div>

        <span style={{ ...microLabel, fontSize: 9 }}>
          {pt
            ? 'Onde a sessão fica — direto na tarefa, ou em UMA subtarefa'
            : 'Where the session sits — directly on the task, or under ONE subtask'}
        </span>

        {fileError && (
          <p style={{ margin: 0, fontSize: 11.5, color: 'var(--accent-red)', lineHeight: 1.5 }}>
            {fileError}
          </p>
        )}

        {(() => {
          const filingRows = classifyForFiling(detail?.subtasks ?? [])
          // Below `FILING_SEARCH_MIN` subtasks, a search box is a control with nothing worth
          // typing into — the same threshold the settings dropdown's own type-to-filter box uses.
          const showSearch = filingRows.length > FILING_SEARCH_MIN
          const filteredRows = showSearch ? filterFilingRows(filingRows, subtaskQuery) : filingRows
          return (
            <>
              {showSearch && (
                <div style={{ position: 'relative' }}>
                  <Search size={13} style={{ position: 'absolute', left: 10, top: isMobile ? 15 : 9, color: 'var(--text-tertiary)' }} />
                  <input
                    style={{ ...field(isMobile), paddingLeft: 30 }}
                    value={subtaskQuery}
                    placeholder={pt ? 'Buscar subtarefa…' : 'Search subtasks…'}
                    onChange={e => setSubtaskQuery(e.target.value)}
                  />
                </div>
              )}

              {/* `minWidth: 0` at both this level and the row's own — a grid item defaults to
                  `min-width: auto`, which stops it shrinking below its content's intrinsic width
                  unless an ancestor overrides it (the same bug class fixed for a flex-wrap row in
                  PR #580). Without it, a long title never reaches its own ellipsis and the LIST
                  scrolls sideways instead. */}
              <div style={{ display: 'grid', gap: 2, maxHeight: 260, overflowY: 'auto', minWidth: 0 }}>
                {directRow()}
                {filteredRows.map(filingRow)}
              </div>

              {showSearch && subtaskQuery.trim() && filteredRows.length === 0 && (
                <p style={{ margin: 0, fontSize: 11.5, lineHeight: 1.5, color: 'var(--text-tertiary)' }}>
                  {pt ? 'Nada corresponde a essa busca.' : 'Nothing matches this search.'}
                </p>
              )}

              {filingRows.length === 0 && !adding && (
                <p style={{ margin: 0, fontSize: 11.5, lineHeight: 1.5, color: 'var(--text-tertiary)' }}>
                  {pt
                    ? 'Esta tarefa ainda não tem subtarefas. Filie aqui direto, ou quebre a tarefa em subtarefas abaixo.'
                    : 'This task has no subtasks yet. File it here directly, or break the task into subtasks below.'}
                </p>
              )}
            </>
          )
        })()}

        {adding
          ? (
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              <input
                autoFocus={!isMobile}
                style={{ ...field(isMobile), flex: '1 1 170px' }}
                value={draft}
                placeholder={pt ? 'O que esta parte entrega…' : 'What this part delivers…'}
                onChange={e => setDraft(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter') void createAndFile() }}
              />
              <button data-agx-write style={button(isMobile, 'primary')} disabled={busy || !draft.trim()} onClick={() => void createAndFile()}>
                {pt ? 'Criar e filiar' : 'Create and file'}
              </button>
              <button style={button(isMobile)} disabled={busy} onClick={() => { setAdding(false); setDraft('') }}>
                {pt ? 'Cancelar' : 'Cancel'}
              </button>
            </div>
          )
          : (
            <button data-agx-write style={{ ...button(isMobile), alignSelf: 'start' }} disabled={busy} onClick={() => setAdding(true)}>
              <Plus size={13} /> {pt ? 'Nova subtarefa' : 'New subtask'}
            </button>
          )}

        {/* The verbs, and only the ones that act on THIS task. */}
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', borderTop: '1px solid var(--border)', paddingTop: 10 }}>
          {p.onOpenTask && (
            <button style={button(isMobile)} onClick={() => { p.onOpenTask?.(target.task.id); p.onClose() }}>
              <ExternalLink size={13} /> {pt ? 'Abrir a tarefa' : 'Open the task'}
            </button>
          )}
          {filed && !moving && (
            <button data-agx-write style={button(isMobile)} disabled={busy} onClick={() => { setMoving(true); setChosen(null) }}>
              {pt ? 'Trocar de tarefa' : 'Move to another task'}
            </button>
          )}
          {filed && (
            <button data-agx-write
              style={{ ...button(isMobile), color: 'var(--accent-red)' }}
              disabled={busy}
              onClick={async () => {
                setBusy(true); await detachSession(p.session.id, p.session.id); setBusy(false)
                await refresh(); p.onClose()
              }}
            >
              <Unlink size={13} /> {pt ? 'Desfiliar' : 'Unfile'}
            </button>
          )}
        </div>
      </div>
    )
    : (
      // ── PICK THE DELIVERY ──────────────────────────────────────────────────────────────────
      <div style={{ display: 'grid', gap: 8, minWidth: 0 }}>
        <div style={{ position: 'relative' }}>
          <Search size={13} style={{ position: 'absolute', left: 10, top: isMobile ? 15 : 9, color: 'var(--text-tertiary)' }} />
          <input
            autoFocus={!isMobile}
            style={{ ...field(isMobile), paddingLeft: 30 }}
            value={q}
            placeholder={copy.searchOrCreate}
            onChange={e => setQ(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter' && q.trim() && searched.length === 0) void newDelivery() }}
          />
        </div>
        {/* Repo/harness tabs — the two dimensions `TaskListRow` can actually answer (see the scope
            note in `deliveryPickerFilter.ts`: there is no PROJECT field to fake a third one from).
            Either row is absent when its own dimension has at most one value, since a tab that
            filters nothing is not a filter. The "create" check below and the Enter-to-create
            shortcut both test against `searched` (text search only), never `shown` (also narrowed
            by these tabs) — a task that exists somewhere but sits outside the current tab must
            never be offered as a new one to create. */}
        {repoOptions.length > 1 && (
          <TabStrip
            tabs={[ALL, ...repoOptions]}
            value={repoFilter}
            onPick={setRepoFilter}
            label={id => repoTabLabel(id, pt)}
            count={id => filterRowsByRepo(byHarness, id).length}
          />
        )}
        {harnessOptions.length > 1 && (
          <TabStrip
            tabs={[ALL, ...harnessOptions]}
            value={harnessFilter}
            onPick={setHarnessFilter}
            label={id => harnessTabLabel(id, pt, h => HARNESS_LABELS[h as HarnessId] ?? h)}
            count={id => filterRowsByHarness(filterRowsByRepo(searched, repoFilter), id).length}
          />
        )}
        {q.trim() && !searched.some(r => r.task.title === q.trim()) && (
          <button data-agx-write style={{ ...button(isMobile), justifyContent: 'flex-start' }} disabled={busy} onClick={() => void newDelivery()}>
            <Plus size={13} /> {pt ? `Criar “${q.trim()}”` : `Create “${q.trim()}”`}
          </button>
        )}
        {shown.length === 0 && (repoFilter !== ALL || harnessFilter !== ALL) && (
          <p style={{ margin: 0, fontSize: 11.5, lineHeight: 1.5, color: 'var(--text-tertiary)' }}>
            {pt ? 'Nada corresponde a esse filtro.' : 'Nothing matches this filter.'}
          </p>
        )}
        <div style={{ display: 'grid', gap: 2, maxHeight: 320, overflowY: 'auto', minWidth: 0 }}>
          {shown.map(r => (
            <button
              key={r.task.id}
              onClick={() => { setChosen(r); setQ('') }}
              style={{
                display: 'flex', alignItems: 'center', gap: 8, width: '100%', minWidth: 0, textAlign: 'left',
                minHeight: isMobile ? 44 : 32, padding: isMobile ? '8px 10px' : '6px 9px',
                borderRadius: 7, border: '1px solid transparent', background: 'transparent',
                color: 'var(--text-secondary)', font: 'inherit', fontSize: 12.5, cursor: 'pointer',
              }}
            >
              {filed?.task.id === r.task.id && <Check size={12} style={{ color: 'var(--anthropic-orange)' }} />}
              <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {r.task.title}
              </span>
              <span style={{
                marginLeft: 'auto',
                ...pill(statusStyle(statuses, r.task.status).color),
                background: statusStyle(statuses, r.task.status).dim,
              }}>
                {statusLabel(r.task.status, p.lang, statuses)}
              </span>
            </button>
          ))}
        </div>
      </div>
    )

  // Replaces the filing dialog outright rather than stacking on top of it — a person answering
  // "did you already finish that" should not also be looking at the subtask list underneath, and
  // two fixed overlays would double the scrim.
  if (blocked) {
    return (
      <BlockedSubtaskResolve
        taskId={blocked.taskId}
        blockedSubtaskTitle={detail?.subtasks.find(s => s.id === blocked.subtaskId)?.title ?? ''}
        blockedBy={blocked.blockedBy}
        subtasks={detail?.subtasks ?? []}
        sessions={detail?.sessions ?? []}
        lang={p.lang}
        onCancel={() => setBlocked(null)}
        onResolved={async () => {
          const { taskId, subtaskId } = blocked
          setBlocked(null)
          await fileInto(taskId, subtaskId)
        }}
      />
    )
  }

  return createPortal(
    <div
      {...dismiss}
      style={{
        position: 'fixed', inset: 0, zIndex: 999, display: 'flex',
        alignItems: 'center', justifyContent: 'center',
        background: 'rgba(0,0,0,0.45)', padding: overlayPadding(isMobile, 16),
      }}
    >
      <div style={{
        ...surface, background: 'var(--bg-elevated)', boxShadow: 'var(--shadow-elevated)',
        padding: 14, display: 'grid', gap: 12, alignContent: 'start',
        ...(isMobile
          ? { width: '100%', height: '100%', borderRadius: 0, overflowY: 'auto' }
          : { width: 'min(460px, calc(92vw / var(--ui-zoom, 1)))', maxHeight: 'calc(82vh / var(--ui-zoom, 1))', overflowY: 'auto' }),
      }}>
        {head}
        {body}
      </div>
    </div>,
    document.body,
  )
}
