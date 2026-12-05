/**
 * upgrade-web.ts — `POST /api/upgrade`: the dashboard's own "update now".
 *
 * The modal has always printed `agentop upgrade` and left the person to find a terminal. The whole
 * point of this route is that they do not have to — and the whole reason it is its own module is
 * that running it correctly is NOT "spawn the command".
 *
 * **THE UPGRADE IS DETACHED** (its own session, no inherited handles) so it outlives the restart of
 * the server that started it. Which server it restarts, and how, is `server-restart-plan.ts`'s
 * decision: through the service manager whenever a unit is installed — never by killing a pid a
 * pattern matched, which is what took the fleet down on 2026-10-03
 * (docs/incidents/2026-10-03-restart-loop.md).
 *
 * That restart is also why there is no "and then tell the browser it worked": the process answering
 * would be killed mid-sentence. The route answers `started` and the PAGE watches `/api/version`
 * until the machine comes back on the new version — an honest poll rather than a promise made by
 * something about to be replaced.
 *
 * ONE AT A TIME. A second press while one runs is refused in words rather than starting a second
 * download over the same binary path.
 */

import { basename, dirname, join } from 'node:path'
import { spawn } from 'node:child_process'
import { mkdirSync, readFileSync } from 'node:fs'
import { streamCommand, type ChunkSink } from './cli-stream'
import { durableWrite } from './durable-file'
import { UPGRADE_LOG_LIMIT, boundedUpgradeLog, createUpgradeLogFilter, sanitizeUpgradeLog } from './upgrade-ui-log'
import { readJsonLimited } from './limits'
import { CAPS } from './exposure'
import { IN_CONTAINER } from './config'
import { getVersionInfo, CURRENT_VERSION } from './version'
import { upgradeFromUiDecision, UPGRADE_REFUSALS, type UpgradeRefusal } from './upgrade-gate'
import { writeAudit } from './audit'
import type { CliLang } from './cli-lang'
import { UPGRADE_ATTEMPT_ENV, UPGRADE_PROGRESS_FILE, reconcileUpgradeState, writeProgress } from './upgrade'
import { PAGE_ATTEMPT, isFailureKind, parseUpgradeProgress, progressForWire, reportIsStale, type UpgradeProgress } from './upgrade-progress'
import { withRestartPending } from './restart-pending'
import { readDiskVersion } from './restart-pending-io'

/** `getVersionInfo` told what the binary on disk adds: a pending restart makes the update real. */
export function versionWithRestart<T extends { current: string; latest: string; hasUpdate: boolean }>(info: T) {
  const bin = upgradeBinary(process.execPath)
  return withRestartPending(info, bin ? readDiskVersion(process.execPath) : null)
}

/**
 * The args of a child this binary runs on itself. For the updater: the plain restart when the new
 * binary is already installed. For the page's press (`run` in flight): the detached supervisor,
 * which runs that updater and keeps its log.
 */
export function upgradeArgs(restartOnly: boolean, run: { version: string; attempt: string } | null = running): string[] {
  if (run) return ['__upgrade-ui', run.version, restartOnly ? 'restart' : 'upgrade', run.attempt]
  return restartOnly ? ['restart', 'server'] : ['upgrade']
}

/** Set while a detached upgrade is in flight, so a second press is refused rather than racing. */
let running: { version: string; startedMs: number; attempt: string } | null = null

/** How long a start is believed before the flag is let go. The child is detached and its exit is
 *  not observable here; without a ceiling a failed upgrade would lock the button until a restart —
 *  and the restart is exactly what a SUCCESSFUL one causes. */
const RUN_TTL_MS = 10 * 60_000

/** A failed child (non-zero exit, a signal, or a spawn error) frees the flag at once, so "restart now"
 *  works right away; a successful one keeps it, because its restart is what ends this process. */
