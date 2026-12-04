/**
 * account-switch-host.ts — CONTA.TROCA, the ACT. One implementation behind every door (the HTTP
 * route, `agentop session switch-account`, the MCP tool): decide, end, copy, resume.
 *
 * The order is the safety:
 *  1. DECIDE everything that can refuse (`decideSwitch`, the files on disk, the copy plan) while the
 *     session is still running — a refusal must cost the person nothing.
 *  2. Under the conversation's resume lock (the same lock every reopen takes, so a double click or a
 *     second tab cannot start two copies), END the process.
 *  3. COPY the conversation into the target account's root — after the process ended, so the copy
 *     carries its last line whole. Never a move.
 *  4. RESUME the same conversation id on the target account, replacing the row: the reopen path
 *     retires the old row and carries its identity (name, note, task, role) onto the new one, so
 *     there are never two live rows. A copy that fails, or a target account that refuses to start,
 *     gives the session back on its OWN account (forced: the memory it held was just freed).
 */
import { HARNESS_LABELS, type HarnessId } from '@agentistics/core'
import type { ResumeSessionRequest, SpawnSessionRequest, SpawnSessionResult, SwitchAccountRequest } from '@agentistics/tui/control'
import {
  crossSwitchPrompt, decideCrossSwitch, decideSwitch, planSwitchCopies, startFailureSentence, switchFallbackMessage,
  switchesItself, switchLostMessage, switchMessage, switchStatus,
  type SummaryTurn, type SwitchRefusal,
} from './account-switch'
import { accountLabel, executeCopies, findSourceFiles, readLimitState, resolveRoot, startableHere } from './account-switch-io'
import { spawnAccountContext } from './spawn-account-io'
import { spawnAccountMessage } from './spawn-account'
import { HoldError, killAndRetireSession, readRegistry } from './registry'
import { observeHoldNow } from './hold-guard'
import type { HoldObservation } from './retire-plan'
import { harnessScopeMessage, type RuntimeProfile, type Services } from '../runtime-profile'
import type { ManagedSession, SessionBackend } from './types'
import { registryOfSpawnRows, resolveSessionAccount } from './session-account'

/**
 * WHERE a row's conversation files are, for the readers that resolve a ROOT (`readLimitState`): the
 * row's own recorded account, absent = the default home. Deliberately not the resolved identity: a
 * row with no recorded account runs in the default home even if the account bound there also has a
 * root of its own, and reading that root would read another directory.
 */
const location = (row: Pick<ManagedSession, 'accountId'>): { accountId?: string } => row.accountId ? { accountId: row.accountId } : {}

export interface SwitchHostDeps {
  lang: 'en' | 'pt'
  /** The runtime's harness list; absent = this process's own (tests inject one). */
  scope?: { services: Services; profile: RuntimeProfile }
  backend: Pick<SessionBackend, 'list' | 'kill'>
  /** `resumeSessionLocked` — the reopen body, WITHOUT taking the lock again. */
  resume: (r: ResumeSessionRequest) => Promise<SpawnSessionResult>
  withLock: <T>(conversationId: string, fn: () => Promise<T>) => Promise<T>
  /** The host's own `spawnSession` — the cross-harness hand-off starts its new session through it. */
  spawn?: (r: SpawnSessionRequest) => Promise<SpawnSessionResult>
  /** The disk and registry, replaceable by a test. */
  io?: Partial<SwitchIo>
}

export interface SwitchIo {
  readRows: typeof readRegistry
  context: typeof spawnAccountContext
  findFiles: typeof findSourceFiles
  copy: typeof executeCopies
  limit: typeof readLimitState
  killAndRetire: (id: string, kill: () => Promise<boolean>) => Promise<boolean>
  /** What holds the row, right now: a session something live is using is never ended by a switch. */
  hold: (row: ManagedSession) => Promise<HoldObservation>
  startable: typeof startableHere
  /** The session's conversation, through its harness's own transcript reader. */
  turns: (m: ManagedSession) => Promise<{ turns: SummaryTurn[] } | { unavailable: string }>
  role: (keys: (string | undefined)[]) => Promise<'leader' | 'worker' | undefined>
  label: typeof accountLabel
  /** Link old → new so a message to the replaced row (or its children's parent link) follows on. */
  link: (oldId: string, newId: string) => Promise<void>
}

