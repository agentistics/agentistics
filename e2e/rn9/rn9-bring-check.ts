/**
 * TEST ONLY: the assertions of e2e/rn9/rn9-bring.sh. The app is driven through its own HTTP routes; the Cloud side
 * (the person's requests, a second "witness" machine that opens the same checkpoint with the Cloud's own code, the
 * other person) uses the Cloud checkout of the run, never the app's code under test.
 */
import { createPrivateKey, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, lstatSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'

const env = (name: string): string => {
  const v = process.env[name]
  if (!v) throw new Error(`missing ${name} (run through e2e/rn9/rn9-bring.sh)`)
  return v
}
const CLOUD = env('E2E_CLOUD_URL')
const APP = env('E2E_APP_URL')
const STATE = env('E2E_STATE')
const HOME = env('E2E_APP_HOME')
const REPO = env('E2E_REPO')
const BRANCH = env('E2E_BRANCH')
const GIT_WORK = env('E2E_GIT_WORK')
const src = `${env('E2E_CLOUD_DIR')}/src`
const { MachineClient } = await import(`${src}/machines/client/pairing.ts`)
const { fingerprintOf } = await import(`${src}/machines/keys.ts`)
const { checkpointHpke, openCheckpoint, zstdDecompress } = await import(`${src}/runner/checkpoint/index.ts`)

const results: { ok: boolean; what: string }[] = []
function check(what: string, ok: boolean, seen?: unknown): boolean {
  results.push({ ok, what })
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${what}${ok || seen === undefined ? '' : `  → ${JSON.stringify(seen)}`}`)
  return ok
}
const step = (what: string) => console.log(`\n── ${what}`)
async function until<T>(what: string, f: () => Promise<T | null | undefined | false>, ms = 90_000): Promise<T> {
  // The Cloud limits a machine to 120 handoff calls a minute.
  const end = Date.now() + ms
  for (;;) {
    const v = await f()
    if (v) return v
    if (Date.now() > end) throw new Error(`timed out: ${what}`)
    await Bun.sleep(1500)
  }
}

// ── The two HTTP ends. ──
async function http(base: string, path: string, init: { method?: string; json?: unknown; cookie?: string } = {}) {
  const method = init.method ?? 'GET'
  const headers = new Headers()
  if (init.cookie) headers.set('cookie', init.cookie)
  if (method !== 'GET') headers.set('origin', base)
  if (init.json !== undefined) headers.set('content-type', 'application/json')
  const res = await fetch(`${base}${path}`, { method, headers, redirect: 'manual', ...(init.json !== undefined && { body: JSON.stringify(init.json) }) })
  const text = await res.text()
  let body: any = text
  try { body = JSON.parse(text) } catch { /* not JSON */ }
  console.log(`    ${method} ${base === APP ? 'app' : 'cloud'} ${path} → ${res.status}${res.status >= 400 ? ` ${text.slice(0, 200)}` : ''}`)
  return { status: res.status, body }
}
const app = (path: string, init?: { method?: string; json?: unknown }) => http(APP, path, init)
const cookieOf = (name: string): string => JSON.parse(readFileSync(join(STATE, `person-${name}.json`), 'utf8')).cookie
const person = (name: string, path: string, init: { method?: string; json?: unknown } = {}) => http(CLOUD, path, { ...init, cookie: cookieOf(name) })

const run = (cmd: string[], cwd?: string, input?: Uint8Array): Buffer => {
  const r = Bun.spawnSync(cmd, { cwd, env: process.env, ...(input && { stdin: input }) })
  if (r.exitCode !== 0) throw new Error(`${cmd.join(' ')}: ${r.stderr.toString()}`)
  return Buffer.from(r.stdout)
}
const git = (cwd: string, ...args: string[]) => run(['git', '-c', 'user.name=e2e', '-c', 'user.email=e2e@e2e.test', '-C', cwd, ...args]).toString()
const e2eCloud = (...args: string[]) => run(['e2e-cloud', ...args]).toString()

// ── The witness: a second machine of the same person that opens the same checkpoint first, then gives the request up. ──
const witness = new MachineClient({ cloudUrl: CLOUD, dir: join(HOME, 'witness-machine') })
const pairing = await witness.startPairing({ name: 'descartavel' })
await person('ana', '/v1/machines/pairing', { method: 'POST', json: { code: pairing.userCode, decision: 'approve' } })
const paired = await witness.poll(pairing.deviceCode)
if (paired.status !== 'paired') throw new Error(`witness pairing: ${paired.status}`)
const witnessIdentity = await witness.loadIdentity()

async function parts(sessionId: string): Promise<Map<string, Buffer>> {
  const asked = await person('ana', `/v1/runner/sessions/${sessionId}/handoff`, { method: 'POST', json: { machineId: paired.machineId } })
  if (asked.status !== 201) throw new Error(`witness handoff: ${asked.status}`)
  const res = await witness.request(`/v1/machine/handoffs/${asked.body.id}/checkpoint`)
  if (res.status !== 200) throw new Error(`witness download: ${res.status}`)
  const got = new Map<string, Uint8Array[]>()
  await openCheckpoint({
    source: [new Uint8Array(await res.arrayBuffer())], expect: { sessionId, seq: asked.body.seq }, decompress: zstdDecompress,
    opener: { kind: 'device', hpke: checkpointHpke, key: { keyId: fingerprintOf(witnessIdentity.envelope.publicKey), privateKey: createPrivateKey({ key: Buffer.from(witnessIdentity.envelope.privateKey, 'base64'), format: 'der', type: 'pkcs8' }) } },
    onEntry: (name: string) => { const p: Uint8Array[] = []; got.set(name, p); return { write: (c: Uint8Array) => { p.push(new Uint8Array(c)) }, end: () => undefined } },
  })
  const cancel = await person('ana', `/v1/runner/sessions/${sessionId}/handoff`, { method: 'DELETE' })
  if (cancel.status !== 200) throw new Error(`witness cancel: ${cancel.status}`)
  return new Map([...got].map(([n, p]) => [n, Buffer.concat(p)]))
}

// ── The tree the checkpoint describes, built with plain git; and a folder read whole. ──
function expectedTree(entries: Map<string, Buffer>): string {
  const dir = mkdtempSync(join(HOME, 'expected-'))
  run(['git', 'clone', '--quiet', `https://github.com/${REPO}.git`, dir])
  const bundle = join(HOME, `expected-${randomBytes(4).toString('hex')}.bundle`)
  writeFileSync(bundle, entries.get('repo.bundle')!)
  git(dir, 'fetch', '--quiet', bundle, 'HEAD:refs/e2e/restored')
  git(dir, 'checkout', '--quiet', '-B', BRANCH, 'refs/e2e/restored')
  const patch = entries.get('tracked.patch')
  if (patch?.length) run(['git', '-C', dir, 'apply', '--index', '--whitespace=nowarn'], undefined, patch)
  return dir
}
function tree(root: string): Record<string, string> {
  const out: Record<string, string> = {}
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      if (dir === root && name === '.git') continue
      const path = join(dir, name)
      const st = lstatSync(path)
      if (st.isDirectory()) walk(path)
      else out[relative(root, path)] = st.isSymbolicLink() ? `link:${readlinkSync(path)}` : `${(st.mode & 0o111) ? 'x' : '-'}:${readFileSync(path).toString('base64')}`
    }
  }
  walk(root)
  return out
}
const same = (a: unknown, b: unknown) => Bun.deepEquals(a, b, true)