export function releaseOnFailure(child: { on(ev: string, cb: (...a: any[]) => void): unknown }, record: (reason: string) => void = () => {}): void {
  child.on('error', (err: Error) => { running = null; record(`could not start updater: ${err.message}`) })
  child.on('exit', (code: unknown, signal: unknown) => { if (code !== 0) { running = null; record(`updater stopped: ${signal ? `signal ${signal}` : `exit ${code}`}`) } })
}

/**
 * Serialises this process's read-then-writes of the progress record (reports, the supervisor's
 * failure, the start, the reconcile). It does not reach other processes, which is why Close writes
 * its own file. When nothing holds the lock, `fn` runs synchronously.
 */
let held: Promise<void> | null = null
async function withRecordLock<T>(fn: () => T | Promise<T>): Promise<T> {
  while (held) await held
  let release!: () => void
  held = new Promise<void>(r => { release = r })
  try { return await fn() } finally { held = null; release() }
}

/** Keeps what a signal or a spawn error says within the record's cap, whatever was printed first. */
function withCause(said: string, cause: string): string {
  return said ? `${said.slice(-450)} — ${cause}` : cause
}

/**
 * Do not overwrite a more specific failure the child already recorded during this attempt. A `cause`
 * (the signal that ended it) is added to that failure rather than lost.
 */
export function recordChildFailure(version: string, started: number, reason: string, attempt = String(started), cause?: string): Promise<void> {
  return withRecordLock(() => {
    const previous = readRecord()
    if (previous?.stage === 'failed' && previous.at >= started) {
      if (!cause || previous.reason?.includes(cause)) return
      const { at: _at, ...rest } = previous
      writeProgress({ ...rest, reason: withCause(previous.reason ?? '', cause) })
      return
    }
    writeProgress({ stage: 'failed', version, reason, attempt })
  })
}

function readRecord() {
  try { return parseUpgradeProgress(readFileSync(UPGRADE_PROGRESS_FILE, 'utf8')) } catch { return null }
}

/** The supervisor: keeps the updater's redacted log even while the web server restarts.
 *  `command` is for tests; the page always runs this binary's own upgrade or restart. */
export async function runUpgradeUi(
  version: string,
  restartOnly: boolean,
  attempt = 'page',
  command: string[] = [process.execPath, ...upgradeArgs(restartOnly, null)],
): Promise<number> {
  const started = Date.now()
  const fail = (reason: string, cause?: string) => recordChildFailure(version, started, reason, attempt, cause)
  // The last things the child said: the only account of an exit that wrote no record of its own
  // (a failed restart, a refused checkout).
  const said: string[] = []
  const hear = (text: string) => {
    const line = text.replace(/\x1b\[[0-9;]*m/g, '').trim()
    if (line) { said.push(line); if (said.length > 3) said.shift() }
  }
  // Named under the progress record: the backup's exclusion rule for it covers the log too.
  const file = join(dirname(UPGRADE_PROGRESS_FILE), 'upgrade-progress.json.log')
  let log = ''
  try { mkdirSync(dirname(file), { recursive: true }); log = readFileSync(file, 'utf8').slice(-UPGRADE_LOG_LIMIT) } catch { /* new log */ }
  // One write at a time, always of the newest text: lines arriving meanwhile share the next one.
  let dirty = false
  let writing: Promise<void> | null = null
  const flush = async () => {
    while (dirty) {
      dirty = false
      try { await durableWrite(file, log, 0o600) } catch { /* progress remains authoritative */ }
    }
    writing = null
  }
  const append = (line: string) => {
    log = boundedUpgradeLog(log, sanitizeUpgradeLog(line))
    dirty = true
    writing ??= flush()
  }
  const sink = (): ChunkSink => {
    const filter = createUpgradeLogFilter()
    const decoder = new TextDecoder()
    let pending = '', dropped = false
    const keep = (text: string) => { hear(text); append(text) }
    const take = (chunk: string) => {
      for (const part of chunk.split(/(?<=\n)/)) {
        if (!dropped) pending += part
        if (pending.length > UPGRADE_LOG_LIMIT) { filter(pending); pending = ''; dropped = true }
        if (part.endsWith('\n')) { if (dropped) append('[oversized line omitted]\n'); else keep(filter(pending)); pending = ''; dropped = false }
      }
    }
    return {
      write: chunk => take(typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true })),
      flush: () => {
        take(decoder.decode())
        if (dropped) append('[oversized line omitted]\n'); else if (pending) keep(filter(pending))
        pending = ''; dropped = false
      },
    }
  }
  append(`\n=== UI update ${version} ===\n`)
  let signal: string | null = null
  const code = await streamCommand(command, {
    // The updater restarts the server: it gets this process's environment, not the pane defaults.
    env: { NO_COLOR: process.env.NO_COLOR, BUILDKIT_PROGRESS: process.env.BUILDKIT_PROGRESS, [UPGRADE_ATTEMPT_ENV]: attempt },
    sink,
    onSignal: s => { signal = s },
    onSpawnError: message => {
      const reason = `could not start updater: ${message}`
      append(`${reason}\n`); void fail(withCause(said.join(' '), reason), reason)
    },
  })
  // A signal is always part of the reason: what was printed before it does not say why it stopped.
  const killed = signal ? `updater stopped: signal ${signal}` : undefined
  if (code !== 0) await fail(killed ? withCause(said.join(' '), killed) : said.join(' ') || `updater stopped: exit ${code}`, killed)
  await writing
  return code === 0 ? 0 : 1
}

