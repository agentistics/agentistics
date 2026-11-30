/**
 * voice-transcribe-http.test.ts — CHAT.AUDIO-R2 r2b: every probe of the QA r2 report (leader/qa/
 * qa-chat-audio-r2.md) as a repo test.
 *
 *  - `runBounded`, in process: a child that IGNORES SIGTERM (and a grandchild doing the same) is
 *    SIGKILLed at timeout + grace, the whole group with it; a stray descendant left behind after a
 *    normal exit dies too; argv is never a shell; and, where this machine has a systemd user manager,
 *    the cgroup prefix really kills an allocation over `MemoryMax`.
 *  - the REAL route, through a real server booted in a child process (own HOME + data dir, random port,
 *    local profile) with a fake `whisper` and a fake `ffprobe`: provenance, JSON-only body, the file
 *    limits, the measured duration, the private copy, and the 429 when the line is full.
 *  - r2c (QA r2b blocker): the model goes to whisper as an ABSOLUTE verified file, a damaged one is
 *    `no-model` before any process, and the QA's offline probe runs the installed whisper's own loader
 *    on the emitted argv with the network replaced before any request.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir, userInfo } from 'node:os'
import { join } from 'node:path'
import type { Subprocess } from 'bun'
import { memoryCapPrefix } from './voice-transcribe'
import { runBounded } from './voice-transcribe-web'

const SERVER_INDEX = join(import.meta.dir, '..', 'index.ts')
const EX_TEMPFAIL = 75
const BUN = process.execPath

const alive = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }
async function waitGone(pid: number, ms = 3000) {
  const end = Date.now() + ms
  while (Date.now() < end && alive(pid)) await Bun.sleep(50)
  return !alive(pid)
}
async function readPid(file: string, ms = 5000): Promise<number> {
  const end = Date.now() + ms
  while (Date.now() < end) {
    try { const n = Number(readFileSync(file, 'utf8')); if (n > 0) return n } catch { /* not yet */ }
    await Bun.sleep(25)
  }
  throw new Error(`no pid in ${file}`)
}

describe('runBounded (QA r2 blocker 3: the timeout must END the child)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'voice-run-'))
  afterAll(() => rmSync(dir, { recursive: true, force: true }))

  test('a child and a grandchild that ignore SIGTERM are SIGKILLed at timeout + grace', async () => {
    const child = join(dir, 'child.pid'), grand = join(dir, 'grand.pid')
    const script = join(dir, 'stubborn.sh')
    writeFileSync(script, `trap '' TERM\necho $$ > ${grand}.tmp; mv ${grand}.tmp ${grand}\nwhile :; do sleep 1; done\n`)
    const src = `process.on('SIGTERM',()=>{});require('node:child_process').spawn('/bin/sh',[${JSON.stringify(script)}],{stdio:'ignore'});require('node:fs').writeFileSync(${JSON.stringify(child)},String(process.pid));setInterval(()=>{},1000)`
    const started = Date.now()
    const run = runBounded([BUN, '-e', src], { timeoutMs: 600, graceMs: 400 })
    const cpid = await readPid(child)
    const gpid = await readPid(grand)
    const res = await run
    const took = Date.now() - started
    expect(res.timedOut).toBe(true)
    expect(took).toBeLessThan(6000)
    expect(await waitGone(cpid)).toBe(true)
    expect(await waitGone(gpid)).toBe(true)
  }, 20_000)

  test('a descendant left behind after a normal exit is swept with the group', async () => {
    const grand = join(dir, 'orphan.pid')
    const res = await runBounded(['/bin/sh', '-c', `sleep 30 & echo $! > ${grand}; exit 0`], { timeoutMs: 5000, graceMs: 500 })
    expect(res).toEqual({ code: 0, timedOut: false, stdout: '' })
    expect(await waitGone(await readPid(grand))).toBe(true)
  })

  test('argv is never a shell: a $(…) in an argument stays one literal argument', async () => {
    const marker = join(dir, 'injected')
    const res = await runBounded(['/bin/echo', `$(touch ${marker});voice.m4a`], { timeoutMs: 5000, graceMs: 500, captureStdout: true })
    expect(res.code).toBe(0)
    expect(res.stdout.trim()).toBe(`$(touch ${marker});voice.m4a`)
    expect(existsSync(marker)).toBe(false)
  })

  test('a program that does not exist is a failure, never a throw', async () => {
    expect(await runBounded([join(dir, 'nope')], { timeoutMs: 1000, graceMs: 100 })).toEqual({ code: null, timedOut: false, stdout: '' })
  })

  const runtime = process.env.XDG_RUNTIME_DIR
  const systemdRun = Bun.which('systemd-run')
  const python = Bun.which('python3')
  const cgroupHere = process.platform === 'linux' && !!systemdRun && !!python && !!runtime && existsSync(join(runtime, 'bus'))
  test.skipIf(!cgroupHere)('Linux + systemd user bus: the cgroup prefix kills an allocation over MemoryMax', async () => {
    const cap = memoryCapPrefix({ platform: 'linux', systemdRun, userBus: true }, 64 * 1024 * 1024)
    expect(cap.kind).toBe('cgroup')
    const res = await runBounded([...cap.argv, python!, '-c', 'b=bytearray(256*1024*1024); print("survived")'], { timeoutMs: 20_000, graceMs: 1000, captureStdout: true })
    expect(res.stdout).not.toContain('survived')
    expect(res.code).not.toBe(0)
  }, 30_000)
})

