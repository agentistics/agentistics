// Signing in through the account page: the listener redeems the code BEFORE it answers the browser, then sends
// it to `<account origin>/conectado`; what the server offers (`capabilities`) decides what the app sets up or says.
// The only socket is the listener's own on 127.0.0.1.
import { describe, expect, test } from 'bun:test'
import { randomBytes } from 'node:crypto'
import { CLOUD_CAPABILITY, cloudOffers, LEGACY_CLOUD_CAPABILITIES, pendingRecoveryUntil, readCloudCapabilities } from '@agentistics/core'
import { pollUntilFinal } from './client'
import { accountOffersBackup, autoBackupAfterLogin, type AutoBackupDeps } from './auto-backup'
import { detectOs, planLogin, type LoginEnv } from './login-env'
import { CONNECTED_ERRORS, connectedLocation, newState, startLoopbackListener, type LoopbackListener } from './loopback'
import { createWebLogin } from './web-login'

const ORIGIN = 'https://login.example.test'
const code = () => randomBytes(32).toString('base64url')
const hit = (l: LoopbackListener, path: string) => fetch(`http://127.0.0.1:${l.port}${path}`, { redirect: 'manual' })

describe('the listener redeems the code before it answers', () => {
  test('the browser is held until the exchange ends, then 303 to /conectado; the state is checked first', async () => {
    const state = newState()
    const l = await startLoopbackListener(state, { accountOrigin: ORIGIN })
    let release: (r: { ok: true }) => void = () => {}
    const seen: string[] = []
    l.onCode!((c) => { seen.push(c); return new Promise((r) => { release = r }) })
    const waiting = l.wait(5000)
    const c = code()
    // A wrong state never reaches the exchange.
    expect((await hit(l, `/cb?code=${c}&state=wrong`)).status).toBe(400)
    expect(seen).toEqual([])
    let answered = false
    const res = hit(l, `/cb?code=${c}&state=${state}`).then((r) => { answered = true; return r })
    await new Promise((r) => setTimeout(r, 60))
    expect(seen).toEqual([c])
    expect(answered).toBe(false)
    release({ ok: true })
    const r = await res
    expect(r.status).toBe(303)
    expect(r.headers.get('location')).toBe(`${ORIGIN}/conectado`)
    expect(await waiting).toEqual({ status: 'exchanged', reply: { ok: true } })
    l.close()
  })

  test('a failed exchange goes back with a fixed-list ?erro=, never the service text', async () => {
    const state = newState()
    const l = await startLoopbackListener(state, { accountOrigin: ORIGIN })
    l.onCode!(async () => ({ ok: false, sentence: 'secret-ish detail' }))
    const waiting = l.wait(5000)
    const r = await hit(l, `/cb?code=${code()}&state=${state}`)
    expect(r.status).toBe(303)
    expect(r.headers.get('location')).toBe(`${ORIGIN}/conectado?erro=exchange_failed`)
    expect(CONNECTED_ERRORS).toContain('exchange_failed')
    expect((await waiting).status).toBe('exchanged')
    l.close()
  })

  test('an exchange that throws or hangs answers within the ceiling', async () => {
    const s1 = newState()
    const thrown = await startLoopbackListener(s1, { accountOrigin: ORIGIN })
    thrown.onCode!(async () => { throw new Error('boom') })
    const w1 = thrown.wait(5000)
    expect((await hit(thrown, `/cb?code=${code()}&state=${s1}`)).headers.get('location')).toBe(`${ORIGIN}/conectado?erro=exchange_failed`)
    expect(await w1).toEqual({ status: 'exchanged', reply: null })
    thrown.close()

    const s2 = newState()
    const slow = await startLoopbackListener(s2, { accountOrigin: ORIGIN, exchangeCeilingMs: 80 })
    slow.onCode!(() => new Promise((r) => setTimeout(() => r({ ok: true }), 400)))
    const w2 = slow.wait(5000)
    const t0 = Date.now()
    const r = await hit(slow, `/cb?code=${code()}&state=${s2}`)
    expect(Date.now() - t0).toBeLessThan(350)
    expect(r.headers.get('location')).toBe(`${ORIGIN}/conectado?erro=exchange_timeout`)
    // The late success still settles the wait, so the app does not call a paired machine "not connected".
    expect(await w2).toEqual({ status: 'exchanged', reply: { ok: true } })
    slow.close()
  })

  test('the overall wait running out while an exchange is in flight waits for it, never reports a timeout', async () => {
    const state = newState()
    const l = await startLoopbackListener(state, { accountOrigin: ORIGIN, exchangeCeilingMs: 50 })
    l.onCode!(() => new Promise((r) => setTimeout(() => r({ ok: true }), 300)))
    const waiting = l.wait(100)
    await hit(l, `/cb?code=${code()}&state=${state}`)
    expect(await waiting).toEqual({ status: 'exchanged', reply: { ok: true } })
    l.close()
  })

  test('the Location is built from the app\'s origin only: nothing in the query can move it', async () => {
    const state = newState()
    const l = await startLoopbackListener(state, { accountOrigin: ORIGIN })
    l.onCode!(async () => ({ ok: true }))
    const r = await hit(l, `/cb?code=${code()}&state=${state}&next=https://evil.test&origin=https://evil.test&redirect_uri=https://evil.test&host=evil.test`)
    expect(r.headers.get('location')).toBe(`${ORIGIN}/conectado`)
    // The unit under it: only the fixed list becomes a query, and an unknown value cannot be typed in.
    expect(connectedLocation(ORIGIN, 'access_denied')).toBe(`${ORIGIN}/conectado?erro=access_denied`)
    await l.wait(1000)
    l.close()
  })

  test('a repeated code or a second visit is refused and never exchanged again', async () => {
    const state = newState()
    const l = await startLoopbackListener(state, { accountOrigin: ORIGIN })
    let calls = 0
    l.onCode!(async () => { calls++; return { ok: true } })
    const c = code()
    expect((await hit(l, `/cb?code=${c}&state=${state}`)).status).toBe(303)
    expect((await hit(l, `/cb?code=${c}&state=${state}`)).status).toBe(400)
    expect((await hit(l, `/cb?code=${code()}&state=${state}`)).status).toBe(400)
    expect(calls).toBe(1)
    l.close()
  })

  test('a declined sign-in goes back with erro=access_denied and settles as an error', async () => {
    const state = newState()
    const l = await startLoopbackListener(state, { accountOrigin: ORIGIN })
    const waiting = l.wait(5000)
    const r = await hit(l, `/cb?error=access_denied&state=${state}`)
    expect(r.headers.get('location')).toBe(`${ORIGIN}/conectado?erro=access_denied`)
    expect(await waiting).toEqual({ status: 'error', error: 'access_denied' })
    l.close()
  })
})

