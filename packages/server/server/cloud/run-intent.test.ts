import { describe, expect, test, spyOn } from 'bun:test'
import * as crypto from 'node:crypto'
import { createDecipheriv, webcrypto } from 'node:crypto'
import { encryptRunProjectForTest, initiateCloudRunIntent, initiateRunIntent, makeCloudRunIntent, validCloudRunIntentBody, CLOUD_INTENT_HARNESSES, isRunIntentLink, makeRunIntent, resolveRunMachine, validRunIntentBody, type RunIntentBody } from './run-intent'
import { browserCandidates, encodePowerShellOpen } from './login-env'

const machines = [{ id: 'm-local', name: 'local', thisMachine: true }, { id: 'm-1', name: 'laptop' }, { id: 'm-2', name: 'laptop-work' }, { id: 'm-3', name: 'desktop' }] as const
describe('owner machine resolution', () => {
  test('exact name wins over longer prefixes; ids and unique prefixes work', () => {
    expect(resolveRunMachine(machines, 'laptop')).toEqual({ kind: 'one', machine: machines[1] })
    expect(resolveRunMachine(machines, 'desk')).toEqual({ kind: 'one', machine: machines[3] })
    expect(resolveRunMachine(machines, 'm-3')).toEqual({ kind: 'one', machine: machines[3] })
  })
  test('ambiguous, absent, empty and this computer never resolve to a target', () => {
    expect(resolveRunMachine(machines, 'lap')).toEqual({ kind: 'ambiguous', machines: machines.slice(1, 3) })
    for (const name of ['local', 'absent', '']) expect(resolveRunMachine(machines, name)).toEqual({ kind: 'none', machines: [] })
    expect(resolveRunMachine([{ id: 'm-1', name: 'same' }, { id: 'm-2', name: 'same' }], 'same').kind).toBe('ambiguous')
  })
})

async function decrypt(body: RunIntentBody, k: string) {
  const packed = Buffer.from(body.pc, 'base64url')
  const key = await webcrypto.subtle.importKey('raw', Buffer.from(k, 'base64url'), 'AES-GCM', false, ['decrypt'])
  return new TextDecoder().decode(await webcrypto.subtle.decrypt({ name: 'AES-GCM', iv: packed.subarray(0, 12),
    additionalData: Buffer.from(`${body.intentId}\0${body.machineId}\0${body.harness}`, 'utf8') }, key, packed.subarray(12)))
}

test('Cloud r2.1 wire vector decrypts with NUL-delimited AAD', async () => {
  // Public synthetic fixture, never a real intent key.
  const key = Buffer.from('000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f', 'hex')
  const pc = 'AAECAwQFBgcICQoLaHW5aa6WsnruJLjqxYUZHhUArStYJt5daVAcheC9eUw'
  const fields = ['01234567-89ab-4cde-8123-456789abcdef', 'machine-test', 'codex', '/workspace/atlas'] as const
  const packed = Buffer.from(pc, 'base64url')
  const iv = packed.subarray(0, 12)
  const decipher = createDecipheriv('aes-256-gcm', key, iv)
  decipher.setAAD(Buffer.from(fields.slice(0, 3).join('\0'), 'utf8'))
  decipher.setAuthTag(packed.subarray(-16))
  expect(Buffer.concat([decipher.update(packed.subarray(12, -16)), decipher.final()]).toString('utf8')).toBe(fields[3])
  expect(await decrypt({ intentId: fields[0], machineId: fields[1], harness: fields[2], mode: 'ask', pc }, key.toString('base64url'))).toBe(fields[3])
  // The wire fixture exercises decoding; the public encrypt path still requires IDENT.
  expect(() => encryptRunProjectForTest(...fields, key, iv)).toThrow('invalid_intent')
  const validFields = [fields[0], fields[1], fields[2], '-workspace-atlas'] as const
  for (let i = 0; i < fields.length; i++) {
    const changed = [...validFields] as [string, string, string, string]
    changed[i] = `${changed[i]}\0`
    expect(() => encryptRunProjectForTest(...changed, key, iv)).toThrow('invalid_intent')
  }
  for (const [cloudUrl, machineId, harness, projectId] of [
    ['https://cloud.example\0', 'machine-01', 'codex', '-project'],
    ['https://cloud.example', 'machine-01\0', 'codex', '-project'],
    ['https://cloud.example', 'machine-01', 'codex\0', '-project'],
    ['https://cloud.example', 'machine-01', 'codex', '-project\0'],
  ] as const) expect(() => makeRunIntent(cloudUrl, machineId, harness, projectId)).toThrow('invalid_intent')
  const imported = await webcrypto.subtle.importKey('raw', key, 'AES-GCM', false, ['decrypt'])
  for (const separator of ['', ':', '\n']) await expect(webcrypto.subtle.decrypt({ name: 'AES-GCM', iv,
    additionalData: Buffer.from(fields.slice(0, 3).join(separator)) }, imported, packed.subarray(12))).rejects.toThrow()
})