interface Booted { base: string; proc: Subprocess; root: string; attachments: string; calls: string; duration: string; slow: string; modelFile: string; cacheDir: string }

/** A structurally complete `torch.save` ZIP stand-in: local header first, end-of-central-directory last. */
const CHECKPOINT = (() => {
  const b = new Uint8Array(200).fill(9)
  b.set([0x50, 0x4b, 0x03, 0x04], 0)
  b.set([0x50, 0x4b, 0x05, 0x06], 200 - 22)
  return b
})()
/** What an interrupted download leaves behind (the QA r2b probe's own bytes). */
const INCOMPLETE = 'incomplete cached model'

/**
 * `custom`: AGENTISTICS_WHISPER_MODEL is an absolute fake checkpoint. `damaged-small`: no override, so
 * the default official `small` is used, and its cache file is the QA's incomplete download.
 */
async function boot(model: 'custom' | 'damaged-small' = 'custom'): Promise<Booted> {
  const root = mkdtempSync(join(tmpdir(), 'voice-http-'))
  const home = join(root, 'home')
  const data = join(home, '.agentistics')
  const attachments = join(data, 'attachments')
  mkdirSync(attachments, { recursive: true })
  mkdirSync(join(home, '.claude'), { recursive: true })
  const cacheDir = join(home, '.cache', 'whisper')
  mkdirSync(cacheDir, { recursive: true })
  writeFileSync(join(cacheDir, 'small.pt'), INCOMPLETE)
  mkdirSync(join(root, 'models'))
  const modelFile = join(root, 'models', 'custom.pt')
  writeFileSync(modelFile, CHECKPOINT)
  writeFileSync(join(data, 'preferences.json'), JSON.stringify({ archiveMode: 'off' }))
  const calls = join(root, 'calls.jsonl'), duration = join(root, 'duration'), slow = join(root, 'slow')
  writeFileSync(duration, '2.500000')
  const whisper = join(root, 'fake-whisper'), ffprobe = join(root, 'fake-ffprobe')
  writeFileSync(whisper, `#!${BUN}\nconst fs=require('node:fs');const a=process.argv.slice(2);fs.appendFileSync(${JSON.stringify(calls)},JSON.stringify(a)+'\\n');if(fs.existsSync(${JSON.stringify(slow)}))await Bun.sleep(1500);const out=a[a.indexOf('--output_dir')+1];fs.writeFileSync(out+'/input.json',JSON.stringify({segments:[{text:' QA speech.',no_speech_prob:0.01,avg_logprob:-0.1}]}))\n`, { mode: 0o700 })
  writeFileSync(ffprobe, `#!${BUN}\nprocess.stdout.write(require('node:fs').readFileSync(${JSON.stringify(duration)},'utf8')+'\\n')\n`, { mode: 0o700 })
  for (let attempt = 0; attempt < 3; attempt++) {
    const port = 20000 + Math.floor(Math.random() * 20000)
    const env: Record<string, string | undefined> = {
      ...process.env, HOME: home, AGENTISTICS_DIR: data, AGENTISTICS_ENGINE: '0', AGENTISTICS_EXPOSURE: 'local',
      AGENTISTICS_ALLOWED_ORIGINS: '', SERVE_STATIC: '0', PORT: String(port), WEB_PORT: String(port),
      AGENTISTICS_WHISPER: whisper, AGENTISTICS_FFPROBE: ffprobe, AGENTISTICS_WHISPER_MIN_AVAILABLE_MB: '0',
      PATH: '/usr/bin:/bin',
    }
    // No cgroup scope for a fake whisper (the real cap is tested above), and no host cache dir.
    delete env.XDG_RUNTIME_DIR
    delete env.XDG_CACHE_HOME
    delete env.AGENTISTICS_WHISPER_MODEL
    if (model === 'custom') env.AGENTISTICS_WHISPER_MODEL = modelFile
    delete env.AGENTISTICS_FLOWS
    const proc = Bun.spawn([BUN, SERVER_INDEX], { env, cwd: root, stdout: 'ignore', stderr: 'ignore' })
    const base = `http://127.0.0.1:${port}`
    const deadline = Date.now() + 40_000
    while (Date.now() < deadline && proc.exitCode === null) {
      try { if ((await fetch(`${base}/api/health`)).ok) return { base, proc, root, attachments, calls, duration, slow, modelFile, cacheDir } } catch { /* not up yet */ }
      await Bun.sleep(200)
    }
    proc.kill()
    await proc.exited
    if (proc.exitCode !== EX_TEMPFAIL) break
  }
  rmSync(root, { recursive: true, force: true })
  throw new Error('the server did not come up')
}

