/**
 * provision-trace.ts — WHERE the time goes between "Nova sessão" and a session that is ready.
 *
 * One trace per spawn request, carried by `AsyncLocalStorage` so every layer the request passes through
 * (the route, the account choice, the filing, `spawnManaged`, the structured backend, the driver start)
 * can MARK a step without a parameter threaded through six signatures. A mark outside a trace is a no-op,
 * so a CLI spawn, a reopen sweep or a test pays nothing.
 *
 * The finished trace is ONE structured log line (`[provision] {json}`): the steps in order, each with the
 * milliseconds since the request began, plus the route the spawn took and — when it did not take the
 * structured one — WHY. This is the measurement the owner's "Iniciando… for a long time" needs, and the
 * same steps are the events a provisioning screen can show (`steps` is already in reading order).
 */

import { AsyncLocalStorage } from 'node:async_hooks'

/** The provisioning steps, in the order a fresh web spawn reaches them. */
export const PROVISION_STEPS = [
  'request',
  'account',
  'filing',
  'gate',
  'plan',
  'spawn',
  'route',
  'driver-prepare',
  'driver-env',
  'driver-start',
  'retry',
  'spawned',
  'settled',
  'done',
] as const
export type ProvisionStep = typeof PROVISION_STEPS[number]

export interface ProvisionMark { step: ProvisionStep; ms: number; detail?: string }

export interface ProvisionTrace {
  /** The managed id, once `spawnManaged` minted it. */
  id?: string
  harness?: string
  origin?: string
  /** `structured` | `acp-legacy` | `tmux` — the road the spawn took. */
  route?: string
  /** Why the spawn did NOT run structured (absent when it did). Always set when a web spawn lands on tmux. */
  fallbackReason?: string
  startedMs: number
  marks: ProvisionMark[]
  ok?: boolean
}

const store = new AsyncLocalStorage<ProvisionTrace>()

/** PURE. A new, empty trace started at `now`. */
export function newTrace(now: number, init: Partial<Pick<ProvisionTrace, 'harness' | 'origin'>> = {}): ProvisionTrace {
  return { startedMs: now, marks: [{ step: 'request', ms: 0 }], ...init }
}

/** PURE. Record `step` on `t` at `now` (milliseconds since the trace began). */
export function markOn(t: ProvisionTrace, step: ProvisionStep, now: number, detail?: string): void {
  t.marks.push({ step, ms: Math.max(0, now - t.startedMs), ...(detail ? { detail } : {}) })
}

/**
 * PURE. How long each step took: the gap from the previous mark. The step whose gap is largest is the
 * bottleneck of this one spawn.
 */
export function stepDurations(t: Pick<ProvisionTrace, 'marks'>): Array<{ step: ProvisionStep; ms: number }> {
  const out: Array<{ step: ProvisionStep; ms: number }> = []
  for (let i = 1; i < t.marks.length; i++) out.push({ step: t.marks[i]!.step, ms: t.marks[i]!.ms - t.marks[i - 1]!.ms })
  return out
}

/** PURE. The one log line a finished trace becomes. */
export function traceLine(t: ProvisionTrace): string {
  const total = t.marks.length ? t.marks[t.marks.length - 1]!.ms : 0
  return `[provision] ${JSON.stringify({ ...t, totalMs: total, steps: stepDurations(t) })}`
}

/** The trace of the request running now, or undefined outside one. */
export function currentTrace(): ProvisionTrace | undefined { return store.getStore() }

/** Mark a step on the current trace (no-op outside one). */
export function provisionMark(step: ProvisionStep, detail?: string): void {
  const t = store.getStore()
  if (t) markOn(t, step, Date.now(), detail)
}

/** Annotate the current trace (no-op outside one). */
export function provisionNote(patch: Partial<Pick<ProvisionTrace, 'id' | 'harness' | 'origin' | 'route' | 'fallbackReason'>>): void {
  const t = store.getStore()
  if (t) Object.assign(t, patch)
}

/** Run `fn` inside a fresh trace and log it when `fn` settles (resolved or thrown). */
export async function withProvisionTrace<T>(
  init: Partial<Pick<ProvisionTrace, 'harness' | 'origin'>>,
  fn: () => Promise<T>,
  okOf: (v: T) => boolean = () => true,
  log: (line: string) => void = line => console.log(line),
): Promise<T> {
  const t = newTrace(Date.now(), init)
  try {
    const v = await store.run(t, fn)
    t.ok = okOf(v)
    return v
  } catch (e) {
    t.ok = false
    throw e
  } finally {
    markOn(t, 'done', Date.now())
    log(traceLine(t))
  }
}
