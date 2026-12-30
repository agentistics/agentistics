import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { createConnection, isIP } from 'node:net'
import { homedir, networkInterfaces, userInfo } from 'node:os'
import { hostWhich } from './host-which'

/**
 * RUN.ISOLAMENTO-REDE: a REAL network block for everything a throwaway run starts, not only the agentop CLI.
 *
 * The run's command lives in its own user + network namespace, so 127.0.0.1 / [::1] inside it is the run's OWN (empty)
 * loopback: the real agentistics on :47291/:47292 simply is not there for ANY program (curl, Bun.connect, node:http).
 * The outside world (bun install, git fetch, DNS) is reached through slirp4netns, started by the launcher:
 *   - `--disable-host-loopback` refuses 10.0.2.2 (slirp's alias for the host's 127.0.0.1);
 *   - but the real server binds 0.0.0.0, and ANY host address (LAN, tailscale, docker bridges, the default gateway) or any
 *     local proxy (`tailscale serve :8443 -> 127.0.0.1:47292`, socat, a Windows portproxy) would still reach it through the NAT.
 *     So the firewall blocks by DESTINATION: new connections to EVERY address of the host itself are rejected (tcp reset /
 *     icmp unreachable, udp/53 left open for DNS), whatever the port, plus tcp to 47291/47292 anywhere as a second layer.
 *     The rules are installed while the
 *     process still holds the namespace's root capabilities and the command then runs in a NESTED user namespace mapped to
 *     the real uid, which has no capability over the outer namespace's firewall: the command cannot remove the rule.
 *   - `--serve` keeps working: the server binds inside the namespace and the launcher forwards ONLY the run's own
 *     api/web ports to the host's 127.0.0.1 (`add_hostfwd`), never 47291/47292.
 * Ownership: the outer namespace maps the real uid to root, the nested one maps it back, so files written by the run are
 * owned by the real user on the host and `id` inside says the real uid.
 * Where it cannot work (macOS, a container without user namespaces, a missing binary) the run falls back to the old
 * behaviour (the CLI guard only) and says so in ONE line; `--no-netns` asks for that on purpose.
 */

export const NETNS_BLOCKED_PORTS: readonly number[] = [47291, 47292]
/** slirp4netns' guest address; the in-namespace server listens on 0.0.0.0, so the host forward targets it. */
export const SLIRP_GUEST_ADDR = '10.0.2.100'
const NEEDED_BINARIES = ['unshare', 'setpriv', 'slirp4netns', 'nft', 'ip', 'sh'] as const

export type NetnsInputs = {
  noNetns: boolean
  platform: NodeJS.Platform
  /** Which of NEEDED_BINARIES the host has. */
  binaries: Readonly<Record<string, boolean>>
  /** Did a probe (a namespace in which `nft add table` works) succeed? null = not probed. */
  usernsWorks: boolean | null
}
export type NetnsDecision = { mode: 'netns' } | { mode: 'none'; reason: string; deliberate: boolean }

/** PURE. Isolate when it can work here; otherwise name the one reason it cannot. */
export function decideNetns(i: NetnsInputs): NetnsDecision {
  if (i.noNetns) return { mode: 'none', reason: '--no-netns was given', deliberate: true }
  if (i.platform !== 'linux') return { mode: 'none', reason: `network namespaces are Linux-only (this is ${i.platform})`, deliberate: false }
  const missing = NEEDED_BINARIES.filter(b => !i.binaries[b])
  if (missing.length) return { mode: 'none', reason: `${missing.join(', ')} not found`, deliberate: false }
  if (i.usernsWorks !== true) return { mode: 'none', reason: 'unprivileged user namespaces are not available here', deliberate: false }
  return { mode: 'netns' }
}

/** The one line a run prints when the network is NOT isolated (also when `--no-netns` asked for that); null when it is isolated. */
export function netnsNotice(d: NetnsDecision): string | null {
  if (d.mode === 'netns') return null
  return `agentop run: network NOT isolated (${d.reason}); only the agentop CLI refuses the real server on :${NETNS_BLOCKED_PORTS.join('/:')}, other programs in this run can still reach it. Persistence is NOT prevented either: the real home (~/.claude/skills, ~/.local/bin, ~/.bashrc, ...) stays writable by absolute path. The owner's files are NOT hidden either (~/.ssh, ~/.aws, ~/.claude, the agentistics store and /tmp stay readable); only the environment allowlist still applies.`
}

export type NetnsHardening = {
  /** Directories made read-only (a bind of themselves): the real store must not be writable from inside. */
  readOnly?: readonly string[]
  /** Socket files covered by /dev/null (connect then fails): container engines, agents. */
  blind?: readonly string[]
  /** Environment variables removed before the command runs (they point at the user bus / agents that are hidden). */
  unsetEnv?: readonly string[]
  /**
   * /run is replaced by an EMPTY tmpfs (N1/N2): every socket the host keeps there (docker, containerd, dbus, WSL interop, the user
   * runtime dir) is gone, and one RECREATED later by its owner cannot come back because the path does not exist in this mount
   * namespace. Only the entries listed in `keepUnderRun` are bound back (resolver state).
   */
  freshRun?: boolean
  keepUnderRun?: readonly string[]
  /**
   * R2 OWNER CONTAINMENT (maestro spec 2026-11-30-local-artifacts §3.2): every root here (the person's home, /tmp, the Windows profiles
   * under /mnt/<drive>/Users) is replaced by an EMPTY tmpfs, and only the listed binds come back: the run's own home and tmp, the
   * worktree (read-write), its common git dir and node_modules farms (read-only), the toolchains and `--ro-bind` paths (read-only).
   * Nothing else of the person's files exists inside the run: not ~/.ssh, ~/.aws, ~/.claude, ~/.agentistics, ~/.config.
   */
  contain?: readonly HiddenRoot[]
  /** `--ro-bind`: host paths bound read-only at the same path. `submounts` are remounted read-only too (a bind remount is not recursive). */
  roBinds?: readonly RoBind[]
  /** `--pass-fd`: descriptors meant for the command only: closed around every setup helper and dropped by the waiting shell. */
  passFds?: readonly number[]
  /** `--artifact`: the export appears at /art/work (in a rebuilt root) and the command starts in /art/work/<workdir>. */
  artifact?: ArtifactMounts
}
/** `id` = `<st_dev>:<st_ino>` of the path when it was CHECKED: the mount is refused unless the object mounted is that very one (D·R1.1 TOCTOU). */
export type RoBind = { path: string; submounts: readonly string[]; id?: string }
/** `stage` and `root` are two empty directories the launcher made (and removes with the run); `exportId` pins the checked export. */
export type ArtifactMounts = { exportDir: string; workdir: string; stage: string; root: string; exportId?: string }
/** One path brought back into a hidden root (same path inside), read-write or read-only. */
export type ContainBind = { path: string; mode: 'rw' | 'ro'; kind: 'dir' | 'file'; id?: string; submounts?: readonly string[] }
/** A directory replaced by an empty tmpfs, and the binds that come back into it. */
export type HiddenRoot = { root: string; binds: readonly ContainBind[] }

