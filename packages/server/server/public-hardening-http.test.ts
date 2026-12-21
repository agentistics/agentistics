/**
 * public-hardening-http.test.ts — VM-EDGE 3.2, through real servers (child process, own HOME and data dir,
 * random port):
 *
 * - `PUT /api/preferences` (and the host keys behind `/api/user-prefs`) on a server WITHOUT `localShell`
 *   refuses to CHANGE any host field with 403 before writing, and still saves interface choices;
 * - `chatEnabled=false` closes opening, resuming, forking and sending on the fleet, in every profile,
 *   while reading stays.
 *
 * No assistant is started: every refusal here happens before a spawn, so there is no CLI to fake.
 */
import { afterAll, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Subprocess } from 'bun'

const SERVER_INDEX = join(import.meta.dir, 'index.ts')
const EX_TEMPFAIL = 75
const BUN = process.execPath

interface Booted { base: string; proc: Subprocess; root: string; prefs: string }
const booted: Booted[] = []

async function boot(profile: 'public' | 'local', seed: Record<string, unknown>): Promise<Booted> {
  const root = mkdtempSync(join(tmpdir(), 'public-hardening-'))
  const home = join(root, 'home'), data = join(home, '.agentistics'), bin = join(root, 'bin'), tmux = join(root, 'tmux')
  for (const d of [data, join(home, '.claude'), bin, tmux]) mkdirSync(d, { recursive: true })
  const prefs = join(data, 'preferences.json')
  writeFileSync(prefs, JSON.stringify(seed))
  for (let attempt = 0; attempt < 3; attempt++) {
    const port = 20000 + Math.floor(Math.random() * 20000)
    const env: Record<string, string | undefined> = {
      ...process.env, HOME: home, AGENTISTICS_DIR: data, AGENTISTICS_ENGINE: '0', AGENTISTICS_EXPOSURE: profile,
      AGENTISTICS_ALLOW_LOCAL_SHELL: '1', AGENTISTICS_TLS: '', AGENTISTICS_TRUST_PROXY: '', AGENTISTICS_ALLOWED_ORIGINS: '',
      SERVE_STATIC: '0', PORT: String(port), WEB_PORT: String(port), TMUX_TMPDIR: tmux, PATH: `${bin}:/usr/bin:/bin`,
    }
    for (const k of ['AGENTISTICS_FLOWS', 'TMUX', 'TMUX_PANE', 'AGENTOP_MANAGED_ID', 'CLAUDE_CONFIG_DIR', 'XDG_RUNTIME_DIR']) delete env[k]
    const proc = Bun.spawn([BUN, SERVER_INDEX], { env, cwd: root, stdout: 'ignore', stderr: 'ignore' })
    const base = `http://127.0.0.1:${port}`
    const deadline = Date.now() + 40_000
    while (Date.now() < deadline && proc.exitCode === null) {
      try {
        if ((await fetch(`${base}/api/health`)).ok) { const b = { base, proc, root, prefs }; booted.push(b); return b }
      } catch { /* not up yet */ }
      await Bun.sleep(200)
    }
    proc.kill()
    await proc.exited
    if (proc.exitCode !== EX_TEMPFAIL) break
  }
  rmSync(root, { recursive: true, force: true })
  throw new Error('the server did not come up')
}

afterAll(async () => {
  for (const s of booted.splice(0)) {
    s.proc.kill('SIGKILL')
    await s.proc.exited
    rmSync(s.root, { recursive: true, force: true })
  }
})

