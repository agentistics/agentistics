/**
 * spawn-context.ts — the IO half of the agentistics context (`agentistics-context.ts` is the pure
 * one): builds the `SpawnRequest.context` for a session id and writes the instructions file an
 * `env-dir` harness reads. Best effort by design: a context that cannot be written costs the
 * session its orientation, never its start.
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { AGENTISTICS_DATA_DIR } from '../config'
import { CONTEXT_TOOL_NAMES, contextBlock, contextText, type ContextInput } from './agentistics-context'
import { availableHarnesses } from './harness-available'
import { specificationSkillsFor } from './specification-skills'
import type { SpawnPlan, SpawnRequest } from './types'

const HARNESS_NAMES: Record<string, string> = {
  claude: 'Claude Code', codex: 'Codex', gemini: 'Gemini CLI', copilot: 'Copilot', antigravity: 'Antigravity', kimi: 'Kimi', opencode: 'OpenCode',
}

/**
 * Display names of the harnesses installed here — the SAME memoized detection `/api/fleet/new` uses
 * (`availableHarnesses`), never a new probe per spawn. Undefined when detection is blind (no CLI on
 * this PATH): the section is then omitted rather than listing assistants that may not exist.
 */
/**
 * CLI form: a task by id or exact title, a subtask by id or exact title within it. Unknown → `{}`
 * for the task (the session is told it is not linked) and no subtask — a name is never invented
 * into an id.
 */
export async function resolveContextTaskByRef(
  taskRef: string | undefined,
  subtaskRef: string | undefined,
): Promise<Pick<ContextInput, 'taskId' | 'taskTitle' | 'subtaskId' | 'subtaskTitle'>> {
  if (!taskRef) return {}
  try {
    const { loadTaskBoard } = await import('./task-source')
    const { book } = await loadTaskBoard()
    const t = book.tasks.find(x => x.id === taskRef) ?? book.tasks.find(x => x.title === taskRef)
    if (!t) return {}
    const sub = subtaskRef ? book.subtasks.find(x => x.taskId === t.id && (x.id === subtaskRef || x.title === subtaskRef)) : undefined
    return { taskId: t.id, taskTitle: t.title, ...(sub ? { subtaskId: sub.id, subtaskTitle: sub.title } : {}) }
  } catch {
    return {}
  }
}

/**
 * The task (and subtask) a session is being created for, as the context names them. Best effort: a
 * book that cannot be read, or an id it does not hold, costs the titles — never the spawn. When the
 * task id is unknown but a name was given (CLI `--task "X"`), the name stands in for the title.
 */
export async function resolveContextTask(
  taskId: string | undefined,
  subtaskId: string | undefined,
  taskName?: string,
): Promise<Pick<ContextInput, 'taskId' | 'taskTitle' | 'subtaskId' | 'subtaskTitle'>> {
  if (!taskId) return {}
  let taskTitle = taskName ?? ''
  let subtaskTitle: string | undefined
  try {
    const { loadTaskBoard } = await import('./task-source')
    const { book } = await loadTaskBoard()
    const t = book.tasks.find(x => x.id === taskId)
    if (t) taskTitle = t.title
    if (subtaskId) subtaskTitle = book.subtasks.find(x => x.id === subtaskId && x.taskId === taskId)?.title
  } catch { /* titles are a courtesy */ }
  return {
    taskId,
    ...(taskTitle ? { taskTitle } : {}),
    ...(subtaskId ? { subtaskId } : {}),
    ...(subtaskTitle ? { subtaskTitle } : {}),
  }
}

/**
 * The parent session a new one reports to, as the context names it. The title is best effort (the
 * registry label, else its task name); an unknown id still yields the id — the child can message it.
 * An empty/absent parent yields nothing.
 */
export async function resolveContextParent(parentId: string | undefined): Promise<Pick<ContextInput, 'parentId' | 'parentTitle'>> {
  if (!parentId) return {}
  try {
    const link = await parentLinkOf(parentId)
    const title = link.title ?? ''
    // The CONVERSATION id is what the child is told to message: it survives a reopen of the parent.
    return { parentId: link.parentConversationId ?? parentId, ...(title ? { parentTitle: title } : {}) }
  } catch {
    return { parentId }
  }
}

