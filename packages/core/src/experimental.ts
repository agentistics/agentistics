/**
 * The experimental features — ONE table, and the arithmetic of "is it on, and why".
 *
 * Each entry is a real feature flag (an `AGENTISTICS_*` variable that a module reads to decide
 * whether a whole subsystem runs), not a tuning knob: a poll interval or a path override is not
 * experimental, it is configuration. A new experimental feature joins by adding ONE row here.
 *
 * `preferences.experimental === true` turns every row on at server start by writing the row's own
 * variable into the environment BEFORE the modules that read it load (`applyExperimental`). An
 * EXPLICIT variable always wins, in either direction — `AGENTISTICS_JOURNAL=0` keeps the journal off
 * even with the preference on — and `resolveExperimental` says so, so `status` can name the reason.
 *
 * **Absent reads as OFF**: with the preference unset or false and no variable, nothing changes.
 */

import { nativeHarnessVisible } from './types'

export interface ExperimentalFeature {
  /** Stable id, used by the CLI and the API. */
  id: string
  /** The environment variable the feature's own code reads. */
  env: string
  /** What the variable must read for the feature to be on — the feature's OWN parser, mirrored. */
  isOn: (raw: string | undefined) => boolean
  /**
   * ON when no variable decides (the journal and the projections, since the backfill item): only an
   * explicit negative turns it off. Absent means opt-in, as before.
   */
  defaultOn?: boolean
  /**
   * A default-ON feature the global switch can still turn OFF: an EXPLICIT `preferences.experimental
   * === false` writes `<env>=0` (`applyExperimental`), so the escape hatch stays. Absent preference
   * leaves the default ON.
   */
  offByPreference?: boolean
  description: { en: string; pt: string }
}

/** The affirmative spellings `JOURNAL_ENABLED` and `projectionsEnabled` accept. */
const truthy = (raw: string | undefined): boolean =>
  ['1', 'true', 'on', 'yes'].includes((raw ?? '').trim().toLowerCase())

/** A default-on feature's parser: absent or blank is ON, and anything but an affirmative is OFF. */
export const onUnlessOff = (raw: string | undefined): boolean => (raw ?? '').trim() === '' || truthy(raw)