let s: Booted | undefined
beforeAll(async () => { s = await boot() }, 60_000)
afterAll(async () => {
  if (!s) return
  s.proc.kill('SIGKILL')
  await s.proc.exited
  rmSync(s.root, { recursive: true, force: true })
})

const WEBM = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, ...new Array(60).fill(7)])
const put = (name: string, bytes: Uint8Array | string = WEBM) => { const p = join(s!.attachments, name); writeFileSync(p, bytes); return p }
const callCount = () => { try { return readFileSync(s!.calls, 'utf8').trim().split('\n').filter(Boolean).length } catch { return 0 } }
const lastArgv = (): string[] => JSON.parse(readFileSync(s!.calls, 'utf8').trim().split('\n').at(-1)!)
const post = async (body: unknown, headers: Record<string, string> = {}) => {
  const res = await fetch(`${s!.base}/api/fleet/transcribe`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) })
  return { code: res.status, retryAfter: res.headers.get('retry-after'), body: await res.json().catch(() => ({})) as Record<string, unknown> }
}

describe('POST /api/fleet/transcribe through the real pipeline', () => {
  test('a plain request from the app (JSON, no browser headers) transcribes our private copy', async () => {
    const file = put('voz-20261129-010101.weba')
    const r = await post({ path: file, durationMs: 2500, lang: 'pt' })
    expect(r).toMatchObject({ code: 200, body: { status: 'ok', text: 'QA speech.' } })
    const argv = lastArgv()
    expect(argv[0]).toMatch(/\/agentop-whisper-[^/]+\/input\.webm$/)
    expect(argv.join(' ')).not.toContain('voz-20261129')
    expect(existsSync(argv[argv.indexOf('--output_dir') + 1]!)).toBe(false) // the private dir is gone
  })

  test('a hostile file name never reaches an argv or a path', async () => {
    const file = put('$(touch injected);voice.weba')
    expect((await post({ path: file, durationMs: 2500 })).body.status).toBe('ok')
    expect(lastArgv().join(' ')).not.toContain('injected')
    expect(existsSync(join(s!.root, 'injected'))).toBe(false)
  })

  test('QA r2 blocker 1: a cross-site text/plain POST with no cookie is refused, whisper never runs', async () => {
    const before = callCount()
    const file = put('csrf.weba')
    const r = await post(JSON.stringify({ path: file, durationMs: 2500 }), { 'Content-Type': 'text/plain;charset=UTF-8', origin: 'https://evil.invalid', 'sec-fetch-site': 'cross-site' })
    // 415 from the route's JSON-only rule on this base; 403 `csrf_blocked` once csrf.ts is strict (seg-csrf).
    expect([403, 415]).toContain(r.code)
    expect(r.body.status).not.toBe('ok')
    expect(callCount()).toBe(before)
  })

  test('the same POST carrying a cookie is stopped by the global CSRF gate (no special path)', async () => {
    const before = callCount()
    const r = await post({ path: put('csrf2.weba'), durationMs: 2500 }, { origin: 'https://evil.invalid', 'sec-fetch-site': 'cross-site', cookie: 'x=1' })
    expect(r.code).toBe(403)
    expect(r.body).toEqual({ error: 'csrf_blocked' })
    expect(callCount()).toBe(before)
  })

  // csrf-strict (SEG.CSRF r3): the global provenance check in csrf.ts refuses a cross-site unsafe
  // request WITHOUT a cookie too, so a JSON one never reaches the route.
  test('a cross-site application/json POST with no cookie is refused 403 csrf_blocked', async () => {
    const before = callCount()
    const r = await post({ path: put('csrf3.weba'), durationMs: 2500 }, { origin: 'https://evil.invalid', 'sec-fetch-site': 'cross-site' })
    expect(r.code).toBe(403)
    expect(r.body).toEqual({ error: 'csrf_blocked' })
    expect(callCount()).toBe(before)
  })

  test('QA r2 blocker 2: not an audio file, by name or by bytes → bad-type with a sentence', async () => {
    const before = callCount()
    for (const file of [put('payload.txt', 'not audio'), put('fake.weba', 'not audio, just text bytes')]) {
      const r = await post({ path: file, durationMs: 2500, lang: 'en' })
      expect(r.body.status).toBe('unavailable')
      expect(r.body.reason).toBe('bad-type')
      expect(String(r.body.message)).toContain('not an accepted audio')
    }
    expect(callCount()).toBe(before)
  })

  test('QA r2 blocker 2: a 21 MiB file is refused before any process (too-large)', async () => {
    const before = callCount()
    const file = put('huge.m4a', 'x')
    truncateSync(file, 21 * 1024 * 1024)
    const r = await post({ path: file, durationMs: 1e15 })
    expect(r.body).toMatchObject({ status: 'unavailable', reason: 'too-large' })
    expect(String(r.body.message)).toContain('10 MB')
    expect(callCount()).toBe(before)
  })

  test('a directory named like audio, traversal and a symlink out are bad-file', async () => {
    mkdirSync(join(s!.attachments, 'dir.m4a'), { recursive: true })
    expect((await post({ path: join(s!.attachments, 'dir.m4a'), durationMs: 2500 })).body.reason).toBe('bad-file')
    expect((await post({ path: join(s!.attachments, '..', '..', 'outside.m4a'), durationMs: 2500 })).body.reason).toBe('bad-file')
  })

  test('QA r2 blocker 2: the duration is MEASURED — the client\'s 1e15 decides nothing, ffprobe does', async () => {
    const file = put('long.weba')
    const before = callCount()
    writeFileSync(s!.duration, '400.0')
    const long = await post({ path: file, durationMs: 2000 })
    expect(long.body).toMatchObject({ status: 'unavailable', reason: 'too-long' })
    writeFileSync(s!.duration, '1.0')
    expect((await post({ path: file, durationMs: 9_999_999 })).body).toEqual({ status: 'short' })
    writeFileSync(s!.duration, 'N/A')
    expect((await post({ path: file, durationMs: 2500 })).body.reason).toBe('bad-type')
    expect(callCount()).toBe(before)
    writeFileSync(s!.duration, '2.500000')
    expect((await post({ path: file, durationMs: 1e15 })).body.status).toBe('ok')
  })

  test('QA r2 blocker 3: one runs, two wait, the fourth gets 429 with Retry-After', async () => {
    writeFileSync(s!.slow, '1')
    try {
      const file = put('queue.weba')
      const all = await Promise.all([0, 1, 2, 3].map(async i => { await Bun.sleep(i * 120); return post({ path: file, durationMs: 2500 }) }))
      const busy = all.filter(r => r.code === 429)
      expect(busy).toHaveLength(1)
      expect(busy[0]!.body).toMatchObject({ status: 'unavailable', reason: 'busy' })
      expect(Number(busy[0]!.retryAfter)).toBeGreaterThan(0)
      expect(all.filter(r => r.body.status === 'ok')).toHaveLength(3)
    } finally { rmSync(s!.slow, { force: true }) }
  }, 20_000)

  test('QA r2b: whisper receives the ABSOLUTE path of the admitted model, never a bare name', async () => {
    expect((await post({ path: put('model-argv.weba'), durationMs: 2500 })).body.status).toBe('ok')
    const argv = lastArgv()
    const model = argv[argv.indexOf('--model') + 1]!
    expect(model).toBe(s!.modelFile)
    expect(model.startsWith('/')).toBe(true)
    expect(argv).not.toContain('small')
  })

  test('QA r2b: a model file damaged after it was admitted is refused locally, whisper never runs', async () => {
    const file = put('model-damaged.weba')
    expect((await post({ path: file, durationMs: 2500 })).body.status).toBe('ok')
    writeFileSync(s!.modelFile, CHECKPOINT.subarray(0, 120)) // the end record is gone: an interrupted copy
    try {
      const before = callCount()
      const r = await post({ path: file, durationMs: 2500, lang: 'pt' })
      expect(r.body).toMatchObject({ status: 'unavailable', reason: 'no-model' })
      expect(String(r.body.message)).toContain('ausente ou danificado')
      expect(callCount()).toBe(before)
    } finally { writeFileSync(s!.modelFile, CHECKPOINT) }
    expect((await post({ path: file, durationMs: 2500 })).body.status).toBe('ok')
  })
})