test('project IDENT is capped at 128 characters before any client call', async () => {
  const fit = makeRunIntent('https://cloud.example', 'm-1', 'codex', 'a'.repeat(128))
  expect(validRunIntentBody(fit.body)).toBe(true)
  expect(validRunIntentBody({ ...fit.body, pc: 'A'.repeat(1025) })).toBe(false)
  for (const project of ['', 'a/b', 'with space']) expect(() => makeRunIntent('https://cloud.example', 'm-1', 'codex', project)).toThrow('invalid_intent')
  expect(() => makeRunIntent('https://cloud.example', 'm-1', 'codex', 'a'.repeat(129))).toThrow('project_too_long')
  expect(await initiateRunIntent({ machine: 'desk', harness: 'codex', projectId: 'a'.repeat(129) }, {
    enabled: async () => true, ask: async () => { throw new Error('client must not be called') },
  })).toEqual({ ok: false, code: 'project_too_long' })
})

test('closed Cloud body, randomized AES-256-GCM, and browser link with exactly i and k', async () => {
  const intent = makeRunIntent('https://cloud.example', 'm-1', 'codex', '-home-owner-private-project')
  const another = makeRunIntent('https://cloud.example', 'm-1', 'codex', '-home-owner-private-project')
  expect(Object.keys(intent.body).sort()).toEqual(['harness', 'intentId', 'machineId', 'mode', 'pc'])
  expect(intent.body.mode).toBe('ask')
  expect(validRunIntentBody(intent.body)).toBe(true)
  expect(validRunIntentBody({ ...intent.body, intentId: 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA' })).toBe(false)
  for (const harness of ['claude', 'codex', 'gemini', 'opencode', 'copilot', 'antigravity', 'kimi', 'hermes']) {
    for (const mode of ['plan', 'ask', 'accept-edits', 'bypass']) expect(validRunIntentBody({ ...intent.body, harness, mode })).toBe(true)
  }
  for (const extra of ['projectId', 'prompt', 'title', 'key', 'k']) expect(validRunIntentBody({ ...intent.body, [extra]: 'private' })).toBe(false)
  for (const harness of ['native', 'shell', '', 'Claude']) expect(validRunIntentBody({ ...intent.body, harness })).toBe(false)
  for (const mode of ['auto', 'no-questions', null]) expect(validRunIntentBody({ ...intent.body, mode })).toBe(false)
  const { mode, ...withoutMode } = intent.body
  expect(validRunIntentBody(withoutMode)).toBe(true)
  const url = new URL(intent.link)
  expect(url.origin + url.pathname).toBe('https://cloud.example/app/rodar')
  expect(url.search).toBe('')
  const params = new URLSearchParams(url.hash.slice(1))
  expect([...params.keys()]).toEqual(['i', 'k'])
  expect(params.get('i')).toBe(intent.body.intentId)
  const k = params.get('k')!
  expect(k).toMatch(/^[A-Za-z0-9_-]{43}$/)
  expect(Buffer.from(k, 'base64url')).toHaveLength(32)
  expect(JSON.stringify(intent.body)).not.toContain(k)
  expect(JSON.stringify(intent.body)).not.toContain('private-project')
  expect(intent.body.pc).not.toBe(another.body.pc)
  expect(new URL(another.link).hash).not.toBe(url.hash)
  const anotherKey = new URLSearchParams(new URL(another.link).hash.slice(1)).get('k')!
  expect(anotherKey).not.toBe(k)
  expect(await decrypt(intent.body, k)).toBe('-home-owner-private-project')
  await expect(decrypt(intent.body, anotherKey)).rejects.toThrow()
  for (const change of [{ intentId: another.body.intentId }, { machineId: 'm-other' }, { harness: 'claude' }]) {
    await expect(decrypt({ ...intent.body, ...change }, k)).rejects.toThrow()
  }
  expect(isRunIntentLink(intent.link)).toBe(true)
  expect(browserCandidates({ platform: 'linux', env: { DISPLAY: ':1' } }, intent.link)).toEqual([['xdg-open', intent.link]])
  for (const bad of [intent.link + '&', intent.link + '&prompt=hello', intent.link + '&i=x', intent.link.replace('#i=', '#x='), intent.link.replace('/app/rodar', '/evil'), intent.link + '#', intent.link.replace('&k=', '&k=%')]) {
    expect(isRunIntentLink(bad)).toBe(false)
    expect(browserCandidates({ platform: 'linux', env: { WSL_DISTRO_NAME: 'x' } }, bad)).toEqual([])
  }
})

test('fresh IVs even when two encryptions use the same key', () => {
  const randomBytes = crypto.randomBytes
  const entropy = spyOn(crypto, 'randomBytes').mockImplementation(((size: number) =>
    size === 32 ? Buffer.alloc(32, 7) : randomBytes(size)) as typeof crypto.randomBytes)
  try {
    const a = makeRunIntent('https://cloud.example', 'm-1', 'codex', '-project')
    const b = makeRunIntent('https://cloud.example', 'm-1', 'codex', '-project')
    expect(new URLSearchParams(new URL(a.link).hash.slice(1)).get('k')).toBe(new URLSearchParams(new URL(b.link).hash.slice(1)).get('k'))
    expect(Buffer.from(a.body.pc, 'base64url').subarray(0, 12)).not.toEqual(Buffer.from(b.body.pc, 'base64url').subarray(0, 12))
  } finally { entropy.mockRestore() }
})

test('launcher refuses hostile cloud hosts and noncanonical links; PowerShell uses argv', () => {
  const good = makeRunIntent('https://cloud.example', 'm-1', 'codex', '-project').link
  for (const host of ["cl'oud.example", 'cl;oud.example', "a';calc;'b.example", 'cloud_example']) {
    expect(() => makeRunIntent(`https://${host}`, 'm-1', 'codex', '-project')).toThrow('invalid_intent')
    const bad = good.replace('cloud.example', host)
    expect(isRunIntentLink(bad)).toBe(false)
    for (const platform of ['linux', 'win32', 'darwin'] as const) expect(browserCandidates({ platform, env: { WSL_DISTRO_NAME: 'x' } }, bad)).toEqual([])
  }
  for (const bad of [good.replace('cloud.example', 'CLOUD.example'), good.replace('cloud.example', 'cloud.example:443'), good.replace('https:', 'https:\n')]) {
    expect(isRunIntentLink(bad)).toBe(false)
    expect(browserCandidates({ platform: 'linux', env: { WSL_DISTRO_NAME: 'x' } }, bad)).toEqual([])
  }
  const candidates = browserCandidates({ platform: 'linux', env: { WSL_DISTRO_NAME: 'x' } }, good)
  expect(candidates[1]!.slice(0, 3)).toEqual(['powershell.exe', '-NoProfile', '-NonInteractive'])
  expect(candidates[1]![3]).toBe('-EncodedCommand')
  const decode = (b64: string) => Buffer.from(b64, 'base64').toString('utf16le')
  expect(decode(candidates[1]![4]!)).toBe(`Start-Process '${good}'`)
  expect(good).toContain('#')
  const login = 'https://cloud.example/oauth/authorize?client_id=a&state=b#frag'
  expect(decode(encodePowerShellOpen(login))).toBe(`Start-Process '${login}'`)
  expect(decode(encodePowerShellOpen("https://x.example/a'b"))).toBe("Start-Process 'https://x.example/a''b'")
})

test('every harness sends at most Ask without an advertised remote ceiling', () => {
  for (const harness of ['claude', 'codex', 'gemini', 'opencode', 'copilot', 'antigravity', 'kimi', 'hermes']) {
    for (const mode of ['ask', 'accept-edits', 'bypass'] as const) expect(makeRunIntent('https://cloud.example', 'm-1', harness, '-project', mode).body.mode).toBe('ask')
    expect(makeRunIntent('https://cloud.example', 'm-1', harness, '-project', 'plan').body.mode).toBe('plan')
  }
})

test('only the owner directory is used; no credential, switch off, unknown and ambiguous never post', async () => {
  const headers: Record<string, unknown>[] = []
  const ask = async (h: { op: string } & Record<string, unknown>) => {
    headers.push(h)
    if (h.op === 'cloud-status') return { ok: true, connected: true, cloudUrl: 'https://cloud.example', machine: { id: 'm-local' } }
    if (h.op === 'cloud-account') return { ok: true, computers: { computers: machines } }
    return { ok: true }
  }
  const input = { machine: 'desk', harness: 'claude', projectId: '-home-private' }
  expect((await initiateRunIntent(input, { enabled: async () => false, ask })).ok).toBe(false)
  expect(headers).toEqual([])
  for (const machine of ['foreign-machine', 'lap', 'local']) expect((await initiateRunIntent({ ...input, machine }, { enabled: async () => true, ask })).ok).toBe(false)
  expect(headers.some(h => h.op === 'cloud-run-intent')).toBe(false)
  expect((await initiateRunIntent(input, { enabled: async () => true, ask: async () => ({ ok: true, connected: false }) })).ok).toBe(false)
  const result = await initiateRunIntent(input, { enabled: async () => true, ask })
  expect(result.ok).toBe(true)
  const posted = headers.filter(h => h.op === 'cloud-run-intent')
  expect(posted).toHaveLength(1)
  expect(validRunIntentBody(posted[0]!.intent)).toBe(true)
  expect(posted[0]!.intent).toMatchObject({ machineId: 'm-3', harness: 'claude', mode: 'ask' })
  expect(JSON.stringify(posted)).not.toContain('-home-private')
})

describe('the Cloud form (a Nuvem run that asks for Vault keys)', () => {
  test('the accepted assistants are the contract’s Cloud-form enum, same three in the same order', async () => {
    const spec = Bun.YAML.parse(await Bun.file(new URL('../../../contract/openapi/machine-v1.yaml', import.meta.url)).text()) as any
    const cloudForm = spec.components.schemas.RunIntentRequest.oneOf.find((f: any) => f.properties.target)
    expect([...CLOUD_INTENT_HARNESSES]).toEqual(['claude', 'gemini', 'copilot'])
    expect(cloudForm.properties.harness.enum).toEqual([...CLOUD_INTENT_HARNESSES])
  })

  test('a closed body with no machine and no grants; pc opens under the Cloud’s AAD; Bypass is never asked for', async () => {
    const made = makeCloudRunIntent('https://cloud.example', { harness: 'claude', mode: 'bypass', repo: 'acme/app', branch: 'main' })
    expect(Object.keys(made.body).sort()).toEqual(['branch', 'harness', 'intentId', 'mode', 'pc', 'repo', 'target'])
    expect(made.body).toMatchObject({ target: 'cloud', mode: 'accept-edits', repo: 'acme/app' })
    expect(isRunIntentLink(made.link)).toBe(true)
    const k = new URLSearchParams(new URL(made.link).hash.slice(1)).get('k')!
    expect(await decrypt({ ...made.body, machineId: 'cloud' }, k)).toBe('acme-app')
    expect(validCloudRunIntentBody(made.body)).toBe(true)
    expect(validRunIntentBody(made.body)).toBe(false)
    for (const bad of [{ machineId: 'm' }, { grantIds: [] }, { keyIds: ['k'] }, { harness: 'codex' }, { target: 'device' }, { repo: 'a\u0000' }]) {
      expect(validCloudRunIntentBody({ ...made.body, ...bad })).toBe(false)
    }
  })

  test('the repository is owner/name and nothing else (contract 1.37)', () => {
    const made = makeCloudRunIntent('https://cloud.example', { harness: 'claude', repo: 'acme/app' })
    for (const repo of ['a/b', 'Acme-1/my.app_2-x', `${'a'.repeat(39)}/${'n'.repeat(100)}`, 'acme/...', 'acme/.github', 'acme/git']) {
      expect({ repo, ok: validCloudRunIntentBody({ ...made.body, repo }) }).toEqual({ repo, ok: true })
    }
    for (const repo of ['', 'acme', 'github.com/acme/app', 'https://github.com/acme/app', 'git@github.com:acme/app', 'acme/app.git', 'acme/app.GiT',
      'acme/.', 'acme/..', '-acme/app', 'acme-/app', 'ac_me/app', `${'a'.repeat(40)}/app`, `acme/${'n'.repeat(101)}`, 'acme/app/', 'acme/a pp', 'acme/app\n']) {
      expect({ repo, ok: validCloudRunIntentBody({ ...made.body, repo }) }).toEqual({ repo, ok: false })
    }
  })

  test('a repository in another form is refused on its field, and nothing is asked of the Cloud', async () => {
    const asked: string[] = []
    const ask = async (m: { op: string }) => { asked.push(m.op); return { ok: true, connected: true, cloudUrl: 'https://cloud.example' } }
    expect(await initiateCloudRunIntent({ harness: 'claude', repo: 'https://github.com/acme/app' }, { enabled: async () => true, ask: ask as never }))
      .toEqual({ ok: false, code: 'invalid_body', field: 'repo' })
    expect(asked).toEqual(['cloud-status'])
  })

  test('nothing is sent while the switch is off or the computer unpaired; a 404 is the runner not served', async () => {
    const asked: string[] = []
    const ports = (on: boolean, connected: boolean, reply: Record<string, unknown>) => ({
      enabled: async () => on,
      ask: async (h: { op: string }) => { asked.push(h.op); return h.op === 'cloud-status' ? { ok: true, connected, cloudUrl: 'https://cloud.example' } : reply },
    })
    expect(await initiateCloudRunIntent({ harness: 'claude' }, ports(false, true, { ok: true }))).toEqual({ ok: false, code: 'unlinked' })
    expect(asked).toEqual([])
    expect(await initiateCloudRunIntent({ harness: 'claude' }, ports(true, false, { ok: true }))).toEqual({ ok: false, code: 'unlinked' })
    expect(asked).toEqual(['cloud-status'])
    expect(await initiateCloudRunIntent({ harness: 'claude' }, ports(true, true, { ok: false, code: 'unknown_machine' }))).toEqual({ ok: false, code: 'cloud_unavailable' })
    expect(await initiateCloudRunIntent({ harness: 'claude' }, ports(true, true, { ok: true }))).toMatchObject({ ok: true, link: expect.stringContaining('/app/rodar#i=') })
    for (const code of ['used', 'confirm_in_progress'] as const) expect(await initiateCloudRunIntent({ harness: 'claude' }, ports(true, true, { ok: false, code }))).toEqual({ ok: false, code })
    expect(await initiateCloudRunIntent({ harness: 'claude' }, ports(true, true, { ok: false, code: 'invalid_body', field: 'branch' }))).toEqual({ ok: false, code: 'invalid_body', field: 'branch' })
    expect(await initiateCloudRunIntent({ harness: 'claude' }, ports(true, true, { ok: false, code: 'invalid_body', field: 'x' }))).toEqual({ ok: false, code: 'invalid_body' })
  })
})
