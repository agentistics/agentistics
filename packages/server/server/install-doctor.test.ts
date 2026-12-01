/**
 * `agentop doctor` — installation checks. Every fact is a value, every OS touch a fake: nothing here
 * runs launchctl/systemctl, probes a real lock or reads the real data dir.
 */
import { describe, expect, test } from 'bun:test'
import { diagnose, doctorExitCode, planFixes, renderDoctor, type DoctorFacts } from './install-doctor'
import { gatherDoctorFacts, launchdPrintPid, plistBinary, runDoctorFixes, unitBinary, type DoctorDeps, type RunResult } from './install-doctor-io'
import { launchdPlist } from './service-manager'
import { doctorHelp } from './cli-doctor'

const BIN = '/Users/u/.local/bin/agentop'

const healthy = (o: Partial<DoctorFacts> = {}): DoctorFacts => ({
  platform: 'darwin', binVersion: '2.243.1', binPath: BIN, compiled: true, serverVersion: '2.243.1',
  port: 47291, webPort: 47292, manager: 'launchd', unitInstalled: true, unitBinary: BIN, unitBinaryExists: true,
  unitHasLaunchdMarker: true, unitRunning: true, unitPid: 900, apiListener: { pid: 900, agentop: true },
  webListener: { pid: 900, agentop: true }, lockHolder: 900, lockHolderAgentop: true, lockHolderIsUnit: true,
  lockFilePresent: true, storePresent: true, storeWritable: true, preferencesOk: true,
  quarantined: false, pathBinaries: [BIN], errorLogTail: [], errorLogPath: null, ...o,
})
const byId = (f: DoctorFacts, id: string) => diagnose(f).find(c => c.id === id)

test('Portuguese report explains repairs without internal identifiers', () => {
  expect(doctorHelp('pt')).toContain('Nunca apaga seus dados')
  expect(doctorHelp('pt')).not.toContain('Checks the installation')
  expect(doctorHelp('en')).toContain('Never deletes')
  const text = renderDoctor(diagnose(healthy({ unitHasLaunchdMarker: false, pathBinaries: [BIN, '/opt/agentop'] }), 'pt'), 'pt', {
    fixes: [{ fix: 'rewrite-unit', ok: true, message: '' }],
  })
  expect(text).not.toContain('AGENTISTICS_LAUNCHD')
  expect(text).not.toContain('PATH')
  expect(text).not.toContain('rewrite-unit')
})

