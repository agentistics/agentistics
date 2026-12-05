/**
 * cli-task.ts — `agentop task`. The DRAWING, and nothing else.
 *
 * Every rule lives beside it: `task-source.ts` reads, `task-report.ts` resolves, `task-rollup.ts`
 * computes, `task-web.ts` serves the same answers over HTTP. This file turns them into lines.
 *
 * THE THREE THINGS IT MUST SAY, and never imply:
 *  - a metric the harness cannot produce prints `N/A`, never `0`;
 *  - a cost states how many of the attempt's sessions it actually covers;
 *  - an attempt mixing dollars and Copilot credits prints BOTH and no total, because a sum of the
 *    two is not a number.
 */

import { loadTaskWorld } from './task-source'
import { buildTaskDetail, buildTaskList, findTask, type AttemptView } from './task-report'
import { guardInfoOf, markTask } from './task-web'
import { parseTaskArgs, type TaskCommand } from './task-parse'
import type { TaskStatus } from './task-model'
import type { AttemptRollup } from './task-rollup'

const NA = 'N/A'






const fmtNum = (n: number | null): string => (n === null ? NA : String(n))
const fmtUSD = (n: number | null): string => (n === null ? NA : `$${n.toFixed(2)}`)

/** The one place a rollup becomes sentences. Every caveat it carries is printed, never implied. */
function rollupLines(r: AttemptRollup): string[] {
  const out: string[] = []
  const money = r.mixedCurrency
    // Two units in one column is not a total. Both are printed and neither is summed.
    ? `${fmtUSD(r.costUSD)} + ${r.credits!.premiumRequests} premium req (no single total)`
    : r.credits !== null
      ? `${r.credits.premiumRequests} premium req`
      : fmtUSD(r.costUSD)

  out.push(`    cost ${money}   rounds ${fmtNum(r.rounds)}   sessions ${r.sessionsUsed}`
    + `   tokens ${fmtNum(r.tokens)}   active ${fmtNum(r.activeMinutes)} min`)

  if (r.sessionsLinked < r.sessionsUsed) {
    out.push(`    cost covers ${r.sessionsLinked} of ${r.sessionsUsed} sessions`
      + ` (${r.provenance.none} with no conversation link)`)
  }
  if (r.costMeasuredSessions > 0 && r.costEstimatedSessions > 0) {
    out.push(`    ${r.costMeasuredSessions} measured, ${r.costEstimatedSessions} estimated`)
  }
  if (r.costUnpricedSessions > 0) {
    out.push(`    ${r.costUnpricedSessions} with usage of a model that has no price (+ unpriced usage) — the cost is a floor`)
  }
  return out
}



async function runLs(json: boolean): Promise<number> {
  const w = await loadTaskWorld()
  if (w.book.tasks.length === 0) {
    console.log('No tasks yet. `agentop session batch --task "<name>" --attempt "<config>" …` starts one.')
    return 0
  }
  // Served like every other board reader: no hidden native identity (RE-QA r9, the CLI caller).
  const { scrubForHiddenNative } = await import('./task-web')
  const listed = await scrubForHiddenNative(buildTaskList({
    tasks: w.book.tasks, attempts: w.book.attempts, rows: w.rollupRows, metas: w.metas, costOf: w.costOf,
  }))
  if (json) {
    console.log(JSON.stringify(listed, null, 2))
    return 0
  }
  for (const l of listed) {
    console.log(`${l.task.status.padEnd(9)} ${l.task.title}`)
    console.log(`    ${l.attempts} attempt(s)`)
    for (const line of rollupLines(l.rollup)) console.log(line)
  }
  return 0
}

async function runShow(ref: string, json: boolean): Promise<number> {
  const w = await loadTaskWorld()
  const task = findTask(ref, w.book.tasks)
  if (!task) {
    console.error(`No task matches "${ref}". \`agentop task ls\` lists them.`)
    return 1
  }
  const { scrubForHiddenNative } = await import('./task-web')
  const detail = await scrubForHiddenNative(buildTaskDetail({
    task, attempts: w.book.attempts, rows: w.rollupRows, metas: w.metas, costOf: w.costOf,
  }))
  if (json) {
    console.log(JSON.stringify(detail, null, 2))
    return 0
  }
  console.log(`${detail.task.title}  [${detail.task.status}]`)
  if (detail.task.deliveredAt) console.log(`delivered ${detail.task.deliveredAt}`)
  console.log('')
  for (const v of detail.attempts) console.log(attemptBlock(v).join('\n'))
  // Said once, at the foot, because the numbers above invite exactly this conclusion and cannot
  // support it.
  console.log('These are cost, rounds and time. Whether the work is any good is not measured here.')
  return 0
}

