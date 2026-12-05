/**
 * QA r3 (2026-12-01): when launchd's answer about our LaunchAgent could not be read, the stray
 * reclaim read the missing pid as "launchd runs nothing" and signalled pid 800 — which may be the
 * LaunchAgent's own server. The rule now: an unreadable manager is a NO, and a pid launchd reports
 * for our label is never signalled, asked again right before every signal. Every fact is a fake;
 * nothing here runs launchctl, ps or kill.
 */
import { expect, test } from 'bun:test'
import { launchdServerJob, managerAllowsSignal, reclaimStrayServer, type ReclaimDeps } from './server-ownership-io'
import type { ManagedJobFact } from './server-ownership'
import { restartRunningServices } from './upgrade'

type Run = NonNullable<ReclaimDeps['run']>

/** A holder that passes every OTHER check: valid identity, `agentop server` argv, not ourselves. */
function provenHolder(stopped: number[]): ReclaimDeps {
  return {
    platform: 'darwin', holder: async () => 800, selfPid: 1,
    identity: async () => 'valid-open-lock-identity',
    readProc: pid => ({ pid, argv: ['/usr/local/bin/agentop', 'server'], cgroup: '' }),
    parentOf: async () => 1,
    stop: async pid => { stopped.push(pid); return { ok: true } },
  }
}

const block = (...body: string[]) => ['gui/501/com.agentistics.agentop-server = {', ...body, '}', ''].join('\n')

/** Every `launchctl print` answer that must NOT read as "launchd runs nothing". */
const UNREADABLE: Array<[string, Run]> = [
  ['command error', async () => ({ code: 1, stdout: '', stderr: 'launchctl: internal error' })],
  ['launchctl missing', async () => ({ code: 127, stdout: '', stderr: 'not found' })],
  ['113 without its sentence', async () => ({ code: 113, stdout: '', stderr: 'Bad request.' })],
  ['unexpected format', async () => ({ code: 0, stdout: 'pid: 800\nstate: running\n', stderr: '' })],
  ['running without a pid', async () => ({ code: 0, stdout: block('\tstate = running'), stderr: '' })],
  ['two pids', async () => ({ code: 0, stdout: block('\tpid = 800', '\tpid = 801'), stderr: '' })],
  ['empty output', async () => ({ code: 0, stdout: '', stderr: '' })],
  ['runner throws', async () => { throw new Error('spawn failed') }],
]

test('QA r3 repro: an unknown launchd answer, valid identity, fake stop -> zero signals', async () => {
  const stopped: number[] = []
  const r = await reclaimStrayServer({ ...provenHolder(stopped), managedJob: async () => ({ kind: 'unknown' }) })
  expect(stopped).toEqual([])
  expect(r).toEqual({ kind: 'unproven', pid: 800 })
})

test('QA r3 repro, verbatim shape: no manager answer injected on a Mac -> zero signals', async () => {
  // The QA's own test passed the old `managedPid: async () => null`; with no manager fact a Mac asks
  // launchctl itself, and on this (non-Mac) runner that answer is unreadable — the same class.
  const stopped: number[] = []
  await reclaimStrayServer(provenHolder(stopped))
  expect(stopped).toEqual([])
})

for (const [name, run] of UNREADABLE) {
  test(`launchctl print ${name} -> unknown -> zero signals`, async () => {
    expect(await launchdServerJob(run, '501')).toEqual({ kind: 'unknown' })
    const stopped: number[] = []
    const r = await reclaimStrayServer({ ...provenHolder(stopped), managedJob: () => launchdServerJob(run, '501') })
    expect(stopped).toEqual([])
    expect(r.kind).toBe('unproven')
  })
}

test('a pid launchd reports for our label is never signalled (the holder, or its sh parent)', async () => {
  for (const [job, parent] of [[800, 1], [799, 799]] as const) {
    const stopped: number[] = []
    const r = await reclaimStrayServer({ ...provenHolder(stopped), parentOf: async () => parent,
      managedJob: async () => ({ kind: 'pid', pid: job }) })
    expect(stopped).toEqual([])
    expect(r.kind).toBe('none')
  }
})

