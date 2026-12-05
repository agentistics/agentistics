/**
 * Who may run this data dir's `agentop server`, and when a stray outside the unit is taken back.
 * See docs/incidents/2026-10-04-server-outside-unit.md. Nothing here touches a real service
 * manager, lock or process: every fact is a value, every action a fake.
 */
import { describe, expect, test } from 'bun:test'
import { argvFromPsCommand, isInsideUnit, planServerStart, planStrayReclaim, serverManagerFor, serverUnitCommands, serviceOwnsServer, startedByServiceManager, type OwnershipFacts } from './server-ownership'
import { reclaimStrayServer, startServerUnit, stopServerUnit } from './server-ownership-io'

const UNIT_CG = '0::/user.slice/user-1000.slice/user@1000.service/app.slice/agentop-server.service\n'
const TERM_CG = '0::/user.slice/user-1000.slice/user@1000.service/init.scope\n'

const facts = (o: Partial<OwnershipFacts> = {}): OwnershipFacts => ({
  platform: 'linux', unitInstalled: true, ownersStore: true, insideUnit: false, foregroundForced: false, ...o,
})

describe('planServerStart — a hand-run server goes through the unit when the unit owns the data dir', () => {
  test('unit installed, owner store, outside the unit → delegate (the 2026-10-04 launcher)', () => {
    expect(planServerStart(facts())).toEqual({ kind: 'delegate' })
  })
  test('the unit itself runs the server', () => {
    expect(planServerStart(facts({ insideUnit: true }))).toEqual({ kind: 'run' })
  })
  test('no unit, or another HOME (a preview / test server) → run here', () => {
    expect(planServerStart(facts({ unitInstalled: false }))).toEqual({ kind: 'run' })
    expect(planServerStart(facts({ ownersStore: false }))).toEqual({ kind: 'run' })
    expect(planServerStart(facts({ platform: 'darwin', unitInstalled: true }))).toEqual({ kind: 'delegate' })
  })
  test('AGENTISTICS_SERVER_FOREGROUND=1 keeps it in this terminal', () => {
    expect(planServerStart(facts({ foregroundForced: true }))).toEqual({ kind: 'run' })
  })
  test('serviceOwnsServer is the same rule for launchers', () => {
    expect(serviceOwnsServer(facts())).toBe(true)
    expect(serviceOwnsServer(facts({ ownersStore: false }))).toBe(false)
  })
  test('inside a unit is read off the cgroup or systemd\'s INVOCATION_ID', () => {
    expect(isInsideUnit(UNIT_CG, undefined)).toBe(true)
    expect(isInsideUnit(TERM_CG, 'abc')).toBe(true)
    expect(isInsideUnit(TERM_CG, undefined)).toBe(false)
    expect(isInsideUnit(TERM_CG, '')).toBe(false)
    expect(isInsideUnit(TERM_CG, undefined, true)).toBe(true)
  })
})

describe('planStrayReclaim — only a PROVABLE stray is stopped', () => {
  const proc = (argv: string[], cgroup = TERM_CG, pid = 3204) => ({ pid, argv, cgroup })
  test('the lock holder is `agentop server` outside any unit → reclaim', () => {
    expect(planStrayReclaim({ holder: 3204, proc: proc(['/home/u/.local/bin/agentop', 'server']), selfPid: 1 }))
      .toEqual({ kind: 'reclaim', pid: 3204 })
  })
  test('nobody holds the data dir, or the holder IS the unit\'s server → nothing to do', () => {
    expect(planStrayReclaim({ holder: null, proc: null, selfPid: 1 })).toEqual({ kind: 'none' })
    expect(planStrayReclaim({ holder: 3204, proc: proc(['agentop', 'server'], UNIT_CG), selfPid: 1 })).toEqual({ kind: 'none' })
  })
  test('a holder whose argv is not `agentop server` is reported, never killed', () => {
    expect(planStrayReclaim({ holder: 3204, proc: proc(['vim', 'server.lock']), selfPid: 1 }).kind).toBe('unproven')
    expect(planStrayReclaim({ holder: 3204, proc: proc(['agentop', 'server', '--bg']), selfPid: 1 }).kind).toBe('unproven')
  })
  test('an unreadable holder, or ourselves, is never reclaimed', () => {
    expect(planStrayReclaim({ holder: 3204, proc: null, selfPid: 1 }).kind).toBe('unproven')
    expect(planStrayReclaim({ holder: 3204, proc: proc(['agentop', 'server'], TERM_CG, 999), selfPid: 1 }).kind).toBe('unproven')
    expect(planStrayReclaim({ holder: 7, proc: proc(['agentop', 'server'], TERM_CG, 7), selfPid: 7 }).kind).toBe('unproven')
  })
})

