import { beforeEach, describe, expect, test } from 'bun:test'
import { text, handleCloudRoute, forgetCloudStatus, openableUrl, readCloudAccount, type CloudRoutesDeps } from './cloud-routes'
import { destinationOf } from './cloud/backup-ops'
import { loopbackRequest, vaultRequestAllowed } from './vault/http'
import { writeBackupToCloud } from './cli-backup'
import { readPreferences } from './preferences'
import { readBackupPrefs } from './cli-backup'
import { routeCapability } from './capability-guard'
import { RUN_INTENT_TEXT } from './cloud/run-intent'
import type { CallerVerdict } from './browser/browser-caller'

const calls: { op: string; header: Record<string, unknown> }[] = []
const opened: string[] = []
let confirmed = 0
let remote = false
let remoteSessionsOn = false
let runIntentCode: string | null = null
let uiLang: 'pt' | 'en' = 'en'
let startedUrl = ''
let accountExtra: Record<string, unknown> = {}
let loginUrl = 'https://login.example/authorize?request_uri=x'

const deps = (): CloudRoutesDeps => ({
  ask: async (req) => {
    calls.push({ op: req.op, header: req })
    if (req.op === 'cloud-run-intent' && runIntentCode) return { ok: false, code: runIntentCode, sentence: 'must-not-echo', pc: 'must-not-echo', k: 'must-not-echo' }
    if (req.op === 'cloud-status') return { ok: true, connected: true, cloudUrl: 'https://c.example', machine: { id: 'm1', name: 'box', os: 'wsl', pairedAt: '2026-11-01T00:00:00Z', flows: { backup: true }, plan: { id: 'pro', backup: { usedBytes: 5, quotaBytes: 10 } } } }
    if (req.op === 'cloud-keys-status') return { ok: true, local: true, cloud: true, workspaceId: 'w', fingerprint: 'f', confirmedDestination: 'https://c.example|w|f', wordsPending: true, wordsToastAt: null, waitingForKey: false }
    if (req.op === 'cloud-backup-notices') return { ok: true, notices: [
      { step: 'machine_paired', machineId: 'm2', machineName: 'mac', os: 'macos', createdAt: '2026-11-02T00:00:00Z' },
      { step: 'machine_paired', machineId: 'm1', machineName: 'box', os: 'wsl', createdAt: '2026-11-01T00:00:00Z' },
      { step: 'recovery', machineId: 'm1' },
    ] }
    if (req.op === 'cloud-account') return {
      ok: true,
      account: { email: 'owner@example.com', emailMasked: 'o***@example.com', plan: 'pro', usage: { bytes: 7, quotaBytes: 20 }, signInMethods: ['github'], ...accountExtra },
      computers: { manageUrl: 'https://c.example/conta#maquinas', computers: [{ id: 'm1', name: 'box', os: 'wsl', lastSeenAt: 'x', lastBackupAt: null, thisMachine: true }, { id: 'm2', name: 'mac', os: 'macos', lastSeenAt: 'x', lastBackupAt: '2026-11-02T00:00:00Z', thisMachine: false }] },
    }
    return { ok: true }
  },
  confirm: async () => { confirmed++; return { ok: true } },
  gated: async (op, header, confirm) => { calls.push({ op, header }); await confirm(); return { ok: true, handle: 'h', words: ['a'], positions: [1] } },
  login: {
    start: async (o: { remote: boolean; url: string }) => { remote = o.remote; startedUrl = o.url; return { id: '00000000-0000-0000-0000-000000000000', phase: 'browser', startedAt: 0, expiresAt: 1 } },
    get: () => ({ id: '00000000-0000-0000-0000-000000000000', phase: 'browser', startedAt: 0, expiresAt: 1, authorizationUrl: loginUrl }),
    useCode: async () => null,
    cancel: () => true,
  } as never,
  openUrl: async (u) => { opened.push(u); return true },
  lang: () => uiLang,
  allowed: (req, host, origins) => vaultRequestAllowed(req, host, origins),
  loopback: (req, peer, o) => loopbackRequest(req, peer, o),
  preferences: readPreferences,
  backup: async () => ({ toCloud: readBackupPrefs(await readPreferences()).toCloud, schedule: 'off', atHour: null, lastAt: null, cloudActive: false, reason: null, githubRepo: null }),
  setToCloud: writeBackupToCloud,
  remoteSessions: { get: async () => remoteSessionsOn, set: async (on) => { remoteSessionsOn = on } },
  destinationOf,
})