test('launchd runs another pid but the holder\'s parent cannot be read -> zero signals', async () => {
  const stopped: number[] = []
  const r = await reclaimStrayServer({ ...provenHolder(stopped), parentOf: async () => null,
    managedJob: async () => ({ kind: 'pid', pid: 555 }) })
  expect(stopped).toEqual([])
  expect(r.kind).toBe('unproven')
})

test('launchd is asked AGAIN right before the stop: a job that took the pid meanwhile is spared', async () => {
  for (const second of [{ kind: 'pid', pid: 800 }, { kind: 'unknown' }] as ManagedJobFact[]) {
    const answers: ManagedJobFact[] = [{ kind: 'not-running' }, second]
    const stopped: number[] = []
    const r = await reclaimStrayServer({ ...provenHolder(stopped), managedJob: async () => answers.shift() ?? second })
    expect(stopped).toEqual([])
    expect(r.kind).toBe('unproven')
  }
})

test('positive control: launchd provably runs nothing -> the proven stray IS stopped', async () => {
  for (const run of [
    async () => ({ code: 113, stdout: '', stderr: 'Bad request.\nCould not find service "com.agentistics.agentop-server" in domain for user gui: 501' }),
    async () => ({ code: 0, stdout: block('\tstate = not running'), stderr: '' }),
  ] as Run[]) {
    const stopped: number[] = []
    const r = await reclaimStrayServer({ ...provenHolder(stopped), managedJob: () => launchdServerJob(run, '501') })
    expect(stopped).toEqual([800])
    expect(r).toEqual({ kind: 'reclaimed', pid: 800 })
  }
})

test('the per-signal manager check refuses unknown, the job pid and its child; allows a provable stray', async () => {
  expect(await managerAllowsSignal(800, { kind: 'unknown' }, async () => 1)).toBe(false)
  expect(await managerAllowsSignal(800, { kind: 'pid', pid: 800 }, async () => 1)).toBe(false)
  expect(await managerAllowsSignal(800, { kind: 'pid', pid: 799 }, async () => 799)).toBe(false)
  expect(await managerAllowsSignal(800, { kind: 'pid', pid: 799 }, async () => null)).toBe(false)
  expect(await managerAllowsSignal(800, { kind: 'pid', pid: 799 }, async () => { throw new Error('ps') })).toBe(false)
  expect(await managerAllowsSignal(800, { kind: 'pid', pid: 799 }, async () => 1)).toBe(true)
  expect(await managerAllowsSignal(800, { kind: 'not-running' }, async () => null)).toBe(true)
  expect(await managerAllowsSignal(800, { kind: 'not-asked' }, async () => null)).toBe(true)
})

test('upgrade without a plist: an unknown or owning launchd answer hands over nothing', async () => {
  for (const job of [{ kind: 'unknown' }, { kind: 'pid', pid: 800 }] as ManagedJobFact[]) {
    const handed: number[] = []
    const r = await restartRunningServices('/unused/agentop', undefined, undefined, {
      platform: 'darwin', plistPresent: false, dockerRunning: async () => false,
      holder: async () => 800, identity: async () => 'valid-open-lock-identity',
      managedJob: async () => job, parentOf: async () => 1,
      handover: async pids => { handed.push(...pids); return { ok: true } },
    })
    expect(handed).toEqual([])
    expect(r.ok).toBe(false)
    expect(r.failures.join(' ')).toContain('Nothing was stopped')
  }
})

test('upgrade without a plist: the handover re-asks launchd before every signal', async () => {
  const answers: ManagedJobFact[] = [{ kind: 'not-running' }, { kind: 'unknown' }]
  let perSignal = null as boolean | null
  const r = await restartRunningServices('/unused/agentop', undefined, undefined, {
    platform: 'darwin', plistPresent: false, dockerRunning: async () => false,
    holder: async () => 800, identity: async () => 'valid-open-lock-identity',
    managedJob: async () => answers.shift() ?? { kind: 'unknown' }, parentOf: async () => 1,
    handover: async (pids, _bin, _id, managerAllows) => {
      // Before the first signal launchd now answers `unknown`: the handover's check must say no.
      perSignal = managerAllows ? await managerAllows(pids[0]!) : null
      return perSignal ? { ok: true } : { ok: false, reason: 'refused' }
    },
  })
  expect(perSignal).toBe(false)
  expect(r.ok).toBe(false)
})
