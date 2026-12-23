/**
 * CONTAS.LOGIN-AUTO S1 — regression: usable logins must never read as signed out. Every fixture is FAKE and lives
 * in a temporary directory; nothing reads this machine's real HOME.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { realpathSync } from 'node:fs'
import { __setAutoDetectForTest, geminiAdcInEnv, kimiProviderKeyInConfig } from './account-auto-detect'
import { createHarnessAccounts, probeAccountIdentity, SignedOutError } from './harness-accounts'

const FAKE_KEY = 'FAKE-KEY-0000111122223333'
const hashOf = (path: string) => `root:${createHash('sha256').update(realpathSync(path)).digest('hex').slice(0, 12)}`
const ENV_KEYS = ['GEMINI_API_KEY', 'GOOGLE_API_KEY', 'GEMINI_CLI_HOME', 'KIMI_CODE_HOME', 'CODEX_HOME', 'COPILOT_HOME', 'GH_CONFIG_DIR', 'GH_HOST', 'XDG_CONFIG_HOME', 'GOOGLE_GENAI_USE_VERTEXAI', 'GOOGLE_CLOUD_PROJECT', 'KIMI_API_KEY']
let dir: string
let saved: Record<string, string | undefined>
const put = (rel: string, body: string) => mkdir(join(dir, rel, '..'), { recursive: true }).then(() => writeFile(join(dir, rel), body))
const outcome = (p: Promise<unknown>) => p.then(v => v, e => e instanceof SignedOutError ? 'SIGNED_OUT' : `ERR ${String(e)}`)

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'qa-s1-'))
  saved = Object.fromEntries(ENV_KEYS.map(k => [k, process.env[k]]))
  for (const k of ENV_KEYS) delete process.env[k]
  process.env.GEMINI_CLI_HOME = join(dir, 'gemini-home')
  process.env.KIMI_CODE_HOME = join(dir, 'kimi')
  process.env.CODEX_HOME = join(dir, 'codex')
  process.env.COPILOT_HOME = join(dir, 'copilot')
  process.env.GH_CONFIG_DIR = join(dir, 'gh')
  for (const d of ['gemini-home/.gemini', 'kimi', 'codex', 'copilot', 'gh']) await mkdir(join(dir, d), { recursive: true })
})
afterEach(async () => {
  __setAutoDetectForTest(undefined)
  for (const k of ENV_KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k] }
  await rm(dir, { recursive: true, force: true })
})

const both = async (label: string, run: () => Promise<unknown>) => {
  __setAutoDetectForTest(false); const wsl = await outcome(run())
  __setAutoDetectForTest(true); const auto = await outcome(run())
  void label
  return { wsl, auto }
}

describe('usable logins today that the gate turns into "signed out"', () => {
  test('R-GEM-1 gemini key in <home>/.env (gemini findEnvFile falls back to ~/.env)', async () => {
    await put('gemini-home/.env', `GEMINI_API_KEY=${FAKE_KEY}\n`)
    const r = await both('gemini GEMINI_API_KEY in ~/.env only', () => probeAccountIdentity('gemini', null))
    expect(r.wsl).toMatchObject({ label: 'Default account' })
    expect(r.auto).not.toBe('SIGNED_OUT')
  })
  test('R-GEM-2 gemini Vertex AI (GOOGLE_GENAI_USE_VERTEXAI=true + ADC, no key)', async () => {
    process.env.GOOGLE_GENAI_USE_VERTEXAI = 'true'
    process.env.GOOGLE_CLOUD_PROJECT = 'fake-project'
    await put('gemini-home/.gemini/settings.json', JSON.stringify({ security: { auth: { selectedType: 'vertex-ai' } } }))
    const r = await both('gemini Vertex AI via ADC', () => probeAccountIdentity('gemini', null))
    expect(r.wsl).toMatchObject({ label: 'Default account' })
    expect(r.auto).not.toBe('SIGNED_OUT')
  })
  test('R-KIMI-1 kimi with an API-key provider in config.toml (no OAuth credentials/)', async () => {
    await put('kimi/config.toml', `default_model = "kimi-for-coding"\n\n[providers.kimi-code-plan-global]\ntype = "openai-compatible"\napi_key = "${FAKE_KEY}"\n`)
    const r = await both('kimi api_key provider', () => probeAccountIdentity('kimi', null))
    expect(r.wsl).toMatchObject({ label: 'Default account' })
    expect(r.auto).not.toBe('SIGNED_OUT')
  })
  test('R-KIMI-2 kimi with api_key_env provider + KIMI_API_KEY', async () => {
    process.env.KIMI_API_KEY = FAKE_KEY
    await put('kimi/config.toml', `[providers.p]\napi_key_env = "KIMI_API_KEY"\n`)
    const r = await both('kimi api_key_env provider', () => probeAccountIdentity('kimi', null))
    expect(r.auto).not.toBe('SIGNED_OUT')
  })
  test('R-REG registry: an existing bound gemini "Default account" (key in ~/.env) is now flagged signedOut', async () => {
    await put('gemini-home/.env', `GEMINI_API_KEY=${FAKE_KEY}\n`)
    const file = join(dir, 'accounts.json')
    const key = hashOf(process.env.GEMINI_CLI_HOME!)
    await writeFile(file, JSON.stringify({ version: 2, accounts: [{ id: 'acc_eeeeeeeeeeee', harness: 'gemini', root: null, key, label: 'Default account', available: true, firstSeen: 1, lastSeen: Date.now() }], bindings: { 'gemini:': 'acc_eeeeeeeeeeee' }, segments: {} }))
    __setAutoDetectForTest(true)
    const [g] = await createHarnessAccounts({ file }).current(['gemini'])
    expect((g as { signedOut?: boolean }).signedOut).toBeUndefined()
    expect(await readFile(file, 'utf8')).not.toContain(FAKE_KEY)
  })
})

describe('id stability of the gh fallback', () => {
  test('R-COP-1 copilot: gh-fallback key vs the key copilot writes after its own /login', async () => {
    __setAutoDetectForTest(true)
    await put('gh/hosts.yml', 'github.com:\n    user: octo\n')
    await put('copilot/config.json', '{}')
    const viaGh = await probeAccountIdentity('copilot', null)
    await put('copilot/config.json', JSON.stringify({ lastLoggedInUser: { host: 'https://github.com', login: 'octo' } }))
    const viaOwn = await probeAccountIdentity('copilot', null)
    expect(viaGh.key).toBe(viaOwn.key)
  })
})

describe('presence-only leaders and the second half of the key parity', () => {
  test('kimiProviderKeyInConfig: names and non-empty values only, nothing returned but a boolean', () => {
    expect(kimiProviderKeyInConfig('api_key = "x"')).toBe(true)
    expect(kimiProviderKeyInConfig('api_key_env = "KIMI_API_KEY"')).toBe(true)
    expect(kimiProviderKeyInConfig('api_key = ""')).toBe(false)
    expect(kimiProviderKeyInConfig('# api_key = "x"')).toBe(false)
    expect(kimiProviderKeyInConfig('default_model = "k"')).toBe(false)
  })
  test('geminiAdcInEnv: only the literal "true" switches count', () => {
    expect(geminiAdcInEnv({ GOOGLE_GENAI_USE_VERTEXAI: 'true' })).toBe(true)
    expect(geminiAdcInEnv({ GEMINI_CLI_USE_COMPUTE_ADC: 'true' })).toBe(true)
    expect(geminiAdcInEnv({ GOOGLE_GENAI_USE_VERTEXAI: 'false', GOOGLE_CLOUD_PROJECT: 'p' })).toBe(false)
    expect(geminiAdcInEnv({})).toBe(false)
  })
  test('no key value reaches the probe output nor accounts.json (all four cases)', async () => {
    __setAutoDetectForTest(true)
    await put('gemini-home/.env', `GEMINI_API_KEY=${FAKE_KEY}\n`)
    await put('kimi/config.toml', `api_key = "${FAKE_KEY}"\n`)
    const file = join(dir, 'accounts.json')
    const out = [await probeAccountIdentity('gemini', null), await probeAccountIdentity('kimi', null)]
    await createHarnessAccounts({ file }).current(['gemini', 'kimi'])
    expect(JSON.stringify(out)).not.toContain(FAKE_KEY)
    expect(await readFile(file, 'utf8')).not.toContain(FAKE_KEY)
    process.env.KIMI_API_KEY = FAKE_KEY
    await put('kimi/config.toml', 'api_key_env = "KIMI_API_KEY"\n')
    expect(JSON.stringify(await probeAccountIdentity('kimi', null))).not.toContain(FAKE_KEY)
  })
  test('gh fallback key equals copilot key, also when copilot writes snake_case last_logged_in_user', async () => {
    __setAutoDetectForTest(true)
    await put('gh/hosts.yml', 'github.com:\n    user: octo\n')
    const viaGh = await probeAccountIdentity('copilot', null)
    await put('copilot/config.json', JSON.stringify({ last_logged_in_user: { host: 'https://github.com', login: 'snakeuser' } }))
    const viaOwn = await probeAccountIdentity('copilot', null)
    expect(viaOwn).toEqual({ key: 'https://github.com:snakeuser', label: 'snakeuser' })
    expect(viaGh.key).toBe('https://github.com:octo')
  })
})
