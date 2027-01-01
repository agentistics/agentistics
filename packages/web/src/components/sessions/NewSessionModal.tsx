import { fleetLiveRows, fleetLiveUrl } from '../../lib/fleetLiveGet'
import { overlayPadding } from '../../lib/mobileOverlay'
import { AgentisticsLoader } from '../../components/AgentisticsLoader'
/**
 * NewSessionModal — starting a session from the dashboard, on ONE SCREEN (NOVA-SESSAO, option A).
 *
 * It was a four-step wizard (assistant, where, message, review) and the commonest start — same
 * assistant, same folder, write the request — cost three "Continue" presses before the message could
 * even be typed. It now opens like the chat composer: the MESSAGE first (attachments and dictation
 * included), then one row of chips that arrive already chosen — assistant, model · effort,
 * permissions, folder, task — then "More options" (closed) and a footer that says whether it is
 * ready. Enter starts, Shift+Enter breaks the line (a phone breaks the line on Enter, like the chat).
 *
 * What may START is not decided here: `wizardSteps.ts`'s `newSessionReady` owns it (an assistant that
 * is installed, and a folder), so "can I start" and "what is missing" are answerable without a DOM.
 * THE TITLE NEVER BLOCKS: it is derived from the message (`sessionTitle.ts`) and edited on the
 * header's pencil.
 *
 * It still asks the FULL path the terminal wizard asks — assistant, where, task, model, effort,
 * permissions, first message. What the web adds is that each answer is SHOWN rather than spelled: a
 * mark per assistant with its plan's room, and effort and permissions in plain words.
 *
 * Not here yet (later pieces of the same redesign, no dead buttons meanwhile): "Start like" recents
 * and saved templates, the full More-options set, the queue offered before starting, the Docker line.
 *
 * TWO RULES CARRIED OVER FROM THE TERMINAL WIZARD, both load-bearing:
 *
 * - The assistants offered are the ones `availableHarnesses()` found ON PATH. Anything else would
 *   start a tmux session that dies on `command not found` behind a screen nobody is watching.
 * - `model` and `effort` are SKIPPED, not shown-and-disabled, when the spawn spec has no flag for
 *   them. `efforts` is a CLOSED set read from each CLI's own `--help` — agy prints one, codex
 *   deliberately has none — so the scale decorates a real set and may never imply a level the
 *   harness does not accept.
 */

import { useEffect, useMemo, useRef, useState } from 'react'
import { unlockIfLocked } from '../vault/VaultUnlockHost'
import { AlertTriangle, ChevronDown, ChevronRight, ClipboardList, Cloud as CloudIcon, Folder, Lock, Pencil, Play, X } from 'lucide-react'
import { attachmentRoom, MAX_ATTACHMENTS, planPaste } from '../../lib/pastePlan'
import { Field, Muted, inputStyle } from './formBits'
import { ModePicker } from './ModePicker'
import { PillPicker } from './PillPicker'
import { CANONICAL_MODE_TEXT, findModel, surfaceHarnesses, type CanonicalMode } from '@agentistics/core'
import { HarnessPicker, withMissingHarnesses } from './HarnessPicker'
import { ChipButton, ChipMenu } from './ChipMenu'
import { AssistantChip, EffortChip, ModeChip } from './NewSessionChips'
import { ComposerAttachButton, ComposerAttachments, ComposerMicButton, ComposerShell, ComposerToolbar, composerFieldStyle, fitComposerField } from '../chat/ComposerShell'
import { attachmentUrl } from '../../lib/attachmentUrl'
import { AttachmentLightbox } from './AttachmentLightbox'
import { appendDictation } from '../../lib/dictation'
import { isImageAttachment } from '../../lib/messageAttachments'
import { useDictation } from '../../lib/useDictation'
import { derivedTitle, effectiveTitle, folderName } from '../../lib/sessionTitle'
import { HarnessInstallDialog } from '../HarnessInstallDialog'
import { isProviderHarness } from '../../lib/accountSignIn'
import ConnectProviderFor from '../../pages/settings/harnessProviders/ConnectProviderFor'
import type { HpHarness } from '../../pages/settings/harnessProviders/hpModel'
import { ModelSelect, ModelId } from './ModelSelect'
import { EffortPicker } from './EffortPicker'
import { ProjectPicker, type ProjectPickerProps } from './ProjectPicker'
import { HARNESS_LABELS } from '../../lib/harness'
import { useEngineCaps } from '../../hooks/useEngineCaps'
import { useNativeProviders } from '../../hooks/useNativeProviders'
import { useOpencodeAccounts } from '../../hooks/useOpencodeAccounts'
import { OPENCODE_HARNESS_ID, firstModelOf, opencodeAccounts, withOpencodeAccount } from '../../lib/opencodeAccounts'
import { CREATE_URL, NATIVE_HARNESS_ID, createBody, filingSentence, messagesUrl, refusalSentence, withNativeHarness } from '../../lib/nativeSession'
import { useIsMobile } from '../../hooks/useIsMobile'
import { clearWizard, orphanWizard, readWizardSnapshot, saveWizardSnapshot } from '../../lib/newSessionWizardStore'
import { readLastChoice, rememberLastChoice, usableLastChoice } from '../../lib/lastSessionChoice'
import { offeredDefaultModel, setDefaultModel, useDefaultModels } from '../../lib/defaultModels'
import { TaskPicker } from '../tasks/TaskPicker'
import { boardCopy } from '../tasks/copy'
import { useFleet } from '../../lib/fleet'
import { attachSession, createTask, useTaskList, type TaskDetail } from '../../lib/tasks'
import { BlockedSubtaskResolve } from '../tasks/BlockedSubtaskResolve'
import { deliveryHint, suggestDelivery } from '../../lib/taskSuggest'
import { useFleetNewOptions, type FleetProjectOption } from '../../hooks/useFleetNewOptions'
import { Button, ConfirmModal, DialogActions } from '../../pages/settings/primitives'
import { forceOfferOf, forcedNote } from '../../lib/spawnAdmission'
import { pushNotification } from '../../lib/notifications'
import { setSessionRole, type SessionRole } from '../../lib/sessionRoles'
import { accountDisplayName, limitTone, usePlanLimits } from '../../lib/planLimits'
import { useChatHarnesses } from '../../hooks/useChatHarnesses'
import { useAway } from '../../lib/awayMode'
import { useEscapeOwner } from '../../lib/overlayStack'
import { cloudLaunched } from '../../lib/cloudLaunch'
import { Link } from 'react-router-dom'
import { CLOUD_MACHINE_ID } from '../../lib/cloudRunner'
import { crt } from '../../lib/cloudRunnerText'
import { Status as CloudStatus } from '../cloudRunner/parts'
import { CloudBlockedNote, CloudOverlay, CloudRunFields, useCloudRunOn, type CloudRunOn } from '../cloudRunner/RunOnCloud'
import {
  modelDisplay, newSessionReady, toWizardHarness, unsetText,
  visibleQuestions, type HarnessAnswer, type MissingAnswer, type WizardDraft,
  type WizardHarness,
} from '../../lib/wizardSteps'

/** The `/api/fleet/new` harness shape — see `wizardSteps.ts`'s `HarnessAnswer`, the one mapping
 *  this and `StagedSessionCompose` both build a `WizardHarness` through. */
type HarnessOption = HarnessAnswer
/** The `/api/fleet/new` project shape — see `useFleetNewOptions`'s `FleetProjectOption`. */
type ProjectOption = FleetProjectOption

interface RunOnMachine { id: string; name: string }

