import { describe, expect, test } from 'bun:test'
import { bunExec } from './exec'
import { childEnv, DUMMY_KEY, gitProxyArgs, suspicious } from './env'

const PROXY = 'http://proxy.runner-system.svc'
const dirty = {
  PATH: '/usr/bin:/bin', LANG: 'C.UTF-8', HOME: '/root', ANTHROPIC_API_KEY: 'sk-ant-REAL', GEMINI_API_KEY: 'AIzaREAL', GH_TOKEN: 'ghp_REAL', GITHUB_TOKEN: 'gho_REAL',
  AWS_SECRET_ACCESS_KEY: 'x', AGX_LEASE_TOKEN: 'lease', ANTHROPIC_BASE_URL: 'https://api.anthropic.com', SSH_AUTH_SOCK: '/tmp/agent',
}

describe('childEnv', () => {
  const env = childEnv(dirty, { proxyUrl: `${PROXY}/`, home: '/home/runner', caFile: '/etc/runner-ca.pem' })
  test('only the dummy key and the proxy URLs reach a child', () => {
    expect(env.ANTHROPIC_API_KEY).toBe(DUMMY_KEY); expect(env.GEMINI_API_KEY).toBe(DUMMY_KEY)
    expect(env.ANTHROPIC_BASE_URL).toBe(`${PROXY}/p/anthropic`); expect(env.GOOGLE_GEMINI_BASE_URL).toBe(`${PROXY}/p/gemini`)
    expect(env.HTTPS_PROXY).toBe(PROXY); expect(env.NO_PROXY).toBe('')
    expect(env.HOME).toBe('/home/runner')
  })
  test('nothing else is inherited: real keys, tokens, the lease and the ssh agent are dropped', () => {
    const joined = JSON.stringify(env)
    for (const s of ['sk-ant-REAL', 'AIzaREAL', 'ghp_REAL', 'gho_REAL', 'lease', '/tmp/agent', 'AWS_', 'GH_TOKEN', 'GITHUB_TOKEN', 'api.anthropic.com']) expect(joined).not.toContain(s)
    expect(suspicious(env, { proxyUrl: PROXY })).toEqual([])
  })
  test('suspicious() would catch a leak', () => {
    expect(suspicious({ ANTHROPIC_API_KEY: 'sk-ant-x', FOO: 'ghp_abc', SOME_URL: 'https://api.anthropic.com' }, { proxyUrl: PROXY }).sort()).toEqual(['ANTHROPIC_API_KEY', 'FOO', 'SOME_URL'])
  })
  test('git goes through the proxy, with no token anywhere', () => {
    expect(gitProxyArgs(`${PROXY}/`)).toEqual(['-c', `url.${PROXY}/git/github.com/.insteadOf=https://github.com/`])
  })
})

describe('a real child process (/proc/<pid>/environ sweep)', () => {
  test('what a spawned child can read from its own environ is the dummy key and proxy URLs only', async () => {
    const env = childEnv(dirty, { proxyUrl: PROXY, home: '/tmp' })
    const r = await bunExec(['cat', '/proc/self/environ'], { env })
    const seen = Object.fromEntries(new TextDecoder().decode(r.stdout).split('\0').filter(Boolean).map(l => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]))
    expect(seen.ANTHROPIC_API_KEY).toBe(DUMMY_KEY)
    expect(suspicious(seen, { proxyUrl: PROXY })).toEqual([])
    for (const k of ['GH_TOKEN', 'GITHUB_TOKEN', 'AWS_SECRET_ACCESS_KEY', 'AGX_LEASE_TOKEN', 'SSH_AUTH_SOCK']) expect(seen[k]).toBeUndefined()
    expect(Object.values(seen).join('\n')).not.toMatch(/REAL|lease/)
  })
  test('a child started with no env gets an empty environment (bunExec never inherits)', async () => {
    const r = await bunExec(['cat', '/proc/self/environ'])
    expect(r.stdout.length).toBe(0)
  })
})
