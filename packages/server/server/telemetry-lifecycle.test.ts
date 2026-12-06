import { describe, expect, test } from 'bun:test'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { ensureTelemetryId, makePayload, replaceTelemetryId, sendByeTelemetry, shouldSendTelemetry, telemetryIdPath } from './telemetry'
import { buildThrowawayEnv, throwawayKeepRefusal } from './cli-run'
import { planUninstall } from './uninstall-plan'

const A = '11111111-1111-4111-8111-111111111111'
const B = '22222222-2222-4222-8222-222222222222'
const dir = () => mkdtemp(join(tmpdir(), 'agentistics-lifecycle-'))
const json = async (p: string) => JSON.parse(await readFile(p, 'utf8'))

describe('1 · test/QA servers never send telemetry', () => {
  test('a throwaway run always carries AGENTISTICS_TELEMETRY=0, even when the caller had it on', () => {
    const env = buildThrowawayEnv('/tmp/h', 'qa-x', 48100, 48101, { PATH: '/usr/bin', AGENTISTICS_TELEMETRY: '1' }, { tmp: '/tmp/t' })
    expect(env.AGENTISTICS_TELEMETRY).toBe('0')
    expect(buildThrowawayEnv('/tmp/h', 'qa-x', 48100, 48101, { PATH: '/usr/bin' }, { tmp: '/tmp/t' }).AGENTISTICS_TELEMETRY).toBe('0')
  })
  test('--keep-env cannot re-enable it', () => {
    expect(throwawayKeepRefusal('AGENTISTICS_TELEMETRY')).not.toBeNull()
  })
  test('the client honours the variable and any named throwaway marker', () => {
    const base = { isCompiled: true, dataDir: '/home/u/.agentistics', tmpDir: '/tmp' }
    expect(shouldSendTelemetry({ ...base, env: {} })).toBe(true)
    expect(shouldSendTelemetry({ ...base, env: { AGENTISTICS_TELEMETRY: '0' } })).toBe(false)
    // `agentop run` stores the run NAME here, not "1": the old `=== '1'` test never matched.
    expect(shouldSendTelemetry({ ...base, env: { AGENTISTICS_THROWAWAY: 'qa-x' } })).toBe(false)
  })
})