/** Remote branch of New session. Kept in the existing composer door, which already owns these controls. */
function RunOnSession({ lang, machines, cloud, projectPicker, onBack, onClose }: {
  lang: 'pt' | 'en'; machines: readonly RunOnMachine[]; cloud: CloudRunOn; projectPicker: ProjectPickerProps
  onBack: () => void; onClose: () => void
}) {
  const pt = lang === 'pt'
  const [machine, setMachine] = useState('')
  const [harness, setHarness] = useState('')
  const [mode, setMode] = useState<CanonicalMode>('default')
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  const [notice, setNotice] = useState('')
  const [link, setLink] = useState('')
  const machineName = machines.find(m => m.id === machine)?.name
  // No runner ceiling is advertised by the account directory today: offer at most Ask.
  const effectiveMode = mode === 'plan' ? 'plan' : 'ask'
  const modeNotice = effectiveMode === 'plan'
    ? (pt ? 'Vai rodar em Planejar.' : 'It will run in Plan.')
    : (pt ? `Vai rodar em Perguntar — o máximo que o ${machineName} aceita de longe.`
      : `It will run in Ask — the most ${machineName} accepts remotely.`)
  const assistants = surfaceHarnesses(false).map(id => ({ id, label: HARNESS_LABELS[id], installed: true }))
  // RN.12: the Cloud is one more computer of this dialog, offered only when the Cloud runner answers.
  const cloudOffered = cloudLaunched() && Boolean(cloud.data)
  const inCloud = cloudOffered && machine === CLOUD_MACHINE_ID
  async function request() {
    if (!machine || !harness || !projectPicker.value || pending.current || link) return
    pending.current = true
    setBusy(true)
    setNotice('')
    try {
      const response = await fetch('/api/cloud/run-intents', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Agentistics-Request': '1' },
        body: JSON.stringify({ machine, harness, projectId: projectPicker.value.replace(/[^a-zA-Z0-9]/g, '-'),
          mode: effectiveMode }),
      })
      const result = await response.json() as { ok?: boolean; sentence?: string; link?: string }
      setNotice(result.sentence ?? (pt ? 'Não foi possível criar o pedido.' : 'Could not create the request.'))
      if (response.ok && result.ok && result.link) setLink(result.link)
    } catch { setNotice(pt ? 'Não foi possível criar o pedido.' : 'Could not create the request.') }
    finally { pending.current = false; setBusy(false) }
  }
  if (inCloud && cloud.overlay) return <CloudOverlay lang={lang} cloud={cloud} />
  return <ConfirmModal open title={pt ? 'Rodar em…' : 'Run on…'} message={cloudOffered ? crt('runOnMessage', lang) : pt
    ? 'Escolha outro computador. A Cloud vai pedir sua confirmação antes de abrir a sessão.'
    : 'Choose another computer. Cloud will ask for confirmation before opening the session.'}
    confirmLabel="" cancelLabel="" onConfirm={() => {}} onCancel={onClose} noIcon mobileSheet maxWidth={620}
    footer={<DialogActions sticky start={inCloud && <span data-cloud-free style={{ fontSize: 11.5, color: 'var(--text-tertiary)' }}>{cloud.footer}</span>}>
      <Button onClick={onBack} disabled={busy || (inCloud && cloud.busy)}>{pt ? 'Voltar' : 'Back'}</Button>
      {inCloud
        ? <Button write kind="primary" onClick={() => void cloud.submit()} disabled={!cloud.ready}>{crt('runInCloud', lang)}</Button>
        : <Button write kind="primary" onClick={() => void request()} disabled={!machine || !harness || !projectPicker.value || busy || Boolean(link)}>
            {busy ? (pt ? 'Criando pedido…' : 'Creating request…') : (pt ? 'Continuar na Cloud' : 'Continue in Cloud')}
          </Button>}
    </DialogActions>}>
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20, minWidth: 0 }}>
      {machineName && !inCloud && <p>{modeNotice}</p>}
      {link ? <>
        <p role="status">{notice}</p>
        <a href={link} target="_blank" rel="noopener noreferrer" style={{ overflowWrap: 'anywhere' }}>
          {pt ? 'Abrir confirmação na Cloud' : 'Open confirmation in Cloud'}
        </a>
      </> : <>
        <Field label={pt ? 'Computador' : 'Computer'}>
          <div role="group" aria-label={pt ? 'Computador' : 'Computer'} style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {machines.map(m => <Button key={m.id} aria-pressed={machine === m.id} onClick={() => setMachine(m.id)}
              kind={machine === m.id ? 'primary' : 'secondary'} style={{ minWidth: 0, whiteSpace: 'normal', overflowWrap: 'anywhere' }}>{m.name}</Button>)}
            {cloudOffered && <Button data-cloud-computer aria-pressed={inCloud} disabled={cloud.disabled} onClick={() => setMachine(CLOUD_MACHINE_ID)}
              kind={inCloud ? 'primary' : 'secondary'}><CloudIcon size={13} aria-hidden /> {crt('cloud', lang)}</Button>}
          </div>
          {machines.length === 0 && !cloudOffered && <Muted text={pt ? 'Nenhum outro computador conectado.' : 'No other connected computer.'} />}
        </Field>
        {cloudOffered && <CloudBlockedNote lang={lang} state={cloud.state} onRetry={cloud.reload} />}
        {inCloud ? <>
          <CloudRunFields lang={lang} cloud={cloud} />
          {cloud.notice && <CloudStatus>{cloud.notice}</CloudStatus>}
          {cloud.done && <Link to="/cloud-sessions" onClick={onClose}>{crt('seeCloudSessions', lang)}</Link>}
        </> : <>
        <Field label={pt ? 'Assistente' : 'Assistant'} hint={pt ? 'A disponibilidade será conferida no computador escolhido.' : 'Availability will be checked on the selected computer.'}>
          <HarnessPicker lang={lang} harnesses={assistants} value={harness} onChange={setHarness} />
        </Field>
        <Field label={pt ? 'Projeto' : 'Project'}><ProjectPicker {...projectPicker} /></Field>
        <Field label={pt ? 'Modo' : 'Mode'}>
          <ModePicker modes={['plan', 'default']} value={mode} onChange={setMode} lang={lang} />
        </Field>
        {notice && <p role="status">{notice}</p>}
        </>}
      </>}
    </div>
  </ConfirmModal>
}

export interface NewSessionModalProps {
  lang: 'pt' | 'en'
  onClose: () => void
  /** Called with the new session's id when one starts, so the page can select it immediately. */
  /**
   * The session was started. `started` describes it well enough for the caller to say so while the
   * row is still on its way — see `SessionCreating`; the fleet does not hold it yet, so nothing
   * downstream can look these up.
   */
  onStarted: (id?: string, started?: { harness?: string; label?: string }) => void
  /**
   * Pre-fill the task field.
   *
   * Set by the task wizard, which creates the task first and hands the title over: the one moment
   * attribution is free is the moment the session is started, and asking for it twice is how a
   * field gets left blank.
   */
  initialTask?: string
  /**
   * The real task this session is being started FOR, once one already exists.
   *
   * `initialTask` alone only ever fills the free-text label sent to `/api/fleet/new` — it never
   * files the session under the task, because a display string carries no id. When the caller
   * already has a real `Task`, it passes this too, so the wizard seeds `subtaskTarget` with a bare
   * task-level attach (no subtask — the caller never asked for one) and the session that comes out
   * the other end is actually filed, not just labeled. See spec 2026-09-11 §C.2.
   */
  initialTaskId?: string
  /**
   * Pre-fill from a session PRESET that has no `cwd` of its own (see `@agentistics/core`'s
   * `sessionPresets.ts` and `SessionsPage.tsx`'s `onSelectPreset`) — a preset that already names a
   * folder never opens this wizard at all, it launches directly through `PresetLaunchConfirm`. This
   * is only the fallback for the one field a preset cannot supply.
   *
   * Pre-fills the answers; it does not skip a step or auto-start anything — the person still walks
   * the ordinary wizard and its review step, which is the same consent gate a preset with a `cwd`
   * gets from `PresetLaunchConfirm` instead.
   */
  initialPreset?: {
    harness?: string
    prompt?: string
    model?: string
    effort?: string
    label?: string
    /** Files already stored on this machine, carried from the Home box. */
    attachments?: { name: string; path: string }[]
  }
  /**
   * The exact SUBTASK (or group) this session is being started for, alongside `initialTaskId` — the
   * staged-session compose flow's fallback path (t-918cc82233), reached when a draft is missing
   * something `/api/fleet/new` requires (a harness, a folder). Seeds `subtaskTarget` with the pair,
   * so the automatic attach below files the result under the exact subtask the draft lived on rather
   * than a bare task-level attach. Ignored without `initialTaskId` — a subtask cannot be named
   * without the delivery it belongs to.
   */
  initialSubtaskId?: string
}

/** The one-line form of `NO_QUESTIONS_WARNING` for this screen's notice (the full sentence stays in the chat's confirm). */
const NO_QUESTIONS_SHORT = {
  en: 'edits, deletes and runs commands without asking.',
  pt: 'vai editar, apagar e rodar comandos sem pedir.',
} as const