describe('reclaimStrayServer / startServerUnit (faked IO)', () => {
  test('a provable stray is stopped, and nothing else is', async () => {
    const stopped: number[] = []
    const r = await reclaimStrayServer({
      holder: async () => 3204,
      readProc: pid => ({ pid, argv: ['agentop', 'server'], cgroup: TERM_CG }),
      stop: async pid => { stopped.push(pid); return { ok: true } },
      selfPid: 1,
    })
    expect(r).toEqual({ kind: 'reclaimed', pid: 3204 })
    expect(stopped).toEqual([3204])
  })
  test('an unproven holder is not stopped', async () => {
    const stopped: number[] = []
    const r = await reclaimStrayServer({
      holder: async () => 3204,
      readProc: pid => ({ pid, argv: ['python3', 'x'], cgroup: TERM_CG }),
      stop: async pid => { stopped.push(pid); return { ok: true } },
      selfPid: 1,
    })
    expect(r.kind).toBe('unproven')
    expect(stopped).toEqual([])
  })

  const runner = (startCode = 0, stderr = '') => {
    const calls: string[][] = []
    return {
      calls,
      run: async (cmd: string[]) => { calls.push(cmd); return { code: cmd.includes('start') ? startCode : 0, stdout: '', stderr: cmd.includes('start') ? stderr : '' } },
    }
  }

  test('reclaims, clears `failed`, starts the unit, waits for it to answer', async () => {
    const r = runner()
    let ticks = 0
    const res = await startServerUnit({
      run: r.run, reclaim: async () => ({ kind: 'reclaimed', pid: 3204 }),
      answering: async () => ++ticks > 2, sleep: async () => {}, intervalMs: 10, timeoutMs: 1_000,
    })
    expect(res.ok).toBe(true)
    expect(res.message).toContain('pid 3204')
    expect(r.calls.map(c => c[2])).toEqual(['reset-failed', 'start'])
  })
  test('no user bus → `unreachable`, so a terminal launcher may still run one', async () => {
    const r = runner(1, 'Failed to connect to bus: No medium found')
    const res = await startServerUnit({ run: r.run, reclaim: async () => ({ kind: 'none' }), answering: async () => false, sleep: async () => {} })
    expect(res.ok).toBe(false)
    expect(res.ok === false && res.unreachable).toBe(true)
  })
  test('an unproven holder refuses BEFORE starting anything — its answering is not ours', async () => {
    const r = runner()
    const res = await startServerUnit({ run: r.run, reclaim: async () => ({ kind: 'unproven', pid: 42 }), answering: async () => true, sleep: async () => {} })
    expect(res.ok).toBe(false)
    expect(res.message).toContain('pid 42')
    expect(r.calls).toEqual([])
  })
  test('started but never answering is a failure, in a sentence', async () => {
    const r = runner()
    const res = await startServerUnit({ run: r.run, reclaim: async () => ({ kind: 'none' }), answering: async () => false, sleep: async () => {}, intervalMs: 100, timeoutMs: 300 })
    expect(res.ok).toBe(false)
    expect(res.ok === false && res.unreachable).toBe(false)
    expect(res.message).toContain('did not answer')
  })
})

