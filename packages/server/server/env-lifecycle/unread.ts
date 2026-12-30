/**
 * DOCKER.AMBIENTES — a process of this user that the kernel would not show IS USING the folder in question. When it began,
 * or on which boot, says nothing: an old process may `chdir` into a new folder, a new one may open an old folder.
 *
 * On any Linux with systemd some processes can never be read (measured on one machine: `systemd --user`, `(sd-pam)`,
 * `ssh-agent`, the installed agentop service), so the rule has three exceptions, each a POSITIVE fact and nothing else:
 *  1. the user manager itself: the kernel puts it in `user@<uid>.service/init.scope`;
 *  2. the main process of a user service: systemd names that pid, the kernel's cgroup is that unit's, and the unit's
 *     working directory is outside the folder;
 *  3. for a run's own directories only: it is in the scope of ANOTHER run of ours that is isolated, so it cannot see them.
 */
import { realpathSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { processView, type ProcView } from './store'

export interface UnitFacts { mainPid: number; cgroup: string; cwd: string }
export interface Seen {
  /** This user's processes now; null = there is no reading them here. */
  processes(): ProcView | null
  /** What systemd says of these user units; one it does not answer for is absent. */
  units(names: readonly string[]): Map<string, UnitFacts>
}

/** PURE: `systemctl show` of several units, one block each. */
export function parseUnits(text: string): Map<string, UnitFacts> {
  const out = new Map<string, UnitFacts>()
  for (const block of text.split(/\n\s*\n/)) {
    const v = new Map(block.split('\n').map(l => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)] as const))
    const id = v.get('Id'), mainPid = Number(v.get('MainPID'))
    // `!` in front of the directory: systemd ignores a missing one.
    if (id && mainPid > 0) out.set(id, { mainPid, cgroup: v.get('ControlGroup') ?? '', cwd: (v.get('WorkingDirectory') ?? '').replace(/^!/, '') })
  }
  return out
}

export function userUnits(names: readonly string[]): Map<string, UnitFacts> {
  if (!names.length) return new Map()
  const r = spawnSync('systemctl', ['--user', 'show', ...names, '-p', 'Id', '-p', 'MainPID', '-p', 'ControlGroup', '-p', 'WorkingDirectory'], { encoding: 'utf8', timeout: 5000 })
  return r.status === 0 ? parseUnits(r.stdout) : new Map()
}
export const seenNow: Seen = { processes: processView, units: userUnits }

const real = (p: string): string | null => { try { return p.startsWith('/') ? realpathSync(p) : null } catch { return null } }

/**
 * How many processes that could not be read may be using a folder. `inside` says whether a path is in it; `otherRun` (runs
 * only) whether a scope is another isolated run's.
 */
export function mayUse(view: ProcView, inside: (path: string) => boolean, units: Seen['units'], otherRun: (scope: string) => boolean = () => false, uid = process.getuid?.() ?? -1): number {
  const base = `/user.slice/user-${uid}.slice/user@${uid}.service/`
  const at = view.unreadable.map(p => ({ pid: p.pid, cgroup: p.cgroup, unit: p.cgroup?.startsWith(base) ? p.cgroup.slice(p.cgroup.lastIndexOf('/') + 1) : '' }))
  const services = [...new Set(at.map(p => p.unit).filter(u => /^[A-Za-z0-9@:_.\\][A-Za-z0-9@:_.\\-]*\.service$/.test(u)))]
  const facts = services.length ? units(services) : new Map<string, UnitFacts>()
  return at.filter(p => {
    if (p.cgroup === `${base}init.scope`) return false
    const f = facts.get(p.unit), cwd = f ? real(f.cwd) : null
    if (f && f.mainPid === p.pid && f.cgroup === p.cgroup && cwd && !inside(cwd)) return false
    return !(p.unit.endsWith('.scope') && otherRun(p.unit))
  }).length
}
