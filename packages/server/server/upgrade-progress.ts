/**
 * upgrade-progress.ts — PURE: what an in-flight `agentop upgrade` says about itself, so the page
 * that started it can narrate REAL progress instead of a spinner.
 *
 * The upgrade runs DETACHED (see `upgrade-web.ts`): the server that spawned it cannot observe it,
 * and is in fact killed by it. So the child writes one small JSON file at every stage it really
 * reaches — `upgrade-progress.json` under the data dir — and `GET /api/upgrade/status` reads it
 * back. The file is a statement by the process doing the work, never an estimate: a stage absent
 * from it was not reached, and the download fraction is bytes received over the `content-length`
 * GitHub sent (absent when GitHub sent none, and then the page draws no percentage at all).
 *
 * The stage after `restarting` is not written here at all: once the service is bounced, the one
 * fact that matters is `/api/version` answering the target version, which the page polls itself.
 */

import { homedir } from 'node:os'
import { sanitizeUpgradeText as redactUpgradeText } from '@agentistics/core'

export const UPGRADE_STAGES = ['checking', 'downloading', 'verifying', 'swapping', 'restarting', 'done', 'failed'] as const
export type UpgradeStage = (typeof UPGRADE_STAGES)[number]

export interface UpgradeProgress {
  stage: UpgradeStage
  /** The version being installed; blank while still `checking`. */
  version: string
  /** Bytes received so far — only while `downloading`. */
  received?: number
  /** Total bytes, when the server sent a `content-length`. */
  total?: number
  /** Updater failure detail — only on `failed`. Sanitized before leaving the server. */
  reason?: string
  /** Set when the PAGE reported the failure (not the updater) — the page words it itself. */
  kind?: UpgradeFailureKind
  /** Set when this record belongs to an attempt started from the page. */
  attempt?: string
  failureId?: string
  /** Epoch ms of the write. */
  at: number
}

export const UPGRADE_FAILURE_KINDS = ['refused', 'unreachable', 'wait'] as const
export type UpgradeFailureKind = (typeof UPGRADE_FAILURE_KINDS)[number]
export const isFailureKind = (v: unknown): v is UpgradeFailureKind => (UPGRADE_FAILURE_KINDS as readonly unknown[]).includes(v)

/** The id a page gives its attempt: `page-<start ms>-<n>`. */
export const PAGE_ATTEMPT = /^page-\d{1,15}(-\d{1,9})?$/

/** `[ms, n]` of a page or server (`<ms>`) attempt id; `null` when the id says nothing about order. */
function attemptOrder(attempt: string | undefined): [number, number] | null {
  const m = /^(?:page-)?(\d+)(?:-(\d+))?$/.exec(attempt ?? '')
  return m ? [Number(m[1]), Number(m[2] ?? 0)] : null
}

/** Whether the stored record belongs to a LATER attempt than the one reporting. */
export function reportIsStale(stored: string | undefined, reported: string): boolean {
  const s = attemptOrder(stored), r = attemptOrder(reported)
  return !!s && !!r && (s[0] - r[0] || s[1] - r[1]) > 0
}

/** Room for a path plus a command to run (`sudo mv <tmp> <bin>`). */
const REASON_MAX = 600

/** The shared redactor (core), told this machine's home folder. */
export function sanitizeUpgradeText(text: string, home = homedir()): string {
  return redactUpgradeText(text, home)
}

/** A record older than this describes an upgrade that is not running any more. */
export const PROGRESS_STALE_MS = 15 * 60_000

const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0

/** Total: anything that is not a well-formed record reads as "no upgrade has said anything". */
export function parseUpgradeProgress(raw: string | null | undefined): UpgradeProgress | null {
  if (!raw) return null
  let o: unknown
  try { o = JSON.parse(raw) } catch { return null }
  if (!o || typeof o !== 'object') return null
  const r = o as Record<string, unknown>
  if (typeof r.stage !== 'string' || !(UPGRADE_STAGES as readonly string[]).includes(r.stage)) return null
  if (typeof r.version !== 'string' || !isCount(r.at)) return null
  const out: UpgradeProgress = { stage: r.stage as UpgradeStage, version: r.version, at: r.at }
  if (isCount(r.received)) out.received = r.received
  if (isCount(r.total) && r.total > 0) out.total = r.total
  if (typeof r.reason === 'string' && r.stage === 'failed') out.reason = r.reason.slice(0, REASON_MAX)
  if (r.stage === 'failed' && isFailureKind(r.kind)) out.kind = r.kind
  if (typeof r.attempt === 'string' && r.attempt) out.attempt = r.attempt.slice(0, 40)
  if (r.stage === 'failed' && typeof r.failureId === 'string' && r.failureId) out.failureId = r.failureId.slice(0, 100)
  return out
}