/**
 * What to record for a parent given the managed id of the session that is spawning: its managed id
 * and, when its registry row knows it, its conversation id (the stable one). A reopened row carries
 * the PREVIOUS record's `parentConversationId` forward untouched.
 */
export async function parentLinkOf(
  callerManagedId: string | undefined,
  opts: { followHandoff?: boolean } = {},
): Promise<{ parentSessionId?: string; parentConversationId?: string; title?: string }> {
  if (!callerManagedId) return {}
  let parentManagedId = callerManagedId
  try {
    const { readRegistry } = await import('./registry')
    const rows = await readRegistry()
    // A predecessor that has handed off still finishing its turn files new workers under its
    // SUCCESSOR, never into a second team of its own (`team-links.ts`).
    if (opts.followHandoff) parentManagedId = (await import('./team-links')).currentLeaderId(rows, callerManagedId)
    const row = rows.find(m => m.id === parentManagedId)
    return {
      parentSessionId: parentManagedId,
      ...(row?.conversationId ? { parentConversationId: row.conversationId } : {}),
      ...(row?.label || row?.task ? { title: (row.label || row.task)! } : {}),
    }
  } catch {
    return { parentSessionId: parentManagedId }
  }
}

export function installedHarnessNames(): string[] | undefined {
  const { ids, blind } = availableHarnesses()
  return blind ? undefined : ids.map(id => HARNESS_NAMES[id] ?? id)
}

/** The block to HOLD when the context had no channel and there was no first message to carry it. */
export function pendingContextFor(plan: SpawnPlan, context: SpawnRequest['context']): string | undefined {
  return context && plan.contextVia === 'none' ? context.block : undefined
}

/**
 * ORQ.H1: a LEADER's briefing (a fresh leader, a hand-off successor) opens with the owner's still-open
 * requests on its task, literal text and age (`PEDIDOS ABERTOS DO DONO`, from the engine's flows). A
 * worker, a session with no task, flows off or no engine: unchanged. Never throws.
 */
export async function withOwnerRequests<T extends { role?: string; taskId?: string }>(input: T): Promise<T & { ownerRequests?: string; packsBriefing?: { pt: string; en: string } }> {
  // J.5 §3.1: both spawn paths (`cli-start`, `cli-session`) build the context through here, so the packs ride along.
  const i = await withEnginePacks(input)
  if (i.role !== 'leader' || !i.taskId) return i
  try {
    const { flowsExperimentalOn } = await import('../native-gate')
    if (!flowsExperimentalOn()) return i
    const load = await import('../engine/load')
    await load.loadEngine({ log: () => {} })
    const view = await load.engine()?.flows?.read?.('pedidos', { taskId: i.taskId }) as { section?: unknown } | null | undefined
    return typeof view?.section === 'string' && view.section ? { ...i, ownerRequests: view.section } : i
  } catch { return i }
}

/**
 * ENTREGA.GARANTIDA S7b (§5.2.4): a LEADER's briefing lists the orphan pieces queued in its project (rule C on only). Discovery,
 * computed once here at the start — the custody itself is the tick's assignment message. Never throws.
 */
export async function withCustodyQueue<T extends { sessionId?: string; role?: string; taskId?: string }>(i: T): Promise<T & { custodyQueue?: string }> {
  if (i.role !== 'leader' || !i.taskId) return i
  try { return await (await import('../delivery/host')).withCustodyDiscovery(i) } catch { return i }
}

/**
 * J.5 §3.1: every managed session's briefing carries the packs block the loaded engine WROTE (`manifest.packsBriefing`,
 * pt/en) — the host prints it as is (opaque: names, when, the routing rule and the refusal are the engine's).
 * Community build, no engine or none declared: unchanged. Never throws.
 */
export async function withEnginePacks<T extends object>(i: T): Promise<T & { packsBriefing?: { pt: string; en: string } }> {
  try {
    const load = await import('../engine/load')
    await load.loadEngine({ log: () => {} })
    const b = load.engine()?.manifest.packsBriefing
    return b && typeof b.pt === 'string' && typeof b.en === 'string' && b.pt.length <= 4000 && b.en.length <= 4000 ? { ...i, packsBriefing: { pt: b.pt, en: b.en } } : i
  } catch { return i }
}