async function readBody<T>(req: Request): Promise<T | null> {
  const r = await readJsonLimited<T>(req, 4096).catch(() => null)
  return r?.ok && r.value && typeof r.value === 'object' ? r.value : null
}

/** What the PAGE saw fail (the POST, or the wait), kept so a reload still shows it. */
async function handleReport(req: Request): Promise<Response> {
  const body = await readBody<{ kind?: unknown; version?: unknown; message?: unknown; attempt?: unknown }>(req)
  // The page's own attempt id, so Close still covers a record written after the click.
  const attempt = pageAttempt(body?.attempt) ?? 'page'
  const version = typeof body?.version === 'string' && /^v?\d+(\.\d+){1,3}[\w.+-]{0,20}$/.test(body.version) ? body.version : ''
  if (!isFailureKind(body?.kind)) return json({ ok: false }, 400)
  // While an attempt runs only ITS OWN wait may speak (a "busy" refusal or an older page's late
  // report must not replace what it is saying); and nothing older than the stored record is written.
  const kind = body.kind
  const reason = typeof body.message === 'string' && body.message ? body.message : undefined
  return withRecordLock(() => {
    const otherInFlight = inFlight(Date.now()) && (kind !== 'wait' || attempt !== running?.attempt)
    if (otherInFlight || reportIsStale(readRecord()?.attempt, attempt)) return json({ ok: false, ignored: true }, 409)
    const record = writeProgress({ stage: 'failed', version, kind, reason, attempt })
    return json({ ok: true, ...record })
  })
}

/** Which failure was closed. Named under the progress record, so the backup's rule for it covers this too. */
const DISMISSED_FILE = `${UPGRADE_PROGRESS_FILE}.dismissed`

function isDismissed(p: UpgradeProgress): boolean {
  try {
    const d = JSON.parse(readFileSync(DISMISSED_FILE, 'utf8')) as { failureId?: unknown; attempt?: unknown; at?: unknown } | null
    return p.stage === 'failed' && !!d && (p.failureId ? d.failureId === p.failureId : typeof p.attempt === 'string' && d.attempt === p.attempt && d.at === p.at)
  } catch { return false }
}

/**
 * "Close": that failure never reopens the overlay again, in any browser. The record is NEVER
 * rewritten here: other processes (the detached updater, `agentop upgrade`) write it with no lock
 * shared with this one, so a rewrite could erase a newer failure.
 */
