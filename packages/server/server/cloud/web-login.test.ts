import { describe, expect, test } from 'bun:test'
import { pollUntilFinal } from './client'
import { detectOs, planLogin, type LoginEnv } from './login-env'
import { newState } from './loopback'
import { createWebLogin, type LoopbackListener, type LoopbackOutcome, type WebLoginDeps } from './web-login'

const desktopEnv: LoginEnv = { platform: 'darwin', env: {} }
const tick = () => new Promise((r) => setTimeout(r, 10))

function harness(over: Partial<WebLoginDeps<LoginEnv>> & { env?: LoginEnv; par?: unknown; answers?: unknown[] } = {}) {
  const ops: string[] = []
  let settle: (o: LoopbackOutcome) => void = () => {}
  let closed = 0
  let paired = 0
  const polls = [...(over.answers ?? [{ ok: true, status: 'paired' }])]
  const listener: LoopbackListener = {
    port: 40123,
    wait: () => new Promise<LoopbackOutcome>((r) => { settle = r }),
    close: () => { closed++ },
  }
  const web = createWebLogin<LoginEnv>({
    newState, poll: pollUntilFinal, detectOs, planLogin, hintMs: 20_000,
    ask: async (req) => {
      ops.push(req.op)
      if (req.op === 'cloud-login-par') return (over.par ?? { ok: true, handle: 'h', authorizationUrl: 'https://login.example/authorize?x=1', expiresIn: 600 }) as never
      if (req.op === 'cloud-login-start') return { ok: true, handle: 'd', userCode: 'KQ7M2XRP', verificationUri: 'https://login.example/pair', verificationUriComplete: 'https://login.example/pair?c=1', expiresIn: 600, interval: 1 }
      if (req.op === 'cloud-login-poll') return (polls.shift() ?? { ok: true, status: 'pending' }) as never
      return { ok: true, status: 'paired' }
    },
    hostname: () => 'box',
    loginEnv: async () => over.env ?? desktopEnv,
    listen: () => listener,
    afterPaired: async () => { paired++ },
    sleep: async () => { await tick() },
  })
  return { web, ops, settle: (o: LoopbackOutcome) => settle(o), closed: () => closed, paired: () => paired }
}

describe('createWebLogin', () => {
  test('a page on this computer uses the loopback and exchanges the code', async () => {
    const h = harness()
    const view = await h.web.start({ url: 'https://c.example', remote: false })
    expect(view.phase).toBe('browser')
    expect(view.authorizationUrl).toContain('/authorize')
    expect(view.hintAt).toBeGreaterThan(view.startedAt)
    h.settle({ status: 'code', code: 'abc' })
    await tick()
    expect(h.web.get()!.phase).toBe('connected')
    expect(h.ops).toEqual(['cloud-login-par', 'cloud-login-exchange'])
    expect(h.paired()).toBe(1)
  })

  test('a page on ANOTHER device never opens a loopback: it gets a code', async () => {
    const h = harness()
    const view = await h.web.start({ url: 'https://c.example', remote: true })
    expect(view.phase).toBe('code')
    expect(view.reason).toBe('remote')
    expect(view.userCode).toBe('KQ7M2XRP')
    expect(h.ops).not.toContain('cloud-login-par')
    await new Promise((r) => setTimeout(r, 40))
    expect(h.web.get()!.phase).toBe('connected')
  })

  test('over SSH, or when the Cloud has no loopback, it falls back to the code', async () => {
    const ssh = harness({ env: { platform: 'linux', env: { SSH_TTY: '/dev/pts/0', DISPLAY: ':0' } } })
    expect((await ssh.web.start({ url: 'u', remote: false })).reason).toBe('ssh')
    const off = harness({ par: { ok: false, code: 'loopback_disabled', sentence: 'x' } })
    const view = await off.web.start({ url: 'u', remote: false })
    expect(view).toMatchObject({ phase: 'code', reason: 'unavailable' })
    expect(off.closed()).toBeGreaterThan(0)
  })

  test('declined in the browser is "denied"; an unanswered listener is "expired"', async () => {
    const h = harness()
    await h.web.start({ url: 'u', remote: false })
    h.settle({ status: 'error', error: 'access_denied' })
    await tick()
    expect(h.web.get()!.phase).toBe('denied')
    const g = harness()
    await g.web.start({ url: 'u', remote: false })
    g.settle({ status: 'timeout' })
    await tick()
    expect(g.web.get()!.phase).toBe('expired')
  })

  test('"use a code" drops the loopback under the same id, and a late callback changes nothing', async () => {
    const h = harness({ answers: [{ ok: true, status: 'pending' }] })
    const first = await h.web.start({ url: 'u', remote: false })
    const next = await h.web.useCode(first.id)
    expect(next).toMatchObject({ id: first.id, phase: 'code', reason: 'asked' })
    expect(h.closed()).toBe(1)
    h.settle({ status: 'code', code: 'late' })
    await tick()
    expect(h.ops).not.toContain('cloud-login-exchange')
    h.web.cancel(first.id)
    expect(h.web.get()).toBeNull()
  })

  test('a refusal from the service is "failed" with its sentence', async () => {
    const h = harness({ par: { ok: false, code: 'already_connected', sentence: 'already connected' } })
    expect(await h.web.start({ url: 'u', remote: false })).toMatchObject({ phase: 'failed', sentence: 'already connected' })
  })
})
