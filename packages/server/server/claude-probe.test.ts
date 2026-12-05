import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { claudeProbeNote, probeClaudeStatus, readClaudeStatus, type ClaudeRunner } from './claude-probe'

const readText = (p: string): Promise<string> => readFile(p, 'utf8')

let root: string
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'claude-probe-')) })
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

const answer = (body: unknown, code = 0): ClaudeRunner => async () => ({ stdout: JSON.stringify(body, null, 2), code })
const signedIn = { loggedIn: true, authMethod: 'claude.ai', email: 'seat@example.invalid', orgId: 'org', subscriptionType: 'max' }
// What `claude auth status --json` prints when its own `security … -w` read is refused (locked
// keychain / ACL): the item is there, claude cannot open it, so it reports no login and exits 1.
const refused = { loggedIn: false, authMethod: 'none', apiProvider: 'firstParty' }
const never: ClaudeRunner = async () => { throw new Error('the second context must not run') }

describe('readClaudeStatus: what one run of `claude auth status --json` says', () => {
  test('each answer is told apart', () => {
    expect(readClaudeStatus({ stdout: `warning\n${JSON.stringify(signedIn)}\n`, code: 0 })).toEqual({ kind: 'ok', key: 'org:seat@example.invalid', label: 'seat@example.invalid', plan: 'max' })
    expect(readClaudeStatus({ stdout: JSON.stringify(refused), code: 1 }).kind).toBe('signed_out')
    expect(readClaudeStatus({ stdout: '', code: 124 }).kind).toBe('timeout')
    expect(readClaudeStatus({ stdout: 'boom', code: 2 })).toEqual({ kind: 'exit', code: 2 })
    expect(readClaudeStatus({ stdout: 'boom', code: 0 }).kind).toBe('no_json')
    expect(readClaudeStatus({ stdout: '{"loggedIn":true', code: 0 }).kind).toBe('no_json')
    expect(readClaudeStatus({ stdout: '{"loggedIn":true}', code: 0 })).toEqual({ kind: 'no_identity', loggedIn: true })
  })
})

describe('CONTAS.LOGIN-MAC-KEYCHAIN: the login context is not the only witness on macOS', () => {
  test('macOS: refused in the login context, answered outside it → the account is identified', async () => {
    const found = await probeClaudeStatus(root, { readText, platform: 'darwin', run: answer(refused, 1), runOutside: answer(signedIn) })
    expect(found).toEqual({ kind: 'ok', key: 'org:seat@example.invalid', label: 'seat@example.invalid', plan: 'max' })
    expect(claudeProbeNote(root)).toBeUndefined()
  })
  test('macOS: no answer in the login context (timeout, crash) → still asked outside it', async () => {
    for (const code of [124, 127, 1]) {
      const found = await probeClaudeStatus(root, { readText, platform: 'darwin', run: async () => ({ stdout: '', code }), runOutside: answer(signedIn) })
      expect(found.kind).toBe('ok')
    }
  })
  test('refused in both contexts: signed out, and the reason is kept for the dialog', async () => {
    const found = await probeClaudeStatus(root, { readText, platform: 'darwin', run: answer(refused, 1), runOutside: answer(refused, 1) })
    expect(found.kind).toBe('signed_out')
    expect(claudeProbeNote(root)).toBe('`claude auth status` answered "not logged in" (asked in the sign-in context and outside it)')
  })
  test('outside tmux fails to run: the login context\'s own answer stands', async () => {
    const found = await probeClaudeStatus(root, { readText, platform: 'darwin', run: answer(refused, 1), runOutside: async () => { throw new Error('spawn') } })
    expect(found.kind).toBe('signed_out')
  })
  test('elsewhere there is one context only', async () => {
    const found = await probeClaudeStatus(root, { readText, platform: 'linux', run: answer(refused, 1), runOutside: never })
    expect(found.kind).toBe('signed_out')
    expect(claudeProbeNote(root)).toBe('`claude auth status` answered "not logged in"')
  })
  test('a first answer that identifies never asks twice', async () => {
    expect((await probeClaudeStatus(root, { readText, platform: 'darwin', run: answer(signedIn), runOutside: never })).kind).toBe('ok')
  })
})

describe('logged in, but the status names no e-mail or organization', () => {
  // A stored account login answers authMethod claude.ai; oauth_token is an outside token (overridden).
  const nameless = answer({ loggedIn: true, authMethod: 'claude.ai', subscriptionType: 'max' })
  test('the root\'s own .claude.json names the account, keyed exactly as the status would', async () => {
    await writeFile(join(root, '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress: 'seat@example.invalid', organizationUuid: 'org', accessToken: 'FAKE_TOKEN' } }))
    const found = await probeClaudeStatus(root, { readText, platform: 'linux', run: nameless, runOutside: never })
    expect(found).toEqual({ kind: 'ok', key: 'org:seat@example.invalid', label: 'seat@example.invalid', plan: 'max' })
    expect(JSON.stringify(found)).not.toContain('FAKE_TOKEN')
  })
  test('no .claude.json: no identity, and the reason says so', async () => {
    expect((await probeClaudeStatus(root, { readText, platform: 'linux', run: nameless, runOutside: never })).kind).toBe('no_identity')
    expect(claudeProbeNote(root)).toBe('`claude auth status` answered "logged in" with no e-mail or organization')
  })
  test('the file is never believed over "not logged in", nor for a status without loggedIn:true', async () => {
    await writeFile(join(root, '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress: 'stale@example.invalid' } }))
    expect((await probeClaudeStatus(root, { readText, platform: 'linux', run: answer(refused, 1), runOutside: never })).kind).toBe('signed_out')
    expect((await probeClaudeStatus(root, { readText, platform: 'linux', run: answer({}), runOutside: never })).kind).toBe('no_identity')
  })
  test('the default root (null) reads no file', async () => {
    expect((await probeClaudeStatus(null, { readText, platform: 'linux', run: nameless, runOutside: never })).kind).toBe('no_identity')
  })
})

describe('the reason of a probe', () => {
  test('is there while the probe has not answered yet', async () => {
    let release!: () => void
    const pending = probeClaudeStatus(root, { readText, platform: 'linux', run: () => new Promise(r => { release = () => r({ stdout: JSON.stringify(signedIn), code: 0 }) }), runOutside: never })
    expect(claudeProbeNote(root)).toBe('`claude auth status` has not answered yet')
    release()
    await pending
    expect(claudeProbeNote(root)).toBeUndefined()
  })
  test('a failed run names its exit status, never what it printed', async () => {
    await probeClaudeStatus(root, { readText, platform: 'linux', run: async () => ({ stdout: 'sk-ant-SECRET', code: 3 }), runOutside: never })
    expect(claudeProbeNote(root)).toBe('`claude auth status` failed with exit status 3')
  })
})
