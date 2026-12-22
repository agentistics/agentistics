import { describe, expect, spyOn, test } from 'bun:test'
import * as fs from 'node:fs/promises'
import { mkdir, mkdtemp, open, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readHeavyState, runHeavy } from './heavy-io'

const MB = 1024 * 1024

async function until(check: () => Promise<boolean>, description: string) {
  const deadline = Date.now() + 4000
  while (!await check()) {
    if (Date.now() > deadline) throw new Error(description)
    await Bun.sleep(20)
  }
}

for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP', 'SIGKILL', 'exit'] as const) {
  test.skipIf(process.platform !== 'linux' || !Bun.which('flock'))(`cancelled blocked runHeavy never executes after ${signal}`, async () => {
    const dir = await mkdtemp(join(tmpdir(), 'heavy-cancel-'))
    const marker = join(dir, 'cancelled-command-ran')
    const ready = join(dir, 'holder-ready')
    const release = join(dir, 'release')
    const state = join(dir, 'state')
    // Hold every possible private slot so the head must reach the blocking attempt on slot zero.
    const locks = Array.from({ length: 4 }, (_, slot) => slot === 0 ? join(dir, 'agentistics-heavy.lock') : join(dir, `agentistics-heavy.${slot}.lock`))
    const holder = Bun.spawn([...locks.flatMap(lock => ['flock', lock]), process.execPath, '-e',
      'await Bun.write(process.argv[1], "ready"); while (!await Bun.file(process.argv[2]).exists()) await Bun.sleep(10)', ready, release], { stdout: 'ignore', stderr: 'ignore' })
    let parent: ReturnType<typeof Bun.spawn> | undefined
    let flockPid: number | undefined
    try {
      await until(() => Bun.file(ready).exists(), 'holder did not acquire private locks')
      parent = Bun.spawn([process.execPath, '-e',
        `import { runHeavy } from ${JSON.stringify(join(import.meta.dir, 'heavy-io.ts'))}; ${signal === 'exit' ? 'setInterval(async () => { if (await Bun.file(process.argv[3] + "/exit-now").exists()) process.exit(23) }, 10);' : ''} process.exit(await runHeavy([process.execPath, '-e', 'await Bun.write(process.argv[1], "ran")', process.argv[1]], () => {}, process.argv[2], process.argv[3]))`,
        marker, state, dir], { stdout: 'ignore', stderr: 'inherit' })
      const waitingFile = join(state, 'waiting', `${parent.pid}.json`)
      await until(async () => {
        const entry = await readFile(waitingFile, 'utf8').then(JSON.parse).catch(() => null)
        flockPid = entry?.flockPid
        return !!flockPid
      }, 'runHeavy did not enter blocking flock')
      if (signal === 'exit') await writeFile(join(dir, 'exit-now'), 'exit')
      else parent.kill(signal)
      const code = await parent.exited
      if (signal === 'exit') expect(code).toBe(23)
      else if (signal !== 'SIGKILL') expect(code).toBe(128 + { SIGTERM: 15, SIGINT: 2, SIGHUP: 1 }[signal])
      // Give the abrupt-parent-death watchdog time before freeing the lock.
      await Bun.sleep(350)
      await writeFile(release, 'release')
      await holder.exited
      await Bun.sleep(200)
      expect(await Bun.file(marker).exists()).toBe(false)
      const status = await readFile(`/proc/${flockPid}/stat`, 'utf8').catch(() => '')
      expect(status === '' || /^\d+ \(.*\) Z /.test(status)).toBe(true)
      if (signal !== 'SIGKILL' && signal !== 'exit') expect(status).toBe('')
      if (signal !== 'SIGKILL') expect(await Bun.file(waitingFile).exists()).toBe(false)
    } finally {
      const { readProcTable } = await import('./proc-read')
      const { heavyTreePids } = await import('./heavy')
      for (const pid of heavyTreePids([holder.pid, ...(parent ? [parent.pid] : []), ...(flockPid ? [flockPid] : [])], readProcTable(Date.now(), true) ?? []).reverse()) {
        try { process.kill(pid, 'SIGKILL') } catch { /* exited */ }
      }
      if (parent) await parent.exited
      await holder.exited
      await rm(dir, { recursive: true, force: true })
    }
  }, 15000)
}

