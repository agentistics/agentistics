import { harnessScopeMessage } from './runtime-profile'
import { hostWhich } from './host-which'
import { INITIAL_SESSION_LIMIT, isInitialSnapshot } from './sessions/boot-fleet'
import { sessionNotify, type ControlSession } from '@agentistics/tui/control/session-fleet'
/**
 * cli-start.ts — the logic behind the `agentop` control center.
 *
 * This module owns everything the control center DOES: what the current mode is, which services
 * are up, and what each action performs. The Ink layer (`@agentistics/tui/control`) owns only how
 * that is drawn — the two meet at `ControlHost`, implemented here, whose methods return an
 * already-localized `ActionResult` instead of printing.
 *
 * Nothing here may write to stdout while the alternate screen is live: a stray line lands in a
 * buffer Ink is repainting and corrupts the frame. There are three ways an action obeys that, and
 * which one it takes is a judgement about what the action SAYS:
 *
 *  - `captureOutput` — it prints a sentence. The prints are swallowed and the last line becomes the
 *    failure message in the status line.
 *  - `streamOutput` — its output is the point and there is nothing to ask. `docker compose up
 *    --build`, `bun run bin`: the child is spawned with BOTH pipes captured (never
 *    `inherit`, never a tty of its own) and every line it produces is published on the output
 *    channel, which the control center draws into a pane. This is what replaced leaving the screen.
 *  - `suspend` — it asks a QUESTION, so it needs the real terminal. A docker foreground start is the whole
 *    of that list: it needs the tty, and a prompt streamed into a pane is a
 *    question nobody can answer.
 *
 * Language follows `--lang en|pt`, else `preferences.lang` (shared with the web), else English;
 * the in-app toggle persists to that same preference.
 *
 * Non-interactive stdin (a pipe or a systemd unit) never opens the control center and behaves like
 * `agentop server`. runStart() returns a numeric exit code or the sentinel 'foreground' (cli.ts
 * then starts the in-process server and does not exit).
 */

import { adoptUserBinOnPath } from './sessions/user-path'
import { loadNativeFleet, runNativeVerb, isNativeSessionId } from './sessions/native-fleet'
import { spawn } from 'node:child_process'
import { rekeyMutedSession } from './sessions/session-notify-web'
import { rekeyFolderMember } from './sessions/cli-folder'
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, writeSync } from 'node:fs'
import { basename, dirname, join, resolve as resolvePath } from 'node:path'
import type { CodeHostPort } from '@agentistics/engine-api'
import type { CodeLaunch } from '@agentistics/tui/control/code-types'
import type { CodeStartLaunch } from './code-launch'
import { homedir, platform } from 'node:os'
import { accountHome } from './account-home'
import {
  followFleet, HARNESS_ORDER, promptOriginField, promptOriginOf, repoShortName, sendNowDelivered,
  type ConversationLinkReason, type HarnessId, type KillEndReason,
  CANONICAL_MODES, type CanonicalMode, CANONICAL_MODE_TEXT, canonicalOfTuiMode,
  hasRolePrefix, withAgentisticsRequest,
} from '@agentistics/core'
import type {
  ActionResult,
  ActionTarget,
  AttachTicket,
  BackupLayer,
  BackupScheduleId,
  BootState,
  ControlBackupConfig,
  ControlBackupHarness,
  ControlBackupStatus,
  ControlHost,
  ControlService,
  ControlSessions,
  TranscriptSearch,
  ControlStatus,
  LogSource,
  RestartOption,
  RuntimeId,
  ServiceId,
  ServiceRef,
  ServiceRuntimeState,
  ServiceState,
  SessionHarnessOption,
  SessionViewPrefs,
  SpawnSessionRequest,
  SpawnSessionResult,
  AccountRefusalCode,
  ProjectOption,
  ProjectSearchResult,
  ResumeSessionRequest,
  SwitchAccountRequest,
  StartOption,
  BootOption,
  TabId,
  StartRequest,
  RestoreCandidate,
} from '@agentistics/tui/control'
import { DEFAULT_SESSION_VIEW, TAB_ORDER } from '@agentistics/tui/control'
import { AGENTISTICS_DATA_DIR, PORT, WEB_PORT, serverLockFile } from './config'
import { probeInstanceLock } from './single-instance'
import {
  readPreferences, writePreferences, resolveArchiveMode, type ArchiveMode,
  clampSessionPollMs, sessionPollMsOrDefault, SESSION_POLL_DEFAULT_MS,
} from './preferences'
import {
  performBackup, readBackupPrefs, layerSizesNow,
  writeBackupLayers, writeBackupScheduleLayers, writeBackupSchedule,
} from './cli-backup'
import { readGithubSection } from './backup-routes'
import { omittedSecrets } from './backup/backup-plan'
import { formatBytes, layerTotal, retainedTotal } from './backup/backup-size'
import { lastBackup, lastPerHarness, lastBackupRun, loadBackupHistory } from './backup/backup-store'
import { scheduleStatus } from './backup/schedule'
import { loadConsolidated } from './consolidate'
import { fleetBaseline, resetBaselineCache } from './sessions/fleet-baseline'
import { onOutputLine, publishLines, streamCommand } from './cli-stream'
import {
  composeRebuildCommands,
  rebuildFlags,
  type RebuildFlags,
} from './rebuild-flags'
// The pure line decoder, by its own subpath: `@agentistics/tui/control` pulls in Ink and React, and
// this module is loaded by every `agentop` subcommand.
import { createLineDecoder } from '@agentistics/tui/control/stream'
import { ensureArchiveModeChosen } from './cli-setup'
import {
  disableAutostart,
  enableAutostart,
  serviceCommandFor,
  unitName,
  type AutostartMode,
} from './autostart'
import { confirm } from './cli-ui'
import { compareVersions, CURRENT_VERSION, getVersionInfo } from './version'
import { budgetFromEnv, decideSelfGuard, exeWasReplaced, parseProcStatusMemory, planRestartArgv, selfGuardMessage, type SelfSample } from './self-guard'
import { mkdir, readlink, readFile as readFileText } from 'node:fs/promises'
import { execInPlace } from './exec-in-place'
import { cliStrings, type CliLang, type CliStrings } from './cli-i18n'
import { awaitReplacement, type RestartVerdict, type ServingObservation } from './service-manager'
import { resolveLang } from './cli-lang'
import { scanProcesses, type HarnessProcess } from './live-sessions'
import { resolveBackend } from './sessions'
import { forkLaunch, inheritedIdentity, inheritedLaunch } from './sessions/reopen-inherit'
import { recordChipMode } from './sessions/chip-mode-record'
import { recordSwitchedModel, withEffectiveModel } from './sessions/model-record'
import { modelCommandOf } from './sessions/effective-model'
import { SessionNotice, sessionActionError } from './sessions/action-error'
import { SPAWN_SPECS, planSpawn, tuiStartModes } from './sessions/spawn-spec'
import { spawnCapabilities } from './sessions/codex-capabilities'
import { readHarnessVersion } from './sessions/harness-version'
import { answerStructured, ownerStructuredIntent, reopenOrigin, spawnOriginOf, structuredIntentOf } from './sessions/structured-route'
import { agentisticsMcpLaunch } from './mcp-launch'
import { applyAccountToPlan } from './sessions/account-plan'
import { ensureClaudeProjectTrusted } from './sessions/claude-trust'
import { prependContext } from './sessions/agentistics-context'
import { deliverWithQueued } from './sessions/notice-queue'
const noticeStore = { rows: () => readRegistry(), drop: (qids: ReadonlySet<string>) => dropSessionNotices(qids) }
import { rootIfLeader } from './sessions/team-links'
import { buildSpawnContext, pendingContextFor, parentLinkOf, resolveContextAway, resolveContextBrowser, resolveContextParent, resolveContextRole, resolveContextTask, resolveAutonomousMode, resolveSpawnAwayFor, withOwnerRequests, withCustodyQueue, withPassagem, writeContextFile } from './sessions/spawn-context'
import { applyRoleTitle, ensureSpawnRole, markRoleDelivered, rekeyStoredRole, spawnRoleOriginFor, storedRoleFor } from './sessions/session-roles'
import { availableHarnesses } from './sessions/harness-available'
import { spawnDeath } from './sessions/spawn-check'
import { provisionMark, provisionNote } from './sessions/provision-trace'
import { bornConversationLink } from './sessions/born-link'
import { recordRewind } from './sessions/rewind-pending'
import { codexStartupFailure, execFailed, settleWindowMs } from './sessions/spawn-outcome'
import { noteFreshSpawn } from './sessions/harness-spawnable'
import { planTakeover } from './sessions/takeover'
import { findProjects } from './sessions/project-source'
import { candidatePath } from './sessions/project-search'
import { forgetRepoFacts, recordedRepo, repoFacts } from './sessions/repo-facts'
import { createSpawnQueue, registerSpawnQueue } from './sessions/spawn-queue'
import { markFleetPhase, timeFleetPhase } from './sessions/fleet-profile'
// The `SessionView` -> `ControlSession` mapping, extracted so `agentop session ls` draws the same
// rows from the same decision rather than mapping the fleet a second time.
import { toControlSession } from './sessions/control-session'
import { planTaskReopen, taskReopenSucceeded, type TaskReopenPlan } from './sessions/task-reopen'
import { attemptReopenRow } from './sessions/reopen-attempt'
// THE GATE — see spawn-admission.ts's header. `spawnManaged` is the one server-side choke point
// every start/resume/reopen path in this file funnels through, so it is the one place this is read.
import {
  admitSpawn, admissionMessage, admissionOverrideNote, admissionRefusalBody, type AdmissionRefusal,
} from './sessions/spawn-admission'
import { approvalFor, choiceKey, fieldIsOpen, isFreeTextOption, markerReadOptions } from './sessions/approval-spec'
// Carrying a rename through to the harness. Shared with `agentop session rename` — one gesture, one
// implementation, for the reason `task-reopen.ts` exists.
import { isRenameNoop, renameInHarness, renameMessage, renameOutcomeRecord } from './sessions/rename'
import { formMoved, needsChoice, parseDialogOptions, readDialog } from './sessions/dialog-choice'
import { answerFollowUp } from './sessions/answer-followup'
import { liveTranscriptDeps, runTranscriptSearch } from './sessions/transcript-run'
import { rulesFor } from './sessions/attention-rules'
import { dialogOnScreen } from './sessions/attention'
import { classifySendFailure, promptIsBlocked } from './sessions/prompt-guard'
import { planCrashGroup, planFellOffer } from './sessions/crash-group'
import { selectFell } from './sessions/fell-selection'
import {
  broadcastReport, needsReopenConfirmation, planBroadcast, type BroadcastOutcome,
} from './sessions/broadcast-plan'
import { sessionRunning } from '@agentistics/tui/control/session-dimensions'
import { controlStrings } from '@agentistics/tui/control/i18n'
import { loadHarnessSessions } from './sessions/harness-sessions'
import {
  collisionKey, managedProcessLogPath, readManagedConversation, readProcessConversation, readSpawnWindowConversation, resolveProcessLog, type ProcessTranscriptFile,
} from './sessions/process-conversation'
import { holderCollisions } from './sessions/process-transcript'
import { harnessBlockedNotice } from './sessions/harness-notice'
import { onTranscriptActivity } from './sessions/transcript-activity'
import { extraServers, isServerCommand } from './idle-servers'
import { planTaskDelete, taskDeleteIsNoop } from './sessions/task-delete'
import { readSpawnBudget } from './sessions/memory-probe'
// The lock on the door: one conversation, one live session. See `conversation-claim.ts` for the
// measurement that made it necessary, and `live-claims.ts` for the evidence it is allowed to use.
import { conversationHeldBy, staleSelfHolder } from './sessions/conversation-claim'
import { withConversationResumeLock as withResumeLock } from './sessions/conversation-resume-lock'
import { liveConversationHolders } from './sessions/live-claims'
import type { ManagedSession, SessionBackend, SpawnPlanError } from './sessions/types'
import { structuredOnlyNotice } from './sessions/spawn-error'
import {
  addSession, adoptSessionRecords, newSessionId, linkConversationVerified, patchSession, patchSessions, readRegistry, dropSessionNotices, removeSession, retireFallenSessions, killAndRetireSession, HoldError, touchSessions,
} from './sessions/registry'
import {
  createSessionsPoller, linkProcessConversation, sampleProcessLinks, SESSION_POLL_MS, type SessionsPoller,
  type SessionSnapshot,
} from './sessions/sessions-host'
import { createSessionHub, setProcessSessionHub, withoutExternalRows, type SessionHub } from './sessions/session-hub'
import { CAPS } from './exposure'
import { hostAdapterState, hostTailState, onAdapterStateChange } from './sessions/adapter-state-host'
import { HARNESS_PROCESS_TRANSCRIPTS } from './sessions/harness-session-file'
import { inlineSteps, readInlineSelected } from './sessions/inline-select'
import { cycleToMode, modeOf, modeSpecFor } from './sessions/mode-spec'
import { isServerProcess, readServerSnapshot } from './sessions/shared-snapshot'
import { conversationForProcess, forgetConversations, loadConversations } from './sessions/conversations'
import { exactLinksOnDisk } from './sessions/reopen-link'
import { reopenTargetFor } from './sessions/reopen-target'

export type StartResult = number | 'foreground'

/**
 * How much of the pane to re-read before writing into a session.
 *
 * The same depth the poller captures with, and for the same reason: the approval rules are matched
 * against a frame, and matching them against a shallower one would make a dialog that scrolled its
 * footer just off the top read as no dialog at all — which on this path means typing a sentence into
 * an open menu.
 */
const SEND_CAPTURE_LINES = 60
/**
 * How long to let a pane react to a typed digit before reading it back.
 *
 * The same figure `backend-tmux.ts` uses between its own keystrokes (`SUBMIT_SETTLE_MS`), doubled:
 * this read has to be right rather than quick, and reading a frame mid-repaint is how a dialog that
 * did move gets reported as stuck.
 */
const ANSWER_SETTLE_MS = 240

/**
 * LEAVE an open free-text field before pressing anything into a form. On claude's multi-select the
 * write-your-own box keeps its field open while the cursor sits on it, so the next digit was TYPED
 * into it (`Purple22`) and `Right` moved the caret instead of the form — the card claimed the step
 * and the dialog stayed (live QA 2026-10-24). One `Up` moves off it and keeps the typed text ticked
 * (claude 2.1.309, driven 2026-10-24). Returns the frame after, or null when the field is still
 * open (then nothing more is pressed).
 */
export async function leaveField(backend: Pick<SessionBackend, 'sendKey' | 'capture'>, id: string, harness: HarnessId, frame: string[]): Promise<string[] | null> {
  if (fieldIsOpen(harness, frame) !== true) return frame
  const up = approvalFor(harness)?.move?.up
  if (!up || !await backend.sendKey(id, up)) return null
  await new Promise(r => setTimeout(r, ANSWER_SETTLE_MS))
  const after = await backend.capture(id, SEND_CAPTURE_LINES).catch(() => [] as string[])
  return fieldIsOpen(harness, after) === true ? null : after
}

/** How long a step key may take to redraw the form before the step is reported as stuck. */
const STEP_SETTLE_MS = 1200


// ANSI, for the output this module still writes to the REAL terminal: the suspended commands,
// the foreground handover and the non-interactive `agentop restart --all`.
const ESC = '\x1b'
const R = `${ESC}[0m`
const D = `${ESC}[2m`
const CY = `${ESC}[96m`
const GR = `${ESC}[92m`
const YE = `${ESC}[33m`

const MACHINE_IMAGE = 'agentistics-machine' // docker/machine.yml: image
const MACHINE_FILTER = `ancestor=${MACHINE_IMAGE}`

/** Inside the container the app always listens on 47291 (docker/machine.yml pins `PORT`). */
const CONTAINER_APP_PORT = '47291/tcp'

const SERVER_LOG = join(homedir(), '.agentistics', 'agentop-server.log')

