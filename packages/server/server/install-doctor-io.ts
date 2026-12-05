/**
 * install-doctor-io.ts — the orchestration half of `install-doctor.ts`: read the facts, perform the
 * repairs, through `DoctorDeps` only.
 *
 * Deliberately IMPORT-FREE of anything that can write (the delivery doors lint pins every raw writer
 * and every importer of one): the real machine's deps are built in `cli-doctor.ts` from helpers that
 * already exist (`runAsync`, `claimInstanceLock`, `enableAutostart`, `reclaimStrayServer`,
 * `startServerUnit`, `restartAutostart`). A test stands in launchctl/systemctl, the lock, the port
 * owners and the filesystem and never runs anything against the real machine. None of the repairs
 * deletes the store; the only file ever removed is the data-dir lock, and only when NO process holds it.
 */
import { delimiter, join } from 'node:path'
import type { DoctorFacts, FixId, FixOutcome, ServiceManagerKind } from './install-doctor'

export interface RunResult { code: number; stdout: string; stderr: string }
type Repair = () => Promise<{ ok: boolean; message: string }>

export interface DoctorDeps {
  platform: string
  execPath: string
  binVersion: string
  port: number
  webPort: number
  dataDir: string
  instanceLockPath: string
  uid: string
  pathEnv: string
  /** Service files: the plist (macOS) / the unit (Linux), and the macOS error log. */
  plistPath: string
  launchdLabel: string
  launchdErrLog: string
  unitPath: string
  run(argv: string[]): Promise<RunResult>
  serverVersion(port: number): Promise<string | null>
  lockHolder(file: string): Promise<number | null>
  /** Is this pid an agentop process (its command line says so)? */
  isAgentopPid(pid: number): Promise<boolean>
  /** Strict authorization for stopping the lock holder; listener identification remains informational. */
  isAgentopLockHolder?(pid: number): Promise<boolean>
  parentOf(pid: number): Promise<number | null>
  /** Linux: the pid's cgroup text ('' elsewhere). */
  cgroupOf(pid: number): string
  exists(path: string): boolean
  readText(path: string): string | null
  writable(path: string): boolean
  realpath(path: string): string
  /** The repairs, injected so a test never touches a real service. */
  repairs: {
    /** Remove the data-dir lock file — only if no live process holds it (atomic in the real deps). */
    removeStaleLock: Repair
    rewriteUnit: Repair
    reclaimStray: Repair
    startService(running: boolean): Promise<{ ok: boolean; message: string }>
  }
}

/** PURE: the binary a plist's `/bin/sh -c "<command>"` runs (first word, XML-unescaped), or null. */
export function plistBinary(plist: string): string | null {
  const m = /<string>-c<\/string>\s*<string>([^<]*)<\/string>/.exec(plist)
  if (!m) return null
  const cmd = m[1]!.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').trim()
  return cmd.split(/\s+/)[0] || null
}

/** PURE: the binary a systemd unit's `ExecStart=` runs, or null. */
export function unitBinary(unit: string): string | null {
  const m = /^\s*ExecStart\s*=\s*(\S+)/m.exec(unit)
  return m ? m[1]!.replace(/^[-@:+!]+/, '') : null
}

