/**
 * DOCKER.AMBIENTES slice 0b — end ONE Docker environment (SPEC r4 §6): the containers, volumes and run files the ledger
 * says agentop created for this session, and nothing else.
 *
 * Order: claim (`limpando`, no new command is admitted) → everything proven ours → dead launchers' containers killed →
 * `scratch` copied and the copy verified from disk → containers → volumes → run files → a last look. A gate that fails
 * before anything was touched gives the state back and says why; a failure after that leaves `limpando`, and the next
 * sweep resumes from the top (what is already gone counts as gone). There is no prune anywhere, an image is never
 * removed, and `saida/<sid>` (what the user asked to keep) is not ours to delete.
 *
 * Asynchronous throughout: it also runs inside the server, which must keep answering.
 */
import { spawn } from 'node:child_process'
import { closeSync, createReadStream, mkdirSync, openSync, readdirSync, readFileSync, rmdirSync, statSync, writeFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { ENV_IMAGES } from '@agentistics/core'
import { confined, ownIdentity, processVerdict, removeConfined, type CleanupLog } from '../env-lifecycle/store'
import { argvRefusal, buildCreateArgv, type ContainerPlan } from './docker-argv'
import { clientEnv, dockerBin, DockerRefusal, parseJson, type DockerResult } from './docker-cli'
import { dropCtx, labelsFor, launcherAlive, makeCtx, nodeModulesPath, workspaceSlots, worktreeOf, type Ctx } from './docker-run'
import { containerProblems, imageProblems } from './inspect-check'
import { dockerDir, isSid, ledgerExists, newAttemptId, readLedger, reservationHeld, settleReservations, withLedger, type SessionEntry, type VolumeRecord } from './ledger'
import { readMarkerPlan, VOLUME_MARKER } from './plans'
import { afterCreate, containerOurs, markerMatches } from './volume-identity'
import { volumeSizes } from './disk-watch'
import { copyProblem, parseManifest, tarDigests } from './tar-verify'

/** The per-machine download cache shares the ledger under this id and outlives every session. */
const MACHINE_SID = '_machine'
export const SNAPSHOT_MAX_BYTES = 1024 ** 3
export const SNAPSHOT_KEEP_MS = 14 * 86_400_000
const GONE = /no such (volume|container|object)/i

/** `docker()` without blocking the event loop (the server cleans with it), behind the same argv refusal. `toFile` receives stdout as bytes. */
function dockerAsync(argv: readonly string[], opts: { env?: Record<string, string | undefined>; timeoutMs?: number; toFile?: string } = {}): Promise<DockerResult> {
  const refusal = argvRefusal(argv)
  if (refusal) return Promise.reject(new DockerRefusal(refusal))
  const env = opts.env ?? process.env
  return new Promise(resolve => {
    const fd = opts.toFile ? openSync(opts.toFile, 'wx', 0o600) : null
    const out: Buffer[] = [], err: Buffer[] = []
    let over: ReturnType<typeof setTimeout> | undefined
    const end = (code: number, extra = '') => { clearTimeout(over); if (fd !== null) try { closeSync(fd) } catch { /* closed */ }; resolve({ code, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8') + extra }) }
    const p = spawn(dockerBin(env), [...argv], { env: clientEnv(env), stdio: ['ignore', fd ?? 'pipe', 'pipe'] })
    p.stdout?.on('data', (b: Buffer) => out.push(b))
    p.stderr?.on('data', (b: Buffer) => err.push(b))
    over = setTimeout(() => { p.kill('SIGKILL'); err.push(Buffer.from('docker did not answer in time')) }, opts.timeoutMs ?? 60_000)
    p.once('error', e => end(127, String(e.message)))
    p.once('close', code => end(code ?? 1))
  })
}

export interface Refusal { code: string; detail: string }
export interface DockerCleanInput {
  dataDir: string
  sid: string
  env: Record<string, string | undefined>
  log: CleanupLog
  /**
   * The worktree git confirmed for this environment. Only under it are the empty `node_modules` folders agentop made
   * removed; absent (the main checkout, a folder nobody could verify), no folder of the project is touched.
   */
  root?: string
  now?: number
  snapshotMaxBytes?: number
}

export const snapshotsDir = (dataDir: string) => join(dockerDir(dataDir), 'snapshots')
export const dockerEntry = (dataDir: string, sid: string): SessionEntry | undefined => ledgerExists(dataDir) ? readLedger(dataDir).sessions[sid] : undefined
export const dockerEntries = (dataDir: string): [string, SessionEntry][] => ledgerExists(dataDir) ? Object.entries(readLedger(dataDir).sessions).filter(([sid]) => sid !== MACHINE_SID) : []

/** What the ledger alone says stands in the way. PURE apart from asking whether a pid lives. */
export function ledgerRefusals(e: SessionEntry): Refusal[] {
  const out: Refusal[] = []
  if (e.state === 'limpando' && e.cleaner && processVerdict(e.cleaner) !== 'dead' && e.cleaner.pid !== process.pid) out.push({ code: 'limpeza_em_andamento', detail: 'another process is cleaning it' })
  if (e.state === 'preparando' && e.owner && processVerdict(e.owner) !== 'dead' && e.owner.pid !== process.pid) out.push({ code: 'execucao_em_andamento', detail: 'its volumes are being created' })
  if (Object.values(e.execs).some(launcherAlive)) out.push({ code: 'execucao_em_andamento', detail: 'a command is running in it' })
  if (reservationHeld(e)) out.push(e.reservedBy ? { code: 'execucao_em_andamento', detail: 'an install is in flight' }
    : { code: 'reserva_sem_dono', detail: 'an install of an older version reserved space and nothing says whether it ended; the next `agentop env install` of this session settles it' })
  // A throwaway goes whatever the user did meanwhile: `rmdir` below never takes a folder with something in it.
  if (!e.perRun) for (const p of e.mountpoints ?? []) {
    try { if (readdirSync(p).length) out.push({ code: 'nm_host_nao_vazio', detail: `${p} has files on the host` }) } catch (x) { if ((x as NodeJS.ErrnoException).code !== 'ENOENT') out.push({ code: 'nm_host_nao_vazio', detail: `${p} could not be read` }) }
  }
  // Only init and install containers may have written node_modules; anything else means it may hold work.
  const bad = e.containers.find(c => c.nmWritable && c.kind !== 'init' && !c.kind.startsWith('install-'))
  if (bad) out.push({ code: 'nm_contaminado', detail: `a ${bad.kind} container could write node_modules` })
  return out
}

/** A command ran in it, so `scratch` may hold something that exists nowhere else. */
const everUsed = (e: SessionEntry) => e.containers.some(c => c.kind !== 'init' && c.kind !== 'read')

interface Seen { containers: { id: string; running: boolean }[]; volumes: { rec: VolumeRecord; bytes?: number }[]; gone: number }

async function look(c: Ctx, sid: string, e: SessionEntry): Promise<Seen | Refusal> {
  const ps = await dockerAsync(['ps', '-a', '--no-trunc', '--filter', `label=agentistics.install=${c.inst}`, '--filter', `label=agentistics.session=${sid}`, '--format', '{{.ID}}\t{{.State}}\t{{.Label "agentistics.attempt"}}'], { env: c.env })
  if (ps.code !== 0) return { code: 'docker_inacessivel', detail: ps.stderr.trim().slice(0, 160) || 'docker did not answer' }
  const containers: Seen['containers'] = []
  for (const line of ps.stdout.split('\n').filter(Boolean)) {
    const [id, state, attempt] = line.split('\t')
    const rec = e.containers.find(x => x.attemptId === attempt)
    if (!id || !rec || (rec.id && rec.id !== id && !id.startsWith(rec.id))) return { code: 'orfao_sem_registro', detail: `container ${id?.slice(0, 12)} carries our label and no record of ours` }
    containers.push({ id, running: state !== 'exited' && state !== 'created' && state !== 'dead' })
  }
  const df = volumeSizes((await dockerAsync(['system', 'df', '-v', '--format', '{{json .}}'], { env: c.env, timeoutMs: 60_000 })).stdout)
  const volumes: Seen['volumes'] = []
  let gone = 0
  for (const rec of e.volumes) {
    const st = await volumeState(c, sid, rec)
    if (st === 'gone') { gone++; continue }
    if (st !== 'ours') return st
    volumes.push({ rec, ...(df.has(rec.name) ? { bytes: df.get(rec.name) } : {}) })
  }
  return { containers, volumes, gone }
}

async function volumeState(c: Ctx, sid: string, rec: VolumeRecord): Promise<'ours' | 'gone' | Refusal> {
  const r = await dockerAsync(['volume', 'inspect', rec.name], { env: c.env })
  if (r.code !== 0) return GONE.test(r.stderr) ? 'gone' : { code: 'docker_inacessivel', detail: r.stderr.trim().slice(0, 160) || `could not inspect ${rec.name}` }
  const v = afterCreate(parseJson<any[]>(r.stdout)?.[0] ?? null, { name: rec.name, attemptId: rec.attemptId, labels: labelsFor(c, sid, rec.kind, rec.attemptId), createdAfter: rec.createdAfter })
  return v.ok ? 'ours' : { code: v.code, detail: `${rec.name}: ${v.detail}` }
}

/** Remove the container of ONE attempt: `ref` finds it, the labels prove it, and the id the daemon reports is what goes. */
async function removeProven(c: Ctx, ref: string, labels: Record<string, string>): Promise<void> {
  const ins = await dockerAsync(['inspect', ref], { env: c.env })
  if (ins.code !== 0 && GONE.test(ins.stderr)) return
  const ours = containerOurs(parseJson<any[]>(ins.stdout)?.[0] ?? null, labels)
  if (!ours.ok) return c.log(`kept container ${ref}: it is not proven ours (${ours.detail})`)
  await dockerAsync(['rm', '-f', ours.id], { env: c.env })
}

/** One short container, read-only: intent in the ledger → create → inspect against the plan → start. */
async function helper(c: Ctx, sid: string, make: (name: string, labels: Record<string, string>) => ContainerPlan, toFile?: string): Promise<{ code: number; stdout: string; stderr: string }> {
  const attempt = newAttemptId()
  const plan = make(`${c.prefix}-${c.inst8}-${sid}-read-${randomBytes(3).toString('hex')}`, labelsFor(c, sid, 'read', attempt))
  withLedger(c.dataDir, l => { l.sessions[sid]?.containers.push({ attemptId: attempt, name: plan.name, kind: 'read', nmWritable: false, at: new Date().toISOString() }) })
  const made = await dockerAsync(buildCreateArgv(plan), { env: c.env })
  const id = made.stdout.trim().split('\n').pop()?.trim() ?? ''
  if (made.code !== 0 || !/^[0-9a-f]{12,64}$/.test(id)) { await removeProven(c, plan.name, plan.labels); return { code: 1, stdout: '', stderr: made.stderr || 'docker create returned no id' } }
  withLedger(c.dataDir, l => { const x = l.sessions[sid]?.containers.find(k => k.attemptId === attempt); if (x) x.id = id })
  try {
    const seen = parseJson<any[]>((await dockerAsync(['inspect', id], { env: c.env })).stdout)?.[0] ?? null
    const ours = containerOurs(seen, plan.labels)
    const problems = [...(ours.ok ? [] : [ours.detail]), ...containerProblems(seen, plan)]
    if (problems.length) return { code: 1, stdout: '', stderr: problems.join('; ') }
    return await dockerAsync(['start', '-a', id], { env: c.env, timeoutMs: (plan.ttlSec + 30) * 1000, ...(toFile ? { toFile } : {}) })
  } finally { await removeProven(c, id, plan.labels) }
}

const markerPlan = (c: Ctx, volume: string) => (name: string, labels: Record<string, string>) =>
  readMarkerPlan({ name, labels, image: c.image.ref, volume, envFile: c.scratchEnvFile, optDir: c.optDir, memoryBytes: 256 * 1024 * 1024 })
/** As the session's own user: root without capabilities cannot read what that user closed to others. */
const copyPlan = (c: Ctx, volume: string, script: string) => (name: string, labels: Record<string, string>): ContainerPlan =>
  ({ ...markerPlan(c, volume)(name, labels), user: { uid: c.uid, gid: c.gid }, ttlSec: 900, argv: ['sh', '-c', script] })

const MARKER = VOLUME_MARKER.replace('/v/', './')
export const LIST_SCRIPT = `cd /v && find . -type f ! -path ${MARKER} -print0 | xargs -0 -r sha256sum -z --`
export const TAR_SCRIPT = `cd /v && exec tar --exclude=${MARKER} -cf - .`

async function snapshot(c: Ctx, sid: string, volume: string, rel: string, now: number): Promise<{ files: number; bytes: number } | string> {
  const dir = confined(c.dataDir, rel)
  if (!dir) return 'the copies folder is or crosses a symbolic link'
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const list = join(dir, 'files.sha256'), tar = join(dir, 'scratch.tar')
  const a = await helper(c, sid, copyPlan(c, volume, LIST_SCRIPT), list)
  if (a.code !== 0) return `listing the files failed: ${a.stderr.trim().slice(0, 160)}`
  const b = await helper(c, sid, copyPlan(c, volume, TAR_SCRIPT), tar)
  if (b.code !== 0) return `archiving failed: ${b.stderr.trim().slice(0, 160)}`
  try {
    const manifest = parseManifest(readFileSync(list))
    const got = await tarDigests(createReadStream(tar, { highWaterMark: 1 << 20 }))
    const why = copyProblem(manifest, got.files)
    if (why) return why
    // Written last: a directory without it is an unfinished copy.
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ version: 1, sid, volume, createdAt: new Date(now).toISOString(), files: manifest.size, bytes: got.bytes, sha256: got.sha256 }), { mode: 0o600 })
    return { files: manifest.size, bytes: got.bytes }
  } catch (e) { return String((e as Error).message) }
}

/** A catalogue image already here, else the first one by its digest. Null = none could be had. */
async function readerImage(c: Ctx): Promise<string | null> {
  const ok = async (i: typeof ENV_IMAGES[number]) => imageProblems(parseJson<any[]>((await dockerAsync(['image', 'inspect', i.ref], { env: c.env })).stdout)?.[0] ?? null, i).length === 0
  for (const i of ENV_IMAGES) if (await ok(i)) { c.image = i; return null }
  const first = ENV_IMAGES[0]!
  await dockerAsync(['pull', first.ref], { env: c.env, timeoutMs: 600_000 })
  if (await ok(first)) { c.image = first; return null }
  return `no catalogue image is here to read the volumes with, and ${first.key} could not be pulled`
}

let turn: Promise<unknown> = Promise.resolve()
/**
 * Returns true when nothing of the environment is left (or there was nothing). Everything it did or refused is in
 * `log`. One at a time in this process: each copy reads a whole volume.
 */
export function cleanDockerSession(i: DockerCleanInput): Promise<boolean> {
  const r = turn.then(() => clean(i))
  turn = r.catch(() => {})
  return r
}

async function clean(i: DockerCleanInput): Promise<boolean> {
  const { dataDir, sid, log } = i
  const now = i.now ?? Date.now()
  const skipAll = (why: string) => { for (const s of ['snapshot', 'processes', 'containers', 'volumes', 'network'] as const) log.step(s, { state: 'skipped', detail: why }) }
  if (sid === MACHINE_SID || !isSid(sid)) { log.refuse('sessao_invalida', 'not a session environment'); return false }
  const found = dockerEntry(dataDir, sid)
  if (!found || found.state === 'removido') { skipAll('it has no Docker environment'); return true }

  // Everything of ours it will write to is checked first: a link in the way refuses before the ledger or Docker is touched.
  const said: string[] = []
  let c: Ctx
  try { c = makeCtx(dataDir, i.env, ENV_IMAGES[0]!, line => said.push(line)) } catch (x) { log.refuse('pasta_insegura', String((x as Error).message).slice(0, 200)); return false }
  try { return await cleanClaimed(i, c, now, said, skipAll) } finally { dropCtx(c) }
}

async function cleanClaimed(i: DockerCleanInput, c: Ctx, now: number, said: string[], skipAll: (why: string) => void): Promise<boolean> {
  const { dataDir, sid, log } = i
  // Claim: decided and written under the ledger's lock, so a command being admitted at the same moment sees `limpando`.
  const claim = withLedger(dataDir, l => {
    const e = l.sessions[sid]
    if (!e || e.state === 'removido') return null
    const refusals = ledgerRefusals(e)
    if (refusals.length) return { refusals }
    const before = e.state
    e.state = 'limpando'; e.cleaner = ownIdentity()
    return { before, entry: JSON.parse(JSON.stringify(e)) as SessionEntry }
  })
  if (!claim) { skipAll('it has no Docker environment'); return true }
  if ('refusals' in claim) { for (const r of claim.refusals!) log.refuse(r.code, r.detail); return false }
  const e = claim.entry!
  const giveBack = (r: Refusal) => {
    log.refuse(r.code, [r.detail, ...said].join('; ').slice(0, 400))
    withLedger(dataDir, l => { const x = l.sessions[sid]; if (x) { x.state = claim.before!; delete x.cleaner } })
    return false
  }
  {
    const seen = await look(c, sid, e)
    if ('code' in seen) return giveBack(seen)
    const used = everUsed(e)
    const scratch = seen.volumes.find(v => v.rec.kind === 'scratch')
    const copy = !e.perRun && used && scratch
    if (copy) {
      const max = i.snapshotMaxBytes ?? SNAPSHOT_MAX_BYTES
      if (scratch.bytes === undefined) return giveBack({ code: 'tamanho_desconhecido', detail: `Docker did not say how big ${scratch.rec.name} is` })
      if (scratch.bytes > max) return giveBack({ code: 'descartavel_grande', detail: `${scratch.rec.name} holds ${(scratch.bytes / 1024 ** 3).toFixed(1)} GB, over the ${(max / 1024 ** 3).toFixed(1)} GB a copy may take` })
    }
    if (seen.volumes.length && used) {
      const none = await readerImage(c)
      if (none) return giveBack({ code: 'sem_imagem', detail: none })
      for (const v of seen.volumes) {
        const r = await helper(c, sid, markerPlan(c, v.rec.name))
        const m = markerMatches(r.code === 0 ? r.stdout.trim() : null, v.rec.attemptId, v.rec.nonce)
        if (!m.ok) return giveBack({ code: m.code, detail: `${v.rec.name}: ${m.detail}` })
      }
    }

    // ── From here on things change. Its launchers are dead (claimed above), so a container still running is a leftover.
    const running = seen.containers.filter(x => x.running)
    log.step('processes', { state: 'running' })
    for (const x of running) await dockerAsync(['kill', x.id], { env: c.env })
    log.step('processes', { state: 'done', count: running.length })
    if (copy) {
      log.step('snapshot', { state: 'running' })
      const rel = `docker/snapshots/${sid}/${log.record.id}`
      const s = await snapshot(c, sid, scratch.rec.name, rel, now)
      if (typeof s === 'string') { await removeConfined(dataDir, rel).catch(() => {}); log.step('snapshot', { state: 'failed', detail: [s, ...said].join('; ').slice(0, 400) }); return false }
      log.snapshot({ path: join(dataDir, rel), files: s.files, bytes: s.bytes, verified: true })
      log.step('snapshot', { state: 'done', count: s.files, bytes: s.bytes })
    } else log.step('snapshot', { state: 'skipped', detail: e.perRun ? 'a throwaway keeps nothing' : 'nothing ever ran in it' })

    log.step('containers', { state: 'running' })
    let failed = ''
    for (const x of seen.containers) {
      const r = await dockerAsync(['rm', '-f', x.id], { env: c.env })
      if (r.code !== 0 && !GONE.test(r.stderr) && !/already in progress/i.test(r.stderr)) failed ||= r.stderr.trim().slice(0, 160) || 'docker rm failed'
    }
    log.step('containers', failed ? { state: 'failed', detail: failed } : { state: 'done', count: seen.containers.length })
    if (failed) return false

    log.step('volumes', { state: 'running' })
    let removed = 0, bytes = 0, sized = true
    // node_modules first: `scratch` is the one that may matter, and it goes last.
    for (const v of [...seen.volumes].sort((a, b) => Number(a.rec.kind === 'scratch') - Number(b.rec.kind === 'scratch'))) {
      const users = await dockerAsync(['ps', '-a', '-q', '--filter', `volume=${v.rec.name}`], { env: c.env })
      const still = users.code !== 0 ? 'could not ask who uses it' : users.stdout.trim() ? 'a container still uses it' : null
      const st = still ? null : await volumeState(c, sid, v.rec)
      if (st === 'gone') continue
      const why = still ?? (st === 'ours' ? null : (st as Refusal).detail)
      const r = why ? null : await dockerAsync(['volume', 'rm', v.rec.name], { env: c.env })
      if (why || r!.code !== 0) { log.step('volumes', { state: 'failed', count: removed, detail: `${v.rec.name}: ${why ?? r!.stderr.trim().slice(0, 160)}` }); return false }
      removed++
      if (v.bytes === undefined) sized = false; else bytes += v.bytes
    }
    log.step('volumes', { state: 'done', count: removed, ...(sized && removed ? { bytes } : {}) })
    log.step('network', { state: 'skipped', detail: 'none was created: its containers have no network' })

    log.step('cache', { state: 'running' })
    const runDir = join(dockerDir(dataDir), 'run', sid)
    let had = 0
    try { had = statSync(runDir).isDirectory() ? 1 : 0 } catch { /* none */ }
    try { await removeConfined(dataDir, `docker/run/${sid}`) } catch (x) { log.step('cache', { state: 'failed', detail: String((x as Error).message).slice(0, 160) }); return false }
    // What the user asked to keep stays; an empty folder is nothing kept.
    const kept = confined(dataDir, `docker/saida/${sid}`)
    if (kept) try { rmdirSync(kept) } catch { /* absent, or it holds something */ }
    // The empty `node_modules` folders agentop made as mount points; rmdir refuses one that is not empty. Not while
    // another environment runs over the same worktree: taking its mount point away would unmount it there.
    // The paths are worked out again from the verified worktree; the ledger only says which of them agentop created.
    const root = i.root
    const shared = dockerEntries(dataDir).some(([k, s]) => k !== sid && (!s.root || s.root === root) && Object.values(s.execs).some(launcherAlive))
    if (root && !shared) for (const slot of workspaceSlots(root)) {
      const p = nodeModulesPath(root, slot), at = confined(root, p.slice(root.length + 1))
      if (at && (e.mountpoints ?? []).includes(p)) try { rmdirSync(at); had++ } catch { /* gone, or it holds something */ }
    }
    log.step('cache', { state: 'done', count: had })

    log.step('verify', { state: 'running' })
    const after = await look(c, sid, dockerEntry(dataDir, sid) ?? e)
    if ('code' in after || after.containers.length || after.volumes.length || said.length) {
      log.step('verify', { state: 'failed', detail: ('code' in after ? after.detail : said.length ? said.join('; ') : `${after.containers.length} container(s) and ${after.volumes.length} volume(s) left`).slice(0, 400) })
      return false
    }
    log.step('verify', { state: 'done' })
    pruneEntry(dataDir, sid, now)
    return true
  }
}

/** Does anything of this environment still exist in Docker? Read only. Null = Docker did not say. */
export async function dockerLeft(dataDir: string, sid: string, env: Record<string, string | undefined>): Promise<boolean | null> {
  const e = isSid(sid) ? dockerEntry(dataDir, sid) : undefined
  if (!e) return false
  const ps = await dockerAsync(['ps', '-a', '-q', '--filter', `label=agentistics.install=${readLedger(dataDir).installId}`, '--filter', `label=agentistics.session=${sid}`], { env })
  if (ps.code !== 0) return null
  if (ps.stdout.trim()) return true
  for (const v of e.volumes) {
    const r = await dockerAsync(['volume', 'inspect', v.name], { env })
    if (r.code === 0) return true
    if (!GONE.test(r.stderr)) return null
  }
  return false
}

/** Nothing of it exists any more: the ledger row is closed, and that is all that happens. */
export function pruneEntry(dataDir: string, sid: string, now: number): void {
  withLedger(dataDir, l => { const x = l.sessions[sid]; if (x) { Object.assign(x, { state: 'removido', removedAt: new Date(now).toISOString(), volumes: [], containers: [], execs: {}, mountpoints: [], pendingGens: [], reservedGens: [] }); for (const k of ['cleaner', 'owner', 'reservedBy', 'reservedAt'] as const) delete x[k] } })
}

/** Release what installs that crashed had reserved. */
export function settleInstalls(dataDir: string): void {
  if (ledgerExists(dataDir) && settleReservations(readLedger(dataDir))) withLedger(dataDir, l => { settleReservations(l) })
}

/** The folder an environment recorded, only when git says it is a LINKED worktree and exactly that one. */
export function linkedRoot(root: string | undefined): string | undefined {
  const wt = root ? worktreeOf(root) : null
  return wt && wt.root === root && !wt.gitDirInTree ? root : undefined
}

/** Our labels on something the ledger does not know: said, never removed (another copy of this data dir may own it). */
export async function unrecorded(dataDir: string, env: Record<string, string | undefined>): Promise<string[]> {
  if (!ledgerExists(dataDir)) return []
  const l = readLedger(dataDir)
  const known = new Set(Object.values(l.sessions).flatMap(s => s.volumes.map(v => v.name)))
  const r = await dockerAsync(['volume', 'ls', '-q', '--filter', `label=agentistics.install=${l.installId}`], { env })
  return r.code === 0 ? r.stdout.split('\n').map(s => s.trim()).filter(n => n && !known.has(n)) : []
}

/** Finished copies past their time, and ledger rows nobody needs any more. */
export async function expireDocker(dataDir: string, now: number): Promise<number> {
  let n = 0
  const list = (d: string) => { try { return readdirSync(d) } catch { return [] } }
  for (const sid of list(snapshotsDir(dataDir)).filter(isSid)) for (const id of list(join(snapshotsDir(dataDir), sid))) {
    const dir = confined(dataDir, `docker/snapshots/${sid}/${id}`), up = confined(dataDir, `docker/snapshots/${sid}`)
    if (!dir || !up) continue
    try {
      const m = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')) as { version?: number; sid?: string; createdAt?: string }
      if (m.version !== 1 || m.sid !== sid || !(now - Date.parse(m.createdAt ?? '') > SNAPSHOT_KEEP_MS)) continue
      await removeConfined(dataDir, `docker/snapshots/${sid}/${id}`); n++
      try { rmdirSync(up) } catch { /* others remain */ }
    } catch { /* not one of ours, or unfinished */ }
  }
  if (ledgerExists(dataDir)) {
    const old = (s: SessionEntry) => s.state === 'removido' && now - Date.parse(s.removedAt ?? s.createdAt) > (s.perRun ? 1 : 30) * 86_400_000
    if (Object.values(readLedger(dataDir).sessions).some(old)) withLedger(dataDir, l => { for (const [k, s] of Object.entries(l.sessions)) if (old(s)) delete l.sessions[k] })
  }
  return n
}

/** A per-run environment whose run is provably over: its launcher died before removing it. */
export function abandonedRun(e: SessionEntry, now: number): boolean {
  if (!e.perRun || e.state === 'removido' || Object.values(e.execs).some(launcherAlive)) return false
  // Entries older than `owner`: only their age can say it.
  return e.owner ? processVerdict(e.owner) === 'dead' : now - Date.parse(e.createdAt) > 86_400_000
}
