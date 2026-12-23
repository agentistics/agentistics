/**
 * CONTAS.LOGIN-AUTO S1. Every fixture is FAKE and lives in a temporary directory: no test may read the
 * owner's real credentials, and the secret-looking fields planted in the fixtures must never appear in
 * any output (a probe result, the registry file, a refusal).
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { realpathSync } from 'node:fs'
import { HARNESS_ORDER } from '@agentistics/core'
import {
  __setAutoDetectForTest, autoDetectHere, codexEmailClaim, connectedLabel, geminiActiveAccount, ghHostsLogin, LOGIN_MARKER,
} from './account-auto-detect'
import { readJwtClaim } from './billing-detect'
import { HARNESS_SECRETS } from './backup/backup-plan'
import { createHarnessAccounts, hasIdentityProbe, probeAccountIdentity, SignedOutError, IDENTITY_PROBES } from './harness-accounts'

const FAKE_ACCESS = 'FAKE-ACCESS-0123456789'
const FAKE_REFRESH = 'FAKE-REFRESH-0123456789'
const FAKE_GH_TOKEN = 'ghp_FAKEFAKEFAKEFAKEFAKE'
const FAKE_KEY = 'FAKE-GEMINI-KEY-9876543210'
const FAKE_SECRETS = [FAKE_KEY, FAKE_ACCESS, FAKE_REFRESH, FAKE_GH_TOKEN, 'FAKE-CLIENT-SECRET']
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url')
const jwt = (payload: unknown) => `${b64({ alg: 'RS256' })}.${b64(payload)}.FAKE-SIGNATURE`
const hashOf = (path: string) => `root:${createHash('sha256').update(realpathSync(path)).digest('hex').slice(0, 12)}`

const ENV_KEYS = ['GEMINI_API_KEY', 'GOOGLE_API_KEY', 'GEMINI_CLI_HOME', 'KIMI_CODE_HOME', 'CODEX_HOME', 'COPILOT_HOME', 'GH_CONFIG_DIR', 'GH_HOST', 'XDG_CONFIG_HOME']
let dir: string
let saved: Record<string, string | undefined>
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'auto-detect-'))
  saved = Object.fromEntries(ENV_KEYS.map(k => [k, process.env[k]]))
  process.env.GEMINI_CLI_HOME = join(dir, 'gemini-home')
  process.env.KIMI_CODE_HOME = join(dir, 'kimi')
  process.env.CODEX_HOME = join(dir, 'codex')
  process.env.COPILOT_HOME = join(dir, 'copilot')
  process.env.GH_CONFIG_DIR = join(dir, 'gh')
  delete process.env.GH_HOST
  delete process.env.GEMINI_API_KEY
  delete process.env.GOOGLE_API_KEY
  for (const d of ['gemini-home/.gemini', 'kimi', 'codex', 'copilot', 'gh']) await mkdir(join(dir, d), { recursive: true })
  __setAutoDetectForTest(true)
})
afterEach(async () => {
  __setAutoDetectForTest(undefined)
  for (const k of ENV_KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k] }
  await rm(dir, { recursive: true, force: true })
})
const put = (rel: string, body: string) => mkdir(join(dir, rel, '..'), { recursive: true }).then(() => writeFile(join(dir, rel), body))
const noSecret = (value: unknown) => { const text = JSON.stringify(value); for (const s of FAKE_SECRETS) expect(text).not.toContain(s) }

describe('autoDetectHere — the one gate', () => {
  test('macOS and plain Linux detect; WSL (any of its three signs) and Windows do not', () => {
    expect(autoDetectHere({ platform: 'darwin', env: {} })).toBe(true)
    expect(autoDetectHere({ platform: 'linux', env: {}, kernelRelease: '6.5.0-generic' })).toBe(true)
    expect(autoDetectHere({ platform: 'linux', env: { WSL_DISTRO_NAME: 'Ubuntu' } })).toBe(false)
    expect(autoDetectHere({ platform: 'linux', env: { WSL_INTEROP: '/run/WSL/1_interop' } })).toBe(false)
    expect(autoDetectHere({ platform: 'linux', env: {}, kernelRelease: '5.15.167.4-microsoft-standard-WSL2' })).toBe(false)
    expect(autoDetectHere({ platform: 'win32', env: {} })).toBe(false)
  })
})

describe('readers — one whitelisted string, never the document', () => {
  test('gemini google_accounts.json: the active e-mail only; `old` is never returned; junk is null', () => {
    expect(geminiActiveAccount({ active: 'a@example.test', old: ['b@example.test'] })).toBe('a@example.test')
    for (const bad of [null, 'x', [], {}, { active: 3 }, { active: 'not a mail' }, { active: 'a b@c.d' }, { old: ['b@example.test'] }]) expect(geminiActiveAccount(bad)).toBeNull()
  })
  test('codex: the email claim of the id token; absent claim, junk token or no tokens is null', () => {
    expect(codexEmailClaim({ tokens: { id_token: jwt({ email: 'me@example.test', sub: 'x' }), access_token: FAKE_ACCESS } }, readJwtClaim)).toBe('me@example.test')
    expect(codexEmailClaim({ tokens: { id_token: jwt({ sub: 'x' }) } }, readJwtClaim)).toBeNull()
    expect(codexEmailClaim({ tokens: { id_token: jwt({ email: 'nope' }) } }, readJwtClaim)).toBeNull()
    for (const bad of [null, {}, { tokens: null }, { tokens: { id_token: 'a.b' } }, { tokens: { id_token: 7 } }, 'x']) expect(codexEmailClaim(bad, readJwtClaim)).toBeNull()
  })
  test('gh hosts.yml: the login of the host, the token beside it never captured', () => {
    const yml = `github.com:\n    oauth_token: ${FAKE_GH_TOKEN}\n    user: octocat\n    git_protocol: https\nghe.example.test:\n    user: corp-user\n`
    expect(ghHostsLogin(yml)).toEqual({ host: 'github.com', login: 'octocat' })
    expect(ghHostsLogin(yml, 'ghe.example.test')).toEqual({ host: 'ghe.example.test', login: 'corp-user' })
    noSecret(ghHostsLogin(yml))
    for (const bad of ['', 'user: top-level\n', 'github.com:\n    user: has space here\n', 'github.com:\n    users:\n        octocat:\n', '\u0000\u0001']) expect(ghHostsLogin(bad)).toBeNull()
  })
})

describe('probes with fake HOME fixtures', () => {
  test('gemini: oauth_creds.json present + google_accounts.json names the account', async () => {
    await put('gemini-home/.gemini/oauth_creds.json', JSON.stringify({ access_token: FAKE_ACCESS, refresh_token: FAKE_REFRESH }))
    await put('gemini-home/.gemini/google_accounts.json', JSON.stringify({ active: 'g@example.test', old: [] }))
    const id = await probeAccountIdentity('gemini', null)
    expect(id).toEqual({ key: 'g@example.test', label: 'g@example.test' })
    noSecret(id)
  })
  test('gemini: signed in but no google_accounts.json (or an unreadable one) → "Gemini · conectado" under the legacy key', async () => {
    await put('gemini-home/.gemini/oauth_creds.json', JSON.stringify({ access_token: FAKE_ACCESS }))
    const expected = { key: hashOf(process.env.GEMINI_CLI_HOME!), label: 'Gemini · conectado' }
    expect(await probeAccountIdentity('gemini', null)).toEqual(expected)
    await put('gemini-home/.gemini/google_accounts.json', '{ not json ' + FAKE_REFRESH)
    const broken = await probeAccountIdentity('gemini', null)
    expect(broken).toEqual(expected)
    noSecret(broken)
  })
  test('LOGIN_MARKER is required: a folder with no login is SIGNED OUT, not an invented "Default account"', async () => {
    await put('gemini-home/.gemini/google_accounts.json', JSON.stringify({ active: 'stale@example.test' }))
    await expect(probeAccountIdentity('gemini', null)).rejects.toBeInstanceOf(SignedOutError)
    await expect(probeAccountIdentity('kimi', null)).rejects.toBeInstanceOf(SignedOutError)
    await put('kimi/credentials/../config.toml', 'default text')
    await mkdir(join(dir, 'kimi', 'credentials', 'mcp'), { recursive: true })
    await expect(probeAccountIdentity('kimi', null)).rejects.toBeInstanceOf(SignedOutError)
    const store = createHarnessAccounts({ file: join(dir, 'a.json') })
    const [gemini] = await store.current(['gemini'])
    expect(gemini).toMatchObject({ harness: 'gemini', signedOut: true })
    expect(JSON.stringify(await readFile(join(dir, 'a.json'), 'utf8').catch(() => ''))).not.toContain('Default account')
  })
  test('gemini with only an API key (process env or the folder\'s .gemini/.env) is connected as "chave de API", same id key, value never output', async () => {
    const key = hashOf(process.env.GEMINI_CLI_HOME!)
    await expect(probeAccountIdentity('gemini', null)).rejects.toBeInstanceOf(SignedOutError)
    process.env.GOOGLE_API_KEY = FAKE_KEY
    const viaEnv = await probeAccountIdentity('gemini', null)
    expect(viaEnv).toEqual({ key, label: 'Gemini · chave de API' })
    noSecret(viaEnv)
    delete process.env.GOOGLE_API_KEY
    await put('gemini-home/.gemini/.env', `# c\nOTHER=1\nexport GEMINI_API_KEY="${FAKE_KEY}"\n`)
    const viaFile = await probeAccountIdentity('gemini', null)
    expect(viaFile).toEqual({ key, label: 'Gemini · chave de API' })
    noSecret(viaFile)
    const file = join(dir, 'a.json')
    noSecret((await createHarnessAccounts({ file }).current(['gemini']))[0])
    noSecret(await readFile(file, 'utf8'))
    // empty values and commented lines are no key
    await put('gemini-home/.gemini/.env', 'GEMINI_API_KEY=\n# GOOGLE_API_KEY=x\n')
    await expect(probeAccountIdentity('gemini', null)).rejects.toBeInstanceOf(SignedOutError)
    process.env.GEMINI_API_KEY = '  '
    await expect(probeAccountIdentity('gemini', null)).rejects.toBeInstanceOf(SignedOutError)
  })
  test('a Google login outranks a key; an old placeholder keeps its id when only a key exists', async () => {
    await put('gemini-home/.gemini/oauth_creds.json', '{}')
    process.env.GEMINI_API_KEY = FAKE_KEY
    expect((await probeAccountIdentity('gemini', null)).label).toBe('Gemini · conectado')
    await rm(join(dir, 'gemini-home/.gemini/oauth_creds.json'))
    const file = join(dir, 'accounts.json')
    const k = hashOf(process.env.GEMINI_CLI_HOME!)
    await writeFile(file, JSON.stringify({ version: 2, accounts: [{ id: 'acc_dddddddddddd', harness: 'gemini', root: null, key: k, label: 'Default account', available: true, firstSeen: 1, lastSeen: Date.now() }], bindings: { 'gemini:': 'acc_dddddddddddd' }, segments: {} }))
    expect((await createHarnessAccounts({ file }).current(['gemini']))[0]).toMatchObject({ id: 'acc_dddddddddddd', key: k, label: 'Gemini · chave de API' })
  })
  test('kimi: a credentials entry other than mcp/ → "Kimi · conectado", contents never read', async () => {
    await put('kimi/credentials/token.json', JSON.stringify({ access_token: FAKE_ACCESS }))
    const id = await probeAccountIdentity('kimi', null)
    expect(id).toEqual({ key: hashOf(process.env.KIMI_CODE_HOME!), label: 'Kimi · conectado' })
    noSecret(id)
  })
  test('codex: the e-mail names the account, the key stays the account id; no claim keeps the prefix', async () => {
    const tokens = (claims: unknown) => JSON.stringify({ auth_mode: 'chatgpt', tokens: { id_token: jwt(claims), access_token: FAKE_ACCESS, refresh_token: FAKE_REFRESH, account_id: 'acct-1234567890' } })
    await put('codex/auth.json', tokens({ email: 'c@example.test' }))
    const named = await probeAccountIdentity('codex', null)
    expect(named).toEqual({ key: 'acct-1234567890', label: 'c@example.test' })
    noSecret(named)
    await put('codex/auth.json', tokens({ sub: 'no-email-here' }))
    expect(await probeAccountIdentity('codex', null)).toEqual({ key: 'acct-1234567890', label: 'ChatGPT acct-123' })
    await put('codex/auth.json', JSON.stringify({ auth_mode: 'apikey', OPENAI_API_KEY: FAKE_ACCESS }))
    const apikey = await probeAccountIdentity('codex', null)
    expect(apikey).toEqual({ key: 'apikey', label: 'Chave de API' })
    noSecret(apikey)
  })
  test('copilot: no lastLoggedInUser → the gh login; its own login still wins; only the default folder falls back', async () => {
    await put('gh/hosts.yml', `github.com:\n    oauth_token: ${FAKE_GH_TOKEN}\n    user: ghuser\n`)
    await put('copilot/config.json', JSON.stringify({ copilotTokens: { 'github.com:x': FAKE_ACCESS } }))
    const viaGh = await probeAccountIdentity('copilot', null)
    expect(viaGh).toEqual({ key: 'https://github.com:ghuser', label: 'ghuser' })
    noSecret(viaGh)
    // an extra account root never borrows gh's login
    const extra = join(dir, 'extra'); await mkdir(extra)
    await writeFile(join(extra, 'config.json'), '{}')
    expect((await probeAccountIdentity('copilot', extra)).key).toBe('default')
    await put('copilot/config.json', JSON.stringify({ lastLoggedInUser: { login: 'own', host: 'github.com' } }))
    expect(await probeAccountIdentity('copilot', null)).toEqual({ key: 'github.com:own', label: 'own' })
    // a missing config.json still names the gh login; a hosts.yml in a shape nobody knows says nothing
    await rm(join(dir, 'copilot', 'config.json'))
    expect((await probeAccountIdentity('copilot', null)).label).toBe('ghuser')
    await put('gh/hosts.yml', '- weird\n- list\n')
    await expect(probeAccountIdentity('copilot', null)).rejects.toThrow()
  })
})

describe('WSL (gate off): the output is the pre-S1 output', () => {
  beforeEach(() => __setAutoDetectForTest(false))
  test('gemini and kimi keep no probe and answer the legacy "Default account" — even with a login and an e-mail on disk', async () => {
    await put('gemini-home/.gemini/oauth_creds.json', JSON.stringify({ access_token: FAKE_ACCESS }))
    await put('gemini-home/.gemini/google_accounts.json', JSON.stringify({ active: 'g@example.test' }))
    await put('kimi/credentials/token.json', '{}')
    expect(hasIdentityProbe('gemini')).toBe(false)
    expect(hasIdentityProbe('kimi')).toBe(false)
    expect(await probeAccountIdentity('gemini', null)).toEqual({ key: hashOf(process.env.GEMINI_CLI_HOME!), label: 'Default account' })
    expect(await probeAccountIdentity('kimi', null)).toEqual({ key: hashOf(process.env.KIMI_CODE_HOME!), label: 'Default account' })
    // and a folder with NO login is still a "confirmed" legacy account, exactly as before
    await rm(join(dir, 'kimi', 'credentials'), { recursive: true })
    expect(await probeAccountIdentity('kimi', null)).toMatchObject({ label: 'Default account' })
    const store = createHarnessAccounts({ file: join(dir, 'a.json') })
    expect((await store.current(['kimi']))[0]).toMatchObject({ label: 'Default account' })
    expect((await store.current(['kimi']))[0]!.signedOut).toBeUndefined()
  })
  test('codex keeps the account-id prefix and apikey label; copilot never reads gh', async () => {
    await put('codex/auth.json', JSON.stringify({ tokens: { id_token: jwt({ email: 'c@example.test' }), account_id: 'acct-1234567890' } }))
    expect(await probeAccountIdentity('codex', null)).toEqual({ key: 'acct-1234567890', label: 'ChatGPT acct-123' })
    await put('codex/auth.json', JSON.stringify({ auth_mode: 'apikey' }))
    expect(await probeAccountIdentity('codex', null)).toEqual({ key: 'apikey', label: 'apikey' })
    await put('gh/hosts.yml', 'github.com:\n    user: ghuser\n')
    await put('copilot/config.json', '{}')
    expect((await probeAccountIdentity('copilot', null)).key).toBe('default')
  })
  test('the probe table is untouched and no placeholder folds', () => {
    expect(IDENTITY_PROBES.gemini).toBeNull()
    expect(IDENTITY_PROBES.kimi).toBeNull()
  })
  test('a legacy registry is read, listed and left byte-identical when nothing changed', async () => {
    const file = join(dir, 'accounts.json')
    const key = hashOf(process.env.GEMINI_CLI_HOME!)
    const doc = JSON.stringify({ version: 2, accounts: [{ id: 'acc_aaaaaaaaaaaa', harness: 'gemini', root: null, key, label: 'Default account', available: true, firstSeen: 1, lastSeen: Date.now() }], bindings: { 'gemini:': 'acc_aaaaaaaaaaaa' }, segments: {} })
    await writeFile(file, doc)
    await put('gemini-home/.gemini/google_accounts.json', JSON.stringify({ active: 'g@example.test' }))
    const store = createHarnessAccounts({ file })
    expect((await store.list(['gemini'])).map(a => [a.id, a.key, a.label])).toEqual([['acc_aaaaaaaaaaaa', key, 'Default account']])
    expect(await readFile(file, 'utf8')).toBe(doc)
  })
})

describe('migration: an old accounts.json keeps its ids', () => {
  const old = (harness: string, key: string, id = 'acc_aaaaaaaaaaaa') => JSON.stringify({
    version: 2,
    accounts: [{ id, harness, root: null, key, label: 'Default account', nickname: 'Mine', available: true, firstSeen: 1, lastSeen: Date.now() }],
    bindings: { [`${harness}:`]: id }, segments: { [id]: 5 },
  })
  test('gemini placeholder + a now-readable e-mail: ONE account, the old id, nickname/segment kept, new id aliased', async () => {
    const file = join(dir, 'accounts.json')
    await writeFile(file, old('gemini', hashOf(process.env.GEMINI_CLI_HOME!)))
    await put('gemini-home/.gemini/oauth_creds.json', '{}')
    await put('gemini-home/.gemini/google_accounts.json', JSON.stringify({ active: 'g@example.test' }))
    const store = createHarnessAccounts({ file })
    const [account] = await store.current(['gemini'])
    expect(account).toMatchObject({ id: 'acc_aaaaaaaaaaaa', key: 'g@example.test', label: 'g@example.test', nickname: 'Mine' })
    const saved = JSON.parse(await readFile(file, 'utf8'))
    expect(saved.accounts.filter((a: { harness: string }) => a.harness === 'gemini')).toHaveLength(1)
    expect(saved.bindings['gemini:']).toBe('acc_aaaaaaaaaaaa')
    expect(saved.segments.acc_aaaaaaaaaaaa).toBe(5)
    expect(Object.values(saved.aliases ?? {})).toContain('acc_aaaaaaaaaaaa')
    noSecret(saved)
  })
  test('gemini placeholder with no readable e-mail: same id, same key, label only becomes "· conectado"', async () => {
    const file = join(dir, 'accounts.json')
    const key = hashOf(process.env.GEMINI_CLI_HOME!)
    await writeFile(file, old('gemini', key))
    await put('gemini-home/.gemini/oauth_creds.json', '{}')
    const [account] = await createHarnessAccounts({ file }).current(['gemini'])
    expect(account).toMatchObject({ id: 'acc_aaaaaaaaaaaa', key, label: 'Gemini · conectado' })
  })
  test('kimi placeholder: same id and key, labelled "Kimi · conectado"; signed out afterwards is flagged, id kept', async () => {
    const file = join(dir, 'accounts.json')
    const key = hashOf(process.env.KIMI_CODE_HOME!)
    await writeFile(file, old('kimi', key, 'acc_bbbbbbbbbbbb'))
    await put('kimi/credentials/token.json', '{}')
    const [account] = await createHarnessAccounts({ file }).current(['kimi'])
    expect(account).toMatchObject({ id: 'acc_bbbbbbbbbbbb', key, label: 'Kimi · conectado' })
    await rm(join(dir, 'kimi', 'credentials'), { recursive: true })
    const [out] = await createHarnessAccounts({ file }).current(['kimi'])
    expect(out).toMatchObject({ id: 'acc_bbbbbbbbbbbb', signedOut: true })
  })
  test('codex: the label changes, the id and key never do', async () => {
    const file = join(dir, 'accounts.json')
    await writeFile(file, JSON.stringify({
      version: 2, accounts: [{ id: 'acc_cccccccccccc', harness: 'codex', root: null, key: 'acct-1234567890', label: 'ChatGPT acct-123', available: true, firstSeen: 1, lastSeen: Date.now() }],
      bindings: { 'codex:': 'acc_cccccccccccc' }, segments: {},
    }))
    await put('codex/auth.json', JSON.stringify({ tokens: { id_token: jwt({ email: 'c@example.test' }), account_id: 'acct-1234567890', refresh_token: FAKE_REFRESH } }))
    const [account] = await createHarnessAccounts({ file }).current(['codex'])
    expect(account).toMatchObject({ id: 'acc_cccccccccccc', key: 'acct-1234567890', label: 'c@example.test' })
    noSecret(JSON.parse(await readFile(file, 'utf8')))
  })
})

describe('the new readers cannot reach a secret', () => {
  const read = (rel: string) => readFile(join(import.meta.dir, rel), 'utf8')
  const code = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
  test('account-auto-detect never opens a file and never names a token field', async () => {
    const source = code(await read('account-auto-detect.ts'))
    expect(source).not.toMatch(/readFile|readFileSync|createReadStream|open\(/)
    expect(source).not.toMatch(/oauth_token|refresh_token|access_token|client_secret|OPENAI_API_KEY/)
  })
  test('HARNESS_SECRETS names the credential files; the new readers open none of them but google_accounts.json (a mail address, only `active` is extracted) and the marker is a name only', () => {
    const names = (h: (typeof HARNESS_ORDER)[number]) => HARNESS_SECRETS[h].map(r => r.pattern.split('/').pop()!)
    // gemini's backup rules exclude google_accounts.json because it holds a mail address; the reader returns only `active`
    expect(names('gemini')).toContain('oauth_creds.json')
    expect(names('copilot')).not.toContain('hosts.yml')
    expect(LOGIN_MARKER.gemini?.path).toContain('oauth_creds.json')
  })
  test('harness-accounts reads only the whitelisted fields of the new documents', async () => {
    const source = code(await read('harness-accounts.ts'))
    expect(source).not.toMatch(/oauth_creds/)
    expect(source).not.toMatch(/\.(oauth_token|refresh_token|access_token)\b/)
    expect(connectedLabel('kimi')).toBe('Kimi · conectado')
  })
})