// The defect: with both slots busy the head blocked on slot 0 ONLY, so a slot 1 that freed first stayed idle.
test.skipIf(process.platform !== 'linux' || !Bun.which('flock'))('a waiter takes slot 1 as soon as it frees, even while slot 0 stays busy', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'heavy-first-free-'))
  const marker = join(dir, 'ran-on-lane')
  const hold = (slot: number) => {
    const lock = slot === 0 ? join(dir, 'agentistics-heavy.lock') : join(dir, `agentistics-heavy.${slot}.lock`)
    const release = join(dir, `release-${slot}`)
    const ready = join(dir, `ready-${slot}`)
    const proc = Bun.spawn(['flock', lock, process.execPath, '-e',
      'await Bun.write(process.argv[1], "ready"); while (!await Bun.file(process.argv[2]).exists()) await Bun.sleep(10)', ready, release], { stdout: 'ignore', stderr: 'ignore' })
    return { proc, release, ready }
  }
  const lane0 = hold(0)
  const lane1 = hold(1)
  let parent: ReturnType<typeof Bun.spawn> | undefined
  try {
    await until(async () => await Bun.file(lane0.ready).exists() && await Bun.file(lane1.ready).exists(), 'holders did not acquire their lanes')
    parent = Bun.spawn([process.execPath, '-e',
      `import { runHeavy } from ${JSON.stringify(join(import.meta.dir, 'heavy-io.ts'))}; process.exit(await runHeavy([process.execPath, '-e', 'await Bun.write(process.argv[1], "ran")', process.argv[1]], () => {}, process.argv[2], process.argv[3], { slots: 2 }))`,
      marker, join(dir, 'state'), dir], { stdout: 'ignore', stderr: 'inherit' })
    // Let the waiter reach its blocking wait with both lanes busy, then free ONLY lane 1.
    await Bun.sleep(1500)
    expect(await Bun.file(marker).exists()).toBe(false)
    const freedAt = Date.now()
    await writeFile(lane1.release, 'release')
    await until(() => Bun.file(marker).exists(), 'the waiter never took the freed slot 1')
    expect(Date.now() - freedAt).toBeLessThan(2000)
    expect(await parent.exited).toBe(0)
  } finally {
    await writeFile(lane0.release, 'release').catch(() => {})
    await writeFile(lane1.release, 'release').catch(() => {})
    if (parent) { try { parent.kill('SIGKILL') } catch { /* exited */ } await parent.exited }
    await lane0.proc.exited
    await lane1.proc.exited
    await rm(dir, { recursive: true, force: true })
  }
}, 15000)