// ── The app. ──
const list = async () => (await app('/api/cloud/handoffs')).body
const trusted = (folder: string) => {
  const f = join(HOME, '.claude.json')
  return existsSync(f) && JSON.parse(readFileSync(f, 'utf8')).projects?.[folder]?.hasTrustDialogAccepted === true
}
const opened = () => readFileSync(env('E2E_OPENED'), 'utf8').split('\n').filter(Boolean)
const open = (folder: string) => app('/api/fleet/new', { method: 'POST', json: { harness: 'claude', cwd: folder, force: true } })
let machineId = ''
const appMachine = async (): Promise<string> => {
  if (!machineId) machineId = (await list()).machineId
  if (!machineId) throw new Error('the app did not say which machine it is')
  return machineId
}

/** Request for the app's machine, list, bring, wait; the checks every brought session must pass. */
async function bring(sessionId: string, how: () => Promise<string>) {
  const entries = await parts(sessionId)
  const expected = expectedTree(entries)
  const handoffId = await how()
  const listed = await list()
  const row = listed.handoffs?.find((h: any) => h.id === handoffId)
  check('the app lists the offered session (seq 2, resumable)', !!row && row.sessionId === sessionId && row.seq === 2 && row.resumable === true, listed)
  let accepted = await app(`/api/cloud/handoffs/${handoffId}/bring`, { method: 'POST', json: {} })
  if (accepted.status === 403 && accepted.body.code === 'session_cannot_write' && !existsSync(env('E2E_PERSON_GESTURE'))) {
    check('a process of an assistant session cannot bring (403 session_cannot_write)', true)
    console.log('  INFO  from here on the throwaway server takes this script for the person (see rn9-launch-preload.ts)')
    writeFileSync(env('E2E_PERSON_GESTURE'), '')
    accepted = await app(`/api/cloud/handoffs/${handoffId}/bring`, { method: 'POST', json: {} })
  }
  if (!check('POST bring is accepted', accepted.status === 200 && accepted.body.ok === true, accepted)) throw new Error('cannot go on without the bring')
  const job = await until('the bring job ends', async () => {
    const j = (await list()).handoffs?.find((h: any) => h.id === handoffId)?.job
    return j && (j.state === 'done' || j.state === 'failed') ? j : null
  })
  if (!check('the bring ends `done` and the Cloud was told', job.state === 'done' && !job.unreported, job)) throw new Error('cannot go on without a brought folder')
  const folder: string = job.folder
  console.log(`    folder: ${folder}`)
  const a = tree(expected), b = tree(folder)
  check(`tree byte-identical to the checkpoint (${Object.keys(a).length} files, both ways, modes and links)`, same(a, b), { expected: Object.keys(a), brought: Object.keys(b) })
  check('same HEAD commit, branch and staged change', git(folder, 'rev-parse', 'HEAD') === git(expected, 'rev-parse', 'HEAD') && git(folder, 'branch', '--show-current').trim() === BRANCH && git(folder, 'diff', '--cached', '--binary') === git(expected, 'diff', '--cached', '--binary') && git(folder, 'diff') === '', git(folder, 'status', '--short'))
  const conv = [...entries.keys()].find(n => n.startsWith('harness/'))!.slice('harness/'.length)
  const kept = join(HOME, '.claude', 'projects', folder.replace(/[^a-zA-Z0-9]/g, '-'), conv)
  const lines = (text: string) => text.split('\n').filter(Boolean).map(l => JSON.parse(l))
  const want = lines(entries.get(`harness/${conv}`)!.toString()).map(l => ({ ...l, ...('cwd' in l && { cwd: folder }), ...('permissionMode' in l && { permissionMode: 'default' }) }))
  check('the conversation is where claude looks for it, every line the same but cwd', existsSync(kept) && same(lines(readFileSync(kept, 'utf8')), want), { kept, exists: existsSync(kept) })
  const cloud = await person('ana', `/v1/runner/sessions/${sessionId}`)
  check('the Cloud shows it done (takenTo = this machine, no open handoff)', cloud.body.takenTo?.machineId === await appMachine() && !cloud.body.handoff, cloud.body)
  return { folder, job, handoffId }
}