const REAL_IO: SwitchIo = {
  readRows: () => readRegistry(),
  context: h => spawnAccountContext(h),
  findFiles: findSourceFiles,
  copy: executeCopies,
  limit: readLimitState,
  killAndRetire: (id, kill) => killAndRetireSession(id, kill, undefined, { endReason: 'account-switch' }),
  hold: row => observeHoldNow(row),
  startable: startableHere,
  turns: async m => (await import('./handoff-relay-io')).readSessionTurns(m),
  role: async keys => (await import('./session-roles')).storedRoleFor(keys) as Promise<'leader' | 'worker' | undefined>,
  label: accountLabel,
  link: async (oldId, newId) => {
    await (await import('./handoff-relay-io')).recordHandoffLink(oldId, newId, undefined)
    // A harness switch replaces the row just like a reopen: move the whole team, including
    // ended children, while preserving a worker successor's own parent and role.
    await (await import('./team-links-io')).completeReopenReparent(oldId, newId)
  },
}

/** MEM.GUARD: a forced start below the hard memory floor says so in the sentence the switch returns. */
function floorSentence(r: SpawnSessionResult): string {
  return r.overridden && r.note ? ` ${r.note}` : ''
}

/** `ended` + `endedId`: the session WAS ended and could not be given back — the UI offers Reopen on that row. */
export type SwitchResult = SpawnSessionResult & { code?: SwitchRefusal | 'harness_out_of_scope'; status?: number; ended?: boolean; endedId?: string; /** held back by a hold; it will be tried again once it ends */ deferred?: true }

/** The switch is deferred until the hold ends: refused with its own code so the auto-switch does not count the target as tried. */
function deferredByHold(lang: 'en' | 'pt'): SwitchResult {
  return { ...refuse('in-use', '', lang), deferred: true }
}

function refuse(reason: SwitchRefusal, detail: string, lang: 'en' | 'pt'): SwitchResult {
  return {
    ok: false,
    code: reason,
    status: switchStatus(reason),
    message: switchMessage(reason, detail, lang, (r, d) => spawnAccountMessage(r, d, lang)),
  }
}