describe('2 · the install id lives outside the data dir; previousId on migration', () => {
  test('the default path is outside the data dir, a relocated store keeps it inside', () => {
    const input = { env: {}, os: 'linux', home: '/home/u', dataDir: '/home/u/.agentistics', relocated: false }
    expect(telemetryIdPath(input)).toBe('/home/u/.config/agentistics/telemetry-id.json')
    expect(telemetryIdPath({ ...input, env: { XDG_CONFIG_HOME: '/x' } })).toBe('/x/agentistics/telemetry-id.json')
    expect(telemetryIdPath({ ...input, os: 'win32', env: { APPDATA: 'C:\\A' } })).toContain('agentistics')
    expect(telemetryIdPath({ ...input, dataDir: '/tmp/store', relocated: true })).toBe('/tmp/store/telemetry.json')
    expect(telemetryIdPath(input).startsWith(input.dataDir)).toBe(false)
  })
  test('no legacy file: mints once and keeps it; no previousId', async () => {
    const d = await dir(), path = join(d, 'ext', 'id.json')
    const first = await ensureTelemetryId(path, join(d, 'legacy.json'))
    expect(first.previousId).toBeUndefined()
    expect(await ensureTelemetryId(path, join(d, 'legacy.json'))).toEqual(first)
  })
  test('only a legacy id: it is ADOPTED (same install, same id), no previousId', async () => {
    const d = await dir(), legacy = join(d, 'legacy.json'), path = join(d, 'id.json')
    await writeFile(legacy, JSON.stringify({ id: A, lastSentDay: '2026-12-05' }))
    const state = await ensureTelemetryId(path, legacy)
    expect(state.id).toBe(A); expect(state.previousId).toBeUndefined(); expect(state.lastSentDay).toBe('2026-12-05')
  })
  test('a different legacy id beside the external one becomes previousId, once', async () => {
    const d = await dir(), legacy = join(d, 'legacy.json'), path = join(d, 'id.json')
    await writeFile(path, JSON.stringify({ id: A })); await writeFile(legacy, JSON.stringify({ id: B }))
    expect((await ensureTelemetryId(path, legacy)).previousId).toBe(B)
    expect((await json(path)).previousId).toBe(B)
    // handled: once the ping cleared it, the same legacy file must not link again
    await writeFile(path, JSON.stringify({ ...(await json(path)), previousId: undefined }))
    expect((await ensureTelemetryId(path, legacy)).previousId).toBeUndefined()
  })
  test('the ping carries previousId once, then drops it', async () => {
    const d = await dir(), legacy = join(d, 'legacy.json'), path = join(d, 'id.json')
    await writeFile(path, JSON.stringify({ id: A })); await writeFile(legacy, JSON.stringify({ id: B }))
    const bodies: any[] = []
    const fetchFn = (async (_u: unknown, init: RequestInit) => { bodies.push(JSON.parse(String(init.body))); return new Response('{"ok":true}') }) as unknown as typeof fetch
    const { sendTelemetry } = await import('./telemetry')
    // drive the legacy-aware path through ensure first (explicit statePath disables the default legacy lookup)
    await ensureTelemetryId(path, legacy)
    expect(await sendTelemetry({ env: {}, dataDir: d, tmpDir: '/not-this', statePath: path, isCompiled: true, fetchFn, now: new Date('2026-12-06T10:00:00Z') })).toBe(true)
    expect(bodies[0].previousId).toBe(B)
    expect((await json(path)).previousId).toBeUndefined()
    expect(await sendTelemetry({ env: {}, dataDir: d, tmpDir: '/not-this', statePath: path, isCompiled: true, fetchFn, now: new Date('2026-12-07T10:00:00Z') })).toBe(true)
    expect(bodies[1].previousId).toBeUndefined()
  })
  test('a failed ping keeps previousId for the next try', async () => {
    const d = await dir(), path = join(d, 'id.json')
    await writeFile(path, JSON.stringify({ id: A, previousId: B }))
    const { sendTelemetry } = await import('./telemetry')
    const fetchFn = (async () => new Response('x', { status: 500 })) as unknown as typeof fetch
    expect(await sendTelemetry({ env: {}, dataDir: d, tmpDir: '/not-this', statePath: path, isCompiled: true, fetchFn })).toBe(false)
    expect((await json(path)).previousId).toBe(B)
  })
  test('payload: previousId is lowercase, a UUID, and never equal to id', () => {
    const base = { version: '1', os: 'linux' as const, arch: 'x64', harnesses: [] }
    expect(makePayload({ ...base, id: A, previousId: B.toUpperCase() }).previousId).toBe(B)
    expect(makePayload({ ...base, id: A, previousId: A }).previousId).toBeUndefined()
    expect(makePayload({ ...base, id: A, previousId: 'not-a-uuid' }).previousId).toBeUndefined()
    expect('previousId' in makePayload({ ...base, id: A })).toBe(false)
  })
  test('a reset (erase / rotate) never links to the id it replaces', async () => {
    const d = await dir(), legacy = join(d, 'legacy.json'), path = join(d, 'id.json')
    await writeFile(legacy, JSON.stringify({ id: B })); await writeFile(path, JSON.stringify({ id: A }))
    const fresh = await replaceTelemetryId(path, legacy)
    expect(fresh.id).not.toBe(A); expect(fresh.previousId).toBeUndefined()
    expect((await ensureTelemetryId(path, legacy)).previousId).toBeUndefined()
  })
})

