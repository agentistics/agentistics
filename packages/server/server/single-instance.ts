import { open, readFile, unlink, stat, type FileHandle } from 'fs/promises'
import { readFileSync, readdirSync, readlinkSync, unlinkSync, statSync, realpathSync } from 'fs'
import { spawnSync } from 'child_process'
import { dirname } from 'path'
import { mkdir } from 'fs/promises'
import { platform } from 'os'
import { lsofHasExactFile, parseLsofFiles, provenDarwinIdentity } from './server-signal-identity'
import { isAgentopServerArgv } from './server-restart-plan'

/**
 * One server per machine, decided BEFORE any work is spent.
 *
 * Four server processes were once found running side by side on one laptop, each independently
 * walking every repository — the same work, four times, for one dashboard. They were not
 * malicious or exotic: a `dev:api` left running in a worktree, an autostart service, and two
 * copies launched in the SAME SECOND by a supervisor that did not check.
 *
 * The port bind cannot be what prevents this. It happens ~2200 lines into `index.ts`, long after
 * the file watcher and the first data build have started, so a duplicate has already spent minutes
 * of CPU and hundreds of megabytes before it ever learns the address is taken. And two processes
 * starting together both pass a "is the port free?" probe, which is exactly what happened.
 *
 * So the claim is made with `O_EXCL`, which is atomic: of two processes racing to create the same
 * file, the kernel lets exactly one win. The loser exits immediately, having spent nothing.
 */
export interface InstanceLock {
  /** Release the claim. Safe to call twice, and safe when the file is already gone. */
  release(): Promise<void>
  /**
   * The same release, finished before it returns — for a signal or `exit` handler.
   *
   * Those handlers call `process.exit` on the next line, and an async release never got past its
   * first `await`: every clean stop left the lock on disk, so the NEXT start's correctness rested
   * entirely on the stale-lock check below. That check is only as good as a pid is an identity,
   * which after a reboot or a container restart it is not.
   */
  releaseSync(): void
}

export interface LockHeld {
  ok: false
  /** PID of the process that holds it, when it could be read. */
  holder?: number
}

export type LockResult = ({ ok: true } & InstanceLock) | LockHeld

/** How long a lock whose contents cannot be read is still believed.
 *
 *  Creating the file and writing the pid into it are two operations, so there is a moment where a
 *  winner's lock is EMPTY. A reader arriving in that moment must not conclude "unreadable, so
 *  stale" and delete the claim out from under it — that turns the guard into the very race it
 *  exists to prevent. An empty lock is therefore obeyed while it is fresh, and only treated as
 *  debris once it is older than any plausible gap between those two operations. */
const UNREADABLE_GRACE_MS = 5_000

/** Is this PID a live process? `kill(pid, 0)` signals nothing and only tests reachability. */
function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    // EPERM means it exists but belongs to someone else — alive for our purposes.
    return (err as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/**
 * When a process started, as epoch ms, or `undefined` when the OS will not say.
 *
 * Linux only: `/proc/<pid>/stat` field 22 is the start time in clock ticks since boot, and
 * `/proc/uptime` is seconds since boot — both on the kernel's boot clock, so their difference is the
 * process's age with no dependence on the wall clock having been right at boot (WSL's is routinely
 * wrong after the host sleeps). Anchored to `Date.now()`, which is the clock the lock's mtime was
 * written with. USER_HZ is 100 on every Linux ABI Bun runs on. Anywhere else — macOS, a /proc that
 * cannot be read — the answer is `undefined`, and the caller keeps the old, pid-only reading.
 */
export function linuxProcessStartMs(pid: number): number | undefined {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf-8')
    // `comm` (field 2) is parenthesised and may itself contain spaces or parens, so the fields are
    // counted from the LAST `)`: what follows it starts at field 3, which puts field 22 at index 19.
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ')
    const startTicks = Number(fields[19])
    const uptimeSec = Number(readFileSync('/proc/uptime', 'utf-8').split(' ')[0])
    if (!Number.isFinite(startTicks) || !Number.isFinite(uptimeSec)) return undefined
    const ageMs = uptimeSec * 1000 - (startTicks / 100) * 1000
    return Date.now() - ageMs
  } catch {
    return undefined
  }
}

