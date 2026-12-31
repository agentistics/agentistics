/**
 * remote-runner/oom.ts — the harness killed for memory while the container lives (RN.9 §3.4).
 *
 * On cgroup v2 the kernel may kill only the harness and leave the container up, so the hub's engine never sees it. The runner
 * then leaves with `OOM_EXIT_CODE`, which is the one signal the hub promotes memory on; a bare 137 is an ordinary loss.
 */
export const OOM_EXIT_CODE = 86
export const MEMORY_EVENTS = '/sys/fs/cgroup/memory.events'

/** `oom_kill N` from `memory.events`; `null` when the file cannot be read (no cgroup v2 here). The caller reads: nothing here touches a disk. */
export function readOomKills(read: (p: string) => string, path = MEMORY_EVENTS): number | null {
  try {
    const m = /^oom_kill (\d+)$/m.exec(read(path))
    return m ? Number(m[1]) : null
  } catch { return null }
}

/**
 * True once the kill counter has risen since the harness was last seen alive and the harness is gone. A kill that took only a
 * child (a test run) while the harness lives is not an end; a harness that leaves with no new kill is not an OOM.
 */
export function createOomWatch(count: () => number | null, harnessAlive: () => boolean): () => boolean {
  let base = count()
  return () => {
    const now = count()
    if (harnessAlive()) { base = now ?? base; return false }
    return now !== null && base !== null && now > base
  }
}