// flock cannot tell its own busy code (254) from a job that exits 254: "acquired" must come from inside the lock.
for (const passFd of [false, true]) {
  test.skipIf(process.platform !== 'linux' || !Bun.which('flock'))(`a job that itself exits 254 runs exactly once and the caller sees 254${passFd ? ' (--pass-fd)' : ''}`, async () => {
    const dir = await mkdtemp(join(tmpdir(), 'heavy-254-'))
    const runs = join(dir, 'runs')
    try {
      const parent = Bun.spawn([process.execPath, '-e',
        `import { runHeavy } from ${JSON.stringify(join(import.meta.dir, 'heavy-io.ts'))}; process.exit(await runHeavy([${passFd ? "'--pass-fd', '4', " : ''}'sh', '-c', 'echo x >> "$0"; exit 254', process.argv[1]], () => {}, process.argv[2], process.argv[3], { slots: 2 }))`,
        runs, join(dir, 'state'), dir], { stdout: 'ignore', stderr: 'inherit', stdio: ['ignore', 'ignore', 'inherit', 'ignore', 'ignore'] })
      const timer = setTimeout(() => parent.kill('SIGKILL'), 8000)
      const code = await parent.exited
      clearTimeout(timer)
      expect(code).toBe(254)
      expect((await Bun.file(runs).text()).trim().split('\n')).toEqual(['x'])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }, 15000)
}

// The shared lock file is truncated by whoever holds the slot next. The proof of "this attempt held the slot" must not live in it.
for (const passFd of [false, true]) {
  test.skipIf(process.platform !== 'linux' || !Bun.which('flock'))(`the next holder truncating the shared lock file cannot erase the acquisition proof${passFd ? ' (--pass-fd)' : ''}`, async () => {
    const dir = await mkdtemp(join(tmpdir(), 'heavy-trunc-'))
    const runs = join(dir, 'runs')
    const lock = join(dir, 'agentistics-heavy.lock')
    try {
      // The job truncates the lock file itself on its way out (the deterministic stand-in for the next owner) and exits 254.
      const parent = Bun.spawn([process.execPath, '-e',
        `import { runHeavy } from ${JSON.stringify(join(import.meta.dir, 'heavy-io.ts'))}; process.exit(await runHeavy([${passFd ? "'--pass-fd', '4', " : ''}'sh', '-c', 'echo x >> "$0"; : > "$1"; exit 254', process.argv[1], process.argv[4]], () => {}, process.argv[2], process.argv[3], { slots: 2 }))`,
        runs, join(dir, 'state'), dir, lock], { stdout: 'ignore', stderr: 'inherit', stdio: ['ignore', 'ignore', 'inherit', 'ignore', 'ignore'] })
      const timer = setTimeout(() => parent.kill('SIGKILL'), 8000)
      const code = await parent.exited
      clearTimeout(timer)
      expect(code).toBe(254)
      expect((await Bun.file(runs).text()).trim().split('\n')).toEqual(['x'])
      expect(await fs.readdir(join(dir, 'state', 'acquired'))).toEqual([]) // the marker is the caller's to remove
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }, 15000)
}

// A busy slot must not count as acquired: nothing may be written before the lock is held (the pass-fd shell takes it on its own descriptor).
for (const passFd of [false, true]) {
  test.skipIf(process.platform !== 'linux' || !Bun.which('flock'))(`a busy slot is retried, never counted as acquired, until the job really runs once${passFd ? ' (--pass-fd)' : ''}`, async () => {
    const dir = await mkdtemp(join(tmpdir(), 'heavy-busy-'))
    const runs = join(dir, 'runs')
    const ready = join(dir, 'ready')
    const release = join(dir, 'release')
    const holder = Bun.spawn(['flock', join(dir, 'agentistics-heavy.lock'), process.execPath, '-e',
      'await Bun.write(process.argv[1], "ready"); while (!await Bun.file(process.argv[2]).exists()) await Bun.sleep(10)', ready, release], { stdout: 'ignore', stderr: 'ignore' })
    let parent: ReturnType<typeof Bun.spawn> | undefined
    try {
      await until(() => Bun.file(ready).exists(), 'holder did not take the slot')
      parent = Bun.spawn([process.execPath, '-e',
        `import { runHeavy } from ${JSON.stringify(join(import.meta.dir, 'heavy-io.ts'))}; process.exit(await runHeavy([${passFd ? "'--pass-fd', '4', " : ''}'sh', '-c', 'echo x >> "$0"', process.argv[1]], () => {}, process.argv[2], process.argv[3], { slots: 1 }))`,
        runs, join(dir, 'state'), dir], { stdout: 'ignore', stderr: 'inherit', stdio: ['ignore', 'ignore', 'inherit', 'ignore', 'ignore'] })
      await Bun.sleep(1800) // several quick and blocking attempts, all busy
      expect(await Bun.file(runs).exists()).toBe(false)
      expect(parent.exitCode).toBeNull()
      await writeFile(release, 'release')
      const timer = setTimeout(() => parent!.kill('SIGKILL'), 8000)
      expect(await parent.exited).toBe(0)
      clearTimeout(timer)
      expect((await Bun.file(runs).text()).trim().split('\n')).toEqual(['x'])
    } finally {
      await writeFile(release, 'release').catch(() => {})
      if (parent) { try { parent.kill('SIGKILL') } catch { /* exited */ } await parent.exited }
      await holder.exited
      await rm(dir, { recursive: true, force: true })
    }
  }, 20000)
}

// An isolated run queues on private slots through AGENTISTICS_HEAVY_LOCK_DIR; unset, the lock stays under /tmp.
test.skipIf(process.platform !== 'linux' || !Bun.which('flock'))('AGENTISTICS_HEAVY_LOCK_DIR moves the slots of agentop heavy and its state reader', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'heavy-envdir-'))
  const lockDir = join(dir, 'locks')
  await mkdir(lockDir)
  try {
    const env = { ...process.env, AGENTISTICS_HEAVY_LOCK_DIR: lockDir }
    const script = `import { runHeavy } from ${JSON.stringify(join(import.meta.dir, 'heavy-io.ts'))}; process.exit(await runHeavy(['true'], () => {}, process.argv[1], undefined, { slots: 1 }))`
    const run = Bun.spawn([process.execPath, '-e', script, join(dir, 'state')], { env, stdout: 'ignore', stderr: 'inherit' })
    expect(await run.exited).toBe(0)
    expect(await Bun.file(join(lockDir, 'agentistics-heavy.lock')).exists()).toBe(true) // created under the override…
    // …and a holder of that private lock is what the reader sees, with the real /tmp lock untouched by this run.
    const ready = join(dir, 'ready'); const release = join(dir, 'release')
    const holder = Bun.spawn(['flock', join(lockDir, 'agentistics-heavy.lock'), process.execPath, '-e',
      'await Bun.write(process.argv[1], "ready"); while (!await Bun.file(process.argv[2]).exists()) await Bun.sleep(10)', ready, release], { stdout: 'ignore', stderr: 'ignore' })
    try {
      await until(() => Bun.file(ready).exists(), 'holder did not take the private slot')
      const reader = Bun.spawn([process.execPath, '-e',
        `import { readHeavyState } from ${JSON.stringify(join(import.meta.dir, 'heavy-io.ts'))}; console.log(JSON.stringify((await readHeavyState(process.argv[1])).running.map(r => r.pid)))`, join(dir, 'state')], { env, stdout: 'pipe', stderr: 'inherit' })
      expect(JSON.parse(await new Response(reader.stdout).text())).toContain(holder.pid)
      await reader.exited
      // Default unchanged: with the variable unset the reader looks at /tmp and does not see this private holder.
      const plain = { ...process.env }; delete plain.AGENTISTICS_HEAVY_LOCK_DIR
      const other = Bun.spawn([process.execPath, '-e',
        `import { readHeavyState } from ${JSON.stringify(join(import.meta.dir, 'heavy-io.ts'))}; console.log(JSON.stringify((await readHeavyState(process.argv[1])).running.map(r => r.pid)))`, join(dir, 'state')], { env: plain, stdout: 'pipe', stderr: 'inherit' })
      expect(JSON.parse(await new Response(other.stdout).text())).not.toContain(holder.pid)
      await other.exited
    } finally {
      await writeFile(release, 'release')
      await holder.exited
    }
    // A directory that does not exist is refused in words, never silently replaced by /tmp.
    const lines: string[] = []
    const saved = process.env.AGENTISTICS_HEAVY_LOCK_DIR
    process.env.AGENTISTICS_HEAVY_LOCK_DIR = join(dir, 'missing')
    try { expect(await runHeavy(['true'], l => lines.push(l), join(dir, 'state2'))).toBe(2) }
    finally { if (saved === undefined) delete process.env.AGENTISTICS_HEAVY_LOCK_DIR; else process.env.AGENTISTICS_HEAVY_LOCK_DIR = saved }
    expect(lines.join('\n')).toContain('does not exist')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}, 20000)

