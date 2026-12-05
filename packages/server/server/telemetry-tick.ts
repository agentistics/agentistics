/**
 * When the anonymous telemetry runs. Each step is independent: a failed ping or harness count never holds back the
 * closed days, every failure is one log line (no payload, no id), and a day the receiver did not accept is offered
 * again after `TELEMETRY_RETRY_MS` instead of waiting for the next full tick. No IO of its own — `index.ts` hands in
 * the writer in `telemetry.ts`.
 */
export const TELEMETRY_TICK_MS = 6 * 60 * 60 * 1000
export const TELEMETRY_RETRY_MS = 15 * 60 * 1000

export interface TelemetryTickDeps {
  enabled(): Promise<boolean>
  clear(): Promise<void>
  ping(): Promise<unknown>
  capture(): Promise<void>
  send(): Promise<unknown>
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

/** Runs the boot tick now (the returned promise), then every 6 h, with a short retry while days are pending. */
export function startTelemetrySchedule(deps: TelemetryTickDeps, timers: TelemetryTimers = realTimers): Promise<void> {
  const step = async (name: string, run: () => Promise<unknown>) => {
    try { await run() } catch (err) {
      deps.log(`[telemetry] ${name} failed: ${(err instanceof Error ? err.message : String(err)).split('\n')[0]!.slice(0, 200)}`)
    }
  }
  let retryArmed = false
  const sendStep = async () => {
    await step('usage send', deps.send)
    await step('usage pending check', async () => {
      if (retryArmed || !await deps.pending()) return
      retryArmed = true
      timers.timeout(() => { retryArmed = false; void retry() }, TELEMETRY_RETRY_MS)
    })
  }
  /** The retry only re-offers what is already counted: no ping, no history rebuild. */
  const retry = () => step('retry', async () => { if (await deps.enabled()) await sendStep() })
  const tick = () => step('tick', async () => {
    if (!await deps.enabled()) { await deps.clear(); return }
    await step('ping', deps.ping)
    await step('harness count', deps.capture)
    await sendStep()
  })
  timers.interval(() => { void tick() }, TELEMETRY_TICK_MS)
  return tick()
}
