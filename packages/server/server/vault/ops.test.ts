/**
 * SECRETS.4 §5.2 / §11 S4.1 — "no socket op returns plaintext". Every op in the closed list is driven
 * over a REAL `vault.sock` while the vault holds a marker secret (a GitHub token), and the marker
 * must appear in no reply and no reply body.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { CREDENTIAL_FILE, IDENTITY_FILE } from '../cloud/identity'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { openRecord } from '@agentistics/vault'
import { AGENTISTICS_DATA_DIR } from '../config'
import { __resetVaultForTests, ensureVaultOpen, sealToFile, vaultRole } from './service'
import { askVault, startVaultSocket, stopVaultSocket } from './socket'
import { VAULT_OPS, githubUrlAllowed, handleVaultOp, installVaultOps } from './ops'
import { GITHUB_BACKUP_SEALED_FILE } from '../backup/github-store'

const M = 'TEST-NOT-A-SECRET-' + randomBytes(8).toString('hex')
const GH_TOKEN = M + '-gh'
const enc = (s: string) => new TextEncoder().encode(s)
let sock = ''

function clean(x: unknown, body?: Uint8Array | null): void {
  expect(JSON.stringify(x)).not.toContain(M)
  if (body) expect(Buffer.from(body).toString('latin1')).not.toContain(M)
}

beforeAll(async () => {
  expect(vaultRole()).toBe('holder')
  __resetVaultForTests({ dir: join(AGENTISTICS_DATA_DIR, 'vault'), lang: 'en' })
  // Every Cloud op is asked below with NO pairing: a credential another file left in the shared data dir would
  // send them to the network, and the identity they create would be sealed under the vault `vault-reset`
  // destroys at the end — unopenable (wrong-machine) for every later file of the run.
  await rm(join(AGENTISTICS_DATA_DIR, CREDENTIAL_FILE), { force: true })
  await rm(join(AGENTISTICS_DATA_DIR, IDENTITY_FILE), { force: true })
  await sealToFile(GITHUB_BACKUP_SEALED_FILE, 'github-backup', 'github-backup',
    enc(JSON.stringify({ url: 'https://github.com/o/r', owner: 'o', repo: 'r', token: GH_TOKEN, keepRemote: 0, deleteLocalAfterUpload: false })))
  installVaultOps()
  sock = join(await mkdtemp(join(tmpdir(), 'agentistics-ops-')), 'vault.sock')
  expect((await startVaultSocket(sock)).ok).toBe(true)
})
afterAll(() => stopVaultSocket())

describe('every vault.sock op, with marker secrets in the vault', () => {
  const requests: Record<(typeof VAULT_OPS)[number], { req: Record<string, unknown> & { op: string }; body?: Uint8Array }> = {
    'fresh-spawn': { req: { op: 'fresh-spawn', harness: 'codex', startedAt: 0, died: false } },
    status: { req: { op: 'status' } },
    lock: { req: { op: 'lock' } },
    unlock: { req: { op: 'unlock' } },
    seal: { req: { op: 'seal', purpose: 'github-backup', name: 'n' }, body: enc(M + '-sealme') },
    'github-config': { req: { op: 'github-config' } },
    // No URL and no pairing: each answers without a network call.
    'cloud-login-start': { req: { op: 'cloud-login-start' } },
    'cloud-login-par': { req: { op: 'cloud-login-par' } },
    'cloud-login-exchange': { req: { op: 'cloud-login-exchange', handle: 'none', code: 'x' } },
    'cloud-login-poll': { req: { op: 'cloud-login-poll', handle: 'none' } },
    'cloud-account': { req: { op: 'cloud-account' } },
    'cloud-run-intent': { req: { op: 'cloud-run-intent', intent: {} } },
    'cloud-consent-set': { req: { op: 'cloud-consent-set', flow: 'metrics', on: false } },
    'cloud-status': { req: { op: 'cloud-status' } },
    // The tunnel supervisor is not installed under test: it answers `tunnel_unavailable`, no network, no secret.
    'cloud-tunnel': { req: { op: 'cloud-tunnel', verb: 'status' } },
    'cloud-logout': { req: { op: 'cloud-logout' } },
    // Machine-key admin: nothing paired here, so each answers a closed word and touches no secret.
    'cloud-forget': { req: { op: 'cloud-forget' } },
    'cloud-mk-rotate': { req: { op: 'cloud-mk-rotate' } },
    'cloud-mk-revert': { req: { op: 'cloud-mk-revert' } },
    // No engine in this build: refused (`not_proxied`) before any credential is read.
    'cloud-proxy': { req: { op: 'cloud-proxy', method: 'GET', path: '/v1/me', search: '' } },
    // The launch switch is off: refused before any credential is read.
    'cloud-handoff': { req: { op: 'cloud-handoff', action: 'list' } },
    'cloud-export': { req: { op: 'cloud-export', action: 'list' } },
    // Not paired in this test: every Cloud backup op answers `not_paired` without a network call, and says no secret.
    'cloud-keys-status': { req: { op: 'cloud-keys-status' } },
    'cloud-keys-setup-begin': { req: { op: 'cloud-keys-setup-begin' } },
    'cloud-keys-setup-commit': { req: { op: 'cloud-keys-setup-commit', handle: 'none', typed: ['a', 'b', 'c'] } },
    'cloud-keys-recover': { req: { op: 'cloud-keys-recover', words: 'abandon '.repeat(23) + 'art' } },
    'cloud-backup-confirm': { req: { op: 'cloud-backup-confirm' } },
    'cloud-backup-upload': { req: { op: 'cloud-backup-upload', path: '/nowhere' } },
    'cloud-backup-list': { req: { op: 'cloud-backup-list' } },
    'cloud-backup-download': { req: { op: 'cloud-backup-download', snapshotId: 'ab-none', destDir: '/nowhere' } },
    'cloud-backup-notices': { req: { op: 'cloud-backup-notices' } },
    'cloud-keys-auto': { req: { op: 'cloud-keys-auto' } },
    'cloud-keys-words-begin': { req: { op: 'cloud-keys-words-begin' } },
    'cloud-keys-words-confirm': { req: { op: 'cloud-keys-words-confirm', handle: 'none', typed: ['a', 'b', 'c'] } },
    'cloud-keys-words-toasted': { req: { op: 'cloud-keys-words-toasted' } },
    'cloud-passkey-begin': { req: { op: 'cloud-passkey-begin', purpose: 'unlock' } },
    'cloud-passkey-poll': { req: { op: 'cloud-passkey-poll', handle: 'none' } },
    'cloud-passkey-paste': { req: { op: 'cloud-passkey-paste', handle: 'none', text: 'agk1.e30' } },
    'cloud-passkey-list': { req: { op: 'cloud-passkey-list' } },
    'cloud-passkey-remove': { req: { op: 'cloud-passkey-remove', credentialId: 'AAAAAAAAAAAAAAAAAAAAAA' } },
    'github-fetch': { req: { op: 'github-fetch', method: 'GET', url: 'https://api.github.com/repos/someone/else' } },
    'vault-init': { req: { op: 'vault-init' } },
    'vault-rekey': { req: { op: 'vault-rekey', protector: 'nope' } },
    'vault-add-passphrase': { req: { op: 'vault-add-passphrase' } },
    'vault-reset': { req: { op: 'vault-reset' } },
    'unlock-code': { req: { op: 'unlock-code', code: '000000' } },
    recover: { req: { op: 'recover', words: 'abandon '.repeat(23) + 'art' } },
    'authenticator-confirm': { req: { op: 'authenticator-confirm', code: '000000' } },
    'recovery-confirm': { req: { op: 'recovery-confirm', typed: ['a', 'b', 'c'] } },
    'presence-enroll': { req: { op: 'presence-enroll', protector: 'hello' } },
    'set-auto-lock': { req: { op: 'set-auto-lock', minutes: 45 } },
    activity: { req: { op: 'activity' } },
    // These two hand out a NEW secret once, by design (asserted separately below): never a held one.
    'authenticator-begin': { req: { op: 'authenticator-begin' } },
    'recovery-begin': { req: { op: 'recovery-begin' } },
    // A one-time code for a page's FIRST enrolment (review S2) — minted, never a held secret.
    'setup-code': { req: { op: 'setup-code', tty: true } },
    // VAULT.PERSONAL §8.3 — without a grant: no refs, a refusal, the text back unchanged.
    'personal-refs': { req: { op: 'personal-refs', managedId: 'nobody' } },
    'personal-ref': { req: { op: 'personal-ref', managedId: 'nobody', ref: 'vault://x' } },
    'personal-scrub': { req: { op: 'personal-scrub', managedId: 'nobody', text: 'plain text' } },
    // The backup's bundle: ciphertext only — the marker secrets must not appear in it.
    'vault-bundle': { req: { op: 'vault-bundle' } },
    // Not a bundle: refused, nothing staged.
    'vault-stage-bundle': { req: { op: 'vault-stage-bundle' }, body: new TextEncoder().encode('{"v":9}') },
  }

  for (const op of VAULT_OPS) {
    if (op === 'vault-reset') continue // destroys the vault — run last, below
    test(`${op}: no marker in the reply`, async () => {
      await ensureVaultOpen()
      const { req, body } = requests[op]
      const r = await askVault(req, { path: sock, ...(body ? { body } : {}) })
      expect(r).not.toBeNull()
      clean(r!.reply, r!.body)
    })
  }

  test('seal returns SEALED bytes that open to the value, under this vault', async () => {
    const o = await ensureVaultOpen()
    const r = await askVault({ op: 'seal', purpose: 'github-backup', name: 'n' }, { path: sock, body: enc(M) })
    expect(r!.reply.ok).toBe(true)
    const back = openRecord({ dek: o!.dek, kid: o!.kid, purpose: 'github-backup', name: 'n', bytes: r!.body! })
    expect(back.ok && new TextDecoder().decode(back.plaintext)).toBe(M)
  })

  test('seal refuses the Cloud records: only the service writes them', async () => {
    for (const purpose of ['cloud-identity', 'cloud-credential']) {
      const r = await askVault({ op: 'seal', purpose, name: purpose }, { path: sock, body: enc('x') })
      expect(r!.reply).toMatchObject({ ok: false, code: 'purpose' })
    }
  })

  test('seal refuses a runner-scope purpose', async () => {
    const r = await askVault({ op: 'seal', purpose: 'cloud-runner/refresh', name: 'n' }, { path: sock, body: enc('x') })
    expect(r!.reply).toMatchObject({ ok: false, code: 'purpose' })
  })

  test('github-config strips the token and says it exists', async () => {
    const r = await askVault({ op: 'github-config' }, { path: sock })
    expect(r!.reply).toMatchObject({ ok: true, state: 'ok', hasToken: true, config: { owner: 'o', repo: 'r' } })
    expect((r!.reply as unknown as { config: Record<string, unknown> }).config.token).toBeUndefined()
  })

  test('github-fetch: the SERVICE adds the token, only for the configured repo, and never echoes it', async () => {
    const seen: string[] = []
    const fake = (async (url: string, init: RequestInit) => {
      seen.push(`${url} ${new Headers(init.headers).get('authorization')}`)
      return new Response(JSON.stringify({ echoedAuth: 'nothing', ok: 1 }), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch
    const ctx = (h: Record<string, unknown>) => ({ header: h, body: null, emit() {}, closed: new Promise<void>(() => {}) })
    const ok = await handleVaultOp(ctx({ op: 'github-fetch', method: 'GET', url: 'https://api.github.com/repos/o/r/releases' }), { fetch: fake })
    expect(ok.reply).toMatchObject({ ok: true, httpStatus: 200 })
    clean(ok.reply, ok.body)
    expect(seen).toEqual([`https://api.github.com/repos/o/r/releases Bearer ${GH_TOKEN}`])
    const other = await handleVaultOp(ctx({ op: 'github-fetch', method: 'GET', url: 'https://api.github.com/repos/o/r2/releases' }), { fetch: fake })
    expect(other.reply.ok).toBe(false)
    expect(seen).toHaveLength(1)
  })

  test('there is no `open` op', async () => {
    const r = await askVault({ op: 'open', purpose: 'github-backup', name: 'github-backup' }, { path: sock })
    expect(r!.reply).toMatchObject({ ok: false, code: 'bad-request' })
    expect(VAULT_OPS as readonly string[]).not.toContain('open')
  })

  test('vault-reset (last): no marker, and the vault is gone', async () => {
    const r = await askVault({ op: 'vault-reset' }, { path: sock })
    clean(r!.reply, r!.body)
    expect(r!.reply.ok).toBe(true)
  })
})

describe('the allowlists', () => {
  test('githubUrlAllowed: only https api/uploads.github.com under /repos/<owner>/<repo>', () => {
    expect(githubUrlAllowed('https://api.github.com/repos/o/r', 'o', 'r')).toBe(true)
    expect(githubUrlAllowed('https://uploads.github.com/repos/o/r/releases/1/assets?name=x', 'o', 'r')).toBe(true)
    for (const u of ['http://api.github.com/repos/o/r', 'https://api.github.com/repos/o/r2', 'https://api.github.com/repos/o/rx/y',
      'https://evil.example/repos/o/r', 'https://api.github.com.evil.example/repos/o/r', 'https://x@api.github.com/repos/o/r',
      'https://api.github.com:444/repos/o/r', 'https://api.github.com/user', 'not a url']) {
      expect(githubUrlAllowed(u, 'o', 'r')).toBe(false)
    }
  })
})