test.skipIf(process.platform !== 'linux' || !Bun.which('flock'))('normal completion removes its queue files and every lifecycle handler', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'heavy-handlers-'))
  const events = ['exit', 'SIGTERM', 'SIGINT', 'SIGHUP'] as const
  const before = events.map(event => process.listeners(event))
  try {
    expect(await runHeavy([process.execPath, '-e', 'process.exit(7)'], () => {}, join(dir, 'state'), dir)).toBe(7)
    expect(events.map(event => process.listeners(event))).toEqual(before)
    expect(await fs.readdir(join(dir, 'state', 'waiting'))).toEqual([])
    expect(await fs.readdir(join(dir, 'state', 'running'))).toEqual([])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test.skipIf(process.platform !== 'linux' || !Bun.which('flock'))('cancelling an acquired job kills its wrapped descendants too', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'heavy-running-cancel-'))
  const ready = join(dir, 'ready')
  const marker = join(dir, 'ran')
  const parent = Bun.spawn([process.execPath, '-e',
    `import { runHeavy } from ${JSON.stringify(join(import.meta.dir, 'heavy-io.ts'))}; process.exit(await runHeavy(['sh', '-c', 'echo ready > "$1"; sleep 1; echo ran > "$2"', 'job', process.argv[1], process.argv[2]], () => {}, process.argv[3], process.argv[4]))`,
    ready, marker, join(dir, 'state'), dir], { stdout: 'ignore', stderr: 'inherit' })
  let descendants: number[] = []
  try {
    await until(() => Bun.file(ready).exists(), 'job did not acquire its private lock')
    const { readProcTable } = await import('./proc-read')
    const { heavyTreePids } = await import('./heavy')
    descendants = heavyTreePids([parent.pid], readProcTable(Date.now(), true) ?? [])
    parent.kill('SIGTERM')
    expect(await parent.exited).toBe(143)
    await Bun.sleep(1200)
    expect(await Bun.file(marker).exists()).toBe(false)
    for (const pid of descendants) {
      const status = await readFile(`/proc/${pid}/stat`, 'utf8').catch(() => '')
      expect(status === '' || /^\d+ \(.*\) Z /.test(status)).toBe(true)
    }
  } finally {
    for (const pid of [parent.pid, ...descendants]) { try { process.kill(pid, 'SIGKILL') } catch { /* exited */ } }
    await parent.exited
    await rm(dir, { recursive: true, force: true })
  }
}, 10000)