describe('diagnose — one check at a time', () => {
  test('a healthy Mac install has no problem and exits 0', () => {
    const checks = diagnose(healthy())
    expect(checks.filter(c => c.status === 'problem')).toEqual([])
    expect(doctorExitCode(checks)).toBe(0)
  })
  test('nothing answers → problem, fix = start the service when one is installed', () => {
    expect(byId(healthy({ serverVersion: null }), 'server-answering')).toMatchObject({ status: 'problem', fix: 'start-service' })
    expect(byId(healthy({ serverVersion: null, unitInstalled: false }), 'server-answering')?.fix).toBeUndefined()
  })
  test('the server is older than the binary (the "não atualiza" Mac) → problem', () => {
    expect(byId(healthy({ serverVersion: '2.239.0' }), 'version-skew')).toMatchObject({ status: 'problem', fix: 'start-service' })
    // A stray holding the lock is why: the repair is to take it back.
    expect(byId(healthy({ serverVersion: '2.239.0', lockHolder: 4242, lockHolderIsUnit: false }), 'version-skew')?.fix).toBe('reclaim-stray')
    expect(byId(healthy({ serverVersion: '2.250.0' }), 'version-skew')?.status).toBe('warn')
  })
  test('the service file points at a missing binary, or another agentop → rewrite', () => {
    expect(byId(healthy({ unitBinaryExists: false }), 'service-binary')).toMatchObject({ status: 'problem', fix: 'rewrite-unit' })
    expect(byId(healthy({ unitBinary: '/opt/old/agentop' }), 'service-binary')).toMatchObject({ status: 'warn', fix: 'rewrite-unit' })
    // From a checkout (`bun cli.ts`) the doctor never points the service at bun.
    expect(byId(healthy({ unitBinaryExists: false, compiled: false }), 'service-binary')?.fix).toBeUndefined()
  })
  test('a LaunchAgent written before AGENTISTICS_LAUNCHD → rewrite', () => {
    expect(byId(healthy({ unitHasLaunchdMarker: false }), 'service-marker')).toMatchObject({ status: 'problem', fix: 'rewrite-unit' })
    expect(byId(healthy({ unitHasLaunchdMarker: null }), 'service-marker')).toBeUndefined()
  })
  test('a stray agentop server holding the data dir → reclaim; a non-agentop holder is only reported', () => {
    expect(byId(healthy({ lockHolder: 4242, lockHolderIsUnit: false }), 'stray-server')).toMatchObject({ status: 'problem', fix: 'reclaim-stray' })
    const other = byId(healthy({ lockHolder: 4242, lockHolderIsUnit: false, lockHolderAgentop: false }), 'stray-server')
    expect(other?.status).toBe('warn')
    expect(other?.fix).toBeUndefined()
    expect(other?.detail).toContain("still holding this exact data folder's lock open")
  })
  test('a lock file nobody holds → remove the file (never the data)', () => {
    expect(byId(healthy({ lockHolder: null, lockFilePresent: true }), 'lock')).toMatchObject({ fix: 'remove-stale-lock' })
  })
  test('a port taken by another program is a problem with no automatic repair', () => {
    const c = byId(healthy({ apiListener: { pid: 77, agentop: false } }), 'port-api')
    expect(c).toMatchObject({ status: 'problem' })
    expect(c?.fix).toBeUndefined()
  })
  test('the store: unwritable or a corrupt preferences.json is reported, never repaired', () => {
    expect(byId(healthy({ storeWritable: false }), 'store')).toMatchObject({ status: 'problem' })
    expect(byId(healthy({ preferencesOk: false }), 'store')?.fix).toBeUndefined()
  })
  test('quarantine, PATH duplicates, and the error log', () => {
    expect(byId(healthy({ quarantined: true }), 'quarantine')).toMatchObject({ status: 'problem', fix: 'clear-quarantine' })
    expect(byId(healthy({ pathBinaries: [BIN, '/usr/local/bin/agentop'] }), 'path')?.status).toBe('warn')
    const log = byId(healthy({ errorLogTail: ['[startup] another agentop server (pid 4242) is already using …'], errorLogPath: '/x.err' }), 'error-log')
    expect(log?.status).toBe('warn')
    expect(log?.detail).toContain('another agentop server')
  })
  test('Portuguese wording', () => {
    expect(diagnose(healthy({ serverVersion: null }), 'pt').find(c => c.id === 'server-answering')?.title).toBe('Nenhum servidor responde')
  })
})

describe('planFixes / exit codes', () => {
  test('safe order, each once, and a reclaim already starts the service', () => {
    const checks = diagnose(healthy({ quarantined: true, unitHasLaunchdMarker: false, serverVersion: '2.1.0', lockHolder: 4242, lockHolderIsUnit: false }))
    expect(planFixes(checks)).toEqual(['clear-quarantine', 'rewrite-unit', 'reclaim-stray'])
    expect(planFixes(diagnose(healthy({ serverVersion: null, unitRunning: false })))).toEqual(['start-service'])
  })
  test('0 healthy, 1 problems, 2 a repair failed', () => {
    expect(doctorExitCode(diagnose(healthy({ quarantined: true })))).toBe(1)
    expect(doctorExitCode(diagnose(healthy()), [{ fix: 'rewrite-unit', ok: false, message: 'x' }])).toBe(2)
  })
  test('the report names the --fix verb only when something is fixable', () => {
    expect(renderDoctor(diagnose(healthy({ quarantined: true })), 'en')).toContain('agentop doctor --fix')
    expect(renderDoctor(diagnose(healthy()), 'pt')).toContain('Tudo certo')
  })
})

// ── IO with fakes ────────────────────────────────────────────────────────────────────────────────

