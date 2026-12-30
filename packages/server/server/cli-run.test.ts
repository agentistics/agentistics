import { afterAll, describe, expect, test } from 'bun:test'
import { spawn } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { networkInterfaces, tmpdir } from 'node:os'
import { createServer } from 'node:net'
import { buildThrowawayEnv, isRealAgentopPort, releaseThrowawayPorts, reserveThrowawayPorts, runRun, createRunTmp, removeRunTmp, RUN_TMP_PREFIX, SOCKET_PATH_MAX } from './cli-run'
import { insideHeavyLock } from './resources/mem-guard'

const testHome = mkdtempSync(join(tmpdir(), 'agentop-run-ports-'))
const originalHome = process.env.HOME
process.env.HOME = testHome
afterAll(() => {
  if (originalHome === undefined) delete process.env.HOME
  else process.env.HOME = originalHome
  rmSync(testHome, { recursive: true, force: true })
})

const canBindLocalhost = await new Promise<boolean>(resolve => {
  const server = createServer()
  server.once('error', () => resolve(false))
  server.listen(0, '127.0.0.1', () => server.close(() => resolve(true)))
})
const integration = canBindLocalhost ? test : test.skip

/** A base whose NEXT port is also bindable, so a test can expect the pair to be chosen. */
/**
 * A free pair BELOW the kernel's ephemeral range (32768+): a port the kernel hands out for outgoing
 * connections can be taken by any process on the machine between this probe and the reservation.
 */
async function availablePair(): Promise<number> {
  const free = (port: number) => new Promise<boolean>(resolve => {
    const s = createServer()
    s.once('error', () => resolve(false))
    s.listen(port, '0.0.0.0', () => s.close(() => resolve(true)))
  })
  for (let i = 0; i < 50; i++) {
    const base = 20_000 + Math.floor(Math.random() * 10_000)
    const reserved = [base, base + 1].some(port => existsSync(join(testHome, '.cache', 'agentistics-throwaway', 'ports', String(port))))
    if (!reserved && await free(base) && await free(base + 1)) return base
  }
  throw new Error('no free port pair')
}

async function availablePort(): Promise<number> {
  const server = createServer()
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve())
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('failed to obtain a test port')
  const port = address.port
  await new Promise<void>(resolve => server.close(() => resolve()))
  return port
}

/**
 * A run name no other process on this machine is using. `agentop run` derives the systemd scope unit from the name
 * (`agentistics-throwaway-<name>.scope`), and a unit is MACHINE-global: a fixed `test-exitlog` collides with another
 * suite run (a second session's hook, a previous run whose scope is still draining) — `systemd-run` then answers
 * "Unit … already exists" (exit 1), and the other run's cleanup `systemctl stop`s the unit that is now OURS.
 */
let runSeq = 0
const uniqueName = (base: string) => `${base}-${process.pid}-${Date.now().toString(36)}-${runSeq++}`

/**
 * The env of a spawned `agentop run`. These tests assert run semantics (exit code, cleanup, signals) on trivial
 * commands, so the two machine-wide GATES are switched off for them: `AGENTISTICS_HEAVY_JOB=1` (the run is "already
 * inside the heavy lock", so `true`/`sleep` do not queue behind another session's `tsc` on /tmp/agentistics-heavy.lock
 * — in the full pre-commit suite that wait is minutes, not a bug in the run) and `AGENTISTICS_RUN_NO_WAIT=1` (the
 * memory wait; mem-guard.test.ts covers the decision itself). Both are exactly what the run's own children inherit.
 * `docker-env` is off unless a test asks: with it on, a home stays while any process on the machine cannot be read.
 */
function runEnv(home: string, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  return { ...process.env, HOME: home, USERPROFILE: home, AGENTISTICS_HEAVY_JOB: '1', AGENTISTICS_RUN_NO_WAIT: '1', AGENTISTICS_DOCKER_ENV: '0', ...extra }
}