// shell helpers
async function sh(cmd: string[]): Promise<{ code: number; out: string }> {
  try {
    const p = Bun.spawn(cmd, { stdout: 'pipe', stderr: 'ignore' })
    const out = await new Response(p.stdout).text()
    return { code: await p.exited, out: out.trim() }
  } catch {
    return { code: 127, out: '' }
  }
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

// language
// resolveLang lives in cli-lang.ts so `agentop tui` resolves the language identically.

// state + detection
/** The preferences the cockpit reads, in the shape it wants them. */
async function loadState(): Promise<{ mouse: boolean; sessionPollMs: number }> {
  try {
    const prefs = await readPreferences()
    // Mouse ON unless the preference says otherwise — the default the control center assumes, and
    // the one an unreadable preferences file falls back to below. It is the reachable-by-default
    // half of the setting; `m` in the app is how it is turned off, and it is written back here.
    return { mouse: prefs.mouse !== false, sessionPollMs: sessionPollMsOrDefault(prefs) }
  } catch {
    return { mouse: true, sessionPollMs: SESSION_POLL_DEFAULT_MS }
  }
}

/**
 * Which runtimes are up, by runtime id.
 *
 * A RUNTIME, not a service: `local` and `machine` are two ways of running the ONE logical service
 * the user calls "agentistics", and the whole point of the logical model is that this map is the
 * host's business and never reaches the screen as three rows.
 */
type RuntimeUp = Record<RuntimeId, boolean>

/**
 * The runtimes each target names, most-preferred first.
 *
 * One total record rather than a lookup with a fallback, so the compiler is the thing that notices
 * a new runtime or a new service — and so a logical target and a runtime target resolve through
 * exactly the same table.
 */
export const TARGET_RUNTIMES: Record<ServiceRef, readonly RuntimeId[]> = {
  agentistics: ['local', 'machine'],
  local: ['local'],
  machine: ['machine'],
}

/** Canonical order, used wherever a set of runtimes has to be listed or acted on in sequence. */
export const RUNTIME_ORDER: readonly RuntimeId[] = ['local', 'machine']

/**
 * The runtimes an action target names, restricted to the ones actually RUNNING.
 *
 * This is where a logical target becomes something to act on: `stop('agentistics')` means "stop
 * whichever way it happens to be running", which is one runtime normally and two in the conflict
 * case — and nothing at all when it is already down, which the caller reports rather than
 * pretending it stopped something.
 */
export function targetRuntimes(target: ActionTarget, up: readonly RuntimeId[]): RuntimeId[] {
  const named = target === 'all' ? RUNTIME_ORDER : TARGET_RUNTIMES[target]
  return named.filter(id => up.includes(id))
}

/**
 * The runtime whose log a source names.
 *
 * A logical source reads whichever runtime is up; with none up it falls back to the service's
 * primary runtime, because the most useful log of a server that is NOT running is the file the last
 * one left behind. A runtime source resolves to itself, which is what the full-screen Logs screen's
 * selector needs in order to read a container the cockpit does not have selected.
 */
export function logRuntime(source: LogSource, up: readonly RuntimeId[]): RuntimeId {
  const candidates = TARGET_RUNTIMES[source]
  return candidates.find(id => up.includes(id)) ?? candidates[0]!
}

/**
 * A logical service's state, from the states of its runtimes.
 *
 * `up` if any runtime is up. Otherwise `unknown` if an AVAILABLE runtime could not be probed — the
 * old "never assume down" rule, scoped so it cannot spread: a container runtime on a box without
 * docker is not undetectable, it is impossible, so it must not make the whole service read as
 * unknown on every machine that has no docker installed. Only when every runtime that could be
 * running is confidently down is the service down.
 */
export function aggregateState(
  runtimes: readonly Pick<ServiceRuntimeState, 'state' | 'available' | 'reason'>[],
): { state: ServiceState; reason?: string } {
  if (runtimes.some(r => r.state === 'up')) return { state: 'up' }
  const blind = runtimes.find(r => r.available && r.state === 'unknown')
  return blind ? { state: 'unknown', reason: blind.reason } : { state: 'down' }
}

/**
 * Facts `startOptionsFor` needs beyond the runtime id and the strings — everything a caller can
 * only learn by asking this box, never by looking at the runtime's name.
 */
export interface StartFacts {}

/**
 * The starts a single runtime offers.
 *
 * Each option carries what must happen AROUND it — the port it contends for, whether the archive
 * consent applies, whether it is worth bringing back on boot. Those are facts about this box and
 * this product, so they are stated here with the option rather than re-derived from the runtime id
 * by the screen drawing it: a UI that knows `local` is the runtime with a port is a UI holding a
 * piece of the model.
 *
 * `offersBoot` is never set on a foreground option, for any runtime: a foreground process holds
 * the terminal (or, for Docker, blocks it under `suspend` until Ctrl-C), so "start it at boot" is
 * not a thing it can be — that question only makes sense for something that is going to keep
 * running after this command returns.
 */
export function startOptionsFor(runtime: RuntimeId, s: CliStrings, facts: StartFacts = {}): StartOption[] {
  switch (runtime) {
    case 'local':
      return [
        {
          runtime: 'local', how: 'fg', label: s.optForeground, hint: s.optForegroundHint,
          // The foreground path hands the terminal back to `runStart()`, which clears the port and
          // asks the gate itself; the flags describe the start either way.
          blockedBy: 'local', asksArchive: true,
        },
        {
          runtime: 'local', how: 'bg', label: s.optBackground, hint: s.optBackgroundHint,
          blockedBy: 'local', asksArchive: true, offersBoot: true,
        },
      ]
    case 'machine':
      return [
        {
          // Foreground here means genuinely attached — `docker compose up --build` without `-d`,
          // run under `suspend()`: it needs the real tty because
          // Ctrl-C is how you stop it, not because it asks a question. No `offersBoot`: it never
          // returns until you interrupt it. No `asksArchive` either — a container start never has
          // (see the field's own doc): the gate belongs to the process writing to ~/.agentistics,
          // which here is the containerized server, not this CLI.
          runtime: 'machine', how: 'fg', label: s.optDockerForeground, hint: s.optDockerForegroundHint,
          blockedBy: 'local',
        },
        {
          runtime: 'machine', how: 'bg', label: s.optDockerBackground, hint: s.optDockerBackgroundHint,
          blockedBy: 'local',
          // Honoured by the systemd `agentop-machine` unit (`docker compose … up -d`) — a genuinely
          // separate mechanism from the native `agentop-server` unit `local` uses, so `enableBoot`
          // is told which runtime asked (see `ControlHost.enableBoot`).
          offersBoot: true,
        },
      ]
  }
}

/**
 * Which runtimes this box could REBUILD, keyed by runtime.
 *
 * Absent or false means the pieces are not here — no repo checkout for `bun run bin`, no compose
 * file for the machine image — and the option is then not offered at all. A rebuild that could not
 * work is worse than a missing one: it is a verb that fails on principle, and the user pressed it
 * because the screen said they could.
 */
export type RebuildAbility = Partial<Record<RuntimeId, boolean>>

/**
 * The restarts a RUNNING service offers: the plain bounce, plus a rebuild per runtime that can.
 *
 * PURE, and the mirror of `startOptionsFor` — including the reason it is here rather than in the
 * screen: what a rebuild MEANS is per runtime (recompile the binary, rebuild the image, go through
 * a container image) and whether it can happen at all is a fact about this box.
 *
 * In a CONFLICT each copy is rebuilt on its own, exactly as it is stopped on its own: "rebuild it"
 * has no single meaning while the same program is running twice, and rebuilding both would leave
 * the conflict standing.
 */
function restartOptionsFor(
  id: ServiceId,
  up: readonly ServiceRuntimeState[],
  s: CliStrings,
  can: RebuildAbility,
): RestartOption[] {
  const out: RestartOption[] = [
    { target: id, rebuild: false, label: s.optRestart, hint: s.optRestartHint },
  ]
  const named = up.length > 1
  for (const runtime of up) {
    if (!can[runtime.id]) continue
    out.push({
      target: named ? runtime.id : id,
      rebuild: true,
      label: named ? s.optRebuildRuntime(runtime.kind) : s.optRebuild,
      hint: runtime.kind === 'native' ? s.optRebuildNativeHint : s.optRebuildDockerHint,
    })
  }
  return out
}

/**
 * One way a service can be registered to come back, as this box currently finds it.
 *
 * A mechanism is a systemd USER UNIT, and `agentistics` has two of them — `agentop-server` runs the
 * binary, `agentop-machine` runs `docker compose … up -d` — which is exactly why the boot switch
 * cannot be one flag on the service: turning "boot" off for a machine that registered the container
 * would have removed the native unit and left the container coming back.
 */
export interface BootMechanism {
  /** The full unit name, e.g. `agentop-machine.service`. NAMED in every sentence it produces. */
  unit: string
  /** Which runtime it brings back, handed straight back to `enableBoot`/`disableBoot`. */
  runtime?: RuntimeId
  /** The word that distinguishes it on a verb (`native`, `docker`), or '' when there is only one. */
  mech: string
  /** Registered right now. The ONLY thing that decides whether the verb is "on" or "off". */
  on: boolean
  /**
   * Whether the unit could be WRITTEN here — its `ExecStart` needs a file that only a repo checkout
   * has (`docker/machine.yml`). False means no enable verb is offered, rather
   * than one that writes a unit systemd would then restart every five seconds forever.
   */
  installable: boolean
}

/**
 * The boot verbs a service offers — PURE, one per mechanism, and never both positions of the same
 * switch.
 *
 * `supported` is the platform answer and it is all-or-nothing: `enableAutostart` writes a systemd
 * user unit and macOS/Windows are not wired up at all, so there the list is EMPTY. That is the same
 * absence-is-absence rule `ControlService.boot` follows — a verb that refuses on principle is worse
 * than a missing one, and the detail pane is already silent about boot on those platforms.
 */
export function bootOptionsFor(
  mechs: readonly BootMechanism[],
  s: CliStrings,
  supported: boolean,
  /** The service's own name, for the sentence asked right after a stop. */
  serviceLabel = '',
): BootOption[] {
  if (!supported) return []
  const out: BootOption[] = []
  for (const m of mechs) {
    if (m.on) {
      out.push({
        runtime: m.runtime,
        enable: false,
        label: s.optBootOff(m.mech),
        hint: s.optBootOffHint,
        confirm: s.bootConfirmOff(m.unit),
        confirmAfterStop: s.bootAfterStop(serviceLabel, m.unit),
      })
      continue
    }
    if (!m.installable) continue
    out.push({
      runtime: m.runtime,
      enable: true,
      label: s.optBootOn(m.mech),
      hint: s.optBootOnHint,
      confirm: s.bootConfirmOn(m.unit),
    })
  }
  return out
}

/**
 * Which autostart MODE a boot verb on this service means — PURE, and shared by both halves of the
 * switch so `enableBoot` and `disableBoot` can never resolve the same press differently.
 *
 * `agentistics` boots as the native server by default: the verb offered while nothing is running
 * has always meant that. `runtime: 'machine'` is the ONE case that means something else — the
 * container's unit runs `docker compose … up -d`, so writing (or removing) a native unit there
 * would act on a mechanism that does not match what the user pointed at.
 */
export function bootModeFor(_service: ServiceId, runtime?: RuntimeId): AutostartMode {
  return runtime === 'machine' ? 'machine' : 'server'
}

/**
 * One logical service, assembled from the runtimes it could be running under.
 *
 * PURE — states and strings in, the value the screen draws out — because every judgement worth
 * getting right is in here: that a running service offers NO start (which is the whole answer to
 * "it offered to start a docker copy while one was already running"), that a service with two
 * runtimes up says so instead of showing one of them, and that a stopped service still gets a row
 * with the starts this box can actually perform.
 */
export function buildService(
  id: ServiceId,
  label: string,
  runtimes: ServiceRuntimeState[],
  s: CliStrings,
  /**
   * What only a probe of this box can answer. Optional and absent by default, so a caller that
   * cannot ask — or a platform with no user systemd — produces a service that says nothing about
   * boot rather than one that says "no", and offers no rebuild rather than one that cannot work.
   */
  facts: {
    boot?: BootState
    /** The unit `boot` is describing. Carried so the pane can NAME what brings the service back. */
    bootUnit?: string
    /** Every registration this box can change. Empty on a platform with no user systemd. */
    bootOptions?: BootOption[]
    rebuild?: RebuildAbility
    /** Pids of extra copies of this service that hold no port — see `idle-servers.ts`. */
    idlePids?: number[]
  } = {},
): ControlService {
  const up = runtimes.filter(r => r.state === 'up')
  const { state, reason } = aggregateState(runtimes)
  return {
    id,
    label,
    state,
    runtimes,
    running: up.map(r => r.id),
    active: up[0],
    boot: facts.boot,
    // Only ever beside a state: a unit name under no state would be a fact about a question nobody
    // could answer.
    bootUnit: facts.boot ? facts.bootUnit : undefined,
    bootOptions: facts.bootOptions ?? [],
    // Named, not merely coloured, and never reduced to whichever copy we happened to find first.
    conflict: up.length > 1 ? s.svcConflict(up.map(r => r.kind)) : undefined,
    // Two processes of the ONE runtime — invisible to every runtime probe, because they all ask
    // which pid holds the port. See `idle-servers.ts` for the seventy-minute incident.
    idle: facts.idlePids?.length ? s.svcIdleServer(facts.idlePids) : undefined,
    idleStopLabel: facts.idlePids?.length ? s.actStopIdle : undefined,
    reason,
    // The single most important line in the model: while anything is up there is nothing to start.
    startOptions: up.length > 0
      ? []
      : runtimes.filter(r => r.available).flatMap(r => startOptionsFor(r.id, s)),
    // …and its mirror: nothing to restart until something is running.
    restartOptions: up.length > 0 ? restartOptionsFor(id, up, s, facts.rebuild ?? {}) : [],
    stopOptions: up.length > 1
      ? up.map(r => ({ runtime: r.id, label: s.stopRuntime(r.kind) }))
      : [],
  }
}

/**
 * `systemctl --user is-enabled` answers, mapped onto the three things the screen can say.
 *
 * PURE, and deliberately exhaustive on the KNOWN answers only: anything systemd does not recognise
 * — `not-found`, an empty line, an error it printed to stderr, a version that invents a new word —
 * comes back `undefined`, which the detail pane renders as no boot row at all. The one answer this
 * function may never invent is "off", because a user who reads that installs a boot unit they
 * already have.
 */
export function parseBootState(out: string): BootState | undefined {
  const word = out.trim().split('\n')[0]?.trim() ?? ''
  // `linked`/`enabled-runtime` are enabled by another name; `alias` follows its target, so it is
  // only ever reported for a unit that IS installed.
  if (word === 'enabled' || word === 'enabled-runtime' || word === 'linked' || word === 'linked-runtime') return 'on'
  if (word === 'disabled' || word === 'masked' || word === 'masked-runtime') return 'off'
  return undefined
}

/**
 * Does this AUTOSTART MODE come back after a reboot?
 *
 * Only Linux can be asked: `enableAutostart` writes a systemd USER unit, and macOS (launchd) and
 * Windows are not wired up at all — so on those platforms the honest answer is silence, which costs
 * one `platform()` check rather than a subprocess that would fail anyway.
 *
 * Named by MODE rather than by service: `agentistics` now has TWO distinct boot mechanisms
 * (`agentop-server` for the native runtime, `agentop-machine` for the Docker one), and a single
 * `service`-keyed probe could only ever answer for one of them — the same reason `enableBoot` now
 * needs to know which runtime asked.
 */
async function bootState(mode: AutostartMode): Promise<BootState | undefined> {
  if (platform() !== 'linux') return undefined
  const r = await sh(['systemctl', '--user', 'is-enabled', `agentop-${mode}`])
  // systemctl prints the state to stdout even when it exits non-zero, so the code is not the
  // signal — the word is. A missing binary answers 127 with nothing, which parses to `undefined`.
  return parseBootState(r.out)
}

async function isServerRunning(): Promise<boolean> {
  try {
    const res = await fetch(`http://localhost:${PORT}/api/health`, { signal: AbortSignal.timeout(600) })
    return res.ok
  } catch {
    return false
  }
}

async function dockerIds(filter: string): Promise<string[]> {
  const r = await sh(['docker', 'ps', '-q', '-f', filter])
  return r.out.split(/\s+/).filter(Boolean)
}

async function detectRuntimes(): Promise<RuntimeUp> {
  const [local, machine] = await Promise.all([
    isServerRunning(),
    dockerIds(MACHINE_FILTER).then((i) => i.length > 0),
  ])
  return { local, machine }
}

/** The running runtimes, in canonical order — the input every target resolution needs. */
async function runningRuntimes(): Promise<RuntimeId[]> {
  const up = await detectRuntimes()
  return RUNTIME_ORDER.filter(id => up[id])
}

/** Is exactly this runtime up? Used where probing all three would be wasted work. */
async function isRuntimeUp(id: RuntimeId): Promise<boolean> {
  if (id === 'local') return isServerRunning()
  return (await dockerIds(MACHINE_FILTER)).length > 0
}

/**
 * A container's state, distinguishing "not running" from "we could not tell" from "impossible here".
 *
 * Reporting `down` when docker's daemon is unreachable would be a lie the user then acts on —
 * starting a container that is already up, or believing one stopped. `sh` answers 127 when the binary
 * cannot be spawned at all and a non-zero code when docker itself refused, and those two are NOT
 * the same fact: with no docker installed there is no container to be uncertain about, so the
 * runtime is reported unavailable and stops colouring its service's state (and stops being offered
 * as a start that could not possibly work). With docker present but silent we still know nothing.
 */
async function dockerState(
  filter: string,
  s: CliStrings,
): Promise<{ state: ServiceState; reason?: string; available: boolean }> {
  const r = await sh(['docker', 'ps', '-q', '-f', filter])
  if (r.code === 127) return { state: 'unknown', reason: s.dockerMissing, available: false }
  if (r.code !== 0) return { state: 'unknown', reason: s.dockerUnreachable, available: true }
  return { state: r.out.split(/\s+/).filter(Boolean).length > 0 ? 'up' : 'down', available: true }
}

// stopping

/** Parse `lsof -ti` output into a pid list, dropping blanks and the caller's OWN
 *  pid. The health check (`isServerRunning` → fetch to PORT) leaves a keep-alive
 *  client socket open, so `lsof -ti tcp:PORT` returns the CLI's own pid alongside
 *  the server's — killing the raw list SIGTERM'd the CLI itself before it could
 *  restart the server. */
export function pidsToKill(lsofOut: string, selfPid: number): string[] {
  const self = String(selfPid)
  return lsofOut.split(/\s+/).filter(Boolean).filter((pid) => pid !== self)
}

/**
 * The pids listening on the api port, which is what "the local server" means here.
 *
 * One mechanism, two readers: the stop path kills this list and the control center's detail pane
 * names its first entry. A second way of finding the server would eventually disagree with this
 * one, and then the screen would offer to stop a process it is not showing.
 */
async function listeningServerPids(): Promise<string[]> {
  // `-sTCP:LISTEN` targets only the listening server, never a client connection
  // (e.g. our own health-check socket); pidsToKill drops our pid as a safety net.
  const lsof = await sh(['lsof', '-ti', `tcp:${PORT}`, '-sTCP:LISTEN'])
  return pidsToKill(lsof.out, process.pid)
}

/**
 * Elapsed-seconds output from `ps`, in either spelling it comes in.
 *
 * `-o etimes=` prints whole seconds and is a GNU/procps extension; BSD `ps` (macOS) only knows
 * `-o etime=`, which prints `[[DD-]HH:]MM:SS`. Anything else — an error line, an empty answer from
 * a pid that has just exited — is `undefined`, so the caller reports no uptime instead of a zero.
 */
export function parseElapsedSeconds(out: string): number | undefined {
  const text = out.trim()
  if (/^\d+$/.test(text)) return Number(text)
  const m = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/.exec(text)
  if (!m) return undefined
  const secs = Number(m[1] ?? 0) * 86400 + Number(m[2] ?? 0) * 3600 + Number(m[3] ?? 0) * 60 + Number(m[4] ?? 0)
  return Number.isFinite(secs) ? secs : undefined
}

/** When a native process started, as epoch ms, or `undefined` when the OS would not say. */
async function processStartedAt(pid: number): Promise<number | undefined> {
  const primary = await sh(['ps', '-o', 'etimes=', '-p', String(pid)])
  let secs = primary.code === 0 ? parseElapsedSeconds(primary.out) : undefined
  if (secs === undefined) {
    const fallback = await sh(['ps', '-o', 'etime=', '-p', String(pid)])
    secs = fallback.code === 0 ? parseElapsedSeconds(fallback.out) : undefined
  }
  // Derived from an elapsed time rather than read directly, so it is accurate to the second — which
  // is a thousand times finer than the coarsest unit any uptime is ever rendered in.
  return secs === undefined ? undefined : Date.now() - secs * 1000
}

/** What `docker inspect` can tell us about a running container, each part independently absent. */
export interface ContainerFacts {
  pid?: number
  startedAt?: number
  /** Host port the container's 47291 is published as; absent under host networking. */
  hostPort?: number
}

/**
 * The one-line inspect template, and its parser.
 *
 * `range` over the port map rather than indexing into it: a template that indexes a key which does
 * not exist FAILS the whole command, and the machine container runs on host networking, so asking
 * for its published port that way would cost us its pid and start time as well.
 */
const INSPECT_FORMAT =
  '{{.State.Pid}}|{{.State.StartedAt}}|{{range $p, $c := .NetworkSettings.Ports}}{{range $c}}{{$p}}={{.HostPort}} {{end}}{{end}}'

export function parseContainerFacts(out: string, containerPort: string = CONTAINER_APP_PORT): ContainerFacts {
  const [rawPid = '', rawStarted = '', rawPorts = ''] = out.trim().split('|')
  const pid = Number(rawPid.trim())
  // A container that is not running inspects as pid 0 and as the zero time `0001-01-01T00:00:00Z`
  // — both are real values that are not facts, so they are filtered rather than rendered.
  const started = Date.parse(rawStarted.trim())
  const mapping = rawPorts.trim().split(/\s+/).find(p => p.startsWith(`${containerPort}=`))
  const hostPort = mapping ? Number(mapping.slice(containerPort.length + 1)) : Number.NaN
  return {
    pid: Number.isInteger(pid) && pid > 0 ? pid : undefined,
    startedAt: Number.isFinite(started) && started > 0 ? started : undefined,
    hostPort: Number.isInteger(hostPort) && hostPort > 0 ? hostPort : undefined,
  }
}

/** Inspect the first container matching `filter`. Every failure path yields an empty answer. */
async function containerFacts(filter: string): Promise<ContainerFacts> {
  const ids = await dockerIds(filter)
  const id = ids[0]
  if (!id) return {}
  const r = await sh(['docker', 'inspect', '-f', INSPECT_FORMAT, id])
  if (r.code !== 0) return {}
  return parseContainerFacts(r.out)
}

/**
 * The native server's pid and start time.
 *
 * Only the first listener is named: a second pid on that port means something we did not start is
 * also there, and picking one of several to call "the server" is a guess the detail pane should not
 * be making on the user's behalf. Without lsof there are no pids at all, and both fields stay away.
 */
interface ProcessFacts { pid?: number; startedAt?: number }

async function nativeServerFacts(): Promise<ProcessFacts> {
  const pid = Number((await listeningServerPids())[0])
  if (!Number.isInteger(pid) || pid <= 0) return {}
  return { pid, startedAt: await processStartedAt(pid) }
}

/**
 * Server processes that hold NO port — the copies every runtime probe is blind to.
 *
 * `lsof -sTCP:LISTEN` can only ever find the process that won the port, so a second server is
 * invisible to `nativeServerFacts` by construction while it burns a core on the file watcher. This
 * asks the process table instead and subtracts the listener and ourselves.
 *
 * The lock and `/api/version` answer are the identity proof. lsof/ss is only a supplementary hint
 * when the lock holder does not answer; an empty owner result is therefore not a reason to accuse
 * the lock holder (the WSL shape that prompted QUAL.2).
 */
async function idleServerPids(): Promise<number[]> {
  try {
    const ps = await sh(['ps', '-eo', 'pid=,args='])
    const processes = ps.out.split('\n')
      .map(line => /^\s*(\d+)\s+(.*)$/.exec(line.trim()))
      .filter((m): m is RegExpExecArray => m !== null)
      .map(m => {
        const pid = Number(m[1])
        // ps can truncate or rewrite argv. `/proc/<pid>/cmdline` is the process identity we trust.
        let command = m[2]!
        try {
          const raw = readFileSync(`/proc/${pid}/cmdline`, 'utf8')
          if (raw) command = raw.split('\0').filter(Boolean).join(' ')
        } catch { /* process exited or /proc is unavailable */ }
        return { pid, command }
      })
      .filter(p => isServerCommand(p.command))
    const lockHolder = await probeInstanceLock(serverLockFile()).catch(() => null)
    if (lockHolder === null) return []

    // A response is the only proof that a process serves. A refused request is a known-empty
    // answer; a namespace/permission failure is unknown and must suppress the warning.
    let servingKnown = false
    let lockAnswers = false
    try {
      const response = await fetch(`http://127.0.0.1:${PORT}/api/version`, { signal: AbortSignal.timeout(1_500) })
      servingKnown = true
      lockAnswers = response.ok && typeof (await response.json().catch(() => null) as { current?: unknown } | null)?.current === 'string'
    } catch { /* cannot tell whether another namespace owns the port */ }
    if (!servingKnown) return []

    const owners = (await listeningServerPids()).map(Number).filter(n => Number.isInteger(n) && n > 0)
    const serving = lockAnswers ? [lockHolder] : owners
    return extraServers({ processes, lockHolder, serving, servingKnown: true, self: process.pid }).map(p => p.pid)
  } catch {
    return []
  }
}

async function stopLocal(s: CliStrings): Promise<void> {
  process.stdout.write(`  ${D}${s.stoppingLocal}${R}\n`)
  // The service owns this server: STOP THE UNIT. Signalling its process instead is a crash to
  // systemd, which restarts it — racing whatever this caller starts next (2026-10-04 12:22: the
  // cockpit's restart killed the unit's server and its own `nohup` copy won the data dir).
  const { serviceOwnsServerHere, reclaimStrayServer, stopServerUnit } = await import('./server-ownership-io')
  if (await serviceOwnsServerHere()) {
    // systemd on Linux, launchd (bootout) on macOS — never systemctl where it does not exist.
    await stopServerUnit()
    await reclaimStrayServer()
    for (let i = 0; i < 20; i++) { if (!(await isServerRunning())) return; await sleep(150) }
    // Still answering on macOS: a server that runs OUTSIDE the LaunchAgent (started detached
    // because launchd could not be asked) — fall through and stop it by its own pid. Linux keeps
    // its old answer: the unit was stopped, and a kill there races systemd.
    if (process.platform !== 'darwin') return
  }
  const targets = planLocalStop({
    listeners: await listeningServerPids(),
    lockHolder: await probeInstanceLock(serverLockFile()).catch(() => null),
    self: process.pid,
  })
  if (targets.length === 0) {
    // Nothing on record to stop. NEVER widen to a pattern: see `planLocalStop`.
    process.stdout.write(`  ${YE}${s.stopNoTarget}${R}\n`)
    return
  }
  for (const pid of targets) await sh(['kill', String(pid)])
  for (let i = 0; i < 20; i++) { if (!(await isServerRunning())) return; await sleep(150) }
}

/**
 * WHICH processes "stop the local server" may signal — PURE. The port's listener (when `lsof` can
 * name it) and the holder of THIS data dir's `server.lock`, never ourselves, deduplicated.
 *
 * There is deliberately NO fallback. It used to be `pkill -f 'agentop server'`, and on Linux it ran
 * on EVERY stop: Bun marks its processes non-dumpable, so `lsof`/`ss` cannot see the listener's
 * socket (measured 2026-10-04: `lsof -ti tcp:47291 -sTCP:LISTEN` empty while pid 1770369 held the
 * port). The pattern then matched every process whose command line contained "agentop server" — every
 * other HOME's preview and test server on the machine, the shell wrappers around them, and any tmux
 * server whose stored command said those words. One `agentop restart server` (or the cockpit's
 * Stop/Restart, or a foreground start clearing the port) in ANY instance, preview copies included,
 * SIGTERMed all of them. The lock names exactly the server of this data dir, by pid AND start time.
 */
export function planLocalStop(o: { listeners: readonly string[]; lockHolder: number | null; self: number }): number[] {
  const out = new Set<number>()
  for (const raw of o.listeners) {
    const n = Number(raw)
    if (Number.isInteger(n) && n > 1) out.add(n)
  }
  if (o.lockHolder !== null && Number.isInteger(o.lockHolder) && o.lockHolder > 1) out.add(o.lockHolder)
  out.delete(o.self)
  return [...out]
}

async function stopContainers(filter: string, msg: string): Promise<void> {
  const ids = await dockerIds(filter)
  if (!ids.length) return
  process.stdout.write(`  ${D}${msg}${R}\n`)
  await sh(['docker', 'stop', ...ids])
}

// run methods
function serverReinvocation(): string {
  const script = process.argv[1]
  const fromSource = !!script && (script.endsWith('.ts') || script.endsWith('.js'))
  return fromSource ? `"${process.execPath}" "${script}" server` : `"${process.execPath}" server`
}

/** Detach a server into the background. Silent: the caller is the one that knows whether it may
 *  print (the control center reports through the status line instead). Returns the log path.
 *  `env` overrides (the ports of the data dir's own server, `bounceOwnServer`) join this process's. */
function startBackground(env?: Record<string, string>): string {
  const child = spawn('sh', ['-c', `nohup ${serverReinvocation()} >> "${SERVER_LOG}" 2>&1 &`], {
    stdio: 'ignore', detached: true, ...(env ? { env: { ...process.env, ...env } } : {}),
  })
  child.unref()
  return SERVER_LOG
}

/** The machine container's compose file, which only exists inside a repo checkout. */
function machineComposePath(): string {
  return join(process.cwd(), 'docker', 'machine.yml')
}

/**
 * Build + start the machine container, STREAMED into the control center's pane.
 *
 * It used to run suspended, with the child inheriting the real tty and `tty()` writing the lines
 * around it past the mute a suspension installs. Now the child is piped and these lines are plain
 * `process.stdout` writes: the caller runs this inside `streamOutput`, which diverts them onto the
 * output channel, so the whole thing — the notice, the build, the addresses — arrives as pane lines
 * in the order they were said, and the screen never has to be given up.
 */
async function startDocker(s: CliStrings): Promise<number> {
  const compose = machineComposePath()
  if (!(await Bun.file(compose).exists())) {
    // Diverted like everything else here, so the REASON lands in the pane rather than in a status
    // line that has room for one sentence.
    process.stderr.write(`  ${YE}${s.noComposeFrom(process.cwd())}${R}\n  ${s.runFromRepo}\n`)
    return 1
  }
  process.stdout.write(`  ${D}${s.buildingMachine}${R}\n`)
  const code = await streamCommand(['docker', 'compose', '-f', compose, 'up', '-d', '--build'])
  if (code === 0) {
    process.stdout.write(
      `\n  ${GR}${s.containerUp}${R}\n` +
      `  ${D}${s.webLabel}:${R}  ${CY}http://localhost:${WEB_PORT}${R}\n` +
      `  ${D}${s.bootLabel}:${R} ${s.bootNote}\n`,
    )
  }
  return code
}

/**
 * Build + start the machine container ATTACHED — `docker compose up --build` with no `-d`, so this
 * terminal streams its logs directly and Ctrl-C stops the container (the standard, unsurprising
 * meaning of "run it in the foreground" for a compose service).
 *
 * Run under `suspend()`, the wrapper a question uses: not because this asks a question,
 * but because it needs the REAL tty for the same reason a question does — Ctrl-C has to reach the
 * child, which a piped/streamed child (Ink still owns the keyboard) cannot receive. `tty()` is used
 * for the notices around it because `suspend()` mutes `process.stdout.write`; the child's own
 * output bypasses that mute entirely by inheriting the real fd.
 */
async function startDockerForeground(s: CliStrings): Promise<number> {
  const compose = machineComposePath()
  if (!(await Bun.file(compose).exists())) {
    tty(`\n  ${YE}${s.noComposeFrom(process.cwd())}${R}\n  ${s.runFromRepo}\n`)
    return 1
  }
  tty(`\n  ${D}${s.buildingMachine}${R}\n`)
  return new Promise<number>(resolve => {
    const child = spawn('docker', ['compose', '-f', compose, 'up', '--build'], { stdio: 'inherit' })
    child.on('exit', c => resolve(c ?? 1))
    child.on('error', () => resolve(1))
  })
}

/**
 * The "a server is already running — kill it?" gate, for the FOREGROUND handover.
 *
 * Foreground is the one path that still runs on the real terminal (the control center has exited
 * by then), so the confirmation is asked the way it always was. The background path asks the same
 * question inside the control center, as an Ink prompt, and calls `stop('local')` on a yes.
 */
async function clearPortOrAbort(s: CliStrings, localRunning: boolean): Promise<boolean> {
  if (!localRunning) return true
  process.stdout.write(`\n  ${YE}${s.alreadyRunning(`${CY}http://localhost:${WEB_PORT}${R}${YE}`)}${R}\n`)
  if (!(await confirm(s.confirmKill, false))) {
    process.stdout.write(`  ${D}${s.leftRunning}${R}\n`)
    return false
  }
  await stopLocal(s)
  return true
}

// restart (per-service helpers)
// `rebuild` (from `--rebuild`, or from a `RestartOption` the control center offered) makes a NEW
// build before bouncing: the native binary is recompiled, a Docker image is rebuilt and recreated.
/**
 * Is this a repo checkout? The one thing the native rebuild cannot do without.
 *
 * Asked in two places — before OFFERING the rebuild (`RebuildAbility`) and before running it — and
 * they have to agree, so there is one function rather than two copies of the same path.
 */
export async function inRepoCheckout(): Promise<boolean> {
  return Bun.file(join(process.cwd(), 'packages/server/bin/cli.ts')).exists()
}

/** How a rebuild is allowed to talk: the user's terminal, or the control center's output channel. */
export interface RunMode {
  /** Pipe every child and publish its output as pane lines instead of inheriting the terminal. */
  stream?: boolean
}

/** Rebuild + reinstall the native binary from the repo (`bun run bin`: web build → embed assets →
 *  compile → install to ~/.local/bin/agentop). Returns 'not-repo' when not run from a checkout. */
export async function rebuildNativeBinary(mode: RunMode = {}): Promise<'built' | 'not-repo' | 'failed'> {
  if (!(await inRepoCheckout())) return 'not-repo'
  // Inside the control center the build is watched in a pane, so its output is piped; from the
  // plain `agentop restart --rebuild` it belongs on the terminal the user is looking at.
  const code = mode.stream
    ? await streamCommand(['bun', 'run', 'bin'], { cwd: process.cwd() })
    : await new Promise<number>(resolve => {
        const child = spawn('bun', ['run', 'bin'], { cwd: process.cwd(), stdio: 'inherit' })
        child.on('exit', c => resolve(c ?? 1))
      })
  return code === 0 ? 'built' : 'failed'
}

/** What a restart is doing, and how it is allowed to talk. */
interface RestartMode extends RunMode {
  rebuild?: boolean
  /** What the user said about the setup prompt and the Docker cache (`rebuild-flags.ts`). */
  flags?: RebuildFlags
  /** OUT: the one sentence saying why a restart was not carried out, so the caller that composes the
   *  `ActionResult` (the cockpit's restart verb, `restartNativeServer`) reports the SAME sentence
   *  rather than a generic "did not come back". Set by `restartLocalSvc`. */
  failure?: string
}

/** What a verdict on a native restart means. `replaced` is the only success: a health check that
 *  answers is not proof anything was restarted, since the server being replaced answers it too. */
export function localRestartOutcome(v: RestartVerdict, s: CliStrings): { ok: true } | { ok: false; message: string } {
  if (v.kind === 'replaced') return { ok: true }
  if (v.kind === 'unchanged') return { ok: false, message: s.restartNotStopped(v.pid) }
  return { ok: false, message: s.localStartFailed }
}

/** The pid listening on the API port and whether it answers — what "the server was replaced" is
 *  observed against. `lsof` first, then `ss` (`listenerPid`), so a machine without lsof still has a
 *  pid; `null` only when neither tool can say. */
async function observeLocalServer(): Promise<ServingObservation> {
  let pid: number | null = Number((await listeningServerPids())[0])
  if (!Number.isInteger(pid) || pid <= 0) {
    const { listenerPid } = await import('./autostart')
    pid = await listenerPid(PORT, async (cmd) => {
      const r = await sh(cmd)
      return { code: r.code, stdout: r.out, stderr: '' }
    })
  }
  return { pid, answering: await isServerRunning() }
}

/** Returns whether the local server actually came back up. `startBackground` is fire-and-forget
 *  by design (it detaches and returns immediately) — without polling the health endpoint here, a
 *  freshly (re)compiled binary that crashes on boot, or a port still held by the process just
 *  killed, was reported as a successful restart with nothing left listening. */
async function restartLocalSvc(s: CliStrings, mode: RestartMode = {}): Promise<boolean> {
  // With a rebuild, actually rebuild the native binary (web + embedded assets) so the restart
  // serves the new frontend/code — not just bounce the old build. Needs the repo checkout.
  if (mode.rebuild) {
    process.stdout.write(`  ${D}${s.rebuildingLocal}${R}\n`)
    const r = await rebuildNativeBinary(mode)
    if (r === 'not-repo') process.stderr.write(`  ${YE}${s.localRebuildHint}${R}\n`)
    else if (r === 'failed') process.stderr.write(`  ${YE}${s.localRebuildFailed}${R}\n`)
  }
  process.stdout.write(`  ${D}${s.restartingLocal}${R}\n`)
  // The service owns this server: restart THROUGH it (taking back a stray first), never a
  // stop + `nohup` of our own — that copy runs outside the unit and leaves the unit failed.
  {
    const { serviceOwnsServerHere } = await import('./server-ownership-io')
    if (await serviceOwnsServerHere()) {
      const { restartAutostart } = await import('./autostart')
      const res = await restartAutostart('server')
      if (!res.ok) { mode.failure = res.message.split('\n')[0]; process.stderr.write(`  ${YE}${mode.failure}${R}\n`) }
      return res.ok
    }
  }
  // What was serving BEFORE, so "restarted" can mean "something else is serving now". The old check
  // was `isServerRunning()` alone, which the server being replaced also satisfies — a stop that did
  // not take (a permission, a supervisor respawning it) was reported as a successful restart.
  const before = await observeLocalServer()
  await stopLocal(s)
  const log = startBackground()
  // A fresh compile + boot can take longer than the plain bounce this loop also covers, so it
  // gets more headroom than `stopLocal`'s symmetric wait-for-down loop (20 * 150ms).
  // A server that answers while neither lsof nor ss can name it has no identity to compare, so the
  // old "something answers" reading is all there is — the one case the pid check cannot cover.
  const unverifiable = before.answering && before.pid === null
  const verdict: RestartVerdict = unverifiable
    ? await awaitReplacement({ pid: null, answering: false }, async () => {
        const o = await observeLocalServer()
        return { pid: o.answering ? 1 : null, answering: o.answering }
      }, { timeoutMs: 10_000, intervalMs: 250 })
    : await awaitReplacement(before, observeLocalServer, { timeoutMs: 10_000, intervalMs: 250 })
  const outcome = localRestartOutcome(verdict, s)
  if (!outcome.ok) {
    mode.failure = outcome.message
    process.stderr.write(`  ${YE}${outcome.message}${R}\n`)
    return false
  }
  // `agentop restart --all` is a plain CLI command with no screen to report into, and it is the one
  // caller of this that the user is watching. `startBackground` fell silent when the control center
  // took it over — which left that command saying "restarted" and never where the server now is or
  // where its output went. Inside the control center these lines are swallowed by `captureOutput`
  // or by the suspension, so saying them costs the alternate screen nothing.
  process.stdout.write(
    `  ${D}${s.webLabel}:${R}  ${CY}http://localhost:${WEB_PORT}${R}\n` +
    `  ${D}${s.logsLabel}:${R} ${log}\n`,
  )
  return true
}
/** False means the machine container did NOT end up
 *  running the new build (or running at all), and the caller must say so rather than "restarted". */
async function restartMachineSvc(s: CliStrings, mode: RestartMode = {}): Promise<boolean> {
  process.stdout.write(`  ${D}${mode.rebuild ? s.rebuildingMachine : s.restartingMachine}${R}\n`)
  if (mode.rebuild) {
    const compose = machineComposePath()
    if (await Bun.file(compose).exists()) {
      const flags = rebuildFlags(mode.flags ?? {})
      if (flags.cache === 'fresh') process.stdout.write(`  ${D}${s.rebuildNoCache}${R}\n`)
      // A cacheless rebuild is `build --no-cache` THEN `up` — compose's `up` has no --no-cache.
      // A failed build stops there: recreating on top of it would serve the OLD image while
      // reporting a rebuild. Every command in the sequence must exit 0, or this never happened.
      let ok = true
      for (const cmd of composeRebuildCommands(compose, flags)) {
        const code = mode.stream
          ? await streamCommand(cmd)
          : await new Promise<number>(resolve => {
              const child = spawn(cmd[0]!, cmd.slice(1), { stdio: 'inherit' })
              child.on('exit', c => resolve(c ?? 1))
            })
        if (code !== 0) { ok = false; break }
      }
      if (!ok) process.stderr.write(`  ${YE}${s.dockerStartFailed}${R}\n`)
      return ok
    }
    process.stderr.write(`  ${YE}${s.noComposeFrom(process.cwd())}${R}\n`)
    // fall through to a plain restart so the machine still comes back up
  }
  const ids = await dockerIds(MACHINE_FILTER)
  if (!ids.length) {
    process.stderr.write(`  ${YE}${s.dockerStartFailed}${R}\n`)
    return false
  }
  const { code } = await sh(['docker', 'restart', ...ids])
  if (code !== 0) process.stderr.write(`  ${YE}${s.dockerStartFailed}${R}\n`)
  return code === 0
}

/** Bounce exactly these runtimes. `rebuild` makes a new build first; `stream` pipes every child.
 *  Returns whether every targeted runtime actually came back up — a rebuild whose docker command
 *  failed leaves the old (or no) container running, and that is never a success. */
async function restartRuntimes(
  s: CliStrings,
  targets: readonly RuntimeId[],
  mode: RestartMode = {},
): Promise<boolean> {
  let ok = true
  if (targets.includes('local')) ok = (await restartLocalSvc(s, mode)) && ok
  if (targets.includes('machine')) ok = (await restartMachineSvc(s, mode)) && ok
  return ok
}

/** Non-interactive `agentop restart --all [--rebuild]`: bounce (or rebuild) every running
 *  runtime. Returns an exit code. */
/**
 * Restart the NATIVE server (`agentop restart server [--rebuild]`), whatever way it was started.
 *
 * `restartAutostart` knows exactly one way for a server to be running: a systemd user unit. But
 * the control center — and `agentop server --bg` — start a DETACHED process instead, which is the
 * common case and the one this tool sets up by default. Against that server, `restart` reported
 * "no agentop-server service is installed … install autostart first": it named the thing it could
 * not find rather than the running process it was asked to bounce, and then did nothing at all.
 * With --rebuild that is worse than nothing, because the rebuild HAD already happened and the
 * old build kept serving.
 *
 * So the way it is running decides: a unit is restarted through systemd (which is what keeps it
 * supervised), a detached process is stopped and started again — the same `restartLocalSvc` the
 * cockpit uses — and a server that is not running at all is reported as such instead of being
 * silently "restarted".
 */
export async function restartNativeServer(
  rebuild = false,
  flags: RebuildFlags = {},
): Promise<{ ok: boolean; message: string }> {
  const s = cliStrings(await resolveLang())
  const { unitInstalled, restartAutostart } = await import('./autostart')
  if (await unitInstalled('server')) {
    if (rebuild) {
      const r = await rebuildNativeBinary()
      if (r === 'not-repo') return { ok: false, message: s.localRebuildHint }
      if (r === 'failed') return { ok: false, message: s.localRebuildFailed }
    }
    return restartAutostart('server')
  }
  if (!(await isRuntimeUp('local'))) {
    return { ok: false, message: s.nothingRunning }
  }
  const mode: RestartMode = { rebuild, flags }
  const ok = await restartLocalSvc(s, mode)
  return ok ? { ok: true, message: s.restartedDone } : { ok: false, message: mode.failure ?? s.localStartFailed }
}

/**
 * Bounce whatever is running so it re-reads a configuration the server only reads at boot
 * (`agentop experimental enable|disable`). A bounce, never a rebuild. `nothing-running` is its own
 * answer — the caller persisted a preference and there is no process to apply it to, which is not a
 * failure and must not be reported as a restart that never happened.
 */
export async function restartForConfigChange(): Promise<{ state: 'nothing-running' | 'restarted' | 'failed'; message: string; port: number }> {
  const s = cliStrings(await resolveLang())
  const { unitInstalled } = await import('./autostart')
  const { bounceTarget, isOwnersStore, readServerPorts } = await import('./server-ports')
  // THIS data dir's server — the holder of its lock, on the ports it recorded — never whatever
  // answers on the default port. The service unit is the OWNER's store's; no other data dir bounces it.
  const owners = isOwnersStore(AGENTISTICS_DATA_DIR, ownerHome())
  const unit = owners && await unitInstalled('server')
  const target = bounceTarget({
    lockHolder: await probeInstanceLock(serverLockFile()).catch(() => null),
    recorded: await readServerPorts(AGENTISTICS_DATA_DIR),
    cliPort: PORT, cliWebPort: WEB_PORT,
  })
  const docker = owners ? (await runningRuntimes()).filter(t => t !== 'local') : []
  if (target.kind === 'none' && !unit && docker.length === 0) return { state: 'nothing-running', message: s.nothingRunning, port: PORT }
  let ok = true
  let message = s.restartedDone
  let port = PORT
  if (unit || (target.kind === 'server' && target.port === PORT)) {
    const r = await restartNativeServer(false)
    ok = r.ok && ok
    message = r.message
  } else if (target.kind === 'server') {
    const r = await bounceOwnServer(target)
    ok = r.ok && ok
    message = r.ok ? s.restartedDone : s.localStartFailed
    port = target.port
  }
  if (docker.length > 0) ok = (await restartRuntimes(s, docker, {})) && ok
  return { state: ok ? 'restarted' : 'failed', message, port }
}

/** The account's own home, which an overridden `HOME` does not move (`account-home.ts`). */
function ownerHome(): string {
  return accountHome()
}

/**
 * Bounce the data dir's own server when it listens on other ports than this CLI's: signal ONLY the
 * lock holder, start a new server with ITS ports, and wait until a different process answers there.
 */
async function bounceOwnServer(t: { pid: number; port: number; webPort: number }): Promise<{ ok: boolean }> {
  await sh(['kill', String(t.pid)])
  for (let i = 0; i < 40; i++) {
    const held = await probeInstanceLock(serverLockFile()).catch(() => null)
    if (held !== t.pid) break
    await sleep(150)
  }
  startBackground({ PORT: String(t.port), WEB_PORT: String(t.webPort) })
  for (let i = 0; i < 60; i++) {
    const held = await probeInstanceLock(serverLockFile()).catch(() => null)
    if (held !== null && held !== t.pid) {
      try {
        const res = await fetch(`http://127.0.0.1:${t.port}/api/health`, { signal: AbortSignal.timeout(600) })
        if (res.ok) return { ok: true }
      } catch { /* still booting */ }
    }
    await sleep(250)
  }
  return { ok: false }
}

export async function restartAllServices(rebuild = false, flags: RebuildFlags = {}): Promise<number> {
  const s = cliStrings(await resolveLang())
  const targets = await runningRuntimes()
  if (targets.length === 0) {
    process.stdout.write(`  ${D}○ ${s.nothingRunning}${R}\n`)
    return 0
  }
  // No stream: this is a plain command on the user's own terminal, and inherited output is right.
  const ok = await restartRuntimes(s, targets, { rebuild, flags })
  process.stdout.write(ok ? `\n  ${GR}${s.restartedAll}${R}\n` : `\n  ${YE}${s.restartFailed}${R}\n`)
  return ok ? 0 : 1
}

// ---------------------------------------------------------------------------
// Talking to the terminal while Ink owns it
// ---------------------------------------------------------------------------

/**
 * Run `fn` with process stdout/stderr handed to `sink` instead of the terminal.
 *
 * The one mechanism behind both of the ways an action's prints are dealt with: `captureOutput`
 * collects them into a string, `streamOutput` turns them into pane lines. Both streams go to the
 * same sink — the action modules interleave them (a note on stdout, a warning on stderr) and reading
 * them apart would reorder the story.
 *
 * Always restored, including when `fn` throws: a process left with a patched stdout is a process
 * that has gone silent.
 */
async function divertOutput<T>(sink: (chunk: string) => void, fn: () => Promise<T>): Promise<T> {
  const realOut = process.stdout.write.bind(process.stdout)
  const realErr = process.stderr.write.bind(process.stderr)
  const patched = ((chunk: unknown) => {
    sink(typeof chunk === 'string' ? chunk : String(chunk))
    return true
  }) as typeof process.stdout.write
  process.stdout.write = patched
  process.stderr.write = patched
  try {
    return await fn()
  } finally {
    process.stdout.write = realOut
    process.stderr.write = realErr
  }
}

/**
 * Run `fn` with stdout/stderr diverted into a string.
 *
 * The action modules (the stop/restart helpers) report by printing, which is right
 * for their own CLI subcommands and fatal inside the alternate screen. Capturing keeps them
 * unchanged and turns their output into something better: the failure message shown in the status
 * line, which is otherwise a generic sentence.
 */
async function captureOutput<T>(fn: () => Promise<T>): Promise<{ value: T; text: string }> {
  const chunks: string[] = []
  const value = await divertOutput(chunk => { chunks.push(chunk) }, fn)
  return { value, text: chunks.join('') }
}

// ── PV.9d: Agentistics Cloud in the cockpit ─────────────────────────────────────────────────
// This process is a vault CLIENT, like `agentop cloud`: it asks the service and holds no key.

const CLOUD_TTL_MS = 60_000
let cloudCache: { at: number; lang: string; value: import('./cloud/cockpit').CockpitCloud | undefined } | null = null

/** Undefined where no Cloud URL is set (there is no default): the cockpit then draws no row. */
async function cockpitCloud(lang: 'en' | 'pt', now = Date.now()): Promise<import('./cloud/cockpit').CockpitCloud | undefined> {
  if (cloudCache && cloudCache.lang === lang && now - cloudCache.at < CLOUD_TTL_MS) return cloudCache.value
  const { resolveCloudUrl } = await import('./cloud/url')
  const { cockpitCloudLine } = await import('./cloud/cockpit')
  const { cloudCliIo } = await import('./vault/client')
  const url = resolveCloudUrl(process.env, await readPreferences())
  const value = url.ok
    ? cockpitCloudLine(await cloudCliIo().ask({ op: 'cloud-status' }).catch(() => null) as Parameters<typeof cockpitCloudLine>[0], lang)
    : undefined
  cloudCache = { at: now, lang, value }
  return value
}

/** The device flow (`agentop cloud login --device`), every line handed to `out`. Resolves its exit code. */
async function cockpitCloudSignIn(out: (line: string) => void): Promise<number> {
  const [{ runCloud }, { cloudCliIo }, { autoBackupAfterLogin }, { autoBackupIo, githubRepoName }, { readGithubConfig }, { runAsync }] = await Promise.all([
    import('./cli-cloud'), import('./vault/client'), import('./cloud/auto-backup'), import('./cloud/auto-backup-io'),
    import('./backup/github-store'), import('./macos-processes-io'),
  ])
  const io = cloudCliIo()
  // The capabilities the cloud modules are handed: they open no file and spawn nothing of their own.
  const host = { readPreferences, writePreferences, readGithubConfig, run: runAsync, execPath: process.execPath, script: process.argv[1] }
  try {
    return await runCloud(['login', '--device'], {
      ...io, prefs: readPreferences, out, err: out, githubRepo: () => githubRepoName(readGithubConfig),
      afterLogin: async () => { await autoBackupAfterLogin({ ...autoBackupIo(host, io.ask), out, interactive: false }) },
    })
  } finally {
    cloudCache = null
  }
}

/**
 * Run `fn` with everything it and its children print flowing into the OUTPUT CHANNEL as lines.
 *
 * This is what replaced leaving the alternate screen. Two halves meet here: the children are piped
 * by `streamCommand` and publish themselves, and the host's own prints
 * — "building & starting the machine container…", the addresses afterwards, a warning about a
 * missing compose file — are diverted through the same decoder, so the pane reads as one story in
 * the order it was told. The decoder is per-scope and flushed at the end, so a note written without
 * a trailing newline still arrives.
 */
async function streamOutput<T>(fn: () => Promise<T>): Promise<T> {
  const decoder = createLineDecoder()
  try {
    return await divertOutput(chunk => publishLines(decoder.push(chunk)), fn)
  } finally {
    publishLines(decoder.flush())
  }
}

/**
 * Write straight to the terminal's own descriptor, past whatever is patched over
 * `process.stdout`. This is how the suspend wrapper and the commands it hosts talk to the user
 * while the JS-level stream is muted.
 */
function tty(text: string): void {
  try { writeSync(1, text) } catch { /* the terminal went away — nothing to say and no one to tell */ }
}

/**
 * Swallow JS-level stdout for the duration.
 *
 * Ink keeps rendering while a command has the tty: its spinner ticks and the frame queued just
 * before we left both arrive after the alternate screen is gone, and an Ink frame is not just
 * text — it erases the lines above itself first, which here means erasing the user's real
 * scrollback. Stderr is deliberately left alone, so a command that fails still says why.
 */
async function muteStdout<T>(fn: () => Promise<T>): Promise<T> {
  const real = process.stdout.write.bind(process.stdout)
  process.stdout.write = (() => true) as typeof process.stdout.write
  try {
    return await fn()
  } finally {
    process.stdout.write = real
  }
}

const ANSI_RE = new RegExp(`${ESC}\\[[0-9;]*m`, 'g')

/** The most specific thing a captured failure said: its last non-empty line, undecorated. */
function lastLine(text: string): string {
  const lines = text.replace(ANSI_RE, '').split('\n').map(l => l.trim()).filter(Boolean)
  return lines[lines.length - 1] ?? ''
}

/** Only the shape of `altScreen` this module uses — the value arrives by dynamic import. */
interface Suspendable {
  suspend<T>(fn: () => Promise<T>): Promise<T>
}

type Suspend = <T>(fn: () => Promise<T>) => Promise<T>

/** Wait for Enter on a terminal we have just handed back to the user. */
function pauseForEnter(message: string): Promise<void> {
  return new Promise(resolve => {
    tty(`\n  ${D}${message}${R} `)
    const onData = (chunk: Buffer) => {
      const text = chunk.toString()
      if (!text.includes('\n') && !text.includes('\r')) return
      process.stdin.off('data', onData)
      resolve()
    }
    process.stdin.on('data', onData)
    process.stdin.resume()
  })
}

/**
 * Hand the real terminal to `fn`, then pause so its output can be read.
 *
 * RESERVED FOR COMMANDS THAT ASK SOMETHING. Everything whose output was merely worth watching now
 * streams into a pane instead (`streamOutput`), which is the whole point of the change: leaving the
 * alternate screen costs the user their place, and coming back costs them a keypress. What is left
 * on this path is a docker foreground start, which needs the tty — and
 * a prompt streamed into a pane is a question nobody can answer.
 *
 * Leaving the alternate screen is only half of it: Ink is still mounted and still listening on
 * stdin in raw mode, so without detaching its `data` handlers a `q` typed at the paused prompt
 * would quit the app and every keystroke meant for the child would be read as navigation. The
 * handlers are put back exactly as they were, so Ink resumes unaware anything happened.
 */
function makeSuspend(altScreen: Suspendable, strings: () => CliStrings): Suspend {
  return async function suspend<T>(fn: () => Promise<T>): Promise<T> {
    const stdin = process.stdin
    const listeners = stdin.rawListeners('data') as Array<(chunk: Buffer) => void>
    stdin.removeAllListeners('data')
    const wasRaw = stdin.isRaw === true
    if (wasRaw) stdin.setRawMode(false)
    try {
      // The mute goes INSIDE the suspension: leaving and re-entering the alternate screen are
      // themselves stdout writes, and swallowing those would strand the terminal in one buffer.
      return await altScreen.suspend(() => muteStdout(async () => {
        try {
          return await fn()
        } finally {
          await pauseForEnter(strings().pauseMsg)
        }
      }))
    } finally {
      if (wasRaw) stdin.setRawMode(true)
      for (const listener of listeners) stdin.on('data', listener)
    }
  }
}

/**
 * The suspend an EDITOR gets (CD-17, `code-editor.ts`): `makeSuspend` without the pause. An editor
 * is interactive and returns on its own when the person saves and quits, so a "press Enter" after it
 * would be one keypress too many; everything else — Ink's stdin listeners detached, raw mode off,
 * the alternate screen left, JS-level stdout muted so Ink frames cannot land on the editor's screen —
 * is the same, and restored in `finally`.
 */
function makeEditorSuspend(altScreen: Suspendable): Suspend {
  return async function suspend<T>(fn: () => Promise<T>): Promise<T> {
    const stdin = process.stdin
    const listeners = stdin.rawListeners('data') as Array<(chunk: Buffer) => void>
    stdin.removeAllListeners('data')
    const wasRaw = stdin.isRaw === true
    if (wasRaw) stdin.setRawMode(false)
    try {
      return await altScreen.suspend(() => muteStdout(fn))
    } finally {
      if (wasRaw) stdin.setRawMode(true)
      for (const listener of listeners) stdin.on('data', listener)
    }
  }
}

// ---------------------------------------------------------------------------
// ControlHost — every action the control center can ask for
// ---------------------------------------------------------------------------

/** The host, plus the language it currently speaks (runStart needs it after the app exits). */
export interface StartHost extends ControlHost {
  readonly lang: CliLang
}

/** Neither question the setup wizard asks has an answer yet. Fails closed: unreadable ≠ fresh. */
async function isUnconfigured(): Promise<boolean> {
  try {
    const prefs = await readPreferences()
    return resolveArchiveMode(prefs) === undefined
  } catch {
    return false
  }
}

async function tailFile(path: string, maxLines: number): Promise<string[]> {
  try {
    const file = Bun.file(path)
    if (!(await file.exists())) return []
    const lines = (await file.text()).split('\n')
    while (lines.length && lines[lines.length - 1] === '') lines.pop()
    return lines.slice(-maxLines)
  } catch {
    return []
  }
}

/**
 * Hand the terminal to a session and wait for the user to come back.
 *
 * Printing here is SAFE and everywhere else in this flow is not: the control center has unmounted
 * and left the alternate buffer by the time this runs, so the hint lands on the primary screen where
 * it belongs. The hint itself is the whole reason this is not a bare spawn — a user who cannot get
 * out is stranded in a buffer that hides their shell, and the key is read from the backend rather
 * than assumed, because a tmux prefix the user rebound would make a guessed `Ctrl-b` actively wrong.
 */
let printedDetachHint = false

async function execAttachTicket(ticket: AttachTicket, s: CliStrings): Promise<void> {
  // Printed ONCE per run. Every attach used to announce itself, and tmux adds its own
  // `[detached (from …)]` on the way out, so a session of ordinary use left a wall of the same two
  // lines in the scrollback the control center then drew over. The hint is worth saying; saying it
  // fourteen times is just noise, and the cockpit now carries it permanently anyway.
  if (!printedDetachHint) {
    console.log(s.sessAttaching(ticket.label, ticket.detachHint))
    printedDetachHint = true
  }
  const [bin, ...rest] = ticket.argv
  if (!bin) return
  await new Promise<void>(resolve => {
    const child = spawn(bin, rest, { stdio: 'inherit' })
    child.on('exit', () => resolve())
    // A backend that cannot be exec'd must not wedge the loop: the control center comes straight
    // back up and the failure is visible as the session simply still being there.
    child.on('error', () => resolve())
  })
}

/**
 * The session poller, created once for the life of the process.
 *
 * A singleton on purpose, and not for speed: the poller carries the previous frame digest and the
 * previous state of every session between calls, and those two are what make movement detectable
 * and the bell a TRANSITION rather than a level. A fresh poller per call would have no previous
 * frame to compare against — so nothing could ever be seen to move, and every waiting session would
 * ring the bell every five seconds forever.
 */
let sessionsPoller: SessionsPoller | null = null

/**
 * The production poller's options — extracted from `ensureSessionsPoller` so a test can inspect the
 * exact object the running server builds without constructing the singleton (which needs a real
 * backend) or waiting on a poll.
 *
 * FIXWAVE 1 round 2, Finding 1: `resolveProcessLog` was IMPORTED and used inline inside
 * `linkProcessConversationSoon`'s own retry loop, but never reached this object — so the collision
 * guard in `sessions-host.ts`'s poll loop (gated on `if (o.resolveProcessLog)`) was silently dead
 * code on every ordinary `/api/fleet` poll. Two antigravity sessions spawned in the same second and
 * still alive past the retry window got cross-linked to one shared log's conversation on the very
 * next poll — confirmed live. `cli-start.test.ts` asserts this object carries `resolveProcessLog`
 * by identity, so deleting it here fails a test instead of shipping quietly again.
 */
export function sessionsPollerOptions(backend: SessionBackend): Parameters<typeof createSessionsPoller>[0] {
  return {
    backend, readRegistry, scanProcesses: () => scanProcesses('fleet'), loadConversations, touchSessions,
    ...(isServerProcess() ? { initialSessionLimit: INITIAL_SESSION_LIMIT } : {}),
    // A worker that ended frees a slot: the queue looks at its next piece now (FILA.PRIORIDADE), not a minute from now.
    endSessions: async (ids, endedAt) => {
      const out = await patchSessions(ids, { endedAt })
      if (isServerProcess()) void import('./delivery/queue-kick').then(m => m.kickQueueNext('sessão encerrada'))
      return out
    },
    loadHarnessSessions,
    // CONTA.IDENTIDADE: each row names the account its process runs on (`session-account.ts`).
    readAccountRegistry: async () => (await import('./harness-accounts')).readAccounts(),
    // The exact-link reopen (`reopen-target.ts`): without it a row whose conversation the store
    // lacks — every agy session agentop started — offers no reopen.
    findExactLinks: exactLinksOnDisk,
    // Written once per session, not once per poll — the poller only calls this when the harness's
    // own record disagrees with the registry.
    // The link kind travels WITH the id. Dropping it here would persist a first-sighting claim as
    // though the CLI had been handed that conversation, which is the one thing the field exists to
    // keep apart — see `ManagedSession.conversationLink`.
    // Through `recordProcessLink`, so a conversation another row owns is refused (CROSSBIND) on
    // every link this poller writes, not only on the process route.
    recordConversation: recordProcessLink,
    // The per-process log link — antigravity's only exact answer, and the reason its chat view was
    // permanently empty while its terminal worked. Wired HERE and deliberately not on
    // `cli-session.ts`'s poller: that one is a one-shot command and writes nothing, exactly as it
    // takes no heartbeat.
    readProcessConversation,
    readManagedConversation,
    // Which log a live pid holds open, WITHOUT reading its content — the collision guard's own
    // input (see `sessions-host.ts`'s `createSessionsPoller` doc for `resolveProcessLog`, and
    // `agy-conversation.ts` for what it protects). This is the ONE production caller of
    // `createSessionsPoller` behind the continuous `/api/fleet` poll — the poller `cli-session.ts`
    // and `events/producer.ts` build for a one-shot command / the event daemon pass no
    // `recordConversation` at all, so their procLink write block never runs and they have nothing
    // to guard.
    resolveProcessLog,
    // The same link recovered from the log a FINISHED process left behind — see
    // `readSpawnWindowConversation`. Wired on this poller only, for the reason `recordConversation` is.
    readSpawnWindowConversation,
    // The `/rename` name, persisted so the title survives the process — same once-per-change
    // discipline. See `ManagedSession.harnessName` and `pickTitle`.
    recordHarnessName: (id, name, since) =>
      patchSession(id, { harnessName: name, ...(since !== undefined ? { harnessNameSince: since } : {}) }),
    // Take back a running session whose registry record was lost. Called only with a non-empty
    // list, so a healthy fleet never writes. See `session-adopt.ts` for what may be adopted.
    adoptSessions: async records => { await adoptSessionRecords(records) },
    // ENGINE.MAP F1.2: the harness's own statement of its state, with the `adapter-chat` flag on only.
    adapterState: hostAdapterState,
    tailState: hostTailState,
    // The heavy-lock queue/hold of each managed session: ONE listing per tick, shared with the alert.
    heavyLocks: async () => (await import('./flows/stalled-host')).heavyLockScanner.states(),
  }
}

async function ensureSessionsPoller(): Promise<SessionsPoller> {
  if (sessionsPoller) return sessionsPoller
  listenForTranscriptActivity()
  const backend = await resolveBackend()
  sessionsPoller = createSessionsPoller(sessionsPollerOptions(backend))
  return sessionsPoller
}

/**
 * The ONE fleet poller of this process, behind its hub (`session-hub.ts`). Every reader in the process —
 * `/api/fleet`, `/api/fleet/snapshot`, `/api/fleet/events`, the chat streams, a send's `record()`, the
 * event producer — reads THIS, so the server never runs two pollers (ENGINE.MAP P-01) and never polls
 * once per request (P-02). The engine's fleet view observes every poll passively: it plans nothing
 * while no engine listens (`fleet-hub.ts`), and it no longer depends on which route happened to poll.
 */
let sessionHub: Promise<SessionHub> | null = null
/** The hub's cadence when only the event producer wants it and nothing is moving (see above). */
const HUB_IDLE_POLL_MS = 15_000

export function ensureSessionHub(): Promise<SessionHub> {
  if (!sessionHub) {
    sessionHub = (async () => {
      const poller = await ensureSessionsPoller()
      const hub = createSessionHub({
        poll: async () => withoutExternalRows(await poller.poll(), CAPS.localProcesses), intervalMs: SESSION_POLL_MS,
        // PERF.SLOW: with nobody looking and no turn running, the event producer's poll slows to
        // HUB_IDLE_POLL_MS; any reader, any `working` row or any act brings back the full rate.
        idleIntervalMs: HUB_IDLE_POLL_MS,
        busy: snap => snap.sessions.some(v => v.activity === 'working'),
      })
      // A harness stating a change (a turn ended) is pushed NOW, not at the next tick (flag on only).
      onAdapterStateChange(() => { void hub.refresh().catch(() => {}) })
      const { fleetHub } = await import('./engine/fleet-hub')
      // Only a FRESH reading says anything new: an `unavailable` snapshot is the previous one again.
      hub.observe(snap => { if (!snap.unavailable) fleetHub.observe(snap.sessions, snap.polledAtMs) })
      // Let the recent snapshot reach readers before starting the historical scan.
      if (isServerProcess()) {
        let first = true
        hub.observe(snap => {
          if (!first || snap.unavailable) return
          first = false
          setTimeout(() => {
            if (hub.stats().polls === 1) void hub.refresh().catch(() => {})
          }, 100)
        })
      }
      setProcessSessionHub(hub)
      return hub
    })()
    void sessionHub.catch(() => { sessionHub = null })
  }
  return sessionHub
}

/**
 * The tmux prefix the detach hint names, read ONCE and kept (ENGINE.MAP P-09: it was a `show-options`
 * per fleet poll — 12 to 59 a minute — to learn a value that changes only when somebody edits their tmux
 * config). Re-read after `DETACH_HINT_TTL_MS`, so an edited prefix still reaches the screen.
 */
const DETACH_HINT_TTL_MS = 10 * 60_000
let detachHintCache: { value: Promise<string>; atMs: number } | null = null

function cachedDetachHint(): Promise<string> {
  const nowMs = Date.now()
  if (!detachHintCache || nowMs - detachHintCache.atMs >= DETACH_HINT_TTL_MS) {
    const value = resolveBackend().then(b => b.detachHint()).catch(() => '')
    detachHintCache = { value, atMs: nowMs }
    // A failed read is not remembered for ten minutes.
    void value.then(v => { if (!v && detachHintCache?.value === value) detachHintCache = null })
  }
  return detachHintCache.value
}

/**
 * A refused spawn plan, in words.
 *
 * Mirrors `cli-session.ts`'s explainer rather than sharing it, because that one prints a CLI usage
 * hint and this one goes into a status line — the same facts, addressed to someone looking at a
 * screen rather than at a shell.
 */
export function explainSpawnError(e: SpawnPlanError, s: CliStrings): string {
  switch (e.code) {
    case 'unsupported-harness': return s.sessSpawnUnsupported(e.harness)
    case 'resume-unsupported': return s.sessSpawnNoResume(e.harness)
    case 'resume-id-unusable': return s.sessSpawnNoResumeId(e.harness)
    case 'model-unsupported': return s.sessSpawnNoModel(e.harness)
    case 'effort-unsupported': return s.sessSpawnNoEffort(e.harness)
    case 'unknown-effort': return s.sessSpawnBadEffort(e.harness, e.value, e.accepted)
    case 'unknown-mode': return s.sessSpawnBadMode(e.harness, e.value)
    case 'account-unsupported': return s.sessSpawnNoAccount(e.harness)
    case 'structured-only': return structuredOnlyNotice(e)
  }
}

/**
 * Start one managed session — the ONE path every caller goes through.
 *
 * The wizard, a resume and "open this whole task" differ only in what they put in the request, so
 * they share this rather than each doing their own plan/spawn/register dance. The plan is checked
 * BEFORE anything is spawned, so an unsupported flag is a sentence rather than a session that starts
 * and dies with a usage error on a screen nobody is looking at.
 */
/**
 * The stored fleet arrangement — ALWAYS present, falling back to the defaults.
 *
 * Never absent, and that is the whole point. The screen restores the stored arrangement when one
 * arrives and only starts persisting its own once it has; with an absent value it could not tell
 * "the status has not loaded yet" from "this machine never chose", so on every remount — which is
 * exactly what detaching from a session does — it wrote its DEFAULTS over the arrangement it was
 * about to be handed. The grouping came back to `list` after every attach, twice.
 */
async function sessionViewPref(): Promise<{ sessionView: SessionViewPrefs }> {
  const stored = (await readPreferences()).sessionView
  return { sessionView: stored ?? DEFAULT_SESSION_VIEW }
}

/**
 * How long antigravity's OWN log gets to name a fresh session's conversation before this machine
 * gives up on it for this spawn — see `linkProcessConversationSoon` below.
 *
 * Measured against a live agy 1.2.5: the CLI opens its per-process log and writes `Created
 * conversation …` into it roughly 1-1.5s after spawn — whether or not the folder is one it has ever
 * seen before, and so whether or not the first-run trust dialog is ever answered. Ten attempts a
 * second and a bit apart comfortably outlasts that, with room for a slow machine.
 */
const PROC_LINK_ATTEMPTS = 10
const PROC_LINK_INTERVAL_MS = 1_200

/**
 * The dense sampler's cadence and windows, for a harness that holds its file only while writing
 * (kimi, measured: 10–300 ms per open, several opens in the first ~1.2 s of a turn). 100 ms sees the
 * first burst; the spawn window covers a first prompt typed in once the TUI is drawn (kimi takes
 * ~5 s to draw it on this machine); the activity window is extended by every write the watcher
 * reports, so a burst lives exactly as long as the harness keeps writing, plus a little.
 */
const WHILE_WRITING_INTERVAL_MS = 100
const WHILE_WRITING_SPAWN_WINDOW_MS = 20_000
const WHILE_WRITING_ACTIVITY_WINDOW_MS = 3_000

/** One dense sampling run over this machine's own rows of `harness` — see `sampleProcessLinks`. */
async function sampleLinksFor(harness: HarnessId, deadline: () => number, onlyIds?: ReadonlySet<string>, follow = false): Promise<number> {
  const backend = await resolveBackend()
  // Other live processes of this harness join the collision guard; scanned ONCE per run, because a
  // full `/proc` scan every 100 ms is exactly the cost this loop must not have.
  const { procs } = await scanProcesses().catch(() => ({ procs: [] as HarnessProcess[] }))
  return sampleProcessLinks({
    harness,
    readRegistry,
    listPanePids: () => backend.listPanePids?.() ?? Promise.resolve(undefined),
    resolveProcessLog,
    readProcessConversation,
    recordConversation: recordProcessLink,
    deadline,
    intervalMs: WHILE_WRITING_INTERVAL_MS,
    ...(onlyIds ? { onlyIds } : {}),
    ...(follow ? { follow } : {}),
    otherPids: procs.filter(p => p.harness === harness && p.pid !== undefined).map(p => p.pid!),
  })
}

/** The one write a process-transcript link makes, wherever it was found. */
/**
 * Write a conversation link the poller found; the registry carries the identity-keyed preferences
 * over (`withIdentityPreferences`). REFUSED — and thrown, so every caller reads it as "not linked" — when another
 * row already owns that conversation (`conversationOwnedElsewhere`, CROSSBIND): a second row on one
 * conversation is one session's chat shown under another's name.
 */
function recordProcessLink(sid: string, conversationId: string, link: 'assigned' | 'observed', via?: ConversationLinkReason): Promise<unknown> {
  return linkConversationVerified(
    sid,
    { conversationId, conversationLink: link, ...(via ? { conversationLinkVia: via } : {}) },
    async () => (await resolveBackend()).list(),
  )
    .then(async outcome => {
      if (!outcome.ok && outcome.heldBy) throw new Error(`conversation ${conversationId} is owned by session ${outcome.heldBy}`)
      // Not written: the registry lock could not be taken, so the ownership check never ran. Retried next poll.
      if (!outcome.ok && outcome.contended) throw new Error(`conversation ${conversationId} not linked: registry lock contended`)
      return outcome.ok
    })
}

/**
 * Burst-sample whenever the watcher reports a write under a `while-writing` harness's session tree —
 * the unlinked rows AND the linked rows that follow their process, so a kimi that moved to a new
 * session (`/new`, even on a reopened row) is caught while it writes. One run per harness at a time: a write during a run EXTENDS it rather than starting another.
 * Installed once, by the first poller this process builds — the same process that runs the watcher
 * (`agentop server`); a process with no watcher simply never hears of any activity.
 */
const activityBursts = new Map<HarnessId, { until: number }>()
let activityListening = false
function listenForTranscriptActivity(): void {
  if (activityListening) return
  activityListening = true
  onTranscriptActivity(harness => {
    if (HARNESS_PROCESS_TRANSCRIPTS[harness]?.holds !== 'while-writing') return
    const until = Date.now() + WHILE_WRITING_ACTIVITY_WINDOW_MS
    const running = activityBursts.get(harness)
    if (running) { running.until = until; return }
    const burst = { until }
    activityBursts.set(harness, burst)
    void sampleLinksFor(harness, () => burst.until, undefined, true)
      .catch(() => 0)
      .finally(() => activityBursts.delete(harness))
  })
}

/**
 * Should `linkProcessConversationSoon` run at all for this plan? PURE, so a test can assert the
 * exact gate without spawning anything real — see FIXWAVE 1, Finding 3: the trigger call below was
 * the one piece of this whole fix with no test anywhere, and deleting it left `bun tsc --noEmit`
 * clean and the full server suite green.
 *
 * `true` only where BOTH hold: nothing already settled the link (`assignId`/`resumeId` already
 * stamped a `conversationId` onto the plan — retrying would be pointless, and calling it anyway
 * would cost a `/proc` sweep and a `scanProcesses()` every spawn of every harness, not only
 * antigravity's), and the harness has a `HARNESS_PROCESS_TRANSCRIPTS` entry at all (antigravity, codex,
 * kimi — claude/copilot never reach here because they always have a `conversationId`; gemini and
 * opencode have no entry and would spend the retry's whole budget finding nothing).
 */
export function needsProcessLinkRetry(
  harness: HarnessId,
  conversationId: string | undefined,
): boolean {
  return !conversationId && HARNESS_PROCESS_TRANSCRIPTS[harness] !== null
}

/**
 * Retry the process-log link for ONE freshly spawned row, on this machine's own schedule —
 * fire-and-forget, never awaited by the spawn response.
 *
 * ## Why the ordinary 5s poll is not enough
 *
 * `readProcessConversation` is this harness's ONLY chance at an exact link (see
 * `HARNESS_PROCESS_TRANSCRIPTS` — antigravity has no `assignId` and no session record of its own), and it
 * is a `/proc/<pid>/fd` read: once the process exits, the chance is gone forever, and nothing can
 * recover it after the fact (see `session-view.ts`'s `metricsOf`, which refuses to guess one back
 * from a directory). That chance was being handed entirely to whichever browser tab happened to be
 * polling `/api/fleet` — and a short-lived session (killed at agy's own first-run trust dialog, or
 * simply closed) can end before that tab's next tick, OR before it ever polls at all: the wizard's
 * own `waitForRow` stops the INSTANT the new row appears in a fleet read, which is often under a
 * second after spawn — well before agy has written the line this reads (measured ~1-1.5s). Reported
 * as a session started from the web whose chat pane never has anything to show, and that cannot be
 * reopened once it ends, both are this: the window this file owns is the whole of the fix, because
 * nothing downstream can recover a link this machine never captured.
 *
 * So this machine gives the process its own several seconds, independent of any client — a session
 * created from `agentop session batch`, with no browser open at all, gets exactly the same chance a
 * dashboard tab would have given it.
 *
 * ## FIXWAVE 1, Finding 1 — the collision guard applies HERE too, and matters more here
 *
 * agy names its log by SECOND, so a `session batch` launch — several antigravity rows spawned
 * together, each running this exact loop — is precisely the shape that collides: two of them can
 * share one log file, and (measured live) that file's content is not reliably preserved for both
 * writers. This loop's whole reason to exist is checking EARLIER than the ordinary poll, which
 * makes the collision window, not just the fix's own target window, more likely to be hit here —
 * so every attempt re-resolves EVERY live process-log-capable process this machine can see
 * (`scanProcesses`, not only this row) and refuses rather than trusts a shared log, exactly as the
 * poll loop now does.
 */
function linkProcessConversationSoon(id: string, harness: HarnessId): void {
  const source = HARNESS_PROCESS_TRANSCRIPTS[harness]
  if (!source) return
  // A harness that holds its file only while WRITING (kimi) is invisible to a read every 1.2 s: it
  // is sampled densely instead, for long enough to cover a first prompt typed in after its TUI is up.
  if (source.holds === 'while-writing') {
    const until = Date.now() + WHILE_WRITING_SPAWN_WINDOW_MS
    void sampleLinksFor(harness, () => until, new Set([id])).catch(() => 0)
    return
  }
  void (async () => {
    for (let attempt = 0; attempt < PROC_LINK_ATTEMPTS; attempt++) {
      await new Promise(r => setTimeout(r, PROC_LINK_INTERVAL_MS))
      // Read back first: an ordinary poll (this machine's own, or one this loop already ran) may
      // have already linked it, and a row that is retired (reopened, or its process ended and
      // something else took the id) is no longer this loop's to touch.
      const row = (await readRegistry().catch(() => [])).find(m => m.id === id)
      if (!row || row.conversationId) return
      const managedConversation = await readManagedConversation(harness, id)
      if (managedConversation) {
        try {
          await recordProcessLink(id, managedConversation, 'assigned', 'process-log')
          return
        } catch { continue } // retry if the registry write failed
      }
      const backend = await resolveBackend()
      const panePids = await backend.listPanePids?.().catch(() => undefined)
      const pid = panePids?.get(id)
      if (!pid) continue

      // THE COLLISION GUARD — see the header above. Every live process-transcript-capable pid this
      // machine can see, ours included, resolved to its file BEFORE any content is read, and compared
      // by the process that HOLDS it (a codex shim and its native binary are one holder).
      const candidates = new Map<number, HarnessId>([[pid, harness]])
      const { procs } = await scanProcesses().catch(() => ({ procs: [] }))
      for (const p of procs) {
        if (p.pid !== undefined && HARNESS_PROCESS_TRANSCRIPTS[p.harness]) candidates.set(p.pid, p.harness)
      }
      const logByPid = new Map<number, ProcessTranscriptFile | null>()
      const keyByHolder = new Map<number, string | null>()
      await Promise.all([...candidates].map(async ([candPid, candHarness]) => {
        const resolved = await resolveProcessLog(candHarness, candPid).catch(() => null)
        logByPid.set(candPid, resolved)
        if (resolved) keyByHolder.set(resolved.holder, collisionKey(candHarness, resolved))
      }))
      const own = logByPid.get(pid)
      if (own && holderCollisions(keyByHolder).has(own.holder)) continue // refuse; retry next tick

      const linked = await linkProcessConversation({
        id, harness, pid,
        knownLog: logByPid.get(pid),
        readProcessConversation,
        recordConversation: recordProcessLink,
      }).catch(() => false)
      if (linked) return
    }
  })()
}


/** The registry row for a session about to be spawned — everything known before the process exists. */
async function spawnRow(a: {
  id: string
  spawnedAt: string
  req: { harness: HarnessId; cwd: string; label?: string; task?: string; taskId?: string; attemptId?: string; parentSessionId?: string; parentConversationId?: string; mode?: CanonicalMode; inherit?: ManagedSession; ownerSession?: unknown }
  pendingContext?: string
  /** Per-session autonomous mode, already resolved (explicit request, else inherited / the replaced row's). */
  away?: boolean
  model?: string
  effort?: string
  /** PLAN.ACCOUNTS D3: the account this session runs on, stamped once (immutable). */
  accountId?: string
  bornLink: Partial<ManagedSession> | null | undefined
  /** Who wrote the first prompt when a verified session did (`promptOrigin.ts`). */
  promptOrigin?: import('@agentistics/core').PromptOrigin | undefined
}): Promise<ManagedSession> {
  const { id, spawnedAt, req, model, effort, bornLink, pendingContext, away, accountId, promptOrigin } = a
  return {
    id,
    harness: req.harness,
    cwd: req.cwd,
    createdAt: spawnedAt,
    // Stamped at birth, not left to the first heartbeat: a session started and lost inside the same
    // minute would otherwise carry no evidence it was ever alive, and would sit out the very crash
    // it was part of. See `crash-group.ts`.
    lastSeenMs: Date.now(),
    // The replaced row's identity first, so anything the request states explicitly wins below.
    ...inheritedIdentity(req.inherit),
    ...(model ? { model } : {}),
    ...(effort ? { effort } : {}),
    ...(req.mode ? { mode: req.mode } : {}),
    ...(req.label ? { label: req.label } : {}),
    ...(req.ownerSession ? { origin: 'engine' as const } : {}),
    ...(req.task ? { task: req.task } : {}),
    // Stamped at SPAWN — the one moment the association is a fact. See `ManagedSession.taskId`.
    ...(req.taskId ? { taskId: req.taskId } : {}),
    ...(req.attemptId ? { attemptId: req.attemptId } : {}),
    ...(req.parentSessionId ? { parentSessionId: req.parentSessionId } : {}),
    ...(req.parentConversationId ? { parentConversationId: req.parentConversationId } : {}),
    ...(pendingContext ? { pendingContext } : {}),
    ...promptOriginField(promptOrigin),
    // Resolved by the caller; `false` drops an `away` the replaced row carried (an explicit off).
    ...(away === true ? { away: true } : {}),
    ...(away === false ? { away: undefined } : {}),
    ...(accountId ? { accountId } : {}),
    // Recorded at the one moment it is certain — the harness was just handed this id, or we asked
    // it to reopen this conversation.
    ...(bornLink ?? {}),
    // Which repository this directory is in, while the directory is provably there.
    ...(await recordedRepo(req.cwd)),
  }
}
/**
 * RES.1 — this process's spawn queue (`spawn-queue.ts`), created on first use. In the server it is
 * also registered for `/api/resources`, where the panel lists it and can cancel an entry.
 */
type QueuedSpawnRequest = { req: Parameters<typeof spawnManaged>[0]; lang: CliLang }
let queueSingleton: ReturnType<typeof createSpawnQueue<QueuedSpawnRequest>> | null = null
function spawnQueue(): ReturnType<typeof createSpawnQueue<QueuedSpawnRequest>> {
  if (queueSingleton) return queueSingleton
  queueSingleton = createSpawnQueue<QueuedSpawnRequest>({
    admit: async () => admitSpawn(await readSpawnBudget(), 1).admit,
    start: async q => {
      const r = await spawnManaged(q.req, cliStrings(q.lang), q.lang)
      // The same post-spawn step the direct path runs (folder, board filing, hand-off inheritance).
      if (q.req.afterStart) return q.req.afterStart(r)
      return r
    },
    notify: n => {
      if (!isServerProcess()) return
      void import('./sse').then(m => m.broadcastNotification(n)).catch(() => {})
    },
  })
  registerSpawnQueue(queueSingleton)
  return queueSingleton
}

function queuedSentence(position: number, lang: CliLang): string {
  return lang === 'pt'
    ? `Sem espaço agora — a sessão entrou na fila (posição ${position}) e inicia sozinha quando houver memória; cancele em Hardware → Recursos.`
    : `No room right now — the session is queued (position ${position}) and starts by itself when memory frees; cancel it in Hardware → Resources.`
}

/** The row as written, with the row it replaces (QA F8). */
function withSupersedes<T extends object>(row: T, replaced: string | undefined): T {
  return replaced ? { ...row, supersedes: replaced } : row
}

export async function spawnManaged(req: {
  localShell?: boolean
  harness: HarnessId
  cwd: string
  attach: boolean
  /**
   * F2.0 — `web` / `background` may run structured (`structured-route.ts`). Absent: `background` when
   * nobody attaches (`spawnOriginOf`), a TUI when a person does.
   */
  origin?: 'web' | 'terminal' | 'background'
  resumeId?: string
  /** V-OPENCODE.2 — open a FORK of this conversation (structured drivers that declare `fork`). */
  forkOf?: string
  prompt?: string
  model?: string
  effort?: string
  /** Explicit false disables the agentistics MCP for an own-agent structured session. */
  mcp?: boolean
  /** MODE.EVERYWHERE — the permission mode to start in (see `SpawnRequest.mode`). */
  mode?: CanonicalMode
  label?: string
  task?: string
  /** See `ManagedSession.taskId`: recorded at spawn, the one moment it is a fact. */
  taskId?: string
  /**
   * Task/subtask the session is being created FOR, ids only — told to the harness in its context.
   * Deliberately not `taskId`: that one is stamped on the row at spawn, while the web files the
   * session itself right after (and a filing under a subtask must not find a task stamp already
   * there).
   */
  contextTaskId?: string
  contextSubtaskId?: string
  /** The managed id of the session that is starting this one (`ManagedSession.parentSessionId`). */
  parentSessionId?: string
  /** The caller proved it is `parentSessionId`; only then is a leader origin recorded. */
  parentVerified?: boolean
  parentConversationId?: string
  handoff?: boolean
  /** A hand-off-book passage (server-set): no spawn-time re-root / retire; the book confirm retires. */
  bookPassage?: boolean
  /** CONTA.TROCA — the row an account/harness switch replaces: the gate judges it as a reopen (same work, same filing). */
  switchFrom?: string
  role?: 'leader' | 'worker'
  /** DSL.TIPO-SESSAO — an agent's delegation through the engine (`engine-delegate.ts`): gate door `engine`. */
  spawnDoor?: 'engine'
  /**
   * engine-api 1.31 — the OWNER's own session an engine opens (`fleet.openOwnerSession`): STRUCTURED only (a TUI is refused,
   * never started), opened with the engine's own context and MCP servers instead of the host's briefing, the row marked
   * `origin: 'engine'`. In-process only.
   */
  ownerSession?: { instructions?: { text: string; block: string }; mcp?: readonly import('@agentistics/engine-api').StructuredMcpServer[] }
  gateTaskId?: string
  gateSubtaskId?: string
  /** Per-session autonomous mode: on, off, or inherit a verified away parent's (absent = inherit). */
  away?: boolean | 'inherit'
  attemptId?: string
  /** The row this spawn REPLACES: its identity (`inheritedIdentity`) is born into the new row. */
  inherit?: ManagedSession
  /**
   * Start even if the memory budget refuses. The refusal it overrode still travels on the result
   * (`overridden`/`note`) — nothing is admitted silently. See `spawn-admission.ts`.
   */
  force?: boolean
  /**
   * RES.1 — on a memory refusal, QUEUE the spawn to start by itself when room frees (the default)
   * rather than failing. `false` keeps the old refusal; a caller that is itself a batch or a reopen
   * gates the whole set and never queues one row of it.
   */
  queue?: boolean
  /**
   * Set ONLY by a caller that already accounted for this spawn's cost in its OWN admission check:
   * `reopenEntries` gates the WHOLE set it is about to spawn before this is ever called (so
   * re-checking here per row would either double-refuse a batch that was already admitted whole, or
   * silently shrink an admitted batch one row at a time), and the takeover branch of
   * `resumeSessionLocked` has just ENDED the process this spawn replaces — the net memory cost of
   * proceeding is ~zero, and refusing here would destroy the very session the user asked to bring
   * back, which is worse than never having gated it. Every other caller leaves this unset and is
   * gated normally.
   */
  skipAdmission?: boolean
  /**
   * Post-spawn filing/inheritance for a caller that needs it. `spawnManaged` never calls it: the
   * caller runs it on the direct result, and the spawn queue runs it when a QUEUED launch completes.
   */
  afterStart?: (r: SpawnSessionResult) => Promise<SpawnSessionResult>
  /** multi-account: see `SpawnSessionRequest.account`. */
  account?: { env: Record<string, string>; loginArgv?: string[] }
  /** PLAN.ACCOUNTS D3: see `SpawnSessionRequest.accountId`. A reopen (`inherit`) keeps the row's own. */
  accountId?: string
  /** PLAN.ACCOUNTS D3: a VERIFIED agent is asking (see `SpawnSessionRequest.callerVerified`). */
  callerVerified?: boolean
}, s: CliStrings, lang: CliLang): Promise<SpawnSessionResult> {
  // E-PUB-1 r2: the ONE point every start passes through (new, nay, hand-off, resume, reopen, fork,
  // queued spawns, an engine's delegation) — the runtime's harness list is judged here, below them all.
  const outOfScope = harnessScopeMessage(req.harness)
  if (outOfScope) return { ok: false, message: outOfScope }
  const backend = await resolveBackend()
  const blocked = await backend.unavailable()
  if (blocked) return { ok: false, message: blocked }

  if (req.inherit) {
    const { planReopenCwd, liveIdsOf } = await import('./sessions/spawn-filing-io')
    const { refusalText } = await import('./sessions/spawn-row')
    const cwdPlan = await planReopenCwd({ ...req.inherit, cwd: req.cwd }, { liveIds: await liveIdsOf(backend) })
    if (!cwdPlan.ok) return { ok: false, message: refusalText(cwdPlan) }
  }

  // PLAN.ACCOUNTS D3 — the account is IMMUTABLE: a reopen runs in the replaced row's root (its
  // transcript exists only there), whatever the request or the flag says now. A fresh spawn's
  // account was chosen and checked by the caller (`spawn-account.ts`); it is re-read here so a
  // root removed in between refuses in words instead of starting somewhere else.
  // An agent is held to the hidden-account rule here too, including a row with no account (the
  // default root's login) — the one check every door ends in.
  const accountId = req.inherit ? req.inherit.accountId : req.accountId
  let accountRoot: string | null | undefined
  if (accountId || req.callerVerified) {
    const { recordedSpawnAccount } = await import('./sessions/spawn-account-io')
    const decided = await recordedSpawnAccount(accountId, { agentCaller: req.callerVerified === true, harness: req.harness })
    if (!decided.ok) return { ok: false, message: await (await import('./sessions/spawn-account-io')).spawnRefusalText({ reason: decided.reason, detail: decided.detail, lang: lang === 'pt' ? 'pt' : 'en', reopen: !!req.inherit, agentCaller: req.callerVerified === true, harness: req.harness }), accountRefusal: decided.reason }
    accountRoot = decided.account?.root
  }

  // DSL.TIPO-SESSAO — the spawn gate FIRST, before the memory admission and its queue (QA F7): a request it refuses is
  // never queued. It decides the role BEFORE anything is written: a web spawn without a parent stays
  // unassigned (the owner's), a parent makes a worker, a hand-off a leader; a session asking with no decidable or a
  // contradictory role is refused in plain words and nothing is created.
  const { spawnGate } = await import('./sessions/spawn-gate')
  // The role the resumed/reopened conversation already has: an explicit role that contradicts it is refused NOW, before
  // any spawn, instead of a healthy session being stopped after it (QA F6).
  // A reopened worker has a NEW managed id; its role is stored under the conversation, so the parent row is resolved
  // and both keys are tried (same lookup the host door's `handoffKeepsRole` uses).
  const inheritedRole = req.handoff && req.parentSessionId
    ? await (async () => {
        const parentRow = (await readRegistry().catch(() => [])).find(r => r.id === req.parentSessionId)
        return storedRoleFor([parentRow?.conversationId, req.parentSessionId]).catch(() => undefined)
      })()
    : (req.inherit || req.resumeId) ? await storedRoleFor([req.resumeId, req.inherit?.conversationId, req.inherit?.id]).catch(() => undefined) : undefined
  const gate = await spawnGate({
    // An account/harness switch (`switchFrom`) is the SAME piece of work moving on, like a reopen: it keeps the filing
    // the row had, so a leader filed on a subtask is not refused as `leader_on_subtask` (owner, 2026-10-30).
    door: req.spawnDoor === 'engine' ? 'engine' : req.handoff ? 'handoff' : (req.inherit || req.switchFrom) ? 'reopen' : 'fleet-spawn',
    // The engine is an in-process caller (an agent's delegation): never the owner.
    // A session only when PROVEN (`parentVerified`); an unproven parent link is the owner filing a worker under it (QA F4).
    requestedBy: req.spawnDoor === 'engine' ? { kind: 'engine' } : req.parentSessionId && req.parentVerified ? { kind: 'session', id: req.parentSessionId } : { kind: 'owner' },
    harness: req.harness,
    ...(req.role ? { role: req.role } : {}),
    ...(req.label && hasRolePrefix(req.label) ? { leaderPrefix: true } : {}),
    ...(req.parentSessionId ? { parentId: req.parentSessionId } : {}),
    ...((req.gateTaskId ?? req.taskId) ? { taskId: (req.gateTaskId ?? req.taskId)! } : {}),
    ...((req.gateSubtaskId ?? req.contextSubtaskId) ? { subtaskId: (req.gateSubtaskId ?? req.contextSubtaskId)! } : {}),
    ...(req.label ? { title: req.label } : {}),
    ...(inheritedRole ? { inheritedRole } : {}),
  })
  if (!gate.ok) return { ok: false, message: gate.reason }

  // THE GATE — before anything is spawned or written to the registry. A session that has already
  // been started cannot be un-started, so this has to run first, not merely early.
  let admittedWith: string | null = null
  if (!req.skipAdmission) {
    const admission = admitSpawn(await readSpawnBudget(), 1, { force: req.force })
    if (!admission.admit) {
      const refusal = admission.refusal
      // RES.1 — wait for room instead of failing. A queued spawn never attaches (nobody is waiting
      // at a terminal when it finally starts) and skips the gate when it runs, because the queue's
      // own tick has just asked it.
      const queued = req.queue !== false
        ? spawnQueue().enqueue(`${req.harness} · ${req.cwd}`, { req: { ...req, attach: false, skipAdmission: true, queue: false }, lang })
        : null
      if (queued) {
        return {
          ok: false,
          message: `${queuedSentence(queued.position, lang)} ${admissionMessage(refusal, lang)}`,
          admission: admissionRefusalBody(refusal, lang),
          queued,
        }
      }
      return {
        ok: false,
        message: admissionMessage(refusal, lang),
        admission: admissionRefusalBody(refusal, lang),
      }
    }
    admittedWith = admissionOverrideNote(admission, lang)
  }
  provisionMark('gate', 'spawn gate + memory admission')

  // A REOPEN keeps the model and effort the replaced row was started with — `claude --resume <id>`
  // otherwise comes back on the global default, so a Sonnet worker returned as Opus. Anything the
  // request states explicitly wins.
  const launch = req.resumeId ? inheritedLaunch(await withEffectiveModel(req.inherit), req.harness) : {}
  const model = req.model ?? launch.model
  const effort = req.effort ?? launch.effort
  // Minted BEFORE the plan: the agentistics context tells the harness its own session id.
  const id = newSessionId()
  provisionNote({ id })
  const offeredConversationId = randomUUID()
  const role = gate.role
    ? await ensureSpawnRole([req.resumeId, req.inherit?.id, req.inherit?.conversationId, offeredConversationId, id], gate.role, undefined, await spawnRoleOriginFor(req.parentSessionId, req.parentVerified === true))
    : undefined
  // The parent's conversation id, read from the registry at spawn: stable across the parent's reopens.
  // A hand-off names its predecessor exactly; every other spawn follows a predecessor's hand-off to its successor.
  const handoffParentForLink = req.handoff && req.parentSessionId
    ? (await readRegistry().catch(() => [] as ManagedSession[])).find(m => m.id === req.parentSessionId)
    : undefined
  const parentLink = req.handoff && inheritedRole === 'worker' && handoffParentForLink
    ? {
        ...(handoffParentForLink.parentSessionId ? { parentSessionId: handoffParentForLink.parentSessionId } : {}),
        ...(handoffParentForLink.parentConversationId ? { parentConversationId: handoffParentForLink.parentConversationId } : {}),
      }
    : req.parentSessionId ? await parentLinkOf(req.parentSessionId, { followHandoff: !req.handoff }) : {}
  const storedContextRole = role
    ? { role }
    : await resolveContextRole(id, req.resumeId, req.inherit?.id, req.inherit?.conversationId, offeredConversationId)
  // A reopen keeps the replaced row's own away flag unless the request states one.
  const away = req.away === undefined && req.inherit
    ? req.inherit.away === true
    : await resolveSpawnAwayFor(req.away, req.parentSessionId, req.parentVerified === true)
  // AUTONOMOUS MODE: while on, the session is born in no-questions unless the caller named a mode.
  const mode = (await resolveAutonomousMode(req.harness, req.mode, away, launch.mode)).mode
  // HANDOFF.RELAY: a leader hand-off's successor is briefed with what the owner said to the
  // predecessor and the predecessor's last reply, so a hand-off can never swallow an answer.
  const handoffParentRow = handoffParentForLink
  const relay = handoffParentRow
    ? await import('./sessions/handoff-relay-io').then(m => m.captureHandoffRelay(handoffParentRow)).catch(() => undefined)
    : undefined
  const ctx = buildSpawnContext(await withPassagem(await withCustodyQueue(await withOwnerRequests({
      ...(relay ? { handoffRelay: relay.section } : {}),
      ...(req.handoff ? { handoffTakeover: true } : {}),
      ...(await resolveContextAway(away)),
      ...(await resolveContextBrowser(req.harness)),
      sessionId: id,
      cwd: req.cwd,
      harness: req.harness,
      lang,
      ...(await resolveContextTask(req.contextTaskId ?? req.taskId, req.contextSubtaskId, req.task)),
      ...(await resolveContextParent(req.parentSessionId ?? req.inherit?.parentConversationId ?? req.inherit?.parentSessionId)),
      ...storedContextRole,
    })), !!req.handoff))
  const logFile = managedProcessLogPath(req.harness, id, AGENTISTICS_DATA_DIR)
  const planned = planSpawn({
    harness: req.harness,
    cwd: req.cwd,
    ...(logFile ? { logFile } : {}),
    ...(req.resumeId ? { resumeId: req.resumeId } : {}),
    context: ctx,
    ...(req.prompt ? { prompt: req.prompt } : {}),
    ...(model ? { model } : {}),
    ...(effort ? { effort } : {}),
    ...(mode ? { mode } : {}),
    // Offered for a FRESH session; `planSpawn` applies it only where the CLI accepts one and reports
    // back what it actually did. A resume ignores it — that conversation already has an id.
    conversationId: offeredConversationId,
    ...(accountRoot !== undefined ? { account: { root: accountRoot } } : {}),
  }, await spawnCapabilities(req.harness))
  if (!planned.ok) return { ok: false, message: explainSpawnError(planned.error, s) }
  provisionMark('plan')
  if (req.account) applyAccountToPlan(planned.plan, req.account)
  const claudeConfigRoot = planned.plan.env?.CLAUDE_CONFIG_DIR
  if (req.harness === 'claude' && claudeConfigRoot && !req.account?.loginArgv) {
    try {
      await ensureClaudeProjectTrusted(claudeConfigRoot, req.cwd)
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      return {
        ok: false,
        message: lang === 'pt'
          ? `Não foi possível confiar na pasta do Claude antes de iniciar: ${detail}`
          : `Could not trust the Claude folder before starting: ${detail}`,
      }
    }
  }

  // THE BINARY MUST BE REACHABLE FROM HERE. The pane is spawned with THIS process's PATH (see
  // `newSessionArgs`), so `Bun.which` answers exactly what the pane's exec will find — and a
  // server whose PATH cannot reach the harness (a systemd unit that predates `Environment=PATH`)
  // otherwise spawns a pane that dies in the same second, silently, since a failed `execvp` inside
  // tmux prints nothing. Refused here, before any row exists, with the PATH named.
  adoptUserBinOnPath()
  const bin = planned.plan.argv[0]
  if (bin && !hostWhich(bin, { PATH: process.env.PATH ?? '', negativeTtlMs: 30_000 })) {
    return { ok: false, message: s.sessNotOnPath(bin, process.env.PATH ?? '') }
  }

  // Stamped BEFORE the launch, for the reason `cli-session.ts` records at its own two spawn sites:
  // `planFirstSightingClaims` asks whether a conversation began AFTER we spawned, and a timestamp
  // taken once the call has returned can already be later than the conversation the child opened.
  const spawnedAt = new Date().toISOString()
  // THE ROW IS WRITTEN BEFORE THE SESSION EXISTS. The backend hosts the pane the moment `spawn`
  // returns and the fleet poll lists whatever it hosts, so a row written after the launch settle
  // window (`spawnDeath`) left a hosted-but-unregistered session on screen as "unregistered session
  // <id>" for seconds — the placeholder `control-session.ts` keeps for sessions started OUTSIDE
  // agentop. Born linked — see `born-link.ts` for the window a patch-afterwards left open.
  const bornLink = bornConversationLink(planned.plan.conversationId, req.resumeId)
  // TEAM LINK (`team-links.ts`): a leader — explicit, a hand-off successor, a reopened leader — is born
  // at the root; everyone else is the (current) caller's child.
  // QA F8 — `supersedes` is part of the row as it is written (a reopen with a new managed id keeps its team), never a later patch.
  const bornRole = req.handoff ? (inheritedRole ?? 'leader') : storedContextRole.role
  await addSession(withSupersedes(rootIfLeader(await spawnRow({ id, spawnedAt, req: {
    ...req, ...(mode ? { mode } : {}),
    ...(parentLink.parentSessionId ? { parentSessionId: parentLink.parentSessionId } : {}),
    ...(parentLink.parentConversationId ? { parentConversationId: parentLink.parentConversationId } : {}),
  }, model, effort, bornLink, pendingContext: pendingContextFor(planned.plan, ctx), away, ...(accountId ? { accountId } : {}), promptOrigin: req.resumeId ? undefined /* a reopen marks nothing new: the replaced row's origin arrives through inheritedIdentity */ : promptOriginOf({ prompt: req.prompt, parentSessionId: req.parentSessionId, verified: req.parentVerified === true, handoff: req.handoff }) }), bornRole, req.bookPassage === true), req.inherit && req.inherit.id !== id ? req.inherit.id : undefined))
  // A worker must be filed before its process can receive the first prompt.
  if (req.contextTaskId) {
    const { configureSpawn } = await import('./sessions/spawn-configuration')
    const configuration = await configureSpawn({ taskId: req.contextTaskId, subtaskId: req.contextSubtaskId }, { id, conversationId: bornLink?.conversationId })
    if (!configuration.ready) {
      await removeSession(id)
      return { ok: false, configuration, message: `Not started: board filing pending (${configuration.pending.map(p => p.reason).join('; ')}).` }
    }
  }
  if (req.inherit) {
    await rekeyStoredRole(
      [req.inherit.id, req.inherit.conversationId, req.resumeId],
      [id, planned.plan.conversationId],
    )
  }
  if (bornRole === 'leader') {
    const title = req.label ?? req.inherit?.label ?? req.task ?? `${req.harness}/${basename(req.cwd)}`
    await applyRoleTitle(id, title, bornRole, lang)
  }
  // A REOPEN keeps the replaced row's mute. A session linked to a conversation is muted under that
  // conversation, which the new row keeps; one with no link (codex, kimi, gemini…) was muted under its
  // managed id, which changes here, so the mute moves to the new id or it would silently come undone.
  // A reopen is usually born linked (it resumes a conversation), so the new key is that conversation.
  const reopenKey = reopenRekeyTarget(req.inherit, bornLink?.conversationId, id)
  if (req.inherit && reopenKey) {
    await rekeyMutedSession(req.inherit.id, reopenKey).catch(() => {})
    // Same for its folder: filed under the old managed id, which this reopen retires.
    await rekeyFolderMember(req.inherit.id, reopenKey).catch(() => {})
  }
  // A launch that fails takes its row with it: no row is ever left for a pane that is not there.
  const abandon = () => removeSession(id).catch(() => {})
  provisionMark('spawn')
  await writeContextFile(planned.plan)
  try {
    if (logFile) await mkdir(dirname(logFile), { recursive: true, mode: 0o700 })
    await backend.spawn({
      localShell: req.localShell,
      id,
      cwd: req.cwd,
      argv: planned.plan.argv,
      ...(planned.plan.env ? { env: planned.plan.env } : {}),
      ...(planned.plan.unsetEnv ? { unsetEnv: planned.plan.unsetEnv } : {}),
      // Deliver the initial prompt once the harness is ready (see `initial-prompt.ts`). The harness's
      // screen rules ride along so the backend can tell an idle prompt from a startup dialog.
      ...(planned.plan.initialPrompt
        ? { initialPrompt: { ...planned.plan.initialPrompt, ...(rulesFor(req.harness) ? { rules: rulesFor(req.harness)! } : {}) } }
        : {}),
      // F2.0 — the same spawn in a structured driver's terms; tmux ignores it (`structured-backend.ts`).
      structured: (intent => req.ownerSession ? ownerStructuredIntent(intent, req.ownerSession) : intent)(structuredIntentOf({ ...req, ...(mode ? { mode } : {}), origin: spawnOriginOf(req.origin, req.attach) }, {
        model, effort, ctx, mcp: req.mcp === false ? undefined : { ...agentisticsMcpLaunch(), env: { AGENTISTICS_API: `http://localhost:${PORT}` } },
        // The language of the screen that asked (the host is built per request language): QA F2.
        lang: lang === 'pt' ? 'pt' : 'en',
        // The driver applies it only where its declaration says the protocol assigns ids; the row is
        // linked by what the protocol then STATES (`onConversation`), never by this offer.
        conversationId: offeredConversationId,
      })),
      ...(planned.plan.modeNeedsProtocol ? { modeNeedsProtocol: planned.plan.modeNeedsProtocol } : {}),
    })
  } catch (e) {
    await abandon()
    // A SessionNotice (a harness too old, a fork that cannot happen) carries its own Portuguese sentence.
    const reason = e instanceof SessionNotice && lang === 'pt' && e.pt ? e.pt : e instanceof Error ? e.message : String(e)
    return { ok: false, message: s.sessSpawnFailed(reason), ...(e instanceof SessionNotice && e.action ? { action: e.action } : {}) }
  }

  // `spawn` returning is not evidence anything is RUNNING — tmux's contract is "I made you a
  // session". A dead pane is killed and its row removed, so the failure is the answer the caller
  // gets. Fresh sessions use the full startup window to catch slower argument rejections;
  // resumes retain the shorter exec check and do not change fresh-spawn health.
  // SESSAO.PROVISIONAMENTO-VISIVEL — a structured session has no pane to watch (`settleWindowMs`): no five-second wait.
  const settleMs = settleWindowMs({ structured: backend.isStructured?.(id) === true, resume: !!req.resumeId })
  provisionMark('spawned', settleMs === 0 ? 'structured' : 'tmux')
  // It started: the harness's spawn health is recorded as it would have been at the end of the watch.
  if (settleMs === 0 && !req.resumeId) noteFreshSpawn(req.harness, undefined, Date.now())
  const died = settleMs === 0 ? undefined : await spawnDeath(backend, id, settleMs, req.resumeId ? undefined : req.harness)
  provisionMark('settled', died ? 'died' : 'alive')
  if (died) {
    const fallback = (await readRegistry().catch(() => [])).find(row => row.id === id)?.provisionFallback
    await backend.kill(id).catch(() => {})
    await abandon()
    const message = bin && execFailed(died, bin)
      ? s.sessNotOnPath(bin, process.env.PATH ?? '')
      : req.harness === 'codex' ? codexStartupFailure(await readHarnessVersion('codex'), died.status)
      : died.message ? s.sessDiedAtSpawn(died.message) : s.sessDiedAtSpawnStatus(died.status)
    return { ok: false, message: fallback ? `${lang === 'pt' ? 'O início do chat falhou' : 'Chat start failed'} (${fallback.firstRefusal}${fallback.secondRefusal ? `; ${fallback.secondRefusal}` : ''}). ${message}` : message }
  }
  // An owner session is spoken to through the structured protocol and nothing else: a harness that came up as a TUI (no
  // driver, the flag off) is stopped and the start refused — the engine then keeps its private conversation.
  if (req.ownerSession && backend.isStructured?.(id) !== true) {
    await backend.kill(id).catch(() => {})
    await removeSession(id).catch(() => {})
    return { ok: false, message: lang === 'pt' ? 'Este computador não abre esta sessão pelo protocolo estruturado do harness.' : 'This machine cannot open this session over the harness\'s structured protocol.' }
  }
  if (bornRole) await markRoleDelivered([planned.plan.conversationId, id], bornRole)
  // DSL.TIPO-SESSAO — the row is born with the gate's role or the spawn is undone (never a session without its role).
  if (gate.role) {
    const { verifyBornRole } = await import('./sessions/spawn-gate')
    const born = await verifyBornRole([planned.plan.conversationId, offeredConversationId, id], gate.role, {
      stored: storedRoleFor, ensure: async (k, r) => ensureSpawnRole(k, r, undefined, await spawnRoleOriginFor(req.parentSessionId, req.parentVerified === true)),
    })
    if (!born) {
      await backend.kill(id).catch(() => {})
      await abandon()
      return { ok: false, message: `The session started but its role (${gate.role}) could not be recorded, so it was stopped — try again.` }
    }
  }
  if (handoffParentRow && inheritedRole !== 'worker' && !req.bookPassage) {
    // Link both rows, move the predecessor's whole team here, keep this leader at the root, retire the predecessor.
    await import('./sessions/team-links-io').then(m => m.completeLeaderHandoff(handoffParentRow.id, id, relay, handoffParentRow.handoffSeq)).catch(() => {})
  }
  // A reopen (new managed id for the same session) keeps its team: children follow the new row.
  if (req.inherit && req.inherit.id !== id && !handoffParentRow) {
    await import('./sessions/team-links-io').then(m => m.completeReopenReparent(req.inherit!.id, id)).catch(() => {})
  }

  // F2.0 — a STRUCTURED session got the opening context from its driver (its declared channel), so a
  // first-message context left pending for the TUI must not be prepended to its first prompt again.
  if (backend.chatOf?.(id) && pendingContextFor(planned.plan, ctx)) await patchSession(id, { pendingContext: null }).catch(() => {})

  // Give this harness's one exact-link chance its own several seconds, independent of whichever
  // client happens to be polling — see the header above `linkProcessConversationSoon`.
  if (needsProcessLinkRetry(req.harness, bornLink?.conversationId)) {
    linkProcessConversationSoon(id, req.harness)
  }

  const convId = planned.plan.conversationId ?? req.resumeId
  const liveBackend = await backend.list().catch(() => null)
  const backendIds = liveBackend ? new Set(liveBackend.map(b => b.id)) : null
  await retireFallenSessions({
    newSessionId: id,
    conversationId: convId,
    cwd: req.cwd,
    harness: req.harness,
    backendIds,
  })

  const name = req.label ?? id
  // The override note is kept as its OWN field rather than folded into `message`: `message` is the
  // one-line status the shell prints, and a caller (the web UI, the wizard) that wants to say "this
  // is why the check was overridden" needs that sentence separate from "session X started".
  const overrideExtra = admittedWith ? { overridden: true as const, note: admittedWith } : {}
  if (!req.attach) return { ok: true, id, message: s.sessStartedBg(name), ...overrideExtra }
  return {
    ok: true,
    id,
    message: s.sessStarted(name),
    ticket: { argv: backend.attachCommand(id), detachHint: await backend.detachHint(), label: name },
    ...overrideExtra,
  }
}

/**
 * Reopen a SET of registry rows in the background — the one implementation behind both "open the
 * whole task" and "reopen everything that fell".
 *
 * The two differ only in how the set is chosen: a task is a name the user filed sessions under, a
 * fall is a timestamp `crash-group.ts` matched them on. Everything after that — which rows are left
 * alone, which are not resurrected, which are skipped and counted, and the retiring of every row
 * that is replaced — is `planTaskReopen`, and writing it twice is exactly the drift that module was
 * extracted to end.
 */
/**
 * End the assistant process holding a conversation, so the same conversation can be reopened under
 * tmux. Returns whether it is actually gone.
 *
 * `SIGTERM` first and only: a CLI asked to stop writes out what it is holding, and the whole point
 * of the takeover is that the CONVERSATION survives it. `SIGKILL` is the escalation, taken only
 * after the polite request has been ignored for `ADOPT_TERM_MS` — an assistant mid-turn can take a
 * moment, and killing it a millisecond after asking would make the gentle signal decorative.
 *
 * **The return value is a fact, not an intention.** The caller spawns a second assistant into this
 * conversation the moment this says yes, so "we sent a signal" is not good enough — the pid is
 * polled until the kernel says it is gone. If it will not die, this returns false and NOTHING is
 * spawned: leaving the user with the process they already had is much better than handing them the
 * twin this whole module exists to prevent.
 */
const ADOPT_TERM_MS = 4000
const ADOPT_KILL_MS = 2000
const ADOPT_POLL_MS = 100

/**
 * Is this pid, RIGHT NOW, an assistant process on this machine?
 *
 * Asked immediately before signalling, and the takeover is abandoned when the answer is no.
 *
 * A pid alone is not an identity. `claude agents --json` states a pid and carries no `procStart`, so
 * a record left behind by a finished agent names a number the kernel is free to hand to anything —
 * and while that number was only ever used to REFUSE a reopen, a stale one cost nothing. It is now
 * used to send SIGKILL, which turns the same staleness into killing an unrelated process of the
 * user's. The pid is therefore checked against the live assistant scan, which is the one source that
 * knows what an assistant process looks like on this machine.
 *
 * A machine that cannot be scanned answers NO, not yes: the takeover is refused and the user keeps
 * the assistant they had. Being unable to confirm is not permission.
 */
async function isAssistantPid(pid: number): Promise<boolean> {
  try {
    const { procs } = await scanProcesses()
    return procs.some(p => p.pid === pid)
  } catch {
    return false
  }
}

async function endProcess(pid: number): Promise<boolean> {
  const gone = () => {
    try { process.kill(pid, 0); return false } catch { return true }
  }
  if (gone()) return true

  const waitFor = async (ms: number): Promise<boolean> => {
    const until = Date.now() + ms
    while (Date.now() < until) {
      if (gone()) return true
      await new Promise(r => setTimeout(r, ADOPT_POLL_MS))
    }
    return gone()
  }

  try { process.kill(pid, 'SIGTERM') } catch { return gone() }
  if (await waitFor(ADOPT_TERM_MS)) return true

  try { process.kill(pid, 'SIGKILL') } catch { return gone() }
  return waitFor(ADOPT_KILL_MS)
}

/**
 * The spawn one row of a group/task reopen asks for. Exported for its test: the caller's identity
 * MUST reach every spawn (PLAN.ACCOUNTS D3) — an agent may not reopen a row whose account is off for
 * agents, nor a row with no account on the default root's off/retired login; the owner may.
 */
export function reopenRowRequest(
  m: ManagedSession,
  row: { resumeId: string; label: string },
  caller: { callerVerified?: boolean; localShell?: boolean } = {},
): Parameters<typeof spawnManaged>[0] {
  return {
    harness: m.harness,
    localShell: caller.localShell,
    cwd: m.cwd,
    resumeId: row.resumeId,
    label: row.label,
    // The record pins the account: `spawnManaged` reads `inherit.accountId`, never a new choice.
    inherit: m,
    attach: false,
    // The task travels with the session, whichever set this reopen was chosen from: a fall does
    // not un-file the work someone filed.
    ...(m.task ? { task: m.task } : {}),
    // Already gated by the caller, for the whole batch at once — re-checking per row here would
    // refuse partway through a set already admitted, or double-count the same budget row by row.
    skipAdmission: true,
    ...(caller.callerVerified ? { callerVerified: true } : {}),
  }
}

async function reopenEntries(
  entries: readonly ManagedSession[],
  s: CliStrings,
  lang: CliLang,
  /** PLAN.ACCOUNTS D3: a VERIFIED agent is reopening — each row is held to the account rule. */
  caller: { callerVerified?: boolean; localShell?: boolean } = {},
): Promise<{ plan: TaskReopenPlan; opened: number; skipped: number; admissionRefusal?: AdmissionRefusal; backendUnreadable?: true; accountRefusals: { id: string; reason: AccountRefusalCode; message: string }[]; openedIds: string[] }> {
  const backend = await resolveBackend()
  // A backend that cannot be LISTED is not one with nothing running: reading it as empty made every
  // live row of the set look fallen, and a reopen started a second assistant inside each live
  // conversation (2026-10-03). Refuse the whole set instead.
  const listed = await backend.list().catch(() => null)
  if (!listed) return { plan: planTaskReopen({ entries: [], liveIds: new Set(), conversationFor: () => null }), opened: 0, skipped: 0, backendUnreadable: true, accountRefusals: [], openedIds: [] }
  const conversations = await loadConversations()
  const live = new Set(listed.filter(b => b.alive).map(b => b.id))
  // What is already being driven, so a task reopen cannot put a second assistant into a conversation
  // that has one. `live` above cannot answer this: it is keyed by ROW, and the twin case is a row
  // that is down while another row drives its conversation.
  const inUse = await liveConversationHolders(backend)

  // CLAIMED, one per row: the harness+directory match cannot tell two sessions of one repository
  // apart, so a set of five rows used to start five copies of one conversation. A row that RECORDED
  // which conversation it drives is exact and takes that one.
  const taken = new Set<string>()
  const onDisk = await exactLinksOnDisk(entries, conversations)
  const plan = planTaskReopen({
    entries,
    liveIds: live,
    inUse,
    conversationFor: entry => reopenTargetFor({ entry, pool: conversations, onDisk, taken }),
  })

  // GATE THE WHOLE SET, before spawning any of it — see spawn-admission.ts. `plan.reopen.length` is
  // how many would ACTUALLY start: a row already running, already open elsewhere, or unresolvable
  // never reaches `backend.spawn` and must not inflate what is being asked for. A refusal here
  // refuses the batch WHOLE (a half-reopened task is a plan nobody approved) — nothing below this is
  // touched, and the row-level `spawnManaged` calls skip their own check accordingly.
  if (plan.reopen.length > 0) {
    const admission = admitSpawn(await readSpawnBudget(), plan.reopen.length)
    if (!admission.admit) {
      return { plan, opened: 0, skipped: plan.skipped.length, admissionRefusal: admission.refusal, accountRefusals: [], openedIds: [] }
    }
  }

  const accountRefusals: { id: string; reason: AccountRefusalCode; message: string }[] = []
  const openedIds: string[] = []
  let opened = 0
  let skipped = plan.skipped.length
  for (const row of plan.reopen) {
    const m = row.entry
    /*
     * ONE REOPEN AT A TIME PER CONVERSATION — exactly the door `resumeSession` already locks (see
     * `resume-lock.ts`). `plan` above is built from a SNAPSHOT: the registry and the backend as they
     * were when this call started. Two `reopenFell` calls racing each other (a double click, two
     * browser tabs both reacting to the same fallen group, a retry) can both read that snapshot
     * before either has spawned or retired anything, and both would then plan to reopen the SAME
     * conversation — measured on the isolated preview: two concurrent calls, four live rows for two
     * fallen conversations. `attemptReopenRow` (`reopen-attempt.ts`) is the check made a SECOND
     * time, once this row's turn under the lock comes, against a FRESH read — which is what lets the
     * second racer see the first racer's own new row and stand down instead of starting a twin.
     *
     * The conversation lock is shared with CLI processes through an exclusive filesystem claim;
     * it never proceeds without ownership. The fresh check then sees the previous winner's row.
     */
    const outcome = await withResumeLock(row.resumeId, () => attemptReopenRow(row.resumeId, m.id, {
      freshState: async () => {
        const freshBackend = await resolveBackend()
        const [freshEntries, freshAlive] = await Promise.all([
          readRegistry().catch(() => [] as ManagedSession[]),
          // A failed list THROWS here rather than reading as "nothing alive": the attempt then
          // counts as failed instead of spawning a twin into a session that is still running.
          freshBackend.list().then(l => new Set(l.filter(b => b.alive).map(b => b.id))),
        ])
        return { entries: freshEntries, aliveIds: freshAlive }
      },
      holderOf: async () =>
        conversationHeldBy(await liveConversationHolders(await resolveBackend()), row.resumeId),
      spawn: () => spawnManaged(reopenRowRequest(m, row, caller), s, lang).then(r => {
        if (!r.ok && r.accountRefusal) accountRefusals.push({ id: m.id, reason: r.accountRefusal, message: r.message })
        return r
      }),
      onSpawned: async newId => {
        if (newId) await patchSession(newId, { conversationId: row.resumeId })
        // Retired, so a laptop closed and opened twice does not leave two dead twins and one live
        // session standing under the same name.
        await patchSession(m.id, { endedAt: new Date().toISOString() })
        if (m.note && newId) await patchSession(newId, { note: m.note })
      },
    }))
    if (outcome.kind === 'opened') { opened++; openedIds.push(m.id) }
    else if (outcome.kind === 'held') {
      // Somebody else's attempt for this exact conversation landed first, in the time between the
      // plan being built and this row's turn under the lock. Reported the same way `planTaskReopen`
      // reports any other twin: the work is on screen, under another row, and this was never a
      // failure.
      plan.heldElsewhere.push({ id: m.id, holder: outcome.holder ?? { id: row.resumeId, label: row.label, kind: 'managed' } })
    } else {
      skipped++
    }
  }
  forgetConversations()
  return { plan, opened, skipped, accountRefusals, openedIds }
}

/**
 * The fall, named ROW BY ROW — what the offer made on the way in shows.
 *
 * The SELECTION is `planCrashGroup` and nothing else. This started life as a second selection
 * (`planRestore`, from the branch this is reconciled with), and the two agreed about `endedAt` and
 * about claiming a conversation once while disagreeing about the thing that matters: `planRestore`
 * had no evidence a row was ever ALIVE, so it offered every resolvable `lost` row — which on a
 * machine with months of history is the "sessões lixo" complaint this feature was built to answer.
 * Two selections is two sets of rules; the repo has paid for that once already (`task-reopen.ts`).
 *
 * Exactly ONE rule is added on top, and it belongs here rather than in the pure selection because it
 * is about the OFFER and not about the fall: a row whose conversation cannot be resolved is dropped,
 * because this list is clickable and a row that cannot be reopened is a button that fails. It stays
 * inside `fell`, where `reopenEntries` counts it as skipped — the fall is what happened, and the
 * offer is what can be done about it.
 */
async function restorableSessions(fell: readonly ManagedSession[]): Promise<RestoreCandidate[]> {
  if (fell.length === 0) return []
  const conversations = await loadConversations()
  const taken = new Set<string>()
  const onDisk = await exactLinksOnDisk(fell, conversations)

  // The DECISION is the pure `planFellOffer`; this is the I/O around it — the conversation store,
  // and the claiming that stops four fallen rows in one repository being offered four copies of one
  // conversation.
  return planFellOffer({
    entries: fell,
    conversationFor: m => reopenTargetFor({ entry: m, pool: conversations, onDisk, taken }),
  }).map(o => ({
    id: o.entry.id,
    label: o.label,
    harness: o.entry.harness,
    // The last segment, the same key the "by project" grouping falls back to.
    project: o.entry.cwd.replace(/[/\\]+$/, '').split(/[/\\]/).pop() ?? '',
    ...(o.startedMs !== undefined ? { startedAt: o.startedMs } : {}),
  }))
}

/**
 * The host, exported so the WEB dashboard's session routes act through the same object the cockpit
 * does (`sessions/fleet-web.ts`).
 *
 * The alternative was a second set of session verbs living in `index.ts`, which is the drift
 * `task-reopen.ts` was extracted to end: `answerSession` alone re-reads the frame, re-parses the
 * options and refuses a numbered dialog on a harness with no verified way to pick — a browser copy
 * of that would be a button that approves the highlighted row. Only `suspend`-requiring actions
 * (a docker foreground start) need a real terminal, and the web host is never asked for one.
 */
/**
 * Wait until a just-reopened session is actually LISTENING — or give up and say so.
 *
 * `resumeSession` returns when the session has been STARTED, which is not the same thing: the
 * harness still has to come up, and a prompt typed into a pane that is mid-boot goes nowhere while
 * looking exactly like a delivery. The broadcast needs the stronger fact, so it polls the fleet for
 * the row and waits for `sessionRunning`.
 *
 * It returns the id it FOUND, because a reopen mints a new row for the same conversation: writing
 * to the id that was ticked would write to the record that was just retired.
 *
 * Bounded, and a timeout is an honest failure for that one session rather than a silent skip — the
 * whole point of reopening was that the person asked for the message to reach it.
 */
const REOPEN_WAIT_MS = 20_000
const REOPEN_POLL_MS = 700

async function waitRunning(
  id: string,
  read: () => Promise<ControlSessions | undefined> | undefined,
): Promise<string | null> {
  const until = Date.now() + REOPEN_WAIT_MS
  for (;;) {
    const fleet = await read()
    const row = fleet?.sessions.find(r => r.id === id)
    if (row && sessionRunning(row)) return row.id
    if (Date.now() >= until) return null
    await new Promise(r => setTimeout(r, REOPEN_POLL_MS))
  }
}

/**
 * RES.1 — when this process last reloaded itself, so the self-guard can refuse to loop. Module-level
 * because the host is created once and the reload happens in `runStart`'s loop around it.
 */
let lastSelfReloadMs: number | null = null

/** RES.1 — the sentence the next mount shows (a self-restart carries it over in the environment). */
let pendingNotice: string | null = process.env.AGENTISTICS_START_NOTICE || null
delete process.env.AGENTISTICS_START_NOTICE

/** RES.1 — this process's own memory, whether its binary was replaced, and the server's version. */
export async function readSelfSample(): Promise<SelfSample> {
  const status = await readFileText('/proc/self/status', 'utf8').catch(() => null)
  const { rssBytes, swapBytes } = status ? parseProcStatusMemory(status) : { rssBytes: null, swapBytes: null }
  const exe = await readlink('/proc/self/exe').catch(() => null)
  let serverVersion: string | null = null
  if (!isServerProcess()) {
    const ctl = new AbortController()
    const timer = setTimeout(() => ctl.abort(), 1500)
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/api/version`, { signal: ctl.signal })
      if (res.ok) serverVersion = ((await res.json()) as { current?: string }).current ?? null
    } catch { /* no server — nothing to compare against */ } finally { clearTimeout(timer) }
  }
  return {
    rssBytes, swapBytes,
    usedBytes: rssBytes === null ? null : rssBytes + (swapBytes ?? 0),
    exeReplaced: exeWasReplaced(exe),
    ownVersion: CURRENT_VERSION,
    serverVersion,
  }
}

/** RES.1 — what a self-reload drops: the process-wide memos the cockpit's poll fills. */
export function dropProcessCaches(): void {
  forgetRepoFacts()
  resetBaselineCache()
  Bun.gc(true)
  lastSelfReloadMs = Date.now()
}

/**
 * RES.1 — the command line to re-run after an upgrade replaced our binary. `/proc/self/exe` names the
 * DELETED file, so the path we were STARTED as is read from argv[0] (`/proc/self/cmdline`), resolved
 * on the PATH when it is bare, and the original arguments are kept as they were (`agentop`,
 * `agentop start`, `agentop tui`, or `bun cli.ts start` from a checkout). `null` when the path no
 * longer resolves to a file — there is nothing to restart onto.
 */
export async function restartArgv(): Promise<string[] | null> {
  const cmdline = await readFileText('/proc/self/cmdline', 'utf8').catch(() => '')
  return planRestartArgv(cmdline, cmd => hostWhich(cmd), existsSync)
}

export function createControlHost(initialLang: CliLang, altScreen: Suspendable): StartHost {
  let lang = initialLang
  const S = () => cliStrings(lang)
  // Built here so it always reports in the language the host is currently speaking.
  const suspend = makeSuspend(altScreen, S)

  // The update check is fired once and never awaited. `refresh()` runs on every action and on
  // every `r`, and a GitHub call on that path would stall the whole screen behind the network;
  // an answer that arrives late simply lights the header up on the next refresh.
  let latestVersion: string | undefined
  if (process.env.AGENTISTICS_NO_UPDATE_CHECK !== '1') {
    void getVersionInfo()
      .then(info => { if (info.hasUpdate) latestVersion = info.latest })
      .catch(() => { /* offline — the header simply says nothing */ })
  }

  /**
   * The last status this host produced, kept so a REMOUNT has something true to open on.
   *
   * The host outlives the Ink app — `runStart` creates it once and loops around every attach — which
   * is what makes this possible at all, and `ControlHost.lastStatus` is where the reason is written
   * down. Every write to it goes through `remember()`, so there is one place that can go stale.
   */
  let lastStatus: ControlStatus | null = null
  const remember = (next: ControlStatus): ControlStatus => (lastStatus = next)

  /**
   * The most recent fall the user has already been ASKED about — see `ControlHost.dismissFall`.
   *
   * Here, and not in the sessions screen, for the reason `lastStatus` is here: the host outlives
   * the Ink app, and attaching to a session unmounts it. A flag held in the screen is answered,
   * forgotten on the way into the session, and asked again on the way out.
   */
  let dismissedFallMs: number | null = null

  /** Has the archive consent never been answered? Used only to append a hint, so it fails open. */
  const archivePending = async (): Promise<boolean> => {
    try {
      return resolveArchiveMode(await readPreferences()) === undefined
    } catch {
      return false
    }
  }

  /**
   * The parallel-sessions budget, or `{}` when this machine cannot be measured.
   *
   * Spread into the status, so an unreadable machine contributes NO `memory` key at all and the
   * header draws no gauge — the same absence-is-absence rule as `ControlService.boot`. A zero here
   * would read as "no room left" on precisely the machines that could not be asked.
   *
   * The pids come from the harness records, which is the set this budget is about: assistants. It
   * deliberately does not try to price the whole machine — `MemAvailable` already accounts for
   * everything else, and RESERVED_BYTES holds room back for it.
   */
  const memoryStatus = async (): Promise<Pick<ControlStatus, 'memory'>> => {
    try {
      // The SAME measurement the spawn gate admits against (`readSpawnBudget`), so the gauge a
      // person reads and the number that refuses their next session can never disagree.
      const measured = await readSpawnBudget()
      if (!measured) return {}
      const b = measured.budget
      return { memory: { used: b.used, max: b.max, red: b.red, percent: b.percent } }
    } catch {
      // Best-effort, exactly like every other reader on this object: a gauge that throws must not
      // take the whole status down with it.
      return {}
    }
  }

  /** The setting in force, for the Setup tab to state. `undefined` while it is still unanswered. */
  const currentArchiveMode = async (): Promise<ArchiveMode | undefined> => {
    try {
      return resolveArchiveMode(await readPreferences())
    } catch {
      return undefined
    }
  }

  /**
   * The service panel, in two passes: is a runtime up, and — only then — what is it.
   *
   * The second pass is skipped for anything not running, which is what keeps `refresh()` cheap on
   * the common machine where two of the three runtimes are down: no `docker inspect` for a
   * container that does not exist, no `ps` for a pid nobody found. Every fact in it is
   * independently optional and every command behind it is guarded, so a box without lsof, or with
   * docker installed but not answering, loses detail and never the screen.
   *
   * The three runtimes then fold into TWO rows, which is the whole point: `local` and `machine` are
   * one program run two ways, and `buildService` is what decides what that row says and offers.
   */
  const serviceRows = async (): Promise<ControlService[]> => {
    const s = S()
    const [local, machine, bootAgentistics, bootMachine, repo, machineCompose] = await Promise.all([
      isServerRunning(),
      dockerState(MACHINE_FILTER, s),
      // Two more probes on the refresh path, both local, both guarded, both answering `undefined`
      // rather than throwing — and both skipped outright off Linux.
      bootState('server'),
      bootState('machine'),
      // What a REBUILD would need, asked before it is offered: the native one recompiles this repo,
      // the machine one needs its compose file. Two `stat`s, and the answer is what keeps a verb
      // that cannot work off the action row.
      inRepoCheckout(),
      Bun.file(machineComposePath()).exists(),
    ])
    // Asked whatever the runtime state says: the case this exists for is a second server running
    // while the row reads perfectly healthy, so gating it on `local` would skip exactly the machine
    // that needs it — and it is worth asking even when nothing holds the port at all.
    const idlePids = await idleServerPids()
    const [nativeFacts, machineFacts] = await Promise.all([
      local ? nativeServerFacts() : Promise.resolve<ProcessFacts>({}),
      machine.state === 'up' ? containerFacts(MACHINE_FILTER) : Promise.resolve<ContainerFacts>({}),
    ])
    const { hostPort: _machinePort, ...machineProc } = machineFacts

    const localUrls = { webUrl: `http://localhost:${WEB_PORT}`, apiUrl: `http://localhost:${PORT}` }

    const nativeRuntime: ServiceRuntimeState = {
      id: 'local',
      kind: 'native',
      state: local ? 'up' : 'down',
      // Nothing to install and nothing to ask: this binary is the runtime.
      available: true,
      ...(local ? { ...localUrls, ...nativeFacts } : {}),
    }
    const machineRuntime: ServiceRuntimeState = {
      id: 'machine',
      kind: 'docker',
      state: machine.state,
      available: machine.available,
      reason: machine.reason,
      // Host networking (docker/machine.yml): the container's ports land directly on the
      // host, which is why it publishes nothing and its URLs are the native ones.
      ...(machine.state === 'up' ? { ...localUrls, ...machineProc } : {}),
    }
    // Only a Linux box has the mechanism at all — see `bootOptionsFor`. Asked once and handed to
    // both services, so the two rows can never disagree about whether this box does boot units.
    const bootSupported = platform() === 'linux'
    // `serviceCommandFor` is what decides `installable`: it returns null when the file the unit's
    // ExecStart would point at is not here, and a unit whose ExecStart cannot resolve is a service
    // systemd restarts every five seconds for the life of the machine.
    const canWrite = (mode: AutostartMode) => serviceCommandFor(mode) !== null

    return [
      buildService('agentistics', s.svcAgentistics, [nativeRuntime, machineRuntime], s, {
        // Two distinct boot mechanisms exist for this ONE service — the native `agentop-server` and
        // the Docker `agentop-machine` — and BOTH can be registered at once. The row used to name
        // whichever matched the runtime that happened to be up, so on a machine that had registered
        // both, the other one was invisible: something would bring the service back after a reboot
        // and the pane named a unit that was not it. That is the same class of half-truth
        // `ControlService.conflict` exists to prevent for the running state.
        //
        // So: registered if EITHER is, and the unit cell names every one that actually is. `boot`
        // stays `undefined` when the host could not tell at all (no user systemd) — absence is
        // absence, and a row with no answer draws nothing rather than claiming `off`.
        boot: bootAgentistics === undefined && bootMachine === undefined
          ? undefined
          : bootAgentistics === 'on' || bootMachine === 'on' ? 'on' : 'off',
        bootUnit: [
          bootAgentistics === 'on' ? unitName('server') : '',
          bootMachine === 'on' ? unitName('machine') : '',
        ].filter(Boolean).join(' + ')
          // Nothing registered: name the unit the switch on this row would WRITE, so "off" still
          // says what it is off about.
          || unitName(machine.state === 'up' ? 'machine' : 'server'),
        // BOTH mechanisms get a verb, whichever runtime happens to be up: the row states one and
        // the switch has to reach either, or a machine that registered the container at boot could
        // never turn that off while running natively.
        bootOptions: bootOptionsFor([
          {
            unit: unitName('server'), runtime: 'local', mech: 'native',
            on: bootAgentistics === 'on', installable: canWrite('server'),
          },
          {
            unit: unitName('machine'), runtime: 'machine', mech: 'docker',
            on: bootMachine === 'on', installable: canWrite('machine'),
          },
        ], s, bootSupported, s.svcAgentistics),
        rebuild: { local: repo, machine: machineCompose },
        idlePids,
      }),
    ]
  }

  /**
   * Which runtime a log source means, probing as little as possible.
   *
   * A log pane polls once a second, in two places, so resolving a source that names exactly one
   * runtime must cost nothing at all — and even the logical `agentistics` stops probing the moment
   * it finds a runtime up, because that is the one `logRuntime` would pick anyway.
   */
  const resolveLogRuntime = async (source: LogSource): Promise<RuntimeId> => {
    const candidates = TARGET_RUNTIMES[source]
    if (candidates.length === 1) return candidates[0]!
    const up: RuntimeId[] = []
    for (const id of candidates) {
      if (await isRuntimeUp(id)) { up.push(id); break }
    }
    return logRuntime(source, up)
  }

  /**
   * The actual body of `ControlHost.resumeSession`, run inside `withResumeLock` by its caller.
   *
   * Pulled out to a plain closure function (not a `StartHost` method) so the lock can wrap it
   * without adding an undeclared property to the object literal below, which `StartHost` would
   * reject as an excess property.
   */
  async function resumeSessionLocked(req: ResumeSessionRequest, host: StartHost): Promise<SpawnSessionResult> {
    const s = S()
    // E-PUB-1 r2: before anything is ended — `spawnManaged` judges it too, but only after a holder may have been killed.
    const outOfScope = harnessScopeMessage(req.harness)
    if (outOfScope) return { ok: false, message: outOfScope }
    // What the old row knew about this work — its task and its note — comes with it. A reopen
    // that dropped them would file the recovered session nowhere and lose what someone wrote
    // about it, which is most of the reason the row was worth keeping across the reboot.
    const previous = req.replaces
      ? (await readRegistry()).find(m => m.id === req.replaces)
      : undefined
    // Ask under the conversation lock. Include the requested row itself: reopening a live row
    // focuses it, including a CLI relay hosted in another process. Only a foreign process with no
    // managed row needs the existing takeover planner below.
    let holder = conversationHeldBy(
      await liveConversationHolders(await resolveBackend()),
      req.sessionId,
    )
    // REABRIR.OPENCODE — the row being reopened is its OWN holder only because its backend entry outlived
    // an assistant its record says has ended (a pinned "Dormindo" row): end that leftover entry, then
    // reopen. Ending it first is what keeps this from ever being a second assistant in one conversation.
    const provablyIdle = holder?.kind === 'managed' && holder.id === req.replaces && previous?.endedAt
      ? await import('./sessions/structured-durable').then(({ defaultDurableStore }) => {
        const store = defaultDurableStore()
        return store.saved(holder!.id) !== null && store.running ? !store.running(holder!.id) : undefined
      }).catch(() => undefined)
      : undefined
    if (staleSelfHolder(holder, req.replaces, previous, provablyIdle)) {
      await (await resolveBackend()).kill(holder!.id).catch(() => false)
      holder = conversationHeldBy(await liveConversationHolders(await resolveBackend()), req.sessionId)
      if (holder && holder.id === req.replaces) return { ok: false, message: s.sessResumeInUse(holder.label) }
    }
    // A managed row is somewhere to go: it has a pane and `o` attaches to it, so "open it there"
    // is an instruction the user can follow. It never becomes a takeover.
    if (holder?.kind === 'managed') {
      // Reopen is idempotent, including a click on the live row itself. A prompt supplied by
      // continueExternal must reach the existing driver rather than disappear on this path.
      if (req.prompt) {
        const out = await host.promptSession!(holder.id, req.prompt)
        return { ...out, ...(out.ok ? { id: holder.id } : {}) }
      }
      const ticket = req.attach ? await host.attachSession?.(holder.id) : null
      return { ok: true, id: holder.id, message: s.sessResumeInUse(holder.label), ...(ticket ? { ticket } : {}) }
    }

    // REABRIR.FILHO-VIVO — a structured row whose RELAY died can still have its harness CHILD running
    // (detached). `durable.alive()` calls that row dead, so it is not a holder and the takeover below
    // would start a SECOND assistant on the conversation. The durable record is the witness: any
    // recorded row of this conversation whose relay or child still runs refuses the reopen. A recycled
    // pid errs toward refusing — never toward a second assistant.
    {
      const orphan = await import('./sessions/structured-durable').then(async ({ defaultDurableStore }) => {
        const store = defaultDurableStore()
        const ids = new Set((await readRegistry()).filter(m => m.conversationId === req.sessionId).map(m => m.id))
        if (req.replaces) ids.add(req.replaces)
        for (const id of ids) if (store.saved(id) !== null && store.running?.(id)) return true
        return false
      }).catch(() => false)
      if (orphan) return { ok: false, message: s.sessResumeChildAlive }
    }
    const harness = req.harness as HarnessId
    const plan = planTakeover({
      conversationId: req.sessionId,
      harness,
      resumable: planSpawn({ harness, cwd: req.cwd, resumeId: req.sessionId }).ok,
      ...(holder?.kind === 'process'
        ? { holder: { ...(holder.pid !== undefined ? { pid: holder.pid } : {}), label: holder.label, cwd: req.cwd } }
        : {}),
      cwd: req.cwd,
    })
    if (plan.kind === 'refuse') return { ok: false, message: s.sessTakeoverRefused(plan.reason) }
    // PLAN.ACCOUNTS D3 — a removed account refuses BEFORE any holder is ended (`spawnManaged` would
    // refuse too, but only after the user's running assistant was already closed).
    // The account is the RECORD's: the replaced row's, or — for a conversation reached through an
    // external process or a closed row (no `replaces`) — the newest registry row that drove this very
    // conversation, exactly as `agentop session` takeover finds it (`cli-session.ts`). A conversation
    // agentop never ran has no record and keeps the default root, as before.
    const { newestRowOfConversation } = await import('./sessions/spawn-account-io')
    const recorded = previous ?? newestRowOfConversation(await readRegistry(), req.sessionId, harness)
    // CONTA.TROCA — a switch names the account it copied the conversation into; nothing else may.
    const { accountForReopen } = await import('./sessions/spawn-account-io')
    const recordedAccountId = req.switchToAccount ?? await accountForReopen(recorded?.accountId, harness, req.cwd, req.sessionId)
    if (recordedAccountId || req.callerVerified) {
      const { recordedSpawnAccount } = await import('./sessions/spawn-account-io')
      const decided = await recordedSpawnAccount(recordedAccountId, { agentCaller: req.callerVerified === true, harness })
      if (!decided.ok) return { ok: false, message: await (await import('./sessions/spawn-account-io')).spawnRefusalText({ reason: decided.reason, detail: decided.detail, lang: lang === 'pt' ? 'pt' : 'en', reopen: true, agentCaller: req.callerVerified === true, harness }), accountRefusal: decided.reason }
    }
    if (plan.kind === 'takeover') {
      // ENDING a process of the host is host power. A resume that comes from a server without `localShell` (the
      // `public` profile — `act resume` is exempt from the HTTP gate) or from a request that says so leaves the
      // holder alone and says why; the profile is the floor, so a caller that forgets the flag is refused too.
      if (req.localShell === false || !CAPS.localShell) {
        return { ok: false, message: s.sessResumeHeldByHost(plan.holder.label ?? req.sessionId) }
      }
      // A pid is not an identity — see `isAssistantPid`. Confirmed against the live scan in the
      // moment before signalling, or the takeover is abandoned: the cost of being wrong here is
      // SIGKILL on somebody else's process. The planner cannot do this: it is pure, and this is a
      // question only the machine can answer, in the instant before the signal.
      if (plan.holder.pid === undefined || !await isAssistantPid(plan.holder.pid)) {
        return { ok: false, message: s.sessResumeInUse(plan.holder.label ?? req.sessionId) }
      }
      const ended = await endProcess(plan.holder.pid)
      if (!ended) return { ok: false, message: s.sessAdoptFailed(plan.holder.label ?? req.sessionId) }
    }
    // MEM.GUARD: a forced resume skips admission (it replaces the row it just ended), but below the
    // hard floor the person must still be told — measured BEFORE the spawn, while the number is true.
    let floorNote: string | null = null
    if (req.force === true) {
      const probe = admitSpawn(await readSpawnBudget(), 1, { force: true })
      if (probe.admit && probe.overridden && probe.refusal.hardFloor) floorNote = admissionOverrideNote(probe, lang === 'pt' ? 'pt' : 'en')
    }
    const spawned = await spawnManaged({
      localShell: req.localShell,
      harness: req.harness as HarnessId,
      cwd: req.cwd,
      resumeId: req.sessionId,
      // A delayed raw spawn would run after this conversation claim is released. Refuse admission
      // here so a queued replay cannot bypass the fresh live-holder check and create a twin.
      queue: false,
      ...(req.prompt ? { prompt: req.prompt } : {}),
      ...(req.label ? { label: req.label } : {}),
      ...(recorded ? { inherit: recordedAccountId && recordedAccountId !== recorded.accountId ? { ...recorded, accountId: recordedAccountId } : recorded } : recordedAccountId ? { accountId: recordedAccountId } : {}),
      attach: req.attach,
      ...(recorded?.task ? { task: recorded.task } : {}),
      // A TAKEOVER just ENDED the process this spawn replaces (`endProcess` above) — the net memory
      // cost of proceeding is ~zero, and refusing here would destroy the very session the user asked
      // to bring back, which is worse than never having gated it. An ordinary resume (no holder to
      // end, `plan.kind !== 'takeover'`) has no such offset and is gated normally.
      // The account switch (`req.force`) is the same case: it ended the row this resume replaces.
      ...(plan.kind === 'takeover' || req.force === true ? { skipAdmission: true } : {}),
      // A reopen runs structured unless a person attaches to it in a terminal (`reopenOrigin`).
      ...(reopenOrigin(req.origin, req.attach) ? { origin: reopenOrigin(req.origin, req.attach)! } : {}),
      ...(req.callerVerified ? { callerVerified: true } : {}),
    }, s, lang)
    if (spawned.ok) {
      // We handed this id to the CLI, so the new row KNOWS which conversation it drives — there
      // is no guessing left for the next reopen. Without it the fallback matches on directory
      // alone, and every session in one repository resolves to the same conversation.
      if (spawned.id) await patchSession(spawned.id, { conversationId: req.sessionId })
      if (recorded?.note && spawned.id) await patchSession(spawned.id, { note: recorded.note })
      // The old row is RETIRED rather than deleted: it is still a thing that happened, and it
      // stops standing beside its own continuation with the same name on it.
      if (recorded) await patchSession(recorded.id, { endedAt: new Date().toISOString() })

      const liveBackend = await (await resolveBackend()).list().catch(() => null)
      const backendIds = liveBackend ? new Set(liveBackend.map(b => b.id)) : null
      await retireFallenSessions({
        newSessionId: spawned.id,
        conversationId: req.sessionId,
        cwd: req.cwd,
        harness: req.harness,
        backendIds,
      })

      // The store's view of what is running just changed, and the next poll must see it rather
      // than waiting out the cache and showing the conversation as still closed.
      forgetConversations()
      if (floorNote) return { ...spawned, overridden: true, note: floorNote }
    }
    return spawned
  }

  return {
    get lang() { return lang },

    lastStatus: () => lastStatus,

    async selfCheck() {
      const decision = decideSelfGuard({
        sample: await readSelfSample(),
        budgetBytes: budgetFromEnv(process.env.AGENTISTICS_TUI_BUDGET_MB),
        lastReloadMs: lastSelfReloadMs,
        nowMs: Date.now(),
        compare: compareVersions,
      })
      const message = selfGuardMessage(decision, lang === 'pt' ? 'pt' : 'en')
      if (decision.action === 'none' || !message) return { action: 'none' as const }
      if (decision.action !== 'alert') pendingNotice = message
      return { action: decision.action, message }
    },

    takeNotice() {
      const n = pendingNotice
      pendingNotice = null
      return n
    },

    async refresh(): Promise<ControlStatus> {
      const s = S()
      const [{ mouse, sessionPollMs }, services] =
        await Promise.all([loadState(), serviceRows()])
      return remember({
        mode: 'solo',
        modeLabel: s.configSolo,
        services,
        version: CURRENT_VERSION,
        latestVersion,
        // The parallel-sessions budget. Computed HERE and not in the TUI, like every other decision
        // on this object: the arithmetic lives in the pure `memory-budget.ts` and the two `/proc`
        // reads in `memory-probe.ts`, and the answer arrives already decided — including `red`,
        // which depends on swap pressure the screen has no way to know about.
        ...(await memoryStatus()),
        archiveMode: await currentArchiveMode(),
        ...(await cockpitCloud(lang === 'pt' ? 'pt' : 'en').then(cloud => (cloud ? { cloud } : {})).catch(() => ({}))),
        ...(await sessionViewPref()),
        mouse,
        sessionPollMs,
      })
    },

    /**
     * Start ONE runtime — the one the user picked off the service's own start options.
     *
     * There is no "which service?" left to decide here: the screen offers a runtime only when its
     * logical service has nothing up, so the case that produced the complaint — an offer to start a
     * container copy of a server already running natively — cannot be reached rather than being
     * refused after the fact. The port check below stays anyway, for the seconds between a refresh
     * and a keypress.
     */
    async start(req: StartRequest): Promise<ActionResult> {
      const s = S()

      if (req.runtime === 'machine') {
        // Foreground needs the real tty (Ctrl-C has to reach the child), so it is suspended in
        // place rather than streamed — it never reports `foregroundLater`/exits the control center
        // the way `local`'s foreground does, because a container start does not need to become
        // this PROCESS's own foreground job to give the user a live, interruptible view of it.
        const code = req.how === 'fg'
          ? await suspend(() => startDockerForeground(s))
          : await streamOutput(() => startDocker(s))
        return code === 0
          ? { ok: true, message: s.containerUp }
          : { ok: false, message: s.dockerStartFailed }
      }

      // Foreground can only start once we no longer own the tty, so the control center reports it
      // as an exit and `runStart` takes over; this branch is unreachable from the Ink layer.
      if (req.how === 'fg') return { ok: false, message: s.foregroundLater }

      // The control center asks about a port collision before it ever gets here (and stops the
      // old server itself if the user says so), so reaching this means one came up in between.
      // Killing a server the user was never asked about is not a substitute for the question.
      if (await isServerRunning()) {
        return { ok: false, message: `${s.alreadyRunning(`http://localhost:${WEB_PORT}`)} ${s.useRestartInstead}` }
      }

      {
        const { serviceOwnsServerHere, startServerUnit } = await import('./server-ownership-io')
        if (await serviceOwnsServerHere()) {
          const r = await startServerUnit()
          if (r.ok) {
            const hint = (await archivePending()) ? ` · ${s.archiveUnsetHint}` : ''
            return { ok: true, message: `${s.startedBg} http://localhost:${WEB_PORT}${hint}` }
          }
          // The service manager could not be asked at all (none installed here, no user bus): run
          // the server detached instead of showing the person a raw "executable not found".
          if (!r.unreachable) return { ok: false, message: r.message }
          startBackground()
          const hint = (await archivePending()) ? ` · ${s.archiveUnsetHint}` : ''
          return { ok: true, message: `${s.startedBg} http://localhost:${WEB_PORT} · ${s.startedDetachedNoManager}${hint}` }
        }
      }
      startBackground()
      const hint = (await archivePending()) ? ` · ${s.archiveUnsetHint}` : ''
      return { ok: true, message: `${s.startedBg} http://localhost:${WEB_PORT}${hint}` }
    },

    /**
     * Bounce whatever the target names, resolved against what is RUNNING.
     *
     * The resolution is the reason the screen can stop naming runtimes: `restart('agentistics')`
     * bounces the native server or the container, whichever is actually up — and both of them when
     * they are in conflict, which is the only honest reading of "restart it". Naming something that
     * is not running is answered plainly instead of reported as a restart that never happened.
     */
    async restart(target: ActionTarget, rebuild = false): Promise<ActionResult> {
      const s = S()
      const targets = targetRuntimes(target, await runningRuntimes())
      if (targets.length === 0) return { ok: false, message: s.svcNotRunning }
      /**
       * Streamed when there is something to WATCH: a rebuild, or anything going through docker
       * compose. A native bounce says three lines and its outcome is the status line, so it stays
       * captured — the output pane must not take over the detail region for the most common action
       * on this screen. 
       */
      const watchable = rebuild || targets.includes('machine')
      const mode: RestartMode = { rebuild, stream: watchable }
      const work = () => restartRuntimes(s, targets, mode)
      const ok = watchable ? await streamOutput(work) : (await captureOutput(work)).value
      if (!ok) return { ok: false, message: mode.failure ?? s.restartFailed }
      return { ok: true, message: target === 'all' ? s.restartedAll : s.restartedDone }
    },

    // The extra copies `idle-servers.ts` found: `agentop server` processes holding no port. They
    // are re-identified HERE, at the moment of the press, never taken from a five-second-old
    // snapshot — a pid named then may be somebody else's by now.
    async stopIdle(): Promise<ActionResult> {
      const s = S()
      const { dataDirOfEnv, stoppableIdle } = await import('./idle-servers')
      const pids = stoppableIdle({
        idle: await idleServerPids(),
        dataDirOf: pid => { try { return dataDirOfEnv(readFileSync(`/proc/${pid}/environ`, 'utf8')) } catch { return null } },
        ours: AGENTISTICS_DATA_DIR,
        lockHolder: await probeInstanceLock(serverLockFile()).catch(() => null),
        self: process.pid,
      })
      if (pids.length === 0) return { ok: true, message: s.idleNoneLeft }
      for (const pid of pids) await sh(['kill', String(pid)])
      for (let i = 0; i < 20; i++) {
        if ((await idleServerPids()).every(p => !pids.includes(p))) break
        await sleep(150)
      }
      return { ok: true, message: s.idleStopped(pids.length) }
    },

    async stop(target: ActionTarget): Promise<ActionResult> {
      const s = S()
      const targets = targetRuntimes(target, await runningRuntimes())
      if (targets.length === 0) return { ok: false, message: s.svcNotRunning }
      await captureOutput(async () => {
        if (targets.includes('local')) await stopLocal(s)
        if (targets.includes('machine')) await stopContainers(MACHINE_FILTER, s.stoppingMachine)
      })
      return { ok: true, message: target === 'all' ? s.stoppedAll : s.stoppedDone }
    },

    // Solo is the only mode left, so there is nothing to persist.
    async setMode(): Promise<ActionResult> {
      return { ok: true, message: S().soloSet }
    },

    async pendingArchiveMode(): Promise<ArchiveMode | null> {
      // `null` is "nothing left to ask" — the same rule as `ensureArchiveModeChosen()`, which
      // never re-asks. Otherwise the recommended default comes back as the preselected answer.
      try {
        return resolveArchiveMode(await readPreferences()) === undefined ? 'consolidate' : null
      } catch {
        // Unreadable preferences are not consent; ask rather than assume.
        return 'consolidate'
      }
    },

    async upgrade(): Promise<ActionResult> {
      const s = S()
      // A CHILD process, not `runUpgrade()` in here. That command prints — a lot, for minutes —
      // and nothing may print while the alternate buffer is live; run as a child under
      // `streamCommand` both pipes are captured and every line lands in the detail pane instead.
      // It is also what makes the self-replacement safe: the binary being overwritten is this
      // process's own, and upgrade.ts installs by rename, which a running process survives.
      const code = await streamCommand([process.execPath, 'upgrade'])
      return code === 0
        ? { ok: true, message: s.upgradeDone }
        : { ok: false, message: s.upgradeFailed(code) }
    },

    async setArchiveMode(mode: ArchiveMode): Promise<ActionResult> {
      const s = S()
      try {
        await writePreferences({ archiveMode: mode })
        return { ok: true, message: s.archiveSet(mode) }
      } catch {
        return { ok: false, message: s.prefsWriteFailed }
      }
    },

    async enableBoot(service: ServiceId, runtime?: RuntimeId): Promise<ActionResult> {
      // `agentistics` boots as the native server by default — the manual "enable boot" action row
      // (offered while the service is down, with nothing yet running to name a runtime) has always
      // meant that, and still does when `runtime` is absent. `runtime: 'machine'` is the ONE case
      // that now means something else: the option that just started the Docker runtime in the
      // background hands its own runtime back here, so answering "yes" writes the `agentop-machine`
      // unit (`docker compose … up -d`) instead of a native unit that would not match what is
      const mode = bootModeFor(service, runtime)
      const res = await enableAutostart(mode)
      // enableAutostart formats for a printed block; the status line is one row.
      return { ok: res.ok, message: res.message.split('\n').map(l => l.trim()).filter(Boolean).join(' · ') }
    },

    /**
     * Take the registration away again — and take NOTHING else.
     *
     * `stop: false` is the whole difference from `agentop autostart <mode> disable`, and it is
     * deliberate: the cockpit's switch answers "should this come back after a reboot", which is a
     * statement about the future. A verb that also killed the running service would be doing two
     * things under one label, and the row it sits on already carries `Stop` for the other one.
     *
     * The message NAMES the unit rather than repeating systemd's block: the status line is one row,
     * and the one fact worth spending it on is which registration is now gone.
     */
    async disableBoot(service: ServiceId, runtime?: RuntimeId): Promise<ActionResult> {
      const s = S()
      const mode = bootModeFor(service, runtime)
      const unit = unitName(mode)
      const res = await disableAutostart(mode, { stop: false })
      if (!res.ok) {
        return { ok: false, message: `${s.bootDisableFailed(unit)} ${lastLine(res.message)}`.trim() }
      }
      return { ok: true, message: s.bootDisabled(unit) }
    },

    /**
     * Hand a URL to the desktop's browser.
     *
     * Tried in the order a box is likely to answer: `xdg-open` on Linux, `open` on macOS,
     * `cmd /c start` under WSL and Windows. Every one is spawned DETACHED with its output
     * discarded — `xdg-open` keeps a child around and its stderr would land in the alternate
     * screen Ink is repainting, which is the one thing this module may never do.
     *
     * `openUrl` is optional on `ControlHost` precisely because this can legitimately have nowhere
     * to go: on a headless box every candidate fails, we say so in one line, and the cockpit stops
     * offering the action rather than leaving a key that does nothing.
     */
    /**
     * HM-05 / TK-01: "your tasks" (spec §5) — the tasks you claimed or that one of your sessions is
     * filed under, read in-process from the same board the web reads (`listTasks`). On a solo box
     * every session on the board is yours, so "filed by your sessions" is "has a session". Status
     * labels and order are the board's own vocabulary; the cost is the rollup's, N/A when none.
     */
    async homeTasks() {
      try {
        const [{ listTasks }, { loadTaskBoard }, { sortTaskStatuses }] = await Promise.all([
          import('./sessions/task-web'), import('./sessions/task-source'), import('@agentistics/core'),
        ])
        const [reply, board] = await Promise.all([listTasks(), loadTaskBoard()])
        const statuses = sortTaskStatuses(board.book.statuses)
        const label = new Map(statuses.map(st => [st.id, st.label]))
        const rank = new Map(statuses.map((st, i) => [st.id, i]))
        const mine = reply.tasks.filter(r => r.task.claim !== undefined || r.rollup.sessionsUsed > 0)
        const active = (st: string) => (st === 'in_progress' ? 0 : st === 'blocked' ? 1 : 2)
        const tasks = mine
          .sort((a, b) => (rank.get(a.task.status) ?? 99) - (rank.get(b.task.status) ?? 99) || active(a.task.status) - active(b.task.status))
          .map(r => {
            const closed = r.task.status === 'done' || r.task.status === 'abandoned'
            const m = /^t-([0-9a-f]{4})/.exec(r.task.id)
            const cost = r.rollup.costUSD
            return {
              id: r.task.id,
              ref: m ? `t-${m[1]}` : r.task.id,
              title: r.task.title,
              status: r.task.status,
              statusLabel: label.get(r.task.status) ?? r.task.status,
              ...(r.counts.subtasks > 0 ? { progress: { done: r.counts.subtasksDone, total: r.counts.subtasks } } : {}),
              cost: cost === null ? 'N/A' : cost > 0 && cost < 0.01 ? '<$0.01' : `$${cost.toFixed(2)}`,
              ...(closed ? { closed: true } : {}),
            }
          })
        return { tasks }
      } catch {
        return { unavailable: S().lang === 'pt' ? 'O board de tarefas não pôde ser lido.' : 'The task board could not be read.' }
      }
    },

    /**
     * HM-06: the providers this machine has a credential for, from the ENGINE's own provider route
     * (called in-process — the same answer the web's settings read). A community build has none.
     */
    async homeProviders() {
      const pt = S().lang === 'pt'
      // Providers are EXPERIMENTAL with the native harness (`native-gate.ts`).
      const { nativeExperimentalOn, EXPERIMENTAL_SENTENCE } = await import('./native-gate')
      if (!nativeExperimentalOn()) return { unavailable: EXPERIMENTAL_SENTENCE[pt ? 'pt' : 'en'] }
      type ProviderBody = { enabled?: boolean; sentence?: string; providers?: { id: string; label: string; state: string; keyless?: boolean; last4?: string; storedAt?: string }[] }
      // The SERVICE first: provider keys are sealed in the vault, and the vault opens only inside the
      // running agentop service — this process can read who is configured only by asking it. Without
      // a service, the engine in this process answers (keyless endpoints still read as configured).
      const fromService = await fetch(`http://127.0.0.1:${PORT}/api/provider`, { signal: AbortSignal.timeout(1500) })
        .then(r => (r.ok ? r.json() as Promise<ProviderBody> : null)).catch(() => null)
      if (fromService) {
        if (fromService.enabled === false) return { unavailable: fromService.sentence ?? (pt ? 'O runtime nativo está desligado (BETA).' : 'The native runtime is off (BETA).') }
        const providers = (fromService.providers ?? [])
          .filter(p => p.state === 'present')
          .map(p => ({ id: p.id, label: p.label, state: 'ready' as const, source: p.keyless ? 'keyless' : p.last4 ? `…${p.last4}` : 'stored' }))
        return providers.length > 0
          ? { providers }
          : { unavailable: pt ? 'Nenhum provedor configurado — /providers (ctrl+p) adiciona.' : 'No provider configured — /providers (ctrl+p) adds one.' }
      }
      try {
        const { loadEngine, engine } = await import('./engine/load')
        await loadEngine()
        const route = engine()?.routes.find(r => r.prefix === '/api/provider')
        if (!route) return { unavailable: pt ? 'Esta versão não tem provedores nativos.' : 'This build has no native providers.' }
        const url = new URL('http://127.0.0.1/api/provider')
        const res = await route.handle(new Request(url), url, { clientIp: '127.0.0.1' })
        const body = (res ? await res.json() : null) as { enabled?: boolean; sentence?: string; providers?: { id: string; label: string; state: string; keyless?: boolean; last4?: string }[] } | null
        if (!body) return { unavailable: pt ? 'Os provedores não responderam.' : 'The providers did not answer.' }
        if (body.enabled === false) return { unavailable: body.sentence ?? (pt ? 'O runtime nativo está desligado (BETA).' : 'The native runtime is off (BETA).') }
        const providers = (body.providers ?? [])
          .filter(p => p.state === 'present')
          .map(p => ({ id: p.id, label: p.label, state: 'ready' as const, source: p.keyless ? 'keyless' : p.last4 ? `…${p.last4}` : 'stored' }))
        return providers.length > 0
          ? { providers }
          : { unavailable: pt ? 'Nenhum provedor configurado — /providers (ctrl+p) adiciona.' : 'No provider configured — /providers (ctrl+p) adds one.' }
      } catch {
        return { unavailable: pt ? 'Os provedores não puderam ser lidos.' : 'The providers could not be read.' }
      }
    },

    async openUrl(url: string): Promise<ActionResult> {
      const s = S()
      const candidates: string[][] = [
        ['xdg-open', url],
        ['open', url],
        // `start` is a cmd builtin, and the empty string is the window TITLE — without it cmd reads
        // a quoted URL as the title and opens nothing.
        ['cmd.exe', '/c', 'start', '', url],
      ]
      for (const cmd of candidates) {
        try {
          const p = Bun.spawn(cmd, { stdout: 'ignore', stderr: 'ignore', stdin: 'ignore' })
          // A launcher that is going to fail does so immediately; one that worked has usually not
          // exited yet, and waiting for the browser itself would freeze the screen.
          const code = await Promise.race([
            p.exited,
            new Promise<number>(resolve => setTimeout(() => resolve(0), 400)),
          ])
          if (code === 0) return { ok: true, message: s.urlOpened(url) }
        } catch {
          // Not installed on this box — try the next spelling.
        }
      }
      return { ok: false, message: s.urlOpenFailed }
    },

    /**
     * Remember how the fleet list is arranged.
     *
     * Best-effort: a machine that cannot write its preferences still gets the arrangement for this
     * run. Losing it across restarts is not worth failing anything for.
     */
    async setSessionView(view: SessionViewPrefs): Promise<void> {
      // The remembered status has to move with it. This is the ONE thing a user changes that never
      // goes through an action — so it never triggers a `refresh()` — and a cache left behind would
      // hand the next remount the arrangement from before the change, undoing it on screen a moment
      // after it was made. Written even when the file write fails, for the same reason the failure
      // is swallowed: the arrangement still holds for this run.
      if (lastStatus) remember({ ...lastStatus, sessionView: view })
      try {
        await writePreferences({ sessionView: view })
      } catch {
        // Deliberately silent — see above.
      }
    },

    async cloudSignIn(): Promise<ActionResult> {
      let last = ''
      const code = await cockpitCloudSignIn(line => { last = line; publishLines([line]) })
      return { ok: code === 0, message: last }
    },

    async setLang(next: CliLang): Promise<void> {
      lang = next
      try { await writePreferences({ lang: next }) } catch { /* best-effort */ }
    },

    // Best-effort, exactly like the language: a box that cannot write its preferences still gets
    // the toggle for this session, because the control center holds the answer itself and only
    // asks us to remember it.
    async setMouse(on: boolean): Promise<void> {
      // Same reason as `setSessionView`: a preference the user changes with a keypress, answered by
      // no action and therefore followed by no `refresh()`. Left out, the remembered status would
      // tell the next remount the mouse is still what it was before the key was pressed.
      if (lastStatus) remember({ ...lastStatus, mouse: on })
      try { await writePreferences({ mouse: on }) } catch { /* best-effort */ }
    },

    async setSessionPollMs(ms: number): Promise<void> {
      // Same shape as `setMouse`: this changes the running `setInterval` in the shell, which reads
      // it back straight off the row it just pressed enter on rather than waiting a poll cycle for
      // a `refresh()` this action does not otherwise trigger.
      const clamped = clampSessionPollMs(ms)
      if (lastStatus) remember({ ...lastStatus, sessionPollMs: clamped })
      try { await writePreferences({ sessionPollMs: clamped }) } catch { /* best-effort */ }
    },

    /**
     * The `backup` tab's own snapshot — see `ControlHost.backupStatus`.
     *
     * A SEPARATE read from `refresh()`, never folded into it: `refresh()` runs on every action and
     * on every `r` press, and this walks the metrics layer (a few MB) plus the whole consolidate
     * store to count sessions per harness, which every OTHER tab needs `refresh()` to stay cheap
     * for. The RAW layer (gigabytes) is never walked here — the harness list's `size` column is the
     * metrics-only weight, the same figure `agentop backup --plan` would report for that layer.
     */
    async backupStatus(): Promise<ControlBackupStatus> {
      const p = await readPreferences()
      const prefs = readBackupPrefs(p)
      const [measured, consolidated, entries, github] = await Promise.all([
        Promise.resolve(layerSizesNow()),
        loadConsolidated().catch(() => new Map()),
        loadBackupHistory().catch(() => []),
        // Undefined on a read failure, never `{configured:false}`: "we could not look" and "it is
        // off" are different facts, and `githubRows` says the same honest sentence for both without
        // this one having to pretend it knows which.
        readGithubSection().catch(() => undefined),
      ])

      const sessionCounts: Partial<Record<HarnessId, number>> = {}
      for (const sess of consolidated.values()) {
        const h = (sess.harness ?? 'claude') as HarnessId
        sessionCounts[h] = (sessionCounts[h] ?? 0) + 1
      }
      const byHarness = measured?.sizes.metrics.byHarness ?? {}
      const emptyLayerLabels: ControlBackupConfig['layerSizes'] =
        { metrics: null, repos: null, archive: null, raw: null }
      const layerSizes = measured?.labels ?? emptyLayerLabels
      // The same measurement, in raw bytes — see `ControlBackupConfig.layerBytes`. `repos` stays
      // null for the same reason its label does: unmeasurable ahead of a run.
      const layerBytes: ControlBackupConfig['layerBytes'] = measured
        ? {
            metrics: layerTotal(measured.sizes, 'metrics'),
            repos: null,
            archive: layerTotal(measured.sizes, 'archive'),
            raw: layerTotal(measured.sizes, 'raw'),
          }
        : { metrics: null, repos: null, archive: null, raw: null }
      const perHarnessLast = lastPerHarness(entries)

      const harnesses: ControlBackupHarness[] = HARNESS_ORDER.map(id => {
        const at = perHarnessLast[id]
        // A recorded backup once covered this harness, and its file is gone — see
        // `backup-store.ts`'s `markPresence`. Checked only when there is no PRESENT one, so a
        // harness with several records never has to look past the newest that still exists.
        const gone = !at && entries.some(e => e.harnesses.includes(id))
        return {
          id,
          enabled: prefs.harnesses.includes(id),
          sessions: sessionCounts[id] ?? 0,
          sizeLabel: formatBytes(byHarness[id] ?? 0),
          ...(at ? { lastBackupAt: at } : {}),
          ...(gone ? { lastBackupGone: true } : {}),
        }
      })

      // What you can RESTORE from. Unchanged — see the same note in `backup-routes.ts`.
      const last = lastBackup(entries)
      // The SCHEDULE asks when one last RAN, which a pruned file still answers — see `lastBackupRun`.
      const st = scheduleStatus({
        schedule: prefs.schedule, customHours: prefs.customHours,
        atHour: prefs.atHour, days: prefs.days, tzOffsetMinutes: new Date().getTimezoneOffset(),
        lastAt: lastBackupRun(entries)?.at ?? null, nowMs: Date.now(),
        serverRunning: existsSync(join(AGENTISTICS_DATA_DIR, 'events-producer.json')),
      })

      return {
        harnesses,
        config: {
          layers: prefs.layers,
          scheduleLayers: prefs.scheduleLayers,
          destDir: prefs.destDir,
          schedule: prefs.schedule,
          scheduleActive: st.kind === 'next',
          keep: prefs.keep,
          retainedLabel: formatBytes(retainedTotal(entries.filter(e => e.present))),
          secretsCount: omittedSecrets().length,
          layerSizes,
          layerBytes,
          ...(resolveArchiveMode(p) ? { archiveMode: resolveArchiveMode(p) } : {}),
          ...(last
            ? { last: { at: last.at, bytesLabel: formatBytes(last.archiveBytes), skipped: last.skipped } }
            : {}),
        },
        // Newest first already — see `loadBackupHistory`.
        history: entries.map(e => ({
          at: e.at,
          layers: e.layers,
          harnesses: e.harnesses,
          bytesLabel: formatBytes(e.archiveBytes),
          skipped: e.skipped,
          presence: e.presence,
        })),
        github,
      }
    },

    // Best-effort, exactly like `setMouse`: a machine that cannot write its preferences still gets
    // the toggle for this run.
    async setBackupHarness(harness: HarnessId, on: boolean): Promise<void> {
      try {
        const p = await readPreferences()
        const prefs = readBackupPrefs(p)
        const set = new Set(prefs.harnesses)
        if (on) set.add(harness); else set.delete(harness)
        await writePreferences({
          ...p,
          // HARNESS_ORDER, never the Set's own iteration order — the same discipline `readBackupPrefs`
          // itself follows, so a preference written here reads back in the order every other surface
          // already expects.
          backup: { ...(p.backup ?? {}), harnesses: HARNESS_ORDER.filter(h => set.has(h)) },
        })
      } catch { /* best-effort — see above */ }
    },

    // Delegates to the same writer `agentop backup schedule` calls (`cli-backup.ts`'s
    // `writeBackupSchedule`) — one implementation of the read-modify-write, not three.
    async setBackupSchedule(schedule: BackupScheduleId): Promise<ActionResult> {
      await writeBackupSchedule(schedule)
      return { ok: true, message: S().backupScheduleSet(schedule) }
    },

    /**
     * The layers editor's `enter` — set the layers a MANUAL run writes. Delegates to
     * `writeBackupLayers`, the same writer `agentop backup config --layers` and the web's format
     * picker call, which is what enforces `metrics` staying in the set even if this were ever
     * called with a draft that dropped it.
     */
    async setBackupLayers(layers: BackupLayer[]): Promise<ActionResult> {
      const written = await writeBackupLayers(layers)
      return { ok: true, message: S().backupLayersSet(written.join(', ')) }
    },

    /** Same, for the layers a SCHEDULED run writes. */
    async setBackupScheduleLayers(layers: BackupLayer[]): Promise<ActionResult> {
      const written = await writeBackupScheduleLayers(layers)
      return { ok: true, message: S().backupScheduleLayersSet(written.join(', ')) }
    },

    /**
     * Run a backup now, streaming into `onOutput` — the same channel a rebuild uses.
     *
     * Calls `performBackup`, the ONE implementation `agentop backup` itself calls (`cli-backup.ts`):
     * the cockpit decides nothing about what a backup carries, it only presses the button.
     */
    async runBackup(): Promise<ActionResult> {
      const prefs = readBackupPrefs(await readPreferences())
      const result = await performBackup(
        prefs,
        { layers: prefs.layers, harnesses: prefs.harnesses, destDir: prefs.destDir },
        line => publishLines([line]),
      )
      return result.ok
        ? { ok: true, message: S().backupRunOk(formatBytes(result.record.archiveBytes)) }
        : { ok: false, message: result.reason }
    },

    /**
     * The output channel, straight from `cli-stream.ts`.
     *
     * A pass-through rather than a second registry: the streaming helpers are module-level (one
     * control center per process), and a host that kept its own subscriber set would be a second
     * place for a line to get lost.
     */
    onOutput(handler: (line: string) => void): () => void {
      return onOutputLine(handler)
    },

    async readLog(source: LogSource, maxLines: number): Promise<string[]> {
      const runtime = await resolveLogRuntime(source)
      if (runtime === 'local') return tailFile(SERVER_LOG, maxLines)
      const ids = await dockerIds(MACHINE_FILTER)
      if (!ids.length) return []
      // `2>&1` inside the shell rather than two pipes read separately: a container writes to both
      // streams and reading them apart would interleave the log in the wrong order.
      const r = await sh(['sh', '-c', `docker logs --tail ${maxLines} ${ids[0]} 2>&1`])
      if (r.code !== 0) return []
      return r.out.split('\n').filter(line => line.length > 0)
    },

    /**
     * The session fleet, already decided and already localized.
     *
     * The poller is created ONCE and reused, which is not an optimization: it carries the previous
     * frame digest and the previous state of every session between calls, and those are what make
     * movement detectable and the bell a transition rather than a level. A fresh poller each call
     * would have no previous frame to compare against, so no session could ever be seen to move and
     * every waiting one would ring the bell every five seconds.
     */
    /**
     * The deep half of the sessions search — see `ControlHost.searchTranscripts`.
     *
     * Deliberately NOT folded into `sessions()`: that runs every 5 seconds, and reading 475 MB on
     * a timer to answer a question nobody asked is the difference between a search and a disk
     * burner. It is called only while the search field holds something, and the screen debounces.
     */
    async searchTranscripts(query: string): Promise<TranscriptSearch> {
      const r = await runTranscriptSearch(query, liveTranscriptDeps())
      return {
        ids: r.ids,
        covered: r.covered,
        failed: r.failed,
        ...(r.unavailable ? { unavailable: r.unavailable } : {}),
      }
    },

    followSessions(receive, history) {
      let previous: Set<string> | null = null
      let lastFall: number | undefined
      let first = true
      let closed = false
      let latest: ControlSessions | undefined
      const stream = followFleet(`http://127.0.0.1:${PORT}/api/fleet/events?lang=${lang}&closed=0`, wire => {
        const rows = wire.rows as ControlSession[]
        const waiting = new Set(rows.filter(sessionNotify).map(r => r.id))
        const rang = previous === null ? [] : [...waiting].filter(id => !previous!.has(id))
        previous = waiting
        const fall = (wire.fell as ControlSessions['fell'])?.atMs
        latest = {
          sessions: rows, attention: wire.attention as number, rang,
          finishedTasks: wire.finishedTasks as string[],
          unavailable: wire.unavailable as string | undefined,
          fell: wire.fell as ControlSessions['fell'],
          baseline: wire.baseline as ControlSessions['baseline'],
          detachHint: latest?.detachHint,
          restorable: fall === lastFall ? latest?.restorable : undefined,
        }
        receive(latest)
        if (first || fall !== lastFall) {
          // Crash offers include the host's dismissal and resumability rules. Read them once
          // on connection and when the fall changes. Late reads contribute host metadata only.
          void this.sessions?.().then(next => {
            if (!closed && next && latest && lastFall === fall) {
              latest = { ...latest, detachHint: next.detachHint, restorable: next.restorable, rang: [] }
              receive(latest)
            }
          }).catch(() => { /* A later fallback retries host metadata; the pushed rows stay current. */ })
        }
        first = false; lastFall = fall
      }, { history })
      return { ...stream, close: () => { closed = true; stream.close() } }
    },

    async sessions(): Promise<ControlSessions> {
      // `S()` rather than `this.lang`: the language is a closure variable `setLang` reassigns, and
      // reading it through `this` would break the moment a caller detached the method.
      const s = S()
      // See `fleet-profile.ts`: this breakdown exists because the cold `/api/fleet` cost (~29s,
      // measured after `chat-tail.ts`'s fix) has NOT been traced past `readRegistry`/`scanProcesses`/
      // `loadConversations`/`loadHarnessSessions`/`backend.list` (individually measured and ruled
      // out — they run inside `poller.poll()`'s own `Promise.all`). Every phase below is a candidate
      // that has not yet been measured; run with `AGENTISTICS_PROFILE_FLEET=1` on the slow machine.
      /*
       * ASK THE SERVER'S POLLER BEFORE BUILDING A SECOND ONE.
       *
       * `working` is MOVEMENT — the frame changed since the LAST poll of that poller — and a state
       * must additionally be seen twice before it is believed. Both live in the poller's own
       * memory, so a poller that has just started reads a producing session as `waiting`, and a
       * `running only` filter then hides it. Measured at one instant: the long-lived server said
       * all four sessions were `working` while a freshly built host said all four were `waiting`.
       * That is "aqui aparecem 4 e no agentop só 3".
       *
       * `null` means there is no server to ask — an ordinary answer, since the cockpit's whole
       * purpose includes a machine whose server is stopped — and the local poller answers as it
       * always did. The server never asks itself. See `shared-snapshot.ts`.
       */
      const shared = isServerProcess()
        ? null
        : await timeFleetPhase(
          'sessions: readServerSnapshot',
          () => readServerSnapshot<SessionSnapshot>(lang),
        )
      const hub = shared
        ? null
        : await timeFleetPhase('sessions: ensureSessionHub', ensureSessionHub)
      const snap = shared
        ?? await timeFleetPhase('sessions: hub.read', () => hub!.read())
      // Carried on every snapshot so the cockpit can state it permanently: a user who cannot get
      // out of a session is stranded in a buffer that hides their shell, and a line printed once
      // before the handover scrolls away the moment anything else happens.
      const detachHint = await timeFleetPhase(
        'sessions: detachHint',
        cachedDetachHint,
      )
      // Read on every snapshot rather than cached: the toggle and the verb both write it, and a
      // stale copy would leave a task the user just finished still heading a live section.
      const finishedTasks = (await timeFleetPhase('sessions: readPreferences', readPreferences)).finishedTasks ?? []
      // The 30-day behaviour baseline, computed by the same pure `cachedBaseline` over the same
      // on-disk consolidate store that `/api/fleet` reads for the web sessions view — so the
      // cockpit and the dashboard compute the same "typical" from the same facts. They are
      // separate OS processes, each holding its own module-level cache (`fleet-baseline.ts`), not
      // a shared one: agreement holds up to each process's own 5-minute TTL, not by construction.
      // A failed store read costs freshness, never the fleet: the fleet is what this method is for.
      const baseline = await timeFleetPhase(
        'sessions: cachedBaseline',
        () => fleetBaseline(isServerProcess(), async () => [...(await loadConsolidated()).values()], async () => (await import('./native-gate')).nativeExperimentalOn()),
      ).catch(() => undefined)
      // Resolved per session and MEMOIZED by directory: a directory does not change repository, and
      // this poll runs every five seconds over the whole fleet — asking git three times per session
      // per tick would be a hundred processes a minute to learn the same thing. What the registry
      // recorded at spawn is handed over with it, so a worktree somebody has since removed keeps
      // the project it belongs to instead of becoming one.
      const repoFactsStart = performance.now()
      const facts = await Promise.all(snap.sessions.map(v => repoFacts(v.cwd, v.recordedRepo)))
      markFleetPhase(`sessions: repoFacts x${snap.sessions.length}`, repoFactsStart)
      // What the machine LOST and could start again — named row by row for the offer, from the
      // SAME selection the count below reports. Read off the snapshot the poll already produced
      // rather than recomputed, so the screen cannot be shown two answers to one question while a
      // poll is in flight.
      // …and withheld once the user has ANSWERED this fall. `restorable` is what raises the modal,
      // so the dismissal is applied here rather than in the screen: the screen is remounted from
      // scratch on every attach/detach and cannot remember anything. `fell` itself is left intact —
      // the summary row and the list's own section keep saying what happened, because dismissing
      // the offer is a statement about the QUESTION, not about the event.
      const fellAt = snap.fell?.atMs
      const answered = fellAt !== undefined && dismissedFallMs !== null && fellAt <= dismissedFallMs
      const restorable = answered || isInitialSnapshot(snap)
        ? []
        : await timeFleetPhase('sessions: restorableSessions', () => restorableSessions(snap.fell?.entries ?? []))
      // NATIVE.LIFE: the engine's own sessions join as ordinary rows (`native-fleet.ts`) — no pane, no
      // registry record, so the poller never sees them. A failed read is an empty native half.
      const native = await timeFleetPhase('sessions: loadNativeFleet', () => loadNativeFleet(lang)).catch(() => [])
      const managedIds = new Set(snap.sessions.map(v => v.id))
      const nativeRows = native.filter(n => !managedIds.has(n.id))
      // Only a MEASURED wait counts toward "N waiting on you" — an unmeasured open session is `unknown`.
      const nativeAttention = nativeRows.filter(n => n.state === 'waiting' || n.state === 'waiting-approval').length
      return {
        ...(restorable.length > 0 ? { restorable } : {}),
        historyLoading: isInitialSnapshot(snap),
        sessions: [...snap.sessions.map((v, i) => toControlSession(v, s, facts[i])), ...nativeRows],
        attention: snap.attention + nativeAttention,
        rang: snap.rang,
        // Only the COUNT and the instant travel: the rows themselves are already in `sessions`,
        // marked `fell`, and shipping the set twice is two things that can disagree about it.
        ...(snap.fell && snap.fell.entries.length > 0
          ? { fell: { count: snap.fell.entries.length, atMs: snap.fell.atMs } }
          : {}),
        ...(finishedTasks.length > 0 ? { finishedTasks } : {}),
        ...(detachHint ? { detachHint } : {}),
        ...(snap.unavailable ? { unavailable: snap.unavailable } : {}),
        ...(baseline ? { baseline } : {}),
      }
    },

    async attachSession(id: string): Promise<AttachTicket | null> {
      const s = S()
      const backend = await resolveBackend()
      if (await backend.unavailable()) return null
      // The label comes from the registry so the sentence printed on the way in names what the user
      // selected, not an id they never typed.
      const managed = (await readRegistry()).find(r => r.id === id)
      // F2.0b — attaching to a LIVE structured session IS "open in terminal": its child ends and the
      // same conversation resumes as a TUI under this id first. A failure leaves the attach command
      // saying, in a sentence, that there is no terminal to enter.
      if (backend.toTerminal) await backend.toTerminal(id).catch(() => null)
      return {
        argv: backend.attachCommand(id),
        detachHint: await backend.detachHint(),
        label: managed?.label ?? id,
      }
    },

    /**
     * Stop a session, and delete its registry entry only once the backend CONFIRMS it is gone.
     *
     * The same rule `agentop session kill` follows, and for the same reason: clearing the entry on an
     * unconfirmed kill turns a still-running session into one nothing can name again.
     */
    /**
     * Stop the current turn without ending the session.
     *
     * `Escape` is the key, taken from what `attention-rules.ts` already records these CLIs printing
     * while they work — `esc to interrupt` — rather than assumed. It is REFUSED unless the session
     * is measurably working: Escape into an idle prompt closes whatever the harness has open (a
     * picker, a dialog, its own transcript view), which is not what "stop" means and is not undone
     * by pressing it again.
     */
    /**
     * Advance a session's harness to its next mode — see `mode-spec.ts`.
     *
     * The liveness is re-read from the BACKEND rather than from a poll snapshot, exactly as
     * `interruptSession` and `answerSession` do: this sends a keystroke into a real terminal, and a
     * five-second-old view of what is running is what would send it into a session that has ended.
     *
     * A harness with no probed spec is refused BY NAME. There is no safe fallback key: shift+tab
     * means something else in most terminals, and sending it blind into an assistant is a keypress
     * nobody asked for — the same refusal `choiceKey` makes for a numbered dialog.
     */
    async cycleSessionMode(id: string, target?: string): Promise<ActionResult> {
      const s = S()
      const backend = await resolveBackend()
      const blocked = await backend.unavailable()
      if (blocked) return { ok: false, message: blocked }

      const managed = (await readRegistry()).find(m => m.id === id)
      if (!managed) return { ok: false, message: s.sessNoRegistryEntry }
      // F4.D — a structured session has no footer and no cycle key: "next" is the next entry of the
      // modes its protocol lists, set directly.
      const choices = backend.modesOf?.(id)
      if (choices && choices.length > 0 && backend.setMode) {
        const now = backend.modeOf?.(id)?.id
        const at = choices.findIndex(m => m.id === now)
        const next = choices[(at + 1) % choices.length]!
        return (await backend.setMode(id, next.id)) && (await recordChipMode(id, backend), true) ? { ok: true, message: s.sessModeCycled } : { ok: false, message: s.sessSendFailed(id) }
      }
      const spec = modeSpecFor(managed.harness)
      if (!spec) return { ok: false, message: s.sessModeUnknown(managed.harness) }

      const live = (await backend.list().catch(() => [])).find(b => b.id === id)
      if (!live?.alive) return { ok: false, message: s.sessNotRunning }

      // MODE.NOQ — a NAMED target is reached by pressing and READING, never by a count computed from the
      // table: whether a mode is in the cycle depends on how the process was started (claude's bypass).
      if (target) {
        const frame = async () => modeOf(await backend.capture(id, SEND_CAPTURE_LINES).catch(() => [] as string[]), spec)?.id ?? null
        const out = await cycleToMode(spec, target, {
          sendKey: key => backend.sendKey(id, key),
          readMode: frame,
          sleep: ms => new Promise(r => setTimeout(r, ms)),
        })
        // Named in the reader's language when the mode has a canonical twin, else in the harness's own word.
        const canonical = canonicalOfTuiMode(target)
        const named = canonical ? CANONICAL_MODE_TEXT[canonical][lang === 'pt' ? 'pt' : 'en'].label : (spec.modes.find(m => m.id === target)?.label ?? target)
        if (out === 'reached') return { ok: true, message: named }
        if (out === 'send-failed') return { ok: false, message: s.sessSendFailed(id) }
        if (out === 'unread') return { ok: false, message: s.sessModeUnread }
        return { ok: false, message: s.sessModeUnreachable(named) }
      }
      // The mode AFTER the key is whatever the harness moved to, and only the next poll can say —
      // so the answer names the act rather than claiming an outcome it has not read.
      return (await backend.sendKey(id, spec.cycleKey))
        ? { ok: true, message: s.sessModeCycled }
        : { ok: false, message: s.sessSendFailed(id) }
    },

    /**
     * F4.D — set a structured session's mode through its driver. The id must be one the protocol listed
     * for THIS session: an id the driver does not know is refused by the driver, never guessed at here.
     */
    async setSessionMode(id: string, modeId: string): Promise<ActionResult> {
      const s = S()
      const backend = await resolveBackend()
      const blocked = await backend.unavailable()
      if (blocked) return { ok: false, message: blocked }
      const managed = (await readRegistry()).find(m => m.id === id)
      if (!managed) return { ok: false, message: s.sessNoRegistryEntry }
      const live = (await backend.list().catch(() => [])).find(b => b.id === id)
      if (!live?.alive) return { ok: false, message: s.sessNotRunning }
      const choices = backend.modesOf?.(id)
      if (!choices || !backend.setMode) return { ok: false, message: s.sessModeUnknown(managed.harness) }
      if (!choices.some(m => m.id === modeId)) return { ok: false, message: s.sessModeUnknown(managed.harness) }
      return (await backend.setMode(id, modeId)) && (await recordChipMode(id, backend), true) ? { ok: true, message: choices.find(m => m.id === modeId)!.label } : { ok: false, message: s.sessSendFailed(id) }
    },

    /**
     * 1.20 — switch a structured session's model through its protocol. The id must be one the protocol listed for
     * THIS session; the driver vets it (opencode's free tier on a build below 1.18.0 is refused, never sent).
     */
    async setSessionModel(id: string, modelId: string): Promise<ActionResult> {
      const s = S()
      const backend = await resolveBackend()
      const blocked = await backend.unavailable()
      if (blocked) return { ok: false, message: blocked }
      const managed = (await readRegistry()).find(m => m.id === id)
      if (!managed) return { ok: false, message: s.sessNoRegistryEntry }
      const live = (await backend.list().catch(() => [])).find(b => b.id === id)
      if (!live?.alive) return { ok: false, message: s.sessNotRunning }
      const models = backend.modelsOf?.(id)
      const pt = lang === 'pt'
      if (!models || !backend.setModel || !models.options.some(m => m.id === modelId)) {
        return { ok: false, message: pt ? 'Esta sessão não oferece esse modelo.' : 'This session does not offer that model.' }
      }
      const r = await backend.setModel(id, modelId)
      if (r.ok) {
        await recordSwitchedModel(id, modelId)
        return { ok: true, message: pt ? `Modelo: ${modelId}` : `Model: ${modelId}` }
      }
      if (r.blocked) {
        const n = harnessBlockedNotice(managed.harness, r.blocked)
        return { ok: false, message: pt && n.pt ? n.pt : n.message, ...(n.action ? { action: n.action } : {}) }
      }
      return { ok: false, message: r.reason }
    },

    async rewindSession(id: string, prompt: string, occurrence: number): Promise<ActionResult> {
      const s = S()
      const backend = await resolveBackend()
      const blocked = await backend.unavailable()
      if (blocked) return { ok: false, message: blocked }
      const managed = (await readRegistry()).find(m => m.id === id)
      if (!managed) return { ok: false, message: s.sessNoRegistryEntry }
      // claude's menu is the only one measured (`claude-rewind.ts`). Anything else is refused by
      // NAME rather than driven blind — a guessed key sequence in someone's session is the defect.
      if (managed.harness !== 'claude' || !backend.rewindTo) {
        return { ok: false, message: s.sessRewindUnsupported(managed.harness) }
      }
      const live = (await backend.list().catch(() => [])).find(b => b.id === id)
      if (!live?.alive) return { ok: false, message: s.sessNotRunning }
      // Never on an open dialog: Esc Esc there answers the dialog, it does not open the menu.
      const frame = await backend.capture(id, SEND_CAPTURE_LINES).catch(() => [] as string[])
      const rules = rulesFor(managed.harness)
      if (rules && dialogOnScreen(rules, frame)) {
        return { ok: false, message: s.sessPromptBlocked }
      }
      const out = await backend.rewindTo(id, prompt, occurrence)
      if (out === 'done') {
        // The chat cuts at this point until the transcript catches up — see `rewind-pending.ts`.
        if (managed.conversationId) recordRewind(managed.conversationId, { prompt, occurrence, atMs: Date.now() })
        return { ok: true, message: s.sessRewound }
      }
      return { ok: false, message: s.sessRewindFailed(out) }
    },

    async sendQueuedNow(id: string, access: { localShell?: boolean } = {}): Promise<ActionResult> {
      const s = S()
      const backend = await resolveBackend()
      const blocked = await backend.unavailable()
      if (blocked) return { ok: false, message: blocked }
      const managed = (await readRegistry()).find(m => m.id === id)
      if (!managed) return { ok: false, message: s.sessNoRegistryEntry }
      if (managed.harness !== 'claude' || !backend.sendQueuedNow) {
        return { ok: false, message: s.sessSendNowUnsupported(managed.harness) }
      }
      const live = (await backend.list().catch(() => [])).find(b => b.id === id)
      if (!live?.alive) return { ok: false, message: s.sessNotRunning }
      // The outcome is read off the screen, not assumed from the keystroke — see `sendNow.ts`.
      if (access.localShell === false && backend.isStructured?.(id) !== true) return { ok: false, message: 'Terminal sessions require localShell.' }
      const outcome = await backend.sendQueuedNow(id)
      return { ok: sendNowDelivered(outcome), message: s.sessSendNowOutcome(outcome, id) }
    },

    async openInTerminal(id: string): Promise<ActionResult> {
      const s = S()
      const backend = await resolveBackend()
      if (!backend.toTerminal) return { ok: false, message: s.sessTerminalNotStructured }
      const out = await backend.toTerminal(id).catch(() => ({ ok: false as const, why: 'spawn-failed' as const }))
      if (out.ok) return { ok: true, message: s.sessTerminalOpened }
      if (out.why === 'no-resume') {
        const row = (await readRegistry()).find(r => r.id === id)
        return { ok: false, message: s.sessTerminalNoResume(row ? row.harness : id) }
      }
      return {
        ok: false,
        message: out.why === 'not-structured' ? s.sessTerminalNotStructured
          : out.why === 'no-conversation' ? s.sessTerminalNoConversation : s.sessTerminalFailed,
      }
    },

    /**
     * FALLBACK.STRUCTURED — "back to the new mode": a row that fell to tmux (or was born there) is ended
     * and its SAME conversation resumed over the harness's protocol, with everything the row carries
     * (account, task, folder, role, note — `inherit`). The reopen machinery, nothing new: the row is
     * replaced the way an account switch replaces it. A relaunch the driver refuses falls to tmux by the
     * spawn's own rule; the answer then says so, in a sentence, and the conversation is not lost.
     */
    async backToStructured(id: string, access: { localShell?: boolean } = {}): Promise<ActionResult> {
      const pt = lang === 'pt'
      const backend = await resolveBackend()
      const row = (await readRegistry()).find(m => m.id === id)
      if (!row) return { ok: false, message: S().sessNoRegistryEntry }
      // Before the live terminal is ended below: a refusal must leave the session exactly as it was.
      const outOfScope = harnessScopeMessage(row.harness)
      if (outOfScope) return { ok: false, message: outOfScope }
      if (backend.isStructured?.(id)) {
        return { ok: true, message: pt ? 'Esta sessão já roda no modo novo.' : 'This session already runs in the new mode.' }
      }
      const conversationId = row.conversationId
      if (!conversationId) {
        return { ok: false, message: pt ? 'Esta sessão não tem uma conversa vinculada para retomar.' : 'This session has no linked conversation to resume.' }
      }
      const live = (await backend.list().catch(() => [])).find(b => b.id === id)
      if (live?.alive) {
        // A mode migration ends the session first: never one something live is using (the guard inside the kill says so, in words).
        let held = false
        const ended = await killAndRetireSession(id, () => backend.kill(id), undefined, { endReason: 'mode-migration' }).catch(e => { held = e instanceof HoldError; return false })
        if (held) return { ok: false, message: pt ? 'Esta sessão está em uso agora: a mudança de modo espera terminar. Nada mudou.' : 'This session is in use right now: the mode change waits until that ends. Nothing changed.' }
        if (!ended) return { ok: false, message: pt ? 'Não foi possível encerrar a sessão no terminal. Nada mudou.' : 'The session could not be ended in the terminal. Nothing changed.' }
      }
      const out = await this.resumeSession!({
        localShell: access.localShell,
        sessionId: conversationId, harness: row.harness, cwd: row.cwd, label: row.label ?? '',
        replaces: id, attach: false, origin: 'web', force: true,
      }).catch(e => ({ ok: false, message: e instanceof Error ? e.message : String(e) }) as SpawnSessionResult)
      if (!out.ok) return { ok: false, message: out.message }
      const nowStructured = out.id ? backend.isStructured?.(out.id) === true : false
      return nowStructured
        ? { ok: true, ...(out.id ? { id: out.id } : {}), message: pt ? 'Sessão de volta ao modo novo (a mesma conversa, retomada).' : 'Session back in the new mode (the same conversation, resumed).' }
        : { ok: true, ...(out.id ? { id: out.id } : {}), message: pt ? 'A conversa foi retomada, mas o modo novo não subiu; ela segue no terminal.' : 'The conversation was resumed, but the new mode did not start; it continues in the terminal.' }
    },

    async forkSession(id: string, callerVerified = false, force = false, access: { localShell?: boolean } = {}): Promise<ActionResult> {
      const pt = lang === 'pt'
      const backend = await resolveBackend()
      const row = (await readRegistry()).find(m => m.id === id)
      if (!row) return { ok: false, message: S().sessNoRegistryEntry }
      const outOfScope = harnessScopeMessage(row.harness)
      if (outOfScope) return { ok: false, message: outOfScope }
      if (!backend.isStructured?.(id) || !row.conversationId) {
        return { ok: false, message: pt ? 'Só uma sessão em andamento no modo novo, com conversa vinculada, pode ser ramificada.' : 'Only a running session in the new mode, with a linked conversation, can be forked.' }
      }
      // The fork is a NEW row beside the original: it files under the same task and carries the same
      // name with a suffix, and the original is left exactly as it was.
      const launch = forkLaunch(await withEffectiveModel(row), row.harness,{ mode: backend.modeOf?.(id)?.canonical, model: backend.modelsOf?.(id)?.current })
      const out = await this.spawnSession!({
        localShell: access.localShell,
        harness: row.harness, cwd: row.cwd, attach: false, origin: 'web', forkOf: row.conversationId,
        ...launch,
        label: `${row.label ?? row.harness} (fork)`,
        ...(row.task ? { task: row.task } : {}),
        ...(callerVerified ? { callerVerified: true } : {}),
        // "Start anyway", confirmed by the person after the memory gate refused: the SAME request, past the gate.
        ...(force ? { force: true } : {}),
      }).catch(e => ({ ok: false, message: e instanceof Error ? e.message : String(e) }) as SpawnSessionResult)
      return {
        ok: out.ok, message: out.message, ...(out.id ? { id: out.id } : {}),
        ...(!out.ok && out.admission ? { memoryRefusal: { ...(out.queued?.id ? { queuedId: out.queued.id } : {}) } } : {}),
      }
    },

    async interruptSession(id: string): Promise<ActionResult> {
      const s = S()
      const backend = await resolveBackend()
      const blocked = await backend.unavailable()
      if (blocked) return { ok: false, message: blocked }

      // Read the pane's LIVENESS the same way `answerSession` does, rather than trusting a poll
      // snapshot: this sends a keystroke into a real terminal, and a five-second-old view of what is
      // running is exactly what would send it into a session that has since ended.
      const live = (await backend.list().catch(() => [])).find(b => b.id === id)
      if (!live?.alive) return { ok: false, message: s.sessNotRunning }

      return (await backend.sendKey(id, 'Escape'))
        ? { ok: true, message: s.sessInterrupted(id) }
        : { ok: false, message: s.sessSendFailed(id) }
    },

    /**
     * `force`: the person confirmed "end anyway" on a session something live is using. Without it the
     * first press is refused (`held: true`) and nothing happens — not even the hand-off flush below.
     */
    async killSession(id: string, force: boolean | undefined = false, endReason: KillEndReason, access: { localShell?: boolean } = {}): Promise<ActionResult> {
      // A NATIVE session has no pane to kill: ENDING it is the engine's verb (`native-fleet.ts`).
      if (isNativeSessionId(id)) return runNativeVerb(id, 'kill', lang)
      const s = S()
      const backend = await resolveBackend()
      const blocked = await backend.unavailable()
      if (blocked) return { ok: false, message: blocked }
      const { refuseIfHeld, heldAsRefusal } = await import('./sessions/kill-door')
      const held = await refuseIfHeld((await readRegistry()).find(m => m.id === id) ?? { id }, { force, lang })
      if (held) return held
      // HANDOFF.RELAY: a predecessor's last answer to the owner reaches its successor before it dies.
      const { flushBeforeKill } = await import('./sessions/handoff-relay-io')
      const flushed = await flushBeforeKill(id, async (to, text) => (await this.promptSession!(to, text, access)).ok, lang, {
        canSend: async to => {
          if ((await readPreferences()).chatEnabled === false) return 'chat_disabled'
          if ((access.localShell === false || !CAPS.localShell) && backend.isStructured?.(to) !== true) return 'localShell required for terminal successor'
          return null
        },
      })
      let ended: boolean
      try { ended = await killAndRetireSession(id, () => backend.kill(id), undefined, { force, endReason }) } catch (e) { return heldAsRefusal(e, lang) }
      if (!ended) return { ok: false, message: s.sessKillUnconfirmed(id) }
      // MARKED finished, never deleted — see `retireSession`'s own docstring. Removing the row
      // took with it the only record of which conversation this was — the store had not caught up,
      // so there was nothing left to offer as reopenable and the session simply vanished from the
      // screen. A session you end is still a thing that happened, and picking it back up is the
      // ordinary next thing to want.
      forgetConversations()
      return { ok: true, message: flushed.warning ? `${s.sessKilled(id)} ${flushed.warning}` : s.sessKilled(id) }
    },

    /**
     * Mark a task finished, or reopen it.
     *
     * The state to SET rather than a toggle, so the screen and the store can never disagree about
     * what the button just did. Nothing about the sessions changes: a finished task is a statement
     * about the WORK, and its sessions stay listed, attachable and killable behind one switch.
     */
    /**
     * Start the offered sessions again, detached — or decline them.
     *
     * ACCEPTING is `reopenEntries`, the same thing "open the whole task" and "reopen what fell"
     * perform. It arrived here as its own copy of that loop, which made THREE implementations of
     * one gesture — the drift `task-reopen.ts` was extracted to end, reintroduced by two sessions
     * that could not see each other's work. The set is different, the act is not.
     *
     * DECLINING retires the rows it was offered. "No" here means the work is over, and without it
     * the same offer greets you on the next run and the one after, which is how a prompt becomes
     * something people clear without reading. Nothing is destroyed either way: a retired row stays
     * listed, and `endedAt` is exactly what keeps it out of the next crash group while leaving it
     * individually reopenable.
     */
    /**
     * The user has answered the offer for the fall at `atMs` — stop raising it.
     *
     * Monotonic (`Math.max`), so a poll that re-anchors onto an OLDER cluster — which
     * `planCrashGroup` permits within its 24-hour age limit — cannot lower the watermark and
     * bring the modal back naming a fall from three days ago.
     */
    dismissFall(atMs: number): void {
      dismissedFallMs = dismissedFallMs === null ? atMs : Math.max(dismissedFallMs, atMs)
    },

    async restoreSessions(ids: string[], accept: boolean): Promise<ActionResult> {
      const s = S()
      const registry = await readRegistry()
      const wanted = registry.filter(m => ids.includes(m.id))
      if (wanted.length === 0) return { ok: false, message: s.sessRestoreNone }

      if (!accept) {
        const stamp = new Date().toISOString()
        for (const m of wanted) await patchSession(m.id, { endedAt: stamp })
        return { ok: true, message: s.sessRestoreDeclined(wanted.length) }
      }

      const { opened, skipped, admissionRefusal, backendUnreadable } = await reopenEntries(wanted, s, lang)
      if (backendUnreadable) return { ok: false, message: s.sessBackendUnreadable }
      if (admissionRefusal) return { ok: false, message: admissionMessage(admissionRefusal, lang) }
      return opened > 0
        ? { ok: true, message: s.sessRestored(opened, skipped) }
        : { ok: false, message: s.sessRestoreFailed(skipped) }
    },

    /**
     * Finish a piece of work — asked when its session is STOPPED, which is the one moment somebody
     * knows the answer. It used to be a standing verb on every filed row; see `session-verbs.ts`.
     *
     * It writes BOTH places a delivery can be finished. `finishedTasks` is the cockpit's own switch
     * (it hides the task's sessions), and the BOARD is where a delivery's status actually lives —
     * `markTask` on the way out. Writing only the first is how the cockpit came to call work
     * finished that the board still drew in `To do`, and the board's own `markTask` has always
     * mirrored the other way. One gesture, one resulting state, whichever surface asked.
     *
     * The board write is best-effort and never fails the action: a machine with no board store is
     * still entitled to hide a finished task in its own cockpit.
     */
    async finishTask(task: string, done: boolean): Promise<ActionResult> {
      const s = S()
      if (!task) return { ok: false, message: s.sessNoTask }
      // B.2 S1 door e (AC-20): the board answers first; an open criterion is said with its keys and the task is NOT hidden
      // as finished. The one implementation lives in `finish-task-outcome.ts` so its behaviour is tested, not grepped.
      const { finishTaskOnBoard } = await import('./sessions/finish-task-outcome')
      return finishTaskOnBoard(task, done, {
        markDone: async t => {
          const { markTask } = await import('./sessions/task-web')
          // S2a: a finish that would raise the piece past the guard is REFUSED by the store (the result says why); the
          // cockpit's own `finishedTasks` hide switch is a view preference, not an authorization.
          const { unattributedContext } = await import('./delivery/guard')
          return markTask(t, 'done', 'cockpit', { guard: unattributedContext() })
        },
        finished: async () => (await readPreferences()).finishedTasks ?? [],
        setFinished: async next => { await writePreferences({ finishedTasks: next }) },
        say: { criteriaOpen: s.sessTaskCriteriaOpen, finished: s.sessTaskFinished, reopened: s.sessTaskReopened },
      })
    },

    /**
     * Remove a task NAME. The sessions filed under it survive, unfiled.
     *
     * Reported: the task list had grown to dozens of entries, some naming work that is over and
     * some whose sessions no longer exist. `finishTask` marks work DONE and hides its sessions
     * behind a switch — a statement about the work. This is a statement about the LABEL, and the
     * two are different requests.
     *
     * The name lives in TWO places, and clearing one is the bug: on each session, and in
     * `finishedTasks`. Leave it in the finished list and it goes on being a menu entry naming
     * nothing; leave it on the sessions and the task reappears the moment the list is rebuilt.
     */
    async deleteTask(task: string): Promise<ActionResult> {
      const s = S()
      if (!task.trim()) return { ok: false, message: s.sessNoTask }
      const prefs = await readPreferences()
      const plan = planTaskDelete({
        task,
        sessions: await readRegistry().catch(() => []),
        finished: prefs.finishedTasks ?? [],
      })
      if (taskDeleteIsNoop(plan)) return { ok: false, message: s.sessTaskUnknown(task) }

      for (const id of plan.clear) await patchSession(id, { task: undefined })
      if (plan.unfinish) {
        await writePreferences({ finishedTasks: (prefs.finishedTasks ?? []).filter(t => t !== task) })
      }
      return { ok: true, message: s.sessTaskDeleted(task, plan.clear.length) }
    },

    /**
     * Rename a session in BOTH places it can be named — agentop's registry and the harness itself.
     *
     * The registry write comes first and is unconditional: it is the one that always works, and a
     * rename that refused because the harness could not be reached would leave every `lost` row
     * unnameable. The harness half is then attempted through the shared `renameInHarness`, and
     * whatever became of it is SAID — see `renameMessage`.
     */
    async renameSession(id: string, label: string): Promise<ActionResult> {
      // A NATIVE session is named in ONE place, the engine's store — there is no harness half to type into.
      if (isNativeSessionId(id)) return runNativeVerb(id, 'rename', lang, { title: label })
      const s = S()
      const managed = (await readRegistry()).find(m => m.id === id)
      // Same title again: nothing to write and nothing to type into the harness.
      if (managed && isRenameNoop(managed, label)) return { ok: true, message: s.sessRenamed }
      // The INSTANT goes down with the name. A session can also be renamed from inside the harness,
      // and recency is the only non-arbitrary way to settle a disagreement between the two — a
      // stored name with no timestamp cannot take part in that. See `pickTitle`.
      const ok = await patchSession(id, { label, labelSince: Date.now() })
      if (!ok || !managed) return ok
        ? { ok: true, message: s.sessRenamed }
        : { ok: false, message: s.sessNoRegistryEntry }

      const backend = await resolveBackend()
      // A backend that cannot run at all is not a failed rename — the label is written and the row
      // reads correctly. It is the harness half that did not happen, and it is reported as such.
      const blocked = await backend.unavailable()
      const outcome = blocked
        ? ({ kind: 'skipped', reason: 'not-running' } as const)
        : await renameInHarness({ id, harness: managed.harness }, label.trim(), backend)
      // Remember whether the harness really got it, so only a CONFIRMED title is a later no-op.
      await patchSession(id, renameOutcomeRecord(outcome, label))
      return { ok: true, message: renameMessage(outcome, managed.harness, s) }
    },

    async noteSession(id: string, text: string): Promise<ActionResult> {
      const s = S()
      // A NATIVE session has no registry record: its note lives beside it (`native-notes.ts`).
      if (isNativeSessionId(id)) {
        const { writeNativeNote } = await import('./sessions/native-notes')
        try { await writeNativeNote(AGENTISTICS_DATA_DIR, id, text); return { ok: true, message: s.sessNoted } } catch { return { ok: false, message: s.sessNoRegistryEntry } }
      }
      const ok = await patchSession(id, { note: text })
      return ok ? { ok: true, message: s.sessNoted } : { ok: false, message: s.sessNoRegistryEntry }
    },

    /** Every task in use, most-used first — the order that puts what you are working on at the top. */
    async sessionTasks(): Promise<string[]> {
      const counts = new Map<string, number>()
      for (const m of await readRegistry()) {
        if (!m.task) continue
        counts.set(m.task, (counts.get(m.task) ?? 0) + 1)
      }
      return [...counts.entries()]
        .sort((a, b) => (b[1] - a[1]) || a[0].localeCompare(b[0]))
        .map(([task]) => task)
    },

    async taskSession(id: string, task: string): Promise<ActionResult> {
      const s = S()
      // A NATIVE session is filed on the board through the engine that owns it.
      if (isNativeSessionId(id)) return runNativeVerb(id, 'file', lang, { title: task })
      const ok = await patchSession(id, { task })
      return ok ? { ok: true, message: s.sessTasked } : { ok: false, message: s.sessNoRegistryEntry }
    },

    /**
     * Reopen a conversation as a NEW managed session.
     *
     * The only way the cockpit can act on something it did not start: it cannot attach to a foreign
     * process, but it can start a session that resumes the same conversation. The new session
     * inherits the conversation's NAME, so the row keeps reading the same after the swap.
     */
    async resumeSession(req: ResumeSessionRequest): Promise<SpawnSessionResult> {
      // ONE RESUME AT A TIME PER CONVERSATION — see resume-lock.ts. The check inside
      // `resumeSessionLocked` is a fresh live read, but a fresh read is not an exclusive one: two
      // `resume` requests for the SAME conversation arriving within milliseconds of each other
      // (two tabs, a phone and a desktop both reacting to a session that looked stuck at the same
      // instant) could both read "nobody holds this" before either had spawned, and both would
      // spawn. Measured on a real machine: two `claude --resume <same-id>` processes, 62ms apart,
      // both writing into one transcript. The lock serialises the whole check-and-spawn sequence
      // per conversation id, so the second caller's check only runs once the first has settled.
      // A NATIVE session is reopened by the engine, which keeps its id: nothing is spawned, nothing replaced.
      try {
        if (isNativeSessionId(req.sessionId)) {
          const out = await runNativeVerb(req.sessionId, 'resume', lang)
          return { ...out, ...(out.ok ? { id: req.sessionId } : {}) }
        }
        return await withResumeLock(req.sessionId, () => resumeSessionLocked(req, this))
      } catch (error) {
        return sessionActionError(lang, 'resume', req.sessionId, error)
      }
    },

    async switchSessionAccount(req: SwitchAccountRequest) {
      const { switchSessionAccountImpl } = await import('./sessions/account-switch-host')
      const backend = await resolveBackend()
      return switchSessionAccountImpl(req, {
        lang: lang === 'pt' ? 'pt' : 'en',
        backend,
        resume: r => resumeSessionLocked(r, this),
        withLock: (conv, fn) => withResumeLock(conv, fn),
        spawn: r => this.spawnSession!(r),
      })
    },

    /*
     * `openTask` USED TO LIVE HERE, and it is deliberately gone.
     *
     * Reopening every session of a piece of work is a real thing to want and a poor thing to offer
     * as a menu row two keys from `kill`: it spawns N live assistants, it was on every filed row,
     * and it was pressed by accident. It survives as `agentop session open` — the same
     * `task-reopen.ts` arithmetic, reached by typing the words — where it is a deliberate act.
     */

    /**
     * Reopen everything the machine took at once.
     *
     * The set is recomputed HERE rather than taken from the snapshot the screen is showing: a
     * snapshot is up to five seconds old, and this spawns real assistants. Recomputing costs one
     * registry read and one `tmux list-sessions`, and it is the difference between reopening what
     * fell and reopening what fell as of a moment ago.
     */
    async reopenFell(ids?: readonly string[], caller: { callerVerified?: boolean; localShell?: boolean } = {}): Promise<ActionResult> {
      const s = S()
      const backend = await resolveBackend()
      const blocked = await backend.unavailable()
      if (blocked) return { ok: false, message: blocked }

      const listed = await backend.list().catch(() => null)
      if (!listed) return { ok: false, message: s.sessBackendUnreadable }
      const backendIds = new Set(listed.map(b => b.id))
      const group = planCrashGroup({ entries: await readRegistry(), backendIds })
      if (!group || group.entries.length === 0) return { ok: false, message: s.sessNoFell }

      /**
       * `undefined` is the whole group; `[]` is nothing. The difference is the safety — see
       * `selectFell`. An id the group does not hold is REPORTED rather than dropped: it means the
       * caller is acting on a list that has moved, and a count that quietly shrinks is what makes
       * somebody press again.
       */
      const picked = selectFell(group.entries, ids ?? null)
      const { unknown } = picked
      // E-PUB-1 r2: a row of a harness this runtime does not serve is left as it is (never reopened, never retired).
      const chosen = picked.chosen.filter(e => harnessScopeMessage(e.harness) === null)
      if (chosen.length === 0 && picked.chosen.length > 0) return { ok: false, message: harnessScopeMessage(picked.chosen[0]!.harness)! }
      if (chosen.length === 0) {
        return { ok: false, message: unknown.length > 0 ? s.sessFellGone(unknown.length) : s.sessFellNonePicked }
      }

      const { plan, opened, skipped, admissionRefusal, backendUnreadable, accountRefusals, openedIds } = await reopenEntries(chosen, s, lang, caller)
      if (backendUnreadable) return { ok: false, message: s.sessBackendUnreadable }
      if (admissionRefusal) return { ok: false, message: admissionMessage(admissionRefusal, lang) }
      const base = s.sessFellOpened(opened, skipped + unknown.length, plan.heldElsewhere.length)
      if (accountRefusals.length === 0) {
        return taskReopenSucceeded(plan, opened)
          ? { ok: true, message: base }
          : { ok: false, message: s.sessFellNoneOpened(skipped + unknown.length) }
      }
      // PLAN.ACCOUNTS D3 — EXPLICIT PARTIAL RESULT. Every refused row keeps its typed reason and its
      // own sentence beside the rows that opened (and the ones already running, which are NOT
      // "opened"), and the whole answer carries the refusal's code so the HTTP boundary maps its
      // status. A group with one refused row is never reported as a plain success.
      const lead = accountRefusals.find(r => r.reason === 'account_unavailable') ?? accountRefusals[0]!
      return {
        ok: false,
        message: (opened > 0 ? base : s.sessFellNoneOpened(skipped + unknown.length)) + accountRefusals.map(r => ` ${r.message}`).join(''),
        accountRefusal: lead.reason,
        fell: { opened: openedIds, already: [...plan.already], refused: accountRefusals.map(r => ({ id: r.id, reason: r.reason, message: r.message })) },
      }
    },

    /**
     * ONE PROMPT, SEVERAL SESSIONS — and every one of them written the ordinary way.
     *
     * `promptSession` is called per session precisely because it RE-READS the screen at the moment
     * it types. A session that was running when the browser drew its list may be sitting on a
     * permission prompt now, where a typed sentence goes into the dialog's filter and the submit
     * takes whatever is highlighted. Sending N lines from one poll-old belief would be the one
     * gesture in this product able to answer a dozen dialogs at once.
     *
     * SEQUENTIAL, not parallel. Each send types into a tmux pane and waits for the pane to settle;
     * `pane-writer.ts` serialises writes per pane, but the sessions here are different panes and
     * would genuinely run at once — a dozen assistants all starting to work in the same instant is
     * a load spike on the machine the user is sitting at. One at a time is also what makes the
     * report readable in the order the list was shown.
     */
    async broadcastPrompt(ids: readonly string[], text: string, confirmed = false, access: { localShell?: boolean } = {}): Promise<ActionResult> {
      const s = S()
      const backend = await resolveBackend()
      const blocked = await backend.unavailable()
      if (blocked) return { ok: false, message: blocked }

      const fleet = await this.sessions?.()
      const rows = fleet?.sessions ?? []
      const plan = planBroadcast({
        text,
        ids,
        rows: rows.map(r => ({
          id: r.id,
          title: r.title,
          running: sessionRunning(r),
          // The row's own knowledge of an open dialog. The HOST still re-reads at write time; this
          // only keeps a doomed send out of the list before anything is typed.
          blocked: (r.approvalLines?.length ?? 0) > 0,
          // Read off the row's own reopen target, never inferred: it is absent exactly when the
          // harness cannot reopen by id, and promising to write to a row nothing can resurrect is
          // the failure this flag exists to avoid.
          reopenable: Boolean(r.resume),
        })),
      })
      if (!plan.ok) return { ok: false, message: s.sessBroadcastRefused(plan.reason, plan.skipped.length) }

      // Reopening is a consequential action, not an implementation detail of delivery. The
      // broadcast may queue/send to live rows immediately, but a closed row is held until the
      // person explicitly confirms the reopen in the same ConfirmModal used by other actions.
      const reopen = plan.targets.filter(t => t.needsReopen)
      if (needsReopenConfirmation(plan, confirmed)) {
        const names = reopen.map(t => t.title).join(', ')
        return {
          ok: false,
          confirm: true,
          message: lang === 'pt'
            ? `A mensagem também alcançará ${reopen.length} sessão(ões) fechada(s) (${names}) se você autorizar a reabertura.`
            : `This message will also reach ${reopen.length} closed session(s) (${names}) if you allow reopening them.`,
        }
      }

      const outcomes: BroadcastOutcome[] = []
      let reopened = 0
      for (const t of plan.targets) {
        /*
         * A CLOSED SESSION IS BROUGHT BACK BEFORE ANYTHING IS TYPED, and the reopen is CONFIRMED.
         *
         * `resumeSession` returns once it has started the session, not once the assistant is
         * listening, so writing immediately would type into a pane that is still coming up — and
         * reporting that as a send is worse than the skip this replaced. `waitRunning` polls the
         * fleet until the row is actually running, and a reopen that never becomes real is reported
         * as a failure for THAT session rather than silently prompting nothing.
         */
        if (t.needsReopen) {
          // The reopen target is read from the FLEET, never composed here: it names a conversation
          // and a directory, and the `resume` route makes the same read for the same reason.
          const row = rows.find(r => r.id === t.id)
          if (!row?.resume) {
            outcomes.push({ id: t.id, title: t.title, ok: false, message: controlStrings(lang).sessionsReopenNone })
            continue
          }
          const back = await this.resumeSession!({
            localShell: access.localShell,
            sessionId: row.resume.sessionId,
            harness: row.harness,
            cwd: row.cwd,
            label: row.named ? row.title : row.resume.title,
            // DETACHED, always. A broadcast is a message to several sessions at once; taking the
            // terminal for one of them is not something this gesture can mean.
            attach: false,
            ...(row.actionable ? { replaces: row.id } : {}),
          })
          if (!back.ok) {
            outcomes.push({ id: t.id, title: t.title, ok: false, message: back.message })
            continue
          }
          const live = await waitRunning(back.id ?? t.id, () => this.sessions?.())
          if (!live) {
            outcomes.push({ id: t.id, title: t.title, ok: false, message: s.sessBroadcastReopenSlow })
            continue
          }
          reopened++
          // The reopen mints a NEW row for the same conversation, so the prompt goes to that one.
          const out = await this.promptSession!(live, text, access)
          outcomes.push({ id: live, title: t.title, ok: out.ok, message: out.message })
          continue
        }
        if (access.localShell === false && backend.isStructured?.(t.id) !== true) {
          outcomes.push({ id: t.id, title: t.title, ok: false, message: 'Terminal sessions require localShell.' })
          continue
        }
        const out = await this.promptSession!(t.id, text, access)
        outcomes.push({ id: t.id, title: t.title, ok: out.ok, message: out.message })
      }
      const report = broadcastReport(outcomes, plan.skipped)
      return {
        // ANY delivery is a success for the gesture; the sentence carries the rest. A broadcast
        // where four of five landed is not a failure, and reporting it as one would send somebody
        // to re-send to the four that already have it.
        ok: report.sent > 0,
        message: s.sessBroadcastDone(report.sent, report.failed, report.skipped.length, reopened),
      }
    },

    /**
     * Type one line into a session and submit it, without attaching.
     *
     * The screen is RE-READ here rather than trusted from the snapshot, and that is the whole of the
     * safety: a session that was working five seconds ago may be sitting on a permission prompt now,
     * where its input line is a menu and a typed sentence is an answer to a question nobody read. A
     * poll-old belief is not good enough to write into somebody's session on.
     */
    async promptSession(id: string, text: string, access: { localShell?: boolean; sameSessionOnly?: boolean } = {}): Promise<ActionResult> {
      const s = S()
      const body = text.trim()
      if (!body) return { ok: false, message: s.sessPromptEmpty }

      const backend = await resolveBackend()
      const blocked = await backend.unavailable()
      if (blocked) return { ok: false, message: blocked }

      const managed = (await readRegistry()).find(m => m.id === id)
      if (!managed) return { ok: false, message: s.sessNoRegistryEntry }

      const live = (await backend.list().catch(() => [])).find(b => b.id === id)
      if (!live?.alive) {
        // A recovered outbox message belongs to this row. A racing exit cannot redirect it to a successor.
        if (access.sameSessionOnly) return { ok: false, message: s.sessNotRunning, failure: 'ended' }
        // No recorded conversation = nothing a holder could match (`conversationHeldBy` answers
        // undefined), so skip the /proc + harness-file scan `liveConversationHolders` costs.
        const holder = managed.conversationId
          ? conversationHeldBy(await liveConversationHolders(backend), managed.conversationId, id)
          : undefined
        if (holder?.kind === 'managed') {
          const out = await this.promptSession!(holder.id, body, access)
          return { ...out, ...(out.ok ? { id: holder.id } : {}) }
        }
        return { ok: false, message: s.sessNotRunning }
      }

      // A --bg CLI spawn owns its driver in ANOTHER process. Its relay makes list()/isStructured()
      // report it alive, but chatOf() is local to this server. Recover it before reading attention or
      // choosing a transport; otherwise we type into a tmux pane that does not exist and report 502.
      if (backend.isStructured?.(id) && !backend.chatOf?.(id)) {
        try { await backend.reattach?.() } catch { return { ok: false, message: s.sessSendFailed(id) } }
        // Never send terminal keys to a relay whose driver could not be recovered.
        if (backend.isStructured?.(id) && !backend.chatOf?.(id)) return { ok: false, message: s.sessSendFailed(id) }
      }

      if (access.localShell === false && backend.isStructured?.(id) !== true) return { ok: false, message: 'Terminal sessions require localShell.' }
      // F3.3 — a STRUCTURED session states its open request; a prompt then would race the answer the
      // person is being asked for (the screen rules below read a TUI footer it never draws).
      if (backend.attentionOf?.(id)) return { ok: false, message: s.sessPromptBlocked, failure: 'prompt' }

      // The structured protocol states whether input is blocked. Send through its driver;
      // Codex's TUI-only reliable paste method cannot address a structured process.
      if (backend.chatOf?.(id)) {
        return await deliverWithQueued(noticeStore, managed, body, async out => backend.sendText(id, out))
          ? { ok: true, message: s.sessPrompted(id) }
          : { ok: false, message: s.sessSendFailed(id) }
      }

      const frame = await backend.capture(id, SEND_CAPTURE_LINES).catch(() => [] as string[])
      if (promptIsBlocked(managed.harness, frame)) {
        return { ok: false, message: managed.harness === 'codex' ? s.sessCodexBlocked : s.sessPromptBlocked, failure: 'prompt' as const }
      }

      // A context HELD at spawn (no invisible channel, no first message then) rides in front of the
      // first real prompt, once — never sent alone, where the assistant would answer it.
      // Notices queued while the session was idle go in front of everything, the held context included.
      const outgoing = managed.pendingContext ? prependContext(managed.pendingContext, body) : body
      // What actually reached the pane: a `/model` with anything in front of it is not a command.
      let typed = ''
      const sent = await deliverWithQueued(noticeStore, managed, outgoing, async out => {
        typed = out
        return managed.harness === 'codex' && backend.sendTextReliable
          ? backend.sendTextReliable(id, out, managed.harness)
          : backend.sendText(id, out)
      })
      if (sent) {
        const switched = modelCommandOf(managed.harness, typed)
        if (switched) await recordSwitchedModel(id, switched)
        if (managed.pendingContext) await patchSession(id, { pendingContext: null }).catch(() => {})
        return { ok: true, message: s.sessPrompted(id) }
      }
      // A pane can change between the guard above and the actual write. Read it once more so a
      // startup/daemon prompt is explained as a question, while a dead pane gets the reopen path.
      const after = await backend.capture(id, SEND_CAPTURE_LINES).catch(() => [] as string[])
      const aliveAfter = (await backend.list().catch(() => [])).some(b => b.id === id && b.alive)
      const failure = classifySendFailure(managed.harness, after, aliveAfter)
      if (failure === 'prompt') return { ok: false, message: managed.harness === 'codex' ? s.sessCodexBlocked : s.sessPromptBlocked, failure }
      // `ended` only for a pane that is gone: a live one that did not take the keys is unconfirmed.
      return failure === 'unconfirmed'
        ? { ok: false, message: s.sessSendUnconfirmed(id), failure }
        : { ok: false, message: s.sessSessionEnded, failure }
    },

    /**
     * Answer the dialog this session is blocked on.
     *
     * Everything is checked at THIS instant rather than assumed from a snapshot: the session is
     * still asking, the options on screen are still the ones the user was shown, and the harness has
     * a verified way to select the one they picked. A snapshot is up to five seconds old, and an
     * answer sent to a question that has changed underneath it is both wrong and silent.
     */
    /**
     * Move a multi-question form to its next or previous question without answering the current
     * one — the only way off a MULTI-SELECT step. Re-reads the screen first, like `answerSession`:
     * the keys are pressed only into a form that is on screen NOW, on a harness whose form was
     * driven (`ApprovalSpec.steps`).
     */
    async stepDialog(id: string, dir: 'next' | 'back'): Promise<ActionResult> {
      const s = S()
      const backend = await resolveBackend()
      const blocked = await backend.unavailable()
      if (blocked) return { ok: false, message: blocked }
      const managed = (await readRegistry()).find(m => m.id === id)
      if (!managed) return { ok: false, message: s.sessNoRegistryEntry }
      if (backend.attentionOf?.(id) !== undefined) return { ok: false, message: s.sessStepUnknown(managed.harness) }
      const spec = approvalFor(managed.harness)
      if (!spec?.steps) return { ok: false, message: s.sessStepUnknown(managed.harness) }
      const live = (await backend.list().catch(() => [])).find(b => b.id === id)
      if (!live?.alive) return { ok: false, message: s.sessNotRunning }
      const rules = rulesFor(managed.harness)
      const frame = await backend.capture(id, SEND_CAPTURE_LINES).catch(() => [] as string[])
      if (!rules || !dialogOnScreen(rules, frame)) return { ok: false, message: s.sessNotAsking }
      const form = readDialog(frame, markerReadOptions(managed.harness)).form
      if (!form?.steps && !form?.position) return { ok: false, message: s.sessNotAForm }
      const ready = await leaveField(backend, id, managed.harness, frame)
      if (!ready) return { ok: false, message: s.sessFieldStuck }
      if (!await backend.sendKey(id, dir === 'next' ? spec.steps.next : spec.steps.back)) return { ok: false, message: s.sessSendFailed(id) }
      // "Moved" is said only when the form MOVED: the question or its options changed. A key that
      // landed somewhere else (a field, a caret) is reported, never claimed. Waiting for the redraw
      // here is also what lets the poll this act kicks see the next question at once.
      const before = ready.join('\n')
      for (let waited = 0; waited < STEP_SETTLE_MS; waited += ANSWER_SETTLE_MS) {
        await new Promise(r => setTimeout(r, ANSWER_SETTLE_MS))
        const after = await backend.capture(id, SEND_CAPTURE_LINES).catch(() => [] as string[])
        if (formMoved(ready, after)) return { ok: true, message: s.sessStepped(dir) }
        if (after.join('\n') !== before && !dialogOnScreen(rules, after)) return { ok: true, message: s.sessStepped(dir) }
      }
      return { ok: false, message: s.sessStepStuck }
    },

    async answerSession(id: string, choice?: number, text?: string, choices?: readonly number[], expect?: (frame: readonly string[]) => boolean): Promise<ActionResult> {
      const s = S()
      const backend = await resolveBackend()
      const blocked = await backend.unavailable()
      if (blocked) return { ok: false, message: blocked }

      const managed = (await readRegistry()).find(m => m.id === id)
      if (!managed) return { ok: false, message: s.sessNoRegistryEntry }

      // F2.0 — a STRUCTURED session's request is stated by its protocol and answered THROUGH ITS
      // DRIVER: no screen is read and no keystroke is sent. The same refusals as the screen path.
      const stated = backend.attentionOf?.(id)
      if (stated !== undefined) {
        // A frame check cannot be honoured without a frame: refused rather than typed blind.
        if (expect) return { ok: false, message: s.sessChoiceGone }
        const out = answerStructured(stated, choice, text, choices)
        if (!out.ok) {
          return { ok: false, message: out.why === 'not-asking' ? s.sessNotAsking
            : out.why === 'needs-choice' ? s.sessNeedsChoice(stated?.options.length ?? 0)
            : out.why === 'needs-text' ? s.sessAnswerNeedsText : s.sessChoiceGone }
        }
        if (!backend.answer || !await backend.answer(id, out.answer)) return { ok: false, message: s.sessChoiceGone }
        return { ok: true, message: s.sessAnswered(out.said) }
      }
      // Several ticks in ONE answer exist only on a protocol: a screen form ticks one box per key.
      if (choices !== undefined) return { ok: false, message: s.sessChoiceGone }

      const spec = approvalFor(managed.harness)
      if (!spec) return { ok: false, message: s.sessApproveUnknown(managed.harness) }

      const live = (await backend.list().catch(() => [])).find(b => b.id === id)
      if (!live?.alive) return { ok: false, message: s.sessNotRunning }

      const rules = rulesFor(managed.harness)
      const frame = await backend.capture(id, SEND_CAPTURE_LINES).catch(() => [] as string[])
      if (!rules || !dialogOnScreen(rules, frame)) {
        return { ok: false, message: s.sessNotAsking }
      }
      // The caller judged ONE dialog (the no-questions runner): this frame must still be it.
      if (expect && !expect(frame)) return { ok: false, message: s.sessChoiceGone }

      // What is on the screen RIGHT NOW, not what was drawn up to a poll ago.
      const read = readDialog(frame, markerReadOptions(managed.harness))
      const options = read.options

      /*
       * A NUMBERLESS dialog is answered by MOVING onto the row, and it has its own branch because
       * every step below assumes a digit exists. claude's trust prompt is the case:
       *
       *     ❯ No, exit
       *       Yes, I trust this folder
       *
       * `readDialog` used to answer `none` there — no numbers, no menu — so the caller fell through
       * to the bare confirm at the bottom of this function, which sends `Enter` and takes the
       * HIGHLIGHTED row. The highlighted row is `No, exit`. Reported by a user who could only quit
       * from the web and had to open the terminal to say yes.
       */
      /*
       * A SIDE-BY-SIDE row whose highlight is colour only (opencode's permission prompt — see
       * `inline-select.ts`). Nothing in the plain frame says which option is highlighted, so it is read
       * off an ANSI capture, the ring is walked with `next`, and the highlight is LOOKED AT again before
       * the confirm — a miscount costs a refusal, never the wrong answer.
       */
      if (read.select === 'inline' && needsChoice(options)) {
        if (choice === undefined) return { ok: false, message: s.sessNeedsChoice(options.length) }
        const picked = options.find(o => o.number === choice)
        if (!picked) return { ok: false, message: s.sessChoiceGone }
        const inline = spec.inlineSelect
        if (!inline) return { ok: false, message: s.sessChooseUnknown(managed.harness) }
        const labels = options.map(o => o.label)
        const highlighted = async (): Promise<number | null> => {
          const cap = await backend.captureTerminal(id, SEND_CAPTURE_LINES).catch(() => null)
          return cap ? readInlineSelected(cap.lines, inline, labels) : null
        }
        const from = await highlighted()
        if (from === null) return { ok: false, message: s.sessChoiceGone }
        const target = picked.number - 1
        for (let i = 0; i < inlineSteps(from, target, labels.length); i++) {
          if (!await backend.sendKey(id, inline.next)) return { ok: false, message: s.sessSendFailed(id) }
          await new Promise(r => setTimeout(r, ANSWER_SETTLE_MS))
        }
        if (await highlighted() !== target) return { ok: false, message: s.sessChoiceGone }
        return await backend.sendKey(id, spec.key)
          ? { ok: true, message: s.sessAnswered(picked.label) }
          : { ok: false, message: s.sessSendFailed(id) }
      }

      if (read.select === 'marker' && needsChoice(options)) {
        if (choice === undefined) return { ok: false, message: s.sessNeedsChoice(options.length) }
        const picked = options.find(o => o.number === choice)
        // The question CHANGED between being shown and being answered — same refusal as the
        // numbered path, and for the same reason: an answer to a question that has moved on is
        // wrong and invisible.
        if (!picked) return { ok: false, message: s.sessChoiceGone }
        const move = spec.move
        // Nobody has driven this harness's select. A confirm key here would take the highlighted
        // row, which is the defect this whole branch exists to remove.
        if (!move || !backend.sendMoveChoice) {
          return { ok: false, message: s.sessChooseUnknown(managed.harness) }
        }
        const from = options.findIndex(o => o.selected)
        // No cursor on a list this parser said HAS one: the frame moved under us between the two
        // reads. Refused rather than guessed from row zero, which would move the wrong distance.
        if (from < 0) return { ok: false, message: s.sessChoiceGone }
        const steps = (picked.number - 1) - from
        const keys = Array.from({ length: Math.abs(steps) }, () => (steps > 0 ? move.down : move.up))
        const out = await backend.sendMoveChoice(id, keys, spec.key, after => {
          // The look, and it is deliberately about the LABEL rather than the position: a redraw
          // that added or removed a row would leave the right index pointing at the wrong option.
          // Read with the SAME options as the first read: without them a numberless menu is `none`
          // here, and every answer to one was refused as "the question changed".
          const now = readDialog(after, markerReadOptions(managed.harness))
          return now.select === 'marker' && now.options.find(o => o.selected)?.label === picked.label
        })
        if (out === 'wrong-row') return { ok: false, message: s.sessChoiceGone }
        return out === 'sent'
          ? { ok: true, message: s.sessAnswered(picked.label) }
          : { ok: false, message: s.sessSendFailed(id) }
      }

      if (needsChoice(options)) {
        // A numbered dialog is NEVER answered with a bare confirm. `Enter` takes whichever row is
        // highlighted, and on "only my fix / promote everything / stop here / type something" that
        // is choosing between four different outcomes on somebody else's repository.
        if (choice === undefined) return { ok: false, message: s.sessNeedsChoice(options.length) }
        const picked = options.find(o => o.number === choice)
        // The question CHANGED between being shown and being answered. Sending "3" to a question
        // that now has different answers is worse than sending nothing, and nothing about it would
        // be visible afterwards — so it is refused by name.
        if (!picked) return { ok: false, message: s.sessChoiceGone }
        const key = choiceKey(spec, choice)
        if (!key) return { ok: false, message: s.sessChooseUnknown(managed.harness) }

        /*
         * THE FREE-TEXT OPTION IS NOT ANSWERED BY PICKING IT.
         *
         * Measured on a live dialog: the digit moves the cursor onto `Type something.` and turns
         * the row into a FIELD — it does not submit. Every further digit is then typed INTO that
         * field, which is how a card that kept being pressed produced `33333333333333333`.
         *
         * So the three steps the person would take by hand are taken here: the digit, the words,
         * the return. Reproduced exactly before it was written — `3`, then the literal `capivara`,
         * then Enter, and the session answered "você respondeu capivara".
         *
         * WITH NO TEXT it is refused rather than confirmed. Pressing Enter on an empty field reads
         * as declining the question outright — measured, the session logged "User declined to
         * answer questions" — which is a different answer from the one anybody meant to give.
         */
        /*
         * A MULTI-SELECT box is TICKED by its digit, never answered by it (claude 2.1.309 and agy
         * 1.4.6, driven 2026-10-23): the question stays open for more ticks and is left with the
         * step keys. So no follow-up is pressed — on claude, the `submit` follow-up below would send
         * an `Enter` onto the very box that was just ticked and untick it. The read-back says only
         * whether the box flipped.
         */
        if (picked.checked !== undefined) {
          if (isFreeTextOption(managed.harness, picked.label)) {
            // claude's write-your-own BOX opens its field when the CURSOR is on it (a digit only
            // ticks it), so the cursor is moved there, the field confirmed, and the words typed —
            // with no return, which would leave the form.
            const answer = (text ?? '').trim()
            if (!answer) return { ok: false, message: s.sessAnswerNeedsText }
            const move = spec.move
            const from = options.findIndex(o => o.selected)
            if (!move || !backend.sendMoveChoice || from < 0) return { ok: false, message: s.sessChooseUnknown(managed.harness) }
            const steps = (picked.number - 1) - from
            const keys = Array.from({ length: Math.abs(steps) }, () => (steps > 0 ? move.down : move.up))
            const out = await backend.sendMoveChoice(id, keys, { literal: answer }, after => {
              const now = readDialog(after, markerReadOptions(managed.harness))
              return now.options.find(o => o.selected)?.number === picked.number && fieldIsOpen(managed.harness, after) === true
            })
            if (out === 'wrong-row') return { ok: false, message: s.sessAnswerNoField(picked.label) }
            return out === 'sent'
              ? { ok: true, message: s.sessToggled(answer, true) }
              : { ok: false, message: s.sessSendFailed(id) }
          }
          // A typed answer's field still open would take the digit as TEXT (`Purple22`): leave it first.
          if (!await leaveField(backend, id, managed.harness, frame)) return { ok: false, message: s.sessFieldStuck }
          if (!await backend.sendKey(id, key)) return { ok: false, message: s.sessSendFailed(id) }
          await new Promise(r => setTimeout(r, ANSWER_SETTLE_MS))
          const after = await backend.capture(id, SEND_CAPTURE_LINES).catch(() => [] as string[])
          const now = readDialog(after, markerReadOptions(managed.harness)).options.find(o => o.number === choice)
          if (now?.checked !== undefined && now.checked !== picked.checked) {
            return { ok: true, message: s.sessToggled(picked.label, now.checked) }
          }
          return { ok: false, message: s.sessAnswerStuck(picked.label) }
        }
        if (isFreeTextOption(managed.harness, picked.label)) {
          const answer = (text ?? '').trim()
          if (!answer) return { ok: false, message: s.sessAnswerNeedsText }
          if (!backend.sendChoiceText) return { ok: false, message: s.sessChooseUnknown(managed.harness) }
          /**
           * DID THE FIELD ACTUALLY OPEN? The three steps used to run with nothing checked between
           * them — digit, words, return — on the reasoning that the digit turns that row into a
           * field, which is true of the dialog it was verified against.
           *
           * Where the digit only moves the HIGHLIGHT, that sequence is worse than the plain one it
           * replaced: the words go wherever the session is listening and the Enter then submits the
           * row that happens to be highlighted. So the frame is read back, and the signal is the
           * option LIST — a field that has opened replaces it, while a highlight that merely moved
           * leaves it exactly as it was (`submit`).
           *
           * The check is passed INTO the backend rather than run between three calls of our own,
           * because `writeToPane` locks per pane: three locked calls leave two gaps another writer
           * can land in, which is the collision `pane-writer.ts` exists to prevent — and its own
           * note names this path as the harder version of it.
           */
          const out = await backend.sendChoiceText(id, key, answer, frame => {
            const step = answerFollowUp({
              stillAsking: dialogOnScreen(rules, frame),
              before: options, after: parseDialogOptions(frame), choice,
            })
            // TWO SIGNALS, and either one is positive evidence that a field is taking keys.
            //
            // The option list going away is one: a field that REPLACES the dialog leaves nothing
            // for `parseDialogOptions` to recognise. That was the only signal, and on claude
            // 2.1.263 it is never true — the field opens IN PLACE, the row keeps its label until
            // something is typed, and the whole list stays put. Measured 2026-09-08; the result was
            // that a field which HAD opened was reported as one that had not, and the answer was
            // refused in words describing the opposite of what happened.
            //
            // The footer is the other, and it is the one that fires here (`approval-spec.ts`'s
            // `fieldOpen`). `null` from it means nobody probed this harness — NOT that the field is
            // shut — so it only ever adds evidence and never withdraws the list signal.
            return step.kind === 'changed' || fieldIsOpen(managed.harness, frame) === true
          })
          if (out === 'no-field') return { ok: false, message: s.sessAnswerNoField(picked.label) }
          return out === 'sent'
            ? { ok: true, message: s.sessAnswered(answer) }
            : { ok: false, message: s.sessSendFailed(id) }
        }
        /**
         * THE DIGIT IS NOT ALWAYS THE WHOLE ANSWER, and this reads the screen rather than assuming.
         *
         * On claude's PERMISSION PROMPT — `1. Yes / 2. Yes, always / 3. No`, the dialog this path
         * was verified against — the digit selects AND submits. On a dialog where it only MOVES THE
         * HIGHLIGHT nothing is submitted, tmux still reports the key delivered, and the question
         * stays on screen forever while the card says it was answered. Reported as exactly that.
         *
         * A table saying "this dialog submits on the digit" is what must not be written: nobody has
         * probed every dialog the harness draws (CLAUDE.md records three for claude and warns there
         * is probably another), and a wrong entry sends a second keystroke into a dialog that has
         * ALREADY CLOSED — landing on whatever the session put up next. That is the only error here
         * that does damage.
         *
         * So the frame is READ BACK and `answerFollowUp` decides, with the option list as the
         * guard: Enter is sent only when the SAME dialog is still up and the row we picked is the
         * highlighted one. Everything else is reported in words.
         */
        if (!await backend.sendKey(id, key)) return { ok: false, message: s.sessSendFailed(id) }
        await new Promise(r => setTimeout(r, ANSWER_SETTLE_MS))
        const after = await backend.capture(id, SEND_CAPTURE_LINES).catch(() => [] as string[])
        const stillAsking = dialogOnScreen(rules, after)
        const next = answerFollowUp({
          stillAsking, before: options, after: parseDialogOptions(after), choice,
        })
        if (next.kind === 'done') return { ok: true, message: s.sessAnswered(picked.label) }
        if (next.kind === 'changed') {
          return { ok: true, message: s.sessAnsweredNewQuestion(picked.label) }
        }
        if (next.kind === 'stuck') return { ok: false, message: s.sessAnswerStuck(picked.label) }
        // `submit`: the same dialog, our row highlighted. Enter finishes what the digit began, and
        // it can only act on the option that was chosen.
        return (await backend.sendKey(id, 'Enter'))
          ? { ok: true, message: s.sessAnswered(picked.label) }
          : { ok: false, message: s.sessSendFailed(id) }
      }

      // No readable options: the codex-shaped `Press enter to continue`, where there genuinely is
      // nothing to choose between. A choice offered here would be answering a question with no
      // answers, so it is refused rather than quietly ignored.
      if (choice !== undefined) return { ok: false, message: s.sessChoiceGone }
      return (await backend.sendKey(id, spec.key))
        ? { ok: true, message: s.sessApproved(id) }
        : { ok: false, message: s.sessSendFailed(id) }
    },

    /**
     * Derived from `SPAWN_SPECS`, never a second hand-written list.
     *
     * A harness with no spec is ABSENT from the wizard rather than offered and failing — the same
     * rule `agentop session`'s `STARTABLE` already follows, and the reason the two can never drift.
     */
    harnessNotice(): string | undefined {
      return availableHarnesses().blind ? S().sessNoHarnessOnPath(process.env.PATH ?? '') : undefined
    },

    async startableHarnesses(): Promise<SessionHarnessOption[]> {
      // Narrowed to the CLIs actually ON THIS MACHINE, through the one helper `cli-hooks.ts` also
      // asks — a spec says how to run `codex`, not that codex exists here, and offering the other
      // five started a tmux session that died on `command not found` behind a screen nobody was
      // watching. `availableHarnesses` answers with ALL of them when it cannot tell, because an
      // empty wizard is indistinguishable from a broken one.
      //
      // BLIND is the exception: not one CLI resolved, which is a broken PATH rather than "cannot
      // tell", and offering all six there made every pick a pane that died at once. The wizard gets
      // nothing to offer and `harnessNotice` says why.
      const { ids, blind } = availableHarnesses()
      if (blind) return []
      // MODE.EVERYWHERE — what a WEB session can start in: the TUI's own flags, plus — with the adapter on —
      // the canonical modes the harness's structured driver declares (codex's plan exists only there).
      const { featureOn } = await import('@agentistics/core')
      const structured = featureOn('adapter-chat') ? (await import('./engine/load')).engine()?.structured ?? null : null
      const { routableDriver } = await import('./sessions/structured-route')
      const modesOf = (id: HarnessId): CanonicalMode[] => {
        const viaProtocol = structured && routableDriver(id, structured.driverFor(id)) ? structured.declares(id)?.startModes ?? [] : []
        return CANONICAL_MODES.filter(m => tuiStartModes(id).includes(m) || viaProtocol.includes(m))
      }
      return ids.flatMap(id => {
        const spec = SPAWN_SPECS[id]
        if (!spec) return []
        const modes = modesOf(id)
        return [{
          ...(modes.length > 1 ? { modes } : {}),
          id,
          label: id,
          modelSuggestions: spec.modelSuggestions,
          // Spread only when the spec HAS one: an explicit `undefined` and an absent key read the
          // same in TypeScript and differently once JSON.stringify has been over them.
          ...(spec.defaultModel ? { defaultModel: spec.defaultModel } : {}),
          supportsModel: spec.modelFlag !== undefined,
          efforts: spec.efforts ?? [],
          ...(spec.defaultEffort ? { defaultEffort: spec.defaultEffort } : {}),
        }]
      })
    },

    async searchProjects(query: string, disk?: string): Promise<ProjectSearchResult> {
      const found = await findProjects(query, process.cwd(), undefined, disk)
      return { totals: found.totals, indexing: found.indexing, indexProgress: found.indexProgress, disks: found.disks, options: found.rows.map(c => ({
        path: c.path,
        // Name and repo travel SEPARATELY: the picker aligns them into columns, and a pre-joined
        // label is one cell holding two facts that no column arithmetic can take apart again.
        label: c.name,
        ...(c.remote ? { repo: repoShortName(c.remote) } : {}),
        detail: candidatePath(c, homedir()),
        source: c.source,
        ...(c.worktree ? { worktree: true } : {}),
        // `cwd`/`history`/`typed` rows carry no proof of a repository in `source`; one stat each says.
        ...(c.remote || c.source === 'repo' || c.worktree || (c.source !== 'folder' && existsSync(join(c.path, '.git'))) ? { git: true } : {}),
      })) }
    },

    /**
     * Start a session, and — when it was asked for attached — hand back what it takes to enter it.
     *
     * The plan is checked BEFORE anything is spawned, so an unsupported flag is a sentence rather
     * than a session that starts and immediately dies with a usage error on a screen nobody sees.
     */
    async spawnSession(req: SpawnSessionRequest): Promise<SpawnSessionResult> {
      let handoffParent = req.handoff && req.parentVerified && req.parentSessionId
        ? (await readRegistry()).find(r => r.id === req.parentSessionId)
        : undefined
      const handoffKeepsRole = !!(req.handoff && handoffParent
        && (await storedRoleFor([handoffParent.conversationId, handoffParent.id])) === 'worker')
      // PLAN.ACCOUNTS D3 — the account, decided before anything is filed or spawned. A caller that
      // already decided (`/api/fleet/new`) or a login session passes through untouched.
      const { hostSpawnAccount } = await import('./sessions/spawn-account-io')
      const chosen = await hostSpawnAccount({
        harness: req.harness as HarnessId,
        ...(req.accountId !== undefined ? { accountId: req.accountId } : handoffKeepsRole && handoffParent?.accountId ? { accountId: handoffParent.accountId } : {}),
        ...(req.accountDecided ? { accountDecided: true } : {}),
        ...(req.account ? { login: true } : {}),
        ...(req.callerVerified ? { callerVerified: true } : {}),
      }, lang === 'pt' ? 'pt' : 'en')
      if (!chosen.ok) return { ok: false, message: chosen.message, accountRefusal: chosen.reason }
      provisionMark('account', 'host account')
      // WHERE this session is filed is the one planner's answer (`spawn-filing.ts`), shared with
      // `session start` / `batch`: references resolved on the board, a group member filed on its
      // group, a hand-off inheriting its predecessor's filing, cwd and folder. A refusal spawns nothing.
      const { planSpawnFilingSafe } = await import('./sessions/spawn-filing-io')
      const { filingRow, refusalText, spawnSessionFilingRequest } = await import('./sessions/spawn-row')
      const filing = await planSpawnFilingSafe(spawnSessionFilingRequest({ ...req, handoffKeepsRole }))
      if (!filing.ok) return { ok: false, message: refusalText(filing) }
      provisionMark('filing')
      const taskId = filing.taskId
      const subtaskId = filing.subtaskId
      const rowFiling = filingRow(filing, req.task)
      // Leader hand-off: the successor keeps the predecessor's title (generation counter in the ⓘ panel).
      let label = req.label
      const parent = req.parentVerified && req.parentSessionId ? handoffParent : undefined
      let launch: { model?: string | undefined; effort?: string | undefined; mode?: CanonicalMode | undefined } = { model: req.model, effort: req.effort, mode: req.mode ?? parent?.mode }
      if (req.handoff && req.parentSessionId) {
        const { handoffSpawnDefaults, handoffTitle } = await import('./sessions/handoff-inherit')
        label = handoffTitle(handoffParent?.label, req.label)
        launch = handoffSpawnDefaults(handoffParent, req.harness, req)
      } else if (req.switchFrom) {
        // CONTA.TROCA v2: the predecessor is the row being replaced, not the parent — its folder, pin,
        // mute and note carry over through the same `configureSpawn` step a hand-off uses.
        handoffParent = (await readRegistry()).find(m => m.id === req.switchFrom)
        const { handoffSpawnDefaults, handoffTitle } = await import('./sessions/handoff-inherit')
        label = handoffTitle(handoffParent?.label, req.label)
        launch = handoffSpawnDefaults(handoffParent, req.harness, req)
      }
      // Runs on the direct result AND, through the spawn queue, when a queued launch completes
      // (a result that is not `ok` — refused or still queued — changes nothing).
      const afterStart = async (r: SpawnSessionResult): Promise<SpawnSessionResult> => {
        if (!r.ok || !r.id) return r
        const { configureSpawn, configurationPendingMessage } = await import('./sessions/spawn-configuration')
        const configuration = await configureSpawn(filing, { id: r.id }, handoffParent)
        return { ...r, ok: configuration.ready, configuration,
          message: configuration.ready ? r.message : configurationPendingMessage(r.id, configuration) }

      }
      return spawnManaged({
        localShell: req.localShell,
        harness: req.harness as HarnessId,
        cwd: filing.cwd,
        attach: req.attach,
        afterStart,
        ...(req.prompt ? { prompt: req.prompt } : {}),
        ...(launch.model ? { model: launch.model } : {}),
        ...(launch.effort ? { effort: launch.effort } : {}),
        ...(req.mcp !== undefined ? { mcp: req.mcp } : {}),
        ...(launch.mode ? { mode: launch.mode } : {}),
        ...(label ? { label } : {}),
        ...(rowFiling.task ? { task: rowFiling.task } : {}),
        ...(taskId ? { contextTaskId: taskId } : {}),
        ...(taskId && subtaskId ? { contextSubtaskId: subtaskId } : {}),
        ...(req.parentSessionId ? { parentSessionId: req.parentSessionId } : {}),
        ...(req.parentSessionId && req.parentVerified ? { parentVerified: true } : {}),
        ...(req.handoff ? { handoff: true } : {}),
        ...(req.bookPassage ? { bookPassage: true } : {}),
        ...(req.switchFrom ? { switchFrom: req.switchFrom } : {}),
        ...(filing.role ? { role: filing.role } : {}),
        ...(req.away !== undefined ? { away: req.away } : {}),
        ...(req.force ? { force: true } : {}),
        ...(req.origin ? { origin: req.origin } : {}),
        ...(req.forkOf ? { forkOf: req.forkOf } : {}),
        ...(req.account ? { account: req.account } : {}),
        ...(chosen.accountId ? { accountId: chosen.accountId } : {}),
        ...(req.callerVerified ? { callerVerified: true } : {}),
        ...(req.spawnDoor ? { spawnDoor: req.spawnDoor } : {}),
        // The gate is told the task this spawn is FILED on (a hand-off inherits its predecessor's), so the engine's
        // `portao-de-spawn` checks the right task's open owner requests; an explicit gate task still wins.
        ...(taskId ? { gateTaskId: taskId } : {}),
        ...(req.ownerSession ? { ownerSession: req.ownerSession } : {}),
        ...(req.gateTaskId ? { gateTaskId: req.gateTaskId } : {}),
        ...(req.gateSubtaskId ? { gateSubtaskId: req.gateSubtaskId } : {}),
      }, S(), lang).then(afterStart)
    },
  }
}

// ---------------------------------------------------------------------------

/**
 * `agentop` / `agentop start` — open the control center, then act on how it exited.
 *
 * Without an interactive stdin nothing is drawn at all: the caller runs the server, exactly as a
 * systemd unit or a pipe has always done.
 */
/**
 * The poller's RAW snapshot, for `/api/fleet/snapshot`.
 *
 * `createControlHost().sessions()` answers `ControlSessions` — already mapped, already localized,
 * shaped for drawing a row. The other agentop processes need what came BEFORE that mapping, because
 * each of them maps it its own way (`toControlSession` for the cockpit, `fleetJson` for
 * `session ls`, a hand-built summary for the hook). Serving the mapped shape and typing it as the
 * raw one is a silent field mismatch: it was written that way first, and `session ls --json` came
 * back with `activity: null` on every row.
 *
 * It is the SAME poller `sessions()` uses, so the server still holds exactly one.
 */
export async function readRawFleetSnapshot(): Promise<SessionSnapshot> {
  // The hub's snapshot: while anything keeps it ticking this is the last tick, never a poll of its own.
  // The engine's fleet view observes every poll from inside the hub (`ensureSessionHub`).
  return (await ensureSessionHub()).read()
}

/**
 * What `agentop code` hands the control center when it opens on the `code` tab (`code-launch.ts`): the parsed
 * launch plus the code port the ENGINE offers (`engine.codeHost`, engine-api 1.8) — without one the tab is not
 * offered here and `agentop code` stays the engine's line mode (`bin/cli.ts` decides before getting here).
 */
export interface CodeStart extends CodeStartLaunch {
  code: CodeHostPort
  /** Releases the engine's handle (leases, readers) when the control center closes. */
  dispose(): Promise<void>
}

export async function runStart(codeStart?: CodeStart): Promise<StartResult> {
  if (!process.stdin.isTTY) return 'foreground'

  const lang = await resolveLang()
  const [{ runControlCenter }, { altScreen }] = await Promise.all([
    import('@agentistics/tui/control'),
    import('@agentistics/tui/control/altScreen'),
  ])

  const host: StartHost & { code?: CodeHostPort } = createControlHost(lang, altScreen)

  // The `code` tab is driven through the ENGINE's typed code host (`engine.codeHost`, read by `asCodePort()`,
  // engine-api 1.8); a community build has none and the tab says so. ONE port for the whole process: the loop
  // below REMOUNTS the app after every attach/detach, and a port built per mount would drop a session's lease
  // and its reader between two visits to the tab.
  const { loadEngine, engine } = await import('./engine/load')
  await loadEngine()
  // EX-01: the dashboard's "cost by task · today" — sessions that STARTED today (UTC, the home's today
  // rule), priced by the board's own `costOf`, grouped by the task each is filed under; what nobody
  // filed is its own bucket, never folded into a task.
  host.costByTaskToday = async () => {
    try {
      const [{ loadTaskWorld }, { sessionDay }] = await Promise.all([import('./sessions/task-source'), import('@agentistics/core')])
      const w = await loadTaskWorld()
      const today = sessionDay(Date.now())
      const filed = new Map<string, string>()
      for (const r of w.rollupRows) if (r.conversationId && r.taskId) filed.set(r.conversationId, r.taskId)
      const byTask = new Map<string, number>()
      let notFiled = 0
      let sessions = 0
      for (const [id, meta] of w.metas) {
        if (sessionDay(meta.start_time) !== today) continue
        sessions++
        const cost = w.costOf(meta)
        const task = filed.get(id) ?? (meta.session_id ? filed.get(meta.session_id) : undefined)
        if (task) byTask.set(task, (byTask.get(task) ?? 0) + cost)
        else notFiled += cost
      }
      const title = new Map(w.book.tasks.map(t => [t.id, t.title]))
      const ref = (tid: string) => { const m = /^t-([0-9a-f]{4})/.exec(tid); return m ? `t-${m[1]}` : tid }
      return {
        day: today, sessions,
        tasks: [...byTask].sort((a, b) => b[1] - a[1]).map(([id, cost]) => ({ ref: ref(id), title: title.get(id) ?? id, cost })),
        notFiled,
      }
    } catch {
      return null
    }
  }

  // TK-02…TK-07: a task's detail, its sessions' state read from the fleet this screen already shows.
  host.taskDetail = async (id) => {
    const pt = host.lang === 'pt'
    try {
      const [tw, { loadTaskBoard }, { sortTaskStatuses }] = await Promise.all([
        import('./sessions/task-web'), import('./sessions/task-source'), import('@agentistics/core'),
      ])
      const [reply, board, events, fleet] = await Promise.all([
        tw.showTask(id), loadTaskBoard(), tw.taskActivity({ ref: id, limit: 4 }),
        host.sessions ? host.sessions().catch(() => null) : Promise.resolve(null),
      ])
      if (!reply) return { unavailable: pt ? 'Essa tarefa não está mais no board.' : 'That task is no longer on the board.' }
      const d = reply.task
      const t = d.task
      const label = new Map(sortTaskStatuses(board.book.statuses).map(st => [st.id, st.label]))
      const lbl = (st: string) => label.get(st) ?? st
      const money = (n: number | null | undefined) => (n === null || n === undefined ? undefined : n > 0 && n < 0.01 ? '<$0.01' : `$${n.toFixed(2)}`)
      const tok = (n: number | null) => (n === null ? null : n >= 1e6 ? `${(n / 1e6).toFixed(2)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : String(n))
      const ref = (tid: string) => { const m = /^t-([0-9a-f]{4})/.exec(tid); return m ? `t-${m[1]}` : tid }
      // TK-05: the task's own reason first, then what it waits on — by name and status, in words.
      const waits = (t.blockedBy ?? []).map(b => board.book.tasks.find(x => x.id === b))
        .filter((x): x is NonNullable<typeof x> => Boolean(x) && x!.status !== 'done')
        .map(x => `${ref(x.id)} ${x.title} (${lbl(x.status)})`)
      const blockedParts = [t.blockedReason?.trim(), waits.length ? (pt ? `espera ${waits.join(', ')}` : `waits on ${waits.join(', ')}`) : ''].filter(Boolean)
      const live = new Map((fleet?.sessions ?? []).map(s => [s.id, s]))
      const perSub = new Map(d.subtaskRollups.filter(r => r.id).map(r => [r.id!, r.rollup.sessionsUsed]))
      return {
        id: t.id, ref: ref(t.id), title: t.title, status: t.status, statusLabel: lbl(t.status),
        ...(t.priority ? { priority: String(t.priority) } : {}),
        ...(t.dueDate ? { due: t.dueDate.slice(0, 10) } : {}),
        ...(t.repo ? { repo: t.repo } : {}),
        ...(t.status === 'blocked' || blockedParts.length ? { blocked: blockedParts.join(' — ') || (pt ? 'sem motivo registrado' : 'no reason recorded') } : {}),
        ...(d.subtasks.length ? { progress: { done: d.subtasks.filter(s => s.done).length, total: d.subtasks.length } } : {}),
        rollup: { cost: money(d.rollup.costUSD) ?? null, tokens: tok(d.rollup.tokens), rounds: d.rollup.rounds, sessions: d.rollup.sessionsUsed },
        subtasks: d.subtasks.map(s => ({ id: s.id, title: s.title, statusLabel: lbl(s.status), done: s.done, sessions: perSub.get(s.id) ?? 0 })),
        sessions: d.sessions.map(r => {
          const f = live.get(r.id)
          const state = f?.state ?? 'closed'
          return {
            id: r.id, title: f?.title ?? r.label ?? r.id, harness: r.harness, state,
            stateLabel: f?.stateLabel ?? (pt ? 'encerrada' : 'ended'),
            ...(money(r.costUSD) ? { cost: money(r.costUSD)! } : {}),
            live: state === 'working' || state === 'waiting' || state === 'waiting-approval' || state === 'idle',
          }
        }),
        activity: events.map(e => `${e.at.slice(0, 16).replace('T', ' ')}  ${e.kind}${e.detail ? ` · ${e.detail}` : e.to ? ` · ${e.to}` : ''}  ${e.actor}`),
        closed: t.status === 'done' || t.status === 'abandoned',
      }
    } catch {
      return { unavailable: pt ? 'O board de tarefas não pôde ser lido.' : 'The task board could not be read.' }
    }
  }

  // NW-03: the native assistant's models, per provider, with price and window and their provenance.
  // The provider list and each live model list come from the SERVICE (keys are sealed in its vault);
  // price and window from the shared tables (`@agentistics/core`) — N/A, with the reason, when unknown.
  host.nativeModels = async () => {
    const pt = host.lang === 'pt'
    const { nativeExperimentalOn, EXPERIMENTAL_SENTENCE } = await import('./native-gate')
    if (!nativeExperimentalOn()) return { sentence: EXPERIMENTAL_SENTENCE[pt ? 'pt' : 'en'] }
    const { hasModelPrice, getModelPrice, resolveContextWindow } = await import('@agentistics/core')
    type P = { id: string; label: string; state: string; kind?: string; baseUrl?: string; keyless?: boolean }
    const get = async <T,>(path: string, ms: number): Promise<T | null> =>
      fetch(`http://127.0.0.1:${PORT}${path}`, { signal: AbortSignal.timeout(ms) })
        .then(r => (r.ok ? r.json() as Promise<T> : null)).catch(() => null)
    const list = await get<{ enabled?: boolean; sentence?: string; providers?: P[] }>('/api/provider', 2000)
    if (!list) return { sentence: pt ? 'O serviço do agentop não respondeu — os provedores vêm dele (inicie em serviços).' : 'The agentop service did not answer — providers come from it (start it in services).' }
    if (list.enabled === false) return { sentence: list.sentence ?? EXPERIMENTAL_SENTENCE[pt ? 'pt' : 'en'] }
    const money = (n: number) => (n === 0 ? '$0' : n < 1 ? `$${n.toFixed(2)}` : `$${Number.isInteger(n) ? n : n.toFixed(2)}`)
    const detailOf = (id: string, ctxLen?: number, local = false): string => {
      // A LOCAL provider's model runs on this machine: it costs nothing, whatever the table knows.
      const price = local ? (pt ? '$0 (roda nesta máquina)' : '$0 (runs on this machine)') : hasModelPrice(id)
        ? (() => { const p = getModelPrice(id); return `${money(p.input)} / ${money(p.output)} per MTok` })()
        : (pt ? 'preço N/A (não verificado)' : 'price N/A (unverified)')
      const win = resolveContextWindow(id)
      const k = (n: number) => (n >= 1e6 ? `${n / 1e6}M` : `${Math.round(n / 1e3)}k`)
      const window = win ? `${k(win.tokens)} · ${win.source.split('/')[0]} ${win.verifiedAt}`
        : ctxLen ? `${k(ctxLen)} (${pt ? 'do provedor' : 'from the provider'})`
        : (pt ? 'janela N/A' : 'window N/A')
      return `${price} · ${window}`
    }
    const models: { id: string; label: string; detail: string; disabled?: string; provider?: string }[] = []
    // The model the code tab would use anyway (flag / last session). Its provider is NOT taken from
    // the defaults — they name Anthropic for a model the last session ran on Ollama — but from the
    // provider that actually lists it below; the row it lands on is marked and moved first.
    const d = host.code ? await host.code.defaults().catch(() => null) : null
    const fromWhere = d?.model ? (d.model.source === 'flag' ? (pt ? 'da flag --model' : 'from --model') : (pt ? 'da sua última sessão' : 'from your last session')) : ''
    for (const p of list.providers ?? []) {
      if (p.state !== 'present') {
        models.push({ id: '', provider: p.id, label: p.label, detail: '', disabled: pt ? 'não configurado — /providers (ctrl+p) adiciona a chave' : 'not configured — /providers (ctrl+p) adds a key' })
        continue
      }
      const r = await get<{ ok: boolean; models?: { id: string; contextLength?: number }[]; sentence?: string }>(`/api/provider/${encodeURIComponent(p.id)}/models`, 4000)
      if (!r || !r.ok || !r.models) {
        // The provider's own sentence, without repeating its name (the row already says it).
        const why = r?.sentence?.replace(new RegExp(`^${p.id}:\\s*`, 'i'), '')
        models.push({ id: '', provider: p.id, label: p.label, detail: '', disabled: why ?? (pt ? `não respondeu${p.baseUrl ? ` em ${p.baseUrl}` : ''}` : `did not answer${p.baseUrl ? ` at ${p.baseUrl}` : ''}`) })
        continue
      }
      for (const m of r.models.slice(0, 8)) {
        if (models.some(x => x.id === m.id && x.provider === p.id)) continue
        models.push({ id: m.id, provider: p.id, label: `${p.id} · ${m.id}`, detail: detailOf(m.id, m.contextLength, p.kind === 'local') })
      }
    }
    if (d?.model) {
      const at = models.findIndex(m => m.id === d.model!.id && !m.disabled)
      if (at >= 0) {
        const [row] = models.splice(at, 1)
        models.unshift({ ...row!, detail: `${row!.detail} · ${fromWhere}` })
      } else {
        // Offered by no configured provider: still the model the tab would use, on the provider the
        // defaults name — said as such, so the person can see where it would run.
        models.unshift({ id: d.model.id, provider: d.provider, label: `${d.provider} · ${d.model.id}`, detail: `${detailOf(d.model.id)} · ${fromWhere}` })
      }
    }
    return { models }
  }

  // ── settings (ST-01…ST-07): the same routes and preferences the web's Settings uses ──────────────
  const api = async (path: string, init: RequestInit = {}, ms = 8000): Promise<{ status: number; body: Record<string, unknown> | null }> => {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}${path}`, withAgentisticsRequest({ ...init, signal: AbortSignal.timeout(ms) }))
      const body = await r.json().catch(() => null) as Record<string, unknown> | null
      return { status: r.status, body }
    } catch {
      return { status: 0, body: null }
    }
  }
  const serviceDown = () => (host.lang === 'pt'
    ? 'O serviço do agentop não respondeu — os provedores vêm dele (inicie em serviços).'
    : 'The agentop service did not answer — providers come from it (start it in services).')

  // ST-01: `GET /api/provider` — status and the key's last 4, never the key.
  host.settingsProviders = async () => {
    const pt = host.lang === 'pt'
    const { nativeExperimentalOn, EXPERIMENTAL_SENTENCE } = await import('./native-gate')
    if (!nativeExperimentalOn()) return { ok: false, sentence: EXPERIMENTAL_SENTENCE[pt ? 'pt' : 'en'] }
    const r = await api('/api/provider', {}, 3000)
    if (!r.body) return { ok: false, sentence: serviceDown() }
    if (r.body.enabled === false) return { ok: false, sentence: String((pt ? r.body.sentencePt : null) ?? r.body.sentence ?? EXPERIMENTAL_SENTENCE[pt ? 'pt' : 'en']) }
    const list = Array.isArray(r.body.providers) ? r.body.providers as Record<string, unknown>[] : []
    return {
      ok: true,
      providers: list.map(p => ({
        id: String(p.id), label: String(p.label ?? p.id),
        kind: (p.kind === 'router' || p.kind === 'local' ? p.kind : 'direct') as 'direct' | 'router' | 'local',
        state: (['absent', 'present', 'unreadable', 'permissions-too-open'].includes(String(p.state)) ? p.state : 'absent') as 'absent' | 'present' | 'unreadable' | 'permissions-too-open',
        keyOptional: p.keyOptional === true,
        ...(p.keyless === true ? { keyless: true } : {}),
        ...(typeof p.last4 === 'string' ? { last4: p.last4 } : {}),
        ...(typeof p.baseUrl === 'string' ? { baseUrl: p.baseUrl } : {}),
      })),
    }
  }

  // ST-01: `POST /api/provider/:id/test` — the web's "test connection", worded the same way.
  host.testProvider = async (id) => {
    const pt = host.lang === 'pt'
    const r = await api(`/api/provider/${encodeURIComponent(id)}/test`, { method: 'POST' }, 15000)
    const b = r.body
    if (!b) return { ok: false, sentence: serviceDown() }
    if (b.ok === true) {
      const n = Number(b.modelCount ?? 0)
      const ms = Number(b.latencyMs ?? 0)
      const count = pt ? `${n} ${n === 1 ? 'modelo' : 'modelos'}` : `${n} ${n === 1 ? 'model' : 'models'}`
      const checked = b.keyChecked === 'yes' ? (pt ? ' · chave aceita' : ' · key accepted')
        : b.keyChecked === 'no' ? (pt ? ' · a chave só é validada na primeira chamada real' : ' · the key is validated on the first real call')
        : b.keyChecked === 'keyless' ? (pt ? ' · sem chave' : ' · no key') : ''
      return { ok: true, sentence: `${pt ? 'conectado' : 'connected'} · ${ms}ms · ${count}${checked}` }
    }
    return { ok: false, sentence: String((pt ? b.sentencePt : null) ?? b.sentence ?? `HTTP ${r.status}`) }
  }

  // ST-01: `PUT /api/provider/:id` — the key goes straight to the service's vault; a key of the wrong
  // vendor comes back refused in the service's own sentence.
  host.setProviderKey = async (id, key) => {
    const pt = host.lang === 'pt'
    const r = await api(`/api/provider/${encodeURIComponent(id)}`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key }),
    })
    const b = r.body
    if (!b) return { ok: false, sentence: serviceDown() }
    const prov = b.provider as Record<string, unknown> | undefined
    if (r.status >= 200 && r.status < 300 && prov) {
      const end = typeof prov.last4 === 'string' ? ` (…${prov.last4})` : ''
      return { ok: true, sentence: pt ? `Chave de ${String(prov.label ?? id)} guardada${end}. t testa.` : `${String(prov.label ?? id)} key stored${end}. t tests it.` }
    }
    return { ok: false, sentence: String((pt ? b.sentencePt : null) ?? b.sentence ?? `HTTP ${r.status}`) }
  }

  // ST-02: every priced row with its provenance and window, then what the configured providers offer
  // that no source prices (N/A, never the fallback rate).
  host.priceTable = async () => {
    const core = await import('@agentistics/core')
    const rows: { model: string; price: { input: number; output: number; cacheRead: number; cacheWrite: number } | null; priceSource: { source: string; verifiedAt: string | null } | 'local' | null; window: { tokens: number; source: string; verifiedAt: string } | null; offered?: string }[] = []
    const windowOf = (id: string) => {
      const w = core.resolveContextWindow(id)
      return w ? { tokens: w.tokens, source: w.source, verifiedAt: w.verifiedAt } : null
    }
    for (const id of Object.keys(core.MODEL_PRICING)) {
      const p = core.MODEL_PRICING[id]!
      rows.push({ model: id, price: { input: p.input, output: p.output, cacheRead: p.cacheRead, cacheWrite: p.cacheWrite }, priceSource: core.priceProvenance(id), window: windowOf(id) })
    }
    const list = await host.settingsProviders!().catch(() => null)
    if (list?.ok) {
      for (const pv of list.providers.filter(x => x.state === 'present')) {
        const r = await api(`/api/provider/${encodeURIComponent(pv.id)}/models`, {}, 4000)
        const models = Array.isArray(r.body?.models) ? r.body!.models as { id: string; contextLength?: number }[] : []
        for (const m of models.slice(0, 12)) {
          if (rows.some(x => x.model === m.id)) continue
          const local = pv.kind === 'local'
          const priced = local || core.hasModelPrice(m.id)
          const src = local ? 'local' as const : core.priceProvenance(m.id)
          const pr = priced && !local ? core.getModelPrice(m.id) : null
          rows.push({
            model: m.id, offered: `(${pv.id})`,
            price: local ? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } : pr ? { input: pr.input, output: pr.output, cacheRead: pr.cacheRead, cacheWrite: pr.cacheWrite } : null,
            priceSource: src,
            window: windowOf(m.id) ?? (m.contextLength ? { tokens: m.contextLength, source: pv.id, verifiedAt: 'live' } : null),
          })
        }
      }
    }
    return rows
  }

  // ST-03: the machine's floor, the SAME globs every engine is handed (`hostFloor`).
  host.policyFloor = async () => {
    const [{ hostFloor }, { omittedSecrets }, config] = await Promise.all([import('./engine/load'), import('./backup/backup-plan'), import('./config')])
    return [...hostFloor(omittedSecrets(), config.HOME_DIR).globs]
  }

  // ST-04 / ST-05: the terminal's own preferences, read once here and written back on each change.
  {
    const prefs = await readPreferences().catch(() => ({} as Awaited<ReturnType<typeof readPreferences>>))
    const theme = prefs.tuiTheme
    host.tuiTheme = theme === 'light' || theme === 'contrast' ? theme : 'dark'
    host.shellKeys = prefs.tuiKeys && typeof prefs.tuiKeys === 'object' ? { ...prefs.tuiKeys } : {}
  }
  host.setTheme = async (id) => {
    host.tuiTheme = id
    try { await writePreferences({ tuiTheme: id }) } catch { /* best-effort, like the language */ }
  }
  host.setShellKeys = async (keys) => {
    host.shellKeys = { ...keys }
    // Only what differs from the defaults arrives here (`changedShellKeys`); `{}` clears the table.
    try { await writePreferences({ tuiKeys: { ...keys } }) } catch { /* best-effort */ }
  }

  // NW-04: a new worktree of a repository for this task — `<repo>/.worktrees/<name>` on a new branch.
  host.createWorktree = async (repo, name) => {
    const pt = host.lang === 'pt'
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'work'
    const path = `${repo.replace(/\/$/, '')}/.worktrees/${slug}`
    const p = Bun.spawn(['git', '-C', repo, 'worktree', 'add', '-b', slug, path], { stdout: 'pipe', stderr: 'pipe' })
    const [err, code] = await Promise.all([new Response(p.stderr).text(), p.exited])
    if (code !== 0) return { ok: false, sentence: pt ? `A worktree não foi criada: ${err.trim().split('\n').pop()}` : `The worktree was not created: ${err.trim().split('\n').pop()}` }
    return { ok: true, path, sentence: pt ? `Worktree criada em ${path} (branch ${slug}).` : `Worktree created at ${path} (branch ${slug}).` }
  }

  // The native harness is EXPERIMENTAL (owner decision 2026-10-03, `native-gate.ts`): with the flag
  // off there is no code host at all — the tab, the palette and the home say the gate's sentence.
  const { nativeExperimentalOn, EXPERIMENTAL_SENTENCE } = await import('./native-gate')
  let disposeCode: (() => Promise<void>) | undefined
  if (codeStart) {
    // `agentop code` (bin/cli.ts) already took the engine's port and checked the gate.
    codeStart.code.configure?.({ ...(codeStart.model ? { model: codeStart.model } : {}), ...(codeStart.cwd ? { cwd: resolvePath(codeStart.cwd) } : {}) })
    host.code = codeStart.code
    disposeCode = codeStart.dispose
  } else if (engine()?.codeHost && !nativeExperimentalOn()) {
    // The existing gate still supplies the sentence to callers that explicitly ask about the
    // native harness, but a plain `agentop` never acquires or exposes the code host. The code TUI
    // is an explicit CLI entry point, not another dashboard tab.
    host.nativeGate = () => EXPERIMENTAL_SENTENCE[host.lang === 'pt' ? 'pt' : 'en']
  }
  // SS-09: file any row under a BOARD task — native, agentop-started, or external by conversation.
  host.fileSession = async (row, taskId) => {
    const L = cliStrings(host.lang === 'pt' ? 'pt' : 'en')
    const tw = await import('./sessions/task-web')
    const task = (await tw.listTasks()).tasks.find(t => t.task.id === taskId)?.task
    const name = task ? `${taskId.slice(0, 6)} ${task.title}` : taskId
    const reasonOf = (r: { ok: false; reason: string; blockedBy?: readonly string[] }) =>
      r.reason === 'blocked' && r.blockedBy?.length ? `blocked by ${r.blockedBy.join(', ')}` : r.reason.replace(/_/g, ' ')
    let r: { ok: true } | { ok: false; reason: string; blockedBy?: readonly string[] }
    if (row.id.startsWith('ses_')) {
      r = await tw.fileNativeSession({ sessionId: row.id, taskId, label: row.title, ...(row.cwd ? { cwd: row.cwd } : {}) })
    } else if ((await readRegistry()).some(m => m.id === row.id)) {
      r = await tw.attachSession(taskId, row.id)
    } else {
      const conv = row.resume?.sessionId ?? row.conversationId
      if (!conv) return { ok: false, message: L.sessFileNoConversation }
      r = await tw.attachConversation(taskId, conv, { harness: row.harness })
    }
    return r.ok ? { ok: true, message: L.sessFiled(name) } : { ok: false, message: L.sessFileRefused(reasonOf(r)) }
  }
  if (host.code) {
    // CD-17: the `$EDITOR` door is the HOST's (it owns the tty), beside the engine's port.
    const { createDraftEditor } = await import('./code-editor')
    host.editDraft = createDraftEditor({ suspend: makeEditorSuspend(altScreen), lang: () => host.lang })
    // SS-01: the fleet lists this machine's NATIVE sessions too — they live in the engine's store,
    // not in any process the poller sees, so they are appended from the code host's own list.
    const code = host.code
    const fleetOf = host.sessions?.bind(host)
    if (fleetOf && code.recentSessions) {
      host.sessions = async () => {
        const [snap, recent] = await Promise.all([fleetOf(), code.recentSessions!(20).catch(() => null)])
        if (!recent || !recent.ok || recent.sessions.length === 0) return snap
        const { nativeFleetRows } = await import('@agentistics/tui/control/session-native')
        const pt = host.lang === 'pt'
        const rows = nativeFleetRows(recent.sessions, pt
          ? { working: 'trabalhando', idle: 'encerrada', ended: 'encerrada', approve: 'aprovar' }
          : { working: 'working', idle: 'ended', ended: 'ended', approve: 'approve' })
        return { ...snap, sessions: [...snap.sessions, ...rows] }
      }
    }
    // SS-08: a NATIVE session has one name — its title in the engine's store — renamed there.
    const renameTmux = host.renameSession?.bind(host)
    host.renameSession = async (id, label) => {
      if (!id.startsWith('ses_')) {
        return renameTmux ? renameTmux(id, label) : { ok: false, message: cliStrings(host.lang === 'pt' ? 'pt' : 'en').sessNoRegistryEntry }
      }
      if (!code.rename) return { ok: false, message: cliStrings(host.lang === 'pt' ? 'pt' : 'en').sessNoRegistryEntry }
      const r = await code.rename(id, label)
      return r.ok ? { ok: true, message: r.sentence } : { ok: false, message: r.sentence }
    }
    // SS-06: a NATIVE session's question is the policy's, answered through the code host — after
    // re-reading that the SAME question is still pending (a stale list must not answer a new one).
    const answerTmux = host.answerSession?.bind(host)
    host.answerSession = async (id, choice, text, choices, expect) => {
      if (!id.startsWith('ses_')) {
        return answerTmux ? answerTmux(id, choice, text, choices, expect) :  { ok: false, message: cliStrings(host.lang === "pt" ? "pt" : "en").sessChoiceGone }
      }
      const recent = await code.recentSessions?.(20).catch(() => null)
      const ask = recent && recent.ok ? recent.sessions.find(r => r.sessionId === id)?.ask : undefined
      const label = choice !== undefined ? ask?.options[choice - 1] : undefined
      if (!ask || label === undefined) return { ok: false, message: cliStrings(host.lang === "pt" ? "pt" : "en").sessChoiceGone }
      const r = code.answer(id, ask.questionId, choice! - 1, text)
      return r.ok ? { ok: true, message: cliStrings(host.lang === "pt" ? "pt" : "en").sessAnswered(label) } : { ok: false, message: r.sentence }
    }
  }
  try {
    return await runControlLoop(host, runControlCenter, codeStart)
  } finally {
    await disposeCode?.().catch(() => {})
  }
}

/**
 * The engine's typed code port for a plain `agentop` (GL-01: the `code` tab, the home's resume card and the
 * fleet's native rows all read it). The tab answers `ask` events itself, so the host-side asker refuses — the
 * engine ignores it in port mode. A handle that is not a port (a 1.7 engine) is released at once and the tab
 * says the machine cannot drive a session; a throw is the same answer, never a crash of the control center.
 */
async function takeCodePort(
  codeHost: NonNullable<NonNullable<ReturnType<typeof import('./engine/load')['engine']>>['codeHost']>,
): Promise<{ code: CodeHostPort; dispose(): Promise<void> } | null> {
  try {
    const { asCodePort } = await import('@agentistics/engine-api')
    const handle = await codeHost(() => ({ ask: async () => ({ answered: false as const }) }) as never)
    const code = asCodePort(handle)
    if (code) return { code, dispose: () => handle.dispose() }
    await handle.dispose().catch(() => {})
    return null
  } catch {
    return null
  }
}

async function runControlLoop(
  host: StartHost & { code?: CodeHostPort },
  runControlCenter: (typeof import('@agentistics/tui/control'))['runControlCenter'],
  codeStart: CodeStartLaunch | undefined,
): Promise<StartResult> {
  // A machine that has never been configured still opens on the WIZARD — it is just no longer a tab
  // of its own. Setup is a question the cockpit asks, drawn in the detail region like every other
  // one, so "open on setup" is now "open the cockpit with the question up": `initial.setup`. Landing
  // an unconfigured user on a list of services to start would still leave the mode and the
  // history-preservation consent behind something they have no reason to look for.
  // An explicit `agentop code` is not a request to configure the machine: it goes straight to the tab.
  const setup = codeStart ? false : await isUnconfigured()
  // RES.1 — a self-restart lands on the tab the user was on (see the `restart` exit below).
  const startTab = process.env.AGENTISTICS_START_TAB
  const visibleTabs = codeStart ? TAB_ORDER : TAB_ORDER.filter(id => id !== 'code')
  // `home` is the default (GL-01), but a machine that has never been configured opens where the setup
  // question is asked — `services` — or the question would wait on a tab nobody is looking at.
  let tab: TabId | undefined = codeStart && host.code
    ? 'code'
    : startTab && (visibleTabs as readonly string[]).includes(startTab) ? startTab as TabId : setup ? 'services' : undefined
  delete process.env.AGENTISTICS_START_TAB
  let launch: CodeLaunch | undefined = codeStart?.launch

  // Attach and detach are two halves of ONE gesture, so this is a loop rather than an exit. The Ink
  // app never execs anything: it unmounts, the session gets the real tty here, and when the user
  // detaches the control center comes back up on the tab they left from. Anything else would make
  // "look at a session" a one-way trip out of the application.
  // The wizard is offered on the FIRST pass only. Detaching from a session re-enters the loop, and
  // a question that greeted the user again there would be one they learn to dismiss without reading.
  let opening = setup
  for (;;) {
    // `host.lang`, never the `lang` this function resolved at boot. The language is a closure
    // variable the in-app toggle REASSIGNS, so the boot value is stale the moment anyone switches —
    // and every pass through this loop remounted the app with it. Attaching to a session and
    // detaching was enough to put the whole cockpit back into the previous language, with nothing
    // on screen to explain it and nothing to do about it but restart the application, which is how
    // it was reported. `execAttachTicket` below already read it correctly.
    const exit = await runControlCenter({
      lang: host.lang,
      host,
      tab,
      setup: opening,
      codeTab: Boolean(codeStart),
      ...(launch ? { code: launch } : {}),
    })
    opening = false
    // The launch is a first-mount instruction: a remount after an attach must not restart the wizard or
    // resume the session a second time.
    launch = undefined
    if (exit.kind === 'foreground') { if (codeStart) return 0; break }
    if (exit.kind === 'quit') return exit.code
    // RES.1 — the self-guard's two exits. A reload is the attach loop without the session: drop the
    // caches, remount on the same tab. A restart hands the terminal to the NEW binary an upgrade put
    // at our path, on the same tab, and leaves with its exit code.
    if (exit.kind === 'reload') { dropProcessCaches(); tab = exit.tab; continue }
    if (exit.kind === 'restart') {
      const argv = await restartArgv()
      if (!argv) { tab = exit.tab; continue }
      const env = { ...process.env, AGENTISTICS_START_TAB: exit.tab, AGENTISTICS_START_NOTICE: host.takeNotice?.() ?? '' }
      // Replace this process outright, so the memory it grew is handed back; spawning is the
      // fallback where `execve` is not reachable, and then this process waits holding what it has.
      await execInPlace(argv, env)
      const child = Bun.spawn(argv, { stdio: ['inherit', 'inherit', 'inherit'], env })
      return await child.exited
    }
    await execAttachTicket(exit.ticket, cliStrings(host.lang))
    tab = 'sessions'
  }

  // The terminal is ours again, so the two questions the foreground start has always asked can be
  // asked the way they always were — and in the same order: free the port first (a refusal aborts
  // the start), then the archive consent, which must not be answered for a server that never runs.
  const s = cliStrings(host.lang)
  if (!(await clearPortOrAbort(s, await isServerRunning()))) return 0
  await ensureArchiveModeChosen()
  return 'foreground'
}

/** The key a reopened UNLINKED row's mute and folder move to: the conversation the new row was born
 *  linked to, else its new managed id. `null` when the old row was linked (its keys already hold). */
export function reopenRekeyTarget(inherit: { id: string; conversationId?: string } | undefined, bornConversationId: string | undefined, newId: string): string | null {
  if (!inherit || inherit.conversationId) return null
  return bornConversationId ?? newId
}