/** How much later than the lock a holder may appear to have started and still be believed.
 *
 *  The two instants come from different clocks (a file mtime, and an age derived from ticks), so
 *  they are compared with slack. It is biased toward BELIEVING the holder: the only case it could
 *  misjudge is a pid reused within this window of its previous owner writing the lock and dying,
 *  and then the answer is the old one — refuse — which is no worse than before. */
const START_SKEW_MS = 2_000

/** Seams for the facts this module reads off the OS, so the decision can be tested exactly. */
export interface LockProbe {
  processStartMs(pid: number): number | undefined
  /**
   * The process's start in BOOT-CLOCK ticks (`/proc/<pid>/stat` field 22), or `undefined` off
   * Linux. Recorded in the lock by the writer and compared ticks-to-ticks — exact, and immune to the
   * wall-clock steps WSL makes (2026-10-03: a live holder read as recycled, 153 s "too young").
   */
  processStartTicks?(pid: number): number | undefined
  /**
   * The kernel's boot id (`/proc/sys/kernel/random/boot_id`), or `undefined` where there is none.
   * Recorded in the lock; a lock written under a DIFFERENT boot id is stale whatever its pid and
   * ticks say — boot-clock ticks are only comparable within one boot, and an early process of the
   * new boot can match the ticks of a process of the previous one (2026-11-12, pid 740).
   */
  bootId?(): string | undefined
  /** When this boot started, as epoch ms (now − uptime, on the boot clock), for locks with no boot id. */
  bootStartMs?(): number | undefined
  /**
   * The holder's FULL command line, or `undefined` when it cannot be read (permission, no such
   * tool). Used only for OLD-format locks, which carry no identity of their own: a live holder
   * that is not an agentop server cannot be the writer. `undefined` keeps the pid-only answer.
   */
  holderCommand?(pid: number): HolderCommand | undefined
}

/**
 * Could this command line be an agentop process holding the server lock? Conservative on purpose
 * (2026-11-13, leader review): `agentop start` and other subcommands can run the server in-process,
 * so ANY agentop executable counts, whatever its subcommand. True for the compiled binary
 * (`…/agentop <anything>`) and the dev forms run by bun/node (`bin/cli.ts`, `server/index.ts`).
 * Anything whose executable is something else — `sleep`, `vim agentop server.txt`, `bun test …` — is not.
 */
export type HolderCommand = { exe: string; args: string[] | string } | string

const DEV_ENTRY = /(^|\/)(bin\/cli\.ts|server\/index\.ts)(\s|$)/

export function isAgentopServerCommand(cmd: HolderCommand): boolean {
  if (typeof cmd === 'string') {
    // Argv boundaries are lost (a path may hold spaces: `/Applications/Agent Tools/agentop server`),
    // so be conservative: a false positive only makes us wait, a false negative would steal a live lock.
    return /(^|\/)agentop(\s|$)/.test(cmd.trim()) || DEV_ENTRY.test(cmd)
  }
  const exe = cmd.exe.trim()
  const base = exe.slice(exe.lastIndexOf('/') + 1)
  if (base === 'agentop') return true
  // macOS: `ps -o comm=` resolves a symlinked `/usr/local/bin/agentop` to its target, whose basename
  // may not be "agentop"; the INVOKED name survives in the `command=` string. Either saying agentop counts.
  if (typeof cmd.args === 'string' && /(^|\/)agentop(\s|$)/.test(cmd.args.trim())) return true
  if (base !== 'bun' && base !== 'node') return false
  const args = Array.isArray(cmd.args) ? cmd.args : [cmd.args]
  return args.some(a => DEV_ENTRY.test(a))
}

/**
 * The holder's executable and args. Linux: `/proc/<pid>/cmdline` is NUL-separated, so argv[0] keeps
 * its spaces. macOS (no /proc): `ps -o comm=` gives the executable's full path, spaces kept, and
 * `ps -o command=` the (unsplittable) command line.
 */
export function readHolderCommand(pid: number, field?: string): HolderCommand | undefined {
  const proc = field ? undefined : describeFull(pid)
  if (proc !== undefined || process.platform === 'linux') return proc
  try {
    const ps = (field: string) => {
      const r = spawnSync('ps', ['-o', `${field}=`, '-p', String(pid)], { encoding: 'utf-8', timeout: 2000 })
      return r.status === 0 ? r.stdout.trim() : ''
    }
    if (field) return ps(field)
    const exe = ps('comm')
    const command = ps('command')
    if (exe && command) return { exe, args: command }
    return command || exe || undefined
  } catch {
    return undefined
  }
}