/** PURE: `launchctl print` → the job's pid, or null. */
export function launchdPrintPid(out: string): number | null {
  const lines = out.trim().split(/\r?\n/)
  if (lines.length < 2 || !/^.+ = \{\s*$/.test(lines[0]!) || lines.at(-1)?.trim() !== '}') return null
  const matches = lines.filter(line => /^\s*pid\s*=/.test(line))
  if (matches.length !== 1) return null
  const n = Number(/^\s*pid\s*=\s*(\d+)\s*$/.exec(matches[0]!)?.[1] ?? '')
  return Number.isInteger(n) && n > 0 ? n : null
}

/** Read every fact `diagnose` needs. Never throws: an unanswerable question becomes a null/false. */
export async function gatherDoctorFacts(d: DoctorDeps): Promise<DoctorFacts> {
  const manager: ServiceManagerKind = d.platform === 'darwin' ? 'launchd' : d.platform === 'linux' ? 'systemd' : 'none'
  const compiled = /(^|\/)agentop(\.exe)?$/.test(d.execPath)

  let unitInstalled = false
  let unitBin: string | null = null
  let marker: boolean | null = null
  let unitRunning: boolean | null = null
  let unitPid: number | null = null
  if (manager === 'launchd') {
    const text = d.readText(d.plistPath)
    unitInstalled = text !== null
    if (text !== null) {
      unitBin = plistBinary(text)
      marker = text.includes('AGENTISTICS_LAUNCHD')
      const r = await d.run(['launchctl', 'print', `gui/${d.uid}/${d.launchdLabel}`])
      unitPid = r.code === 0 ? launchdPrintPid(r.stdout) : null
      unitRunning = r.code === 0 && unitPid !== null ? true : r.code === 0 ? null : false
    }
  } else if (manager === 'systemd') {
    const text = d.readText(d.unitPath)
    unitInstalled = text !== null
    if (text !== null) {
      unitBin = unitBinary(text)
      const r = await d.run(['systemctl', '--user', 'show', 'agentop-server', '-p', 'MainPID', '-p', 'ActiveState'])
      if (r.code === 0) {
        unitRunning = (/ActiveState=(\S+)/.exec(r.stdout)?.[1] ?? '') === 'active'
        unitPid = Number(/MainPID=(\d+)/.exec(r.stdout)?.[1] ?? '') || null
      }
    }
  }

  const serverVersion = await d.serverVersion(d.port).catch(() => null)

  const listener = async (port: number) => {
    const r = await d.run(['lsof', '-ti', `tcp:${port}`, '-sTCP:LISTEN'])
    let pid = Number(r.stdout.split(/\s+/).filter(Boolean)[0]) || null
    if (pid === null && d.platform === 'linux') {
      const ss = await d.run(['ss', '-H', '-ltnp', `sport = :${port}`])
      pid = Number(/pid=(\d+)/.exec(ss.stdout)?.[1]) || null
    }
    return pid === null ? null : { pid, agentop: await d.isAgentopPid(pid) }
  }
  const apiListener = await listener(d.port)
  const webListener = await listener(d.webPort)

  const lockHolder = await d.lockHolder(d.instanceLockPath).catch(() => null)
  const lockHolderAgentop = lockHolder !== null && await (d.isAgentopLockHolder ?? d.isAgentopPid)(lockHolder)
  const lockHolderIsUnit = lockHolder !== null && (
    (unitPid !== null && (lockHolder === unitPid || (await d.parentOf(lockHolder)) === unitPid))
    || /agentop-server\.service/.test(d.cgroupOf(lockHolder))
  )

  const storePresent = d.exists(d.dataDir)
  const prefsText = storePresent ? d.readText(join(d.dataDir, 'preferences.json')) : null
  let preferencesOk = true
  if (prefsText !== null) { try { JSON.parse(prefsText) } catch { preferencesOk = false } }

  let quarantined: boolean | null = null
  if (d.platform === 'darwin' && compiled) {
    quarantined = (await d.run(['xattr', '-p', 'com.apple.quarantine', d.execPath])).code === 0
  }

  const seen = new Set<string>()
  const pathBinaries: string[] = []
  for (const dir of d.pathEnv.split(delimiter).filter(Boolean)) {
    const p = join(dir, 'agentop')
    if (!d.exists(p)) continue
    let real = p
    try { real = d.realpath(p) } catch { /* keep the path */ }
    if (seen.has(real)) continue
    seen.add(real)
    pathBinaries.push(real)
  }

  let errorLogTail: string[] = []
  let errorLogPath: string | null = null
  if (manager === 'launchd' && unitInstalled) {
    errorLogPath = d.launchdErrLog
    errorLogTail = (d.readText(d.launchdErrLog) ?? '').split('\n').slice(-20)
  } else if (manager === 'systemd' && unitInstalled) {
    errorLogPath = 'journalctl --user -u agentop-server'
    const j = await d.run(['journalctl', '--user', '-u', 'agentop-server', '-n', '20', '--no-pager', '-o', 'cat'])
    errorLogTail = j.code === 0 ? j.stdout.split('\n') : []
  }

  return {
    platform: d.platform,
    binVersion: d.binVersion,
    binPath: d.execPath,
    compiled,
    serverVersion,
    port: d.port,
    webPort: d.webPort,
    manager,
    unitInstalled,
    unitBinary: unitBin,
    unitBinaryExists: unitBin !== null && d.exists(unitBin),
    unitHasLaunchdMarker: marker,
    unitRunning,
    unitPid,
    apiListener,
    webListener,
    lockHolder,
    lockHolderAgentop,
    lockHolderIsUnit,
    lockFilePresent: d.exists(d.instanceLockPath),
    storePresent,
    storeWritable: storePresent && d.writable(d.dataDir),
    preferencesOk,
    quarantined,
    pathBinaries,
    errorLogTail: errorLogTail.filter(l => l.trim() !== ''),
    errorLogPath,
  }
}

/** Run the planned repairs in order; each reports what happened. A step's failure does not stop the next. */
export async function runDoctorFixes(plan: readonly FixId[], facts: DoctorFacts, d: DoctorDeps): Promise<FixOutcome[]> {
  const out: FixOutcome[] = []
  for (const fix of plan) {
    try {
      switch (fix) {
        case 'clear-quarantine': {
          const r = await d.run(['xattr', '-d', 'com.apple.quarantine', facts.binPath])
          out.push({ fix, ok: r.code === 0, message: r.code === 0 ? `cleared on ${facts.binPath}` : (r.stderr || `exit ${r.code}`) })
          break
        }
        case 'remove-stale-lock': out.push({ fix, ...(await d.repairs.removeStaleLock()) }); break
        case 'rewrite-unit': out.push({ fix, ...(await d.repairs.rewriteUnit()) }); break
        case 'reclaim-stray': out.push({ fix, ...(await d.repairs.reclaimStray()) }); break
        case 'start-service': out.push({ fix, ...(await d.repairs.startService(facts.unitRunning === true)) }); break
      }
    } catch (err) {
      out.push({ fix, ok: false, message: String((err as Error)?.message ?? err) })
    }
  }
  return out
}