function fakeDeps(o: {
  platform?: string
  files?: Record<string, string>
  run?: (argv: string[]) => RunResult
  lock?: number | null
  serverVersion?: string | null
}) {
  const files = { ...(o.files ?? {}) }
  const calls: string[][] = []
  const repairs: string[] = []
  const d: DoctorDeps = {
    platform: o.platform ?? 'darwin', execPath: BIN, binVersion: '2.243.1', port: 47291, webPort: 47292,
    dataDir: '/Users/u/.agentistics', instanceLockPath: '/Users/u/.agentistics/server.lock', uid: '501', pathEnv: '/Users/u/.local/bin:/usr/bin',
    plistPath: '/Users/u/Library/LaunchAgents/com.agentistics.agentop-server.plist', launchdLabel: 'com.agentistics.agentop-server',
    launchdErrLog: '/Users/u/.agentistics/agentop-server.err', unitPath: '/home/u/.config/systemd/user/agentop-server.service',
    run: async argv => { calls.push(argv); return (o.run ?? (() => ({ code: 1, stdout: '', stderr: '' })))(argv) },
    serverVersion: async () => (o.serverVersion === undefined ? '2.243.1' : o.serverVersion),
    lockHolder: async () => (o.lock === undefined ? null : o.lock),
    isAgentopPid: async () => true,
    parentOf: async () => 1,
    cgroupOf: () => '',
    exists: p => p in files || p === BIN || p === '/Users/u/.agentistics',
    readText: p => files[p] ?? null,
    writable: () => true,
    realpath: p => p,
    repairs: {
      removeStaleLock: async () => { repairs.push('unlock'); return { ok: true, message: 'removed' } },
      rewriteUnit: async () => { repairs.push('rewrite'); return { ok: true, message: 'rewrote' } },
      reclaimStray: async () => { repairs.push('reclaim'); return { ok: true, message: 'stopped' } },
      startService: async running => { repairs.push(running ? 'restart' : 'start'); return { ok: true, message: 'started' } },
    },
  }
  return { d, calls, repairs }
}

const PLIST_NEW = launchdPlist({ name: 'agentop-server', description: '', command: `${BIN} server`, keepsRunning: true }, { stdoutPath: '/o', stderrPath: '/e' })
const PLIST_OLD = PLIST_NEW.replace(/\s*<key>AGENTISTICS_LAUNCHD<\/key>\s*<string>1<\/string>/, '')
const PLIST = '/Users/u/Library/LaunchAgents/com.agentistics.agentop-server.plist'