/** Reuses the existing bounded ps reader; its text is never split into guessed argv. */
const psIdentityField = (pid: number, field: string): string => {
  const value = readHolderCommand(pid, field)
  return typeof value === 'string' ? value : ''
}

/** New Mac locks carry the writer's identity. Old pid-only locks remain wait-only. */
export function darwinLockIdentity(pid: number, file: string): string | undefined {
  const start = psIdentityField(pid, 'lstart')
  const uid = process.getuid?.()
  if (!start || uid === undefined) return undefined
  return `mac:${Buffer.from(JSON.stringify({ start, uid, dir: realpathSync(dirname(file)) })).toString('base64url')}`
}

/** The ONLY identity accepted immediately before a signal; waiting uses a separate permissive probe. */
export function signalIdentity(pid: number, instanceLockPath: string, deps: {
  platform?: string; binary?: string; ps?: (pid: number, field: string) => string
  lsof?: (pid: number) => string
} = {}): string | null {
  try {
    if ((deps.platform ?? platform()) === 'darwin') {
      const ps = deps.ps ?? psIdentityField
      const binary = deps.binary ?? process.execPath
      const ownUid = process.getuid?.()
      if (ownUid === undefined) return null
      const before = statSync(instanceLockPath)
      const lockPath = realpathSync(instanceLockPath)
      let executablePath = binary
      try { executablePath = realpathSync(binary) } catch { /* lsof may still name the verified original path */ }
      const lsof = deps.lsof?.(pid) ?? spawnSync(
        '/usr/sbin/lsof', ['-nP', '-p', String(pid), '-FfDin'],
        { encoding: 'utf-8', timeout: 2_000 },
      ).stdout ?? ''
      const files = parseLsofFiles(lsof)
      const binaryOpen = files.some(file => file.fd === 'txt' &&
        [binary, executablePath].some(path => file.name === path || file.name === `${path} (deleted)`))
      const lockOpen = lsofHasExactFile(lsof, { path: lockPath, dev: before.dev, ino: before.ino })
      const lockText = readFileSync(instanceLockPath, 'utf8')
      const after = statSync(instanceLockPath)
      if (before.dev !== after.dev || before.ino !== after.ino) return null
      return provenDarwinIdentity({
        pid, binary, comm: ps(pid, 'comm'), args: ps(pid, 'args'),
        uid: ps(pid, 'uid'), start: ps(pid, 'lstart'), lockText,
        lockUid: before.uid, ownUid, dataDir: realpathSync(dirname(instanceLockPath)),
        binaryOpen, lockOpen, lockDev: before.dev, lockInode: before.ino,
      })
    }
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8')
    const ticks = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19]
    const [holder, recordedTicks, recordedBoot] = readFileSync(instanceLockPath, 'utf8').trim().split(/\s+/)
    const lockStat = statSync(instanceLockPath)
    const lockPath = realpathSync(instanceLockPath)
    const descriptors = readdirSync(`/proc/${pid}/fd`)
    const lockOpen = descriptors.some(fd => {
      try {
        const descriptor = `/proc/${pid}/fd/${fd}`
        const target = readlinkSync(descriptor)
        const opened = statSync(descriptor)
        return target === lockPath && opened.dev === lockStat.dev && opened.ino === lockStat.ino
      } catch { return false }
    })
    if (statSync(`/proc/${pid}`).uid !== process.getuid?.() ||
        !isAgentopServerArgv(readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').filter(Boolean)) ||
        !lockOpen ||
        Number(holder) !== pid || (recordedTicks && recordedTicks !== ticks) ||
        (recordedBoot && recordedBoot !== readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim())) return null
    const currentLock = statSync(instanceLockPath)
    return ticks && currentLock.dev === lockStat.dev && currentLock.ino === lockStat.ino
      ? `${pid}:${ticks}:${lockStat.dev}:${lockStat.ino}` : null
  } catch { return null }
}

function describeFull(pid: number): HolderCommand | undefined {
  try {
    const argv = readFileSync(`/proc/${pid}/cmdline`, 'utf-8').split('\0').filter(Boolean)
    if (argv.length === 0) return undefined
    return { exe: argv[0]!, args: argv.slice(1) }
  } catch {
    return undefined
  }
}

