import { expect, test } from 'bun:test'
import { readProcAny } from './server-ownership-io'
import { handOverDetached } from './server-restart-io'
import { darwinRestartPlan } from './server-restart-plan'
import { provenDarwinIdentity, type DarwinIdentityFacts } from './server-signal-identity'
import { restartRunningServices } from './upgrade'
import { argvFromPsCommand, planStrayReclaim } from './server-ownership'
import { probeInstanceLock, signalIdentity } from './single-instance'
import { reclaimStrayServer } from './server-ownership-io'
import { mkdtempSync, writeFileSync, rmSync, realpathSync, statSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

test('QA repro: ambiguous ps text cannot authorize reclaim', () => {
  const proc = { pid: 800, argv: argvFromPsCommand('/tmp/agentop server'), cgroup: '' }
  expect(planStrayReclaim({ holder: 800, proc, selfPid: 1 }).kind).not.toBe('reclaim')
})

const proof = (o: Partial<DarwinIdentityFacts> = {}): DarwinIdentityFacts => ({
  pid: 800, binary: '/Applications/Agent Tools/agentop', comm: '/Applications/Agent Tools/agentop',
  args: '/Applications/Agent Tools/agentop server', uid: '501', ownUid: 501, lockUid: 501,
  start: 'Mon Nov 30 10:00:00 2026', dataDir: '/Users/u/.agentistics',
  lockText: `800 mac:${Buffer.from(JSON.stringify({ start: 'Mon Nov 30 10:00:00 2026', uid: 501, dir: '/Users/u/.agentistics' })).toString('base64url')}`,
  binaryOpen: true, lockOpen: true, lockDev: 1, lockInode: 2,
  ...o,
})

function lsof(lock: string, binary: string, includeLock = true): string {
  const { dev, ino } = statSync(lock)
  const rows = ['p800', 'ftxt', 'D0x1', 'i2', `n${binary}`]
  if (includeLock) rows.push('f5', `D0x${dev.toString(16)}`, `i${ino}`, `n${realpathSync(lock)}`)
  return rows.join('\n')
}

test('signal proof requires binary, server, user, start and THIS directory, including old Darwin locks', () => {
  expect(provenDarwinIdentity(proof())).toBeTruthy()
  for (const o of [
    { comm: '/usr/bin/python3', args: '/usr/bin/python3 worker.py /tmp/agentop server' },
    { args: '/Applications/Agent Tools/agentop doctor' },
    { comm: '/tmp/agentop server', args: '/tmp/agentop server' },
    { args: '/Applications/Agent Tools/agentop server --bg' },
    { uid: '502' }, { lockUid: 502 }, { start: 'Mon Nov 30 11:00:00 2026' },
    { dataDir: '/Users/other/.agentistics' }, { lockText: '800' }, { lockText: '800 mac:invalid' },
    { binaryOpen: false }, { lockOpen: false },
  ]) expect(provenDarwinIdentity(proof(o))).toBeNull()
  expect(provenDarwinIdentity(proof({ lockInode: 3 }))).not.toBe(provenDarwinIdentity(proof()))
})

test('Darwin signal adapter reads THIS lock and independently checks ps before every signal', async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'mac-signal-')))
  const lock = join(dir, 'server.lock')
  const uid = process.getuid!()
  let start = 'Mon Nov 30 10:00:00 2026'
  const binary = '/Applications/Agent Tools/agentop'
  const fields: string[] = []
  const ps = (_pid: number, field: string) => {
    fields.push(field)
    return ({ comm: binary, args: `${binary} server`, uid: String(uid), lstart: start } as Record<string, string>)[field] ?? ''
  }
  try {
    writeFileSync(lock, `800 mac:${Buffer.from(JSON.stringify({ start, uid, dir })).toString('base64url')}`)
    const signals: string[] = []
    const r = await handOverDetached([800], lock, {
      identity: async pid => signalIdentity(pid, lock, { platform: 'darwin', binary, ps, lsof: () => lsof(lock, binary) }),
      kill: (_pid, sig) => { signals.push(sig) }, isAlive: () => true,
      lockHolder: async () => 800, sleep: async () => { start = 'Mon Nov 30 11:00:00 2026' }, termMs: 250,
    })
    expect(r.ok).toBe(false)
    expect(signals).toEqual(['SIGTERM'])
    expect(fields.filter(f => f === 'lstart')).toHaveLength(3)
  } finally { rmSync(dir, { recursive: true }) }
})