/**
 * The QA r2b offline probe, as a repo test. The argv the REAL route emitted is handed to the INSTALLED
 * openai-whisper's own `load_model` + `_download` (their bodies extracted by AST from its
 * `__init__.py`, run with the stdlib), with `urllib.request.urlopen` replaced BEFORE the call by a
 * function that records and raises — so no byte can go out — and `torch.load` replaced by a stop.
 * Skipped where this machine has no whisper installed.
 */
const OFFLINE_PROBE = `
import ast, hashlib, io, json, os, sys, types, urllib.request, warnings
init, name, root = sys.argv[1], sys.argv[2], sys.argv[3]
tree = ast.parse(open(init).read())
parts = [ast.ImportFrom(module='__future__', names=[ast.alias(name='annotations')], level=0)]
for n in tree.body:
    if isinstance(n, ast.FunctionDef) and n.name in {'_download', 'load_model'}: parts.append(n)
    if isinstance(n, ast.Assign) and any(isinstance(t, ast.Name) and t.id in {'_MODELS', '_ALIGNMENT_HEADS'} for t in n.targets): parts.append(n)
def stop(*a, **k): raise RuntimeError('LOCAL_LOAD_STOPPED')
attempts = []
def blocked(url, *a, **k):
    attempts.append(str(url))
    raise RuntimeError('NETWORK_BLOCKED_BEFORE_IO')
urllib.request.urlopen = blocked
ns = dict(os=os, hashlib=hashlib, warnings=warnings, urllib=urllib, io=io, torch=types.SimpleNamespace(load=stop))
exec(compile(ast.fix_missing_locations(ast.Module(body=parts, type_ignores=[])), '<installed-whisper>', 'exec'), ns)
reason = ''
with warnings.catch_warnings(record=True):
    try: ns['load_model'](name, device='cpu', download_root=root)
    except RuntimeError as e: reason = str(e)
print(json.dumps(dict(downloadAttempt=bool(attempts), stopped=reason)))
`