export async function switchSessionAccountImpl(req: SwitchAccountRequest, deps: SwitchHostDeps): Promise<SwitchResult> {
  const { lang } = deps
  const io: SwitchIo = { ...REAL_IO, ...deps.io }
  const rows = await io.readRows()
  const row = rows.find(m => m.id === req.id)
  if (!row) return refuse('not_running_here', '', lang)
  const harness = row.harness as HarnessId
  // Before anything else, on both paths (same harness or another): each one ends this row's process.
  if (req.callerSessionId && switchesItself(rows, row, req.callerSessionId)) {
    return refuse('self_switch', `${req.harness ?? harness} ${req.accountId}`, lang)
  }
  // E-PUB-1 r3: the runtime's harness list, BEFORE anything is ended or copied — the same-harness path kills
  // this row's process first, and a resume that refuses afterwards would leave the person with no session.
  // The harness asked for (a cross-harness switch) is judged too.
  for (const h of [harness, req.harness ?? harness]) {
    const outOfScope = harnessScopeMessage(h, deps.scope?.services, deps.scope?.profile)
    if (outOfScope) return { ok: false, code: 'harness_out_of_scope', status: 403, message: outOfScope }
  }
  if (req.harness && req.harness !== harness) return crossHarnessSwitch(row, rows, req, deps, io)
  // A session something live is using is idle between turns: ending it for a switch would cut that off. The switch waits
  // (the auto-switch tries again on its next tick; a person is told, in words, that it is deferred) — never a kill mid-use.
  if (!row.endedAt && (await io.hold(row).catch((): HoldObservation => ({ state: 'unknown' }))).state !== 'none') return deferredByHold(lang)
  const conversationId = row.conversationId
  const context = await io.context([harness])
  // CONTA.IDENTIDADE: WHO the session runs as is the shared resolver's answer (the GET dialog shows
  // the same one); WHERE its files are stays the row's own record (`sourceAccountId`, `location`).
  const current = resolveSessionAccount(rows, { id: row.id }, registryOfSpawnRows(context.accounts))
  const decided = decideSwitch({
    harness,
    ...(conversationId ? { conversationId } : {}),
    running: true,
    ...(current ? { currentAccountId: current } : {}),
    sourceAccountId: row.accountId,
    requested: req.accountId,
    agentCaller: req.callerVerified === true,
    context,
  })
  if (!decided.ok) return refuse(decided.reason, decided.detail, lang)
  const conv = conversationId!

  const sourceRoot = resolveRoot(harness, decided.sourceRoot)
  const targetRoot = resolveRoot(harness, decided.target.root)
  const files = await io.findFiles(harness, sourceRoot, conv, row.cwd)
  const copies = planSwitchCopies({ harness, conversationId: conv, cwd: row.cwd, sourceRoot, targetRoot, files })
  if (!copies) return refuse('no_transcript', '', lang)
  // Read BEFORE the process ends: the prompt the limit refused is the last thing the person said.
  const pending = req.resendPending
    ? (await io.limit({ harness, conversationId: conv, cwd: row.cwd, ...location(row) }).catch(() => null))?.pendingPrompt
    : undefined

  return deps.withLock(conv, async () => {
    // Re-read INSIDE the lock: a second request for the same row (a double click, another tab) finds
    // it already replaced and is refused rather than switching — and re-sending the prompt — twice.
    const fresh = (await io.readRows()).find(m => m.id === row.id)
    if (!fresh || (fresh.endedAt && !row.endedAt)) return refuse('no_target', '', lang)
    const live = (await deps.backend.list().catch(() => [])).find(b => b.id === row.id)
    if (live?.alive) {
      let held = false
      const ended = await io.killAndRetire(row.id, () => deps.backend.kill(row.id)).catch(e => { held = e instanceof HoldError; return false })
      if (held) return deferredByHold(lang) // a hold started since the check above: nothing was ended, nothing was copied
      if (!ended) {
        return { ok: false, message: lang === 'pt' ? 'Não foi possível encerrar a sessão para trocar de conta. Nada mudou.' : 'The session could not be ended to switch accounts. Nothing changed.' }
      }
    }
    // `force`: the process this resume replaces was just ended, so the memory gate has nothing to
    // protect — refusing here is what left a person with NO session under RAM pressure.
    const base: ResumeSessionRequest = {
      sessionId: conv,
      harness,
      cwd: row.cwd,
      label: row.label ?? row.harnessName ?? '',
      replaces: row.id,
      attach: false,
      origin: 'web',
      force: true,
      ...(req.callerVerified ? { callerVerified: true } : {}),
    }
    const backOnOld = async (why: string): Promise<SwitchResult> => {
      const back = await deps.resume(base).catch(e => ({ ok: false, message: e instanceof Error ? e.message : String(e) }) as SpawnSessionResult)
      if (back.ok) return { ...back, ok: false, message: why }
      console.error(`[account-switch] ${row.id}: reopening on the previous account failed too: ${back.message}`)
      return { ok: false, message: switchLostMessage(lang), ended: true, endedId: row.id }
    }
    try {
      await io.copy(copies)
    } catch {
      return backOnOld(lang === 'pt' ? 'Não foi possível copiar a conversa para a outra conta; a sessão continua na conta de antes.'
        : 'The conversation could not be copied to the other account; the session continues on its previous account.')
    }
    const out = await deps.resume({ ...base, switchToAccount: decided.target.id, ...(pending ? { prompt: pending } : {}) })
      .catch(e => ({ ok: false, message: e instanceof Error ? e.message : String(e) }) as SpawnSessionResult)
    if (out.ok) {
      const done = lang === 'pt' ? 'Sessão continuada na outra conta.' : 'Session continued on the other account.'
      const resent = pending ? ` ${lang === 'pt' ? 'A última mensagem foi reenviada.' : 'The last message was re-sent.'}` : ''
      return { ...out, message: `${done}${resent}${floorSentence(out)}` }
    }
    // The new account refused to start: never leave the person without the session.
    console.error(`[account-switch] ${row.id}: resume on ${decided.target.id} failed: ${out.message}`)
    return backOnOld(switchFallbackMessage(out.message, lang))
  })
}

/**
 * CONTA.TROCA v2 — continue on ANOTHER harness. The new harness cannot read this conversation, so
 * nothing is copied: a NEW session starts in the same cwd, inheriting the row's filing, folder, pin,
 * mute, note, role and parent, briefed with a distilled summary (`crossSwitchPrompt`) plus the
 * refused message when asked. The order is the safety, and it is the opposite of the same-harness
 * path: the old session is ended only AFTER the new one is confirmed running; any failure before
 * that leaves the old one exactly as it was.
 */
