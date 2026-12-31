/**
 * chat-public-http.test.ts — the published profile serves the CHAT and nothing of the host, through a
 * real server (child process, own HOME, data dir and tmux server, random port,
 * `AGENTISTICS_EXPOSURE=public`).
 *
 * The assistant is a protocol fixture installed by a child preload, which records prompts and
 * writes a transcript where the CLI would. A separate inherited terminal proves it stays gated.
 * No provider is contacted.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Subprocess } from 'bun'

const SERVER_INDEX = join(import.meta.dir, 'index.ts')
const EX_TEMPFAIL = 75
const BUN = process.execPath

interface Booted { base: string; proc: Subprocess; root: string; work: string; received: string; tmux: string }

/** Prompt box + echo; every line read is appended to `received`, and each one adds a transcript turn. */
const fixtureClaude = (received: string, home: string) => `#!${BUN}
const fs = require('node:fs'), path = require('node:path')
const args = process.argv.slice(2)
if (args.includes('--version')) { console.log('2.1.263 (Claude Code)'); process.exit(0) }
if (args[0] === 'mcp') { fs.appendFileSync(${JSON.stringify(received)}, 'tty-mcp-start\\n'); process.exit(0) }
if (args.includes('--print')) { fs.appendFileSync(${JSON.stringify(received)}, 'tty-print-start\\n'); console.log(JSON.stringify({ type: 'result', result: 'fixture tty reply' })); process.exit(0) }
if (process.env.TMUX) fs.appendFileSync(${JSON.stringify(received)}, 'terminal-start\\n')
const at = args.indexOf('--session-id') >= 0 ? args.indexOf('--session-id') : args.indexOf('--resume')
const id = at >= 0 ? args[at + 1] : 'fixture'
const dir = path.join(${JSON.stringify(home)}, '.claude', 'projects', process.cwd().replace(/[^a-zA-Z0-9]/g, '-'))
fs.mkdirSync(dir, { recursive: true })
const file = path.join(dir, id + '.jsonl')
const turn = (role, text) => fs.appendFileSync(file, JSON.stringify({ type: role, sessionId: id, cwd: process.cwd(), timestamp: new Date().toISOString(), uuid: crypto.randomUUID(), message: { role, content: role === 'user' ? text : [{ type: 'text', text }] } }) + '\\n')
process.stdout.write('fixture ready\\n> ')
let buf = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', d => {
  buf += d
  const lines = buf.split(/[\\r\\n]+/); buf = lines.pop()
  for (const l of lines) {
    if (!l.trim()) continue
    fs.appendFileSync(${JSON.stringify(received)}, l + '\\n')
    turn('user', l); turn('assistant', 'fixture reply')
    process.stdout.write('\\nfixture reply\\n> ')
  }
})
`