function installedWhisperInit(): { python: string; init: string } | null {
  const python = Bun.which('python3')
  if (!python) return null
  // A throwaway run replaces HOME (and what os.userInfo reports), so the user's own site-packages are
  // also looked for under the passwd entry's home. Only the package's SOURCE is read by the probe.
  const getent = Bun.which('getent')
  const passwdHome = getent ? Bun.spawnSync([getent, 'passwd', String(process.getuid?.() ?? '')], { stdout: 'pipe', stderr: 'ignore' }).stdout.toString().split(':')[5]?.trim() : undefined
  for (const home of [undefined, userInfo().homedir, passwdHome]) {
    const env = home ? { ...process.env, PYTHONUSERBASE: join(home, '.local') } : process.env
    const r = Bun.spawnSync([python, '-c', 'import importlib.util as u; s=u.find_spec("whisper"); print(s.origin if s else "")'], { env, stdout: 'pipe', stderr: 'ignore' })
    const init = r.stdout.toString().trim()
    if (init.endsWith('__init__.py') && existsSync(init)) return { python, init }
  }
  return null
}

const whisperHere = installedWhisperInit()

describe('QA r2b offline probe: the emitted --model never reaches whisper\'s download branch', () => {
  test.skipIf(!whisperHere)('the route\'s real argv loads from disk; the old bare name would have re-downloaded', async () => {
    expect((await post({ path: put('offline-probe.weba'), durationMs: 2500 })).body.status).toBe('ok')
    const argv = lastArgv()
    const emitted = argv[argv.indexOf('--model') + 1]!
    const probe = join(s!.root, 'offline-probe.py')
    writeFileSync(probe, OFFLINE_PROBE)
    const run = (name: string) => {
      const r = Bun.spawnSync([whisperHere!.python, '-I', probe, whisperHere!.init, name, s!.cacheDir], { stdout: 'pipe', stderr: 'pipe' })
      expect(r.exitCode).toBe(0)
      return JSON.parse(r.stdout.toString()) as { downloadAttempt: boolean; stopped: string }
    }
    // what the route emits now: read straight from disk, no download attempted
    expect(run(emitted)).toEqual({ downloadAttempt: false, stopped: 'LOCAL_LOAD_STOPPED' })
    // the control: the bare name over the same incomplete cache file the QA used DOES try the network
    expect(readFileSync(join(s!.cacheDir, 'small.pt'), 'utf8')).toBe(INCOMPLETE)
    expect(run('small')).toEqual({ downloadAttempt: true, stopped: 'NETWORK_BLOCKED_BEFORE_IO' })
  }, 30_000)
})