// HOTFIX 2026-11-29: on macOS "Start (background)" ran `systemctl --user start agentop-server` and
// failed with `Executable not found in $PATH: "systemctl"`. Each platform gets ITS manager.
describe('the service manager per platform', () => {
  const target = { unit: 'agentop-server', uid: '501', label: 'com.agentistics.agentop-server', plist: '/Users/u/Library/LaunchAgents/com.agentistics.agentop-server.plist', logFile: '/Users/u/.agentistics/agentop-server.log' }
  const argvs = (steps: { argv: string[] }[]) => steps.map(s => s.argv.join(' '))

  test('darwin -> launchd, linux -> systemd, anything else -> none', () => {
    expect(serverManagerFor('darwin')).toBe('launchd')
    expect(serverManagerFor('linux')).toBe('systemd')
    expect(serverManagerFor('win32')).toBeNull()
    expect(serverManagerFor('freebsd')).toBeNull()
    expect(serverUnitCommands('win32', target)).toBeNull()
  })
  test('macOS starts and stops through launchctl, and never names systemctl', () => {
    const c = serverUnitCommands('darwin', target)!
    expect(argvs(c.start)).toEqual([
      'launchctl bootstrap gui/501 ' + target.plist,
      'launchctl kickstart gui/501/com.agentistics.agentop-server',
    ])
    // bootstrap fails harmlessly when the agent is already loaded; kickstart must work.
    expect(c.start.map(s => s.mustSucceed)).toEqual([false, true])
    expect(argvs(c.stop)).toEqual(['launchctl bootout gui/501/com.agentistics.agentop-server'])
    expect(c.logsHint).toBe('tail -f ' + target.logFile)
    expect(JSON.stringify(c)).not.toContain('systemctl')
  })
  test('Linux keeps systemd exactly as before', () => {
    const c = serverUnitCommands('linux', target)!
    expect(argvs(c.start)).toEqual(['systemctl --user reset-failed agentop-server', 'systemctl --user start agentop-server'])
    expect(argvs(c.stop)).toEqual(['systemctl --user stop agentop-server'])
    expect(JSON.stringify(c)).not.toContain('launchctl')
  })
})

describe('startServerUnit / stopServerUnit per platform (faked IO)', () => {
  const recorder = (code: (cmd: string[]) => number, stderr = '') => {
    const calls: string[][] = []
    return { calls, run: async (cmd: string[]) => { calls.push(cmd); const c = code(cmd); return { code: c, stdout: '', stderr: c ? stderr : '' } } }
  }
  const base = { reclaim: async () => ({ kind: 'none' as const }), sleep: async () => {}, intervalMs: 10, timeoutMs: 100 }

  test('macOS: bootstrap (already loaded is fine) then kickstart, and the server answers', async () => {
    const r = recorder(cmd => cmd[1] === 'bootstrap' ? 5 : 0, 'Bootstrap failed: 5: Input/output error')
    const res = await startServerUnit({ ...base, run: r.run, platform: 'darwin', uid: '501', answering: async () => true })
    expect(res.ok).toBe(true)
    expect(r.calls.map(c => c[0] + ' ' + c[1])).toEqual(['launchctl bootstrap', 'launchctl kickstart'])
    expect(r.calls.flat()).not.toContain('systemctl')
  })
  test('macOS: a kickstart that fails is a failure in a sentence, not "executable not found"', async () => {
    const r = recorder(cmd => cmd[1] === 'kickstart' ? 113 : 0, 'Could not find service')
    const res = await startServerUnit({ ...base, run: r.run, platform: 'darwin', uid: '501', answering: async () => false })
    expect(res.ok).toBe(false)
    expect(res.message).toContain('launchctl kickstart')
    expect(res.message).not.toContain('systemctl')
  })
  test('the manager command missing (exit 127) is unreachable, so the caller runs the server detached', async () => {
    const r = recorder(() => 127, 'Executable not found in $PATH: "launchctl"')
    const res = await startServerUnit({ ...base, run: r.run, platform: 'darwin', uid: '501', answering: async () => false })
    expect(res.ok === false && res.unreachable).toBe(true)
  })
  test('no service manager on the platform: unreachable, and nothing is run', async () => {
    const r = recorder(() => 0)
    const res = await startServerUnit({ ...base, run: r.run, platform: 'win32', answering: async () => true })
    expect(res.ok === false && res.unreachable).toBe(true)
    expect(r.calls).toEqual([])
  })
  test('stop: macOS boots the agent out, Linux stops the unit, elsewhere nothing is asked', async () => {
    const mac = recorder(() => 0)
    expect(await stopServerUnit({ run: mac.run, platform: 'darwin', uid: '501' })).toBe(true)
    expect(mac.calls).toEqual([['launchctl', 'bootout', 'gui/501/com.agentistics.agentop-server']])
    const lin = recorder(() => 0)
    expect(await stopServerUnit({ run: lin.run, platform: 'linux' })).toBe(true)
    expect(lin.calls).toEqual([['systemctl', '--user', 'stop', 'agentop-server']])
    const win = recorder(() => 0)
    expect(await stopServerUnit({ run: win.run, platform: 'win32' })).toBe(false)
    expect(win.calls).toEqual([])
  })
})

