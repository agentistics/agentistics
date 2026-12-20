/** Bound nonessential allocation churn and keep enough evidence to diagnose a subsequent abrupt boot ending. */
import { appendFileSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, statfsSync } from 'node:fs'
import { join } from 'node:path'
import { AGENTISTICS_DATA_DIR } from '../config'

export interface PressureSample { available: number | null; free: number | null; swapFree: number | null; some: number | null; full: number | null; contiguous512KBlocks: number | null }
export function parsePressure(meminfo: string, psi: string, buddyinfo = ''): PressureSample {
  const kb = (name: string) => { const m = meminfo.match(new RegExp(`^${name}:\\s*(\\d+) kB`, 'm')); return m ? Number(m[1]) * 1024 : null }
  const avg = (kind: string) => { const m = psi.match(new RegExp(`^${kind} avg10=([\\d.]+)`, 'm')); return m && Number.isFinite(Number(m[1])) ? Number(m[1]) : null }
  // The observed Hyper-V failure was order:7 (512 KiB), including when MemAvailable still had cache.
  // DMA's reserved low-memory zone is not a useful fallback for these ordinary kernel allocations.
  const zones = buddyinfo.split('\n').flatMap(line => {
    const m = line.match(/zone\s+(?:Normal|DMA32)\s+([\d\s]+)$/)
    if (!m) return []
    const counts = m[1]!.trim().split(/\s+/).map(Number)
    return counts.length >= 8 ? [counts.slice(7).reduce((a, b) => a + b, 0)] : []
  })
  return { available: kb('MemAvailable'), free: kb('MemFree'), swapFree: kb('SwapFree'), some: avg('some'), full: avg('full'),
    contiguous512KBlocks: zones.length ? zones.reduce((a, b) => a + b, 0) : null }
}
export function pressureDelay(s: PressureSample): number {
  return (s.available !== null && s.available < 4 * 1024 ** 3) || s.contiguous512KBlocks === 0 || (s.some ?? 0) >= 20 || (s.full ?? 0) >= 5 ? 30_000 : 0
}
function read(path: string): string { try { return readFileSync(path, 'utf8') } catch { return '' } }
let last: { at: number; sample: PressureSample } | undefined
export function samplePressure(): PressureSample {
  if (last && Date.now() - last.at < 5000) return last.sample
  const sample = parsePressure(read('/proc/meminfo'), read('/proc/pressure/memory'), read('/proc/buddyinfo'))
  last = { at: Date.now(), sample }
  return sample
}
/** Even under pressure a rebuild happens at least this often: a stale panel for hours is worse than one build. */
export const MAX_PRESSURE_DEFER_MS = 5 * 60_000
/** Scheduler retry preserves the previous payload and the pending change. Foreground reads are unchanged. */
/**
 * `AGENTISTICS_NO_PRESSURE_DEFER=1` turns the deferral off for a test child: the host's free memory is not part of
 * what such a test asserts, and a machine under 4 GiB available otherwise defers every rebuild by 30 s.
 */
export const deferRebuildForPressure = (): number => process.env.AGENTISTICS_NO_PRESSURE_DEFER === '1' ? 0 : pressureDelay(samplePressure())
function cgroupBytes(path: string): number | null {
  const raw = read(path).trim()
  return /^\d+$/.test(raw) ? Number(raw) : null
}
function groupResources() {
  const own = read('/proc/self/cgroup').match(/^0::(.+)$/m)?.[1]
  const service = own ? join('/sys/fs/cgroup', own) : null
  const uid = process.getuid?.()
  const app = `/sys/fs/cgroup/user.slice/user-${uid}.slice/user@${uid}.service/app.slice`
  let runs: { count: number; measured: number; bytes: number; truncated: boolean } | null = null
  try {
    const names = readdirSync(app).filter(n => /^agentistics-throwaway-.*\.scope$/.test(n))
    const bytes = names.slice(0, 64).map(n => cgroupBytes(join(app, n, 'memory.current')))
    runs = { count: names.length, measured: bytes.filter(n => n !== null).length,
      bytes: bytes.reduce<number>((sum, n) => sum + (n ?? 0), 0), truncated: names.length > 64 }
  } catch { /* non-Linux: unmeasured */ }
  const stats = service ? read(join(service, 'memory.stat')) : ''
  const stat = (name: string) => { const m = stats.match(new RegExp(`^${name} (\\d+)$`, 'm')); return m ? Number(m[1]) : null }
  return { runs, group: { bytes: service ? cgroupBytes(join(service, 'memory.current')) : null, anon: stat('anon'), file: stat('file') } }
}
export function appendResourceDiagnostic(directory: string, record: object, limit = 256 * 1024): void {
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  const path = join(directory, 'resources.jsonl')
  let size = 0
  try { size = statSync(path).size } catch { /* first record */ }
  const line = `${JSON.stringify(record)}\n`
  if (size + Buffer.byteLength(line) > limit) renameSync(path, `${path}.1`)
  appendFileSync(path, line, { mode: 0o600 })
}
export function startResourceDiagnostics(): ReturnType<typeof setInterval> {
  const directory = join(AGENTISTICS_DATA_DIR, 'diagnostics')
  const capture = () => {
    try {
      const s = samplePressure()
      const disk = statfsSync(AGENTISTICS_DATA_DIR)
      let hostDiskAvailable: number | null = null
      try { const host = statfsSync('/mnt/c'); hostDiskAvailable = host.bavail * host.bsize } catch { /* not WSL */ }
      const memory = process.memoryUsage()
      appendResourceDiagnostic(directory, { at: new Date().toISOString(), pid: process.pid, ...s,
        rss: memory.rss, heapUsed: memory.heapUsed, ...groupResources(), diskAvailable: disk.bavail * disk.bsize,
        hostDiskAvailable, rebuildDeferred: pressureDelay(s) > 0 })
    } catch { /* diagnostics must never interfere with delivery */ }
  }
  capture()
  const timer = setInterval(capture, 60_000); timer.unref(); return timer
}