export function NewSessionModal({
  lang, onClose: closeProp, onStarted: startedProp, initialTask, initialTaskId, initialSubtaskId, initialPreset,
}: NewSessionModalProps) {
  const pt = lang === 'pt'
  const [runOn, setRunOn] = useState(false)
  const [runOnMachines, setRunOnMachines] = useState<RunOnMachine[] | null>(null)
  useEffect(() => {
    let live = true
    void Promise.all([
      fetch('/api/cloud/status').then(r => r.ok ? r.json() : null),
      fetch('/api/cloud/remote-sessions').then(r => r.ok ? r.json() : null),
    ]).then(([status, toggle]) => {
      if (!live || !cloudLaunched() || !status?.connected || status.remote || toggle?.on !== true || !Array.isArray(status.computers)) return
      setRunOnMachines(status.computers.filter((m: { id?: unknown; name?: unknown; thisMachine?: boolean }) => !m.thisMachine && typeof m.id === 'string' && typeof m.name === 'string'))
    }).catch(() => {})
    return () => { live = false }
  }, [])
  const cloudRunOn = useCloudRunOn(lang, cloudLaunched())
  const runOnOffered = runOnMachines !== null || (cloudLaunched() && Boolean(cloudRunOn.data))
  const defaultModels = useDefaultModels()
  const defaultApplied = useRef('')
  const modelPicked = useRef(false)
  const planSnap = usePlanLimits()
  // The wizard survives a layout swap (desktop list <-> mobile list) — see `newSessionWizardStore`.
  // Only the plain "+ new" wizard persists; one opened from a preset or a task carries its own seed.
  const persists = !initialPreset && !initialTask && !initialTaskId
  const restored = useRef(persists ? readWizardSnapshot() : null).current
  const ended = useRef(false)
  const onClose = () => { ended.current = true; clearWizard(); closeProp() }
  const onStarted: NewSessionModalProps['onStarted'] = (id, started) => { ended.current = true; clearWizard(); startedProp(id, started) }
  useEffect(() => () => { if (persists && !ended.current) orphanWizard() }, [persists])
  // The wizard's own data source — harnesses, matching projects, and the search that drives them
  // both. Shared with `StagedSessionCompose`, which needs the same fetch for the same reason —
  // see `useFleetNewOptions`'s own header.
  const { harnesses: fleetHarnesses, projects, projectTotals, projectIndexing, projectIndexProgress, projectDisks, projectDisk, setProjectDisk, query, setQuery, searching, unavailable, retry, retryable, newProjectParent } = useFleetNewOptions(lang)
  /**
   * The NATIVE harness (UI.2): offered only when the loaded engine provides the native runtime
   * (`GET /api/engine` — a community build has none). Its model list is the chosen PROVIDER's, so the
   * provider is its own answer on the first step; see `lib/nativeSession.ts`.
   */
  const { nativeRuntime } = useEngineCaps()
  const { harnesses: chatHarnesses } = useChatHarnesses(true)
  const [nativeProvider, setNativeProvider] = useState(restored?.nativeProvider ?? '')
  const [providerOpen, setProviderOpen] = useState(false)
  const nativeOptions = useNativeProviders(nativeRuntime === true, nativeProvider, lang)
  const harnesses = useMemo(
    () => withNativeHarness(fleetHarnesses, nativeRuntime === true, nativeOptions.models),
    [fleetHarnesses, nativeRuntime, nativeOptions.models],
  )
  const pickerHarnesses = useMemo(() => withMissingHarnesses(harnesses, chatHarnesses), [harnesses, chatHarnesses])
  useEffect(() => {
    const first = nativeOptions.providers?.[0]
    if (first && nativeProvider === '') setNativeProvider(first.id)
  }, [nativeOptions.providers, nativeProvider])

  const [harness, setHarness] = useState<HarnessOption | null>(null)
  const [dirty, setDirty] = useState(restored?.dirty ?? false)
  // A harness missing on this machine is listed greyed with Install; this is that flow's target.
  const [installing, setInstalling] = useState<string | null>(null)
  const [confirmClose, setConfirmClose] = useState(false)
  // Prefer a PRESET's own harness when this machine can actually start it; otherwise pre-select the
  // only assistant there is — a one-item picker is a question with one answer. Runs whenever the
  // list changes rather than only once, so a slow first fetch still resolves it the moment it lands.
  // Step 1 only: the LAST session the person created seeds the assistant, provider, model, effort and
  // mode — once, and only when nothing more specific (a restored wizard, a preset) already chose.
  // Every other answer, and the title, starts empty. An assistant no longer offered falls through.
  const lastApplied = useRef(false)
  useEffect(() => {
    if (harnesses === null) return
    const last = !restored && !initialPreset?.harness && !lastApplied.current
      ? usableLastChoice(readLastChoice(), harnesses) : null
    if (last) {
      lastApplied.current = true
      if (last.nativeProvider) setNativeProvider(last.nativeProvider)
      if (last.model && !initialPreset?.model) setModel(last.model)
      if (last.effort && !initialPreset?.effort) setEffort(last.effort)
      if (last.mode !== 'default') { setMode(last.mode); setModePicked(true) }
      // "Same as last" includes the folder; a task opened from the board brings its own context.
      if (last.cwd && !initialTaskId && !initialTask) setCwd(c => c || last.cwd!)
    }
    setHarness(h => h
      ?? (restored?.harnessId ? harnesses.find(x => x.id === restored.harnessId) ?? null : null)
      ?? (initialPreset?.harness ? harnesses.find(x => x.id === initialPreset.harness) ?? null : null)
      ?? (last ? harnesses.find(x => x.id === last.harnessId) ?? null : null)
      ?? (harnesses.length === 1 ? harnesses[0]! : null))
  }, [harnesses])
  const [cwd, setCwd] = useState(restored?.cwd ?? '')
  /** The "Novo projeto" form has the list's place — the field is then named for what it is. */
  const [creatingProject, setCreatingProject] = useState(false)
  const [task, setTask] = useState(restored?.task ?? initialTask ?? '')
  /**
   * The exact TASK (and, when the picker was used, SUBTASK) this session will be filed under, once
   * it exists. `subtaskId` is absent for a bare task-level attach — set either by `initialTaskId`
   * (the caller already has a real task and never asked for a subtask) or by the folder suggestion
   * resolving its guessed title against a real task (same reason, see the effect below); it is set
   * WITH a subtask only by the picker. `task` stays the free-text label sent at spawn either way —
   * this is the extra, exact half that lets the attach happen automatically once the session is
   * created. See spec 2026-09-11 §C.2.
   */
  const [subtaskTarget, setSubtaskTarget] = useState<{ taskId: string; subtaskId?: string } | null>(
    restored ? restored.subtaskTarget : initialTaskId ? { taskId: initialTaskId, ...(initialSubtaskId ? { subtaskId: initialSubtaskId } : {}) } : null,
  )
  /** Set when that automatic attach comes back refused because the subtask is still blocked. */
  const [subtaskBlocked, setSubtaskBlocked] = useState<
    { taskId: string; subtaskId: string; blockedBy: string[]; sessionId: string } | null
  >(null)
  /** The blocked delivery's own subtasks/sessions, fetched once for `BlockedSubtaskResolve`. */
  const [blockedDetail, setBlockedDetail] = useState<TaskDetail | null>(null)
  /** Open when the delivery picker is up. */
  const [pickingTask, setPickingTask] = useState(false)
  const [model, setModel] = useState(restored?.model ?? initialPreset?.model ?? '')
  const [effort, setEffort] = useState(restored?.effort ?? initialPreset?.effort ?? '')
  /** MODE.EVERYWHERE — the permission mode to start in; `default` = the harness's own configuration. */
  const [mode, setMode] = useState<CanonicalMode>('default')
  /** True once the person picked a mode themselves: an explicit pick (even "default") beats autonomous mode. */
  const [modePicked, setModePicked] = useState(false)
  const [sessionRole, setSessionRoleChoice] = useState<SessionRole | ''>('')
  /** PER-SESSION AUTONOMOUS MODE — this session alone is told the owner is out (`away: true` on the spawn). */
  const [awayOn, setAwayOn] = useState(false)
  const awayGlobal = useAway()
  const [prompt, setPrompt] = useState(restored?.prompt ?? initialPreset?.prompt ?? '')
  const [label, setLabel] = useState(restored?.label ?? initialPreset?.label ?? '')

  /**
   * The delivery this session probably belongs to, from the folder that is selected RIGHT NOW.
   *
   * Both reads are ones the app already makes (the 5s refcounted fleet poll and the board's own
   * list), so this costs no request of its own. `suggestDelivery` is pure and says nothing when the
   * evidence is absent or points two ways — see its own note.
   */
  const isMobile = useIsMobile()
  const { fleet } = useFleet(lang)
  const { rows: taskRows } = useTaskList()
  const suggestion = useMemo(
    () => (cwd && taskRows
      ? suggestDelivery({
        cwd,
        sessions: fleet.rows,
        tasks: (taskRows ?? []).map(r => r.task),
      })
      : null),
    [cwd, fleet.rows, taskRows],
  )

  /**
   * The suggestion worth OFFERING right now, as a clickable hint — never written into the field on
   * its own. See `deliveryHint`'s own note for the bug this replaced: an effect used to fill the
   * field from the suggestion and, on resolving it to a real task, seed `subtaskTarget` too —
   * silently FILING the session under a delivery nobody had chosen.
   */
  const hint = deliveryHint(task, suggestion)

  /**
   * Accept the hint — the same act as picking it from `TaskPicker`, just one click closer: it
   * resolves to a real, already-created task (the only kind `suggestDelivery` ever names), so the
   * session is actually FILED, not merely labelled. See spec 2026-09-11 §C.2.
   */
  function acceptHint(h: NonNullable<typeof hint>): void {
    setTask(h.title); setDirty(true)
    const matchedId = taskRows?.find(r => r.task.title === h.title)?.task.id
    setSubtaskTarget(matchedId ? { taskId: matchedId } : null)
  }

  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  /**
   * Set exactly when `notice` came from the machine's memory-budget refusal
   * (`isAdmissionRefusal`), never for an ordinary spawn error — the only case the footer offers its
   * second, deliberate "start anyway" button (re-posts with `force: true`). Cleared whenever the
   * draft changes (see the effect below) or the dialog closes, so the override never survives into
   * an edited attempt.
   */
  const [forceable, setForceable] = useState(false)
  /**
   * RES.1 — the queue entry the memory gate filed THIS attempt under. "Start anyway" on a queued
   * attempt first CANCELS that entry (`DELETE /api/resources/queue/:id`), so the forced start never
   * leaves a queued twin to start a second session later. Cleared with `forceable`.
   */
  const [queuedId, setQueuedId] = useState<string | null>(null)
  /** The confirmation the deliberate override goes through (QA OPENCODE.COMPLETO: the refusal said "start anyway" with no button). */
  const [confirmForce, setConfirmForce] = useState(false)
  /** A start refused by the harness's OWN version (opencode < 1.18.0 on its free tier): the update it offers, in one click. */
  const [updateOffer, setUpdateOffer] = useState<string | null>(null)
  const [updating, setUpdating] = useState(false)
  /** A start refused for lack of an AI provider: the wizard that connects one, opened over this window. */
  const [providerOffer, setProviderOffer] = useState<HpHarness | null>(null)
  const [connecting, setConnecting] = useState(false)

  /**
   * Which chip's list is open — ONE at a time, held HERE because the modal owns the keyboard: `esc`
   * has to close an open list before it closes the screen, and two listeners racing for one key is
   * how a dropdown takes the whole dialog down with it (and the message with it).
   */
  const [menu, setMenu] = useState<null | 'assistant' | 'model' | 'effort' | 'mode' | 'folder'>(null)
  const menuOpen = (id: NonNullable<typeof menu>) => menu === id
  const setMenuOf = (id: NonNullable<typeof menu>) => (open: boolean) => setMenu(open ? id : m => (m === id ? null : m))
  /** The account of the chosen assistant this session runs on (`''` = let the server's router decide). */
  const [accountId, setAccountId] = useState('')
  const [moreOpen, setMoreOpen] = useState(false)
  const [editingTitle, setEditingTitle] = useState(false)
  /**
   * Files already uploaded to this machine, as `{name, path}`.
   *
   * Same shape and same reason as the composer's: the first message is TYPED into a tmux pane, so
   * there is no channel a byte array could travel down — but every one of these CLIs reads a file
   * it is pointed at. The chip says the name; the message carries the path.
   */
  const [attachments, setAttachments] = useState<{ name: string; path: string }[]>(restored?.attachments ?? initialPreset?.attachments ?? [])
  const [uploading, setUploading] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)

  const requestClose = () => { if (dirty) setConfirmClose(true); else onClose() }

  /** The selected assistant in the pure module's shape. One mapping, read by everything below —
   *  see `toWizardHarness`, shared with `StagedSessionCompose`. */
  const isNative = harness?.id === NATIVE_HARNESS_ID
  // OPENCODE.PROVEDOR-COMO-CONTA: each provider configured in OpenCode is offered like an account;
  // picking one narrows the model list to that provider (`lib/opencodeAccounts.ts`).
  const isOpencode = harness?.id === OPENCODE_HARNESS_ID
  const opencodeConnected = useOpencodeAccounts(isOpencode)
  const [ocAccount, setOcAccount] = useState('')
  const [ocAccountOpen, setOcAccountOpen] = useState(false)
  const ocAccounts = useMemo(
    () => (isOpencode && harness ? opencodeAccounts(harness.models ?? harness.modelSuggestions.map(id => ({ id, label: id })), opencodeConnected) : []),
    [isOpencode, harness, opencodeConnected],
  )
  // The native entry is rebuilt whenever its provider's models arrive; the CURRENT one is read from
  // the list, so a selection made before the models landed still sees them.
  const current = useMemo(
    () => (isNative
      ? harnesses?.find(h => h.id === NATIVE_HARNESS_ID) ?? harness
      : isOpencode && harness ? withOpencodeAccount(harness, ocAccount, opencodeConnected) : harness),
    [isNative, isOpencode, ocAccount, opencodeConnected, harnesses, harness],
  )
  const wizardHarness: WizardHarness | null = useMemo(() => current ? toWizardHarness(current) : null, [current])

  /**
   * The answers so far. Rebuilt each render rather than held as state: one source for each answer,
   * and therefore no chance of the form and the gate disagreeing about what was chosen.
   */
  const draft: WizardDraft = useMemo(
    () => ({ harness: harness?.id ?? '', cwd, task, model, effort, prompt, label, attachments }),
    [harness, cwd, task, model, effort, prompt, label, attachments],
  )

  useEffect(() => {
    if (!persists) return
    saveWizardSnapshot({ harnessId: harness?.id ?? '', nativeProvider, cwd, task, subtaskTarget, model, effort, prompt, label, attachments, dirty })
  }, [persists, harness, nativeProvider, cwd, task, subtaskTarget, model, effort, prompt, label, attachments, dirty])

  // The "start anyway" override is a DELIBERATE act on ONE attempt — editing any answer means this
  // is no longer the request the machine refused, so the override is cleared rather than carried
  // into whatever gets submitted next. Runs on mount too, which is harmless: `forceable` starts
  // `false` already, and it is only ever set to `true` inside `start()`, at a render where `draft`
  // itself has not changed.
  useEffect(() => { setForceable(false); setQueuedId(null) }, [draft])

  // What survives a change of assistant: a model or an effort the NEW assistant also names is KEPT,
  // and anything it cannot accept is dropped rather than sent as a flag the CLI rejects at spawn.
  useEffect(() => {
    // The native harness takes a typed id (its provider's list is only what the endpoint publishes),
    // so a typed model survives its list arriving.
    const offeredStar = wizardHarness ? offeredDefaultModel(defaultModels, wizardHarness.id, wizardHarness.models) : ''
    const key = wizardHarness ? `${wizardHarness.id}:${isNative ? nativeProvider : ''}:${offeredStar}` : ''
    const applyDefault = key !== defaultApplied.current && !!wizardHarness?.models.length
    if (applyDefault) defaultApplied.current = key
    const starred = wizardHarness && applyDefault && !modelPicked.current && !restored && !initialPreset?.model
      ? offeredStar : ''
    setModel(m => starred || ((wizardHarness && (findModel(wizardHarness.models, m) || (wizardHarness.id === NATIVE_HARNESS_ID && wizardHarness.modelFreeText))) ? m : ''))
    setEffort(e => (wizardHarness && wizardHarness.efforts.includes(e)) ? e : '')
    // A mode the NEW assistant cannot start in falls back to its default — never sent to be refused.
    setMode(m => (wizardHarness?.modes?.includes(m) ? m : 'default'))
  }, [wizardHarness, nativeProvider, defaultModels])
  /** AUTONOMOUS MODE: the mode this session will start in because autonomous mode is on and none was picked. */
  const modeFromAutonomous = !modePicked && mode === 'default' && (awayOn || awayGlobal.active)
  const effectiveMode: CanonicalMode = modeFromAutonomous && wizardHarness?.modes?.includes('no-questions') ? 'no-questions' : mode

  const ready = newSessionReady(draft, wizardHarness)
  const canStart = ready.ok && !busy
  const [lightbox, setLightbox] = useState<number | null>(null)
  const [promptFocused, setPromptFocused] = useState(false)
  /** The images among the attachments, in the order the strip draws them — what the viewer steps through. */
  const attachmentImages = attachments.filter(a => isImageAttachment(a.path)).map(a => a.path)

  /**
   * What a blocked start is waiting for, IN WORDS. A disabled button that says nothing is a bug.
   *
   * One sentence per `MissingAnswer`, and the mapping is exhaustive on purpose: the pure module
   * decides WHAT is missing, this file only says it, so a new gate over there cannot land here as
   * a silent fallback to the wrong sentence.
   */
  const BLOCKED_BECAUSE: Record<MissingAnswer, string> = {
    assistant: pt ? 'Escolha um assistente para começar.' : 'Pick an assistant to start.',
    model: pt ? 'Escolha um modelo para começar.' : 'Pick a model to start.',
    cwd: pt ? 'Escolha uma pasta para começar.' : 'Pick a folder to start.',
  }
  const blockedBecause = ready.ok || !ready.missing ? null : BLOCKED_BECAUSE[ready.missing]
  /** The session's name: what was typed on the pencil, else what the message (or the place) says. */
  const derived = derivedTitle({ prompt, harnessLabel: harness ? ((HARNESS_LABELS as Record<string, string>)[harness.id] ?? harness.label) : '', cwd, pt })
  const title = effectiveTitle(label, derived)
  const promptRef = useRef(prompt)
  promptRef.current = prompt
  const dictation = useDictation(lang, text => { setPrompt(appendDictation(promptRef.current, text)); setDirty(true) })
  const promptRefEl = useRef<HTMLTextAreaElement>(null)
  useEffect(() => { if (promptRefEl.current) fitComposerField(promptRefEl.current, isMobile ? 220 : 180) }, [prompt, isMobile])
  const [dropping, setDropping] = useState(false)

  // WHAT HAPPENS IF YOU LEAVE IT ALONE — named where the CLI publishes it, vague where it does not.
  // See `unsetText`'s own note, shared with `StagedSessionCompose`.
  // The native harness REQUIRES a model (the engine has no default to fall back on): its unset row is
  // a request, not a description of a default.
  const modelUnset = isNative ? (pt ? 'Escolha um modelo' : 'Choose a model') : unsetText(current?.defaultModel, pt, current?.defaultModelStale)
  const effortUnset = unsetText(harness?.defaultEffort, pt)

  // Innermost first: each open dropdown is an owner above the screen's, so a keypress meant for
  // it never closes the whole screen and loses every answer already given.
  useEscapeOwner(true, requestClose)
  useEscapeOwner(providerOpen, () => setProviderOpen(false))
  useEscapeOwner(ocAccountOpen, () => setOcAccountOpen(false))
  useEscapeOwner(menu !== null, () => setMenu(null))
  useEscapeOwner(editingTitle, () => setEditingTitle(false))
  useEscapeOwner(connecting, () => setConnecting(false))

  /**
   * Wait for the row to exist before handing the caller its id.
   *
   * The spawn returns as soon as tmux has the session; the workspace learns about it from a poll
   * that runs every five seconds. Navigating to `/sessions/<id>` in between lands on a row the page
   * does not have, and it renders "this session is no longer in this machine's list" — a sentence
   * about a session created one second earlier, which is exactly the "criou como inativa" report.
   *
   * Bounded, and it never blocks the outcome: the session IS started either way, so when the budget
   * runs out we navigate anyway and let the next poll settle it. Failing to confirm is not a reason
   * to withhold a session that exists.
   */
  async function waitForRow(id: string, budgetMs = 6000): Promise<void> {
    const deadline = Date.now() + budgetMs
    while (Date.now() < deadline) {
      try {
        const r = await fetch(fleetLiveUrl(lang))
        if (r.ok) {
          const f = await r.json() as { rows?: { id?: string }[]; sessions?: { id?: string }[] }
          if (fleetLiveRows(f).some(x => x.id === id)) return
        }
      } catch { /* the poll that matters is the workspace's; this one is a courtesy */ }
      await new Promise(res => setTimeout(res, 400))
    }
  }

  /**
   * Upload the picked files, one request each, and keep only what actually landed.
   *
   * A chip is added ONLY for a file the server confirmed and named a path for. Adding it
   * optimistically would put a path into the first message that resolves to nothing, and the
   * assistant would be told to read a file that is not there — a failure the person cannot see and
   * the session cannot explain.
   */
  async function pick(list: FileList | readonly File[] | null): Promise<void> {
    const picked = Array.from(list ?? [])
    if (picked.length === 0) return
    // The same cap the session composer applies, from the same module — a wizard that accepts
    // fifteen and a composer that accepts ten are two rules for one act.
    const files = picked.slice(0, attachmentRoom(attachments.length))
    if (files.length < picked.length) {
      setNotice(pt
        ? `No máximo ${MAX_ATTACHMENTS} anexos.`
        : `At most ${MAX_ATTACHMENTS} attachments.`)
    }
    if (files.length === 0) return
    setUploading(true)
    for (const file of files) {
      const body = new FormData()
      body.append('file', file)
      try {
        const res = await fetch(`/api/fleet/attach?lang=${lang}`, { method: 'POST', headers: { 'X-Agentistics-Request': '1' }, body })
        const json = await res.json() as { ok: boolean; path?: string; name?: string; message?: string }
        if (json.ok && json.path && json.name) {
          setAttachments(a => [...a, { name: json.name!, path: json.path! }])
          setDirty(true)
        } else {
          setNotice(json.message ?? (pt ? 'O anexo falhou.' : 'The attachment failed.'))
        }
      } catch {
        setNotice(pt ? 'Erro de rede ao enviar o anexo.' : 'Network error uploading the attachment.')
      }
    }
    setUploading(false)
    if (fileRef.current) fileRef.current.value = ''
  }

  /**
   * PASTE INTO THE MESSAGE, files included — reported as "let me ctrl+V a file here".
   *
   * `planPaste` is the session composer's own decision, unchanged and shared: a paste carrying
   * FILES becomes attachments, ordinary text falls through to the field (which handles the caret
   * and the undo stack better than any manual insert), and a very large block of text is attached
   * as a file instead. That last one matters here for the same reason it matters there — several
   * harnesses take their first prompt by having it TYPED into a pane (see `spawn-spec.ts`), so a
   * 4.000-line paste is not a message.
   *
   * The button stays: a paste is the shortcut, never the only way in.
   */
  function onPastePrompt(e: React.ClipboardEvent<HTMLTextAreaElement>): void {
    const plan = planPaste({
      files: Array.from(e.clipboardData.files),
      text: e.clipboardData.getData('text/plain'),
      existing: attachments.length,
    })
    // An ordinary paste is left alone — the textarea does it better than we would.
    if (plan.kind === 'text') return
    e.preventDefault()
    if (plan.kind === 'files') { void pick(plan.files); return }
    if (plan.kind === 'textFile') {
      void pick([new File([plan.text], plan.name, { type: 'text/plain' })])
      setNotice(pt
        ? 'O texto colado era grande demais para a primeira mensagem, então foi anexado como arquivo.'
        : 'The pasted text was too large for a first message, so it was attached as a file.')
    }
  }

  /** The first message as it will be TYPED: the attachment paths, then the words. */
  const promptWithAttachments = [...attachments.map(a => a.path), prompt].filter(x => x !== '').join('\n')

  /**
   * `force` is the deliberate second click on "start anyway" — see the footer's own button below.
   * The ordinary "Start session" button never passes it; only a prior memory-budget refusal on THIS
   * exact request offers the option at all.
   */
  /**
   * A NATIVE session (UI.2): created by the engine (`POST /api/runtime/sessions`) — no process, no
   * tmux, so no fleet row to wait for — and the first message, when there is one, sent straight to
   * it. A task picked on the "where" step travels WITH the create (UI follow-up 2): the engine files
   * the session there once it exists, through the board's own rules, and a refusal leaves it started
   * and unfiled — said on the bell, never silently filed elsewhere. A task named only by title (a
   * caller's `initialTask`) is resolved to the board's task of that title, or created, exactly as
   * `/api/fleet/new` does for a fleet session. A create refusal is the engine's own sentence.
   */
  async function nativeFilingTarget(): Promise<{ taskId: string; subtaskId?: string } | null> {
    if (subtaskTarget) return subtaskTarget
    const title = task.trim()
    if (!title) return null
    const existing = taskRows?.find(r => r.task.title === title)?.task.id
    if (existing) return { taskId: existing }
    const created = await createTask(title).catch(() => null)
    return created ? { taskId: created.id } : null
  }

  /** The person's create succeeded: remember step 1 for next time (the only writer of that choice). */
  function remember(): void {
    if (!harness) return
    rememberLastChoice({
      harnessId: harness.id, nativeProvider: isNative ? nativeProvider : '', model, effort,
      mode: modePicked ? mode : 'default',
      ...(cwd ? { cwd } : {}),
    })
  }

  async function startNative() {
    setBusy(true)
    setNotice(null)
    try {
      const filing = await nativeFilingTarget()
      const res = await fetch(CREATE_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(createBody({ cwd, model, provider: nativeProvider, title, filing })),
      })
      const json = await res.json().catch(() => null) as { session?: { sessionId: string }; filing?: unknown } | null
      const id = json?.session?.sessionId
      if (!res.ok || !id) {
        setBusy(false)
        setNotice(refusalSentence(json, res.status, lang))
        return
      }
      // A native first message carries its attachments as STORED NAMES (UI follow-up 3): the engine
      // attaches the bytes as image / PDF parts, after checking the provider takes them. A refusal
      // (a provider with no attachments) is said on the bell — the session itself exists.
      if (prompt.trim() || attachments.length > 0) {
        const res = await fetch(messagesUrl(id), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            clientRef: `wizard-${Date.now()}`, text: prompt.trim(),
            ...(attachments.length > 0 ? { attachments: attachments.map(a => a.name) } : {}),
          }),
        }).catch(() => null)
        if (res && !res.ok) {
          const body = await res.json().catch(() => null) as { sentence?: string } | null
          pushNotification({ type: 'warning', code: 'sessions.native_first_message', meta: { note: body?.sentence ?? refusalSentence(body, res.status, lang) } })
        }
      }
      remember()
      const unfiled = filingSentence(json.filing, lang)
      if (unfiled) pushNotification({ type: 'warning', code: 'sessions.native_unfiled', meta: { note: unfiled } })
      setBusy(false)
      onStarted(id, { harness: NATIVE_HARNESS_ID, label: title })
      if (sessionRole && id) setSessionRole(id, sessionRole)
    } catch {
      setBusy(false)
      setNotice(pt ? 'Erro de rede ao falar com esta máquina.' : 'Network error talking to this machine.')
    }
  }

  /** The confirmed override: drop this attempt's queue entry (if the gate queued it), then the same request with `force: true`. */
  async function forceStart() {
    setConfirmForce(false)
    if (queuedId) {
      const res = await fetch(`/api/resources/queue/${encodeURIComponent(queuedId)}`, { method: 'DELETE' }).catch(() => null)
      // Already gone (it started, or was cancelled elsewhere): nothing queued is left to duplicate.
      if (res && !res.ok && res.status !== 404) {
        setNotice(pt ? 'Não foi possível tirar a sessão da fila; nada foi iniciado.' : 'Could not take the session off the queue; nothing was started.')
        return
      }
      setQueuedId(null)
    }
    await start(true)
  }

  async function start(force = false) {
    if (!canStart) return
    if (isNative) return startNative()
    setBusy(true)
    setNotice(null)
    try {
      // `/api/fleet/new`, never `/api/fleet/spawn`: the same body, but read by the pure
      // `fleet-spawn.ts`, which REFUSES rather than repairs — a relative cwd, an effort outside the
      // CLI's own enum, a model asked of a harness with no model flag. A spawn is the most powerful
      // thing this server does, and there is no reason for the browser to reach the unvalidated
      // twin of a validated route.
      const res = await fetch(`/api/fleet/new?lang=${lang}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          harness: harness!.id,
          cwd,
          ...(task ? { task } : {}),
          // Told to the harness in its context; the FILING itself is still done below, after the row exists.
          ...(subtaskTarget ? { taskId: subtaskTarget.taskId, ...(subtaskTarget.subtaskId ? { subtaskId: subtaskTarget.subtaskId } : {}) } : {}),
          ...(model ? { model } : {}),
          ...(effort ? { effort } : {}),
          // `default` is the absence of a mode: the harness's own configuration decides.
          ...((mode !== 'default' || modePicked) && wizardHarness?.modes?.includes(mode) ? { mode } : {}),
          // Off is left absent (= inherit): a browser spawn has no parent, so it reads as off.
          ...(awayOn ? { away: true as const } : {}),
          // The paths go FIRST, each on its own line, then what was typed — the same order the
          // composer uses. An assistant reads the files it is pointed at, and a path buried inside
          // a sentence is one it can miss.
          ...(promptWithAttachments ? { prompt: promptWithAttachments } : {}),
          // Never empty: what the pencil says, else what the message says (`sessionTitle.ts`).
          label: title,
          // Only when the person picked one of the assistant's accounts; absent = the router decides.
          ...(accountId ? { account: accountId } : {}),
          ...(force ? { force: true as const } : {}),
        }),
      })
      const json = await res.json() as { ok: boolean; message: string; id?: string; queued?: { id: string; position: number }; action?: { kind: string; harness: string } }
      setUpdateOffer(!json.ok && json.action?.kind === 'update-harness' ? json.action.harness : null)
      setProviderOffer(!json.ok && json.action?.kind === 'connect-provider' && isProviderHarness(json.action.harness) ? json.action.harness as HpHarness : null)
      if (json.ok) {
        // Forced through despite the budget — surfaced through the persisted notification store
        // (never silently), the same "already-localized sentence, meta-carried" pattern
        // `hardware.pressure` uses for its own server-computed sentence.
        remember()
        const note = forcedNote(json)
        if (note) pushNotification({ type: 'success', code: 'sessions.forced_start', meta: { note } })
        // Still `busy` — the button keeps saying it is working, because it is.
        if (json.id) await waitForRow(json.id)

        const finish = () => {
          setBusy(false)
          if (sessionRole && json.id) setSessionRole(json.id, sessionRole)
          onStarted(json.id, {
            ...(harness ? { harness: harness.id } : {}),
            label: title,
          })
        }

        // The session EXISTS now, so this is the true first moment its filing can actually be
        // attempted — a subtask picked a minute ago may have been blocked all along, or someone
        // else may have filed the last open one under it in between. Never retried silently: the
        // person picked a SPECIFIC subtask, and filing under a different one because that is what
        // was free would be a session filed somewhere nobody chose.
        if (subtaskTarget && json.id) {
          const { taskId, subtaskId } = subtaskTarget
          const result = await attachSession(taskId, json.id, subtaskId)
          // `blocked` is a SUBTASK concept — a bare task-level attach (no `subtaskId`) can never
          // come back refused this way, so the branch below only ever runs with a real subtask id.
          if (!result.ok && result.reason === 'blocked' && subtaskId) {
            const detailRes = await fetch(`/api/tasks/${encodeURIComponent(taskId)}`).catch(() => null)
            const body = detailRes?.ok ? await detailRes.json() as { task: TaskDetail } : null
            setBlockedDetail(body?.task ?? null)
            setSubtaskBlocked({ taskId, subtaskId, blockedBy: result.blockedBy ?? [], sessionId: json.id })
            // The session already exists and is left UNFILED while this is open — it is not lost,
            // it is one `SessionFiling` click away, and finishing the wizard is not held hostage by
            // a question about a piece of work that is not this session's own.
            setBusy(false)
            return
          }
        }
        finish()
        return
      }
      setBusy(false)
      setNotice(json.message)
      // RES.1 — a QUEUED spawn starts by itself when room frees. "Start anyway" stays offered (the
      // refusal's own sentence names it), but it cancels the queued copy first — see `forceStart`.
      const offer = forceOfferOf(json)
      setQueuedId(offer.queuedId)
      setForceable(offer.offer)
    } catch {
      setBusy(false)
      setNotice(pt ? 'Erro de rede ao falar com esta máquina.' : 'Network error talking to this machine.')
      setForceable(false)
    }
  }

  // Replaces the wizard outright, exactly as `SessionFiling` does for the same reason: the
  // session this is about already EXISTS by the time this can appear, so the form behind it has
  // nothing left to ask, and stacking two fixed overlays would double the scrim.
  if (subtaskBlocked) {
    const finish = () => {
      setSubtaskBlocked(null)
      onStarted(subtaskBlocked.sessionId, {
        ...(harness ? { harness: harness.id } : {}),
        label: title,
      })
    }
    return (
      <BlockedSubtaskResolve
        taskId={subtaskBlocked.taskId}
        blockedSubtaskTitle={blockedDetail?.subtasks.find(s => s.id === subtaskBlocked.subtaskId)?.title ?? ''}
        blockedBy={subtaskBlocked.blockedBy}
        subtasks={blockedDetail?.subtasks ?? []}
        sessions={blockedDetail?.sessions ?? []}
        lang={lang}
        // Declining to resolve it does not undo the session — it was created a moment ago and
        // stays exactly as unfiled as any session started outside this wizard, one `SessionFiling`
        // click away from the same subtask once it is free.
        onCancel={finish}
        onResolved={async () => {
          const { taskId, subtaskId } = subtaskBlocked
          await attachSession(taskId, subtaskBlocked.sessionId, subtaskId)
          finish()
        }}
      />
    )
  }

  if (runOn && runOnOffered) return <RunOnSession lang={lang} machines={runOnMachines ?? []} cloud={cloudRunOn} onBack={() => setRunOn(false)} onClose={onClose}
    projectPicker={{ lang, isMobile, projects, projectTotals, query, onQueryChange: setQuery, searching, value: cwd, onChange: setCwd }} />

  const q = visibleQuestions(wizardHarness)
  const hasTitle = prompt.trim() !== '' || label.trim() !== ''
  const modeOptions = wizardHarness?.modes
  const unsetNote = prompt.trim() === '' && attachments.length === 0
  const tap = isMobile ? 44 : undefined
  const footerButton = {
    display: 'flex', alignItems: 'center', gap: 6, padding: '9px 14px', borderRadius: 9,
    minHeight: tap, boxSizing: 'border-box', background: 'transparent', fontFamily: 'inherit', fontSize: 13,
  } as const

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={pt ? 'Nova sessão' : 'New session'}
      onClick={e => { if (e.target === e.currentTarget) requestClose() }}
      style={{
        position: 'fixed', inset: 0, zIndex: 400,
        background: 'var(--ag-scrim)', backdropFilter: 'blur(3px)',
        display: 'flex', alignItems: isMobile ? 'stretch' : 'center', justifyContent: 'center', padding: overlayPadding(isMobile, 20),
      }}
    >
      <div data-new-session style={{
        background: 'var(--bg-surface)', border: isMobile ? 'none' : '1px solid var(--border)',
        borderRadius: isMobile ? 0 : 16, width: '100%', maxWidth: 720,
        maxHeight: isMobile ? undefined : 'calc(90vh / var(--ui-zoom, 1))',
        display: 'flex', flexDirection: 'column', overflow: 'hidden',
      }}>
        <header style={{
          display: 'flex', alignItems: 'center', gap: 10,
          padding: isMobile ? '12px 16px' : '16px 20px', borderBottom: '1px solid var(--border)',
        }}>
          {/* THE TITLE comes from the message and never blocks Start. The pencil overrides it; leaving
              the field empty goes back to the derived one. */}
          <div style={{ flex: 1, minWidth: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
            {editingTitle ? (
              <input
                autoFocus
                value={label}
                onChange={e => { setLabel(e.target.value); setDirty(true) }}
                onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); setEditingTitle(false) } }}
                onBlur={() => setEditingTitle(false)}
                placeholder={derived}
                aria-label={pt ? 'Título' : 'Title'}
                style={{ ...inputStyle, paddingLeft: 12, minHeight: tap }}
              />
            ) : (<>
              <h2 data-session-title style={{ margin: 0, fontSize: 15, fontWeight: 700, color: 'var(--text-primary)', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {hasTitle ? title : (pt ? 'Nova sessão' : 'New session')}
              </h2>
              {!hasTitle && !isMobile && (
                <span style={{ fontSize: 11.5, color: 'var(--text-tertiary)', whiteSpace: 'nowrap' }}>
                  {pt ? '— o título sai da mensagem' : '— the title comes from the message'}
                </span>
              )}
              <button data-agx-write type="button" onClick={() => setEditingTitle(true)} aria-label={pt ? 'Editar o título' : 'Edit the title'} title={pt ? 'Editar o título' : 'Edit the title'}
                style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', width: tap ?? 26, height: tap ?? 26, flexShrink: 0, border: 'none', background: 'transparent', cursor: 'pointer', color: 'var(--text-tertiary)', borderRadius: 6 }}>
                <Pencil size={13} />
              </button>
            </>)}
          </div>
          {runOnOffered && <Button onClick={() => setRunOn(true)}>{pt ? 'Rodar em…' : 'Run on…'}</Button>}
          <button
            onClick={requestClose}
            aria-label={pt ? 'Fechar' : 'Close'}
            style={{
              display: 'flex', width: tap ?? 30, height: tap ?? 30, alignItems: 'center', justifyContent: 'center',
              borderRadius: 8, border: 'none', background: 'transparent',
              color: 'var(--text-tertiary)', cursor: 'pointer', flexShrink: 0,
            }}
          >
            <X size={16} />
          </button>
        </header>

        <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: isMobile ? 16 : 20, display: 'flex', flexDirection: 'column', gap: 16 }}>
          {isNative && (
            <Field label={pt ? 'Provedor' : 'Provider'} hint={nativeOptions.unavailable ?? (pt
              ? 'Onde o modelo roda, com a chave guardada nesta máquina.'
              : 'Where the model runs, with the key stored on this machine.')}>
              <ModelSelect
                lang={lang}
                open={providerOpen}
                onOpenChange={setProviderOpen}
                value={nativeProvider}
                onChange={id => { modelPicked.current = false; setNativeProvider(id); setModel(''); setDirty(true) }}
                ariaLabel={pt ? 'Provedor' : 'Provider'}
                options={nativeOptions.providers ?? []}
                unsetLabel={nativeOptions.providers === null ? (pt ? 'Carregando…' : 'Loading…') : (pt ? 'Nenhum' : 'None')}
              />
              {/* VAULT.PERSONAL §10: a key the locked vault keeps unreadable — unlock right here. */}
              {nativeOptions.locked && (
                <button data-agx-write type="button" onClick={() => { void unlockIfLocked().then(ok => { if (ok) nativeOptions.reload() }) }}
                  style={{ marginTop: 8, padding: isMobile ? '10px 14px' : '6px 12px', minHeight: tap, borderRadius: 8, fontSize: 12.5, border: '1px solid var(--border)', background: 'var(--bg-elevated)', color: 'var(--text-primary)', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 6, fontFamily: 'inherit' }}>
                  <Lock size={13} /> {pt ? 'O cofre está trancado — destrancar para usar as chaves guardadas' : 'The vault is locked — unlock to use the stored keys'}
                </button>
              )}
            </Field>
          )}

          {/* THE MESSAGE FIRST — the composer's own box: attachments inside, dictation, paste rules. */}
          <div
            data-new-session-message
            onDragOver={e => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setDropping(true) } }}
            onDragLeave={() => setDropping(false)}
            onDrop={e => {
              setDropping(false)
              if (e.dataTransfer.files.length === 0) return
              e.preventDefault()
              void pick(e.dataTransfer.files)
            }}
            style={{ borderRadius: 14, outline: dropping ? '1px dashed var(--anthropic-orange)' : 'none' }}
          >
            <ComposerShell focused={promptFocused}>
              <input data-agx-write ref={fileRef} type="file" multiple onChange={e => void pick(e.target.files)} style={{ display: 'none' }} />
              <ComposerAttachments
                items={attachments}
                pt={pt}
                isImage={isImageAttachment}
                imageSrc={attachmentUrl}
                onOpenImage={path => setLightbox(attachmentImages.indexOf(path))}
                onRemove={path => { setAttachments(list => list.filter(x => x.path !== path)); setDirty(true) }}
              />
              <textarea
                ref={promptRefEl}
                data-new-session-prompt
                rows={3}
                autoFocus={!isMobile}
                value={prompt}
                aria-label={pt ? 'O que esta sessão deve fazer' : 'What this session should do'}
                placeholder={pt ? 'O que esta sessão deve fazer? Escreva, cole um print ou dite…' : 'What should this session do? Write, paste a screenshot or dictate…'}
                onChange={e => { setPrompt(e.target.value); setDirty(true) }}
                onPaste={onPastePrompt}
                onFocus={() => setPromptFocused(true)}
                onBlur={() => setPromptFocused(false)}
                onKeyDown={e => {
                  // The chat composer's rule: Enter starts, Shift+Enter breaks the line, and a phone
                  // (no shift key) breaks the line on Enter. An EMPTY message does nothing: the box
                  // opens focused, and a stray Enter must not start a paid assistant — the
                  // "Start session" button is the way to start without a message.
                  if (e.key === 'Enter' && !e.shiftKey && !isMobile && !e.nativeEvent.isComposing) {
                    e.preventDefault()
                    if (canStart && (prompt.trim() !== '' || attachments.length > 0)) { dictation.stop(); void start() }
                  }
                }}
                style={{ ...composerFieldStyle, color: 'var(--text-primary)', minHeight: 72, maxHeight: 220, ...(isMobile ? { fontSize: 16 } : {}) }}
              />
              <ComposerToolbar>
                <ComposerAttachButton onClick={() => fileRef.current?.click()} disabled={busy} uploading={uploading} label={pt ? 'Anexar arquivo' : 'Attach file'} />
                {dictation.support.state === 'ready' && (
                  <ComposerMicButton
                    onClick={dictation.toggle}
                    disabled={busy}
                    listening={dictation.listening}
                    size={isMobile ? 44 : 34}
                    label={dictation.listening ? (pt ? 'Parar de ouvir' : 'Stop listening') : (pt ? 'Ditar' : 'Dictate')}
                  />
                )}
                <span style={{ flex: 1 }} />
                {!isMobile && (
                  <span data-send-hint style={{ fontSize: 11, color: 'var(--text-tertiary)', paddingRight: 6 }}>
                    {pt ? '⏎ inicia · ⇧⏎ nova linha' : '⏎ starts · ⇧⏎ new line'}
                  </span>
                )}
              </ComposerToolbar>
            </ComposerShell>
            {dictation.heard && <div style={{ marginTop: 6, fontSize: 12, color: 'var(--text-tertiary)', fontStyle: 'italic' }}>{dictation.heard}</div>}
            {dictation.error && <div role="status" style={{ marginTop: 6, fontSize: 11.5, color: 'var(--text-tertiary)' }}>{dictation.error}</div>}
          </div>

          {/* ONE ROW OF CHIPS, already chosen. Wraps on a desktop; stacks on a phone, 44px each. */}
          <div data-chip-row style={isMobile
            ? { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', gap: 8 }
            : { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
            <div style={isMobile ? { gridColumn: '1 / -1', display: 'flex' } : { display: 'flex', minWidth: 0 }}>
              <AssistantChip
                fill={isMobile}
                lang={lang}
                open={menuOpen('assistant')}
                onOpenChange={setMenuOf('assistant')}
                harnesses={pickerHarnesses}
                value={harness?.id ?? ''}
                accountId={accountId}
                onChange={(id, account) => { modelPicked.current = false; setAccountId(account); setHarness(harnesses?.find(h => h.id === id) ?? null); setDirty(true) }}
                onInstall={id => setInstalling(id)}
                planLimits={planSnap.limits}
                accountName={(h, a) => accountDisplayName(planSnap.accountLabels, h, a)}
                tone={limitTone}
                now={planSnap.now}
                {...(readLastChoice()?.harnessId ? { lastId: readLastChoice()!.harnessId } : {})}
                {...(unavailable ? { notice: unavailable } : {})}
                {...(retryable ? { onRetry: retry } : {})}
                defaultModelOf={id => {
                  const h = harnesses?.find(x => x.id === id)
                  const m = h?.defaultModel
                  return m ? (modelDisplay(h.models ?? h.modelSuggestions.map(s => ({ id: s, label: s })), m)?.label ?? m) : ''
                }}
              />
            </div>
            {(q.model || q.effort) && (
              <div className="ag-composer-task-control" style={{ display: 'inline-flex', alignItems: 'center', padding: 0, minWidth: 0, maxWidth: '100%', overflow: 'hidden' }}>
                {q.model && (
                  <ModelSelect
                    variant="chip"
                    joined
                    lang={lang}
                    open={menuOpen('model')}
                    onOpenChange={setMenuOf('model')}
                    value={model}
                    onChange={v => { modelPicked.current = true; setModel(v); setDirty(true) }}
                    options={wizardHarness!.models}
                    unsetLabel={modelUnset}
                    freeText={wizardHarness!.modelFreeText === true}
                    defaultModel={defaultModels[wizardHarness!.id] ?? ''}
                    onDefaultChange={id => setDefaultModel(wizardHarness!.id, id)}
                    assistantLabel={harness!.label}
                  />
                )}
                {q.model && q.effort && <span aria-hidden style={{ color: 'var(--text-tertiary)' }}>·</span>}
                {q.effort && (
                  <EffortChip
                    joined
                    lang={lang}
                    open={menuOpen('effort')}
                    onOpenChange={setMenuOf('effort')}
                    efforts={wizardHarness!.efforts}
                    value={effort}
                    onChange={v => { setEffort(v); setDirty(true) }}
                    unsetText={effortUnset}
                  />
                )}
                <ChevronDown size={13} aria-hidden style={{ flexShrink: 0, color: 'var(--text-tertiary)', margin: '0 8px 0 -2px' }} />
              </div>
            )}
            {q.mode && (
              <div style={{ display: 'flex', minWidth: 0 }}>
                <ModeChip
                  fill={isMobile}
                  lang={lang}
                  open={menuOpen('mode')}
                  onOpenChange={setMenuOf('mode')}
                  modes={modeOptions!}
                  value={effectiveMode}
                  fromAutonomous={modeFromAutonomous && effectiveMode === 'no-questions'}
                  onChange={v => { setMode(v); setModePicked(true); setDirty(true) }}
                />
              </div>
            )}
            <div style={isMobile ? { gridColumn: '1 / -1', display: 'flex' } : { display: 'flex', minWidth: 0 }}>
              <ChipMenu
                fill={isMobile}
                open={menuOpen('folder')}
                onOpenChange={setMenuOf('folder')}
                lang={lang}
                title={creatingProject ? (pt ? 'Novo projeto' : 'New project') : (pt ? 'Pasta' : 'Folder')}
                minWidth={480}
                maxWidth={620}
                trigger={({ open, toggle }) => (
                  <ChipButton open={open} needed={!cwd} onClick={toggle} aria-label={pt ? 'Pasta' : 'Folder'} title={cwd || undefined}
                    style={{ color: cwd ? 'var(--text-primary)' : 'var(--text-tertiary)', fontWeight: cwd ? 650 : 500 }}>
                    <Folder size={14} aria-hidden style={{ flexShrink: 0, color: 'var(--text-tertiary)' }} />
                    <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}>{cwd ? (folderName(cwd) || cwd) : (pt ? 'Escolher pasta' : 'Pick a folder')}</span>
                  </ChipButton>
                )}
              >
                <div style={{ padding: 6 }}>
                  <ProjectPicker
                    lang={lang}
                    isMobile={isMobile}
                    projects={projects}
                    projectTotals={projectTotals}
                    projectIndexing={projectIndexing}
                    projectIndexProgress={projectIndexProgress}
                    projectDisks={projectDisks}
                    projectDisk={projectDisk}
                    onProjectDiskChange={setProjectDisk}
                    query={query}
                    onQueryChange={setQuery}
                    searching={searching}
                    value={cwd}
                    onChange={v => { setCwd(v); setDirty(true); setMenu(null) }}
                    {...(newProjectParent ? { newProjectParent } : {})}
                    onCreatingChange={setCreatingProject}
                  />
                </div>
              </ChipMenu>
            </div>
            {/* The delivery this session is filed under — the PRIMARY door for filing, asked before
                the session exists. A PICKER, never free text (a typo made a second delivery). */}
            <div style={isMobile ? { gridColumn: '1 / -1', display: 'flex' } : { display: 'flex', minWidth: 0 }}>
              <ChipButton plain onClick={() => setPickingTask(true)} aria-label={pt ? 'Tarefa' : 'Task'} title={task || undefined}
                style={{ color: task ? 'var(--text-primary)' : 'var(--text-tertiary)', fontWeight: task ? 650 : 500 }}>
                <ClipboardList size={14} aria-hidden style={{ flexShrink: 0, color: 'var(--text-tertiary)' }} />
                <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}>{task || (pt ? 'Sem tarefa' : 'No task')}</span>
                <ChevronDown size={13} aria-hidden style={{ flexShrink: 0, color: 'var(--text-tertiary)' }} />
              </ChipButton>
            </div>
          </div>

          {isOpencode && ocAccounts.length > 1 && (
            <Field label={pt ? 'Conta (provedor)' : 'Account (provider)'} hint={pt
              ? 'Cada provedor configurado no OpenCode é uma conta: a sessão usa a chave dele e só os modelos dele.'
              : "Each provider configured in OpenCode is an account: the session uses its key and only its models."}>
              <ModelSelect
                lang={lang}
                open={ocAccountOpen}
                onOpenChange={setOcAccountOpen}
                value={ocAccount}
                onChange={id => {
                  modelPicked.current = !!id
                  setOcAccount(id)
                  setModel(harness ? firstModelOf(harness, id, opencodeConnected) : '')
                  setDirty(true)
                }}
                ariaLabel={pt ? 'Conta (provedor)' : 'Account (provider)'}
                options={ocAccounts.map(a => ({ id: a.id, label: a.connected ? a.label : `${a.label} ${pt ? '(sem chave sua)' : '(no key of yours)'}` }))}
                unsetLabel={pt ? 'Todos os provedores' : 'All providers'}
              />
            </Field>
          )}

          {/* The hint. The field NEVER fills itself in — see `deliveryHint`: a click, exactly like
              picking it from `TaskPicker`. */}
          {hint && (
            <button
              type="button"
              onClick={() => acceptHint(hint)}
              style={{
                display: 'flex', alignItems: 'center', gap: 6, width: '100%',
                padding: '5px 8px', borderRadius: 6, textAlign: 'left', cursor: 'pointer',
                background: 'var(--bg-elevated)', border: '1px dashed var(--border-subtle)',
                fontSize: 11, color: 'var(--text-secondary)', fontFamily: 'inherit',
                minHeight: tap, boxSizing: 'border-box',
              }}
            >
              <ClipboardList size={12} style={{ color: 'var(--text-tertiary)', flexShrink: 0 }} />
              <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {pt
                  ? `Usar "${hint.title}" — ${hint.sameFolder} ${hint.sameFolder === 1 ? 'sessão desta pasta está' : 'sessões desta pasta estão'} nesta tarefa`
                  : `Use "${hint.title}" — ${hint.sameFolder} session${hint.sameFolder === 1 ? '' : 's'} in this folder ${hint.sameFolder === 1 ? 'is' : 'are'} filed here`}
              </span>
            </button>
          )}

          {effectiveMode === 'no-questions' && (
            <div role="note" data-no-questions-warning style={{
              display: 'flex', gap: 8, alignItems: 'flex-start', padding: '8px 10px', borderRadius: 8,
              border: '1px solid color-mix(in srgb, var(--accent-red) 40%, transparent)',
              background: 'color-mix(in srgb, var(--accent-red) 9%, transparent)',
              color: 'var(--text-primary)', fontSize: 12, lineHeight: 1.45,
            }}>
              <AlertTriangle size={14} style={{ flexShrink: 0, marginTop: 1, color: 'var(--accent-red)' }} />
              <span style={{ minWidth: 0 }}>
                <b>{CANONICAL_MODE_TEXT['no-questions'][lang].label}:</b> {NO_QUESTIONS_SHORT[lang]}
                {modeFromAutonomous && <span data-testid="mode-from-autonomous" style={{ color: 'var(--text-tertiary)' }}> {pt ? 'Veio do modo autônomo.' : 'Came from autonomous mode.'}</span>}
                {' '}
                <button type="button" className="ag-tap" onClick={() => { setMode('default'); setModePicked(true); setDirty(true) }}
                  style={{ border: 'none', background: 'none', padding: 0, cursor: 'pointer', fontFamily: 'inherit', fontSize: 12, fontWeight: 650, color: 'var(--anthropic-orange)', ['--ag-tap-grow' as string]: '15px' }}>
                  {pt ? 'Trocar' : 'Change'}
                </button>
              </span>
            </div>
          )}

          {/* MORE OPTIONS, closed. Only what already works lives here; the rest of the set (account,
              copy, list folder, notices, templates) arrives with its own piece — never as a dead row. */}
          {(
            <div>
              <button
                type="button"
                data-more-options
                aria-expanded={moreOpen}
                onClick={() => setMoreOpen(o => !o)}
                style={{ display: 'flex', alignItems: 'center', gap: 6, minHeight: tap, border: 'none', background: 'none', padding: 0, cursor: 'pointer', fontFamily: 'inherit', textAlign: 'left' }}
              >
                {moreOpen ? <ChevronDown size={14} style={{ color: 'var(--text-tertiary)' }} /> : <ChevronRight size={14} style={{ color: 'var(--text-tertiary)' }} />}
                <span style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--text-secondary)' }}>{pt ? 'Mais opções' : 'More options'}</span>
                <span style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>
                  · {isNative ? (pt ? 'tipo da sessão' : 'session type') : (pt ? 'tipo da sessão, modo autônomo' : 'session type, autonomous mode')}
                </span>
              </button>
              {moreOpen && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 16, marginTop: 10, padding: 12, border: '1px solid var(--border-subtle)', borderRadius: 12 }}>
                  <Field label={pt ? 'Tipo da sessão' : 'Session type'} hint={pt
                    ? 'Líder coordena e workers executam. Automático deixa o sistema decidir.'
                    : 'Leaders coordinate and workers execute. Automatic lets the system decide.'}>
                    <PillPicker
                      items={[
                        { key: '', label: pt ? 'Automático' : 'Automatic', color: 'var(--text-tertiary)' },
                        { key: 'leader', label: pt ? 'Líder' : 'Leader', color: '#a78bfa' },
                        { key: 'worker', label: 'Worker', color: '#22d3ee' },
                      ]}
                      value={sessionRole}
                      onPick={v => { setSessionRoleChoice(v as SessionRole | ''); setDirty(true) }}
                    />
                  </Field>
                  {wizardHarness && wizardHarness.id !== NATIVE_HARNESS_ID && (
                    <Field label={pt ? 'Modo autônomo' : 'Autonomous mode'} hint={awayGlobal.active
                      ? (pt ? 'O modo autônomo global já está ligado: esta sessão já nasce sem perguntas e decide sozinha.' : 'Global autonomous mode is already on: this session is born with no questions and decides on its own.')
                      : (pt ? 'Ligado, só esta sessão é autônoma: nasce sem perguntas, não pede permissão, decide e registra (ou reporta a quem a abriu). As sessões que ela abrir herdam.'
                        : 'On, only this session is autonomous: born with no questions, asks no permission, decides and records (or reports to whoever started it). Sessions it starts inherit it.')}>
                      <PillPicker
                        radioLabel={pt ? 'Modo autônomo' : 'Autonomous mode'}
                        items={[
                          { key: 'off', label: pt ? 'Desligado' : 'Off', color: 'var(--text-tertiary)' },
                          { key: 'on', label: pt ? 'Ligado — não me pergunte' : "On — don't ask me", color: 'var(--anthropic-orange)', data: { away: 'on' } },
                        ]}
                        value={awayOn ? 'on' : 'off'}
                        onPick={v => { setAwayOn(v === 'on'); setDirty(true) }}
                      />
                    </Field>
                  )}
                </div>
              )}
            </div>
          )}

          {notice && (
            <p role="status" style={{ margin: 0, fontSize: 12, lineHeight: 1.55, color: 'var(--anthropic-orange)' }}>
              {notice}
            </p>
          )}
        </div>

        <HarnessInstallDialog
          target={installing ? { id: installing, label: chatHarnesses.find(h => h.id === installing)?.label ?? harnesses?.find(h => h.id === installing)?.label ?? installing } : null}
          pt={pt}
          onClose={() => setInstalling(null)}
          onDone={() => retry()}
          onSignIn={() => closeProp()}
        />
        {pickingTask && (
          <TaskPicker
            title={boardCopy(lang).fileUnder}
            lang={lang}
            onPick={pick => {
              setTask(pick.taskTitle); setDirty(true)
              setSubtaskTarget({ taskId: pick.taskId, subtaskId: pick.subtaskId })
              setPickingTask(false)
            }}
            onClose={() => setPickingTask(false)}
          />
        )}

        <footer style={{
          display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 8, flexWrap: 'wrap',
          padding: isMobile ? '12px 16px calc(12px + env(safe-area-inset-bottom, 0px))' : '14px 20px', borderTop: '1px solid var(--border)',
        }}>
          {/* WHY IT CANNOT START, or that it can — beside the button. A disabled control with no
              sentence next to it is indistinguishable from a broken one. */}
          <span role="status" data-ready-line style={{ marginRight: 'auto', fontSize: 12, color: 'var(--text-tertiary)', ...(isMobile ? { flex: '1 0 100%' } : {}) }}>
            {blockedBecause ?? (unsetNote
              ? (pt ? 'Sem mensagem, a sessão abre e espera você.' : 'With no message, the session opens and waits for you.')
              : (pt ? 'Pronto para começar.' : 'Ready to start.'))}
          </span>
          <button
            onClick={requestClose}
            style={{ ...footerButton, border: '1px solid var(--border-subtle)', color: 'var(--text-secondary)', cursor: 'pointer', ...(isMobile ? { flex: 1, justifyContent: 'center' } : {}) }}
          >
            {pt ? 'Cancelar' : 'Cancel'}
          </button>
          {/*
            * "Start anyway" — a DELIBERATE second click, offered only while `forceable` is true (a
            * prior submit came back as the machine's own memory-budget refusal). Never automatic,
            * and cleared the moment any answer changes (see the effect on `draft` above) or the
            * dialog is reopened — the override applies to THIS exact request, never to whatever
            * gets submitted next.
            */}
          {updateOffer && (
            <button data-agx-write type="button" onClick={() => setUpdating(true)} disabled={busy}
              style={{ ...footerButton, cursor: busy ? 'default' : 'pointer', border: '1px solid var(--anthropic-orange)', color: 'var(--anthropic-orange)' }}>
              {pt ? `Atualizar o ${(HARNESS_LABELS as Record<string, string>)[updateOffer] ?? updateOffer}` : `Update ${(HARNESS_LABELS as Record<string, string>)[updateOffer] ?? updateOffer}`}
            </button>
          )}
          <HarnessInstallDialog
            target={updating && updateOffer ? { id: updateOffer, label: (HARNESS_LABELS as Record<string, string>)[updateOffer] ?? updateOffer, installed: true } : null}
            pt={pt}
            onClose={() => setUpdating(false)}
            onDone={() => { setUpdateOffer(null); setNotice(pt ? 'Atualizado. Agora é só iniciar a sessão.' : 'Updated. You can start the session now.'); retry() }}
          />
          {providerOffer && providerOffer === harness?.id && (
            <button data-agx-write type="button" data-connect-provider onClick={() => setConnecting(true)} disabled={busy}
              style={{ ...footerButton, cursor: busy ? 'default' : 'pointer', border: '1px solid var(--anthropic-orange)', color: 'var(--anthropic-orange)' }}>
              {pt ? 'Conectar provedor' : 'Connect a provider'}
            </button>
          )}
          {connecting && providerOffer && (
            <ConnectProviderFor
              harness={providerOffer}
              lang={lang}
              onClose={() => setConnecting(false)}
              onSaved={() => { setProviderOffer(null); setNotice(pt ? 'Provedor conectado. Agora é só iniciar a sessão.' : 'Provider connected. You can start the session now.') }}
            />
          )}
          {forceable && (
            <button data-agx-write data-start-anyway onClick={() => setConfirmForce(true)} disabled={busy}
              style={{ ...footerButton, cursor: busy ? 'default' : 'pointer', border: '1px solid var(--accent-red)', color: 'var(--accent-red)' }}>
              {busy ? (pt ? 'Iniciando…' : 'Starting…') : (pt ? 'Iniciar mesmo assim' : 'Start anyway')}
            </button>
          )}
          <button data-agx-write data-start-session
            onClick={() => void start()}
            disabled={!canStart}
            style={{
              ...footerButton, gap: 7, padding: '9px 16px', border: 'none',
              background: canStart ? 'var(--anthropic-orange)' : 'var(--bg-elevated)',
              color: canStart ? '#fff' : 'var(--text-tertiary)',
              cursor: canStart ? 'pointer' : 'default', fontWeight: 650,
              ...(isMobile ? { flex: 1.6, justifyContent: 'center' } : {}),
            }}
          >
            {busy ? <AgentisticsLoader size={14} /> : <Play size={13} aria-hidden />}
            {busy
              ? (pt ? 'Iniciando…' : 'Starting…')
              : (pt ? 'Iniciar sessão' : 'Start session')}
          </button>
        </footer>
      </div>
      {lightbox !== null && lightbox >= 0 && lightbox < attachmentImages.length && (
        <AttachmentLightbox paths={attachmentImages} index={lightbox} onIndexChange={setLightbox} onClose={() => setLightbox(null)} lang={lang} />
      )}
      <ConfirmModal
        open={confirmForce}
        title={pt ? 'Iniciar mesmo assim?' : 'Start anyway?'}
        message={queuedId
          ? (pt
            ? 'Esta máquina está com pouca memória e a sessão está na fila. Iniciar agora tira ela da fila e ignora a verificação de memória — a máquina pode ficar lenta ou fechar outros programas.'
            : 'This machine is low on memory and the session is queued. Starting now takes it off the queue and overrides the memory check — the machine may slow down or close other programs.')
          : (pt
            ? 'Esta máquina está com pouca memória. Iniciar agora ignora a verificação de memória — a máquina pode ficar lenta ou fechar outros programas.'
            : 'This machine is low on memory. Starting now overrides the memory check — the machine may slow down or close other programs.')}
        cancelLabel={pt ? 'Cancelar' : 'Cancel'}
        confirmLabel={pt ? 'Iniciar mesmo assim' : 'Start anyway'}
        onCancel={() => setConfirmForce(false)}
        onConfirm={() => { void forceStart() }}
        focusCancel
      />
      <ConfirmModal
        open={confirmClose}
        title={pt ? 'Fechar nova sessão?' : 'Close new session?'}
        message={pt
          ? 'Você não terminou de criar a sessão. Fechar vai descartar o que você preencheu.'
          : "You haven't finished creating the session. Closing will discard what you filled in."}
        cancelLabel={pt ? 'Continuar criando' : 'Keep creating'}
        confirmLabel={pt ? 'Descartar e fechar' : 'Discard and close'}
        onCancel={() => setConfirmClose(false)}
        write={false}
        onConfirm={() => { setConfirmClose(false); onClose() }}
        focusCancel
      />
    </div>
  )
}