describe('gatherDoctorFacts (faked launchctl / systemctl)', () => {
  test('the plist command, the unit ExecStart and launchctl print are read', () => {
    expect(plistBinary(PLIST_OLD)).toBe(BIN)
    expect(PLIST_OLD).not.toContain('AGENTISTICS_LAUNCHD')
    expect(unitBinary('[Service]\nExecStart=/home/u/.local/bin/agentop server\n')).toBe('/home/u/.local/bin/agentop')
    expect(launchdPrintPid('gui/501/com.agentistics.agentop-server = {\n\tstate = running\n\tpid = 900\n}\n')).toBe(900)
    expect(launchdPrintPid('state = not running\n')).toBeNull()
    expect(launchdPrintPid('state = running\n\tpid = 900\n')).toBeNull()
  })
  test('macOS: an old LaunchAgent, a stray holding the lock and quarantine are all found — and fixed in a safe order', async () => {
    const { d, calls } = fakeDeps({
      files: { [PLIST]: PLIST_OLD, '/Users/u/.agentistics/server.lock': '4242' },
      lock: 4242,
      serverVersion: '2.239.0',
      run: argv => {
        if (argv[0] === 'launchctl' && argv[1] === 'print') return { code: 0, stdout: 'gui/501/com.agentistics.agentop-server = {\n\tstate = running\n\tpid = 900\n}\n', stderr: '' }
        if (argv[0] === 'xattr') return { code: 0, stdout: '0081;…', stderr: '' }
        if (argv[0] === 'lsof') return { code: 0, stdout: '4242\n', stderr: '' }
        return { code: 1, stdout: '', stderr: '' }
      },
    })
    const facts = await gatherDoctorFacts(d)
    expect(facts).toMatchObject({ manager: 'launchd', unitInstalled: true, unitHasLaunchdMarker: false, unitPid: 900, lockHolder: 4242, lockHolderIsUnit: false, quarantined: true })
    expect(calls.some(c => c[0] === 'systemctl')).toBe(false) // never systemctl on a Mac
    expect(planFixes(diagnose(facts))).toEqual(['clear-quarantine', 'rewrite-unit', 'reclaim-stray'])
  })
  test('macOS: the agent\'s own server holding the lock is not a stray', async () => {
    const { d } = fakeDeps({
      files: { [PLIST]: PLIST_NEW },
      lock: 900,
      run: argv => (argv[0] === 'launchctl' ? { code: 0, stdout: 'gui/501/com.agentistics.agentop-server = {\n\tstate = running\n\tpid = 900\n}\n', stderr: '' } : { code: 1, stdout: '', stderr: '' }),
    })
    const facts = await gatherDoctorFacts(d)
    expect(facts).toMatchObject({ lockHolderIsUnit: true, unitHasLaunchdMarker: true })
    expect(diagnose(facts).filter(c => c.status === 'problem')).toEqual([])
  })
  test('macOS: a LaunchAgent that is not loaded and nothing answering → start the service', async () => {
    const { d } = fakeDeps({ files: { [PLIST]: PLIST_NEW }, serverVersion: null })
    const facts = await gatherDoctorFacts(d)
    expect(facts.unitRunning).toBe(false)
    expect(planFixes(diagnose(facts))).toEqual(['start-service'])
  })
  test('macOS: an unexpected launchctl format leaves managed pid unknown', async () => {
    const { d } = fakeDeps({
      files: { [PLIST]: PLIST_NEW },
      run: argv => argv[0] === 'launchctl'
        ? { code: 0, stdout: 'unexpected output\npid = 900\n', stderr: '' }
        : { code: 1, stdout: '', stderr: '' },
    })
    const facts = await gatherDoctorFacts(d)
    expect(facts.unitPid).toBeNull()
    expect(facts.unitRunning).toBeNull()
  })
  test('Linux: systemd is asked, launchctl/xattr never', async () => {
    const { d, calls } = fakeDeps({
      platform: 'linux',
      files: { '/home/u/.config/systemd/user/agentop-server.service': `[Service]\nExecStart=${BIN} server\n` },
      lock: 900,
      run: argv => (argv[0] === 'systemctl' ? { code: 0, stdout: 'MainPID=900\nActiveState=active\n', stderr: '' } : { code: 1, stdout: '', stderr: '' }),
    })
    const facts = await gatherDoctorFacts(d)
    expect(facts).toMatchObject({ manager: 'systemd', unitRunning: true, unitPid: 900, lockHolderIsUnit: true, quarantined: null })
    expect(calls.some(c => c[0] === 'launchctl' || c[0] === 'xattr')).toBe(false)
  })
})

describe('runDoctorFixes — safe repairs only', () => {
  test('quarantine is cleared with xattr; the other steps go to the injected repairs, in order', async () => {
    const { d, calls, repairs } = fakeDeps({ run: argv => (argv[0] === 'xattr' ? { code: 0, stdout: '', stderr: '' } : { code: 1, stdout: '', stderr: '' }) })
    const facts = await gatherDoctorFacts(d)
    const out = await runDoctorFixes(['clear-quarantine', 'remove-stale-lock', 'rewrite-unit', 'reclaim-stray'], facts, d)
    expect(calls).toContainEqual(['xattr', '-d', 'com.apple.quarantine', BIN])
    expect(repairs).toEqual(['unlock', 'rewrite', 'reclaim'])
    expect(out.every(x => x.ok)).toBe(true)
  })
  test('a failing repair is reported (exit 2), and the next one still runs', async () => {
    const { d, repairs } = fakeDeps({})
    d.repairs.rewriteUnit = async () => { throw new Error('read-only fs') }
    const out = await runDoctorFixes(['rewrite-unit', 'start-service'], await gatherDoctorFacts(d), d)
    expect(out.map(x => x.ok)).toEqual([false, true])
    expect(repairs).toEqual(['start'])
    expect(doctorExitCode([], out)).toBe(2)
  })
})
