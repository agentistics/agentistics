// PV.4b follow-ups (proof of 2.236.0): a vault failure and an unreachable Cloud are two sentences,
// `logout` on a machine that never paired is a no-op, and `--help` is the dispatcher's own table.
// No network and no real vault: the sealed store and `fetch` are fakes.
import { describe, expect, test } from 'bun:test'
import { existsSync } from 'node:fs'
import { VaultRefusalError } from '@agentistics/vault'
import { AGENTISTICS_DATA_DIR } from '../config'
import { CLOUD_VERBS, parseCloudArgs, runCloud, type CloudCliDeps } from '../cli-cloud'
import { cloudSealedPath } from '../data-dir'
import { cloudCliIo } from '../vault/client'
import { handleCloudOp, type CloudOp } from './ops'
import type { CloudFetch } from './client'
import type { SealedStore } from './identity'

const CLOUD = 'https://cloud.example.test'
const VAULT = 'Windows (DPAPI) did not answer (timeout), so no vault was created and nothing was stored.'

const brokenVault: SealedStore = {
  dir: '/nonexistent/broken-vault',
  read: async () => null,
  write: async () => { throw new VaultRefusalError('protector-unavailable', VAULT) },
  remove: async () => {},
}
const emptyVault: SealedStore = { dir: '/nonexistent/empty-vault', read: async () => null, write: async () => {}, remove: async () => {} }

const down: CloudFetch = async () => { throw new TypeError('connect failed: SECRET-DETAIL') }
const up: CloudFetch = async () => new Response('', { status: 404 })

function run(args: string[], store: SealedStore, fetch: CloudFetch, extra: Partial<CloudCliDeps> = {}) {
  const lines: string[] = []
  const asked: string[] = []
  const deps: CloudCliDeps = {
    env: { AGENTISTICS_CLOUD_URL: CLOUD },
    prefs: async () => ({}),
    ask: async (req) => { asked.push(req.op); return handleCloudOp(req.op as CloudOp, req, { store, fetch }) },
    serviceDown: 'the service is not running',
    out: (l) => lines.push(l),
    err: (l) => lines.push(l),
    ...extra,
  }
  return runCloud(args, deps).then((code) => ({ code, text: lines.join('\n'), asked }))
}

describe('login: the vault and the Cloud fail separately', () => {
  test('a broken vault with the Cloud down says both, and never the raw error', async () => {
    const r = await run(['login', '--device'], brokenVault, down)
    expect(r.code).toBe(1)
    expect(r.text).toContain('vault on this computer')
    expect(r.text).toContain(VAULT)
    expect(r.text).toContain('agentop vault status')
    expect(r.text).toContain('Cloud unreachable')
    expect(r.text).toContain(CLOUD)
    expect(r.text).not.toContain('SECRET-DETAIL')
  })

  test('a long vault sentence is printed whole: its fix is at the end', async () => {
    const long = `${'x'.repeat(700)} run \`agentop vault init --protector passphrase\`.`
    const store: SealedStore = { ...brokenVault, write: async () => { throw new VaultRefusalError('protector-unavailable', long) } }
    const r = await run(['login', '--device'], store, up)
    expect(r.text).toContain(long)
  })

  test('a broken vault with the Cloud up says only the vault', async () => {
    const r = await run(['login', '--device'], brokenVault, up)
    expect(r.code).toBe(1)
    expect(r.text).toContain('vault on this computer')
    expect(r.text).not.toContain('Cloud unreachable')
  })

  test('a working vault with the Cloud down says Cloud unreachable and nothing about the vault', async () => {
    const identity = new Map<string, Uint8Array>()
    const store: SealedStore = {
      dir: '/nonexistent/working-vault',
      read: async (f) => identity.get(f)?.slice() ?? null,
      write: async (f, _p, bytes) => { identity.set(f, bytes.slice()) },
      remove: async (f) => { identity.delete(f) },
    }
    const r = await run(['login', '--device'], store, down)
    expect(r.code).toBe(1)
    expect(r.text).toContain('Cloud unreachable')
    expect(r.text).not.toContain('vault')
    expect(r.text).not.toContain('SECRET-DETAIL')
  })

  test('the reachability probe sends no credential and follows no redirect', async () => {
    const seen: Request[] = []
    await handleCloudOp('cloud-login-start', { url: CLOUD, name: 'box' }, { store: brokenVault, fetch: async (req) => { seen.push(req); return new Response('') } })
    expect(seen).toHaveLength(1)
    expect(seen[0]!.method).toBe('HEAD')
    expect(seen[0]!.redirect).toBe('manual')
    expect(Array.from(seen[0]!.headers as unknown as Iterable<[string, string]>)).toEqual([])
  })
})