test('same-second PID reuse without this exact open lock receives no signal', async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'mac-pid-reuse-')))
  const lock = join(dir, 'server.lock')
  const binary = '/Applications/Agent Tools/agentop'
  const start = 'Mon Nov 30 10:00:00 2026'
  const uid = process.getuid!()
  const fields: Record<string, string> = {
    comm: 'agentop', args: 'agentop server', uid: String(uid), lstart: start,
  }
  try {
    writeFileSync(lock, `800 mac:${Buffer.from(JSON.stringify({ start, uid, dir })).toString('base64url')}`)
    const signals: string[] = []
    const result = await handOverDetached([800], lock, {
      identity: async pid => signalIdentity(pid, lock, {
        platform: 'darwin', binary, ps: (_pid, field) => fields[field] ?? '',
        // Same pid, uid, argv and one-second lstart; the replacement belongs to another HOME.
        lsof: () => lsof(lock, binary, false),
      }),
      kill: (_pid, sig) => { signals.push(sig) }, isAlive: () => true,
      lockHolder: async () => 800, sleep: async () => {}, termMs: 250, killMs: 0,
    })
    expect(result.ok).toBe(false)
    expect(signals).toEqual([])
  } finally { rmSync(dir, { recursive: true }) }
})

test('QA old-lock repro: permissive wait does not authorize stopping recycled PID from another HOME', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mac-old-lock-'))
  const lock = join(dir, 'server.lock')
  try {
    writeFileSync(lock, String(process.pid))
    const holder = await probeInstanceLock(lock, { processStartMs: () => undefined,
      holderCommand: () => ({ exe: '/Users/other/.local/bin/agentop', args: '/Users/other/.local/bin/agentop server' }),
    })
    // Keeping the conservative wait protects live stores. It is explicitly NOT a kill authorization.
    expect(holder).toBe(process.pid)
    const stopped: number[] = []
    const r = await restartRunningServices('/unused/agentop', undefined, undefined, {
      platform: 'darwin', plistPresent: false, holder: async () => holder,
      identity: async pid => signalIdentity(pid, lock, { platform: 'darwin', binary: '/Users/u/.local/bin/agentop',
        ps: (_pid, field) => ({ comm: '/Users/other/.local/bin/agentop', args: '/Users/other/.local/bin/agentop server', uid: String(process.getuid!()), lstart: 'Mon Nov 30 10:00:00 2026' } as Record<string, string>)[field] ?? '',
      }),
      handover: async pids => { stopped.push(...pids); return { ok: true } }, dockerRunning: async () => false,
    })
    expect(r.ok).toBe(false)
    expect(stopped).toEqual([])
  } finally { rmSync(dir, { recursive: true }) }
})

test('reclaim checks the identity again after reading manager/process facts', async () => {
  let reads = 0
  const stopped: number[] = []
  const r = await reclaimStrayServer({ platform: 'darwin', holder: async () => 800,
    identity: async () => ++reads === 1 ? 'original' : 'replacement',
    readProc: pid => ({ pid, argv: ['/usr/local/bin/agentop', 'server'], cgroup: '' }),
    managedJob: async () => ({ kind: 'not-running' }) as const, selfPid: 1,
    stop: async pid => { stopped.push(pid); return { ok: true } },
  })
  expect(r.kind).toBe('unproven')
  expect(stopped).toEqual([])
})

test('real upgrade caller reclaims before kickstart, and refuses an unproven holder', async () => {
  for (const kind of ['reclaimed', 'unproven', 'failed'] as const) {
    const calls: string[] = []
    const r = await restartRunningServices('/unused/agentop', undefined, undefined, {
      platform: 'darwin', plistPresent: true, dockerRunning: async () => false,
      reclaim: async () => { calls.push('reclaim'); return { kind, pid: 800, reason: 'changed' } },
      run: async cmd => { calls.push(cmd[1]!); return { code: 0, out: '' } },
    })
    expect(calls).toEqual(kind === 'reclaimed' ? ['reclaim', 'bootstrap', 'kickstart'] : ['reclaim'])
    expect(r.ok).toBe(kind === 'reclaimed')
  }
})