/**
 * The descriptor the setup reports on, written ONLY by the setup and closed before the command exists (D·R1.1 M1): `ok` when the
 * command is about to start, `refused` when the setup failed. The command cannot forge it (it never holds the descriptor), so a
 * command's own `exit 75` and a `refused` line it prints are never taken for the runner's refusal.
 */
export const SETUP_STATUS_FD = 3

/** IO. `<st_dev>:<st_ino>` (what `stat -c %d:%i` prints), or undefined when the path is gone. */
export function pathId(p: string): string | undefined {
  try { const s = statSync(p, { bigint: true }); return `${s.dev}:${s.ino}` } catch { return undefined }
}
/** PURE. The shell test that the object now at `p` is the one checked (`id`); always true without an id. */
const idCheck = (p: string, id: string | undefined): string[] => id && /^\d+:\d+$/.test(id) ? [`[ "$(stat -c %d:%i -- ${shq(p)})" = '${id}' ]`] : []

const under = (p: string, dir: string): boolean => p === dir || p.startsWith(dir.endsWith('/') ? dir : dir + '/')

/**
 * PURE. Which roots to hide and which binds come back into each. A bind belongs to the DEEPEST root it is inside. A root nested in
 * another is kept only when one of the outer root's binds brings it back (otherwise the outer tmpfs already hides it, and its binds
 * belong to the outer root). A bind that IS a root is dropped (it would undo the hide); so is a bind under no root. A bind that
 * CONTAINS a deeper root keeps that root, which is hidden again right after (roots go shallowest first).
 */
export function planContainment(roots: readonly string[], binds: readonly ContainBind[]): HiddenRoot[] {
  const rs = [...new Set(roots.filter(r => r.startsWith('/') && r !== '/'))].sort((a, b) => a.length - b.length)
  const ok = binds.filter(b => b.path.startsWith('/') && b.path !== '/' && !b.path.split('/').includes('..') && !rs.includes(b.path))
  const kept: string[] = []
  for (const r of rs) {
    const outer = kept.filter(k => under(r, k)).at(-1)
    if (!outer || ok.some(b => under(r, b.path) && !under(b.path, r) && under(b.path, outer))) kept.push(r)
  }
  return kept.map(root => ({
    root,
    binds: ok.filter(b => under(b.path, root) && kept.filter(k => under(b.path, k)).at(-1) === root)
      .filter((b, i, all) => all.findIndex(o => o.path === b.path) === i)
      .sort((a, b) => a.path.length - b.path.length || (a.mode === b.mode ? 0 : a.mode === 'rw' ? -1 : 1)),
  }))
}

/**
 * PURE. The mount steps of `contain`. Each root is parked (rbind) in a private stash under the run's own fresh /run, covered by an
 * empty tmpfs, the binds are mounted back from the stash (each checked against its recorded id), and the stash goes. Must run after
 * /run was replaced (the stash lives there) and before the per-directory hides.
 */
export function containSteps(roots: readonly HiddenRoot[]): string[] {
  const steps: string[] = []
  roots.forEach((h, i) => {
    const s = `/run/.agr-stash-${i}`
    steps.push(`mkdir -p ${s}`, `mount --rbind ${shq(h.root)} ${s}`, `mount -t tmpfs -o mode=0755 tmpfs ${shq(h.root)}`)
    for (const b of h.binds) {
      const p = shq(b.path), src = `${s}${shq(b.path.slice(h.root.length))}`
      steps.push(b.kind === 'dir' ? `mkdir -p ${p}` : `mkdir -p ${shq(b.path.replace(/\/[^/]+$/, '') || '/')} && { [ -e ${p} ] || : > ${p}; }`)
      steps.push(`mount --rbind ${src} ${p}`, ...idCheck(b.path, b.id))
      if (b.mode === 'ro') steps.push(...[b.path, ...(b.submounts ?? [])].map(q => `mount -o remount,bind,ro ${shq(q)}`))
    }
    steps.push(`umount -l ${s}`, `rmdir ${s}`)
  })
  return steps
}
/** The descriptor numbers `--pass-fd` accepts (single digits: a POSIX shell can only redirect 0-9). */
export const PASS_FD_MIN = 4
export const PASS_FD_MAX = 9
/** Where an artefact's export is bound inside the run (the contract with the engine). */
export const ARTIFACT_WORK = '/art/work'

/** IO. Mount points below `dir` (for the per-submount read-only remount). `table` is a seam. */
export function submountsUnder(dir: string, table: string = readFileOr('/proc/self/mounts')): string[] {
  const unescape = (s: string): string => s.replace(/\\([0-7]{3})/g, (_, o: string) => String.fromCharCode(parseInt(o, 8)))
  const prefix = dir.endsWith('/') ? dir : dir + '/'
  return [...new Set(table.split('\n').map(l => unescape(l.split(' ')[1] ?? '')).filter(t => t.startsWith(prefix)))]
}