/** `/proc/sys/kernel/random/boot_id`, or `undefined` off Linux. */
export function linuxBootId(): string | undefined {
  try {
    const id = readFileSync('/proc/sys/kernel/random/boot_id', 'utf-8').trim()
    return id || undefined
  } catch {
    return undefined
  }
}

/** Boot instant from `/proc/uptime` (boot clock) anchored to now — immune to wall-clock steps at boot. */
export function linuxBootStartMs(): number | undefined {
  try {
    const up = Number(readFileSync('/proc/uptime', 'utf-8').split(' ')[0])
    return Number.isFinite(up) ? Date.now() - up * 1000 : undefined
  } catch {
    return undefined
  }
}

/** What a pid IS — its argv from `/proc/<pid>/cmdline`, truncated — so a refusal can show that the
 *  "holder" is not agentop. `undefined` when it cannot be read. */
export function describeHolder(pid: number, read: (path: string) => string = p => readFileSync(p, 'utf-8')): string | undefined {
  try {
    const text = read(`/proc/${pid}/cmdline`).split('\0').filter(Boolean).join(' ').trim()
    if (!text) return undefined
    return text.length > 120 ? `${text.slice(0, 117)}...` : text
  } catch {
    return undefined
  }
}

/** `/proc/<pid>/stat` field 22 — never rewritten by a wall-clock step. */
export function linuxProcessStartTicks(pid: number): number | undefined {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf-8')
    const ticks = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19])
    return Number.isFinite(ticks) ? ticks : undefined
  } catch {
    return undefined
  }
}

const OS_PROBE: LockProbe = {
  processStartMs: linuxProcessStartMs,
  processStartTicks: linuxProcessStartTicks,
  bootId: linuxBootId,
  bootStartMs: linuxBootStartMs,
  holderCommand: readHolderCommand,
}

/** A lock's contents: `<pid>` (oldest), `<pid> <startTicks>`, or `<pid> <startTicks> <bootId>`. */
function parseLock(raw: string): { pid?: number; ticks?: number; boot?: string } {
  const [a, b, c] = raw.trim().split(/\s+/)
  const pid = parseInt(a ?? '', 10)
  const ticks = b === undefined ? NaN : Number(b)
  return {
    ...(Number.isInteger(pid) && pid > 0 ? { pid } : {}),
    ...(Number.isFinite(ticks) ? { ticks } : {}),
    ...(c ? { boot: c } : {}),
  }
}

/**
 * Is the process holding this pid the one that WROTE the lock?
 *
 * `kill(pid, 0)` alone answers "is some process using this number", and after a reboot, a
 * `wsl --shutdown` or a container restart that is routinely yes for a process that never saw this
 * file — measured: a systemd unit that refused to start for seven hours after a boot, because the
 * lock named pid 2826 and pid 2826 was by then something else. In a container it is certain: the
 * server is PID 1 in a fresh namespace every time, the lock sits on a persistent volume, and the
 * new PID 1 found its OWN number in the file and refused itself on every restart, forever.
 *
 * The writer was alive at the moment it wrote the lock, so no OTHER process holding that pid can
 * have started before the write — pids are not reused while their owner lives. A holder that
 * started after the lock's mtime therefore cannot be the writer, whoever it is — including us.
 */
async function holdsLock(file: string, holder: number, probe: LockProbe, recordedTicks?: number, recordedBoot?: string): Promise<boolean> {
  // A lock from another boot is stale, full stop: neither the pid nor the ticks mean anything across
  // boots (an early process of this boot can carry the very same number and ticks).
  if (recordedBoot !== undefined) {
    const nowBoot = probe.bootId?.()
    if (nowBoot !== undefined && nowBoot !== recordedBoot) return false
  } else {
    // No boot id in the lock (older writer): a file older than this boot was written in a previous one.
    const bootStart = probe.bootStartMs?.()
    if (bootStart !== undefined) {
      try {
        if ((await stat(file)).mtimeMs < bootStart - START_SKEW_MS) return false
      } catch {
        return false
      }
    }
  }
  if (!isAlive(holder)) return false
  if (recordedTicks === undefined && recordedBoot === undefined) {
    // OLD format: nothing identifies the writer, so a live holder that is not an agentop server
    // is a stranger holding the number (2026-11-13). Undescribable → keep believing it.
    const cmd = probe.holderCommand?.(holder)
    if (cmd !== undefined && !isAgentopServerCommand(cmd)) return false
    // A live agentop holder is held WITHOUT the wall-clock mtime check below (jittery on WSL: a live
    // server read as "started after the write" and was robbed). Two servers on one store is worse than
    // waiting, and the wait has a ceiling.
    if (cmd !== undefined) return true
  }
  // EXACT when the writer recorded its start ticks: same pid AND same boot-clock start is the same
  // process, and nothing else is. The mtime comparison below is only for locks written without them.
  if (recordedTicks !== undefined) {
    const now = probe.processStartTicks?.(holder)
    if (now !== undefined) return now === recordedTicks
  }
  const started = probe.processStartMs(holder)
  if (started === undefined) return true // cannot tell — keep the pid-only answer
  let writtenMs: number
  try {
    writtenMs = (await stat(file)).mtimeMs
  } catch {
    return false // gone since we read it — nobody holds it
  }
  return started <= writtenMs + START_SKEW_MS
}