describe('3 · uninstall says goodbye, never blocking', () => {
  const opts = (statePath: string, extra: object = {}) => ({ env: {}, dataDir: '/home/u/.agentistics', tmpDir: '/tmp', isCompiled: true, statePath, ...extra })
  test('POST /v1/bye {id, reason:"uninstall"} to the receiver derived from the ping URL', async () => {
    const d = await dir(), path = join(d, 'id.json'); await writeFile(path, JSON.stringify({ id: A }))
    const calls: { url: string; body: any; method?: string }[] = []
    const fetchFn = (async (u: URL, init: RequestInit) => { calls.push({ url: String(u), body: JSON.parse(String(init.body)), method: init.method }); return new Response('{"ok":true}') }) as unknown as typeof fetch
    expect(await sendByeTelemetry(opts(path, { fetchFn, env: { AGENTISTICS_TELEMETRY_URL: 'https://t.example/v1/ping' } }))).toBe(true)
    expect(calls).toEqual([{ url: 'https://t.example/v1/bye', body: { id: A, reason: 'uninstall' }, method: 'POST' }])
  })
  test('offline / refusal: false, never throws', async () => {
    const d = await dir(), path = join(d, 'id.json'); await writeFile(path, JSON.stringify({ id: A }))
    expect(await sendByeTelemetry(opts(path, { fetchFn: (async () => { throw new Error('offline') }) as unknown as typeof fetch }))).toBe(false)
    expect(await sendByeTelemetry(opts(path, { fetchFn: (async () => new Response('x', { status: 400 })) as unknown as typeof fetch }))).toBe(false)
  })
  test('a receiver that never answers is cut off by the request signal after timeoutMs', async () => {
    const d = await dir(), path = join(d, 'id.json'); await writeFile(path, JSON.stringify({ id: A }))
    let signal: AbortSignal | undefined, abortedAtCall: boolean | undefined
    // Never settles by itself: only the request's own signal can end it.
    const hang = ((_u: unknown, init: RequestInit) => new Promise((_r, rej) => {
      signal = init.signal ?? undefined
      abortedAtCall = signal?.aborted
      signal?.addEventListener('abort', () => rej(signal!.reason))
    })) as unknown as typeof fetch
    const result = await Promise.race([sendByeTelemetry(opts(path, { fetchFn: hang, timeoutMs: 50 })), Bun.sleep(1500).then(() => 'hung')])
    expect(signal).toBeInstanceOf(AbortSignal)
    expect(abortedAtCall).toBe(false)
    expect(signal!.aborted).toBe(true)
    expect(result).toBe(false)
  })
  test('nothing leaves when disabled, throwaway, or the install never had an id (and no id is minted)', async () => {
    const d = await dir(), path = join(d, 'id.json')
    let n = 0; const fetchFn = (async () => { n++; return new Response('{}') }) as unknown as typeof fetch
    expect(await sendByeTelemetry(opts(path, { fetchFn }))).toBe(false)
    await expect(readFile(path, 'utf8')).rejects.toThrow()
    await writeFile(path, JSON.stringify({ id: A }))
    expect(await sendByeTelemetry(opts(path, { fetchFn, enabled: false }))).toBe(false)
    expect(await sendByeTelemetry(opts(path, { fetchFn, env: { AGENTISTICS_TELEMETRY: '0' } }))).toBe(false)
    expect(await sendByeTelemetry(opts(path, { fetchFn, env: { AGENTISTICS_THROWAWAY: 'qa' } }))).toBe(false)
    expect(n).toBe(0)
  })
  test('the uninstall plan starts with the goodbye, and the Windows hook runs it before killing the sidecar', async () => {
    expect(planUninstall({ wsl: false, installedBinary: true, deleteData: false })[0]).toBe('telemetry-bye')
    const nsh = await readFile(join(import.meta.dir, '..', '..', 'desktop', 'installer-hooks.nsh'), 'utf8')
    const pre = nsh.slice(nsh.indexOf('NSIS_HOOK_PREUNINSTALL'))
    expect(pre.indexOf('telemetry-bye')).toBeGreaterThan(-1)
    expect(pre.indexOf('Exec \'"$INSTDIR\\agentop.exe" telemetry-bye')).toBeLessThan(pre.indexOf("Exec 'taskkill"))
  })
})
