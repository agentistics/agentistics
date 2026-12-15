import { describe, expect, test } from 'bun:test'
import { webcrypto } from 'node:crypto'
import { encryptRunProjectForTest, initiateRunIntent, isRunIntentLink, makeRunIntent, resolveRunMachine, validRunIntentBody, type RunIntentBody } from './run-intent'
import { browserCandidates } from './login-env'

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

test('NUL-delimited AAD has a fixed cross-client AES-GCM vector', async () => {
  // Public synthetic fixture, never a real intent key.
  const key = Buffer.from('000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f', 'hex')
  const iv = Buffer.from('202122232425262728292a2b', 'hex')
  const fields = ['00000000-0000-4000-8000-000000000001', 'machine-01', 'codex', '-home-owner-project'] as const
  const pc = 'ICEiIyQlJicoKSor_1LJHQm1dXl0GTDjsWqbk7UqmBKFYwUTTZTjNQk3sDW4T9Y'
  expect(encryptRunProjectForTest(...fields, key, iv)).toBe(pc)
  expect(await decrypt({ intentId: fields[0], machineId: fields[1], harness: fields[2], mode: 'ask', pc }, key.toString('base64url'))).toBe(fields[3])
  for (let i = 0; i < fields.length; i++) {
    const changed = [...fields] as [string, string, string, string]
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
  const packed = Buffer.from(pc, 'base64url')
  for (const separator of ['', ':', '\n']) await expect(webcrypto.subtle.decrypt({ name: 'AES-GCM', iv,
    additionalData: Buffer.from(fields.slice(0, 3).join(separator)) }, imported, packed.subarray(12))).rejects.toThrow()
})

test('pc is capped at 1024 characters and oversized projects fail before any client call', async () => {
  const fit = makeRunIntent('https://cloud.example', 'm-1', 'codex', 'a'.repeat(740))
  expect(fit.body.pc).toHaveLength(1024)
  expect(validRunIntentBody(fit.body)).toBe(true)
  expect(validRunIntentBody({ ...fit.body, pc: fit.body.pc + 'A' })).toBe(false)
  expect(() => makeRunIntent('https://cloud.example', 'm-1', 'codex', 'a'.repeat(741))).toThrow('project_too_long')
  expect(await initiateRunIntent({ machine: 'desk', harness: 'codex', projectId: 'a'.repeat(741) }, {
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
  for (const bad of [intent.link + '&prompt=hello', intent.link + '&i=x', intent.link.replace('#i=', '#x='), intent.link.replace('/app/rodar', '/evil'), intent.link + '#', intent.link.replace('&k=', '&k=%')]) expect(isRunIntentLink(bad)).toBe(false)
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