/** Was this file written recently enough that an unreadable one deserves the benefit of doubt? */
async function isFresh(file: string): Promise<boolean> {
  try {
    return Date.now() - (await stat(file)).mtimeMs < UNREADABLE_GRACE_MS
  } catch {
    // Gone between the failed create and now — nobody holds it.
    return false
  }
}

/**
 * Claim the lock at `file`, or report who holds it.
 *
 * A STALE lock — one naming a pid that is gone, which is what a crash or a `kill -9` leaves
 * behind — is removed and re-claimed, because refusing to start after a crash would be a worse
 * failure than the one this prevents. The re-claim goes through the same `O_EXCL` create, so two
 * processes finding the same stale lock still produce exactly one winner.
 */
/**
 * `claimInstanceLock`, but WAITING (bounded) while another live server holds the lock — for a start
 * made by the service manager.
 *
 * Measured on 2026-10-03, right after a reboot: the systemd unit started while another server (one
 * started outside the unit) held the data dir. It was refused and, rightly, not restarted in a loop.
 * But when that other server went away, nothing started again, and the machine had no server for ten
 * minutes. A unit start that waits for the holder costs one small file read per `pollMs`, and it
 * takes over the moment the data dir is free. A start made by hand keeps exiting at once.
 */
export async function waitForInstanceLock(
  file: string,
  o: { timeoutMs: number; pollMs: number; pid?: number; probe?: LockProbe; onWait?: (holder: number | undefined) => void; sleep?: (ms: number) => Promise<void> },
): Promise<LockResult> {
  const deadline = Date.now() + o.timeoutMs
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>(r => setTimeout(r, ms)))
  let told = false
  for (;;) {
    const r = await claimInstanceLock(file, o.pid ?? process.pid, o.probe ?? OS_PROBE)
    if (r.ok || Date.now() >= deadline) return r
    if (!told) { told = true; o.onWait?.(r.holder) }
    await sleep(Math.min(o.pollMs, Math.max(1, deadline - Date.now())))
  }
}

/**
 * Handles of the locks this process holds. A held lock stays open on purpose until release (or exit), and a FileHandle
 * that becomes unreachable while open is closed by the garbage collector — newer Bun turns that into an error. Keeping a
 * strong reference here makes "open until release" true instead of "open until the next GC".
 */
const HELD_LOCK_HANDLES = new Set<FileHandle>()