/** One attempt, as lines. */
function attemptBlock(v: AttemptView): string[] {
  const cfg = v.config
    ? [v.config.harness, v.config.model, v.config.effort, v.config.method].filter(Boolean).join(' · ')
    : ''
  return [
    `  ${v.label}${cfg ? `  (${cfg})` : ''}  [${v.status}]`,
    ...rollupLines(v.rollup),
    '',
  ]
}

async function runMark(ref: string, to: TaskStatus, json: boolean): Promise<number> {
  // ENTREGA.GARANTIDA §2.3: the move is recorded against the principal this process PROVES (a session by its process
  // tree, else `unattributed`) — never the old implicit "you". The CLI gets the owner only through `--owner` on a
  // verb that needs it (`agentop flow approve`), never here.
  const { resolveCliPrincipal, realCliAuth } = await import('../delivery/cli-principal')
  const { actorOf } = await import('../delivery/principal')
  const who = await resolveCliPrincipal(process.env, false, { pieceKey: ref, move: `mark:${to}` }, await realCliAuth())
  const out = await markTask(ref, to, actorOf(who.principal), { guard: { principal: who.principal } })
  if (!out.ok && out.guard) {
    // ENTREGA.GARANTIDA S2a: the STORE's guard refused the move (nothing was written). Same sentence as REST and MCP; exit 2.
    console.error(json ? JSON.stringify({ ok: false, error: out.guard.code, sentence: out.guard.message, sentencePt: out.guard.messagePt, missing: out.guard.missing }, null, 2) : out.guard.message)
    return 2
  }
  if (!out.ok) {
    // `unknown_status` is new: the status vocabulary is an editable list now
    // (`@agentistics/core`'s `taskStatus.ts`), and `abandoned` in particular is no longer seeded by
    // default on a fresh board — only `todo`/`in_progress`/`blocked`/`done` are. Naming the reason
    // here beats the old blanket "no task matches", which was wrong for every non-`no_such_task`
    // failure and would have made this command's own new failure mode unreadable.
    if (out.message === 'criteria_open' || out.message === 'criteria_unverified') {
      // B.2 S1: the gate's own code and the open keys — `agentop task criteria <ref> list` shows them in full.
      const keys = out.openCriteria?.map(c => (c.subtaskId ? `${c.key} (${c.subtaskId})` : c.key)) ?? out.missing ?? []
      console.error(json ? JSON.stringify(out, null, 2) : `${out.message}: "${ref}" still has open acceptance criteria: ${keys.join(', ')}. \`agentop task criteria ${ref} list\` shows them.`)
      return 1
    }
    console.error(
      out.message === 'unknown_status'
        ? `"${to}" is not a status this board currently has. Create it first (Manage statuses in the web UI, or POST /api/tasks/statuses).`
        : `No task matches "${ref}". \`agentop task ls\` lists them.`,
    )
    return 1
  }
  if (json) {
    console.log(JSON.stringify(out, null, 2))
    return 0
  }
  if (to !== 'done') {
    console.log(`"${ref}" is now ${to}.`)
    return 0
  }
  console.log(`"${ref}" marked delivered.`)
  const e = out.evidence
  if (!e || e.empty) {
    // A delivery with no commit is still a delivery. Saying so beats an empty block that reads as
    // a failed read.
    console.log('No commits found in this window — the task stands on its own.')
    return 0
  }
  console.log(`${e.commits.length} commit(s) in the window`
    + (e.pullRequests.length > 0 ? `, PR ${e.pullRequests.map(n => `#${n}`).join(' ')}` : ''))
  return 0
}

async function runEdit(ref: string, repo: string, json: boolean): Promise<number> {
  // D7: there is no person path in the CLI — nothing secret separates the person's shell from an agent's — so the
  // CLI never writes a task's repository, whoever runs it. The value is still checked so a typo is reported first.
  const { normalizeTaskRepo } = await import('./task-repo')
  const r = normalizeTaskRepo(repo)
  if (!r.ok) { console.error(r.reason); return 1 }
  const { REPO_PERSON_ONLY } = await import('./task-repo-gate')
  if (json) console.log(JSON.stringify({ ok: false, error: 'repo_person_only', message: REPO_PERSON_ONLY }))
  else console.error(REPO_PERSON_ONLY)
  return 1
}

function printHelp(): void {
  console.log(`agentop task — the tasks your sessions are filed under.

  agentop task                 list every task with its rollup
  agentop task show <id|name>  one task, its attempts side by side
  agentop task deliver <ref>   mark it done, and attach the git evidence
  agentop task edit <ref> --repo …   refused: only the person sets a task's repository, from the task screen
  agentop task abandon <ref>   mark it given up on (no evidence attached)
  agentop task evidence add|ls|rm --subtask S …   the proof a piece needs before review (see: agentop task evidence help)
  agentop evidence capture <url> [--out f]            capture an API response in the shape api-capture evidence accepts
  agentop task subtask dismiss <task> <subtask> [--owner]   dismiss a PLACEHOLDER the guard sweep restored (task leader or owner; nothing else)
  agentop task refile [--apply]  file workers that were filed on a task alone on the piece they
                               reported on (dry run without --apply; safe to run again)
  agentop task stage <subtaskId> --prompt … --harness … --model … --effort … --account … [--cwd …]
                               the pre-dispatch: stage the session a subtask starts with (Na fila)

  --json  machine-readable output

A task is started by filing sessions under one:
  agentop session batch --task "landing page" --attempt "opus, prompt only" --session "claude: …"`)
}

/** FILIACAO.TOAST: the backfill of `task-worker-filing.ts`. Dry run unless `--apply`. */
async function runRefile(apply: boolean, json: boolean): Promise<number> {
  const { backfillWorkerFiling } = await import('./task-web')
  const out = await backfillWorkerFiling({ apply })
  if (json) { console.log(JSON.stringify(out, null, 2)); return 0 }
  const line = (f: { sessionId: string; subtaskId: string }) => `  ${f.sessionId} -> ${f.subtaskId}`
  console.log(apply ? `${out.filed.length} session(s) filed on the piece they reported on.` : `${out.planned.length} session(s) would be filed (dry run; add --apply).`)
  for (const f of apply ? out.filed : out.planned) console.log(line(f))
  for (const r of out.refused) console.log(`  refused ${r.sessionId} -> ${r.subtaskId}: ${r.reason}`)
  if (out.ambiguous.length) console.log(`${out.ambiguous.length} reported on more than one piece and were left alone:`)
  for (const a of out.ambiguous) console.log(`  ${a.sessionId}: ${a.subtaskIds.join(', ')}`)
  return 0
}

/**
 * `agentop task subtask dismiss <task> <subtask> [--owner] [--json]` — the placeholder-only door (B4). The principal is what this process
 * PROVES (a leader session by its process tree; `--owner` after the vault proof); the server door refuses anything that is not a placeholder.
 */
export async function runSubtaskDismiss(argv: string[], deps: { dismiss?: typeof import('./task-web').dismissPlaceholder; principal?: (owner: boolean, piece: string) => Promise<{ kind: string; [k: string]: unknown }> } = {}): Promise<number> {
  const json = argv.includes('--json')
  const pos = argv.filter(a => !a.startsWith('--'))
  if (pos.length < 2) { console.error('usage: agentop task subtask dismiss <task> <subtask> [--owner] [--json]'); return 2 }
  const subtaskId = pos[1]!
  const principal = deps.principal
    ? await deps.principal(argv.includes('--owner'), subtaskId)
    : (await (async () => {
      const { resolveCliPrincipal, realCliAuth } = await import('../delivery/cli-principal')
      return (await resolveCliPrincipal(process.env, argv.includes('--owner'), { pieceKey: subtaskId, move: 'subtask:dismiss' }, await realCliAuth())).principal
    })())
  const { dismissPlaceholder } = await import('./task-web')
  const out = await (deps.dismiss ?? dismissPlaceholder)(subtaskId, { principal: principal as never })
  if (json) console.log(JSON.stringify(out, null, 2))
  else console.log(out.ok ? `${subtaskId} dismissed.` : out.message)
  return out.ok ? 0 : 1
}

/**
 * B.2 S1 — `agentop task criteria <ref> [list|add|edit|met|fail|waive|reopen] [--subtask S] [--key K] [--text T]
 * [--verify kind[:ref]] [--req R-1,R-2] [--evidence id,id] [--reason R] [--owner] [--json]`. The same door as the MCP tool
 * and the HTTP route (`taskCriteria`); WHO asks is what this process PROVES (a session by its process tree; `--owner`
 * after the vault proof), never a flag naming a role.
 */
export async function runCriteria(argv: string[]): Promise<number> {
  const json = argv.includes('--json')
  const flag = (name: string): string | undefined => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : undefined }
  const valued = new Set(['--subtask', '--key', '--text', '--verify', '--req', '--evidence', '--reason'])
  const pos = argv.filter((a, i) => !a.startsWith('--') && !valued.has(argv[i - 1] ?? ''))
  const ref = pos[0]
  if (!ref) { console.error('usage: agentop task criteria <ref> [list|add|edit|met|fail|waive|reopen] [--subtask S] [--key K] [--text T] [--verify kind[:ref]] [--evidence id,id] [--reason R] [--json]'); return 2 }
  const action = pos[1] ?? 'list'
  const subtaskId = flag('subtask')
  const list = (v: string | undefined) => (v ? v.split(',').map(s => s.trim()).filter(Boolean) : undefined)
  const verify = flag('verify')
  const input = {
    action, ...(subtaskId ? { subtaskId } : {}), ...(flag('key') ? { key: flag('key') } : {}), ...(flag('text') ? { text: flag('text') } : {}),
    ...(verify ? { verify: { kind: verify.split(':')[0], ...(verify.includes(':') ? { ref: verify.slice(verify.indexOf(':') + 1) } : {}) } } : {}),
    ...(list(flag('req')) ? { reqKeys: list(flag('req')) } : {}), ...(list(flag('evidence')) ? { evidenceIds: list(flag('evidence')) } : {}),
    ...(flag('reason') ? { reason: flag('reason') } : {}),
  }
  const { resolveCliPrincipal, realCliAuth } = await import('../delivery/cli-principal')
  const { actorOf } = await import('../delivery/principal')
  const who = action === 'list'
    ? { principal: { kind: 'unattributed' as const } }
    : await resolveCliPrincipal(process.env, argv.includes('--owner'), { pieceKey: subtaskId ?? ref, move: `criteria:${action}` }, await realCliAuth())
  const { taskCriteria } = await import('./task-web')
  const out = await taskCriteria(ref, input, { principal: who.principal as never }, actorOf(who.principal as never))
  if (json) { (out.ok ? console.log : console.error)(JSON.stringify(out, null, 2)); return out.ok ? 0 : 1 }
  if (!out.ok) { console.error(`${out.error}: ${out.sentence}`); return 1 }
  console.log(out.line || `${out.piece}: no acceptance criteria.`)
  for (const c of out.criteria) console.log(`  ${c.key.padEnd(8)} ${c.state.padEnd(7)} ${(c.verify.kind + (c.verify.ref ? `:${c.verify.ref}` : '')).padEnd(14)} ${c.text}`)
  if (out.waiversToConfirm.length) {
    console.log('Renúncias para confirmar:')
    for (const w of out.waiversToConfirm) console.log(`  ${w.key}${w.subtaskId ? ` (${w.subtaskId})` : ''} · ${w.role} ${w.by}: ${w.reason}`)
  }
  return 0
}

export async function runTask(argv: string[]): Promise<number> {
  // HARNESS.AGENTISTICS-OCULTO (RE-QA r13): everything `agentop task …` prints passes the hidden-native scrub.
  return (await import('./task-web')).withHiddenNativeOutput(() => runTaskGuarded(argv))
}

async function runTaskGuarded(argv: string[]): Promise<number> {
  try { return await runTaskInner(argv) } catch (e) {
    const info = guardInfoOf(e)
    if (!info) throw e
    console.error(argv.includes('--json') ? JSON.stringify({ ok: false, error: info.code, sentence: info.message, sentencePt: info.messagePt }, null, 2) : `${info.code}: ${info.message}`)
    return 2
  }
}

async function runTaskInner(argv: string[]): Promise<number> {
  // FLUXO.ENTREGA-DSL P4: the pre-dispatch (staged session) of a subtask.
  // ENTREGA.GARANTIDA S1c: the evidence a piece needs before review (`add|ls|rm`).
  if (argv[0] === 'evidence') return (await import('../delivery/cli')).runDeliveryCli(['task-evidence', ...argv.slice(1)])
  if (argv[0] === 'stage') return (await import('../delivery/cli')).runDeliveryCli(['task-stage', ...argv.slice(1)])
  if (argv[0] === 'subtask' && argv[1] === 'dismiss') return await runSubtaskDismiss(argv.slice(2))
  if (argv[0] === 'refile') return await runRefile(argv.includes('--apply'), argv.includes('--json'))
  if (argv[0] === 'criteria') return await runCriteria(argv.slice(1))
  const cmd: TaskCommand = parseTaskArgs(argv)
  switch (cmd.kind) {
    case 'help': printHelp(); return 0
    case 'error': console.error(cmd.message); return 1
    case 'ls': return await runLs(cmd.json === true)
    case 'show': return await runShow(cmd.ref, cmd.json === true)
    case 'deliver': return await runMark(cmd.ref, 'done', cmd.json === true)
    case 'edit': return await runEdit(cmd.ref, cmd.repo, cmd.json === true)
    case 'abandon': return await runMark(cmd.ref, 'abandoned', cmd.json === true)
  }
}