const askForApp = (sessionId: string) => async () => {
  const out = e2eCloud('handoff', sessionId, 'e2e-app')
  const id = /id: "([^"]+)"/.exec(out)?.[1]
  if (!id) throw new Error(`e2e-cloud handoff: ${out}`)
  return id
}

async function secondTake(sessionId: string, handoffId: string) {
  const again = await app(`/api/cloud/handoffs/${handoffId}/bring`, { method: 'POST', json: {} })
  console.log(`    second bring of the same request in the app → ${again.status} ${JSON.stringify(again.body)}`)
  const resume = await person('ana', `/v1/runner/sessions/${sessionId}/resume`, { method: 'POST', json: {} })
  check('the Cloud refuses a second run: resume → 409 taken_elsewhere', resume.status === 409 && resume.body.error === 'taken_elsewhere', resume)
  const ask = await person('ana', `/v1/runner/sessions/${sessionId}/handoff`, { method: 'POST', json: { machineId: await appMachine() } })
  console.log(`    asking to take the taken session again → ${ask.status} ${JSON.stringify(ask.body)}`)
  if (ask.status !== 201) return
  await app(`/api/cloud/handoffs/${ask.body.id}/bring`, { method: 'POST', json: {} })
  const job = await until('the second job ends', async () => {
    const j = (await list()).handoffs?.find((h: any) => h.id === ask.body.id)?.job
    return j && (j.state === 'done' || j.state === 'failed') ? j : null
  })
  check('the app refuses to bring the same point twice (old_seq)', job.state === 'failed' && job.code === 'old_seq', job)
  await person('ana', `/v1/runner/sessions/${sessionId}/handoff`, { method: 'DELETE' })
}