export async function claimInstanceLock(
  file: string,
  pid: number = process.pid,
  probe: LockProbe = OS_PROBE,
): Promise<LockResult> {
  await mkdir(dirname(file), { recursive: true }).catch(() => {})

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      // 'wx' — create, and FAIL if it exists. The atomicity this whole module rests on.
      const handle = await open(file, 'wx')
      try {
        const ticks = probe.processStartTicks?.(pid) ?? (platform() === 'darwin' ? darwinLockIdentity(pid, file) : undefined)
        const boot = probe.bootId?.()
        await handle.writeFile(
          ticks === undefined ? String(pid) : boot === undefined ? `${pid} ${ticks}` : `${pid} ${ticks} ${boot}`,
        )
      } catch {
        await handle.close()
        return { ok: false }
      }
      // Reclaim can prove ownership only while this process keeps this exact file open.
      HELD_LOCK_HANDLES.add(handle)
      let closed = false
      const closeHandle = async () => {
        if (closed) return
        HELD_LOCK_HANDLES.delete(handle)
        await handle.close().catch(() => {})
        closed = true
      }
      return {
        ok: true,
        async release() {
          // Only remove a lock that is still OURS: on a slow shutdown the pid may already have
          // been re-claimed by the next server, and deleting it would let a third one in.
          let owned = false
          try {
            const held = parseInt((await readFile(file, 'utf-8')).trim(), 10)
            owned = held === pid
          } catch { /* already gone, or unreadable — nothing to release */ }
          await closeHandle()
          if (owned) await unlink(file).catch(() => {})
        },
        releaseSync() {
          let owned = false
          try {
            const held = parseInt(readFileSync(file, 'utf-8').trim(), 10)
            owned = held === pid
          } catch { /* already gone, or unreadable — nothing to release */ }
          // The synchronous release precedes process exit; keep the handle until the OS closes it.
          if (owned) {
            try { unlinkSync(file) } catch { /* already gone */ }
          }
        },
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') {
        // The lock cannot be created at all (read-only home, no permission). Refusing to start
        // over that would be worse than the duplicate it guards against — degrade to allowed.
        return { ok: true, async release() { /* nothing was claimed */ }, releaseSync() { /* nothing was claimed */ } }
      }
      let holder: number | undefined
      let ticks: number | undefined
      let boot: string | undefined
      try {
        const parsed = parseLock(await readFile(file, 'utf-8'))
        holder = parsed.pid
        ticks = parsed.ticks
        boot = parsed.boot
      } catch { /* unreadable — handled with the same grace as an empty file */ }

      if (holder !== undefined) {
        if (await holdsLock(file, holder, probe, ticks, boot)) return { ok: false, holder }
      } else if (await isFresh(file)) {
        // Empty or unparseable, but new: almost certainly a winner mid-write. Yield to it.
        return { ok: false }
      }

      // Stale (or unreadable): drop it and go round once more. Bounded at one retry so a lock
      // being recreated as fast as we delete it ends as "held" rather than as a spin.
      await unlink(file).catch(() => {})
    }
  }
  return { ok: false }
}

/**
 * Who holds the lock at `file`, WITHOUT claiming or cleaning anything — `null` when nobody live
 * does (no file, an unreadable one, or a dead / recycled writer).
 *
 * `claimInstanceLock` is called from `index.ts`, after the vault, the watcher daemon and every
 * import of the app have already run. A duplicate start therefore paid seconds of CPU to learn it
 * was a duplicate, and a service manager restarting it every five seconds paid that over and over
 * — 190 times in one incident (docs/incidents/2026-10-03-restart-loop.md). `agentop server` asks
 * this first and exits with `EXIT_INSTANCE_HELD` before loading anything. The claim stays the
 * authority: a probe that says "free" can still lose the race, and then the claim refuses.
 */
export async function probeInstanceLock(file: string, probe: LockProbe = OS_PROBE): Promise<number | null> {
  let raw: string
  try {
    raw = (await readFile(file, 'utf-8')).trim()
  } catch {
    return null
  }
  const { pid: holder, ticks, boot } = parseLock(raw)
  if (holder === undefined) return null
  return (await holdsLock(file, holder, probe, ticks, boot)) ? holder : null
}

/** How long a start made by the service manager waits for another server to let go of the data dir. */
export const SERVICE_LOCK_WAIT = { timeoutMs: 10 * 60_000, pollMs: 5_000 } as const

/**
 * `probeInstanceLock`, but WAITING (bounded) while a live holder keeps the lock — what `agentop
 * server` asks first when the service manager started it, so its early check applies the same wait
 * as `index.ts`'s `waitForInstanceLock` instead of exiting before that wait is ever reached. Claims
 * nothing. Returns the holder still there at the deadline, or `null` once the data dir is free.
 */
export async function waitForInstanceFree(
  file: string,
  o: { timeoutMs: number; pollMs: number; probe?: LockProbe; onWait?: (holder: number) => void; sleep?: (ms: number) => Promise<void> },
): Promise<number | null> {
  const deadline = Date.now() + o.timeoutMs
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>(r => setTimeout(r, ms)))
  let told = false
  for (;;) {
    const holder = await probeInstanceLock(file, o.probe ?? OS_PROBE)
    if (holder === null || Date.now() >= deadline) return holder
    if (!told) { told = true; o.onWait?.(holder) }
    await sleep(Math.min(o.pollMs, Math.max(1, deadline - Date.now())))
  }
}
