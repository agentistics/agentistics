/**
 * CONTAS.LOGIN-MAC: an account root must never carry what beats its own OAuth login (`apiKeyHelper`
 * or an Anthropic key, token or base URL in the user's main settings). Throwaway folders only.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { lstat, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LOGIN_ADAPTERS, type LoginInfo } from './account-login'
import { createAccountRoots, type AccountRootsDeps } from './account-roots'
import { handleAccountsRequest, withAuthOverride } from './accounts-web'
import { overridesInDir, sanitizeAccountRoot, serverAuthOverrides, stripAuthOverrides } from './claude-auth-override'
import { claudeOverrideSource, OVERRIDE_NOTE, probeClaudeStatus, claudeProbeNote } from './claude-probe'
import { createHarnessAccounts } from './harness-accounts'

let tmp: string
beforeEach(async () => { tmp = await mkdtemp(join(tmpdir(), 'root-auth-')) })
afterEach(() => rm(tmp, { recursive: true, force: true }))

const DIRTY = {
  apiKeyHelper: '/opt/other-company/key.sh',
  model: 'opus',
  env: {
    ANTHROPIC_API_KEY: 'fake-key', ANTHROPIC_AUTH_TOKEN: 'fake-token', CLAUDE_CODE_OAUTH_TOKEN: 'fake-oauth',
    ANTHROPIC_BASE_URL: 'https://gateway.example', KEEP_ME: '1',
  },
}
const ALL = ['apiKeyHelper', 'env.ANTHROPIC_API_KEY', 'env.ANTHROPIC_AUTH_TOKEN', 'env.CLAUDE_CODE_OAUTH_TOKEN', 'env.ANTHROPIC_BASE_URL']
const CLEAN = { model: 'opus', env: { KEEP_ME: '1' } }
const json = async (path: string) => JSON.parse(await readFile(path, 'utf8'))
const isLink = async (path: string) => (await lstat(path)).isSymbolicLink()

async function defaultSettings(doc: unknown): Promise<string> {
  await mkdir(join(tmp, 'default'), { recursive: true })
  const path = join(tmp, 'default', 'settings.json')
  await writeFile(path, JSON.stringify(doc))
  return path
}

function make(over: Partial<AccountRootsDeps> = {}) {
  const store = createHarnessAccounts({ file: join(tmp, 'accounts.json'), probe: async () => ({ key: 'default', label: 'x' }) })
  const logs: string[] = []
  let fail: (reason: never, detail?: string) => Promise<void> = async () => {}
  const roots = createAccountRoots({
    base: join(tmp, 'accounts'), flagOn: () => true, defaultDir: () => join(tmp, 'default'),
    login: async (req, onFailure) => {
      fail = onFailure as never
      const info: LoginInfo = { kind: LOGIN_ADAPTERS[req.harness]!.kind, url: 'https://claude.com/cai/oauth/authorize', expiresAt: Date.now() + 900000 }
      return { ready: Promise.resolve(info), info: () => info, submit: async () => {}, stop: async () => {}, submitted: () => true }
    },
    registerMcp: async () => {}, audit: async () => {}, log: l => logs.push(l), finalCheckDelayMs: 0,
    probe: async () => ({ key: 'default', label: 'x' }), probeNote: () => undefined,
    bind: (root, id) => store.bind(root, id), retire: id => store.retire(id),
    getAccount: id => store.byId(id), listAccounts: () => store.readAccounts(),
    ...over,
  })
  return { roots, store, logs, fail: (reason: string) => fail(reason as never) }
}

describe('the settings rule', () => {
  test('every overriding key is removed and everything else is kept', () => {
    const out = stripAuthOverrides(DIRTY)
    expect(out.removed).toEqual(ALL)
    expect(out.doc).toEqual(CLEAN)
    expect(stripAuthOverrides(out.doc).removed).toEqual([])
    expect(stripAuthOverrides({ env: { ANTHROPIC_API_KEY: 'k' } }).doc).toEqual({})
    expect(stripAuthOverrides(CLEAN)).toEqual({ doc: CLEAN, removed: [] })
  })

  test('server environment: only non-empty overriding names', () => {
    expect(serverAuthOverrides({ ANTHROPIC_API_KEY: 'x', ANTHROPIC_BASE_URL: ' ', PATH: '/bin' })).toEqual(['ANTHROPIC_API_KEY'])
  })

  test('a file that is not a JSON object is left exactly as it is', async () => {
    await writeFile(join(tmp, 'settings.json'), '{ not json apiKeyHelper')
    expect(await sanitizeAccountRoot(tmp)).toEqual([])
    expect(await readFile(join(tmp, 'settings.json'), 'utf8')).toBe('{ not json apiKeyHelper')
    expect(await readdir(tmp)).toEqual(['settings.json'])
  })
})

describe('seeding a new root', () => {
  test('a dirty main settings becomes a private copy without the keys; the main one is untouched', async () => {
    const main = await defaultSettings(DIRTY)
    const before = await readFile(main, 'utf8')
    const made = await make().roots.createRoot('claude')
    if (!made.ok) throw new Error('no root')
    const copy = join(made.root, 'settings.json')
    expect(await isLink(copy)).toBe(false)
    expect(await json(copy)).toEqual(CLEAN)
    expect(overridesInDir(made.root)).toEqual([])
    expect(await readFile(main, 'utf8')).toBe(before)
    expect((await stat(copy)).mode & 0o777).toBe(0o600)
    // Seeding keeps no backup: nothing of the root existed before.
    expect((await readdir(made.root)).filter(n => n.includes('.bak') || n.endsWith('.tmp'))).toEqual([])
  })

  test('a clean main settings stays shared by link', async () => {
    await defaultSettings(CLEAN)
    const made = await make().roots.createRoot('claude')
    if (!made.ok) throw new Error('no root')
    expect(await isLink(join(made.root, 'settings.json'))).toBe(true)
  })
})

describe('the one-time cleanup of existing roots', () => {
  async function oldRoots() {
    const main = await defaultSettings(DIRTY)
    const base = join(tmp, 'accounts', 'claude')
    await mkdir(join(base, 'r_linked'), { recursive: true })
    await symlink(main, join(base, 'r_linked', 'settings.json'))
    await mkdir(join(base, 'r_copy'), { recursive: true })
    await writeFile(join(base, 'r_copy', 'settings.json'), JSON.stringify(DIRTY))
    await writeFile(join(base, 'r_copy', 'settings.local.json'), JSON.stringify({ apiKeyHelper: 'x', hooks: {} }))
    return { main, base }
  }

  test('cleans every root with a backup, once, without touching the main settings', async () => {
    const { main, base } = await oldRoots()
    const before = await readFile(main, 'utf8')
    const { roots, logs } = make()
    expect((await roots.cleanupAuthOverrides()).sort()).toEqual([join(base, 'r_copy'), join(base, 'r_linked')])
    for (const root of ['r_copy', 'r_linked']) {
      expect(await json(join(base, root, 'settings.json'))).toEqual(CLEAN)
      expect(await json(join(base, root, 'settings.json.bak'))).toEqual(DIRTY)
      expect(await isLink(join(base, root, 'settings.json'))).toBe(false)
    }
    expect(await json(join(base, 'r_copy', 'settings.local.json'))).toEqual({ hooks: {} })
    expect(await json(join(base, 'r_copy', 'settings.local.json.bak'))).toEqual({ apiKeyHelper: 'x', hooks: {} })
    expect(await readFile(main, 'utf8')).toBe(before)
    expect(logs.join('\n')).not.toContain('fake-')
    // Once: a later boot does nothing, even if somebody put a key back on purpose.
    await writeFile(join(base, 'r_copy', 'settings.json'), JSON.stringify({ apiKeyHelper: 'mine' }))
    expect(await make().roots.cleanupAuthOverrides()).toEqual([])
    expect(await json(join(base, 'r_copy', 'settings.json'))).toEqual({ apiKeyHelper: 'mine' })
  })

  test('running the file rule twice changes nothing and never overwrites the first backup', async () => {
    await writeFile(join(tmp, 'settings.json'), JSON.stringify(DIRTY))
    expect(await sanitizeAccountRoot(tmp)).toEqual(ALL)
    expect(await sanitizeAccountRoot(tmp)).toEqual([])
    await writeFile(join(tmp, 'settings.json'), JSON.stringify({ apiKeyHelper: 'again' }))
    await sanitizeAccountRoot(tmp)
    expect(await json(join(tmp, 'settings.json.bak'))).toEqual(DIRTY)
    expect((await readdir(tmp)).filter(n => n.startsWith('settings.json.bak.'))).toHaveLength(1)
  })

  test('no accounts folder yet: nothing is created and nothing is marked done', async () => {
    expect(await make().roots.cleanupAuthOverrides()).toEqual([])
    expect(await stat(join(tmp, 'accounts')).catch(() => null)).toBeNull()
  })
})

describe('the Accounts screen action', () => {
  async function boundRoot() {
    await defaultSettings(CLEAN)
    const { roots, store } = make()
    const made = await roots.createRoot('claude')
    if (!made.ok) throw new Error('no root')
    const { account } = await store.bind(made.root, { harness: 'claude', key: 'o:a@x.com', label: 'a@x.com' })
    await rm(join(made.root, 'settings.json'))
    await writeFile(join(made.root, 'settings.json'), JSON.stringify(DIRTY))
    return { store, account, root: made.root }
  }

  test('POST /api/accounts/roots/<id>/clear-auth cleans that account folder only', async () => {
    const { store, account, root } = await boundRoot()
    const deps: AccountRootsDeps = {
      base: join(tmp, 'accounts'), flagOn: () => true, audit: async () => {},
      getAccount: id => store.byId(id), listAccounts: () => store.readAccounts(),
    }
    const res = await handleAccountsRequest(new Request(`http://localhost/api/accounts/roots/${account.id}/clear-auth`, { method: 'POST' }), [], {}, deps)
    expect(res.status).toBe(200)
    expect((await res.json() as { removed: string[] }).removed).toEqual(ALL)
    expect(await json(join(root, 'settings.json'))).toEqual(CLEAN)
    expect(await json(join(root, 'settings.json.bak'))).toEqual(DIRTY)
    const gone = await handleAccountsRequest(new Request('http://localhost/api/accounts/roots/nope/clear-auth', { method: 'POST' }), [], {}, deps)
    expect(gone.status).toBe(404)
    const wrong = await handleAccountsRequest(new Request(`http://localhost/api/accounts/roots/${account.id}/clear-auth`), [], {}, deps)
    expect(wrong.status).toBe(405)
  })

  test('the list marks a Claude account with its own folder, never the default login', async () => {
    const { store, account, root } = await boundRoot()
    const file = await store.readAccounts()
    const [marked] = withAuthOverride([account], file, undefined, [])
    expect(marked!.authOverride).toEqual({ root: ALL, server: [] })
    const main = { ...account, id: 'acc_main', root: null }
    expect(withAuthOverride([main], file, () => ALL, ['ANTHROPIC_API_KEY'])[0]!.authOverride).toBeUndefined()
    // The server's own environment reaches sessions even with a clean folder.
    await sanitizeAccountRoot(root)
    expect(withAuthOverride([account], file, undefined, ['ANTHROPIC_API_KEY'])[0]!.authOverride).toEqual({ root: [], server: ['ANTHROPIC_API_KEY'] })
    expect(withAuthOverride([account], file, undefined, [])[0]!.authOverride).toBeUndefined()
  })

  test('"Sign in again" cleans the folder first', async () => {
    const { store, account, root } = await boundRoot()
    const { roots } = make({ getAccount: id => store.byId(id), listAccounts: () => store.readAccounts() })
    expect((await roots.relogin(account.id)).ok).toBe(true)
    expect(await json(join(root, 'settings.json'))).toEqual(CLEAN)
    await roots.cancelRelogin(account.id)
    roots.stopPoller()
  })
})

describe('the identity probe', () => {
  const answer = (doc: object) => async () => ({ stdout: JSON.stringify(doc), code: 0 })
  const oauthAccount = async () => JSON.stringify({ oauthAccount: { emailAddress: 'max@x.com', organizationUuid: 'o1' } })
  const probe = (doc: object, root: string | null = '/r', extra: { overridesIn?: (r: string) => string[] } = {}) =>
    probeClaudeStatus(root, { run: answer(doc), runOutside: answer(doc), platform: 'linux', readText: oauthAccount, ...extra })
  // Shapes measured on claude 2.1.332.
  const HELPER = { loggedIn: true, authMethod: 'api_key_helper', apiProvider: 'firstParty', apiKeySource: 'apiKeyHelper' }

  test.each([
    ['apiKeyHelper', HELPER, 'apiKeyHelper'],
    ['an API key', { loggedIn: true, authMethod: 'api_key', apiKeySource: 'ANTHROPIC_API_KEY' }, 'ANTHROPIC_API_KEY'],
    ['a token', { loggedIn: true, authMethod: 'oauth_token' }, 'oauth_token'],
  ])('"logged in" through %s is not the account\'s login, even with an oauthAccount on disk', async (_, doc, source) => {
    expect(await probe(doc)).toEqual({ kind: 'overridden', source })
    expect(claudeProbeNote('/r')).toContain(OVERRIDE_NOTE)
  })

  test('logged in naming nobody over overriding settings is overridden, whatever the CLI says', async () => {
    expect(await probe({ loggedIn: true }, '/r', { overridesIn: () => ['apiKeyHelper'] })).toEqual({ kind: 'overridden', source: 'apiKeyHelper' })
  })

  test('an account login is unaffected', async () => {
    expect(await probe({ loggedIn: true, authMethod: 'claude.ai', email: 'a@x.com', orgId: 'o' })).toMatchObject({ kind: 'ok', label: 'a@x.com' })
    expect(await probe({ loggedIn: true, authMethod: 'claude.ai' }, '/r', { overridesIn: () => [] })).toMatchObject({ kind: 'ok', label: 'max@x.com' })
    expect(claudeOverrideSource('{"loggedIn": true, "apiKeySource": "/login managed key", "authMethod": "api_key"}')).toBeUndefined()
    expect(claudeOverrideSource('{"loggedIn": false, "authMethod": "oauth_token"}')).toBeUndefined()
  })

  test('the DEFAULT login is the user\'s own setup', async () => {
    expect(await probe(HELPER, null)).toEqual({ kind: 'no_identity', loggedIn: true })
  })
})

describe('a sign-in is only declared failed after the last check', () => {
  const found = { key: 'o:max@x.com', label: 'max@x.com' }

  test('"sees no login" then "found the login": bound, no error row, folder kept', async () => {
    await defaultSettings(CLEAN)
    let calls = 0
    const { roots, store, fail, logs } = make({ probe: async () => (++calls < 2 ? { key: 'default', label: 'x' } : found) })
    const made = await roots.addRoot('claude')
    if (!made.ok) throw new Error('no root')
    await fail('login_failed')
    const rows = await roots.list()
    expect(rows.map(r => r.status)).toEqual(['bound'])
    expect((await store.readAccounts()).accounts.map(a => a.label)).toEqual(['max@x.com'])
    expect((await stat(made.root)).isDirectory()).toBe(true)
    expect(logs.some(l => l.includes('the final check found the login'))).toBe(true)
    roots.stopPoller()
  })

  test('still no login after the last check: the failure is shown as before', async () => {
    await defaultSettings(CLEAN)
    let calls = 0
    const { roots, fail } = make({ probe: async () => { calls++; return { key: 'default', label: 'x' } } })
    const made = await roots.addRoot('claude')
    if (!made.ok) throw new Error('no root')
    await fail('login_failed')
    expect(calls).toBe(2)
    expect((await roots.list()).map(r => [r.status, r.error])).toEqual([['failed', 'login_failed']])
    roots.stopPoller()
  })

  test('when another authentication wins, the error says so', async () => {
    await defaultSettings(CLEAN)
    const { roots, fail } = make({ probeNote: () => `\`claude auth status\` x: ${OVERRIDE_NOTE} (apiKeyHelper)` })
    const made = await roots.addRoot('claude')
    if (!made.ok) throw new Error('no root')
    await fail('login_failed')
    expect((await roots.list()).map(r => r.error)).toEqual(['auth_override'])
    roots.stopPoller()
  })

  test('sign in again: a login written after the code is a success, never an error first', async () => {
    await defaultSettings(CLEAN)
    const { roots: first, store } = make()
    const made = await first.createRoot('claude')
    if (!made.ok) throw new Error('no root')
    const { account } = await store.bind(made.root, { harness: 'claude', ...found })
    const m = make({ probe: async () => found, getAccount: id => store.byId(id), listAccounts: () => store.readAccounts(), bind: (r, i) => store.bind(r, i) })
    expect((await m.roots.relogin(account.id)).ok).toBe(true)
    await m.roots.reloginCode(account.id, 'the-code')
    await new Promise(r => setTimeout(r, 20))
    await writeFile(join(made.root, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'fake' } }))
    await m.fail('login_failed')
    expect(m.roots.reloginStatus(account.id)).toMatchObject({ status: 'done' })
    m.roots.stopPoller()
  })

  for (const [kind, date, expected, env] of [
    ['new', '20991231235959Z', 'done', {}],
    ['old', '20000101000000Z', 'failed', {}],
    ['missing', null, 'failed', {}],
    ['environment token', '20991231235959Z', 'failed', { CLAUDE_CODE_OAUTH_TOKEN: 'FAKE_TOKEN' }],
  ] as const) test(`QA Mac relogin: ${kind} keychain item still gets the final probe`, async () => {
    await defaultSettings(CLEAN)
    const { roots: first, store } = make()
    const made = await first.createRoot('claude')
    if (!made.ok) throw new Error('no root')
    const { account } = await store.bind(made.root, { harness: 'claude', ...found })
    let calls = 0
    const commands: string[][] = []
    const m = make({ probe: async () => { calls++; return found }, getAccount: id => store.byId(id), listAccounts: () => store.readAccounts(), bind: (r, i) => store.bind(r, i),
      credentialWitnessOptions: { platform: 'darwin', env, security: argv => {
        commands.push(argv)
        if (!date) throw Error('missing')
        return `    "mdat"<timedate>=0x3230  "${date}\\000"\npassword: FAKE_SECRET`
      } },
    })
    expect((await m.roots.relogin(account.id)).ok).toBe(true)
    await m.roots.reloginCode(account.id, 'the-code')
    await m.fail('login_unreadable')
    expect(calls).toBeGreaterThan(0)
    expect(m.roots.reloginStatus(account.id)?.status).toBe(expected)
    if (kind === 'environment token') expect(commands).toEqual([])
    else expect(commands.length).toBeGreaterThan(0)
    expect(commands.every(a => a.length === 3 && a[0] === 'find-generic-password' && a[1] === '-s')).toBe(true)
    expect(JSON.stringify([m.roots.reloginStatus(account.id), m.logs])).not.toContain('FAKE_SECRET')
    m.roots.stopPoller()
    await m.roots.cancelRelogin(account.id)
  })
})