step('session A: the one the Cloud seeded (nothing in it runs by itself)')
const A = await bring(env('E2E_SESSION_ID'), askForApp(env('E2E_SESSION_ID')))
check('no file to confirm: the folder is not held for review', A.job.review.length === 0 && !(await list()).folders?.some((f: any) => f.folder === A.folder), A.job)
await secondTake(env('E2E_SESSION_ID'), A.handoffId)

step('session B: the same repository with a CLAUDE.md, so the folder must be confirmed')
writeFileSync(join(GIT_WORK, 'CLAUDE.md'), '# e2e\nInstructions that arrived with the session.\n')
git(GIT_WORK, 'add', 'CLAUDE.md')
git(GIT_WORK, 'commit', '--quiet', '-m', 'docs: assistant instructions')
git(GIT_WORK, 'push', '--quiet', 'origin', 'HEAD:main')
const second = e2eCloud('seed').trim().split('\n').at(-1)!
const B = await bring(second, askForApp(second))
const held = (await list()).folders ?? []
check('the folder review is pending (CLAUDE.md listed)', B.job.review.includes('claude.md') && held.some((f: any) => f.folder === B.folder), { review: B.job.review, held })
check('before the confirmation the folder is not marked trusted', !trusted(B.folder))
const refused = await open(B.folder)
await Bun.sleep(2000)
check('opening the folder is refused before the confirmation, and no assistant starts', refused.body.ok === false && /not confirmed|não foram conferidos|ainda não/.test(JSON.stringify(refused.body)) && !opened().includes(B.folder), { refused, opened: opened() })
const confirmed = await app('/api/cloud/handoffs/reviewed', { method: 'POST', json: { folder: B.folder } })
check('the person confirms on this computer', confirmed.status === 200 && confirmed.body.ok === true, confirmed)
const after = await open(B.folder)
const started = await until('the stand-in assistant starts in the folder', async () => opened().includes(B.folder), 30_000).catch(() => false)
check('after the confirmation it opens (assistant started in the folder)', after.body.ok === true && started === true, { after, opened: opened() })
await secondTake(second, B.handoffId)

step('another person')
const outsider = new MachineClient({ cloudUrl: CLOUD, dir: join(STATE, readdirSync(STATE).find(n => n.startsWith('machine-de-fora-'))!) })
const third = e2eCloud('seed').trim().split('\n').at(-1)!
const offered = await askForApp(third)()
const notHis = await person('bruno', `/v1/runner/sessions/${third}/handoff`, { method: 'POST', json: { machineId: await appMachine() } })
check('another person asking to take the session → 404', notHis.status === 404, notHis)
const his = await outsider.request('/v1/machine/handoffs')
check('their machine is offered nothing', his.status === 200 && ((await his.json()) as any).handoffs.length === 0)
const dl = await outsider.request(`/v1/machine/handoffs/${offered}/checkpoint`)
check('their machine downloading it → 404', dl.status === 404, dl.status)
const done = await outsider.request(`/v1/machine/handoffs/${offered}/done`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ seq: 2 }) })
check('their machine saying done → 404', done.status === 404, done.status)
await person('ana', `/v1/runner/sessions/${third}/handoff`, { method: 'DELETE' })

step('asking to take it from the app itself (needs the engine proxy-allow; this build has no engine)')
const viaApp = await app(`/api/cloud/proxy/v1/runner/sessions/${third}/handoff`, { method: 'POST', json: { machineId: await appMachine() } })
console.log(`  INFO  POST /api/cloud/proxy/v1/runner/sessions/:id/handoff → ${viaApp.status} ${JSON.stringify(viaApp.body)}`)

const failed = results.filter(r => !r.ok)
console.log(`\nrn9-bring: ${results.length - failed.length} pass, ${failed.length} fail`)
process.exit(failed.length ? 1 : 0)
