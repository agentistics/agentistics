/**
 * TasksPage — the board.
 *
 * Two shapes, because there are two questions. BOARD answers "what is in flight" (a shape, not a
 * list). TABLE answers "which configuration was cheapest" (a comparison, and comparisons want
 * columns). The detail is a Jira-style split: the work on the left, the facts on the right.
 *
 * It computes NOTHING. Every figure arrives already decided from `/api/tasks`, resolved through the
 * same `task-rollup.ts` / `task-stats.ts` the CLI prints — a dashboard and a terminal must never
 * disagree about what a delivery cost.
 *
 * What this file owns is the honesty of the rendering: a `null` is `N/A` and never `0`, a partial
 * cost says how much of the attempt it covers, an attempt holding both dollars and Copilot credits
 * shows both and no total, and an open task shows no duration — "still running" is not "took N h".
 */

import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useLocation, useNavigate, useOutletContext, useParams, useSearchParams } from 'react-router-dom'
import {
  ArrowLeft, BarChart3, ClipboardList, ExternalLink, FileText, Link2,
  CloudOff, Filter, LayoutGrid, MessageSquare, Pencil, Plus, Rows3, Search, Settings2, Trash2, X, XCircle,
} from 'lucide-react'
import { PRIORITY_ORDER, sortTaskTypes, type SortSpec, type TaskPriorityId } from '@agentistics/core'
import { ChevronDown } from 'lucide-react'
import { useIsMobile } from '../hooks/useIsMobile'
import { CenteredLoader } from '../components/CenteredLoader'
import { waitsForTaskList } from '../lib/taskListGate'
import type { AppContext } from '../lib/app-context'
import { useFleet } from '../lib/fleet'
import { sessionPath } from '../lib/sessionRoute'
import {
  bodyWithAttachments, looksLikeImage, parseCommentBody,
  type CommentAttachment, type CommentPart,
} from '../lib/commentBody'
import { BoardView, MobileLane } from '../components/tasks/TaskBoard'
import { LiveDelivery } from '../components/tasks/LiveDelivery'
import { effectiveView, hasStoredView, resolveLane } from '../components/tasks/mobileLanes'
import { planPartial, rowsForPlan } from '../components/tasks/partialPlan'
import { mobileBoardCopy } from '../components/tasks/boardCopyThreads'
import { TaskTable } from '../components/tasks/TaskTable'
import { SubtaskTable } from '../components/tasks/SubtaskTable'
import {
  DEFAULT_PREFS, useBoardPref, type BoardView as BoardViewId,
} from '../components/tasks/boardPrefs'
import { pathOfView, viewOfPath } from '../lib/tasksViewRoute'
import { AgentaskToolbar, ViewPanel, viewNames, type ViewActions, type ViewState } from '../components/tasks/AgentaskToolbar'
import { isDefaultVisible, visibleStatuses, statusViewItems } from '../components/tasks/statusDefaults'
import { DELIVERY_TABS, DeliveryDetail, type DeliveryTab } from '../components/tasks/DeliveryDetail'
import { TaskHero } from '../components/tasks/TaskHero'
import { liveSessionsOf } from '../components/tasks/threadView'
import { useMoney } from '../components/tasks/money'
import { RailSection } from '../components/tasks/RailSection'
import { ConfirmModal, Select } from './settings/primitives'
import { DatePicker } from '../components/DatePicker'
import { BlockedDialog } from '../components/tasks/BlockedDialog'
import { DoneNeedsSessionDialog } from '../components/tasks/DoneNeedsSessionDialog'
import { TaskProgressBar } from '../components/tasks/TaskProgressBar'
import { StatusChip } from '../components/tasks/StatusChip'
import { boardCopy, statusLabel, type Lang } from '../components/tasks/copy'
import { TaskFiles } from '../components/tasks/TaskFiles'
import { BoardOverviewView } from '../components/tasks/BoardOverviewView'
import { CreateTaskDialog } from '../components/tasks/CreateTaskDialog'
import { fileExtras } from '../components/tasks/createFiling'
import { ManageStatusesModal } from '../components/tasks/ManageStatusesModal'
import { NewSessionModal } from '../components/sessions/NewSessionModal'
import { markSessionPending } from '../lib/pendingSessionStore'
import {
  NA, PRIORITY, SESSION_STATE, button, claimLeft, field, fmtInt, fmtTokens, harnessColor,
  liveStatusMap, liveStatusOrder, microLabel, NO_TYPE_KEY, numeric, pill, statusStyle, surface, type BoardStatus,
} from '../components/tasks/board'
import {
  addComment, addLink, addSubtask, createTask, deleteFile, deleteTask, editComment, fileUrl,
  attachSession, detachSession, fmtDuration, markTask, patchSubtask, removeComment, removeLink,
  removeSubtask,
  editTask, moveTask, setBlockedBy, uploadFile,
  useBoardSyncStatus, useTaskDetail, useTaskFullText, useTaskList, useTaskStatuses, useTaskTypes,
  type AttemptRollup, type AttemptView, type BoardSyncStatus, type TaskDetail, type TaskFieldPatch, type TaskFile,
  type TaskListRow, type TaskRecord, type TasksError, type TaskStatus,
} from '../lib/tasks'