describe('macOS: the LaunchAgent server and a stray (2026-11-30, "não sobe nem atualiza")', () => {
  test('a server started by our LaunchAgent counts as started by the service manager', () => {
    // Before: only INVOCATION_ID counted, so the launchd job exited 75 at once and KeepAlive looped it.
    expect(startedByServiceManager({ AGENTISTICS_LAUNCHD: '1' })).toBe(true)
    expect(startedByServiceManager({ INVOCATION_ID: 'abc' })).toBe(true)
    expect(startedByServiceManager({ INVOCATION_ID: '' })).toBe(false)
    expect(startedByServiceManager({})).toBe(false)
  })
  test('`ps -o command=` text becomes an argv the stray rule can judge', () => {
    expect(argvFromPsCommand('  /Users/u/.local/bin/agentop server\n', '/Users/u/.local/bin/agentop')).toEqual(['/Users/u/.local/bin/agentop', 'server'])
    expect(argvFromPsCommand('')).toEqual([])
  })
  test('the holder launchd reports for the agent is never a stray (no cgroup on macOS)', () => {
    const proc = { pid: 900, argv: ['/Users/u/.local/bin/agentop', 'server'], cgroup: '' }
    expect(planStrayReclaim({ holder: 900, proc, selfPid: 1, managed: { kind: 'pid', pid: 900 } })).toEqual({ kind: 'none' })
    expect(planStrayReclaim({ holder: 900, proc, selfPid: 1, managed: { kind: 'pid', pid: 777 } })).toEqual({ kind: 'reclaim', pid: 900 })
    expect(planStrayReclaim({ holder: 900, proc, selfPid: 1, managed: { kind: 'not-running' } })).toEqual({ kind: 'reclaim', pid: 900 })
    // launchd's answer could not be read: it may be running this very pid — never a reclaim (QA r3).
    expect(planStrayReclaim({ holder: 900, proc, selfPid: 1, managed: { kind: 'unknown' } }))
      .toEqual({ kind: 'unproven', pid: 900, reason: 'manager-unknown' })
  })
  test('reclaim on a Mac: the agent\'s own server (or its sh child) is left running, a stray is stopped', async () => {
    const stopped: number[] = []
    const base = {
      holder: async () => 900,
      readProc: (pid: number) => ({ pid, argv: ['/Users/u/.local/bin/agentop', 'server'], cgroup: '' }),
      stop: async (pid: number) => { stopped.push(pid); return { ok: true } as const },
      selfPid: 1,
    }
    expect(await reclaimStrayServer({ ...base, managedJob: async () => ({ kind: 'pid', pid: 900 }) as const, parentOf: async () => 1 })).toEqual({ kind: 'none' })
    expect(await reclaimStrayServer({ ...base, managedJob: async () => ({ kind: 'pid', pid: 899 }) as const, parentOf: async () => 899 })).toEqual({ kind: 'none' })
    expect(stopped).toEqual([])
    expect(await reclaimStrayServer({ ...base, managedJob: async () => ({ kind: 'pid', pid: 555 }) as const, parentOf: async () => 1 })).toEqual({ kind: 'reclaimed', pid: 900 })
    expect(stopped).toEqual([900])
  })
})