/** PURE. The read-only binds of `--ro-bind`. */
export function roBindSteps(binds: readonly RoBind[]): string[] {
  return binds.flatMap(b => [`mount --rbind ${shq(b.path)} ${shq(b.path)}`, ...idCheck(b.path, b.id), ...[b.path, ...b.submounts].map(p => `mount -o remount,bind,ro ${shq(p)}`)])
}

/**
 * PURE. /art/work cannot be created in the real `/` (not ours), so the run gets a new root: an empty tmpfs holding every top-level
 * entry of the old one (bound, or the same symlink) plus /art/work, then `pivot_root` into it and the new `/` is made read-only.
 * The export is parked at `stage` first because the hide steps (the runtime dir it lives in) run in between.
 */
export function artifactRootSteps(a: ArtifactMounts): string[] {
  const r = shq(a.root), s = shq(a.stage)
  return [
    `mount -t tmpfs -o mode=0755 tmpfs ${r}`,
    `mkdir -p ${r}${ARTIFACT_WORK} ${r}/.oldroot`,
    `mount --bind ${s} ${r}${ARTIFACT_WORK}`,
    `umount ${s}`,
    `for e in /* /.[!.]*; do n=\${e#/}; { [ -e "$e" ] || [ -L "$e" ]; } || continue; case "$n" in art|.oldroot) continue;; esac; `
      + `if [ -L "$e" ]; then ln -s "$(readlink "$e")" ${r}/"$n" || exit 1; `
      + `elif [ -d "$e" ]; then mkdir -p ${r}/"$n" && mount --rbind "$e" ${r}/"$n" || exit 1; `
      + `else : > ${r}/"$n" && { mount --bind "$e" ${r}/"$n" 2>/dev/null || true; }; fi; done`,
    // the recursive binds copied the new root into itself (it sits under one of them): drop that copy
    `{ umount -l ${r}${r} 2>/dev/null || true; }`,
    `pivot_root ${r} ${r}/.oldroot`,
    'cd /',
    'umount -l /.oldroot',
    'rmdir /.oldroot',
    'mount -o remount,bind,ro /',
  ]
}

/** PURE. Is `p` the home itself, inside it, or outside it (a lookalike prefix and a `..` are outside). */
export function homeScope(home: string, p: string): 'inside' | 'home' | 'outside' {
  if (p === home) return 'home'
  return p.startsWith(home.endsWith('/') ? home : home + '/') && !p.split('/').includes('..') ? 'inside' : 'outside'
}

/**
 * Ranges rejected as a WHOLE (not a snapshot of the addresses that exist at launch): a docker bridge, a VPN or a compose network
 * created AFTER the launch lands in one of these, and a forwarder bound there would reach the real server through the NAT.
 */