const HOST = '127.0.0.1:48000'
function call(path: string, opts: { method?: string; body?: unknown; host?: string; peer?: string; headers?: Record<string, string>; caller?: () => CallerVerdict | Promise<CallerVerdict> } = {}) {
  const host = opts.host ?? HOST
  const method = opts.method ?? (opts.body === undefined ? 'GET' : 'POST')
  const req = new Request(`http://${host}${path}`, {
    method,
    headers: {
      host, ...(method !== 'GET' ? { 'content-type': 'application/json', origin: `http://${host}`, 'sec-fetch-site': 'same-origin' } : {}), ...opts.headers,
    },
    ...(method !== 'GET' ? { body: JSON.stringify(opts.body ?? {}) } : {}),
  })
  return handleCloudRoute(req, new URL(req.url), { cors: {}, peer: opts.peer ?? '127.0.0.1', origins: { allowlist: [], dev: false }, caller: opts.caller ?? (() => ({ kind: 'person', via: 'process', pid: 1 })) }, deps())
}

test('local Run on creates only an encrypted Cloud intent, opens its link, and enforces the switch and provenance', async () => {
  remoteSessionsOn = true
  const response = await call('/api/cloud/run-intents', { body: { machine: 'mac', harness: 'claude', projectId: '-home-private', mode: 'bypass' } })
  expect(response?.status).toBe(200)
  const value = await response!.json() as { link: string }
  expect(value.link).toContain('https://c.example/app/rodar#i=')
  expect(opened.at(-1)).toBe(value.link)
  const intent = calls.find(c => c.op === 'cloud-run-intent')!.header.intent as Record<string, unknown>
  expect(Object.keys(intent).sort()).toEqual(['harness', 'intentId', 'machineId', 'mode', 'pc'])
  expect(intent.mode).toBe('ask')
  expect(JSON.stringify(intent)).not.toContain('-home-private')
  expect((await call('/api/cloud/run-intents', { body: { machine: 'mac', harness: 'claude', projectId: '-home-private', prompt: 'no' } }))?.status).toBe(400)
  expect((await call('/api/cloud/run-intents', { body: { machine: 'mac', harness: 'claude', projectId: '-home-private' }, peer: '192.0.2.1' }))?.status).toBe(403)
  remoteSessionsOn = false
  expect((await call('/api/cloud/run-intents', { body: { machine: 'mac', harness: 'claude', projectId: '-home-private' } }))?.status).toBe(409)
  expect(calls.filter(c => c.op === 'cloud-run-intent')).toHaveLength(1)
})

test('Run on the Cloud: a browser confirmation is asked for, with no keys and no machine; the doors are the same', async () => {
  remoteSessionsOn = true
  const response = await call('/api/cloud/run-intents', { body: { target: 'cloud', harness: 'claude', mode: 'ask', repo: 'acme/app' } })
  expect(response?.status).toBe(200)
  const value = await response!.json() as { link: string; sentence: string }
  expect(value.sentence).toBe(RUN_INTENT_TEXT.en.confirm)
  expect(opened.at(-1)).toBe(value.link)
  const intent = calls.find(c => c.op === 'cloud-run-intent')!.header.intent as Record<string, unknown>
  expect(Object.keys(intent).sort()).toEqual(['harness', 'intentId', 'mode', 'pc', 'repo', 'target'])
  for (const extra of [{ keyIds: ['k'] }, { machine: 'mac' }, { repo: 1 }, { mode: 'root' }]) {
    expect((await call('/api/cloud/run-intents', { body: { target: 'cloud', harness: 'claude', ...extra } }))?.status).toBe(400)
  }
  expect((await call('/api/cloud/run-intents', { body: { target: 'cloud', harness: 'claude' }, peer: '192.0.2.1' }))?.status).toBe(403)
  remoteSessionsOn = false
  expect((await call('/api/cloud/run-intents', { body: { target: 'cloud', harness: 'claude' } }))?.status).toBe(409)
  expect(calls.filter(c => c.op === 'cloud-run-intent')).toHaveLength(1)
})

beforeEach(() => { calls.length = 0; opened.length = 0; startedUrl = ''; accountExtra = {}; confirmed = 0; runIntentCode = null; uiLang = 'en'; forgetCloudStatus(); process.env.AGENTISTICS_CLOUD_URL = 'https://c.example' })

