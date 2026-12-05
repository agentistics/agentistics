/**
 * PURE: who may run THIS data dir's `agentop server` — and what to do with one that runs where it
 * should not.
 *
 * 2026-10-04 (docs/incidents/2026-10-04-server-outside-unit.md): the `agentop-server` systemd user
 * unit was installed and enabled, and the machine still ran an `agentop server` OUTSIDE it for hours.
 * The unit started, found the data dir held, waited its ten minutes and exited 75 (TEMPFAIL) — and
 * stayed failed, so the installed v2.103.1 never ran while the stray kept serving v2.101.2. The
 * stray was not exotic: the control center's Start / Restart (`startBackground`, a `nohup agentop
 * server &`), `agentop server --bg`, and a plain `agentop server` typed in a terminal all spawn a
 * server of their own, whatever is installed. Started from the Ubuntu terminal, such a server is
 * reparented to WSL's interop relay (`/init`) the moment its launcher exits, which is the
 * `parent 1 · /init` shape found on the machine.
 *
 * Two rules, decided here from facts the caller reads:
 *  1. When the unit is installed for the owner's own store, every path that "ensures a server" goes
 *     THROUGH THE UNIT (`systemctl --user start|restart agentop-server`). The one exception is a
 *     manager that cannot be asked at all (no user bus yet — WSL's early boot): then nothing else
 *     can run a server, and the unit takes the data dir back the moment it starts (rule 2).
 *  2. A server running outside the unit is TAKEN BACK — stopped, so the unit can start — only when
 *     it is provably this data dir's own: its argv IS `agentop server`, it is in no agentop unit,
 *     and it is the process holding THIS data dir's lock. Anything less is still only reported.
 */
import { isAgentopServerArgv, managedByAgentopUnit, type ServerProc } from './server-restart-plan.ts'

/** Env switch that keeps a hand-run `agentop server` in the foreground even with the unit installed. */
export const FOREGROUND_ENV = 'AGENTISTICS_SERVER_FOREGROUND'

export interface OwnershipFacts {
  /** `linux` is the only platform with an `agentop-server` systemd unit. */
  platform: string
  /** The `agentop-server` unit file exists. */
  unitInstalled: boolean
  /** The data dir is the account's own `~/.agentistics` (a preview/test HOME never delegates). */
  ownersStore: boolean
  /** This process runs inside an agentop unit (its cgroup, or systemd's INVOCATION_ID). */
  insideUnit: boolean
  /** The person asked for a foreground server here regardless (`FOREGROUND_ENV=1`). */
  foregroundForced: boolean
}

/** Does the service manager own this data dir's server? The one question every launcher asks. */
export function serviceOwnsServer(f: Omit<OwnershipFacts, 'insideUnit' | 'foregroundForced'>): boolean {
  return (f.platform === 'linux' || f.platform === 'darwin') && f.unitInstalled && f.ownersStore
}

export type StartRoute =
  /** Run the server in this process (we ARE the unit, or no unit owns this data dir). */
  | { kind: 'run' }
  /** Start the unit instead and exit: a second, unsupervised copy is what this module prevents. */
  | { kind: 'delegate' }

/** What a hand-run `agentop server` (or a launcher about to spawn one) should do. */
export function planServerStart(f: OwnershipFacts): StartRoute {
  if (f.insideUnit || f.foregroundForced) return { kind: 'run' }
  return serviceOwnsServer(f) ? { kind: 'delegate' } : { kind: 'run' }
}

/** Is this process inside one of agentop's own units? `INVOCATION_ID` is systemd's own marker. */
export function isInsideUnit(cgroup: string, invocationId: string | undefined, launchdMarker = false): boolean {
  return managedByAgentopUnit(cgroup) || (invocationId !== undefined && invocationId !== '') || launchdMarker
}

/**
 * Was THIS process started by a service manager (systemd's `INVOCATION_ID`, or the
 * `AGENTISTICS_LAUNCHD=1` our LaunchAgent plist sets)? Such a server takes a provable stray's data
 * dir back and waits (bounded) for the lock instead of exiting at once.
 *
 * 2026-11-30 (macOS, "não sobe nem atualiza"): `cli.ts` gated both on `INVOCATION_ID` alone, so the
 * LaunchAgent's server found a stray holding the lock, exited 75 at once, and `KeepAlive` relaunched
 * it forever — while the stray went on serving the old version through every upgrade.
 */
export function startedByServiceManager(env: Record<string, string | undefined>): boolean {
  return (env.INVOCATION_ID !== undefined && env.INVOCATION_ID !== '') || env.AGENTISTICS_LAUNCHD === '1'
}

/**
 * PURE: ps text alone cannot establish argv boundaries. Only an independently confirmed full
 * executable path plus the exact bare server command can establish the two accepted arguments.
 */
export function argvFromPsCommand(command: string, executable?: string): string[] {
  // Text alone has lost argv boundaries and is NEVER evidence for signalling.
  return executable && command.trim() === `${executable} server` ? [executable, 'server'] : []
}