export interface WithPassagemDeps {
  /** The manual hand-off file the leader cited (`--handoff-file`), only to say it went unchecked. */
  handoffFile?: string
  /** Where the one-line notices go (the CLI's stderr by default). */
  log?: (line: string) => void
  flowsOn?: () => boolean | Promise<boolean>
  read?: (taskId: string) => Promise<{ text?: unknown } | null | undefined>
}

/**
 * ORQ.H2: a leader HAND-OFF successor is briefed with the hand-off the spawn gate just generated from the board
 * (`flows.read('passagem')`). Not a hand-off or no task: unchanged. Flows off, no document or a failed read: unchanged
 * too, but SAID in one logged line (QA F8) — never swallowed. Never throws.
 */
export async function withPassagem<T extends { taskId?: string }>(i: T, handoff: boolean, deps: WithPassagemDeps = {}): Promise<T & { passagem?: string }> {
  if (!handoff) return i
  const log = deps.log ?? ((line: string) => console.error(line))
  try {
    const on = deps.flowsOn ? await deps.flowsOn() : (await import('../native-gate')).flowsExperimentalOn()
    // QA R4: the flows-off / unchecked-file notice comes BEFORE the no-task return — a taskless hand-off is told too.
    if (!on) {
      // QA ORQ.H2 F8: flows off → no generated document and no pedido check; say so instead of looking verified.
      log(deps.handoffFile
        ? `Flows are off: the hand-off file ${deps.handoffFile} was NOT checked against the owner's open requests, and no hand-off was generated from the board.`
        : 'Flows are off: no hand-off was generated from the board; the successor gets only what you wrote.')
      return i
    }
    if (!i.taskId) {
      log(deps.handoffFile
        ? `This hand-off is filed on no task: the hand-off file ${deps.handoffFile} was NOT checked against the owner's open requests, and no hand-off was generated from the board.`
        : 'This hand-off is filed on no task: no hand-off was generated from the board; the successor gets only what you wrote.')
      return i
    }
    const taskId = i.taskId
    const read = deps.read ?? (async (taskId: string) => {
      const load = await import('../engine/load')
      await load.loadEngine({ log: () => {} })
      return await load.engine()?.flows?.read?.('passagem', { taskId }) as { text?: unknown } | null | undefined
    })
    const view = await read(taskId)
    if (typeof view?.text === 'string' && view.text) return { ...i, passagem: view.text }
    log(`No generated hand-off was found for task ${taskId}; the successor gets only what you wrote.`)
    return i
  } catch (e) {
    log(`The generated hand-off could not be read (${e instanceof Error ? e.message : String(e)}); the successor gets only what you wrote.`)
    return i
  }
}

/** Harnesses the agentistics browser tools are never registered for (docs/browser.md, "Per-harness support"). */
const NO_BROWSER_TOOLS: ReadonlySet<string> = new Set(['hermes'])

export interface ContextBrowserDeps {
  capable?: boolean
  preference?: () => Promise<boolean | undefined>
  binFound?: () => boolean
}

/**
 * Whether the briefing may name the built-in browser: exactly the refusals the tools have — the exposure
 * profile and the person's switch (`browserAllowed`, applied by `index.ts` before every `/api/browser/*`),
 * no browser executable (`findBrowserBin`, the host's own lookup) and a harness without the tools. A check
 * that cannot answer promises nothing. Never throws.
 */
export async function resolveContextBrowser(harness: string, deps: ContextBrowserDeps = {}): Promise<Pick<ContextInput, 'browser'>> {
  if (NO_BROWSER_TOOLS.has(harness)) return {}
  try {
    const { browserAllowed } = await import('../browser/browser-gate')
    const capable = deps.capable ?? (await import('../exposure')).CAPS.localShell
    const preference = deps.preference ?? (async () => (await (await import('../preferences')).readPreferences()).browserEnabled)
    if (!browserAllowed(capable, await preference())) return {}
    const found = deps.binFound ? deps.binFound() : (await import('../browser/browser-bin')).findBrowserBin().found
    return found ? { browser: true } : {}
  } catch {
    return {}
  }
}