describe('the other callback error', () => {
  test('server_error goes back as erro=server_error (anything but access_denied) and settles as an error', async () => {
    const state = newState()
    const l = await startLoopbackListener(state, { accountOrigin: ORIGIN })
    const waiting = l.wait(5000)
    const r = await hit(l, `/cb?error=server_error&state=${state}`)
    expect(r.status).toBe(303)
    expect(r.headers.get('location')).toBe(`${ORIGIN}/conectado?erro=server_error`)
    expect(CONNECTED_ERRORS).toContain('server_error')
    expect(await waiting).toEqual({ status: 'error', error: 'server_error' })
    l.close()
  })
})

const desktop: LoginEnv = { platform: 'darwin', env: {} }
const tick = () => new Promise((r) => setTimeout(r, 15))

describe('the page-driven sign-in follows the exchange', () => {
  function rig(exchangeReply: unknown) {
    let settle: (o: never) => void = () => {}
    let hook: ((c: string) => Promise<unknown>) | null = null
    let originSeen = ''
    const ops: string[] = []
    const listener = {
      port: 40123,
      onCode: (fn: (c: string) => Promise<unknown>) => { hook = fn },
      wait: () => new Promise((r) => { settle = r as never }),
      close: () => {},
    } as unknown as LoopbackListener
    const web = createWebLogin<LoginEnv>({
      newState, poll: pollUntilFinal, detectOs, planLogin, hintMs: 20_000,
      ask: async (req) => {
        ops.push(req.op)
        if (req.op === 'cloud-login-par') return { ok: true, handle: 'h', authorizationUrl: `${ORIGIN}/authorize?x=1`, expiresIn: 600 }
        return exchangeReply as never
      },
      hostname: () => 'box', loginEnv: async () => desktop,
      listen: (_s, o) => { originSeen = o.accountOrigin; return listener as never },
      afterPaired: async () => { ops.push('after') },
      sleep: async () => { await tick() },
    })
    return { web, ops, origin: () => originSeen, run: async () => { await hook!('abc'); return hook }, finish: (o: unknown) => settle(o as never) }
  }

  test('the listener gets the account origin and a hook that redeems through the service', async () => {
    const r = rig({ ok: true })
    await r.web.start({ url: ORIGIN, remote: false })
    expect(r.origin()).toBe(ORIGIN)
    await r.run()
    expect(r.ops).toEqual(['cloud-login-par', 'cloud-login-exchange'])
    r.finish({ status: 'exchanged', reply: { ok: true } })
    await tick()
    expect(r.web.get()!.phase).toBe('connected')
    expect(r.ops).toContain('after')
  })

  test('a failed exchange is `failed` with the service sentence; no reply is `failed` too; no afterPaired', async () => {
    const r = rig({ ok: false, code: 'x', sentence: 'The Cloud refused.' })
    await r.web.start({ url: ORIGIN, remote: false })
    r.finish({ status: 'exchanged', reply: { ok: false, sentence: 'The Cloud refused.' } })
    await tick()
    expect(r.web.get()).toMatchObject({ phase: 'failed', sentence: 'The Cloud refused.' })
    const r2 = rig({ ok: true })
    await r2.web.start({ url: ORIGIN, remote: false })
    r2.finish({ status: 'exchanged', reply: null })
    await tick()
    expect(r2.web.get()!.phase).toBe('failed')
    expect(r.ops).not.toContain('after')
  })
})