for (const lang of ['pt', 'en'] as const) for (const code of ['invalid_body', 'unknown_machine', 'intent_exists', 'too_many_intents', 'project_too_long'] as const) test(`Run on inline refusal ${code} is localized (${lang})`, async () => {
  uiLang = lang
  remoteSessionsOn = true
  runIntentCode = code
  const response = await call('/api/cloud/run-intents', { body: { machine: 'mac', harness: 'codex', projectId: code === 'project_too_long' ? 'a'.repeat(129) : '-home-project' } })
  expect(response!.status).toBe(409)
  expect(await response!.json()).toEqual({ ok: false, code, sentence: RUN_INTENT_TEXT[lang][code] })
  expect(opened).toEqual([])
})

for (const lang of ['pt', 'en'] as const) for (const code of ['used', 'confirm_in_progress', 'invalid_body'] as const) test(`Run on the Cloud refusal ${code} has its own words (${lang})`, async () => {
  uiLang = lang
  remoteSessionsOn = true
  runIntentCode = code
  const response = await call('/api/cloud/run-intents', { body: { target: 'cloud', harness: 'claude' } })
  expect(response!.status).toBe(409)
  expect(await response!.json()).toEqual({ ok: false, code, sentence: RUN_INTENT_TEXT[lang][code] })
  expect(RUN_INTENT_TEXT[lang][code]).not.toBe(RUN_INTENT_TEXT[lang].failed)
  expect(opened).toEqual([])
})

for (const lang of ['pt', 'en'] as const) test(`Run on the Cloud with a repository that is not owner/name is refused here, in its own words (${lang})`, async () => {
  uiLang = lang
  remoteSessionsOn = true
  const response = await call('/api/cloud/run-intents', { body: { target: 'cloud', harness: 'claude', repo: 'https://github.com/acme/app' } })
  expect(response!.status).toBe(400)
  expect(await response!.json()).toEqual({ ok: false, code: 'invalid_repo', sentence: RUN_INTENT_TEXT[lang].invalid_repo, field: 'repo' })
  expect(calls.filter(c => c.op === 'cloud-run-intent')).toEqual([])
  expect(opened).toEqual([])
})

describe('/api/cloud/remote-sessions (D2)', () => {
  test('OFF by default; only this computer\'s own page can turn it on; a non-boolean is refused', async () => {
    remoteSessionsOn = false
    expect(await (await call('/api/cloud/remote-sessions'))!.json()).toEqual({ ok: true, on: false })
    const away = await call('/api/cloud/remote-sessions', { body: { on: true }, peer: '192.168.0.20', host: '192.168.0.5:48000' })
    expect(away!.status).toBe(403)
    expect(remoteSessionsOn).toBe(false)
    expect((await call('/api/cloud/remote-sessions', { body: { on: 'yes' } }))!.status).toBe(400)
    expect((await call('/api/cloud/remote-sessions', { body: { on: true } }))!.status).toBe(200)
    expect(remoteSessionsOn).toBe(true)
  })
})