async function handleDismiss(req: Request): Promise<Response> {
  const body = await readBody<{ failureId?: unknown; attempt?: unknown; at?: unknown }>(req)
  const record = readRecord()
  if (record?.stage !== 'failed') return json({ ok: false, ignored: true })
  const marker = record.failureId
    ? (body?.failureId === record.failureId ? { failureId: body.failureId } : null)
    : (typeof body?.attempt === 'string' && body.attempt === record.attempt && body.at === record.at ? { attempt: body.attempt, at: body.at } : null)
  if (!marker) return json({ ok: false, ignored: true })
  try { await durableWrite(DISMISSED_FILE, JSON.stringify(marker), 0o600) } catch { return json({ ok: false }) }
  return json({ ok: true })
}

/** Test hook: whether a start is currently believed in flight. */
export function upgradeInFlight(): boolean { return inFlight(Date.now()) }
export function markUpgradeRunningForTest(attempt = String(Date.now())): void { running = { version: 'x', startedMs: Date.now(), attempt } }

function pageAttempt(value: unknown): string | null {
  return typeof value === 'string' && PAGE_ATTEMPT.test(value) ? value : null
}

function inFlight(now: number): boolean {
  if (!running) return false
  if (now - running.startedMs > RUN_TTL_MS) { running = null; return false }
  return true
}

/**
 * The binary to run, or `null` when this process is not one.
 *
 * A compiled `agentop` has itself as `execPath`, which is the exact binary the user is running and
 * the one `upgrade.ts` replaces. Under `bun server/index.ts` the `execPath` is bun — that is a
 * development checkout, where an upgrade means `git pull`, so the button is absent rather than
 * running something that would replace a binary nobody is using.
 */
export function upgradeBinary(execPath: string): string | null {
  return basename(execPath).startsWith('agentop') ? execPath : null
}

/**
 * What `GET /api/version` says about pressing "install now" HERE: `null` when it would work, else
 * the refusal code. The same gate and the same binary check the route applies (minus `busy`, which
 * is a moment and not a property of the machine), so a surface can hide itself where the route
 * would only refuse.
 */
export function upgradableHint(info: { hasUpdate: boolean; latest: string } | null): UpgradeRefusal | null {
  const d = upgradeFromUiDecision({
    capable: CAPS.localShell, container: IN_CONTAINER,
    hasUpdate: info?.hasUpdate === true, latest: info?.latest ?? null,
  })
  if (!d.ok) return d.reason
  return upgradeBinary(process.execPath) ? null : 'not-a-binary'
}