/** The sync line under the filters: changes the Cloud did not take (`notSent`) and a pull that cannot move past one unreadable entity (`why: 'pull_stuck'`). */
export function boardSyncNoticeText(sync: BoardSyncStatus | null, lang: string): string | null {
  if (!sync) return null
  const pt = lang === 'pt'
  const parts: string[] = []
  if (sync.notSent > 0) {
    parts.push(pt
      ? `${sync.notSent} ${sync.notSent === 1 ? 'mudança não foi enviada' : 'mudanças não foram enviadas'} à nuvem e ${sync.notSent === 1 ? 'continua' : 'continuam'} só neste computador.`
      : `${sync.notSent} change${sync.notSent === 1 ? ' was' : 's were'} not sent to the Cloud and ${sync.notSent === 1 ? 'stays' : 'stay'} on this computer only.`)
  }
  if (sync.why === 'pull_stuck') {
    parts.push(pt
      ? 'A sincronização com a nuvem está parada: uma tarefa grande demais não pôde ser lida. Mudanças da nuvem não chegam até isso ser resolvido.'
      : 'Sync with the Cloud is stuck: one item is too large to be read. Changes from the Cloud will not arrive until that is resolved.')
  }
  return parts.length ? parts.join(' ') : null
}

export function BoardSyncNotice({ sync, lang }: { sync: BoardSyncStatus | null; lang: string }) {
  const text = boardSyncNoticeText(sync, lang)
  if (!text) return null
  return (
    // Same line as the "left out" notice above: a change the Cloud refused or could not take is said, never dropped.
    <div role="status" style={{
      ...surface, padding: '8px 12px', fontSize: 11.5, color: 'var(--text-tertiary)',
      display: 'flex', alignItems: 'center', gap: 8,
    }}>
      <CloudOff size={13} />
      {text}
    </div>
  )
}

export function EmptyNotice({ error, lang, filtered }: { error: TasksError; lang?: string; filtered?: boolean }) {
  const pt = lang === 'pt'
  const text = error === 'refused'
    ? (pt ? 'O quadro de tarefas é um armazenamento local, e esta instância não hospeda um.' : 'The task board is a local store, and this instance does not host one.')
    : error === 'down'
      ? (pt ? 'O servidor não respondeu. Nada é afirmado sobre as suas tarefas.' : 'The server did not answer. Nothing is claimed about your tasks either way.')
      : filtered
        ? (pt ? 'Nenhuma tarefa corresponde à busca ou aos filtros.' : 'No task matches the search or filters.')
        : (pt ? 'Ainda não há tarefas. Crie a primeira no campo acima.' : 'No tasks yet. Create your first one in the field above.')
  return (
    <div style={{ ...surface, padding: 16, color: 'var(--text-tertiary)', display: 'flex', gap: 10, alignItems: 'center', fontSize: 12.5 }}>
      <ClipboardList size={16} /> {text}
    </div>
  )
}


/** The list's empty state: a board that HAS tasks but shows none is a filter/search miss, never "no tasks yet". */
export function ListEmpty({ rows, error, lang }: { rows: readonly unknown[]; error: TasksError; lang?: string }) {
  return <EmptyNotice error={rows.length > 0 ? null : error} filtered={rows.length > 0} lang={lang} />
}

// ------------------------------------------------------------------------------- list