export const EXPERIMENTAL_FEATURES: readonly ExperimentalFeature[] = [
  {
    id: 'provider',
    env: 'AGENTISTICS_PROVIDER',
    // `providerFlagOn` (server/config.ts) accepts only '1'.
    isOn: raw => raw === '1',
    description: {
      en: 'Native runtime: model-provider credentials and the `agentop provider` commands.',
      pt: 'Runtime nativo: credenciais de provedores de modelo e os comandos `agentop provider`.',
    },
  },
  {
    id: 'journal',
    env: 'AGENTISTICS_JOURNAL',
    isOn: onUnlessOff,
    defaultOn: true,
    description: {
      en: 'Durable event journal: every build also feeds a local SQLite journal (shadow writer).',
      pt: 'Journal durável de eventos: cada build também alimenta um journal SQLite local (shadow writer).',
    },
  },
  {
    id: 'projections',
    env: 'AGENTISTICS_PROJECTIONS',
    isOn: onUnlessOff,
    defaultOn: true,
    description: {
      en: 'Projections: runtime metrics folded from the journal into a local store.',
      pt: 'Projeções: métricas de runtime derivadas do journal num armazenamento local.',
    },
  },
  {
    id: 'adapter-chat',
    env: 'AGENTISTICS_ADAPTER_CHAT',
    // DEFAULT ON since F4.A (ENGINE.MAP 13 §Phase 4): every harness's chat comes from the engine's
    // channel. The variable stays as the override that turns it OFF (`AGENTISTICS_ADAPTER_CHAT=0`).
    isOn: onUnlessOff,
    defaultOn: true,
    offByPreference: true,
    description: {
      en: 'Session chat from the engine\'s chat channel (one reader per transcript, live text and state) instead of the host\'s own readers, for every harness whose integration serves it.',
      pt: 'Chat das sessões pelo canal de chat do engine (um leitor por transcrição, texto ao vivo e estado) em vez dos leitores do próprio host, para todo harness cuja integração o oferece.',
    },
  },
  {
    id: 'chat-history-engine',
    env: 'AGENTISTICS_CHAT_HISTORY_ENGINE',
    // Opt-in: the history/search read of the engine's chat channel (V-READ) has not been verified in
    // a live session yet, so it must not ride the default-ON `adapter-chat` flag to every user.
    isOn: raw => raw === '1',
    description: {
      en: 'Chat history and search read in a new way that loads older messages a little at a time (Claude Code and OpenCode).',
      pt: 'Histórico e busca do chat lidos de um jeito novo, que carrega as mensagens antigas aos poucos (Claude Code e OpenCode).',
    },
  },
  {
    id: 'multi-account',
    env: 'AGENTISTICS_MULTI_ACCOUNT',
    // ON by default since 2026-10-28 (owner report: a fresh Mac could not add a second login and the
    // screen only said the feature was off). Same reversal as adapter-chat/shell/editor: the SECURITY
    // gate is unchanged — the login routes sit behind `localShell` in capability-guard.ts — so this
    // switch only NARROWS it: `AGENTISTICS_MULTI_ACCOUNT=0` or `preferences.experimental === false`.
    isOn: onUnlessOff,
    defaultOn: true,
    offByPreference: true,
    description: {
      en: 'Several accounts per harness at the same time: separate login folders, signed in from the app.',
      pt: 'Várias contas por harness ao mesmo tempo: pastas de login separadas, com a entrada feita pelo app.',
    },
  },
  {
    id: 'flows',
    env: 'AGENTISTICS_FLOWS',
    // Deterministic flows are deliberately opt-in, even when the global experimental preference is on.
    isOn: raw => raw === '1',
    description: {
      en: 'Experimental deterministic flows for checking workers and previewing safe cleanup.',
      pt: 'Fluxos determinísticos experimentais para conferir workers e simular uma limpeza segura.',
    },
  },
  {
    id: 'docker-env',
    env: 'AGENTISTICS_DOCKER_ENV',
    // Opt-in like flows: Docker as a worker's environment is suggested, never started for anyone who did not ask.
    isOn: raw => raw === '1',
    description: {
      en: 'Docker as the worker environment: detects Docker, suggests it (or its installation) and records the choice. Once you choose Docker, `agentop run --rm -- <command>` runs each command in its own disposable container (no network, only the project folder, without its credential files); anything it cannot isolate safely falls back to the isolated namespace.',
      pt: 'Docker como ambiente do worker: detecta o Docker, sugere usá-lo (ou instalá-lo) e guarda a escolha. Depois que você escolhe Docker, `agentop run --rm -- <comando>` roda cada comando no seu próprio contêiner descartável (sem rede, só a pasta do projeto, sem os arquivos de credencial dela); o que não puder ser isolado com segurança cai no namespace isolado.',
    },
  },
]

export type ExperimentalSource =
  /** The variable is set and decides, in either direction. */
  | 'env'
  /** No variable; the preference turned it on. */
  | 'preference'
  /** No variable, no preference. */
  | 'default'

export interface ExperimentalStatus {
  id: string
  env: string
  on: boolean
  source: ExperimentalSource
  /** The preference asked for it ON but an explicit variable keeps it off. */
  overridden: boolean
  /** The variable's raw value when it is set (`undefined` otherwise). */
  envValue: string | undefined
}

type Env = Record<string, string | undefined>

/** Records which variables `applyExperimental` wrote, so the same process (and its children) can
 *  tell "the preference set this" from "somebody exported this" — only the second is an override. */
export const EXPERIMENTAL_APPLIED_ENV = 'AGENTISTICS_EXPERIMENTAL_APPLIED'

/** Records which variables `applyExperimental` wrote as `0` (a default-ON feature the switch turned off). */
export const EXPERIMENTAL_APPLIED_OFF_ENV = 'AGENTISTICS_EXPERIMENTAL_APPLIED_OFF'

const appliedOffIds = (env: Env): string[] => (env[EXPERIMENTAL_APPLIED_OFF_ENV] ?? '').split(',').filter(Boolean)

const appliedIds = (env: Env): string[] => (env[EXPERIMENTAL_APPLIED_ENV] ?? '').split(',').filter(Boolean)

/** A variable counts as explicit when it is set to anything non-blank. */
const explicit = (raw: string | undefined): raw is string => raw !== undefined && raw.trim() !== ''