describe('QA r2b: the default official model with an incomplete cache never starts whisper', () => {
  let d: Booted | undefined
  beforeAll(async () => { d = await boot('damaged-small') }, 60_000)
  afterAll(async () => {
    if (!d) return
    d.proc.kill('SIGKILL')
    await d.proc.exited
    rmSync(d.root, { recursive: true, force: true })
  })

  test('`small` whose cache file fails its SHA-256 → no-model with the sentence, zero spawns, cache untouched', async () => {
    const file = join(d!.attachments, 'damaged-cache.weba')
    writeFileSync(file, WEBM)
    const res = await fetch(`${d!.base}/api/fleet/transcribe`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: file, durationMs: 2500, lang: 'pt' }) })
    const body = await res.json() as Record<string, unknown>
    expect(body).toMatchObject({ status: 'unavailable', reason: 'no-model' })
    expect(String(body.message)).toContain('fora do app')
    expect(existsSync(d!.calls)).toBe(false) // the fake whisper was never started
    expect(readFileSync(join(d!.cacheDir, 'small.pt'), 'utf8')).toBe(INCOMPLETE) // nothing re-fetched it
  })

  test('the same file made structurally whole but with the wrong hash is still refused', async () => {
    writeFileSync(join(d!.cacheDir, 'small.pt'), CHECKPOINT)
    const file = join(d!.attachments, 'wrong-hash.weba')
    writeFileSync(file, WEBM)
    const res = await fetch(`${d!.base}/api/fleet/transcribe`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: file, durationMs: 2500 }) })
    expect(await res.json()).toMatchObject({ status: 'unavailable', reason: 'no-model' })
    expect(existsSync(d!.calls)).toBe(false)
  })
})