function TaskList() {
  // The SAME filters the rest of the dashboard edits. The board is not a separate world: the date
  // range and the harness / project / repo chips scope which SESSIONS count toward each task, which
  // is what makes "what did this cost me last week" answerable.
  const { filters, lang } = useOutletContext<AppContext>()
  const { rows: listRows, overview, excluded, error, partial, reload } = useTaskList(filters)
  const { statuses, reload: reloadStatuses } = useTaskStatuses()
  const { types, reload: reloadTypes } = useTaskTypes()
  const sync = useBoardSyncStatus()
  const navigate = useNavigate()
  const isMobile = useIsMobile()
  // Metrics FIRST. The kanban answers "which column is full"; this answers "what is it costing me",
  // which is the question the product exists for.
  // Restored, not re-decided: opening a task navigates away and unmounts this list, so a view that
  // resets itself on every back-press is a view nobody can stay in.
  // Read LIVE from the per-person store (`boardPrefs.ts`), not seeded once: on a device that opens
  // the board before the server answers, the arrangement lands as soon as it does.
  const [storedView, setStoredView] = useBoardPref('view')
  // Each view is its own route (`/tasks/live`, …) so the sidebar can link to it and light it up; plain
  // `/tasks` keeps the stored choice. Picking a view inside the page navigates to its route.
  const routedView = viewOfPath(useLocation().pathname)
  const setView = (v: BoardViewId) => { setStoredView(v); navigate(pathOfView(v)) }
  // A phone with no stored choice opens on the kanban, not on the metrics.
  const view = routedView ?? effectiveView(storedView, isMobile, hasStoredView())
  // Bare `/tasks` is the entry: it lands on the view the person last used, so the sidebar lights it.
  const bare = useLocation().pathname.replace(/\/+$/, '') === '/tasks'
  useEffect(() => { if (bare) navigate(pathOfView(view), { replace: true }) }, [bare, view, navigate])
  const [lane, setLane] = useState<string | null>(null)
  const [sheet, setSheet] = useState(false)
  useEffect(() => {
    if (!sheet) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setSheet(false) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [sheet])
  const MB = mobileBoardCopy(lang)
  const VN = viewNames(lang)
  // The kanban's arrangement, persisted with everything else the board remembers. The SORT is
  // shared with the table on purpose: a board that ranks its cards one way in the grid and another
  // in the columns is two boards, and the reader has to hold both.
  const [sort, setSort] = useBoardPref('sort')
  // A column's OWN order (set by clicking its title), by status id — persisted beside the board's
  // own, in the same per-person store for the same reason: it is one viewer's arrangement.
  const [columnSort, setColumnSort] = useBoardPref('columnSort')
  const [lanes, setLanes] = useBoardPref('lanes')
  const [wip, setWip] = useBoardPref('wip')
  // The visible columns, shared with the table's group chooser — `boardPrefs.groups`. Falls back to
  // the LIVE list's own order (every status the board currently has, custom ones included) rather
  // than the fixed legacy seven, so a board nobody has customized shows what is really there.
  // The live list resolves asynchronously, so the fallback is derived on every render rather than
  // frozen at whatever the first render saw.
  const [storedGroups, setBoardColumns] = useBoardPref('groups')
  const [hideEmpty, setHideEmpty] = useBoardPref('hideEmpty')
  const [composeSubtaskProgress, setComposeSubtaskProgress] = useBoardPref('composeSubtaskProgress')
  const boardColumns = useMemo(() => visibleStatuses(storedGroups, statuses), [storedGroups, statuses])
  const [groupBy, setGroupBy] = useBoardPref('groupBy')
  // While only step one of the split load is here, a view draws only what step two cannot move
  // (`partialPlan.ts`): the closed history is never drawn half-way, and a view it would reshuffle
  // waits for the whole list. The row-reading code below only ever sees the result.
  const plan = planPartial({
    partial, view, groupBy, lanes: isMobile ? 'none' : lanes, statusOrder: liveStatusOrder(statuses),
  })
  const rows = useMemo(() => rowsForPlan(listRows, plan), [listRows, plan])
  /**
   * The tasks on their way to `blocked`, waiting on the dialog's answer.
   *
   * Every path that can set a status funnels through `toStatus` below — the rail, the table cell,
   * the batch bar, a drop into the Blocked column — so the question is asked ONCE, in one place,
   * rather than four times with four chances to forget one.
   */
  const [blocking, setBlocking] = useState<string[] | null>(null)
  // The board's own fleet read — for the kanban's "who is running this" join. The orchestration
  // reads (the ready queue, the activity log) went with the Agents view; nothing else on this page
  // needs them.
  const { fleet } = useFleet('en')
  const [q, setQ] = useState('')
  const [open, setOpen] = useState(false)
  /** The create form, opened by a column's "+ Add" with that column's status and type preselected. */
  const [createInit, setCreateInit] = useState<{ status: string; type?: string } | null>(null)
  /** The status vocabulary editor (see its own docblock) — closing it reloads the live list, so a
   *  rename, a recolour or a new/deleted status reaches the board immediately without a page
   *  refresh. */
  const [managingStatuses, setManagingStatuses] = useState<'status' | 'type' | null>(null)
  /** The task whose session wizard is up — see `onCreateSession`. */
  const [starting, setStarting] = useState<{ taskId: string; title: string } | null>(null)
  /** Details fetched for the rows the table has expanded — subtasks live there. */
  const [details, setDetails] = useState<Map<string, TaskDetail>>(new Map())
  const [loadingDetails, setLoadingDetails] = useState<Set<string>>(new Set())
  const [detailErrors, setDetailErrors] = useState<Set<string>>(new Set())
  const detailLoads = useRef(new Set<string>())
  const loadExpandedDetail = async (id: string) => {
    if (detailLoads.current.has(id)) return
    detailLoads.current.add(id)
    setLoadingDetails(prev => new Set(prev).add(id))
    setDetailErrors(prev => { const next = new Set(prev); next.delete(id); return next })
    try {
      const res = await fetch(`/api/tasks/${encodeURIComponent(id)}`)
      if (!res.ok) throw new Error('detail unavailable')
      const body = await res.json() as { task: TaskDetail }
      if (!Array.isArray(body.task?.subtasks)) throw new Error('incomplete detail')
      setDetails(prev => new Map(prev).set(id, body.task))
    } catch {
      setDetailErrors(prev => new Set(prev).add(id))
    } finally {
      detailLoads.current.delete(id)
      setLoadingDetails(prev => { const next = new Set(prev); next.delete(id); return next })
    }
  }

  /** The ONE way a status is set from this page. `blocked` asks its question first. */
  const toStatus = async (ids: string[], status: TaskStatus) => {
    if (status === 'blocked') { setBlocking(ids); return }
    const unfiled: string[] = []
    for (const id of ids) {
      const out = await markTask(id, status, { dialog: true })
      if (out.ok && details.has(id)) await refreshDetail(id)
      if (!out.ok && out.reason === 'done_needs_session') unfiled.push(id)
    }
    // FILIACAO.TOAST: a `done` refused for having nothing filed offers the ONE action that resolves it, the
    // same dialog the task's own status chip opens — a toast alone named the rule and left no way forward.
    if (unfiled.length > 0) setDoneRefused(unfiled)
    await reload()
  }
  /** Tasks whose move to `done` was refused with nothing filed — see `toStatus`. */
  const [doneRefused, setDoneRefused] = useState<string[] | null>(null)

  const refreshDetail = async (id: string) => {
    await loadExpandedDetail(id)
    await reload()
  }

  // A description is clipped in the list (`detailClipped`); searching reads the whole text, fetched
  // once and silently the first time somebody types.
  const needle = q.trim().toLowerCase()
  const fullText = useTaskFullText(needle !== '' && Boolean(rows?.some(r => r.detailClipped)), filters)
  /** Step two (the closed history) or the full descriptions are still on their way: an empty
   *  search result is not yet an answer. */
  const searchPending = needle !== '' && (partial || Boolean(rows?.some(r => r.detailClipped)) && fullText === null)
  /** The board's true per-status sizes while only step one has arrived — counts right from the first paint. */
  const statusTotals = partial ? overview?.statusCounts : undefined
  const shown = useMemo(() => {
    if (!needle || !rows) return rows ?? []
    return rows.filter(r =>
      r.task.title.toLowerCase().includes(needle)
      || (fullText?.get(r.task.id) ?? r.task.detail ?? '').toLowerCase().includes(needle))
  }, [rows, needle, fullText])


  const seg = (active: boolean): React.CSSProperties => ({
    ...button(isMobile),
    height: isMobile ? 44 : 30,
    border: 'none',
    background: active ? 'var(--bg-elevated)' : 'transparent',
    color: active ? 'var(--text-primary)' : 'var(--text-tertiary)',
  })

  const laneChips = boardColumns
    .map(st => ({ status: st, count: (!needle ? statusTotals?.[st] : undefined) ?? shown.filter(r => r.task.status === st).length }))
  const activeLane = resolveLane(lane, laneChips)
  const [storedTypeGroups, setTypeGroups] = useBoardPref('typeGroups')
  const onTypes = view === 'table' && groupBy === 'type'
  const typeItems = useMemo(() => [
    ...sortTaskTypes(types ?? []).map(t => ({ id: t.id, label: t.label, color: t.color, count: shown.filter(r => r.task.type === t.id).length })),
    { id: NO_TYPE_KEY, label: lang === 'pt' ? 'Sem tipo' : 'No type', color: 'var(--text-tertiary)', count: shown.filter(r => !r.task.type).length },
  ], [types, shown, lang])
  const statusItems = useMemo(() => statusViewItems(statuses, lang, id =>
    (!needle ? statusTotals?.[id] : undefined) ?? shown.filter(r => r.task.status === id).length,
  ), [statuses, shown, needle, statusTotals, lang])
  const viewState: ViewState = {
    view, items: onTypes ? typeItems : statusItems,
    shown: onTypes ? (storedTypeGroups ?? typeItems.map(i => i.id)) : boardColumns,
    shownIsDefault: onTypes ? storedTypeGroups === null : isDefaultVisible(storedGroups, statuses),
    groupBy, lanes, sort, wip, hideEmpty, compose: composeSubtaskProgress,
  }
  // `null` is "never chosen" — the default applies again (see `statusDefaults.ts`).
  const forgetGroups = () => setBoardColumns(null)
  const forgetTypeGroups = () => setTypeGroups(null)
  const restoreView = () => {
    forgetGroups(); forgetTypeGroups()
    setGroupBy('status'); setLanes('none'); setSort(DEFAULT_PREFS.sort)
    setColumnSort({}); setWip({}); setHideEmpty(false); setComposeSubtaskProgress(true)
  }
  const viewActions: ViewActions = {
    onShown: next => (onTypes ? setTypeGroups(next) : setBoardColumns(next as BoardStatus[])),
    onGroupBy: setGroupBy, onLanes: setLanes, onSort: setSort, onWip: setWip,
    onHideEmpty: setHideEmpty, onCompose: setComposeSubtaskProgress,
    onManage: () => { setSheet(false); setManagingStatuses('status') },
    onRestore: restoreView,
  }
  const clearChip = (id: string) => {
    if (id === 'visible') { if (onTypes) forgetTypeGroups(); else forgetGroups() }
    else if (id === 'lanes') setLanes('none')
    else if (id === 'groupBy') setGroupBy('status')
    else if (id === 'sort') setSort(DEFAULT_PREFS.sort)
    else if (id === 'wip') setWip({})
    else if (id === 'hideEmpty') setHideEmpty(false)
  }
  const toolbar = (
    <AgentaskToolbar
      lang={lang} q={q} onQ={setQ} state={viewState} actions={viewActions} statuses={statuses}
      onView={setView} onNew={() => setOpen(v => !v)} onOpenSheet={() => setSheet(true)} onClearChip={clearChip}
    />
  )

  // First data not here yet: the shared screen loader and NOTHING else — no toolbar, no empty or
  // "every group is hidden" state, which would claim something about data that has not arrived.
  // The Live line reads its OWN endpoint and draws nothing from this list (everything below already
  // guards `rows !== null`), so it does not wait for the board's first answer (LIVE.12S).
  if (waitsForTaskList(rows, view)) {
    return <CenteredLoader size={40} label={lang === 'pt' ? 'Carregando' : 'Loading'} testId="agentask-loading" placement="fill" />
  }

  return (
    <div style={{
      padding: isMobile ? 12 : 18,
      paddingBottom: isMobile ? 'calc(var(--mobile-nav-h) + 24px)' : 18,
      display: 'grid', gap: 14,
    }}>
      {isMobile && (
        <>
          <h1 style={{ fontSize: 20, margin: 0, fontWeight: 700, display: 'flex', alignItems: 'center', gap: 8 }}>
            Agentask
          </h1>
          {toolbar}
          {rows !== null && view === 'board' && shown.length > 0 && (
            <div
              className="ag-noscroll" role="tablist" aria-label={MB.chips}
              style={{
                display: 'flex', gap: 6, overflowX: 'auto', margin: '0 -12px', padding: '0 12px',
                scrollbarWidth: 'none',
              }}
            >
              {laneChips.map(c => {
                const on = c.status === activeLane
                return (
                  <button
                    key={c.status} role="tab" aria-selected={on}
                    onClick={() => setLane(c.status)}
                    style={{
                      flex: '0 0 auto', minHeight: 44, padding: '0 14px', borderRadius: 999,
                      border: `1px solid ${on ? 'transparent' : 'var(--border)'}`, fontSize: 13,
                      cursor: 'pointer', fontFamily: 'inherit',
                      background: on ? 'var(--anthropic-orange-dim)' : 'var(--bg-card)',
                      color: on ? 'var(--anthropic-orange-light)' : 'var(--text-secondary)',
                      fontWeight: on ? 600 : 400,
                    }}
                  >{statusLabel(c.status, lang, statuses)} · {c.count}</button>
                )
              })}
            </div>
          )}
        </>
      )}
      {sheet && isMobile && createPortal(
        <>
          <div onClick={() => setSheet(false)} style={{ position: 'fixed', inset: 0, zIndex: 1100, background: 'rgba(0,0,0,0.45)' }} />
          <div role="dialog" aria-label={MB.adjustTitle} style={{
            position: 'fixed', left: 0, right: 0, bottom: 0, zIndex: 1110, maxHeight: 'calc(80dvh / var(--ui-zoom, 1))', overflowY: 'auto',
            background: 'var(--bg-surface)', borderTop: '1px solid var(--border)',
            borderRadius: '16px 16px 0 0', boxShadow: '0 -8px 30px rgba(0,0,0,0.35)',
            padding: '8px 12px calc(16px + env(safe-area-inset-bottom))', display: 'grid', gap: 14,
          }}>
            <div style={{ width: 36, height: 4, borderRadius: 2, background: 'var(--border)', margin: '4px auto 0' }} />
            <div style={{ display: 'flex', alignItems: 'center' }}>
              <span style={{ flex: 1, fontWeight: 650, fontSize: 15 }}>{MB.adjustTitle}</span>
              <button style={{ ...button(true), padding: '0 12px' }} onClick={() => setSheet(false)} aria-label={MB.close}><X size={15} /></button>
            </div>
            <div style={{ display: 'grid', gap: 6 }}>
              <span style={{ fontSize: 11, color: 'var(--text-tertiary)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>{MB.view}</span>
              <div style={{ ...surface, display: 'flex', padding: 3, gap: 2 }}>
                <button style={{ ...seg(view === 'overview'), flex: '1 1 0', minWidth: 0, padding: '0 6px', whiteSpace: 'normal', lineHeight: 1.15, textAlign: 'center' }} onClick={() => setView('overview')}><BarChart3 size={14} /> {VN.metrics}</button>
                <button style={{ ...seg(view === 'board'), flex: '1 1 0', minWidth: 0, padding: '0 6px', whiteSpace: 'normal', lineHeight: 1.15, textAlign: 'center' }} onClick={() => setView('board')}><LayoutGrid size={14} /> {VN.board}</button>
                <button style={{ ...seg(view === 'table'), flex: '1 1 0', minWidth: 0, padding: '0 6px', whiteSpace: 'normal', lineHeight: 1.15, textAlign: 'center' }} onClick={() => setView('table')}><Rows3 size={14} /> {VN.table}</button>
                <button style={{ ...seg(view === 'live'), flex: '1 1 0', minWidth: 0, padding: '0 6px', whiteSpace: 'normal', lineHeight: 1.15, textAlign: 'center' }} onClick={() => { setView('live'); setSheet(false) }}><LiveDot /> {VN.live}</button>
              </div>
            </div>
            <ViewPanel lang={lang} state={viewState} actions={viewActions} statuses={statuses} />
          </div>
        </>,
        document.body,
      )}
      {!isMobile && (
        <>
          <div>
            <h1 style={{ fontSize: 19, margin: 0, fontWeight: 650, display: 'flex', alignItems: 'center', gap: 8 }}>
              Agentask
              </h1>
            <p style={{ margin: '3px 0 0', fontSize: 12, color: 'var(--text-tertiary)' }}>
              {MB.subtitle}
            </p>
          </div>
          {toolbar}
        </>
      )}

      {managingStatuses && (
        <ManageStatusesModal
          lang={lang}
          kind={managingStatuses}
          onClose={() => { setManagingStatuses(null); void reloadTypes(); void reloadStatuses() }}
        />
      )}

      {createInit && (
        <CreateTaskDialog
          lang={lang}
          statuses={statuses}
          types={types}
          initialStatus={createInit.status}
          {...(createInit.type ? { initialType: createInit.type } : {})}
          onCancel={() => setCreateInit(null)}
          onCreate={async plan => {
            const made = await createTask(plan.title, plan.detail, plan.type)
            if (made && plan.status !== 'todo') await markTask(made.id, plan.status as TaskStatus)
            if (made) await fileExtras(made.id, plan.subtasks, plan.sessions)
            setCreateInit(null)
            await reload()
          }}
        />
      )}

      {/* The top "+ New task": the SAME create form as a column's "+ Add" — title, type, status, markdown
          description — and it lands on the new task's page, where sessions are filed. */}
      {open && (
        <CreateTaskDialog
          lang={lang}
          statuses={statuses}
          types={types}
          onCancel={() => setOpen(false)}
          onCreate={async plan => {
            const made = await createTask(plan.title, plan.detail, plan.type)
            if (made && plan.status !== 'todo') await markTask(made.id, plan.status as TaskStatus)
            if (made) await fileExtras(made.id, plan.subtasks, plan.sessions)
            setOpen(false)
            await reload()
            if (made) navigate(`/tasks/${encodeURIComponent(made.id)}`)
          }}
        />
      )}

      {starting && (
        <NewSessionModal
          lang={lang}
          initialTask={starting.title}
          initialTaskId={starting.taskId}
          onClose={() => setStarting(null)}
          onStarted={async (id, started) => {
            const to = starting.taskId
            setStarting(null)
            // This page navigates to the TASK, not the session — but the sessions aside is the
            // same persistent sidebar the reader may open next, so it gets the same placeholder
            // row every other `NewSessionModal` caller publishes.
            if (id) markSessionPending({ id, ...started })
            await reload()
            navigate(`/tasks/${encodeURIComponent(to)}`)
          }}
        />
      )}


      {excluded > 0 && (
        // Said, never swallowed: a rollup that silently shrank is the same defect as a confident
        // zero — the figure is smaller and nothing on screen explains why.
        <div style={{
          ...surface, padding: '8px 12px', fontSize: 11.5, color: 'var(--text-tertiary)',
          display: 'flex', alignItems: 'center', gap: 8,
        }}>
          <Filter size={13} />
          Scoped by the filters above — {excluded} session{excluded === 1 ? '' : 's'} left out of
          these numbers.
        </div>
      )}

      <BoardSyncNotice sync={sync} lang={lang} />

      {view === 'overview' && overview && <BoardOverviewView o={overview} statuses={statuses} />}

      {view === 'live' && <div data-route-panel="live" style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}><LiveDelivery lang={lang} /></div>}

      {view !== 'overview' && view !== 'live' && rows !== null && shown.length === 0 && !searchPending && (
        <ListEmpty rows={rows} error={error} lang={lang} />
      )}
      {rows !== null && view === 'board' && shown.length > 0 && (
        <>
          {isMobile ? (
            <MobileLane
              rows={shown} status={activeLane} lang={lang} sort={sort} columnSort={columnSort}
              statuses={statuses} sessions={fleet.sessions}
              onOpen={id => navigate(`/tasks/${encodeURIComponent(id)}`)}
            />
          ) : <BoardView
          lang={lang}
            rows={shown}
            sort={sort}
            columnSort={columnSort}
            onColumnSort={setColumnSort}
            lanes={lanes}
            wip={wip}
            columns={boardColumns}
            hideEmpty={hideEmpty}
            statusTotals={needle ? undefined : statusTotals}
            statuses={statuses}
            sessions={fleet.sessions}
            onOpen={id => navigate(`/tasks/${encodeURIComponent(id)}`)}
            onStatus={(id, status) => void toStatus([id], status)}
            onMove={async (id, index) => { await moveTask(id, index); await reload() }}
          />}
        </>
      )}
      {view === 'table' && (
        <TaskTable
          rows={shown}
          statusTotals={needle ? undefined : statusTotals}
          lang={lang}
          statuses={statuses}
          types={types}
          details={details}
          loadingDetails={loadingDetails}
          detailErrors={detailErrors}
          onOpen={id => navigate(`/tasks/${encodeURIComponent(id)}`)}
          onStatus={(ref, status) => void toStatus([ref], status)}
          onPriority={async (ref, priority) => { await editTask(ref, { priority }); await reload() }}
          onType={async (ref, type) => { await editTask(ref, { type }); await reload() }}
          onRename={async (ref, title) => { await editTask(ref, { title, actor: 'you' }); await reload() }}
          onRequestCreate={init => setCreateInit(init)}
          onCreate={async (title, status, type) => {
            const made = await createTask(title, undefined, type)
            // Created straight into the group it was typed in — the "+ Add" row of a status column
            // is a statement about where the work stands, not just where the row goes.
            if (made && status !== 'todo') await markTask(made.id, status)
            await reload()
          }}
          // Expansion always refreshes all children, irrespective of the parent's status.
          onExpand={id => { void loadExpandedDetail(id) }}
          onRefreshDetail={refreshDetail}
          onCommentsChanged={async ref => { await reload(); await refreshDetail(ref) }}
          onAddSubtask={async (ref, title) => { await addSubtask(ref, title); await refreshDetail(ref) }}
          onPatchSubtask={async (ref, sid, patch, o) => {
            // The RESULT reaches the caller — the group-forming gestures (§F.1) need it to show
            // `invalid_group`/`subtask_has_sessions`/`group_field_conflict` instead of a swallowed
            // refusal.
            const result = await patchSubtask(ref, sid, patch, o)
            await refreshDetail(ref)
            return result
          }}
          onRemoveSubtask={async (ref, sid) => { await removeSubtask(ref, sid); await refreshDetail(ref) }}
          onCreateGroupSubtask={async (ref, title) => {
            const newId = await addSubtask(ref, title, { isGroup: true })
            await refreshDetail(ref)
            return newId
          }}
          onBatchStatus={(ids, status) => void toStatus(ids, status)}
          onBatchDelete={async ids => {
            for (const id of ids) await deleteTask(id)
            await reload()
          }}
          // Filing is per SUBTASK now, so the list's verb names both and the picker lives inside
          // the expanded row — there is no delivery-level "link a session" left to open.
          onLinkSession={async (ref, subtaskId, sessionId) => {
            await attachSession(ref, sessionId, subtaskId)
            await refreshDetail(ref)
            await reload()
          }}
          onUnfileSession={async (ref, sessionId) => {
            await detachSession(ref, sessionId)
            await refreshDetail(ref)
            await reload()
          }}
          onOpenSession={sid => navigate(sessionPath(sid))}
        />
      )}

      {blocking && rows && (
        <BlockedDialog
          lang={lang}
          titles={blocking.map(id => rows.find(r => r.task.id === id)?.task.title ?? id)}
          rows={rows}
          already={blocking.length === 1
            ? rows.find(r => r.task.id === blocking[0])?.task.blockedBy ?? []
            : []}
          onCancel={() => setBlocking(null)}
          onConfirm={async ({ reason, blockedBy }) => {
            const ids = blocking
            setBlocking(null)
            for (const id of ids) await markTask(id, 'blocked', { reason, blockedBy })
            await reload()
          }}
        />
      )}

      {doneRefused && doneRefused.length > 0 && (
        <DoneNeedsSessionDialog
          title={doneRefused.map(id => rows?.find(r => r.task.id === id)?.task.title ?? id).join(', ')}
          scope="task"
          lang={lang}
          onCancel={() => setDoneRefused(null)}
          // Filing lives on the task's Subtasks tab (the same place the status chip's dialog sends you).
          onFile={() => { const id = doneRefused[0]!; setDoneRefused(null); navigate(`/tasks/${encodeURIComponent(id)}?tab=subtasks`) }}
        />
      )}

    </div>
  )
}

// ----------------------------------------------------------------------------- detail


function LiveDot() {
  return <span aria-hidden style={{ width: 7, height: 7, borderRadius: '50%', background: 'var(--accent-red, #ff5f5f)', display: 'inline-block' }} />
}

function TaskDetailView({ id }: { id: string }) {
  const { filters, lang } = useOutletContext<AppContext>()
  const { detail, error, reload } = useTaskDetail(id, filters)
  const { statuses } = useTaskStatuses()
  const navigate = useNavigate()
  const isMobile = useIsMobile()
  // `?tab=activity` (the ⓘ panel's "Ver registro") opens straight onto that tab.
  const [params] = useSearchParams()
  const [tab, setTab] = useState<DeliveryTab>(() => (DELIVERY_TABS as readonly string[]).includes(params.get('tab') ?? '') ? params.get('tab') as DeliveryTab : 'subtasks')
  // The fleet poll is module-level and shared — this subscribes to the same snapshot the sessions
  // workspace reads, so the hero's "N live" costs no request of its own.
  const { fleet, loading: fleetLoading } = useFleet(lang)

  if (error === 'missing') return <div style={{ padding: 18 }}><EmptyNotice error={null} /></div>
  if (error) return <div style={{ padding: 18 }}><EmptyNotice error={error} /></div>
  if (!detail) return <div style={{ padding: 18, color: 'var(--text-tertiary)', fontSize: 12.5 }}>{lang === 'pt' ? 'Carregando…' : 'Loading…'}</div>

  const live = fleetLoading ? null : liveSessionsOf(detail.sessions, fleet.sessions).length

  return (
    <div className="ag-task-detail" style={{
      padding: isMobile ? 0 : 18, // @overlay-intentional: the page, not an overlay — the hero runs edge to edge
      // The mobile bottom nav is FIXED, so the last thing on the page sits underneath it and cannot
      // be tapped — measured: "Delete task" was intercepted by `nav.mobile-bottom-nav` at every
      // scroll position. `--mobile-nav-h` is the token that already knows how tall that chrome is,
      // safe-area inset included.
      paddingBottom: isMobile ? 'calc(var(--mobile-nav-h) + 24px)' : 18,
      display: 'grid', gap: isMobile ? 10 : 14,
    }}>
      {/* The task's IDENTITY (owner's choice 2026-10-04: A's cockpit on C's conversations). */}
      <TaskHero
        detail={detail}
        lang={lang}
        statuses={statuses}
        live={live}
        reload={reload}
        onBack={() => navigate('/tasks')}
        onAbout={() => setTab('about')}
        onDeleted={() => navigate('/tasks')}
        onFileSession={() => setTab('subtasks')}
      />

      <div style={{ padding: isMobile ? '0 12px' : 0, display: 'grid', gap: 14, minWidth: 0 }}>
        <DeliveryDetail
          id={id}
          detail={detail}
          lang={lang}
          reload={reload}
          tab={tab}
          onTabChange={setTab}
          onDeleted={() => navigate('/tasks')}
        />

        <p style={{ margin: 0, fontSize: 11, color: 'var(--text-tertiary)' }}>
          {lang === 'pt'
            ? 'Isso é custo, prompts e tempo. Se o trabalho ficou bom não é medido aqui.'
            : 'These are cost, prompts and time. Whether the work is any good is not measured here.'}
        </p>
      </div>
    </div>
  )
}

export default function TasksPage() {
  const { id } = useParams<{ id: string }>()
  return id ? <TaskDetailView id={id} /> : <TaskList />
}