/**
 * Running records expire; the last failure remains until another attempt replaces it. Secrets and
 * the user's home prefix are removed from its detail before it leaves the server.
 */
export function progressForWire(p: UpgradeProgress | null, now: number, current?: string): UpgradeProgress | null {
  if (!p) return null
  // A `failed` record for the very version this server RUNS is not a failure the page can act on:
  // whatever went wrong, the thing it tried to install is installed and answering. Showing "the
  // update did not finish" over it contradicts the version number on the same screen.
  if (p.stage === 'failed' && current !== undefined && p.version === current) return null
  if ((p.stage !== 'failed' && now - p.at > PROGRESS_STALE_MS) || p.at - now > 60_000) return null
  // Records written by an older version carry the raw text.
  return p.reason ? { ...p, reason: sanitizeUpgradeText(p.reason) } : p
}

/**
 * Throttle for the download stage: write when the fraction moved by at least 2 points or a quarter
 * second passed. A 140 MB body arrives in thousands of chunks; one write per chunk is thousands of
 * writes for a bar a person reads at a glance.
 */
export function shouldWriteDownload(last: { received: number; at: number } | null, received: number, total: number | undefined, now: number): boolean {
  if (!last) return true
  if (now - last.at >= 250) return true
  if (total && total > 0) return (received - last.received) / total >= 0.02
  return false
}

// ── The check of a downloaded binary (`probeBinary` in upgrade.ts runs it) ──────────────────────
//
// It used to be one 20 s run with stderr thrown away behind an empty `catch`, so every way of
// failing produced one sentence and a good download was refused (2026-12-07, Linux and macOS).
// Measured cause: `--version` loaded the engine, which read 49.303 stored flow runs — 4,5 to 11,5 s
// on a quiet machine, past 20 s on a busy one. `cli.ts` no longer loads it for this question.

/** The check runs twice (the staged file, then the installed one) and BOTH rounds together stay under
 *  `PROBE_TOTAL_MAX_MS`, well inside the page's own wait (`UPGRADE_WAIT_MS`, 4 min) with the download
 *  and the restart still to fit. The very first run is the slow one (a cold file, macOS's first-launch
 *  scan), so it gets the most time. */
export const PROBE_TOTAL_MAX_MS = 150_000
export const PROBE_LIMITS_MS: readonly number[] = [60_000, 20_000, 20_000]
export const PROBE_WAITS_MS: readonly number[] = [1_000, 4_000]
/** After the swap the same bytes already ran once: shorter, and the rollback still has time. */
export const PROBE_AFTER_SWAP_LIMITS_MS: readonly number[] = [20_000, 10_000]
export const PROBE_AFTER_SWAP_WAITS_MS: readonly number[] = [1_000]
/** How long each run's output may still be drained after the process ended. */
export const PROBE_DRAIN_MS = 1_000

/** PURE. The longest one round can take. */
export function probeWorstCaseMs(limits: readonly number[], waits: readonly number[]): number {
  return [...limits, ...waits].reduce((a, b) => a + b, limits.length * PROBE_DRAIN_MS)
}

export type ProbeFailureKind = 'spawn' | 'timeout' | 'signal' | 'exit' | 'silent' | 'version'

export interface ProbeFailure {
  kind: ProbeFailureKind
  /** One line for the log: the error code, exit code or signal, and the last stderr line. */
  detail: string
  ms: number
}

export type ProbeResult =
  | { ok: true; found: string; attempts: number }
  | { ok: false; found: string | null; attempts: number; failure: ProbeFailure }

/** The last thing the binary said on stderr — never the whole stream, never the environment. */
export function lastLine(text: string): string {
  const lines = text.replace(/\x1b\[[0-9;]*m/g, '').split('\n').map(l => l.trim()).filter(Boolean)
  return (lines.at(-1) ?? '').slice(0, 200)
}

/**
 * The failure as recorded. The `[kind]` tag is what the page words in the reader's language
 * (`UpgradeOverlay.tsx`), and no word here may read as a download or network failure.
 */
export function probeFailureReason(result: Extract<ProbeResult, { ok: false }>, expected: string): string {
  const { failure, attempts } = result
  const detail = failure.kind === 'version' ? `${failure.detail}, expected v${expected}` : failure.detail
  return `new version check failed [${failure.kind}]: ${detail}${attempts > 1 ? ` (${attempts} attempts)` : ''}`
}
