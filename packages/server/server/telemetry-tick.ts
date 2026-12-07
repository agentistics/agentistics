/**
 * When the anonymous telemetry runs. Each step is independent: a failed ping or harness count never holds back the
 * closed days, every failure is one log line (no payload, no id), and a day the receiver did not accept is offered
 * again after `TELEMETRY_RETRY_MS` instead of waiting for the next full tick. No IO of its own — `index.ts` hands in
 * the writer in `telemetry.ts`.
 */
export const TELEMETRY_TICK_MS = 6 * 60 * 60 * 1000
export const TELEMETRY_RETRY_MS = 15 * 60 * 1000
/** Today's partial day between full ticks: one small POST of what is already counted, no history rebuild. */
export const TELEMETRY_PARTIAL_MS = 60 * 60 * 1000

const NETWORK_CODES = new Set(['ECONNREFUSED', 'ECONNRESET', 'ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH', 'EPIPE', 'ConnectionRefused', 'ConnectionClosed', 'FailedToOpenSocket'])

/**
 * The only words about a failure that may be logged: `timeout`, `network`, `http <status>` or `error`. Nothing is
 * copied off the thrown value, since its name or message can carry a URL, a path or the id.
 */
export function failureCategory(err: unknown): string {
  const { name, code, status } = (err ?? {}) as { name?: unknown; code?: unknown; status?: unknown }
  if (typeof status === 'number' && Number.isInteger(status) && status >= 100 && status <= 599) return `http ${status}`
  if (name === 'TimeoutError' || name === 'AbortError') return 'timeout'
  return typeof code === 'string' && NETWORK_CODES.has(code) ? 'network' : 'error'
}

export interface TelemetryTickDeps {
  enabled(): Promise<boolean>
  clear(): Promise<void>
  ping(): Promise<unknown>
  capture(): Promise<void>
  send(): Promise<unknown>
  /** The current UTC day, partial. */
  sendToday(): Promise<unknown>
  /** Closed days still waiting to be accepted. */
  pending(): Promise<number>
  log(line: string): void
}
export interface TelemetryTimers {
  timeout(fn: () => void, ms: number): void
  interval(fn: () => void, ms: number): void
}

const realTimers: TelemetryTimers = {
  timeout: (fn, ms) => { setTimeout(fn, ms).unref?.() },
  interval: (fn, ms) => { setInterval(fn, ms).unref?.() },
}

/**
 * Runs the boot tick now (the returned promise), then ONE hourly timer: every sixth hour is the full tick, the others
 * send today's partial only. A firing that finds a run in progress is skipped (a skipped full tick stays due), so two
 * partials never go out back to back. Closed days still pending get a short retry of their own, which never sends today.
 */
export function startTelemetrySchedule(deps: TelemetryTickDeps, timers: TelemetryTimers = realTimers): Promise<void> {
  const step = async (name: string, run: () => Promise<unknown>) => {
    try { await run() } catch (err) {
      deps.log(`[telemetry] ${name} failed: ${failureCategory(err)}`)
    }
  }
  /** Boot, the hourly timer and the retry run one at a time. */
  let running = false
  const exclusive = async (run: () => Promise<void>) => {
    running = true
    try { await run() } finally { running = false }
  }
  let retryArmed = false
  const armRetry = () => {
    if (retryArmed) return
    retryArmed = true
    timers.timeout(() => {
      retryArmed = false
      // A run in progress: skip this one and ask again later, or an hourly run (no pending check) would lose it.
      if (running) armRetry()
      else void exclusive(retry)
    }, TELEMETRY_RETRY_MS)
  }
  const sendClosed = async () => {
    await step('usage send', deps.send)
    await step('usage pending check', async () => {
      if (!retryArmed && await deps.pending()) armRetry()
    })
  }
  /** The retry only re-offers closed days already counted: no ping, no history rebuild, no partial. */
  const retry = (): Promise<void> => step('retry', async () => { if (await deps.enabled()) await sendClosed() })
  const sendToday = () => step('usage partial send', deps.sendToday)
  const tick = () => step('tick', async () => {
    if (!await deps.enabled()) { await deps.clear(); return }
    await step('ping', deps.ping)
    await step('harness count', deps.capture)
    await sendClosed()
    await sendToday()
  })
  const partial = () => step('hourly', async () => { if (await deps.enabled()) await sendToday() })
  let hours = 0
  timers.interval(() => {
    hours++
    if (running) return
    const full = hours >= TELEMETRY_TICK_MS / TELEMETRY_PARTIAL_MS
    if (full) hours = 0
    void exclusive(full ? tick : partial)
  }, TELEMETRY_PARTIAL_MS)
  return exclusive(tick)
}