export function resolveExperimental(preference: boolean | undefined, env: Env): ExperimentalStatus[] {
  return EXPERIMENTAL_FEATURES.map(f => {
    const raw = env[f.env]
    const writtenByUs = (appliedIds(env).includes(f.id) && raw === '1')
      || (appliedOffIds(env).includes(f.id) && raw === '0')
    if (explicit(raw) && !writtenByUs) {
      const on = f.isOn(raw)
      return { id: f.id, env: f.env, on, source: 'env' as const, overridden: preference === true && !on, envValue: raw }
    }
    if (preference === false && f.offByPreference) {
      return { id: f.id, env: f.env, on: false, source: 'preference' as const, overridden: false, envValue: undefined }
    }
    return preference === true
      ? { id: f.id, env: f.env, on: true, source: 'preference' as const, overridden: false, envValue: undefined }
      : { id: f.id, env: f.env, on: f.defaultOn === true, source: 'default' as const, overridden: false, envValue: undefined }
  })
}

/**
 * Is one feature on in this environment: an explicit variable decides, otherwise its default. The ONE
 * reading every module uses (`JOURNAL_ENABLED`, `projectionsEnabled`), so the table and the code
 * cannot disagree.
 */
export function featureOn(id: string, env: Env = process.env): boolean {
  const f = EXPERIMENTAL_FEATURES.find(x => x.id === id)
  if (!f) return false
  const raw = env[f.env]
  return explicit(raw) ? f.isOn(raw) : f.defaultOn === true
}

/**
 * Write the variable of every feature the preference turns on and no explicit variable decides.
 * Mutates `env` and returns the ids it set. With the preference off or absent it touches NOTHING —
 * the byte-identical-when-off guarantee lives here.
 */
export function applyExperimental(preference: boolean | undefined, env: Env): string[] {
  if (preference === false) {
    const off: string[] = []
    for (const f of EXPERIMENTAL_FEATURES) {
      if (!f.offByPreference || (explicit(env[f.env]) && !appliedOffIds(env).includes(f.id))) continue
      env[f.env] = '0'
      off.push(f.id)
    }
    if (off.length > 0) env[EXPERIMENTAL_APPLIED_OFF_ENV] = off.join(',')
    return []
  }
  if (preference !== true) return []
  const applied: string[] = []
  for (const f of EXPERIMENTAL_FEATURES) {
    if (explicit(env[f.env]) && !appliedIds(env).includes(f.id) && !appliedOffIds(env).includes(f.id)) continue
    env[f.env] = '1'
    applied.push(f.id)
  }
  if (applied.length > 0) env[EXPERIMENTAL_APPLIED_ENV] = applied.join(',')
  delete env[EXPERIMENTAL_APPLIED_OFF_ENV]
  return applied
}

/** Set while autonomous mode is what turned the flows on; holds the value to restore ('' = was unset). */
export const AUTONOMOUS_FLOWS_PRIOR_ENV = 'AGENTISTICS_FLOWS_PRIOR'

/**
 * AUTONOMOUS MODE turns the deterministic flows on by default — they are what keeps work moving
 * while nobody is asking permission. An EXPLICIT `AGENTISTICS_FLOWS` (either way) always wins, and
 * switching autonomous mode off restores exactly what was there before. Pure over `env`; returns
 * whether it changed anything.
 */
export function applyAutonomousFlows(active: boolean, env: Env): boolean {
  const marked = env[AUTONOMOUS_FLOWS_PRIOR_ENV] !== undefined
  if (active) {
    if (marked) return false
    if (explicit(env.AGENTISTICS_FLOWS)) return false
    env[AUTONOMOUS_FLOWS_PRIOR_ENV] = ''
    env.AGENTISTICS_FLOWS = '1'
    return true
  }
  if (!marked) return false
  const prior = env[AUTONOMOUS_FLOWS_PRIOR_ENV]!
  if (prior === '') delete env.AGENTISTICS_FLOWS
  else env.AGENTISTICS_FLOWS = prior
  delete env[AUTONOMOUS_FLOWS_PRIOR_ENV]
  return true
}

/** The feature that IS the native runtime: it exists only while the central native-harness switch is on. */
export const NATIVE_RUNTIME_FEATURE_ID = 'provider'

/**
 * The rows a SURFACE may list. While the central native switch is OFF the native runtime is not
 * announced at all (no row, no variable name, no on/switchable state) — owner, 2026-12-01.
 */
export function surfacedExperimental<T extends { id: string }>(rows: readonly T[]): T[] {
  return nativeHarnessVisible(true) ? [...rows] : rows.filter(r => r.id !== NATIVE_RUNTIME_FEATURE_ID)
}