async function boot(profile: 'public' | 'local' = 'public', runnerHost = true): Promise<Booted> {
  const root = mkdtempSync(join(tmpdir(), 'chat-public-'))
  const home = join(root, 'home'), data = join(home, '.agentistics'), bin = join(root, 'bin'), work = join(root, 'work'), tmux = join(root, 'tmux')
  for (const d of [data, join(home, '.claude'), bin, work, tmux]) mkdirSync(d, { recursive: true })
  const received = join(root, 'received.txt')
  writeFileSync(received, '')
  writeFileSync(join(data, 'preferences.json'), JSON.stringify({ archiveMode: 'off' }))
  writeFileSync(join(bin, 'claude'), fixtureClaude(received, home), { mode: 0o700 })
  writeFileSync(join(bin, 'codex'), fixtureClaude(received, home), { mode: 0o700 })
  for (let attempt = 0; attempt < 3; attempt++) {
    const port = 20000 + Math.floor(Math.random() * 20000)
    const env: Record<string, string | undefined> = {
      ...process.env, HOME: home, AGENTISTICS_DIR: data, AGENTISTICS_ENGINE: '0', AGENTISTICS_EXPOSURE: profile,
      // The opt-in is set on purpose: `public` must ignore it.
      AGENTISTICS_ALLOW_LOCAL_SHELL: '1', AGENTISTICS_TLS: '', AGENTISTICS_TRUST_PROXY: '', AGENTISTICS_ALLOWED_ORIGINS: '',
      SERVE_STATIC: '0', PORT: String(port), WEB_PORT: String(port), TMUX_TMPDIR: tmux, PATH: `${bin}:/usr/bin:/bin`,
      // The cloud runner's own host: `?all=1` of the chat answers the whole conversation (the history numbers from the start).
      AGX_RUNNER_HOST: runnerHost ? '1' : undefined,
    }
    for (const k of ['AGENTISTICS_FLOWS','TMUX', 'TMUX_PANE', 'AGENTOP_MANAGED_ID', 'CLAUDE_CONFIG_DIR', 'XDG_RUNTIME_DIR']) delete env[k]
    env.PUBLIC_CHAT_RECEIVED = received
    env.PUBLIC_CHAT_WORK = work
    const proc = Bun.spawn([BUN, '--preload', join(import.meta.dir, 'testing/public-chat-preload.fixture.ts'), SERVER_INDEX], { env, cwd: root, stdout: 'ignore', stderr: 'ignore' })
    const base = `http://127.0.0.1:${port}`
    const deadline = Date.now() + 40_000
    while (Date.now() < deadline && proc.exitCode === null) {
      try { if ((await fetch(`${base}/api/health`)).ok) return { base, proc, root, work, received, tmux } } catch { /* not up yet */ }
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
async function shutdown(server: Booted) {
  // The private tmux server this test's sessions live in (its own socket directory, never the user's).
  for (const dir of readdirSync(server.tmux)) {
    for (const socket of readdirSync(join(server.tmux, dir))) {
      Bun.spawnSync(['tmux', '-S', join(server.tmux, dir, socket), 'kill-server'], { env: { PATH: '/usr/bin:/bin' }, stdout: 'ignore', stderr: 'ignore' })
    }
  }
  server.proc.kill('SIGKILL')
  await server.proc.exited
  rmSync(server.root, { recursive: true, force: true })
}
afterAll(async () => { if (s) await shutdown(s) })

const url = (path: string) => `${s!.base}${path}`
const json = (path: string, body: unknown) => fetch(url(path), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
const capabilityRefusal = async (res: Response) => {
  expect(res.status).toBe(403)
  return (await res.json() as { error: string; capability: string })
}
async function until<T>(read: () => Promise<T | undefined> | T | undefined, ms = 30_000): Promise<T> {
  const end = Date.now() + ms
  for (;;) {
    const v = await read()
    if (v !== undefined) return v
    if (Date.now() > end) throw new Error('timed out')
    await Bun.sleep(250)
  }
}
/** An SSE answer read until it says `needle`, then the connection is dropped. */
async function readStream(path: string, needle: string): Promise<string> {
  const abort = new AbortController()
  const timer = setTimeout(() => abort.abort(), 15_000)
  let text = ''
  try {
    const res = await fetch(url(path), { signal: abort.signal })
    expect(res.status).toBe(200)
    const reader = res.body!.getReader()
    while (!text.includes(needle)) {
      const { value, done } = await reader.read()
      if (done) break
      text += new TextDecoder().decode(value)
    }
  } finally {
    clearTimeout(timer)
    abort.abort()
  }
  return text
}

describe('public: the chat works as it does locally', () => {
  let id = ''

  test('the session answer says chat on, shell off', async () => {
    const body = await (await fetch(url('/api/session'))).json() as { capabilities: Record<string, boolean>; chatEnabled: boolean }
    expect(body.capabilities).toMatchObject({ localChat: true, localShell: false, localTranscripts: false, mcpAdmin: false })
    expect(body.chatEnabled).toBe(true)
  })

  test('start a session, see it in the list, send text, read the reply, search it', async () => {
    expect((await fetch(url('/api/fleet/new'))).status).toBe(200)
    const started = await (await json('/api/fleet/new', { harness: 'claude', cwd: s!.work })).json() as { ok: boolean; id?: string; message?: string }
    expect(started).toMatchObject({ ok: true })
    id = started.id!
    await until(async () => {
      const fleet = await (await fetch(url('/api/fleet'))).json() as { sessions?: { id: string }[]; rows?: { id: string }[] }
      return (fleet.rows ?? fleet.sessions ?? []).some(r => r.id === id) ? true : undefined
    })
    const sent = await (await json('/api/fleet/act', { id, action: 'prompt', text: 'hello from a published chat' })).json() as { ok: boolean }
    expect(sent.ok).toBe(true)
    await until(() => readFileSync(s!.received, 'utf8').includes('hello from a published chat') ? true : undefined)
    await until(async () => (await (await fetch(url(`/api/fleet/chat?id=${id}`))).text()).includes('fixture reply') ? true : undefined)
    const whole = await (await fetch(url(`/api/fleet/chat?id=${id}&all=1`))).json() as { turns: { text: string }[]; older?: string }
    expect([whole.turns.some(t => t.text.includes('fixture reply')), whole.older]).toEqual([true, undefined])
    expect((await fetch(url(`/api/fleet/chat-search?id=${id}&q=fixture`))).status).toBe(200)
    expect((await fetch(url(`/api/fleet/skills?id=${id}`))).status).toBe(200)
  }, 90_000)

  test('the pushed list and the pushed conversation stream', async () => {
    expect(await readStream('/api/fleet/events', 'event: snapshot')).toContain('event: snapshot')
    expect(await readStream(`/api/fleet/chat-stream?id=${id}`, 'fixture reply')).toContain('fixture reply')
    expect((await fetch(url('/api/fleet/closed'))).status).toBe(200)
  }, 30_000)

  test('external process rows never reach the public list, events, chat or actions', async () => {
    const list = await (await fetch(url('/api/fleet'))).text()
    expect(list).not.toContain('external:public-fixture')
    expect(await readStream('/api/fleet/events', 'event: snapshot')).not.toContain('external:public-fixture')
    const chat = await fetch(url('/api/fleet/chat?id=external%3Apublic-fixture'))
    expect(await chat.text()).not.toContain('fixture reply')
    for (const action of ['prompt', 'sendNow', 'kill']) {
      expect((await json('/api/fleet/act', { id: 'external:public-fixture', action, text: '!printf external-probe' })).status).toBe(403)
    }
    const resumed = await (await json('/api/fleet/act', { id: 'external:public-fixture', action: 'resume' })).json() as { ok: boolean }
    expect(resumed.ok).toBe(false)
  })

  test('an installed harness without a structured driver is refused without tmux fallback', async () => {
    const before = readFileSync(s!.received, 'utf8')
    const res = await json('/api/fleet/new', { harness: 'codex', cwd: s!.work, localShell: true })
    expect(res.status).toBe(200)
    const out = await res.json() as { ok: boolean; message: string }
    expect(out.ok).toBe(false)
    expect(out.message).toContain('terminal fallback requires localShell')
    expect(readFileSync(s!.received, 'utf8')).toBe(before)
  }, 60_000)

  test('terminal prompts, bang commands, sendNow and broadcasts require shell capability', async () => {
    for (const body of [
      { id: 'terminal-fixture', action: 'prompt', text: '!printf terminal-public-probe' },
      { id: 'terminal-fixture', action: 'sendNow' },
      { id: '', ids: ['terminal-fixture'], action: 'broadcast', text: '!printf terminal-public-probe', confirm: true },
    ]) expect((await capabilityRefusal(await json('/api/fleet/act', body))).capability).toBe('localShell')
    expect(readFileSync(s!.received, 'utf8')).not.toContain('terminal-public-probe')
  })

  test('attach a file, read it back', async () => {
    const form = new FormData()
    form.set('file', new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])], 'shot.png', { type: 'image/png' }))
    form.set('session', id)
    const res = await fetch(url('/api/fleet/attach'), { method: 'POST', headers: { origin: s!.base, 'sec-fetch-site': 'same-origin' }, body: form })
    expect(res.status).toBe(200)
    const out = await res.json() as { ok: boolean; path?: string }
    expect(out.ok).toBe(true)
    expect((await fetch(url(`/api/fleet/attachment?path=${encodeURIComponent(out.path!)}`))).status).toBe(200)
    expect((await fetch(url(`/api/fleet/attachment/by-name?name=${encodeURIComponent(out.path!.split('/').at(-1)!)}`))).status).toBe(200)
  })

  test('permission answer, cancel and the end of the session reach the host verb', async () => {
    for (const action of ['approve', 'interrupt', 'kill', 'resume']) {
      const res = await json('/api/fleet/act', { id, action, choice: 1 })
      expect(res.status).toBe(200)
      expect(typeof (await res.json() as { ok: boolean }).ok).toBe('boolean')
    }
  }, 60_000)

  test('the conversation stream also rides the tab socket; the terminal stream does not', async () => {
    const ws = new WebSocket(`${s!.base.replace('http', 'ws')}/api/stream-mux`, { headers: { origin: s!.base } } as unknown as string[])
    const seen: string[] = []
    ws.onmessage = e => { seen.push(String(e.data)) }
    await new Promise<void>((ok, no) => { ws.onopen = () => ok(); ws.onerror = () => no(new Error('no socket')) })
    ws.send(JSON.stringify({ op: 'sub', sid: 1, url: `/api/fleet/chat-stream?id=${id}` }))
    ws.send(JSON.stringify({ op: 'sub', sid: 2, url: `/api/fleet/stream?id=${id}` }))
    await until(() => seen.some(m => m.includes('"sid":1') && m.includes('fixture reply')) && seen.some(m => m.includes('"sid":2')) ? true : undefined, 15_000)
      .catch(() => { throw new Error(`socket said: ${seen.join(' | ').slice(0, 600)}`) })
    ws.close()
    const terminal = seen.filter(m => m.includes('"sid":2')).join('\n')
    expect(terminal).toContain('403')
    expect(terminal).not.toContain('fixture')
  }, 30_000)
})