describe('heavy job resident memory', () => {
  test.skipIf(process.platform !== 'linux' || !Bun.which('flock'))('shows a manual holder and waiter, without counting an agentop flock child twice', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'heavy-waiters-'))
    const lock = join(dir, 'agentistics-heavy.lock')
    const ready = join(dir, 'ready')
    const release = join(dir, 'release')
    const acquired = join(dir, 'acquired')
    const stateDir = join(dir, 'state')
    const holder = Bun.spawn(['flock', lock, process.execPath, '-e', 'await Bun.write(process.argv[1], "ready"); while (!await Bun.file(process.argv[2]).exists()) await Bun.sleep(10)', ready, release], { stdout: 'ignore', stderr: 'ignore' })
    let waiter: ReturnType<typeof Bun.spawn> | undefined
    try {
      const deadline = Date.now() + 4000
      while (await readFile(ready, 'utf8').catch(() => '') !== 'ready') {
        if (Date.now() > deadline) throw new Error('holder did not acquire fixture lock')
        await Bun.sleep(10)
      }
      waiter = Bun.spawn(['flock', lock, process.execPath, '-e', 'await Bun.write(process.argv[1], "ready"); await Bun.sleep(60000)', acquired], { stdout: 'ignore', stderr: 'ignore' })
      await Bun.sleep(30)
      const manual = await readHeavyState(stateDir, dir)
      expect(manual.running.some(r => r.pid === holder.pid && r.manual)).toBe(true)
      expect(manual.waiting.filter(w => w.pid === waiter!.pid && w.manual)).toHaveLength(1)
      await mkdir(join(stateDir, 'waiting'), { recursive: true })
      await writeFile(join(stateDir, 'waiting', `${process.pid}.json`), JSON.stringify({
        pid: process.pid, sinceMs: Date.now(), command: 'agentop fixture', flockPid: waiter.pid,
      }))
      const owned = await readHeavyState(stateDir, dir)
      expect(owned.waiting.filter(w => w.pid === waiter!.pid)).toHaveLength(0)
      expect(owned.waiting.filter(w => w.pid === process.pid)).toHaveLength(1)
      await writeFile(release, 'release')
      await holder.exited
      while (await readFile(acquired, 'utf8').catch(() => '') !== 'ready') {
        if (Date.now() > deadline) throw new Error('queued flock did not acquire fixture lock')
        await Bun.sleep(10)
      }
      const running = await readHeavyState(stateDir, dir)
      expect(running.running.filter(r => r.pid === waiter!.pid)).toHaveLength(1)
      expect(running.running.find(r => r.pid === waiter!.pid)?.manual).toBe(false)
      expect(running.running.find(r => r.pid === waiter!.pid)?.command).toBe('agentop fixture')
      expect(running.waiting).toHaveLength(0)
    } finally {
      const { readProcTable } = await import('./proc-read')
      const { heavyTreePids } = await import('./heavy')
      for (const pid of heavyTreePids([holder.pid, ...(waiter ? [waiter.pid] : [])], readProcTable(Date.now(), true) ?? []).reverse()) {
        try { process.kill(pid, 'SIGTERM') } catch { /* exited */ }
      }
      if (waiter) await waiter.exited
      await holder.exited
      await rm(dir, { recursive: true, force: true })
    }
  })

  test.skipIf(process.platform !== 'linux' || !Bun.which('flock'))('does not scan descriptors for an open but unlocked file', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'heavy-unlocked-'))
    const handle = await open(join(dir, 'agentistics-heavy.lock'), 'w')
    const readDirs = spyOn(fs, 'readdir')
    try {
      const state = await readHeavyState(join(dir, 'state'), dir)
      expect(state.running).toHaveLength(0)
      expect(readDirs.mock.calls.length).toBeGreaterThan(0)
      expect(readDirs.mock.calls.filter(([path]) => /^\/proc\/\d+\/fd$/.test(String(path)))).toHaveLength(0)
    } finally {
      readDirs.mockRestore()
      await handle.close()
      await rm(dir, { recursive: true, force: true })
    }
  })

  for (const failure of ['throws', 'exits nonzero'] as const) {
    test.skipIf(process.platform !== 'linux')(`falls back to descriptor scanning when the lock probe ${failure}`, async () => {
      const dir = await mkdtemp(join(tmpdir(), 'heavy-probe-error-'))
      const handle = await open(join(dir, 'agentistics-heavy.lock'), 'w')
      const readDirs = spyOn(fs, 'readdir')
      const realSpawn = Bun.spawn
      const spawn = spyOn(Bun, 'spawn').mockImplementation(() => {
        if (failure === 'throws') throw new Error('probe unavailable')
        return realSpawn(['/bin/false'], { stdout: 'ignore', stderr: 'ignore' })
      })
      try {
        const state = await readHeavyState(join(dir, 'state'), dir)
        expect(spawn).toHaveBeenCalledTimes(1)
        expect(readDirs.mock.calls.some(([path]) => /^\/proc\/\d+\/fd$/.test(String(path)))).toBe(true)
        expect(state.running).toHaveLength(0)
      } finally {
        spawn.mockRestore()
        readDirs.mockRestore()
        await handle.close()
        await rm(dir, { recursive: true, force: true })
      }
    })
  }

  for (const mode of ['fork', 'exec', 'fd'] as const) {
    test.skipIf(process.platform !== 'linux' || !Bun.which('flock'))(
      mode === 'exec' ? 'measures a lock holder that execs the job (flock -F)' : mode === 'fd' ? 'measures an inherited FD lock after the flock helper exits' : 'refreshes stale recorded RSS including flock descendants',
      async () => {
        const dir = await mkdtemp(join(tmpdir(), 'heavy-memory-'))
        const ready = join(dir, 'ready')
        const stateDir = join(dir, 'state')
        const script = 'const a = new Uint8Array(64 * 1024 * 1024); a.fill(1); await Bun.write(process.argv[1], "ready"); setInterval(() => { a[0]++ }, 1000)'
        const lock = join(dir, 'agentistics-heavy.lock')
        const command = mode === 'fd'
          ? ['bash', '-c', 'exec 9>"$1"; flock 9; exec "$2" -e "$3" "$4"', 'fixture', lock, process.execPath, script, ready]
          : ['flock', ...(mode === 'exec' ? ['-F'] : []), lock, process.execPath, '-e', script, ready]
        const child = Bun.spawn(command, { stdout: 'ignore', stderr: 'ignore' })
        try {
          const deadline = Date.now() + 5000
          while (await readFile(ready, 'utf8').catch(() => '') !== 'ready') {
            if (Date.now() > deadline) throw new Error('heavy fixture did not acquire its lock')
            await Bun.sleep(10)
          }
          if (mode === 'fork') {
            await mkdir(join(stateDir, 'running'), { recursive: true })
            await writeFile(join(stateDir, 'running', `${child.pid}.json`), JSON.stringify({
              pid: child.pid, slot: 0, sinceMs: Date.now(), command: 'fixture', usedBytes: 1,
            }))
          }
          const state = await readHeavyState(stateDir, dir)
          expect(state.running).toHaveLength(1)
          expect(state.running[0]!.pid).toBe(child.pid)
          expect(state.running[0]!.usedBytes!).toBeGreaterThan(64 * MB)
          if (mode !== 'fork') expect(state.running[0]!.manual).toBe(true)
          expect(state.waiting).toHaveLength(0)
        } finally {
          // flock's child inherits the lock; terminate its measured tree before removing the fixture.
          const { readProcTable } = await import('./proc-read')
          const { heavyTreePids } = await import('./heavy')
          const pids = heavyTreePids([child.pid], readProcTable(Date.now(), true) ?? []).reverse()
          for (const pid of pids) { try { process.kill(pid, 'SIGTERM') } catch { /* exited */ } }
          await child.exited
          await rm(dir, { recursive: true, force: true })
        }
      },
    )
  }
})