export type ReclaimPlan =
  | { kind: 'reclaim'; pid: number }
  /** Nothing to take back: nobody holds the data dir, or the holder is the unit's own server. */
  | { kind: 'none' }
  /** Somebody holds it and cannot be PROVEN ours — report, never kill. `reason` is a code. */
  | { kind: 'unproven'; pid: number; reason: 'not-agentop-server' | 'unreadable' | 'is-self' | 'manager-unknown' }

/**
 * What the platform's service manager says about its OWN server job, as a closed fact.
 * `not-asked`: no manager answers by pid here (Linux decides by cgroup). `unknown`: the manager was
 * asked and its answer could not be read — launchd may be running the holder itself, so nothing is
 * signalled (QA r3, 2026-12-01: a `null` pid used to read as "nothing managed").
 */
export type ManagedJobFact =
  | { kind: 'not-asked' }
  | { kind: 'not-running' }
  | { kind: 'pid'; pid: number }
  | { kind: 'unknown' }

/**
 * Should the holder of THIS data dir's lock be stopped so the unit can serve?
 * `holder` is the lock's live holder (`probeInstanceLock`), `proc` what `/proc` says about it.
 */
export function planStrayReclaim(o: {
  holder: number | null
  proc: ServerProc | null
  selfPid: number
  /**
   * What the service manager itself reports for its job (macOS: `launchctl print` of the
   * LaunchAgent). There is no cgroup on macOS, so this is how the unit's OWN server is told apart
   * from a stray there. Absent = `not-asked` (Linux decides by cgroup); `unknown` NEVER reclaims.
   */
  managed?: ManagedJobFact
}): ReclaimPlan {
  if (o.holder === null) return { kind: 'none' }
  const managed = o.managed ?? { kind: 'not-asked' }
  if (managed.kind === 'pid' && o.holder === managed.pid) return { kind: 'none' }
  if (managed.kind === 'unknown') return { kind: 'unproven', pid: o.holder, reason: 'manager-unknown' }
  if (o.holder === o.selfPid) return { kind: 'unproven', pid: o.holder, reason: 'is-self' }
  if (!o.proc || o.proc.pid !== o.holder) return { kind: 'unproven', pid: o.holder, reason: 'unreadable' }
  if (managedByAgentopUnit(o.proc.cgroup)) return { kind: 'none' }
  if (!isAgentopServerArgv(o.proc.argv)) return { kind: 'unproven', pid: o.holder, reason: 'not-agentop-server' }
  return { kind: 'reclaim', pid: o.holder }
}

/** The service manager that owns `agentop-server` on a platform, or null where there is none. */
export type ServerManager = 'systemd' | 'launchd'

export function serverManagerFor(platform: string): ServerManager | null {
  if (platform === 'linux') return 'systemd'
  if (platform === 'darwin') return 'launchd'
  return null
}

/** One command of a start/stop. `mustSucceed: false` = a step whose failure is expected and harmless. */
export interface UnitStep { argv: string[]; mustSucceed: boolean }

export interface UnitCommands {
  manager: ServerManager
  start: UnitStep[]
  stop: UnitStep[]
  /** Where the service writes its log, in the words the user can paste. */
  logsHint: string
}

/**
 * PURE: the commands that start / stop THIS machine's `agentop-server` through its service manager.
 *
 * macOS has no `systemctl` — sending it there is what made "Start (background)" fail with
 * `Executable not found in $PATH: "systemctl"` (2026-11-29). There the server is the LaunchAgent
 * named by autostart's `launchdAgentOf`: `bootstrap` loads it (it fails harmlessly when it is already
 * loaded, so that step may fail), `kickstart` runs it, and `bootout` is the only stop that holds —
 * the plist has `KeepAlive`, so signalling the process is answered by launchd relaunching it. A
 * bootout only unloads it for this login; the plist stays and loads again at the next one.
 * `null` = no service manager here: the caller runs the server detached instead.
 */
export function serverUnitCommands(
  platform: string,
  o: { unit: string; uid: string; label: string; plist: string; logFile: string },
): UnitCommands | null {
  const manager = serverManagerFor(platform)
  if (manager === 'systemd') {
    return {
      manager,
      start: [
        { argv: ['systemctl', '--user', 'reset-failed', o.unit], mustSucceed: false },
        { argv: ['systemctl', '--user', 'start', o.unit], mustSucceed: true },
      ],
      stop: [{ argv: ['systemctl', '--user', 'stop', o.unit], mustSucceed: true }],
      logsHint: `journalctl --user -u ${o.unit} -f`,
    }
  }
  if (manager === 'launchd') {
    const label = o.label
    return {
      manager,
      start: [
        { argv: ['launchctl', 'bootstrap', `gui/${o.uid}`, o.plist], mustSucceed: false },
        { argv: ['launchctl', 'kickstart', `gui/${o.uid}/${label}`], mustSucceed: true },
      ],
      stop: [{ argv: ['launchctl', 'bootout', `gui/${o.uid}/${label}`], mustSucceed: false }],
      logsHint: `tail -f ${o.logFile}`,
    }
  }
  return null
}