export const BLOCKED_V4_RANGES: readonly string[] = ['0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '169.254.0.0/16', '172.16.0.0/12', '192.0.0.0/24', '192.168.0.0/16', '198.18.0.0/15', '224.0.0.0/4', '240.0.0.0/4']
export const BLOCKED_V6_RANGES: readonly string[] = ['fc00::/7', 'fe80::/10', 'ff00::/8']

const v4ToInt = (a: string): number => a.split('.').reduce((n, o) => n * 256 + Number(o), 0)
function v6ToBig(a: string): bigint {
  const [head, tail = ''] = a.split('::')
  const h = head ? head.split(':') : []
  const t = tail ? tail.split(':') : []
  const parts = a.includes('::') ? [...h, ...Array(8 - h.length - t.length).fill('0'), ...t] : h
  return parts.reduce((n, p) => (n << 16n) + BigInt(parseInt(p || '0', 16)), 0n)
}
/** PURE. Is `addr` inside one of the CIDR `ranges` (same family)? */
export function inRanges(addr: string, ranges: readonly string[]): boolean {
  const fam = isIP(addr)
  for (const r of ranges) {
    const [base, bitsText] = r.split('/') as [string, string]
    if (isIP(base) !== fam) continue
    const bits = Number(bitsText)
    if (fam === 4) { const sh = 32 - bits; if (v4ToInt(addr) >>> sh === v4ToInt(base) >>> sh) return true }
    else if (fam === 6) { const sh = BigInt(128 - bits); if (v6ToBig(addr) >> sh === v6ToBig(base) >> sh) return true }
  }
  return false
}

/**
 * PURE. The script run as the namespace's root: wait for slirp's tap0, bring lo up, install the firewall, then drop into a
 * nested user namespace mapped to the real uid and exec the command. No tap0 within ~10 s (slirp failed) is not fatal: the
 * run keeps its own loopback, which is the part that protects the real server.
 */
export function netnsInnerScript(uid: number, gid: number, ports: readonly number[] = NETNS_BLOCKED_PORTS, hostAddrs: readonly string[] = [], hide: readonly string[] = [], hardening: NetnsHardening = {}): string {
  const set = ports.join(', ')
  // Whole private / link-local ranges first; an enumerated host address only when no range already covers it (nft refuses overlapping intervals).
  const v4 = [...BLOCKED_V4_RANGES, ...new Set(hostAddrs.filter(a => isIP(a) === 4 && !inRanges(a, BLOCKED_V4_RANGES)))]
  const v6 = [...BLOCKED_V6_RANGES, ...new Set(hostAddrs.filter(a => isIP(a) === 6 && !inRanges(a, BLOCKED_V6_RANGES)))]
  const steps = ['nft add table inet agrun', `nft add chain inet agrun out '{ type filter hook output priority 0 ; policy accept ; }'`,
    // the run's own slirp address (its --serve server answering itself) is not "the host"
    `nft add rule inet agrun out ip daddr ${SLIRP_GUEST_ADDR} accept`]
  for (const [fam, list] of [['ip', v4], ['ip6', v6]] as const) {
    const l = `{ ${list.join(', ')} }`
    steps.push(`nft add rule inet agrun out ${fam} daddr '${l}' ct state new meta l4proto tcp reject with tcp reset`)
    steps.push(`nft add rule inet agrun out ${fam} daddr '${l}' ct state new meta l4proto udp udp dport != 53 reject`)
    steps.push(`nft add rule inet agrun out ${fam} daddr '${l}' ct state new meta l4proto != '{ tcp, udp }' drop`)
  }
  steps.push(`nft add rule inet agrun out tcp dport '{ ${set} }' reject with tcp reset`)
  // the run's own /proc (its pid namespace): the outer shell is not the namespace's init, so it is mounted here (was unshare --mount-proc)
  steps.push('mount -t proc -o nosuid,nodev,noexec proc /proc')
  const contain = hardening.contain ?? []
  // Under a hidden root a per-path mount has nothing to land on (the tmpfs is empty) and nothing to protect: dropped.
  const hiddenByRoot = (p: string): boolean => contain.some(h => under(p, h.root))
  // The real store read-only (a non-recursive bind would otherwise cover the tmpfs mounted below it).
  for (const d of (hardening.readOnly ?? []).filter(d => !hiddenByRoot(d))) steps.push(`mount --bind ${shq(d)} ${shq(d)}`, `mount -o remount,bind,ro ${shq(d)}`)
  // Before the hide steps on purpose: a bind of something under a hidden directory is covered again, never re-exposed.
  steps.push(...roBindSteps((hardening.roBinds ?? []).filter(b => !hiddenByRoot(b.path))))
  const art = hardening.artifact
  if (art) steps.push(`mount --bind ${shq(art.exportDir)} ${shq(art.stage)}`, ...idCheck(art.stage, art.exportId))
  if (hardening.freshRun) {
    steps.push('T=$(mktemp -d /tmp/agr-oldrun.XXXXXX)', 'mount --rbind /run "$T"', 'mount -t tmpfs -o mode=0755 tmpfs /run')
    for (const k of hardening.keepUnderRun ?? []) if (/^\/run\/[\w./-]+$/.test(k) && !k.includes('..')) steps.push(`mkdir -p ${shq(k)}`, `mount --rbind "$T"${shq(k.slice(4))} ${shq(k)}`)
    steps.push('umount -l "$T"', 'rmdir "$T"')
  } else if (contain.length) steps.push('mount -t tmpfs -o mode=0755 tmpfs /run') // the stashes need a private place
  steps.push(...containSteps(contain))
  // a hidden dir under /run was just emptied away with the rest of /run: recreate its mount point first
  for (const d of hide.filter(d => !hiddenByRoot(d))) steps.push(...((hardening.freshRun || contain.length) && d.startsWith('/run/') ? [`mkdir -p ${shq(d)}`] : []), `mount -t tmpfs -o mode=0700 tmpfs ${shq(d)}`)
  for (const f of (hardening.blind ?? []).filter(f => !hiddenByRoot(f))) steps.push(`mount --bind /dev/null ${shq(f)}`)
  if (art) steps.push(...artifactRootSteps(art))
  const unset = (hardening.unsetEnv ?? []).filter(n => /^[A-Za-z_][A-Za-z0-9_]*$/.test(n))
  const fds = (hardening.passFds ?? []).filter(n => Number.isInteger(n) && n >= PASS_FD_MIN && n <= PASS_FD_MAX)
  // The numbers between the passed ones hold the launcher's /dev/null fillers: closed for the command too.
  const gaps = fds.length ? Array.from({ length: Math.max(...fds) - PASS_FD_MIN + 1 }, (_, i) => PASS_FD_MIN + i).filter(n => !fds.includes(n)) : []
  const close = (list: readonly number[]): string => list.map(n => `${n}<&-`).join(' ')
  // The setup reports on SETUP_STATUS_FD, which only it holds: `refused` on failure, `ok` right before the command starts (D·R1.1 M1).
  const status = (word: 'ok' | 'refused'): string => `{ echo ${word} >&${SETUP_STATUS_FD}; } 2>/dev/null`
  // An artefact run that cannot be set up refuses with 75; the launcher says the refusal as the LAST stderr line.
  const fail = (why: string): string => `{ echo "agentop run: ${why}; refusing to start" >&2; ${status('refused')}; exit ${art ? 75 : 126}; }`
  const setup = [
    'while ! ip link show tap0 >/dev/null 2>&1 && [ "$i" -lt 200 ]; do i=$((i+1)); sleep 0.05; done',
    'ip link set lo up',
    `${steps.join(' && ')} || ${fail(contain.length ? 'could not install the network firewall or hide the owner\'s files' : 'could not install the network firewall')}`,
    art ? `cd -- ${shq(art.workdir === '.' ? ARTIFACT_WORK : `${ARTIFACT_WORK}/${art.workdir}`)} || ${fail('could not enter the artefact working directory')}`
      : `cd -- "$d" || ${fail('could not re-enter the working directory')}`,
    ...(art ? ['unset OLDPWD'] : []),
    ...(unset.length ? [`unset ${unset.join(' ')}`] : []),
    status('ok'),
  ]
  return [
    'i=0',
    'p=',  // a TERM during the setup (before the command exists) must end the run
    // the working directory pins the mounts it was entered through: re-enter it after the mounts below, or a relative path (../../.claude) walks AROUND them
    'd=$PWD',
    'trap \'if [ -n "$p" ]; then kill -TERM "$p" 2>/dev/null; else exit 143; fi\' TERM INT HUP',
    // passed descriptors are closed around every setup helper and restored for the command
    ...(fds.length ? ['{', ...setup, `} ${close(fds)}`] : setup),
    // replaces SETUP_STATUS_FD: from here on nothing in the run holds the status channel
    `exec ${SETUP_STATUS_FD}<&0`,
    `env --default-signal=INT,TERM,QUIT,HUP unshare --user --map-user=${uid} --map-group=${gid} -- "$@" <&3 3<&-${gaps.length ? ` ${close(gaps)}` : ''} &`,
    'p=$!',
    // the waiting shell must not hold the command's descriptors (a socket or pipe would never be seen closed)
    ...(fds.length ? [`exec ${close(fds)}`] : []),
    'wait "$p"; rc=$?',
    'while kill -0 "$p" 2>/dev/null; do wait "$p"; rc=$?; done',
    'exit "$rc"',
  ].join('\n')
}
export const NETNS_MARKER = 'agr-netns'
/** slirp's alias for the host's loopback; also its default gateway. */
export const SLIRP_GATEWAY = '10.0.2.2'

const shq = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`

/**
 * IO. Every address the host itself answers on (all interfaces, v4 and v6, link-local included) plus its default gateways
 * (the Windows side of WSL can proxy to the real server too). `10.0.2.2` is added by the script itself.
 */
export function hostAddresses(): string[] {
  const out = new Set<string>()
  for (const list of Object.values(networkInterfaces())) for (const i of list ?? []) { const a = i.address.split('%')[0]!; if (isIP(a)) out.add(a) }
  for (const args of [['route', 'show', 'default'], ['-6', 'route', 'show', 'default']]) {
    try {
      const text = spawnSync('ip', args, { encoding: 'utf8', timeout: 3000 }).stdout ?? ''
      for (const m of text.matchAll(/\bvia\s+(\S+)/g)) if (isIP(m[1]!)) out.add(m[1]!)
    } catch {}
  }
  out.delete('127.0.0.1'); out.delete('::1') // inside the namespace the loopback is the run's own
  return [...out]
}

/** Directories of the REAL data dir (and the real tmux dir) the run must not see: unix sockets of the real server. */
export function hiddenDirs(realDataDir: string, uid: number): string[] {
  return [join(realDataDir, 'run'), join(realDataDir, 'structured'), `/tmp/tmux-${uid}`].filter(d => { try { return statSync(d).isDirectory() } catch { return false } })
}

/** The hidden-directory list for the user's runtime dir: the whole `/run/user/<uid>` (user D-Bus, systemd manager, cc-socks, gpg) is replaced by an empty tmpfs. */
export function runtimeDirOf(uid: number, env: Record<string, string | undefined> = process.env): string | null {
  const d = env.XDG_RUNTIME_DIR || `/run/user/${uid}`
  try { return statSync(d).isDirectory() ? d : null } catch { return null }
}

/** Socket paths that are only ever a way OUT of the run: container engines (root on the host), the system bus, agents. */
export function socketCandidates(uid: number, home: string, dataDir: string, env: Record<string, string | undefined> = process.env): string[] {
  const out = ['/run/docker.sock', '/var/run/docker.sock', '/run/containerd/containerd.sock', '/run/podman/podman.sock', '/run/crio/crio.sock', '/run/dbus/system_bus_socket', '/run/systemd/private']
  const ls = (d: string): string[] => { try { return readdirSync(d).map(n => join(d, n)) } catch { return [] } }
  if (env.SSH_AUTH_SOCK) out.push(env.SSH_AUTH_SOCK)
  for (const d of ls('/tmp').filter(n => /\/ssh-[^/]+$/.test(n))) out.push(...ls(d).filter(n => /\/agent\./.test(n)))
  out.push(...ls(join(home, '.gnupg')).filter(n => /\/S\./.test(n)), ...ls(join(home, '.ssh', 'agent')))
  // any unix socket the real store keeps one or two levels down (the server's own, an agent's)
  for (const a of ls(dataDir)) { if (a.endsWith('.sock')) out.push(a); else for (const b of ls(a)) if (b.endsWith('.sock')) out.push(b) }
  // not under the tmpfs'd runtime dir (already empty there)
  const rt = runtimeDirOf(uid, env)
  return out.filter(f => { try { return statSync(f).isSocket() && !(rt && (f === rt || f.startsWith(rt + '/'))) } catch { return false } })
}

/**
 * Directories that hold (or will hold) agent / X / WSL-interop sockets. Hidden as DIRECTORIES under an empty tmpfs, never file by file:
 * a socket its owner recreates (an ssh-agent or gpg-agent restart) lands in a path that still resolves to the empty tmpfs.
 * `/tmp/tmux-<uid>` is created when absent so a tmux server started later lives in a directory the run cannot see.
 */
export function socketDirs(uid: number, home: string, tmpRoot = '/tmp', mntRoot = '/mnt'): string[] {
  const ls = (d: string): string[] => { try { return readdirSync(d).map(n => join(d, n)) } catch { return [] } }
  const isDir = (d: string): boolean => { try { return statSync(d).isDirectory() } catch { return false } }
  const out = [...ls(tmpRoot).filter(n => /\/ssh-[^/]+$/.test(n)), join(tmpRoot, '.X11-unix'), join(tmpRoot, '.ICE-unix'), join(home, '.gnupg'), join(home, '.ssh', 'agent')]
  // Windows drives mounted by WSL: the interop executables (cmd.exe, curl.exe, wsl.exe) live under <drive>/Windows
  for (const d of ls(mntRoot)) out.push(join(d, 'Windows'))
  return out.filter(isDir)
}

/** Keeps resolver state visible after /run is replaced (a systemd-resolved stub, resolvconf). */
export const RUN_KEEP: readonly string[] = ['/run/systemd/resolve', '/run/resolvconf']

/**
 * IO. Every `node_modules` directory at or under `root` (bounded depth, never descending into one, `.git` skipped). They are the
 * hardlink farm of the bun cache: the same inode is named in the cache and in other worktrees, so a path-based read-only mount of
 * the OTHER names does not protect it. Returned as real paths.
 */
export function nodeModulesDirs(root: string, maxDepth = 4): string[] {
  const out: string[] = []
  const walk = (dir: string, depth: number): void => {
    let names: string[]
    try { names = readdirSync(dir) } catch { return }
    for (const n of names) {
      if (n === '.git') continue
      const p = join(dir, n)
      let st: ReturnType<typeof statSync>
      try { st = lstatSync(p) } catch { continue }
      if (!st.isDirectory()) continue
      if (n === 'node_modules') { out.push(p); continue }
      if (depth < maxDepth) walk(p, depth + 1)
    }
  }
  walk(root, 0)
  try { if (lstatSync(join(root, 'node_modules')).isDirectory() && !out.includes(join(root, 'node_modules'))) out.push(join(root, 'node_modules')) } catch {}
  return out
}

const realOf = (p: string): string => { try { return realpathSync(p) } catch { return p } }

/**
 * IO (repoCarveOuts keeps its historical name). The repository a directory is in: its work tree, its COMMON git dir (objects, refs, hooks, config shared by every worktree) and
 * the node_modules farms of the work tree. null outside a repository.
 */
export function repoCarveOuts(cwd: string): { top: string; common: string | null; farms: string[] } | null {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')))
  const git = (a: string[]): string => { try { return spawnSync('git', ['-C', cwd, ...a], { encoding: 'utf8', env, timeout: 5000 }).stdout.trim() } catch { return '' } }
  const top = git(['rev-parse', '--show-toplevel'])
  if (!top) return null
  const common = git(['rev-parse', '--git-common-dir'])
  return { top: realOf(top), common: common ? realOf(common.startsWith('/') ? common : join(cwd, common)) : null, farms: nodeModulesDirs(realOf(top)).map(realOf) }
}

/**
 * IO. The roots R2 hides: the account's home (passwd, never $HOME), /tmp, and every Windows profile directory WSL mounts
 * (/mnt/<drive>/Users: .ssh, .aws, browser profiles). Test seam: `AGENTISTICS_RUN_EXTRA_PROTECTED_HOMES=/tmp/a:/tmp/b` hides those
 * directories exactly like the home (a test cannot plant a file in the real ~/.ssh); it can only ADD a hidden tree, never remove one.
 */
export function containmentRoots(home: string = homeOf(), env: Record<string, string | undefined> = process.env, tmpRoot = '/tmp', mntRoot = '/mnt'): string[] {
  const isDir = (d: string): boolean => { try { return statSync(d).isDirectory() } catch { return false } }
  const extra = (env.AGENTISTICS_RUN_EXTRA_PROTECTED_HOMES ?? '').split(':').filter(d => d.startsWith('/') && !d.split('/').includes('..') && isDir(d))
  let users: string[] = []
  try { users = readdirSync(mntRoot).map(d => join(mntRoot, d, 'Users')) } catch {}
  return [...new Set([home, ...extra, tmpRoot, ...users].filter(isDir).map(realOf))].filter(r => r !== '/')
}

/** Toolchain installs that live under a home and that a run needs read-only once the home is hidden (`--ro-bind` done by the runner itself). */
export const TOOLCHAIN_ROOTS: readonly string[] = ['.bun', '.volta', '.nvm', '.fnm', '.local/share/fnm', '.deno', '.proto', '.rustup', '.pyenv', '.asdf', '.cargo/bin', 'go/bin']

/**
 * IO. What the run's own programs need from the hidden homes, read-only: the known toolchain roots that exist, every `PATH` directory
 * under a hidden root, and the directory of each executable in `executables` (the runner itself, the command) when it lives there.
 * `allowed` is the `--ro-bind` denylist (a home, a secret, assistant data): a PATH entry such as ~/.kimi-code/bin is left out.
 */
export function toolchainBinds(roots: readonly string[], homes: readonly string[], pathVar: string, executables: readonly string[], allowed: (p: string) => boolean): string[] {
  const isDir = (d: string): boolean => { try { return statSync(d).isDirectory() } catch { return false } }
  const inRoot = (p: string): boolean => roots.some(r => under(p, r) && p !== r)
  const cands = [
    ...homes.flatMap(h => TOOLCHAIN_ROOTS.map(t => join(h, t))),
    ...pathVar.split(':').filter(d => d.startsWith('/')),
    ...executables.filter(Boolean).map(e => realOf(e).replace(/\/[^/]+$/, '')),
  ].filter(isDir).map(realOf).filter(p => inRoot(p) && allowed(p))
  const uniq = [...new Set(cands)].sort((a, b) => a.length - b.length)
  return uniq.filter((p, i) => !uniq.slice(0, i).some(q => under(p, q)))
}


/** The account's home as the system records it: `$HOME` may be a throwaway (a run started from inside a run), the passwd entry may not. */
export function homeOf(): string {
  // passwd first: Bun's userInfo() (like homedir()) follows $HOME, which inside a run is the throwaway.
  try { const line = readFileSync('/etc/passwd', 'utf8').split('\n').find(l => l.split(':')[2] === String(process.getuid?.())); const h = line?.split(':')[5]; if (h && h.startsWith('/')) return h } catch {}
  try { return userInfo().homedir } catch { return homedir() }
}

/** IO. Everything the inner script must cover besides the network: see NetnsHardening. Resolved to real paths, de-duplicated. */
export function netnsHardening(realDataDir: string, uid: number, home: string = homedir(), env: Record<string, string | undefined> = process.env, extraHide: readonly string[] = [], tmpRoot = '/tmp', contain?: readonly HiddenRoot[]): { hide: string[]; hardening: NetnsHardening } {
  const real = (p: string): string => { try { return realpathSync(p) } catch { return p } }
  const isDir = (d: string): boolean => { try { return statSync(d).isDirectory() } catch { return false } }
  const freshRun = isDir('/run')
  const rt = runtimeDirOf(uid, env)
  const hide = [...new Set([...hiddenDirs(realDataDir, uid), ...(rt ? [rt] : []), ...socketDirs(uid, home, tmpRoot), ...extraHide].map(real))]
  const covered = (f: string): boolean => hide.some(h => f === h || f.startsWith(h + '/')) || (freshRun && f.startsWith('/run/'))
  const blind = [...new Set(socketCandidates(uid, home, realDataDir, env).map(real))].filter(f => !covered(f))
  const readOnly = (() => { try { return statSync(realDataDir).isDirectory() ? [real(realDataDir)] : [] } catch { return [] } })()
  return { hide, hardening: { contain, readOnly, blind, freshRun, keepUnderRun: RUN_KEEP.filter(isDir), unsetEnv: ['DBUS_SESSION_BUS_ADDRESS', 'SSH_AUTH_SOCK', 'GPG_AGENT_INFO', 'DOCKER_HOST', 'WSL_INTEROP', 'WSL2_GUI_APPS_ENABLED'] } }
}

/**
 * N4: a directory for the slirp API socket the run cannot reach. It lives inside the user runtime dir when there is one (that dir is
 * replaced by an empty tmpfs inside the run, so this run AND every sibling run's control socket are invisible, however late they were
 * created); otherwise in /tmp, where the caller hides it explicitly. Returns where it is and whether the runtime dir covers it.
 */
export function createCtlDir(uid: number, env: Record<string, string | undefined> = process.env): { dir: string; covered: boolean } {
  const rt = runtimeDirOf(uid, env)
  if (rt) { try { return { dir: mkdtempSync(join(rt, 'agr-ctl-')), covered: true } } catch {} }
  return { dir: mkdtempSync('/tmp/agr-ctl-'), covered: false }
}
export function removeCtlDir(dir: string | undefined): void {
  if (!dir || dir.includes('..') || !/\/agr-ctl-[A-Za-z0-9]+$/.test(dir)) return
  try { rmSync(dir, { recursive: true, force: true }) } catch {}
}

/**
 * N3: a host address that appears AFTER launch and lies outside every blocked range (a public address a VPN or a bridge adds). The
 * launcher polls the host's addresses and, for each new one, adds the same reject rules inside the run's network namespace
 * (`nsenter -U -n`: the launcher owns the outer user namespace, the run's command does not). PURE: the nft rules for `addrs`.
 */
export function hostBlockRules(addrs: readonly string[]): string[] {
  const rules: string[] = []
  for (const [fam, ok] of [['ip', 4], ['ip6', 6]] as const) {
    const l = addrs.filter(a => isIP(a) === ok)
    if (!l.length) continue
    const set = `{ ${l.join(', ')} }`
    rules.push(`add rule inet agrun out ${fam} daddr ${set} ct state new meta l4proto tcp reject with tcp reset`,
      `add rule inet agrun out ${fam} daddr ${set} ct state new meta l4proto udp udp dport != 53 reject`,
      `add rule inet agrun out ${fam} daddr ${set} ct state new meta l4proto != { tcp, udp } drop`)
  }
  return rules
}
/** PURE. Which of `now` still need a rule: not loopback, not in a blocked range, not already ruled. */
export function newHostAddrs(now: readonly string[], known: ReadonlySet<string>): string[] {
  return [...new Set(now)].filter(a => isIP(a) && !known.has(a) && a !== '127.0.0.1' && a !== '::1' && !inRanges(a, BLOCKED_V4_RANGES) && !inRanges(a, BLOCKED_V6_RANGES))
}
/** IO. One poll: rule every new host address in the namespace of `pid`. `run` and `list` are seams. Returns the addresses ruled. */
export function pollHostAddresses(pid: number, known: Set<string>, list: () => string[] = hostAddresses,
  run: (argv: string[]) => boolean = argv => spawnSync(argv[0]!, argv.slice(1), { stdio: 'ignore', timeout: 3000 }).status === 0): string[] {
  const fresh = newHostAddrs(list(), known)
  const done: string[] = []
  for (const a of fresh) {
    const ok = hostBlockRules([a]).every(r => run(['nsenter', '-U', '--preserve-credentials', '-n', '-t', String(pid), '--', 'nft', ...r.split(' ').filter(Boolean)]))
    if (ok) { known.add(a); done.push(a) }
  }
  return done
}

/**
 * PURE. The argv that runs `argv` inside the namespaces (user, net, mount, pid). `setpriv --pdeathsig` instead of `unshare --kill-child`:
 * util-linux 2.37's --kill-child leaves SIGTERM/SIGINT IGNORED in the child (measured: SigIgn 0x4002), so nothing in the run could be stopped.
 */
export function netnsArgv(argv: readonly string[], uid: number, gid: number, ports: readonly number[] = NETNS_BLOCKED_PORTS, hostAddrs: readonly string[] = [], hide: readonly string[] = [], hardening: NetnsHardening = {}): string[] {
  return ['unshare', '--map-root-user', '--net', '--mount', '--pid', '--', 'env', '--default-signal=INT,TERM,QUIT,HUP', 'sh', '-c', netnsOuterScript(hardening.passFds ?? []), `${NETNS_MARKER}-outer`,
    netnsInnerScript(uid, gid, ports, hostAddrs, hide, hardening), ...argv]
}

/**
 * PURE. The process that waits for the run (D·R1.1 M2). `unshare --fork` kept every inherited descriptor open in its waiting parent for
 * the whole run (a passed listening socket, the setup status pipe). This shell starts the inner script as its first child (the pid
 * namespace's init), then CLOSES its own copies of the status descriptor and every passed one, and only then waits.
 */
export function netnsOuterScript(passFds: readonly number[]): string {
  const fds = [SETUP_STATUS_FD, ...passFds.filter(n => Number.isInteger(n) && n >= PASS_FD_MIN && n <= PASS_FD_MAX)]
  return [
    's=$1; shift',
    // a background child starts with SIGINT/SIGQUIT ignored (no job control): reset them, or the inner shell's traps cannot take them
    `setpriv --pdeathsig SIGKILL env --default-signal=INT,TERM,QUIT,HUP sh -c "$s" ${NETNS_MARKER} "$@" &`,
    'p=$!',
    `exec ${fds.map(n => `${n}>&-`).join(' ')}`,
    'trap \'kill -TERM "$p" 2>/dev/null\' TERM INT HUP',
    'wait "$p"; rc=$?',
    'while kill -0 "$p" 2>/dev/null; do wait "$p"; rc=$?; done',
    'exit "$rc"',
  ].join('\n')
}

/**
 * Test seam: `AGENTISTICS_RUN_NETNS_EXTRA_PORTS=50123,50124` blocks those ports too (a test cannot bind the real 47291/47292).
 * It can only ADD ports to the rule, never remove one.
 */
export function blockedPorts(env: Record<string, string | undefined> = process.env): number[] {
  const extra = (env.AGENTISTICS_RUN_NETNS_EXTRA_PORTS ?? '').split(',').map(Number).filter(n => Number.isInteger(n) && n > 0 && n < 65536)
  return [...new Set([...NETNS_BLOCKED_PORTS, ...extra])]
}

/** PURE. slirp4netns attached to the namespace of `pid`. */
export function slirpArgv(pid: number, apiSocket: string): string[] {
  return ['--configure', '--disable-host-loopback', '--enable-sandbox', '--enable-seccomp', '--exit-fd', '3', '--api-socket', apiSocket, String(pid), 'tap0']
}

/** PURE. The host forwards `--serve` needs: the run's own ports only; a real agentop port is never forwarded. */
export function hostfwdRequests(ports: readonly number[]): { execute: 'add_hostfwd'; arguments: Record<string, string | number> }[] {
  return ports.filter(p => !NETNS_BLOCKED_PORTS.includes(p)).map(p => ({
    execute: 'add_hostfwd' as const,
    arguments: { proto: 'tcp', host_addr: '127.0.0.1', host_port: p, guest_addr: SLIRP_GUEST_ADDR, guest_port: p },
  }))
}

/** Probes this host (cheap: a few `which` and one `unshare true`). */
export function probeNetns(noNetns: boolean): NetnsDecision {
  const binaries = Object.fromEntries(NEEDED_BINARIES.map(b => [b, !!hostWhich(b)]))
  let usernsWorks: boolean | null = null
  if (!noNetns && process.platform === 'linux' && binaries.unshare) {
    try { usernsWorks = spawnSync('unshare', ['--map-root-user', '--net', '--', 'sh', '-c', 'nft add table inet agprobe && env --default-signal=TERM true && setpriv --pdeathsig SIGKILL true'], { stdio: 'ignore', timeout: 5000 }).status === 0 } catch { usernsWorks = false }
  }
  return decideNetns({ noNetns, platform: process.platform, binaries, usernsWorks })
}

const nsOf = (pid: number): string | null => { try { return readlinkSync(`/proc/${pid}/ns/net`) } catch { return null } }
const readFileOr = (p: string): string => { try { return readFileSync(p, 'utf8') } catch { return '' } }
const cmdlineOf = (pid: number): string => { try { return readFileSync(`/proc/${pid}/cmdline`, 'utf8') } catch { return '' } }

/** Waits until `pid` has exec'd the inner script (so its namespace and uid map exist) and sits in a namespace other than ours. */
export async function waitForNetns(pid: number, alive: () => boolean = () => true, timeoutMs = 8000): Promise<boolean> {
  const mine = nsOf(process.pid)
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline && alive()) {
    const theirs = nsOf(pid)
    if (theirs && theirs !== mine && cmdlineOf(pid).includes(NETNS_MARKER) && readFileOr(`/proc/${pid}/uid_map`).trim()) return true
    await Bun.sleep(20)
  }
  return false
}

export type SlirpHandle = { pid: number; socket: string; child: ChildProcess }

/** Starts slirp4netns for the namespace of `pid`. Returns null (and why) when it did not come up. */
export async function startSlirp(pid: number, socket: string, alive: () => boolean = () => true): Promise<SlirpHandle | { error: string }> {
  if (!await waitForNetns(pid, alive)) return { error: alive() ? 'the run did not enter its network namespace' : 'the command ended before its network came up' }
  const child = spawn('slirp4netns', slirpArgv(pid, socket), { stdio: ['ignore', 'ignore', 'ignore', 'pipe'] })
  if (!child.pid) return { error: 'slirp4netns did not start' }
  let died = false
  child.once('exit', () => { died = true })
  child.once('error', () => { died = true })
  const deadline = Date.now() + 5000
  while (Date.now() < deadline) {
    if (died) return { error: 'slirp4netns exited at startup' }
    if (existsSync(socket)) return { pid: child.pid, socket, child }
    await Bun.sleep(20)
  }
  try { process.kill(child.pid, 'SIGTERM') } catch {}
  return { error: 'slirp4netns did not open its API socket' }
}

/** One request on slirp's API socket; resolves with its raw answer. */
export function slirpApi(socket: string, request: object, timeoutMs = 3000): Promise<string> {
  return new Promise((resolve, reject) => {
    const conn = createConnection(socket)
    let out = ''
    const timer = setTimeout(() => { conn.destroy(); reject(new Error('slirp api timeout')) }, timeoutMs)
    // slirp answers one JSON document per request and keeps the connection open: the first complete document is the answer.
    const done = () => { clearTimeout(timer); conn.destroy(); resolve(out) }
    conn.on('data', d => { out += d.toString(); try { JSON.parse(out); done() } catch { /* more to come */ } })
    conn.on('end', done)
    conn.on('error', e => { clearTimeout(timer); reject(e) })
    conn.on('connect', () => conn.write(JSON.stringify(request)))
  })
}

/** Forwards the run's own ports to the host's 127.0.0.1. Returns the ports that could not be forwarded. */
export async function forwardPorts(socket: string, ports: readonly number[]): Promise<number[]> {
  const failed: number[] = []
  for (const req of hostfwdRequests(ports)) {
    try {
      const answer = await slirpApi(socket, req)
      if (!/"return"/.test(answer)) failed.push(Number(req.arguments.host_port))
    } catch { failed.push(Number(req.arguments.host_port)) }
  }
  return failed
}

/**
 * Kills the slirp this run started; only when the pid still is a slirp4netns (a recycled pid is never signalled). With
 * `ctl` (the name of the run's own control directory) it must also be THIS run's: its API socket is inside that directory.
 */
export function stopSlirp(pid: number | undefined, ctl?: string): void {
  if (!pid || !cmdlineOf(pid).includes('slirp4netns')) return
  if (ctl !== undefined && !cmdlineOf(pid).split('\0').some(a => a.endsWith(`/${ctl}/slirp.sock`))) return
  try { process.kill(pid, 'SIGTERM') } catch {}
}