test('real no-plist upgrade caller rejects every QA foreign process and only hands over proven server', async () => {
  for (const o of [{}, { comm: '/bin/sleep', args: '/bin/sleep 100 /tmp/agentop server' },
    { args: '/Applications/Agent Tools/agentop doctor' }, { lockText: '800' },
    { dataDir: '/Users/other/.agentistics' }]) {
    const handed: number[] = []
    const r = await restartRunningServices('/unused/agentop', undefined, undefined, {
      platform: 'darwin', plistPresent: false, dockerRunning: async () => false, managedJob: async () => ({ kind: 'not-running' }) as const,
      holder: async () => 800, identity: async () => provenDarwinIdentity(proof(o)),
      handover: async (pids, _binary, expected) => {
        expect(expected).toBe(provenDarwinIdentity(proof(o))!)
        handed.push(...pids); return { ok: true }
      },
    })
    expect(handed).toEqual(Object.keys(o).length === 0 ? [800] : [])
    expect(r.ok).toBe(Object.keys(o).length === 0)
  }
})

test('ps text alone never manufactures server argv boundaries', async () => {
  const p = await readProcAny(800, { platform: 'darwin', readLinux: () => null,
    binary: '/tmp/agentop', run: async cmd => ({ code: 0, stderr: '', stdout:
      cmd.includes('comm=') ? '/tmp/agentop server' : '/tmp/agentop server' }) })
  expect(p).toBeNull()
})

test('real Darwin process reader uses independent executable and exact server command', async () => {
  const p = await readProcAny(800, { platform: 'darwin', readLinux: () => null,
    binary: '/Applications/Agent Tools/agentop', run: async cmd => ({ code: 0, stderr: '', stdout:
      cmd.includes('comm=') ? '/Applications/Agent Tools/agentop' : '/Applications/Agent Tools/agentop server' }) })
  expect(p).toBeNull()
})

test('Darwin reader accepts short comm only with binary and exact open-lock proof', async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'mac-reader-')))
  const lock = join(dir, 'server.lock')
  const binary = '/Applications/Agent Tools/agentop'
  const uid = process.getuid!()
  const start = 'Mon Nov 30 10:00:00 2026'
  try {
    writeFileSync(lock, `800 mac:${Buffer.from(JSON.stringify({ start, uid, dir })).toString('base64url')}`)
    const processFacts = { comm: 'agentop', args: 'agentop server', uid: String(uid), lstart: start }
    const proc = await readProcAny(800, {
      platform: 'darwin', binary, instanceLockPath: lock,
      identity: async pid => signalIdentity(pid, lock, {
        platform: 'darwin', binary, ps: (_pid, field) => processFacts[field as keyof typeof processFacts] ?? '',
        lsof: () => lsof(lock, binary),
      }),
    })
    expect(proc?.argv).toEqual([binary, 'server'])
    const noLock = await readProcAny(800, {
      platform: 'darwin', binary, instanceLockPath: lock,
      identity: async pid => signalIdentity(pid, lock, {
        platform: 'darwin', binary, ps: (_pid, field) => processFacts[field as keyof typeof processFacts] ?? '',
        lsof: () => lsof(lock, binary, false),
      }),
    })
    expect(noLock).toBeNull()
  } finally { rmSync(dir, { recursive: true }) }
})

test('permissive wait predicate is insufficient for a Darwin detached restart', () => {
  expect(darwinRestartPlan({ plistPresent: false, holder: 800, holderIsAgentop: true }).kind).toBe('none')
})

test('PID recycled before TERM or KILL is never signalled', async () => {
  for (const recycleAt of [2, 3]) {
    let reads = 0
    const signals: string[] = []
    const r = await handOverDetached([800], '/unused', {
      identity: async () => ++reads >= recycleAt ? 'new' : 'old',
      kill: (_pid, sig) => { signals.push(sig) }, isAlive: () => true,
      lockHolder: async () => 800, sleep: async () => {}, termMs: 250, killMs: 0,
    })
    expect(r.ok).toBe(false)
    expect(signals).toEqual(recycleAt === 2 ? [] : ['SIGTERM'])
  }
})