const post = (s: Booted, path: string, body: unknown) =>
  fetch(`${s.base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
const put = (s: Booted, path: string, body: unknown) =>
  fetch(`${s.base}${path}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
const stored = (s: Booted) => JSON.parse(readFileSync(s.prefs, 'utf8')) as Record<string, unknown>

const SEED = { archiveMode: 'consolidate', scanRoots: ['/seed'], chatEnabled: false, chatWorkingDir: '/tmp', theme: 'dark', backup: { schedule: 'off' } }

describe('public: PUT /api/preferences', () => {
  test('changing a host field is a 403 localShell and NOTHING is written', async () => {
    const s = await boot('public', SEED)
    const before = readFileSync(s.prefs, 'utf8')
    for (const patch of [{ scanRoots: ['/etc'] }, { archiveMode: 'full' }, { chatEnabled: true }, { backup: { schedule: 'daily', destDir: '/tmp/x' } },
      { browserEnabled: true }, { chatWorkingDir: '/elsewhere' }, { handoffConfig: { x: 1 } }, { notAKnownKey: 1 }, { chatResponder: 'own-agent' }, { billing: { accounts: [] } }, { chatHarness: 'codex' }, { chatModel: 'x' }, { chatEffort: 'high' }, { opencodePlan: 'go' }]) {
      const res = await put(s, '/api/preferences', patch)
      expect(res.status, JSON.stringify(patch)).toBe(403)
      expect(await res.json()).toMatchObject({ error: 'capability_disabled', capability: 'localShell' })
    }
    // Mixed: one interface choice beside one host change still refuses the whole write.
    expect((await put(s, '/api/preferences', { theme: 'light', scanRoots: ['/etc'] })).status).toBe(403)
    expect(readFileSync(s.prefs, 'utf8')).toBe(before)
  }, 60_000)

  test('the page re-sends the whole document it read: interface choices save, the echoed host fields do not matter', async () => {
    const s = await boot('public', SEED)
    const doc = await (await fetch(`${s.base}/api/preferences`)).json() as Record<string, unknown>
    expect(doc.scanRoots).toEqual(['/seed'])
    const res = await put(s, '/api/preferences', { ...doc, theme: 'light', lang: 'pt' })
    expect(res.status).toBe(200)
    expect(stored(s)).toMatchObject({ theme: 'light', lang: 'pt', scanRoots: ['/seed'], chatEnabled: false, archiveMode: 'consolidate' })
  }, 60_000)

  test('/api/user-prefs: the host keys it carries (chatWorkingDir, chatMcpEnabled) are refused, theme is not', async () => {
    const s = await boot('public', SEED)
    expect((await put(s, '/api/user-prefs', { chatMcpEnabled: true })).status).toBe(403)
    expect((await put(s, '/api/user-prefs', { chatResponder: 'own-agent' })).status).toBe(403)
    expect((await put(s, '/api/user-prefs', { chatResponder: 'own-agent', chatWorkingDir: '/tmp' })).status).toBe(403)
    expect(stored(s).chatMcpEnabled).toBeUndefined()
    expect((await put(s, '/api/user-prefs', { theme: 'light' })).status).toBe(200)
    expect(stored(s).theme).toBe('light')
  }, 60_000)

  test('ui.muteWorkers is host through both preference routes; other ui choices remain writable', async () => {
    const s = await boot('public', { ...SEED, ui: { muteWorkers: true, taskBoard: 'a' } })
    expect((await put(s, '/api/preferences', { ui: { muteWorkers: false, taskBoard: 'a' } })).status).toBe(403)
    expect((await put(s, '/api/preferences', { ui: { taskBoard: 'a' } })).status).toBe(403)
    expect((await put(s, '/api/user-prefs', { muteWorkers: false })).status).toBe(403)
    expect((await put(s, '/api/user-prefs', { sessionRoles: { a: 'leader' } })).status).toBe(403)
    expect((await put(s, '/api/user-prefs', { floatingPanels: { v: 1 } })).status).toBe(200)
    expect((await put(s, '/api/preferences', { ui: { muteWorkers: true, forgottenSessionRows: ['x'] } })).status).toBe(403)
    expect((await put(s, '/api/user-prefs', { muteWorkers: true })).status).toBe(200)
    expect((await put(s, '/api/user-prefs', { taskBoard: 'b' })).status).toBe(200)
    expect((await put(s, '/api/preferences', { ui: { muteWorkers: true, taskBoard: 'c' } })).status).toBe(200)
    expect(stored(s).ui).toEqual({ muteWorkers: true, taskBoard: 'c' })
  }, 60_000)

  test('mutedSessions, sessionGroups and finishedTasks are host policy through both preference routes', async () => {
    const s = await boot('public', { ...SEED, mutedSessions: ['a'], sessionGroups: [], finishedTasks: [] })
    for (const patch of [{ mutedSessions: ['a', 'b'] }, { sessionGroups: [{ id: 'g', name: 'x', members: [] }] }, { finishedTasks: ['x'] }]) {
      expect((await put(s, '/api/preferences', patch)).status, JSON.stringify(patch)).toBe(403)
    }
    expect((await put(s, '/api/user-prefs', { mutedSessions: ['a', 'b'] })).status).toBe(403)
    expect((await put(s, '/api/user-prefs', { sessionGroups: [{ id: 'g', name: 'x', members: [] }] })).status).toBe(403)
    expect((await put(s, '/api/user-prefs', { mutedSessions: ['a'] })).status).toBe(200)
    expect(stored(s)).toMatchObject({ mutedSessions: ['a'], sessionGroups: [], finishedTasks: [] })
  }, 60_000)
})

describe('local: the same PUT is unchanged (it has localShell)', () => {
  test('a host field changes', async () => {
    const s = await boot('local', SEED)
    expect((await put(s, '/api/preferences', { scanRoots: ['/etc'] })).status).toBe(200)
    expect(stored(s).scanRoots).toEqual(['/etc'])
  }, 60_000)
})

for (const profile of ['public', 'local'] as const) {
  describe(`${profile}: chatEnabled=false closes the fleet chat`, () => {
    const closed = async (res: Response) => {
      expect(res.status).toBe(403)
      const body = await res.json() as { message: string; error: string; reason: string }
      expect(body).toMatchObject({ ok: false, message: 'chat_disabled', error: 'chat_disabled' })
      expect(body.reason).toContain('chatEnabled=false')
    }

    test('open: new, spawn, nay, upload', async () => {
      const s = await boot(profile, SEED)
      await closed(await post(s, '/api/fleet/new', { harness: 'claude', cwd: s.root, prompt: 'hi' }))
      await closed(await post(s, '/api/fleet/spawn', { reopenFell: true }))
      await closed(await post(s, '/api/fleet/nay', {}))
      const form = new FormData()
      form.append('file', new File(['x'], 'x.txt', { type: 'text/plain' }))
      await closed(await fetch(`${s.base}/api/fleet/attach`, { method: 'POST', body: form, headers: { 'X-Agentistics-Request': '1' } }))
    }, 60_000)

    test('act: prompt, sendNow, broadcast, resume, reopenFell, fork, structured, terminal', async () => {
      const s = await boot(profile, SEED)
      for (const action of ['prompt', 'sendNow', 'broadcast', 'resume', 'reopenFell', 'fork', 'structured', 'terminal']) {
        await closed(await post(s, '/api/fleet/act', { action, id: 'nobody', ids: ['nobody'], text: 'hi' }))
      }
    }, 60_000)

    test('act approve: free text is refused, an option number is not', async () => {
      const s = await boot(profile, SEED)
      await closed(await post(s, '/api/fleet/act', { action: 'approve', id: 'nobody', choice: 3, text: 'run this instead' }))
      const res = await post(s, '/api/fleet/act', { action: 'approve', id: 'nobody', choice: 1 })
      expect((await res.json() as { message?: string }).message).not.toBe('chat_disabled')
    }, 60_000)

    if (profile === 'local') test('terminal input upgrade is refused while chat is off', async () => {
      const s = await boot(profile, SEED)
      await closed(await fetch(`${s.base}/api/fleet/input?id=nobody`, { headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==' } }))
    }, 60_000)

    test('reading stays, and a verb that opens nothing is not the switch\'s to refuse', async () => {
      const s = await boot(profile, SEED)
      expect((await fetch(`${s.base}/api/fleet`)).status).toBe(200)
      expect((await fetch(`${s.base}/api/fleet/closed`)).status).toBe(200)
      const res = await post(s, '/api/fleet/act', { action: 'rename', id: 'nobody', text: 'x' })
      expect((await res.json() as { message?: string }).message).not.toBe('chat_disabled')
    }, 60_000)
  })
}

describe('the switch back on', () => {
  test('with chatEnabled absent the same verbs are not refused by the switch', async () => {
    const s = await boot('local', { archiveMode: 'consolidate' })
    const res = await post(s, '/api/fleet/act', { action: 'prompt', id: 'nobody', text: 'hi' })
    expect((await res.json() as { message?: string }).message).not.toBe('chat_disabled')
  }, 60_000)
})