describe('capabilities: absent is an older server, present is exactly what it names', () => {
  test('the rule, and the names the Cloud will emit', () => {
    expect(CLOUD_CAPABILITY.backup).toBe('backup')
    expect(CLOUD_CAPABILITY.history).toBe('history')
    expect([...LEGACY_CLOUD_CAPABILITIES].sort()).toEqual(['backup', 'history'])
    // Absent (an older server): what already existed, and a NEW capability stays off.
    expect(cloudOffers(undefined, 'backup')).toBe(true)
    expect(cloudOffers(undefined, 'history')).toBe(true)
    expect(cloudOffers(undefined, 'bugreport')).toBe(false)
    expect(cloudOffers(undefined, 'anything-else')).toBe(false)
    // Present: only the list.
    expect(cloudOffers(['account', 'bugreport'], 'backup')).toBe(false)
    expect(cloudOffers(['account', 'bugreport'], 'bugreport')).toBe(true)
    expect(cloudOffers([], 'backup')).toBe(false)
    expect(cloudOffers(['backup', 'history'], 'history')).toBe(true)
  })

  test('reading the field keeps absent as absent and drops junk', () => {
    expect(readCloudCapabilities(undefined)).toBeUndefined()
    expect(readCloudCapabilities('backup')).toBeUndefined()
    expect(readCloudCapabilities([])).toEqual([])
    expect(readCloudCapabilities(['account', 3, 'BAD NAME', 'bugreport'])).toEqual(['account', 'bugreport'])
  })

  test('a recovery wait counts only while it is ahead', () => {
    const now = Date.parse('2026-12-07T12:00:00Z')
    expect(pendingRecoveryUntil('2026-12-08T12:00:00Z', now)).toBe('2026-12-08T12:00:00Z')
    expect(pendingRecoveryUntil('2026-12-06T12:00:00Z', now)).toBeNull()
    expect(pendingRecoveryUntil(null, now)).toBeNull()
    expect(pendingRecoveryUntil(undefined, now)).toBeNull()
    expect(pendingRecoveryUntil('soon', now)).toBeNull()
  })
})

describe('no backup capability: nothing is set up and nothing says "Cloud backup"', () => {
  function auto(account: unknown) {
    const asked: string[] = []
    const out: string[] = []
    const writes: unknown[] = []
    let started = 0
    const deps: AutoBackupDeps = {
      ask: async (req) => {
        asked.push(req.op)
        if (req.op === 'cloud-account') return { ok: true, connected: true, account } as never
        if (req.op === 'cloud-keys-auto') return { ok: true, outcome: 'created', fingerprint: 'ff' }
        return { ok: true }
      },
      out: (l) => out.push(l), interactive: false,
      readBackup: async () => ({}), writeBackup: async (p) => { writes.push(p) }, startBackup: () => { started++ }, githubRepo: async () => null,
    }
    return { deps, asked, out, writes, started: () => started }
  }

  test('the account page alone (capabilities without backup): skipped, no key, no schedule, no backup, no words', async () => {
    const h = auto({ plan: 'account', capabilities: ['account', 'bugreport'], recoveryPendingUntil: null })
    expect(await accountOffersBackup(h.deps.ask)).toBe(false)
    expect(await autoBackupAfterLogin(h.deps)).toBe('skipped')
    expect(h.asked.filter((o) => o !== 'cloud-account')).toEqual([])
    expect(h.writes).toEqual([])
    expect(h.started()).toBe(0)
    expect(h.out).toEqual([])
  })

  test('an older server (no capabilities) behaves as before: the key, the schedule and one backup', async () => {
    const h = auto({ plan: 'free', signInMethods: [] })
    expect(await accountOffersBackup(h.deps.ask)).toBe(true)
    expect(await autoBackupAfterLogin(h.deps)).toBe('created')
    expect(h.asked).toContain('cloud-keys-auto')
    expect(h.started()).toBe(1)
  })

  test('a server that lists backup keeps it; a missing account (404) is the older behaviour too', async () => {
    expect(await accountOffersBackup(auto({ capabilities: ['account', 'backup'] }).deps.ask)).toBe(true)
    expect(await accountOffersBackup(auto(null).deps.ask)).toBe(true)
    expect(await accountOffersBackup(async () => null)).toBe(true)
  })
})
