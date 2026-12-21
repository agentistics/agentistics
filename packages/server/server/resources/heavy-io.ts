/**
 * resources/heavy-io.ts — the IO half of the heavy-job slot: the queue on disk, and `agentop heavy`.
 *
 * The queue is a directory per state (`<data>/heavy/waiting/<pid>.json`, `…/running/<pid>.json`), one
 * small file per job, written by the job itself — so any number of `agentop heavy` processes can
 * queue without a shared file to race on, and a job that dies leaves a file whose pid is dead, which
 * every reader ignores (and the next job sweeps).
 *
 * Running a job: wait until this job is at the HEAD of the queue, then try each slot that MemAvailable
 * allows without waiting, then join the blocking flock waiters on slot zero if all are busy.
 * Slot 0 is `/tmp/agentistics-heavy.lock`, the lock sessions already take by hand.
 */

import { hostWhich } from '../host-which'
import { writeFileSynced } from '../durable-file'
import { mkdir, readdir, readFile, readlink, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { AGENTISTICS_DATA_DIR } from '../config'
import { FLOCK_BUSY_CODE, HEAVY_BLOCK_WAIT_S, HEAVY_LOCK_DIR_ENV, flockHolders, heavyAttempts, heavyFlockArgs, heavyLockDir, heavyLockDirRefusal, heavyMarkerPath, heavyWaitLine, heavyLockPath, heavySlots, heavyTreePids, mergeHeavyJobs, parseFlockArgv, queuePosition, type HeavyRunning, type HeavyWaiter } from './heavy'
import { stat } from 'node:fs/promises'
import { pidAlive, readProcTable, type ProcStatRow } from './proc-read'
import { parseMeminfo } from '../sessions/memory-budget'

export const HEAVY_DIR = join(AGENTISTICS_DATA_DIR, 'heavy')
/** How long a `--term-grace` job has to clean up after TERM before the group is killed. */
export const TERM_GRACE_MS = 30_000
/** How long a read of the machine state is reused by the head's laps. */
const STATE_REFRESH_MS = 2000

// Exec keeps flock's PID (and therefore queue accounting). The detached group also contains this
// watchdog and the wrapped command. Reparenting means the owner died without running its handlers; the
// watchdog then removes the owner's queue files and this attempt's marker (a SIGKILLed caller cannot) (an exit handler cannot do it: no sync unlink is inventoried) and kills the group.
// The watchdog opens no lock FD; a normal flock exit lets it leave without holding the slot open.
const PARENT_WATCHDOG = `
owner=$1
wait=$2
run=$3
marker=$4
shift 4
group=$$
(
  while :; do
    read -r pid comm state parent rest < /proc/$group/stat 2>/dev/null || exit 0
    [ "$state" = Z ] && exit 0
    if [ "$parent" != "$owner" ]; then
      rm -f -- "$wait" "$run" "$marker"
      kill -KILL -"$group"
      exit 0
    fi
    sleep 0.1
  done
) </dev/null >/dev/null 2>&1 3>&- 4>&- 5>&- 6>&- 7>&- 8>&- 9>&- &
export AGENTISTICS_HEAVY_JOB=1
exec "$@"
`

/**
 * D·R1.1 M2: with `--pass-fd`, `flock <file> <cmd>` would keep the passed descriptors open in its waiting parent for the whole job.
 * This shell takes the same slot on a descriptor of its own (3), starts the job without it, then closes ITS copies of the passed
 * descriptors and waits; the lock lives as long as this shell holds 3. Args: lock file, wait seconds (0 = do not wait), busy code, passed fds, attempt marker file (created once the slot is held), job.
 */
export const PASS_FD_LOCK_SHELL = `
lock=$1; block=$2; busy=$3; fds=$4; marker=$5
shift 5
exec 3<>"$lock" || exit 1
if [ "$block" != 0 ]; then flock -w "$block" -E "$busy" 3 || exit $?; else flock -n -E "$busy" 3 || exit $?; fi
mkdir -p -m 700 -- "\${marker%/*}" && : > "$marker" || exit 1
"$@" 3<&- &
p=$!
for f in $fds; do case "$f" in [4-9]) eval "exec $f<&-";; esac; done
trap 'kill -TERM "$p" 2>/dev/null' TERM INT HUP
wait "$p"; rc=$?
while kill -0 "$p" 2>/dev/null; do wait "$p"; rc=$?; done
exit "$rc"
`

export type { HeavyRunning } from './heavy'
export interface HeavyState {
  slots: number
  availableBytes: number | null
  running: HeavyRunning[]
  waiting: HeavyWaiter[]
}

async function readDirJson<T>(dir: string): Promise<T[]> {
  const names = await readdir(dir).catch(() => [] as string[])
  const out: T[] = []
  for (const n of names) {
    if (!n.endsWith('.json')) continue
    try { out.push(JSON.parse(await readFile(join(dir, n), 'utf8')) as T) } catch { /* half-written */ }
  }
  return out
}

async function memAvailable(): Promise<number | null> {
  try { return parseMeminfo(await readFile('/proc/meminfo', 'utf8'))?.available ?? null } catch { return null }
}

/** Resident memory already deducted from MemAvailable. Swap must not reduce future RAM headroom. */
async function rssOf(pid: number, table: readonly ProcStatRow[], seen: Set<number>): Promise<number | null> {
  let total = 0
  let measured = false
  for (const member of heavyTreePids([pid], table)) {
    if (seen.has(member)) continue
    seen.add(member)
    try {
      const status = await readFile(`/proc/${member}/status`, 'utf8')
      const rss = /^VmRSS:\s+(\d+) kB$/m.exec(status)
      if (rss) { total += Number(rss[1]) * 1024; measured = true }
    } catch { /* gone or unreadable: no resident bytes to credit */ }
  }
  return measured ? total : null
}

/**
 * The jobs holding or waiting on a slot through a BARE `flock` — the manual form every session used
 * before `agentop heavy` existed and many still do. The holder comes from `/proc/locks` (by the lock
 * file's inode); the waiters are the other `flock` processes naming the same file. Without this the
 * queue would say "0 running" while a full `tsc -b` held the slot.
 */
async function manualJobs(table: readonly ProcStatRow[], lockDir: string): Promise<{ running: HeavyRunning[]; waiting: HeavyWaiter[] }> {
  const running: HeavyRunning[] = []
  const waiting: HeavyWaiter[] = []
  if (process.platform !== 'linux') return { running, waiting }
  const locks = await readFile('/proc/locks', 'utf8').catch(() => '')
  const inodes = new Map<number, number>()
  for (let slot = 0; slot < 8; slot++) {
    const st = await stat(heavyLockPath(slot, lockDir)).catch(() => null)
    if (st) inodes.set(st.ino, slot)
  }
  if (inodes.size === 0) return { running, waiting }
  const holders = new Map<number, number>()
  const unknownSlots = new Map<string, { inode: number; slot: number }>()
  const livePids = new Set(table.map(row => row.pid))
  for (const [ino, slot] of inodes) for (const pid of flockHolders(locks, ino)) {
    if (livePids.has(pid)) holders.set(pid, slot)
    else unknownSlots.set(heavyLockPath(slot, lockDir), { inode: ino, slot })
  }
  for (const [inode, slot] of inodes) {
    const path = heavyLockPath(slot, lockDir)
    if ([...holders.values()].includes(slot) || unknownSlots.has(path)) continue
    // On this kernel /proc/locks can omit inherited FD locks after the acquiring process exits.
    // Probe without waiting, holding a free lock only for `true`. Only a successful probe proves
    // it is free; a busy lock or any probe error still needs the fdinfo fallback.
    let free = false
    try {
      const probe = Bun.spawn(['flock', '-n', '-E', String(FLOCK_BUSY_CODE), path, 'true'], {
        stdout: 'ignore', stderr: 'ignore',
      })
      free = await probe.exited === 0
    } catch { /* unavailable probe: preserve holder detection through fdinfo */ }
    if (!free) unknownSlots.set(path, { inode, slot })
  }
  // `flock 9` can exit while the shell/job keeps its open file description. Linux then reports
  // no global holder (or an exited pid). Find the processes retaining that locked descriptor, not every
  // process that merely opened the lock file. Free slots never need an FD scan.
  if (unknownSlots.size > 0) {
    for (const row of table) {
      const fds = await readdir(`/proc/${row.pid}/fd`).catch(() => [] as string[])
      for (const fd of fds) {
        const path = await readlink(`/proc/${row.pid}/fd/${fd}`).catch(() => '')
        const unknown = unknownSlots.get(path)
        if (!unknown) continue
        const info = await readFile(`/proc/${row.pid}/fdinfo/${fd}`, 'utf8').catch(() => '')
        if (flockHolders(info, unknown.inode).length > 0) holders.set(row.pid, unknown.slot)
      }
    }
    // Inherited descriptors appear in every child too; retain the outermost holder tree only.
    const nested = new Set([...holders.keys()].flatMap(pid => heavyTreePids([pid], table).slice(1)))
    for (const pid of nested) holders.delete(pid)
  }
  // A holder may have exec'd the command (`flock -F`) or be a shell using `flock <fd>`.
  // Trust the kernel's holder pid even when its process name/argv no longer mentions flock.
  for (const [pid, slot] of holders) {
    const argv = (await readFile(`/proc/${pid}/cmdline`, 'utf8').catch(() => '')).split('\0').filter(Boolean)
    const parsed = parseFlockArgv(argv)
    const st = await stat(`/proc/${pid}`).catch(() => null)
    running.push({ pid, sinceMs: st?.mtimeMs ?? Date.now(), command: table.find(r => r.pid === pid)?.comm === 'flock'
      ? parsed?.command ?? '' : argv.join(' ').slice(0, 200), slot, usedBytes: null, manual: true })
  }
  for (const row of table) {
    if (row.comm !== 'flock' || holders.has(row.pid)) continue
    const argv = (await readFile(`/proc/${row.pid}/cmdline`, 'utf8').catch(() => '')).split('\0').filter(Boolean)
    const parsed = parseFlockArgv(argv)
    if (!parsed || ![...inodes.values()].some(slot => heavyLockPath(slot, lockDir) === parsed.lock)) continue
    const st = await stat(`/proc/${row.pid}`).catch(() => null)
    waiting.push({ pid: row.pid, sinceMs: st?.mtimeMs ?? Date.now(), command: parsed.command, manual: true })
  }
  return { running, waiting }
}

/** What is running and waiting right now — dead entries dropped, manual `flock` jobs included. */
export async function readHeavyState(dir = HEAVY_DIR, lockDir = heavyLockDir()): Promise<HeavyState> {
  const ours = (await readDirJson<HeavyRunning>(join(dir, 'running'))).filter(r => pidAlive(r.pid))
  const queued = (await readDirJson<HeavyWaiter>(join(dir, 'waiting'))).filter(w => pidAlive(w.pid))
  const table = readProcTable(Date.now(), true) ?? []
  const manual = await manualJobs(table, lockDir)
  const { running, waiting } = mergeHeavyJobs(ours, queued, manual)
  const seen = new Set<number>()
  for (const r of running) r.usedBytes = await rssOf(r.pid, table, seen)
  const availableBytes = await memAvailable()
  const runningBytes = running.reduce((n, r) => n + (r.usedBytes ?? 0), 0)
  return { slots: availableBytes === null ? 1 : heavySlots(availableBytes, runningBytes), availableBytes, running, waiting }
}

/**
 * `agentop heavy [--] <cmd…>` — run one heavy job through the slot. Returns the command's exit code.
 * `say` prints the queue state to stderr (stdout belongs to the command).
 */
export async function runHeavy(argv: string[], say: (line: string) => void, dir = HEAVY_DIR, lockDir = heavyLockDir(), opts: { slots?: number } = {}): Promise<number> {
  // `--pass-fd n` (4-9): descriptors `agentop run --pass-fd` wants the command to inherit; a spawn drops every one it does not name.
  let rest = argv
  const passFds: number[] = []
  // `--term-grace`: a signal reaches the job as TERM and it gets this long to clean up before the KILL. For a job
  // that owns something outside its own process tree (the Docker launcher and its container).
  let termGrace = false
  for (;;) {
    if (rest[0] === '--pass-fd' && /^[4-9]$/.test(rest[1] ?? '')) { passFds.push(Number(rest[1])); rest = rest.slice(2) }
    else if (rest[0] === '--term-grace') { termGrace = true; rest = rest.slice(1) }
    else break
  }
  const job = rest[0] === '--' ? rest.slice(1) : rest
  if (job.length === 0) { say('usage: agentop heavy -- <command> [args…]'); return 2 }
  const stdio: ('inherit' | 'ignore' | number)[] = ['inherit', 'inherit', 'inherit']
  for (let fd = 3; fd <= Math.max(0, ...passFds); fd++) stdio[fd] = passFds.includes(fd) ? fd : 'ignore'
  const flock = hostWhich('flock')
  // setsid makes the child its own process group (same pid: it is not a group leader, so it execs, never forks).
  const setsid = hostWhich('setsid')
  const command = job.join(' ').slice(0, 200)
  const slotted = Boolean(flock && setsid) && process.platform === 'linux'
  const refusal = slotted ? heavyLockDirRefusal({ [HEAVY_LOCK_DIR_ENV]: lockDir }) : null
  if (refusal) { say(`agentop heavy: ${refusal}`); return 2 }
  if (slotted && !await stat(lockDir).then(() => true, () => false)) { say(`agentop heavy: the lock directory ${lockDir} does not exist (${HEAVY_LOCK_DIR_ENV}).`); return 2 }
  if (!slotted) say('agentop heavy: no flock here — running without the slot.')
  const me: HeavyWaiter = { pid: process.pid, sinceMs: Date.now(), command }
  const waitFile = join(dir, 'waiting', `${process.pid}.json`)
  const runFile = join(dir, 'running', `${process.pid}.json`)
  if (slotted) {
    await mkdir(join(dir, 'waiting'), { recursive: true })
    await mkdir(join(dir, 'running'), { recursive: true })
    await writeFile(waitFile, JSON.stringify(me))
  }
  let activeChild: ReturnType<typeof Bun.spawn> | undefined
  let currentMarker: string | undefined
  let signalExit: number | undefined
  const cleanup = () => {
    if (activeChild) {
      try { process.kill(-activeChild.pid, 'SIGKILL') } catch { /* already exited */ }
    }
    return Promise.all([unlink(waitFile).catch(() => {}), unlink(runFile).catch(() => {}), ...(currentMarker ? [unlink(currentMarker).catch(() => {})] : [])])
  }
  let drained: Promise<void> = Promise.resolve()
  /** TERM the job's process group and wait for EVERY member to leave, up to the grace. */
  const drainGroup = async (pid: number) => {
    const signal = (sig: NodeJS.Signals | 0) => { try { process.kill(-pid, sig); return true } catch { return false } }
    if (!signal('SIGTERM')) return
    for (const end = Date.now() + TERM_GRACE_MS; signal(0) && Date.now() < end;) await Bun.sleep(100)
  }
  const cancel = (code: number) => {
    if (signalExit !== undefined) return
    signalExit = code
    const child = activeChild
    if (termGrace && child) {
      if (slotted) drained = drainGroup(child.pid)
      else child.kill('SIGTERM')
    }
    // Reap our direct flock child and drop the queue files before exiting.
    void drained.then(() => Promise.all([cleanup(), Promise.resolve(child?.exited)])).then(() => process.exit(code))
  }
  const onTerm = () => cancel(143)
  const onInt = () => cancel(130)
  const onHup = () => cancel(129)
  process.on('SIGTERM', onTerm)
  process.on('SIGINT', onInt)
  process.on('SIGHUP', onHup)
  let lastLine = ''
  let attemptNo = 0
  const reportWaiting = (state: HeavyState) => {
    const { position, of } = queuePosition(state.waiting, process.pid, pidAlive)
    // Memory drifts every tick; only queue/holder changes warrant another line.
    const key = JSON.stringify([position, of, state.slots, state.running.map(r => [r.pid, r.manual]), state.waiting.filter(w => w.manual).length])
    if (key !== lastLine) { lastLine = key; say(heavyWaitLine(state, position, of)) }
  }
  let state: HeavyState | undefined
  let stateAt = 0
  try {
    for (;;) {
      // The head laps every HEAVY_BLOCK_WAIT_S; the full /proc read is reused for STATE_REFRESH_MS so the lap stays cheap.
      if (slotted && (!state || Date.now() - stateAt >= STATE_REFRESH_MS)) {
        state = await readHeavyState(dir, lockDir)
        if (opts.slots !== undefined) state.slots = opts.slots
        stateAt = Date.now()
      }
      const { position } = state ? queuePosition(state.waiting, process.pid, pidAlive) : { position: 1 }
      const attempts = state ? heavyAttempts(position, state.slots) : [{ slot: 0, blocking: false }]
      for (const { slot, blocking } of attempts) {
        if (blocking && state) reportWaiting(state)
        // One spawn site for both paths: the slotted argv wraps the job in setsid + the parent watchdog + flock.
        // "Acquired" is decided by this attempt's marker file, created from inside the lock, never by the exit code (a job may exit 254 itself).
        const token = `${process.pid}:${++attemptNo}:${Date.now()}`
        const marker = currentMarker = heavyMarkerPath(dir, token)
        const locked = passFds.length
          ? ['sh', '-c', PASS_FD_LOCK_SHELL, 'agentop-heavy-lock', heavyLockPath(slot, lockDir), blocking ? HEAVY_BLOCK_WAIT_S : '0', String(FLOCK_BUSY_CODE), passFds.join(' '), marker, ...job]
          : [flock!, ...heavyFlockArgs({ slot, blocking }, job, lockDir, marker)]
        const cmd = slotted ? [setsid!, 'sh', '-c', PARENT_WATCHDOG, 'agentop-heavy-watch', String(process.pid), waitFile, runFile, marker, ...locked] : job
        const child = activeChild = Bun.spawn(cmd, { stdio: stdio as ['inherit', 'inherit', 'inherit'] })
        if (blocking) {
          // Keep the parent at the head until the child really acquires the lock. Readers use
          // flockPid to identify our waiting child and the eventual holder without double counts.
          me.flockPid = child.pid
          await writeFileSynced(waitFile, JSON.stringify(me))
          let finished = false
          void child.exited.then(() => { finished = true })
          while (!finished) {
            await Promise.race([child.exited, Bun.sleep(2000)])
            if (finished) break
            const current = await readHeavyState(dir, lockDir)
            if (current.running.some(r => r.pid === child.pid)) break
            reportWaiting(current)
          }
        } else if (slotted) {
          await writeFile(runFile, JSON.stringify({ ...me, pid: child.pid, slot, usedBytes: null }))
          await unlink(waitFile).catch(() => {})
        }
        const code = await child.exited
        await drained // a `--term-grace` cancel: flock is gone, the job may still be cleaning up
        // Stop the watchdog even when flock already exited; wrapped descendants share this group.
        try { process.kill(-child.pid, 'SIGKILL') } catch { /* group already gone */ }
        activeChild = undefined
        // A cancel's own cleanup is async; exiting here first would leave the queue files behind.
        if (signalExit !== undefined) { await cleanup(); process.exit(signalExit) }
        // 254 is flock's busy code AND a legal exit code of the job: only this attempt's own marker (created inside the lock) says which it was.
        const acquired = slotted && await Bun.file(marker).exists()
        if (slotted) await unlink(marker).catch(() => {})
        if (!slotted || code !== FLOCK_BUSY_CODE || acquired) return code
        // Busy (or the timed wait on slot zero ran out): back in the queue at the same place, and the next slot is tried.
        delete me.flockPid
        await unlink(runFile).catch(() => {})
        await writeFile(waitFile, JSON.stringify(me))
      }
      if (state) reportWaiting(state)
      // The head's timed wait already spent HEAVY_BLOCK_WAIT_S; only a waiter with nothing to try sleeps.
      if (attempts.length === 0 || !slotted) await Bun.sleep(2000)
    }
  } finally {
    await cleanup()
    process.off('SIGTERM', onTerm)
    process.off('SIGINT', onInt)
    process.off('SIGHUP', onHup)
  }
}