function runCli(home: string, args: string[], extraEnv: Record<string, string> = {}) {
  return new Promise<{ code: number | null; out: string }>(resolve => {
    const child = spawn(process.execPath, ['packages/server/bin/cli.ts', 'run', ...args], {
      cwd: join(import.meta.dir, '../../..'),
      env: runEnv(home, extraEnv),
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let out = ''
    child.stdout.on('data', data => { out += data })
    child.stderr.on('data', data => { out += data })
    child.once('exit', code => resolve({ code, out }))
  })
}

describe('agentop run --rm', () => {
  test('TMPDIR is short enough for a Unix socket even under a long throwaway home', () => {
    const home = join('/home/mithrandir/.cache/agentistics-throwaway', 'qa-codex-galeria-with-a-long-name-abcdef12-XXXXXX')
    const tmp = createRunTmp()
    try {
      const env = buildThrowawayEnv(home, 'x', 48100, 48101, { HOME: '/h' }, { tmp })
      expect(env.TMPDIR).toBe(tmp)
      expect(tmp).toMatch(/^\/tmp\/agr-[A-Za-z0-9]{6}$/)
      expect(statSync(tmp).mode & 0o777).toBe(0o700)
      expect(Buffer.byteLength(`${tmp}/org.chromium.Chromium.AbCdEf/SingletonSocket`)).toBeLessThanOrEqual(SOCKET_PATH_MAX)
    } finally { removeRunTmp(tmp) }
    const env = buildThrowawayEnv(home, 'x', 48100, 48101, { HOME: '/h' }, { tmp: '/tmp/agr-AbCdEf' })
    expect(env.TMUX_TMPDIR).toBe(env.TMPDIR)
    expect(Buffer.byteLength(`${env.TMPDIR}/org.chromium.Chromium.AbCdEf/SingletonSocket`)).toBeLessThanOrEqual(SOCKET_PATH_MAX)
  })

  test('the run TMPDIR is created exclusively: never reuses a pre-existing dir or symlink', () => {
    const a = createRunTmp(), b = createRunTmp()
    try {
      expect(a).not.toBe(b)
      // a planted symlink at any agr- name is never what mkdtemp hands back
      const outside = mkdtempSync(join(tmpdir(), 'agentop-run-outside-'))
      const link = `${RUN_TMP_PREFIX}planted${process.pid}`
      symlinkSync(outside, link)
      try {
        const c = createRunTmp()
        expect(c).not.toBe(link)
        expect(lstatSync(c).isSymbolicLink()).toBe(false)
        removeRunTmp(c)
        // removal never follows the link: the link goes, the target and its content stay
        writeFileSync(join(outside, 'keep'), 'x')
        removeRunTmp(link)
        expect(existsSync(link)).toBe(false)
        expect(existsSync(join(outside, 'keep'))).toBe(true)
      } finally { rmSync(link, { force: true }); rmSync(outside, { recursive: true, force: true }) }
    } finally { removeRunTmp(a); removeRunTmp(b) }
  })

  test('removeRunTmp only removes agr- dirs directly under /tmp', () => {
    const foreign = mkdtempSync(join(tmpdir(), 'agentop-run-foreign-'))
    try {
      removeRunTmp(foreign); removeRunTmp(`${RUN_TMP_PREFIX}../${foreign}`); removeRunTmp(undefined)
      expect(existsSync(foreign)).toBe(true)
    } finally { rmSync(foreign, { recursive: true, force: true }) }
  })

  test('state.tmp is removed when the command cannot be spawned', async () => {
    // /tmp is shared with every other run on the machine (other sessions' hooks, other suites): diffing ALL `agr-*` dirs
    // blamed this run for a neighbour's live scratch dir. The tag makes this run's dir the only one that matches.
    const tag = `st${process.pid}${Date.now().toString(36)}`.slice(0, 12)
    const { code } = await runCli(testHome, ['--rm', '--name', uniqueName('test-tmp'), '--', '/nonexistent/bin/xyz'], { AGENTISTICS_RUN_TMP_TAG: tag })
    expect(code).not.toBe(0)
    expect(readdirSync('/tmp').filter(n => n.startsWith(`agr-${tag}-`))).toEqual([])
  })

  test('children of a run that holds the heavy lock are told so', () => {
    expect(buildThrowawayEnv('/t', 'x', 1, 2, {}, { heavyHeld: true }).AGENTISTICS_HEAVY_JOB).toBe('1')
    expect(buildThrowawayEnv('/t', 'x', 1, 2, {}).AGENTISTICS_HEAVY_JOB).toBeUndefined()
    expect(insideHeavyLock(buildThrowawayEnv('/t', 'x', 1, 2, {}, { heavyHeld: true }), [])).toBe(true)
    for (const v of ['0', '', 'true', 'yes']) expect(insideHeavyLock({ AGENTISTICS_HEAVY_JOB: v }, [])).toBe(false)
  })

  test('pins the original Volta installation while isolating HOME and run state', () => {
    const sourceHome = join(testHome, 'volta-owner')
    mkdirSync(join(sourceHome, '.volta'), { recursive: true })
    const source = { HOME: sourceHome, PATH: '/tools/bin:/usr/bin', AGENTISTICS_DIR: '/original/state' }
    const env = buildThrowawayEnv('/throwaway', 'test-env', 48100, 48101, source)
    expect(env.VOLTA_HOME).toBe(join(sourceHome, '.volta'))
    expect(env.HOME).toBe('/throwaway')
    expect(env.USERPROFILE).toBe('/throwaway')
    expect(env.AGENTISTICS_DIR).toBe('/throwaway/.agentistics')
    expect(env.TMPDIR).toMatch(/^\/tmp\/agr-/)
    expect(env.TMUX_TMPDIR).toBe(env.TMPDIR)
    expect(env.PORT).toBe('48100')
    expect(env.WEB_PORT).toBe('48101')
    expect(env.AGENTISTICS_THROWAWAY).toBe('test-env')
    expect(env.PATH).toBe(source.PATH)
    expect(source.HOME).toBe(sourceHome)
    expect(source).not.toHaveProperty('VOLTA_HOME')
  })

  test('preserves an explicit custom VOLTA_HOME', () => {
    const env = buildThrowawayEnv('/throwaway', 'custom-volta', 48100, 48101, { HOME: testHome, VOLTA_HOME: '/custom/volta' })
    expect(env.VOLTA_HOME).toBe('/custom/volta')
  })

  test('finds Volta through USERPROFILE when HOME is absent', () => {
    const sourceHome = join(testHome, 'volta-profile')
    mkdirSync(join(sourceHome, '.volta'), { recursive: true })
    const env = buildThrowawayEnv('/throwaway', 'profile', 48100, 48101, { USERPROFILE: sourceHome })
    expect(env.VOLTA_HOME).toBe(join(sourceHome, '.volta'))
  })

  test('does not invent a Volta installation when the original home has none', () => {
    const env = buildThrowawayEnv('/throwaway', 'no-volta', 48100, 48101, { HOME: join(testHome, 'no-volta') })
    expect(env).not.toHaveProperty('VOLTA_HOME')
  })

  test('never selects the real API or web ports', () => {
    expect(isRealAgentopPort(47291)).toBe(true)
    expect(isRealAgentopPort(47292)).toBe(true)
    expect(isRealAgentopPort(47290)).toBe(false)
    expect(isRealAgentopPort(47293)).toBe(false)
  })

  integration('gives concurrent allocations distinct port sets', async () => {
    const base = await availablePort()
    const [first, second] = await Promise.all([reserveThrowawayPorts(base), reserveThrowawayPorts(base)])
    try {
      expect(first.apiPort).not.toBe(second.apiPort)
      expect(first.webPort).not.toBe(second.webPort)
      expect([first.apiPort, first.webPort].some(port => port === second.apiPort || port === second.webPort)).toBe(false)
    } finally {
      releaseThrowawayPorts(first.reservationPaths)
      releaseThrowawayPorts(second.reservationPaths)
    }
  })

  integration('reclaims a reservation owned by a dead PID', async () => {
    const stale = await reserveThrowawayPorts(await availablePort())
    releaseThrowawayPorts(stale.reservationPaths)
    mkdirSync(stale.reservationPaths[0]!, { recursive: true, mode: 0o700 })
    writeFileSync(join(stale.reservationPaths[0]!, 'reservation.json'), JSON.stringify({ pid: 999_999_999 }), { mode: 0o600 })
    const reclaimed = await reserveThrowawayPorts(stale.apiPort)
    try {
      expect(reclaimed.apiPort).toBe(stale.apiPort)
      expect(reclaimed.webPort).toBe(stale.webPort)
    } finally {
      releaseThrowawayPorts(reclaimed.reservationPaths)
    }
  })

  integration('skips a port that is already bound', async () => {
    const occupied = createServer()
    await new Promise<void>(resolve => occupied.listen(0, '127.0.0.1', () => resolve()))
    const address = occupied.address()
    if (!address || typeof address === 'string') throw new Error('failed to obtain a test port')
    try {
      const ports = await reserveThrowawayPorts(address.port)
      try { expect(ports.apiPort).not.toBe(address.port) } finally { releaseThrowawayPorts(ports.reservationPaths) }
    } finally {
      await new Promise<void>(resolve => occupied.close(() => resolve()))
    }
  })

  integration('skips a port held on a non-loopback address (the server binds 0.0.0.0, not 127.0.0.1)', async () => {
    const ext = Object.values(networkInterfaces()).flat().find(i => i && i.family === 'IPv4' && !i.internal)?.address
    if (!ext) return
    const occupied = createServer()
    await new Promise<void>(resolve => occupied.listen(0, ext, () => resolve()))
    const address = occupied.address()
    if (!address || typeof address === 'string') throw new Error('failed to obtain a test port')
    try {
      const ports = await reserveThrowawayPorts(address.port)
      try { expect([ports.apiPort, ports.webPort]).not.toContain(address.port) } finally { releaseThrowawayPorts(ports.reservationPaths) }
    } finally {
      await new Promise<void>(resolve => occupied.close(() => resolve()))
    }
  })

  integration('does not mutate a fake real home and removes the throwaway home', async () => {
    const home = mkdtempSync(join(tmpdir(), 'agentop-run-real-'))
    const realFile = join(home, '.claude.json')
    await Bun.write(realFile, '{"real":true}')
    const before = statSync(realFile).mtimeMs
    const result = await runCli(home, ['--rm', '--name', uniqueName('test-cleanup'), '--ttl', '30s', '--', 'sh', '-c', 'test -d "$HOME/.agentistics" && test -d "$HOME/.claude"'])
    expect(result.code).toBe(0)
    expect(statSync(realFile).mtimeMs).toBe(before)
    expect(result.out).toContain('removed')
    expect(result.out).toContain('api:')
    expect(result.out).toContain('web:')
  }, 30_000)

  /** `agentop run` with `docker-env` on and nobody else on the machine: what the machine's own processes are is not this test's business. */
  const runLifecycle = async (home: string, args: string[], extra: Record<string, string> = {}, unreadable = 0) => {
    const script = join(home, 'run.ts')
    writeFileSync(script, `import { runRun } from ${JSON.stringify(join(import.meta.dir, 'cli-run.ts'))}
const unreadable = Array.from({ length: ${unreadable} }, () => ({ pid: 7, cgroup: null }))
process.exit(await runRun(${JSON.stringify(args)}, { seen: { processes: () => ({ readable: [], unreadable }), units: () => new Map() } }))`)
    const p = Bun.spawn([process.execPath, script], { env: runEnv(home, { AGENTISTICS_DOCKER_ENV: '1', AGENTISTICS_DIR: join(home, '.agentistics'), ...extra }) as Record<string, string>, stdout: 'pipe', stderr: 'pipe' })
    const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited])
    return { code, out: out + err }
  }
  const registry = (home: string) => join(home, '.cache', 'agentistics-throwaway')
  const left = (home: string) => readdirSync(registry(home)).filter(n => n !== 'ports').sort()
  const reserved = (home: string) => readdirSync(join(registry(home), 'ports')).filter(n => n !== '.allocation-lock')
  const until = async (ok: () => boolean) => { for (let i = 0; i < 1000 && !ok(); i++) await Bun.sleep(10); if (!ok()) throw new Error('it never came') }
  /** Holds the port allocator, so a run waits right after its first registration; `then` runs while it waits. */
  const whileStarting = async (home: string, name: string, then: (runHome: string) => void, args = ['--', 'true']) => {
    const lock = join(registry(home), 'ports', '.allocation-lock')
    mkdirSync(lock, { recursive: true }); writeFileSync(join(lock, 'reservation.json'), JSON.stringify({ pid: process.pid }))
    const run = runLifecycle(home, ['--rm', '--name', name, '--ttl', '30s', ...args])
    const file = join(registry(home), `${name}.json`)
    try { await until(() => existsSync(file)); then(JSON.parse(readFileSync(file, 'utf8')).home) } finally { rmSync(lock, { recursive: true, force: true }) }
    return run
  }
  const lifecycle = process.platform === 'linux' ? integration : test.skip

  lifecycle('docker-env on, a start that is refused leaves nothing: neither home, registration nor ports', async () => {
    const home = mkdtempSync(join(tmpdir(), 'agentop-run-undo-'))
    const r = await runLifecycle(home, ['--rm', '--name', 'undo', '--port-offset', '0', '--', 'true'])
    expect([r.code, r.out.includes('refused'), left(home)]).toEqual([2, true, []])
    // A link already standing where the registration goes (dangling, so "the name is free"): nothing is written through it.
    symlinkSync(join(home, 'victim'), join(registry(home), 'undo.json'))
    const l = await runLifecycle(home, ['--rm', '--name', 'undo', '--', 'true'])
    expect([l.code, l.out.includes('symbolic link'), existsSync(join(home, 'victim')), left(home)]).toEqual([2, true, false, ['undo.json']])
    rmSync(home, { recursive: true, force: true })
  }, 30_000)

  lifecycle('docker-env on, the registration swapped for a link while the run starts: refused, its target intact, the rest undone', async () => {
    const home = mkdtempSync(join(tmpdir(), 'agentop-run-swap-')), victim = join(home, 'victim.json')
    writeFileSync(victim, 'mine')
    const r = await whileStarting(home, 'swap', () => { const f = join(registry(home), 'swap.json'); rmSync(f); symlinkSync(victim, f) })
    expect([r.code, r.out.includes('symbolic link'), readFileSync(victim, 'utf8'), left(home), reserved(home)]).toEqual([2, true, 'mine', ['swap.json'], []])
    rmSync(home, { recursive: true, force: true })
  }, 30_000)

  lifecycle('docker-env on, the home swapped for somebody\'s folder, or a link to one, before the start fails: it stays', async () => {
    for (const link of [false, true]) {
      const home = mkdtempSync(join(tmpdir(), 'agentop-run-home-'))
      let at = ''
      const r = await whileStarting(home, 'home', runHome => {
        at = runHome; renameSync(at, join(home, 'aside'))
        const real = link ? join(home, 'precious') : at
        mkdirSync(real); writeFileSync(join(real, 'keep'), 'x'); if (link) symlinkSync(real, at)
        const f = join(registry(home), 'home.json'); rmSync(f); symlinkSync(join(home, 'none'), f)
      })
      expect([link, r.code, existsSync(join(at, 'keep')), lstatSync(at).isSymbolicLink(), reserved(home)]).toEqual([link, 2, true, link, []])
      rmSync(home, { recursive: true, force: true })
    }
  }, 30_000)

  lifecycle('docker-env on, a port reservation that came to name another run is not released by the start that fails', async () => {
    const home = mkdtempSync(join(tmpdir(), 'agentop-run-res-')), bin = join(home, 'bin'), ports = join(registry(home), 'ports')
    mkdirSync(bin)
    // `systemd-run` is asked between the last registration before the command and the one after it: both are changed there.
    writeFileSync(join(bin, 'systemd-run'), `#!/bin/sh\nfor d in ${ports}/*/; do echo '{"pid":1,"run":"other-Ab12Cd"}' > "$d/reservation.json"; done\nrm ${registry(home)}/late.json; ln -s ${home}/victim ${registry(home)}/late.json\nexit 1\n`, { mode: 0o755 })
    writeFileSync(join(home, 'victim'), 'mine')
    const t0 = Date.now()
    const r = await runLifecycle(home, ['--rm', '--name', 'late', '--ttl', '60s', '--', 'sleep', '50'], { PATH: `${bin}:${process.env.PATH}`, XDG_RUNTIME_DIR: join(home, 'rt') })
    // The command had already been started when the second write was refused: it is ended, and its home goes.
    expect([r.code, r.out.includes('symbolic link'), readFileSync(join(home, 'victim'), 'utf8'), left(home), reserved(home).length, Date.now() - t0 < 25_000]).toEqual([2, true, 'mine', ['late.json'], 2, true])
    rmSync(home, { recursive: true, force: true })
  }, 40_000)

  lifecycle('docker-env on, the ports folder replaced by a link: nothing is made or removed through it', async () => {
    const home = mkdtempSync(join(tmpdir(), 'agentop-run-ports-')), out = join(home, 'out')
    mkdirSync(registry(home), { recursive: true }); mkdirSync(out); symlinkSync(out, join(registry(home), 'ports'))
    const r = await runLifecycle(home, ['--rm', '--name', 'ports', '--', 'true'])
    expect([r.code, r.out.includes('symbolic link'), readdirSync(out), left(home)]).toEqual([2, true, [], []])
    rmSync(home, { recursive: true, force: true })
  }, 30_000)

  lifecycle('docker-env on, a run that ends while a process cannot be read keeps its home and says so', async () => {
    const home = mkdtempSync(join(tmpdir(), 'agentop-run-hidden-'))
    const r = await runLifecycle(home, ['--rm', '--name', '_qa', '--ttl', '30s', '--', 'true'], {}, 1)
    expect([r.code, /^kept .*_qa-\w{6}: 1 process\(es\) could not be read/m.test(r.out), left(home).length]).toEqual([0, true, 2])
    rmSync(home, { recursive: true, force: true })
  }, 30_000)

  // The environment lifecycle (`docker-env`): what a run signs, records and ends with it on, and none of it with it off.
  for (const on of [true, false]) integration(`with docker-env ${on ? 'on, its folders are signed and its end is recorded' : 'off, it signs and records nothing'}`, async () => {
    const home = mkdtempSync(join(tmpdir(), 'agentop-run-mark-')), data = join(home, '.agentistics')
    mkdirSync(data)
    // The command deletes the mark of its own home: this launcher made that very directory, so it still ends it.
    const result = await (on ? runLifecycle : runCli)(home, ['--rm', '--name', uniqueName('test-mark'), '--ttl', '30s', '--', 'sh', '-c', 'for d in "$HOME" "$TMPDIR"; do test -f "$d/.agentop-run" && echo signed || echo bare; done; rm -f "$HOME/.agentop-run"'], { AGENTISTICS_DIR: data, AGENTISTICS_DOCKER_ENV: on ? '1' : '0' })
    expect([result.code, result.out.match(/^(signed|bare)$/gm)]).toEqual([0, on ? ['signed', 'signed'] : ['bare', 'bare']])
    expect(readdirSync(join(home, '.cache', 'agentistics-throwaway')).filter(n => n !== 'ports')).toEqual([])
    expect(readdirSync(join(home, '.cache', 'agentistics-throwaway', 'ports'))).toEqual([])
    const records = existsSync(join(data, 'cleanups')) ? readdirSync(join(data, 'cleanups')).map(f => JSON.parse(readFileSync(join(data, 'cleanups', f), 'utf8')).state) : null
    expect(records).toEqual(on ? ['done'] : null)
    rmSync(home, { recursive: true, force: true })
  }, 30_000)

  integration('TTL kills a command and still removes its home', async () => {
    const home = mkdtempSync(join(tmpdir(), 'agentop-run-ttl-'))
    const result = await runCli(home, ['--rm', '--name', uniqueName('test-ttl'), '--ttl', '1s', '--', 'sleep', '30'])
    expect(result.code).not.toBe(0)
    const lines = result.out.split('\n')
    const removed = lines.find(line => line.startsWith('removed '))
    expect(removed).toBeTruthy()
    const removedHome = removed!.slice('removed '.length)
    expect(() => readFileSync(join(removedHome, '.agentistics', 'missing'))).toThrow()
  }, 30_000)

  integration('records the command\'s exit code in the log BEFORE the cleanup line', async () => {
    const home = mkdtempSync(join(tmpdir(), 'agentop-run-exit-'))
    const result = await runCli(home, ['--rm', '--name', uniqueName('test-exitlog'), '--ttl', '30s', '--', 'sh', '-c', 'exit 7'])
    expect(result.code).toBe(7)
    const lines = result.out.split('\n')
    const exitAt = lines.findIndex(l => l === 'exit 7')
    const removedAt = lines.findIndex(l => l.startsWith('removed '))
    expect(exitAt).toBeGreaterThanOrEqual(0)
    expect(exitAt).toBeLessThan(removedAt)
  }, 30_000)

  integration('a registered run with a dead pid never blocks: its state is pruned and its ports are free', async () => {
    const base = await availablePair()
    const stateDir = join(testHome, '.cache', 'agentistics-throwaway')
    mkdirSync(stateDir, { recursive: true })
    const deadHome = mkdtempSync(join(stateDir, 'dead-'))
    writeFileSync(join(stateDir, 'dead-run.json'), JSON.stringify({ name: 'dead-run', home: deadHome, apiPort: base, webPort: base + 1, pid: 999_999_999, startedAt: '', command: [] }))
    const flag = process.env.AGENTISTICS_DOCKER_ENV
    delete process.env.AGENTISTICS_DOCKER_ENV // the 2.270.0 path: with the flag on, a run without proof is kept (runs.test.ts)
    const ports = await reserveThrowawayPorts(base).finally(() => { if (flag !== undefined) process.env.AGENTISTICS_DOCKER_ENV = flag })
    try {
      expect(ports.apiPort).toBe(base)
      expect(existsSync(join(stateDir, 'dead-run.json'))).toBe(false)
      expect(existsSync(deadHome)).toBe(false)
    } finally { releaseThrowawayPorts(ports.reservationPaths) }
  })

  integration('a port held by a LIVE registered run is skipped, and its state is left alone', async () => {
    const base = await availablePort()
    const stateDir = join(testHome, '.cache', 'agentistics-throwaway')
    mkdirSync(stateDir, { recursive: true })
    const liveHome = mkdtempSync(join(stateDir, 'live-'))
    const file = join(stateDir, 'live-run.json')
    writeFileSync(file, JSON.stringify({ name: 'live-run', home: liveHome, apiPort: base, webPort: base + 1, pid: process.pid, startedAt: '', command: [] }))
    const ports = await reserveThrowawayPorts(base)
    try {
      expect([ports.apiPort, ports.webPort]).not.toContain(base)
      expect([ports.apiPort, ports.webPort]).not.toContain(base + 1)
      expect(existsSync(file)).toBe(true)
    } finally { releaseThrowawayPorts(ports.reservationPaths); rmSync(file, { force: true }); rmSync(liveHome, { recursive: true, force: true }) }
  })

  integration('refuses a --port-offset that lands on the real ports', async () => {
    const home = mkdtempSync(join(tmpdir(), 'agentop-run-offset-'))
    for (const offset of ['0', '1']) {
      const result = await runCli(home, ['--rm', '--name', uniqueName(`test-offset-${offset}`), '--port-offset', offset, '--', 'true'])
      expect(result.code).toBe(2)
      expect(result.out).toContain('refused')
    }
  }, 30_000)

  integration('SIGTERM stops the command and removes the throwaway home before exiting', async () => {
    const home = mkdtempSync(join(tmpdir(), 'agentop-run-sig-'))
    const child = spawn(process.execPath, ['packages/server/bin/cli.ts', 'run', '--rm', '--name', uniqueName('test-sig'), '--', 'sleep', '30'], {
      cwd: join(import.meta.dir, '../../..'),
      env: runEnv(home),
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let out = ''
    child.stdout.on('data', data => { out += data })
    child.stderr.on('data', data => { out += data })
    const exited = new Promise<number | null>(resolve => child.once('exit', code => resolve(code)))
    // `stop:` is printed after the child is spawned and the run's signal handlers are installed in the same tick. What it
    // does NOT say is that `sleep` is running yet: under systemd that is `systemd-run`'s own "Running scope as unit"
    // line. Wait for facts (bounded, generously — a loaded machine starts bun in seconds), not a fixed 500 ms nap; where
    // there is no systemd the marker never comes and the bound is what lets the test go on.
    const waitFor = async (marker: string, ms: number) => { for (let t = 0; t < ms && !out.includes(marker); t += 50) await Bun.sleep(50) }
    await waitFor('stop:', 10_000)
    await waitFor('Running scope as unit', 3_000)
    child.kill('SIGTERM')
    const code = await exited
    if (code !== 143) throw new Error(`expected exit 143, got ${code}\n${out}`)
    expect(out).toContain('removed ')
  }, 30_000)
})

describe('agentop run --help', () => {
  for (const flag of ['--help', '-h']) {
    test(`${flag} prints usage and exits 0`, async () => {
      const lines: string[] = []
      const orig = console.log
      console.log = (...a: unknown[]) => { lines.push(a.join(' ')) }
      try { expect(await runRun([flag])).toBe(0) } finally { console.log = orig }
      expect(lines.join('\n')).toContain('Usage: agentop run')
    })
  }
})

describe('run stop reaps detached children', () => {
  test('a setsid-detached grandchild carrying the run HOME dies; an unrelated process does not', async () => {
    const { spawn: sp } = await import('node:child_process')
    const { reapRunOwned, runOwnedPids } = await import('./cli-run')
    const home = `/tmp/agr-reap-test-${process.pid}-${Date.now()}`
    // a "server" that spawns a detached "relay" (own session) then exits, like a reparented relay
    const relay = sp(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { detached: true, stdio: 'ignore', env: { ...process.env, HOME: home } })
    relay.unref()
    const bystander = sp(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { detached: true, stdio: 'ignore' })
    bystander.unref()
    try {
      await Bun.sleep(300)
      expect(runOwnedPids(home)).toEqual([relay.pid!])
      await reapRunOwned(home, 2000)
      await Bun.sleep(100)
      expect(() => process.kill(relay.pid!, 0)).toThrow()
      expect(() => process.kill(bystander.pid!, 0)).not.toThrow()
    } finally {
      try { process.kill(relay.pid!, 'SIGKILL') } catch {}
      try { process.kill(bystander.pid!, 'SIGKILL') } catch {}
    }
  })
})

describe('watchParent (a run is tied to whoever started it)', () => {
  test('fires once when the parent changes, never while it stays', async () => {
    const { watchParent } = await import('./cli-run')
    let ppid = 100
    let fired = 0
    const t = watchParent(100, () => ppid, () => { fired++ }, 5)
    await new Promise(r => setTimeout(r, 20))
    expect(fired).toBe(0)
    ppid = 1
    await new Promise(r => setTimeout(r, 20))
    ppid = 7
    await new Promise(r => setTimeout(r, 20))
    expect(fired).toBe(1)
    clearInterval(t)
  })
})