export function buildSpawnContext(i: Omit<ContextInput, 'harnesses' | 'specSkills'> & { harnesses?: readonly string[]; specSkills?: readonly string[]; harness?: string }): NonNullable<SpawnRequest['context']> {
  const full: ContextInput = {
    ...i,
    ...(i.harness ? { specSkills: i.specSkills ?? specificationSkillsFor(i.harness) } : {}),
    harnesses: i.harnesses ?? installedHarnessNames(),
    toolNames: i.toolNames ?? CONTEXT_TOOL_NAMES,
  }
  return { text: contextText(full), block: contextBlock(full), dir: join(AGENTISTICS_DATA_DIR, 'session-context', i.sessionId) }
}

/** Write the file `planSpawn` asked for. Resolves to false (and the session still starts) on failure. */
export async function writeContextFile(plan: SpawnPlan): Promise<boolean> {
  if (!plan.contextFile) return true
  try {
    await mkdir(plan.contextFile.dir, { recursive: true, mode: 0o700 })
    await writeFile(join(plan.contextFile.dir, plan.contextFile.name), plan.contextFile.text + '\n', { mode: 0o600 })
    for (const f of plan.contextExtraFiles ?? []) await writeFile(join(plan.contextFile.dir, f.name), f.text + '\n', { mode: 0o600 })
    return true
  } catch {
    return false
  }
}

/**
 * AUTONOMOUS MODE for the briefing of one session: the global state while it is active, else the
 * session's own flag (`sessionAwayState`). Best effort: an unreadable preferences file costs the
 * global half, never the spawn — a session-only away still briefs.
 */
export async function resolveContextAway(sessionAway?: boolean): Promise<Pick<ContextInput, 'away'>> {
  const { parseAwayState, sessionAwayState } = await import('@agentistics/core')
  let global = null
  try {
    const { readPreferences } = await import('../preferences')
    global = parseAwayState((await readPreferences()).away)
  } catch { /* the session flag alone */ }
  const away = sessionAwayState(global, sessionAway, Date.now())
  return away ? { away } : {}
}

/**
 * AUTONOMOUS MODE at spawn: the approval mode a new session starts in. `away` is the session's own
 * resolved flag; the global switch is read here. Explicit `mode` wins; a harness whose TUI has no
 * no-questions flag stays on its default (`tuiStartModes`).
 */
export async function resolveAutonomousMode<M extends string>(
  harness: import('@agentistics/core').HarnessId,
  explicit: M | undefined,
  away: boolean,
  inherited?: M,
): Promise<{ mode: M | 'no-questions' | undefined; fromAutonomous: boolean }> {
  const { autonomousSpawnMode } = await import('@agentistics/core')
  if (explicit) return autonomousSpawnMode(explicit, false, false, inherited)
  const { tuiStartModes } = await import('./spawn-spec')
  const on = !!(await resolveContextAway(away)).away
  return autonomousSpawnMode<M>(explicit, on, tuiStartModes(harness).includes('no-questions'), inherited)
}

/**
 * Whether a session being spawned is recorded as away (`resolveSpawnAway`): an explicit request
 * wins, else a VERIFIED parent's own per-session flag is inherited. Unreadable registry = no parent.
 */
export async function resolveSpawnAwayFor(
  requested: boolean | 'inherit' | undefined,
  parentSessionId: string | undefined,
  parentVerified: boolean,
): Promise<boolean> {
  const { resolveSpawnAway } = await import('@agentistics/core')
  if (requested === true || requested === false || !parentSessionId || !parentVerified) return resolveSpawnAway(requested, undefined)
  try {
    const { readRegistry } = await import('./registry')
    const parent = (await readRegistry()).find(m => m.id === parentSessionId || m.conversationId === parentSessionId)
    return resolveSpawnAway(requested, { away: parent?.away, verified: true })
  } catch {
    return false
  }
}

/** The stored role of a session being (re)started, if any — keyed by its managed id or conversation id. */
export async function resolveContextRole(...keys: (string | undefined)[]): Promise<Pick<ContextInput, 'role'>> {
  try {
    const { storedRoleFor } = await import('./session-roles')
    const role = await storedRoleFor(keys)
    return role ? { role } : {}
  } catch {
    return {}
  }
}