describe('logout on a machine that never paired is a no-op', () => {
  const NOT_SIGNED_IN = 'Not signed in to Agentistics Cloud.'

  test('no URL, no credential: exit 0, one line, nothing asked', async () => {
    for (const args of [['logout'], ['logout', '--local']]) {
      const r = await run(args, emptyVault, down, { env: {}, paired: async () => false })
      expect(r).toEqual({ code: 0, text: NOT_SIGNED_IN, asked: [] })
    }
  })

  test('the service answering "not connected" is the same line, with or without a URL', async () => {
    for (const env of [{}, { AGENTISTICS_CLOUD_URL: CLOUD }]) {
      const r = await run(['logout'], emptyVault, down, { env })
      expect(r.code).toBe(0)
      expect(r.text).toBe(NOT_SIGNED_IN)
    }
  })

  test('a paired machine with no configured URL can still log out (the credential names the Cloud)', async () => {
    const r = await run(['logout'], emptyVault, down, { env: {}, paired: async () => true, ask: async () => ({ ok: true, connected: true, cloudUrl: CLOUD, outcome: 'disconnected' }) })
    expect(r.code).toBe(0)
    expect(r.text).toContain(`Disconnected from ${CLOUD}`)
    expect(r.text).not.toContain('Note:')
  })

  test('status needs no URL any more: signed out it says so (the default account page is only used by login)', async () => {
    const r = await run(['status'], emptyVault, down, { env: {} })
    expect(r.code).toBe(1)
    expect(r.text).toContain('Not connected')
    expect(r.text).not.toContain('No Agentistics Cloud URL')
  })

  test('the real CLI wiring reads "paired" off the credential file', async () => {
    expect(AGENTISTICS_DATA_DIR).toBeTruthy()
    // The data dir is shared by the whole run: another file may have sealed a credential there
    // already. The wiring is right when `paired` follows the file, whichever state it is in.
    expect(await cloudCliIo().paired()).toBe(existsSync(cloudSealedPath('credential')))
  })
})

describe('--help lists every verb from the dispatcher’s table only with a configured URL', () => {
  test('every spelling with a URL exits 0 and asks nothing', async () => {
    for (const args of [['--help'], ['-h'], ['help'], ['login', '--help'], ['keys', '-h']]) {
      const r = await run(args, emptyVault, down)
      expect(r.code).toBe(0)
      expect(r.asked).toEqual([])
      for (const v of CLOUD_VERBS) {
        const line = r.text.split('\n').find((l) => l.includes(`agentop cloud ${v.usage}`))
        expect(line).toContain(v.summary)
      }
    }
  })

  test('the table covers the verbs of this build, each with one line', () => {
    expect(CLOUD_VERBS.map((v) => v.words.join(' '))).toEqual([
      'login', 'status', 'logout', 'tunnel status', 'tunnel on', 'tunnel off',
      'viewers list', 'viewers revoke', 'viewers pair', 'viewers reveal', 'viewers confirm', 'viewers cancel', 'viewers untrust', 'viewers pending', 'viewers offer', 'viewers sync', 'keys setup', 'keys recover', 'keys status', 'keys words',
      'backup passkey add', 'backup passkey list', 'backup passkey remove', 'backup passkey test',
    ])
    for (const v of CLOUD_VERBS) {
      expect(v.summary).not.toContain('\n')
      expect(v.summary.length).toBeGreaterThan(10)
      expect(parseCloudArgs([...v.words, ...v.example]).kind).not.toBe('error')
    }
  })

  test('login --help with a URL explains the browser sign-in and --device', async () => {
    for (const args of [['login', '--help'], ['login', '-h']]) {
      const r = await run(args, emptyVault, down)
      expect(r.code).toBe(0)
      const line = r.text.split('\n').find((l) => l.includes('agentop cloud login'))
      expect(line).toContain('browser')
      expect(line).toContain('127.0.0.1')
      expect(line).toContain('--device')
    }
  })

  test('no verb or an unknown one is still a usage error that lists the verbs', async () => {
    for (const args of [[], ['nope'], ['keys'], ['status', 'x']]) {
      const r = await run(args, emptyVault, down)
      expect(r.code).toBe(2)
      expect(r.text).toContain('agentop cloud logout [--local]')
    }
  })
})
