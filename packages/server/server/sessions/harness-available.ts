/**
 * harness-available.ts — which assistants this machine can actually START.
 *
 * `SPAWN_SPECS` answers a different question: which harnesses agentop knows how to spawn AT ALL. A
 * harness with no spec is absent from every offer, and that part is already right. What was missing
 * is the second half — a spec says how to run `codex`, not that `codex` exists here — so the session
 * wizard listed all six on a machine with one installed, and picking one of the other five started
 * a tmux session that died on `command not found` behind a screen nobody was looking at.
 *
 * The rule was already written once, in `cli-hooks.ts`, for the skill it generates: a skill that
 * offers `codex` where no codex exists teaches a command that fails. It lives here now so the two
 * cannot drift — the same reason `task-reopen.ts` exists.
 *
 * WHEN NOTHING RESOLVES the answer is a FACT, not "unknown". This used to fall back to every
 * startable harness, on the reasoning that an empty wizard is indistinguishable from a broken one.
 * But zero assistants on a PATH is the signature of a broken PATH — a service started from a unit
 * that predates `Environment=PATH` sees systemd's minimal one — and offering all six there meant
 * every pick spawned a pane that died in the same second. So `ids` keeps the old fallback for the
 * callers that only need a list to TEACH (the skill `cli-hooks.ts` writes, from an interactive
 * shell), while `blind` says it happened, and the session wizard offers NOTHING and says why
 * (`cli-i18n`'s `sessNoHarnessOnPath`, naming the PATH). An empty list with a sentence is not a
 * broken wizard; a full list whose every entry fails is.
 */

import { hostWhich, resetHostWhich } from '../host-which'
import { adoptUserBinOnPath, searchPathHasAnyDir, userSearchPath } from './user-path'
import { HARNESS_ORDER, type HarnessId } from '@agentistics/core'
import { SPAWN_SPECS } from './spawn-spec'

/** Every harness agentop knows how to spawn, spec-derived and never a second hand-written list. */
export function startableHarnessIds(): HarnessId[] {
  return HARNESS_ORDER.filter(h => SPAWN_SPECS[h] !== null)
}

/**
 * Memoized, but only for `AVAILABILITY_TTL_MS`: the wizard asks on every mount and the skill on every
 * install, and `Bun.which` is a filesystem walk per harness. The first version kept the answer for the
 * life of the process on the reasoning that a CLI does not appear on PATH mid-process — but a person
 * installs one (kimi) while the server runs, and the wizard then offered nothing for it until a
 * restart. A short TTL keeps the walk off the hot path and lets the next ask after an install see it.
 */
export const AVAILABILITY_TTL_MS = 15_000
let cached: HarnessId[] | null = null
let cachedAt = 0
/** Set with `cached`: true when not one startable CLI resolved on this process's PATH. */
let blind = false

/**
 * The startable harnesses whose CLI is on PATH — or, when none of them are, all of them.
 *
 * `narrowed` says which of the two answers this is; `blind` says NONE resolved, which a caller that
 * STARTS something must treat as "offer nothing", never as "offer everything" — see the header.
 */
export function availableHarnesses(now: number = Date.now()): { ids: HarnessId[]; narrowed: boolean; blind: boolean } {
  if (cached === null || now - cachedAt >= AVAILABILITY_TTL_MS || now < cachedAt) {
    cachedAt = now
    adoptUserBinOnPath()
    const startable = startableHarnessIds()
    const installed = startable.filter(h => !!hostWhich(SPAWN_SPECS[h]!.bin, { PATH: userSearchPath(), negativeTtlMs: AVAILABILITY_TTL_MS }, now))
    cached = installed.length > 0 ? installed : startable
    blind = installed.length === 0
  }
  return { ids: cached, narrowed: cached.length !== startableHarnessIds().length, blind }
}

/**
 * What is installed here, in THREE states: a detection that RAN names what it found (finding nothing
 * means every assistant is uninstalled), and one that could NOT run (no directory of the search path
 * exists, or the walk threw) is `known: false` — nothing may be called installed or uninstalled.
 */
export type HarnessInstallation =
  | { known: true; installed: HarnessId[]; missing: HarnessId[] }
  | { known: false }

/**
 * The ONE reading the catalog's `installed` flag, the Usage accounts, `plan_limits`, the sign-in offer
 * and the spawn refusal share (an install is seen within `AVAILABILITY_TTL_MS`).
 */
export function harnessInstallation(now: number = Date.now()): HarnessInstallation {
  let found: ReturnType<typeof availableHarnesses>
  try {
    found = availableHarnesses(now)
    if (found.blind && !searchPathHasAnyDir()) return { known: false }
  } catch { return { known: false } }
  const installed = found.blind ? [] : found.ids
  return { known: true, installed, missing: startableHarnessIds().filter(h => !installed.includes(h)) }
}

/** The assistants KNOWN to have no CLI on this machine. Empty when the detection could not run. */
export function uninstalledHarnesses(now: number = Date.now()): HarnessId[] {
  const state = harnessInstallation(now)
  return state.known ? state.missing : []
}

/** The assistants nothing could be said about: every startable one when the detection could not run. */
export function unverifiedHarnesses(now: number = Date.now()): HarnessId[] {
  return harnessInstallation(now).known ? [] : startableHarnessIds()
}

/**
 * Forget what is installed — after an install or uninstall, and in tests that change PATH. The `which`
 * memo goes too: a "not found" answered while the install was running would otherwise outlive it.
 */
export function resetHarnessAvailability(): void {
  resetHostWhich()
  cached = null
  cachedAt = 0
  blind = false
}