async function crossHarnessSwitch(row: ManagedSession, rows: readonly ManagedSession[], req: SwitchAccountRequest, deps: SwitchHostDeps, io: SwitchIo): Promise<SwitchResult> {
  const { lang } = deps
  const pt = lang === 'pt'
  const harness = row.harness as HarnessId
  const target = req.harness as HarnessId
  if (!deps.spawn) return { ok: false, message: 'unavailable' }
  const startable = await io.startable()
  const context = await io.context([target])
  const live = (await deps.backend.list().catch(() => [])).find(b => b.id === row.id)
  // Before anything is spawned: the new session would otherwise start beside one that cannot be ended.
  if (live?.alive === true && (await io.hold(row).catch((): HoldObservation => ({ state: 'unknown' }))).state !== 'none') return deferredByHold(lang)
  const decided = decideCrossSwitch({
    harness, targetHarness: target, running: !row.endedAt && live?.alive === true,
    requested: req.accountId, agentCaller: req.callerVerified === true, context, startable,
  })
  if (!decided.ok) return refuse(decided.reason, decided.detail, lang)
  const conv = row.conversationId
  const pending = req.resendPending && conv
    ? (await io.limit({ harness, conversationId: conv, cwd: row.cwd, ...location(row) }).catch(() => null))?.pendingPrompt
    : undefined
  const turns = await io.turns(row).catch(e => ({ unavailable: e instanceof Error ? e.message : String(e) }))
  // The account the session runs as (CONTA.IDENTIDADE), named from the source harness's own accounts.
  const sourceContext = await io.context([harness]).catch(() => null)
  const fromId = resolveSessionAccount(rows, { id: row.id }, sourceContext ? registryOfSpawnRows(sourceContext.accounts) : undefined)
  const fromAccount = await io.label(harness, fromId).catch(() => undefined)
  const prompt = crossSwitchPrompt({
    lang, fromHarness: HARNESS_LABELS[harness] ?? harness, fromHarnessId: harness, ...(fromAccount ? { fromAccount } : {}),
    turns: 'unavailable' in turns ? turns : turns.turns, ...(pending ? { pending } : {}),
  })
  const role = await io.role([conv, row.id]).catch(() => undefined)
  const started = await deps.spawn({
    harness: target,
    cwd: row.cwd,
    attach: false,
    origin: 'web',
    prompt,
    switchFrom: row.id,
    accountId: decided.target.id,
    accountDecided: true,
    // The replacement frees a session's worth of memory the moment it is confirmed; queueing it
    // could start it later beside a session the person already moved on from.
    force: true,
    ...(row.label ? { label: row.label } : {}),
    ...(row.task ? { task: row.task } : {}),
    ...(row.mode ? { mode: row.mode } : {}),
    ...(role ? { role } : {}),
    ...(row.parentSessionId ? { parentSessionId: row.parentSessionId, parentVerified: true } : {}),
    away: row.away === true,
    ...(req.callerVerified ? { callerVerified: true } : {}),
  }).catch(e => ({ ok: false, message: e instanceof Error ? e.message : String(e) }) as SpawnSessionResult)
  // A spawn that is running but whose configuration (filing/folder) is pending still RUNS: the old
  // session is ended only when the new one exists as a live pane.
  const newId = started.id
  const running = newId ? (await deps.backend.list().catch(() => [])).some(b => b.id === newId && b.alive) : false
  if (!newId || !running) {
    if (started.message) console.error(`[account-switch] ${row.id}: hand-off to ${target} failed: ${started.message}`)
    const reason = startFailureSentence(started.message, lang)
    const why = reason ? ` ${reason}` : ''
    return { ok: false, message: pt ? `A nova sessão não iniciou; a sessão atual continua como estava.${why}` : `The new session did not start; the current session continues as it was.${why}` }
  }
  await io.link(row.id, newId).catch(() => undefined)
  let heldNow = false
  const ended = await io.killAndRetire(row.id, () => deps.backend.kill(row.id)).catch(e => { heldNow = e instanceof HoldError; return false })
  const done = pt ? 'Trabalho continuado em outro assistente, numa conversa nova com um resumo da anterior.' : 'Work continued on another assistant, in a new conversation briefed with a summary of the previous one.'
  const tail = ended ? '' : heldNow
    ? (pt ? ' A sessão anterior entrou em uso: ela NÃO foi encerrada; encerre-a quando terminar.' : ' The previous session came into use: it was NOT ended; end it once that is over.')
    : (pt ? ' A sessão anterior não pôde ser encerrada: encerre-a você.' : ' The previous session could not be ended: end it yourself.')
  return { ...started, ok: true, id: newId, message: `${done}${pending ? (pt ? ' A última mensagem foi reenviada.' : ' The last message was re-sent.') : ''}${floorSentence(started)}${tail}` }
}