// A cancel must not leave the attempt's marker behind: the job is still running (its marker exists) when the signal lands.
for (const passFd of [false, true]) {
  test.skipIf(process.platform !== 'linux' || !Bun.which('flock'))(`cancelling a running job removes its acquisition marker${passFd ? ' (--pass-fd)' : ''}`, async () => {
    const dir = await mkdtemp(join(tmpdir(), 'heavy-cancelmark-'))
    const ready = join(dir, 'ready')
    const acquired = join(dir, 'state', 'acquired')
    let parent: ReturnType<typeof Bun.spawn> | undefined
    try {
      parent = Bun.spawn([process.execPath, '-e',
        `import { runHeavy } from ${JSON.stringify(join(import.meta.dir, 'heavy-io.ts'))}; process.exit(await runHeavy([${passFd ? "'--pass-fd', '4', " : ''}'sh', '-c', ': > "$0"; sleep 30', process.argv[1]], () => {}, process.argv[2], process.argv[3], { slots: 1 }))`,
        ready, join(dir, 'state'), dir], { stdout: 'ignore', stderr: 'inherit', stdio: ['ignore', 'ignore', 'inherit', 'ignore', 'ignore'] })
      await until(() => Bun.file(ready).exists(), 'the job did not start')
      expect((await fs.readdir(acquired)).length).toBe(1) // held: the marker exists while the job runs
      parent.kill('SIGTERM')
      const timer = setTimeout(() => parent!.kill('SIGKILL'), 8000)
      expect(await parent.exited).toBe(143)
      clearTimeout(timer)
      expect(await fs.readdir(acquired)).toEqual([])
    } finally {
      if (parent) { try { parent.kill('SIGKILL') } catch { /* exited */ } await parent.exited }
      await rm(dir, { recursive: true, force: true })
    }
  }, 20000)
}

