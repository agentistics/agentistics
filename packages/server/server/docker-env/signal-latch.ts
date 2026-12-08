/**
 * DOCKER.AMBIENTES S2 — the launcher's signals, caught from BEFORE the first container exists.
 *
 * Most of the launcher's docker calls are synchronous, so a signal that lands during one is only delivered when
 * the event loop turns again. Without a handler it kills the process on the spot and the container just created is
 * left behind (`Created`, never started). The latch remembers it; `check()` turns the loop and says whether one
 * arrived, and the launcher then removes what it created and returns.
 */
const SIGNALS = { SIGHUP: 129, SIGINT: 130, SIGTERM: 143 } as const
export type LatchSignal = keyof typeof SIGNALS

export interface SignalLatch {
  /** Turn the event loop once (so a queued signal is delivered), then answer which signal arrived, if any. */
  check: () => Promise<LatchSignal | null>
  /** Call `fn` on the next signal — at once when one already arrived. Returns the unsubscribe. */
  onSignal: (fn: () => void) => () => void
  /** Remove the process handlers. */
  release: () => void
}

export const signalExitCode = (sig: LatchSignal): number => SIGNALS[sig]

export function signalLatch(target: Pick<NodeJS.Process, 'on' | 'off'> = process): SignalLatch {
  let hit: LatchSignal | null = null
  const listeners = new Set<() => void>()
  const handlers = (Object.keys(SIGNALS) as LatchSignal[]).map(sig => {
    const fn = () => { hit ??= sig; for (const l of listeners) l() }
    target.on(sig, fn)
    return [sig, fn] as const
  })
  return {
    check: async () => { await new Promise<void>(r => setTimeout(r, 10)); return hit },
    onSignal: fn => { listeners.add(fn); if (hit) fn(); return () => { listeners.delete(fn) } },
    release: () => { for (const [sig, fn] of handlers) target.off(sig, fn) },
  }
}