describe('who may write the local routes (A-1)', () => {
  const ID = '00000000-0000-0000-0000-000000000000'
  // Each body is one the route accepts from the person, so a missing guard shows as a 200 and a side effect.
  const writes: [string, unknown][] = [
    ['/api/cloud/remote-sessions', { on: true }],
    ['/api/cloud/consent', { flow: 'metrics', on: true }],
    ['/api/cloud/logout', {}],
    ['/api/cloud/destination', { mode: 'off' }],
    ['/api/cloud/run-intents', { machine: 'mac', harness: 'claude', projectId: '-home-p' }],
    ['/api/cloud/login', {}],
    [`/api/cloud/login/${ID}/code`, {}],
    [`/api/cloud/login/${ID}/open`, {}],
    [`/api/cloud/login/${ID}/cancel`, {}],
    ['/api/cloud/manage/open', {}],
    ['/api/cloud/words', {}],
    ['/api/cloud/keys/recover', { words: 'a b c' }],
    ['/api/cloud/confirm', {}],
    ['/api/cloud/words/confirm', { handle: 'h', typed: ['a'] }],
  ]
  const session = (): CallerVerdict => ({ kind: 'session', pid: 1, managedId: 'x' })
  const unread: (() => CallerVerdict | Promise<CallerVerdict>)[] = [
    () => ({ kind: 'unknown', reason: 'pid-not-found' }),
    () => { throw new Error('boom') },
    () => Promise.reject(new Error('boom')),
  ]

  /** Nothing was asked of the service, switched, saved or opened. */
  async function untouched(): Promise<void> {
    expect({ calls, opened, confirmed, remoteSessionsOn, startedUrl }).toEqual({ calls: [], opened: [], confirmed: 0, remoteSessionsOn: false, startedUrl: '' })
    expect(await readPreferences()).toEqual(before)
  }
  let before: Awaited<ReturnType<typeof readPreferences>>
  beforeEach(async () => { remoteSessionsOn = false; await writeBackupToCloud('auto'); before = await readPreferences() })

  for (const [path, body] of writes) {
    test(`${path}: a session is refused and nothing happens`, async () => {
      for (const lang of ['en', 'pt'] as const) {
        uiLang = lang
        const res = (await call(path, { body, caller: session }))!
        const json = await res.json() as { code: string; error: string; sentence: string }
        expect([res.status, json.code, json.error]).toEqual([403, 'session_cannot_write', 'session_cannot_write'])
        expect(json.sentence).toStartWith(lang === 'pt' ? 'Uma sessão' : 'A session')
      }
      await untouched()
    })

    test(`${path}: a session is refused for a write method other than POST`, async () => {
      for (const method of ['DELETE', 'PUT', 'PATCH']) {
        const res = (await call(path, { method, body, caller: session }))!
        expect([method, res.status, (await res.json() as { code: string }).code]).toEqual([method, 403, 'session_cannot_write'])
      }
      await untouched()
    })

    test(`${path}: a caller that cannot be identified is refused`, async () => {
      for (const caller of unread) {
        const res = (await call(path, { body, caller }))!
        expect([res.status, (await res.json() as { code: string }).code]).toEqual([403, 'caller_unidentified'])
      }
      await untouched()
    })

    test(`${path}: the person passes`, async () => {
      remoteSessionsOn = path === '/api/cloud/run-intents'
      const res = (await call(path, { body }))!
      // Past the guard: some routes answer 404 here (no code to use, no manage URL read yet).
      expect(res.status).not.toBe(403)
    })
  }

  test('reads are not asked', async () => {
    let asked = 0
    const caller = () => { asked++; return session() }
    for (const path of ['/api/cloud/status', '/api/cloud/remote-sessions', `/api/cloud/login/${ID}`]) {
      expect((await call(path, { caller }))!.status).toBe(200)
    }
    expect(asked).toBe(0)
  })
})