/** The sentence for a press on a version this server already runs. */
export function alreadyCurrentMessage(version: string, lang: CliLang): string {
  return lang === 'pt' ? `Já está atualizado (v${version}).` : `Already up to date (v${version}).`
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function refuse(reason: UpgradeRefusal, lang: CliLang, ip: string): Response {
  void writeAudit({ action: 'upgrade.denied', ip, meta: { reason } })
  return json({ ok: false, reason, message: UPGRADE_REFUSALS[reason][lang === 'pt' ? 'pt' : 'en'] }, 409)
}

export async function handleUpgradeRoute(
  req: Request,
  url: URL,
  lang: CliLang,
  ip: string,
): Promise<Response | null> {
  // What the detached upgrade has said about itself so far (`upgrade-progress.ts`). Read-only, and
  // under the same `/api/upgrade` capability entry as the POST. `progress: null` is "nothing is
  // running" — the page then relies on `/api/version` alone, which is always the final word.
  if (url.pathname === '/api/upgrade/status' && req.method === 'GET') {
    let raw: string | null = null
    try { raw = readFileSync(UPGRADE_PROGRESS_FILE, 'utf8') } catch { /* no upgrade has run */ }
    // The server answering this IS running `CURRENT_VERSION`: a failure recorded for that very version
    // is stale, so it is dropped here rather than shown (and rewritten, so the next reader agrees).
    await withRecordLock(() => reconcileUpgradeState(CURRENT_VERSION))
    const p = progressForWire(parseUpgradeProgress(raw), Date.now(), CURRENT_VERSION)
    return json({ progress: p && isDismissed(p) ? { ...p, dismissed: true } : p })
  }
  if (url.pathname === '/api/upgrade/report' && req.method === 'POST') return handleReport(req)
  if (url.pathname === '/api/upgrade/dismiss' && req.method === 'POST') return handleDismiss(req)
  if (url.pathname !== '/api/upgrade' || req.method !== 'POST') return null

  // FORCE. `getVersionInfo` caches for hours, and somebody pressing this button is acting on an
  // update they are looking at RIGHT NOW — a cached "you are up to date" refuses the press with a
  // sentence that contradicts the modal above it. Measured: a machine on 2.31.0 with 2.32.0
  // published answered `up-to-date` from a cache minted before the release existed. It is one
  // round trip per press, on a press, which is exactly what `agentop upgrade` already does for the
  // same reason (`force live GitHub release check during manual upgrade`).
  const rawInfo = await getVersionInfo({ force: true }).catch(() => null)
  // The new binary may already be on disk under an old process: then there is nothing to download,
  // only a restart (the 2026-10-09 "spins forever" case).
  const info = rawInfo ? versionWithRestart(rawInfo) : null
  const restartOnly = info?.restartNeeded === true
  const decision = upgradeFromUiDecision({
    capable: CAPS.localShell,
    container: IN_CONTAINER,
    hasUpdate: info?.hasUpdate === true,
    latest: info?.latest ?? null,
  })
  // ALREADY ON IT: a stale popup (a page still running an older bundle) offers the version this
  // server already runs. Spawning the upgrade there restarted the server for nothing — twice on
  // 2026-10-04, taking the app and the phone offline. Answer it, start nothing; the page reloads.
  if (!decision.ok && decision.reason === 'up-to-date' && info?.current) {
    return json({ ok: true, alreadyCurrent: true, version: info.current, message: alreadyCurrentMessage(info.current, lang) })
  }
  if (!decision.ok) return refuse(decision.reason, lang, ip)

  const bin = upgradeBinary(process.execPath)
  // Not a compiled binary: a development checkout upgrades with `git pull`, and spawning
  // `bun upgrade` here would upgrade BUN. It gets its OWN sentence — reusing `no-capability` would
  // tell somebody their exposure profile is locked down when it is not.
  if (!bin) return refuse('not-a-binary', lang, ip)

  const now = Date.now()
  if (inFlight(now)) return refuse('busy', lang, ip)
  // The page's id when it sent one, so every record of this run is ordered on the page's clock.
  const attempt = pageAttempt(url.searchParams.get('attempt')) ?? String(now)
  running = { version: decision.version, startedMs: now, attempt }
  await withRecordLock(() => writeProgress({ stage: 'checking', version: decision.version, attempt }))

  try {
    // DETACHED — see this module's header. `setsid` is not enough on its own: the handles must go
    // too, or the child holds this server's stdio open across its own restart.
    const child = spawn(bin, upgradeArgs(restartOnly), { detached: true, stdio: 'ignore' })
    child.unref()
    releaseOnFailure(child, reason => void recordChildFailure(decision.version, now, reason, attempt))
  } catch (err) {
    running = null
    await recordChildFailure(decision.version, now, `could not start updater: ${err instanceof Error ? err.message : String(err)}`, attempt)
    return json({ ok: false, reason: 'spawn-failed', message: lang === 'pt' ? 'Não foi possível iniciar o atualizador. Tente novamente.' : 'The updater could not be started. Try again.' }, 500)
  }

  void writeAudit({ action: 'upgrade.started', ip, targetId: decision.version })
  // `started`, never `done`: the process that would say "done" is the one this upgrade restarts.
  return json({ ok: true, started: true, version: decision.version, ...(restartOnly ? { restartOnly: true } : {}) })
}