describe('the whole conversation is the cloud runner host’s alone', () => {
  /** A session with more turns than the view's window (MAX_TURNS), and what the two reads of it answer. */
  async function longChat(server: Booted) {
    const post = (path: string, body: unknown) => fetch(`${server.base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    const started = await (await post('/api/fleet/new', { harness: 'claude', cwd: server.work })).json() as { ok: boolean; id: string }
    expect(started.ok).toBe(true)
    await until(async () => (await (await fetch(`${server.base}/api/fleet`)).text()).includes(started.id) ? true : undefined)
    expect((await (await post('/api/fleet/act', { id: started.id, action: 'prompt', text: 'bulk 500' })).json() as { ok: boolean }).ok).toBe(true)
    const read = async (query: string) => await (await fetch(`${server.base}/api/fleet/chat?id=${started.id}${query}`)).json() as { turns: { text: string }[]; older?: string }
    await until(async () => (await read('')).turns.some(t => t.text === 'line 499') ? true : undefined)
    return { view: await read(''), all: await read('&all=1') }
  }

  test('on the runner’s host `all=1` answers every turn from the first', async () => {
    const { view, all } = await longChat(s!)
    expect(view.older).toBeDefined()
    expect(view.turns.length).toBeLessThan(500)
    expect(all.older).toBeUndefined()
    expect(all.turns.length).toBeGreaterThanOrEqual(502)
    expect(all.turns.some(t => t.text === 'bulk 500')).toBe(true)
  }, 90_000)

  test('anywhere else the parameter means nothing: the same window as without it', async () => {
    const other = await boot('public', false)
    try {
      const { view, all } = await longChat(other)
      expect(view.older).toBeDefined()
      expect(all.older).toBe(view.older!)
      expect(all.turns.length).toBe(view.turns.length)
    } finally { await shutdown(other) }
  }, 150_000)
})

describe('public: every host door stays shut', () => {
  test('the old direct chat route is gone: it starts nothing on public or on local', async () => {
    const before = readFileSync(s!.received, 'utf8')
    expect((await json('/api/chat-tty', { message: 'tty probe', harness: 'claude' })).status).not.toBe(200)
    expect(readFileSync(s!.received, 'utf8')).toBe(before)
    const local = await boot('local')
    try {
      const res = await fetch(`${local.base}/api/chat-tty`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ message: 'tty probe', harness: 'claude' }) })
      expect(res.status).toBe(404)
      expect(readFileSync(local.received, 'utf8')).not.toContain('tty-print-start')
    } finally { await shutdown(local) }
  }, 90_000)
  test('prompt with task registration requires shell capability', async () => {
    const started = await (await json('/api/fleet/new', { harness: 'claude', cwd: s!.work })).json() as { id: string }
    const res = await json('/api/fleet/act', { id: started.id, action: 'prompt', text: 'hello', asTask: {} })
    expect((await capabilityRefusal(res)).capability).toBe('localShell')
  }, 30_000)
  const GETS = [
    '/api/fleet/stream?id=x', '/api/fleet/input?id=x', '/api/fleet/attach?id=x', '/api/fleet/snapshot',
    '/api/fleet/tree?session=x', '/api/fleet/file?id=x&path=/etc/passwd', '/api/fleet/media?id=x&path=/etc/passwd',
    '/api/fleet/viewed?id=x&path=/etc/passwd', '/api/fleet/artifacts?id=x', '/api/fleet/step?id=x&ref=1',
    '/api/fleet/subagents?id=x', '/api/fleet/workflows?id=x', '/api/fleet/anything-added-later',
    '/api/shell/stream?id=x', '/api/shell/input?id=x',
    '/api/claude-sessions', '/api/codex-sessions', '/api/gemini-sessions', '/api/copilot-sessions', '/api/nay-sessions',
    '/api/mcp/servers',
  ]
  for (const path of GETS) {
    test(`GET ${path} → 403`, async () => {
      expect((await capabilityRefusal(await fetch(url(path)))).error).toBe('capability_disabled')
    })
  }
  const POSTS = ['/api/exec', '/api/shell/open', '/api/fleet/resize', '/api/fleet/transcribe', '/api/fleet/switch-account', '/api/harnesses/claude/install', '/api/upgrade']
  for (const path of POSTS) {
    test(`POST ${path} → 403`, async () => {
      expect((await capabilityRefusal(await json(path, { command: 'id', id: 'x' }))).error).toBe('capability_disabled')
    })
  }
  for (const action of ['terminal', 'task', 'deleteTask']) {
    test(`the fleet verb "${action}" needs localShell`, async () => {
      expect(await capabilityRefusal(await json('/api/fleet/act', { id: 'x', action, text: 'x' }))).toEqual({ error: 'capability_disabled', capability: 'localShell' })
    })
  }
})