// The caller dies without running a handler (SIGKILL): the watchdog removes its queue files AND the marker, and the job's group goes.
test.skipIf(process.platform !== 'linux' || !Bun.which('flock'))('a SIGKILLed caller leaves no marker: the watchdog removes it', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'heavy-killmark-'))
  const ready = join(dir, 'ready')
  const acquired = join(dir, 'state', 'acquired')
  let parent: ReturnType<typeof Bun.spawn> | undefined
  try {
    parent = Bun.spawn([process.execPath, '-e',
      `import { runHeavy } from ${JSON.stringify(join(import.meta.dir, 'heavy-io.ts'))}; process.exit(await runHeavy(['sh', '-c', ': > "$0"; sleep 30', process.argv[1]], () => {}, process.argv[2], process.argv[3], { slots: 1 }))`,
      ready, join(dir, 'state'), dir], { stdout: 'ignore', stderr: 'inherit' })
    await until(() => Bun.file(ready).exists(), 'the job did not start')
    expect((await fs.readdir(acquired)).length).toBe(1)
    parent.kill('SIGKILL')
    await parent.exited
    await until(async () => (await fs.readdir(acquired)).length === 0, 'the watchdog did not remove the marker')
  } finally {
    if (parent) { try { parent.kill('SIGKILL') } catch { /* exited */ } await parent.exited }
    await rm(dir, { recursive: true, force: true })
  }
}, 20000)

test.skipIf(process.platform !== 'linux' || !Bun.which('flock'))('a relative AGENTISTICS_HEAVY_LOCK_DIR makes runHeavy exit 2 with a message', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'heavy-rel-'))
  try {
    const lines: string[] = []
    expect(await runHeavy(['true'], l => lines.push(l), join(dir, 'state'), 'relative/locks')).toBe(2)
    expect(lines.join('\n')).toContain('absolute')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test.skipIf(process.platform !== 'linux' || !Bun.which('flock'))('the marker directory is created private (0700)', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'heavy-mode-'))
  try {
    expect(await runHeavy(['true'], () => {}, join(dir, 'state'), dir)).toBe(0)
    expect((await fs.stat(join(dir, 'state', 'acquired'))).mode & 0o777).toBe(0o700)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test.skipIf(process.platform !== 'linux' || !Bun.which('flock'))('the marker directory is created private (0700) on the --pass-fd path too', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'heavy-mode-fd-'))
  try {
    expect(await runHeavy(['--pass-fd', '4', 'true'], () => {}, join(dir, 'state'), dir)).toBe(0)
    expect((await fs.stat(join(dir, 'state', 'acquired'))).mode & 0o777).toBe(0o700)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