describe('/api/cloud', () => {
  test('is registered as host power', () => {
    expect(routeCapability('/api/cloud/status')).toBe('localShell')
    expect(routeCapability('/api/cloud/login')).toBe('localShell')
  })

  test('a cross-site POST is refused before anything happens', async () => {
    const r = await call('/api/cloud/logout', { body: {}, headers: { 'content-type': 'text/plain' } })
    expect(r!.status).toBe(403)
    const s = await call('/api/cloud/logout', { body: {}, headers: { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' } })
    expect(s!.status).toBe(403)
    expect(calls).toEqual([])
  })

  test('sign-in from another device is remote (device flow); from this computer it is not', async () => {
    await call('/api/cloud/login', { body: {} })
    expect(remote).toBe(false)
    await call('/api/cloud/login', { body: {}, peer: '192.168.0.20', host: '192.168.0.5:48000' })
    expect(remote).toBe(true)
    await call('/api/cloud/login', { body: {}, host: 'agentop.tailnet.example' })
    expect(remote).toBe(true)
  })

  test('with no URL configured, sign-in goes to the default account page; a paired Cloud stays; status touches nothing', async () => {
    delete process.env.AGENTISTICS_CLOUD_URL
    const prefs = await readPreferences()
    if (prefs.cloud?.url) return // the machine running the test has its own setting: nothing to prove here
    const s = await (await call('/api/cloud/status'))!.json() as { configured: boolean }
    expect(s.configured).toBe(true)
    await call('/api/cloud/login', { body: {} })
    // The fake service says it is paired with https://c.example: that wins over the default.
    expect(startedUrl).toBe('https://c.example')
  })

  test('capabilities and a pending recovery reach the page; absent stays absent', async () => {
    accountExtra = { capabilities: ['account', 'bugreport'], recoveryPendingUntil: '2099-01-01T00:00:00Z' }
    let st = await (await call('/api/cloud/status'))!.json() as { account: Record<string, unknown>; backup: { cloudActive: boolean; reason: string | null } }
    expect(st.account.capabilities).toEqual(['account', 'bugreport'])
    expect(st.account.recoveryPendingUntil).toBe('2099-01-01T00:00:00Z')
    expect(st.backup).toMatchObject({ cloudActive: false, reason: 'no-capability' })
    forgetCloudStatus()
    accountExtra = {}
    st = await (await call('/api/cloud/status'))!.json() as typeof st
    expect(st.account).not.toHaveProperty('capabilities')
    expect(st.backup.reason).toBeNull()
  })

  test('the destination is ONE value: backup.toCloud', async () => {
    const r = await call('/api/cloud/destination', { body: { mode: 'off' } })
    expect(r!.status).toBe(200)
    expect(readBackupPrefs(await readPreferences()).toCloud).toBe('off')
    const status = await (await call('/api/cloud/status'))!.json() as { backup: { toCloud: string } }
    expect(status.backup.toCloud).toBe('off')
    await call('/api/cloud/destination', { body: { mode: 'auto' } })
    expect(readBackupPrefs(await readPreferences()).toCloud).toBe('auto')
    expect((await call('/api/cloud/destination', { body: { mode: 'everywhere' } }))!.status).toBe(400)
  })

  test('consent: only the three switches a machine may switch on are offered', async () => {
    expect((await call('/api/cloud/consent', { body: { flow: 'metrics', on: false } }))!.status).toBe(200)
    expect(calls.at(-1)!.header).toMatchObject({ op: 'cloud-consent-set', flow: 'metrics', on: false })
    for (const flow of ['remoteAccess', 'sessionSync', 'x']) expect((await call('/api/cloud/consent', { body: { flow, on: true } }))!.status).toBe(400)
  })

  test('the manage page is opened from what the Cloud said, never from the request', async () => {
    await call('/api/cloud/status')
    await call('/api/cloud/manage/open', { body: { url: 'https://evil.example' } })
    expect(opened).toEqual(['https://c.example/conta'])
  })

  test('words and key recovery ask the vault, and only from this computer', async () => {
    const away = { peer: '192.168.0.20', host: '192.168.0.5:48000', body: {} }
    expect((await call('/api/cloud/words', away))!.status).toBe(403)
    expect((await call('/api/cloud/keys/recover', { ...away, body: { words: 'a b' } }))!.status).toBe(403)
    expect(calls).toEqual([])
    expect((await call('/api/cloud/words', { body: {} }))!.status).toBe(200)
    expect(calls.map((c) => c.op)).toEqual(['cloud-keys-words-begin'])
    expect(confirmed).toBe(1)
    await call('/api/cloud/keys/recover', { body: { words: '  one two  ' } })
    expect(calls.at(-1)).toMatchObject({ op: 'cloud-keys-recover', header: { words: 'one two' } })
  })

  test('the opener takes only the current sign-in URL, https or this computer, from this computer', async () => {
    const path = '/api/cloud/login/00000000-0000-0000-0000-000000000000/open'
    await call(path, { body: { url: 'https://evil.example' } })
    expect(opened).toEqual([loginUrl])
    expect((await call(path, { body: {}, peer: '192.168.0.20', host: '192.168.0.5:48000' }))!.status).toBe(403)
    loginUrl = 'http://evil.example/authorize'
    expect((await call(path, { body: {} }))!.status).toBe(404)
    loginUrl = 'https://login.example/authorize?request_uri=x'
    expect(openableUrl('http://127.0.0.1:9000/authorize')).toBe(true)
    expect(openableUrl('file:///etc/passwd')).toBe(false)
  })

  test('account, usage and computers come from the 1.6 routes; "new" ones from the notices, never this one', async () => {
    const a = await readCloudAccount(deps().ask, destinationOf)
    expect(a.account).toEqual({ email: 'owner@example.com', signInMethods: ['github'] })
    expect(a.computers.map((c) => [c.id, c.thisMachine])).toEqual([['m1', true], ['m2', false]])
    expect(a.manageUrl).toBe('https://c.example/conta#maquinas')
    expect(a.paired.map((c) => c.id)).toEqual(['m2'])
    expect(a.plan).toEqual({ id: 'pro', usedBytes: 7, quotaBytes: 20 })
    expect(a.key).toMatchObject({ wordsPending: true, unconfirmed: false })
    expect(calls.find((c) => c.op === 'cloud-backup-notices')!.header.include).toBe('machine_paired')
  })

  test('a service that cannot be asked is a problem, never "signed out"', async () => {
    const a = await readCloudAccount(async () => null, destinationOf)
    expect(a).toMatchObject({ connected: false, problem: 'service' })
  })
})

test('text() strips bidi controls as well as C0/C1', () => {
  expect(text('a\u202Eb\u2066c\u200Fd\u200Ee\u2069f\u0007g\u061Ch')).toBe('abcdefgh')
})
