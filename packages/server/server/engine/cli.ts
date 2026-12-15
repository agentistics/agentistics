/**
 * engine/cli.ts — the engine's verbs at the command line, and how the help names them.
 *
 * `agentop code`, `agentop provider` and `agentop ingest` are RECOGNISED by every build. With an
 * engine that offers the verb, it runs; without one, the verb answers in a sentence and exits 2 — an
 * unknown verb and a verb this build lacks are different facts, and printing "Unknown command" for
 * the second would tell a community user the documentation is wrong.
 */
import type { EngineCommand, EngineStatus } from '@agentistics/engine-api'
import { nativeHarnessVisible } from '@agentistics/core'
import { cliStrings, ENGINE_VERB_HELP, ENGINE_VERBS, type CliLang, type EngineVerb } from '../cli-i18n'
import { EXPERIMENTAL_SENTENCE, flowsExperimentalOn, nativeExperimentalOn } from '../native-gate'

/** The verbs that belong to the native harness and the providers — experimental. */
export const NATIVE_VERBS: readonly EngineVerb[] = ['code', 'provider']
export const FLOW_VERBS: readonly EngineVerb[] = ['flow']
/** J.5 D3: a maintainer's verb (the pre-commit / public-branch pack check) — listed in the help only where the engine offers it. */
export const MAINTAINER_VERBS: readonly EngineVerb[] = ['pack']

/** Exit code of a verb this build cannot run. Not 1 (a failure of the verb) — it never ran. */
export const ENGINE_ABSENT_EXIT = 2
export const BOOK_ABSENT_SENTENCE = 'book not available in this build'

export function isEngineVerb(command: string | undefined): command is EngineVerb {
  return (ENGINE_VERBS as readonly (string | undefined)[]).includes(command)
}

/**
 * PURE. The cleanup cycle runs with the experimental flag off (LIMPEZA.SEMPRE), so its off switch and its journal must be
 * reachable too: exactly `flow enable|disable ciclo-limpeza` and `flow limpeza [...]`. Every other `flow` form stays refused.
 */
export function isCleanupCycleFlowArgs(args: readonly string[]): boolean {
  const [sub, name, ...rest] = args
  if (sub === 'limpeza') return true
  return (sub === 'enable' || sub === 'disable') && name === 'ciclo-limpeza' && rest.length === 0
}

/**
 * PURE. A help request: `--help` or `-h` in ANY position. The engine answers it with usage and exit 0
 * before its own flag gate and runs nothing, so the host lets it through even with the flows flag off.
 */
export function isHelpRequest(args: readonly string[]): boolean {
  return args.some(a => a === '--help' || a === '-h')
}

/** PURE. What to do with an engine verb: run the command, or say why it cannot. */
export function resolveEngineVerb(
  verb: EngineVerb,
  status: EngineStatus,
  commands: readonly EngineCommand[],
  lang: CliLang,
  /** The native harness and providers may be used here (`native-gate.ts`, the experimental flag). */
  nativeOn = true,
  flowsOn = true,
  /** The verb's arguments: only the cleanup cycle's own switch verbs may run with the flows flag off. */
  args: readonly string[] = [],
): { run: EngineCommand } | { refuse: string } {
  const s = cliStrings(lang)
  if (verb === 'book' && (!status.present || !commands.some(c => c.verb === 'book'))) return { refuse: BOOK_ABSENT_SENTENCE }
  if (!status.present && FLOW_VERBS.includes(verb) && status.reason === 'community-build') {
    return { refuse: lang === 'pt' ? 'fluxos exigem o build oficial' : 'flows require the official build' }
  }
  // The hidden native harness is not advertised by a build that does not carry it: no "official
  // build", no download link, no word about what the verb would run.
  if (!status.present && !nativeHarnessVisible(nativeOn) && NATIVE_VERBS.includes(verb)) {
    return { refuse: lang === 'pt' ? `\`agentop ${verb}\` não está disponível nesta versão.` : `\`agentop ${verb}\` is not available in this version.` }
  }
  if (!status.present) return { refuse: s.engineVerbAbsent(verb, status.reason) }
  // `code` and `provider` ARE the native harness and the providers: experimental (owner decision
  // 2026-10-03), refused in one sentence naming the command that turns them on. `ingest` is not.
  if (!nativeHarnessVisible(nativeOn) && NATIVE_VERBS.includes(verb)) return { refuse: EXPERIMENTAL_SENTENCE[lang] }
  if (!flowsOn && FLOW_VERBS.includes(verb) && !isCleanupCycleFlowArgs(args) && !isHelpRequest(args)) return { refuse: lang === 'pt' ? 'experimental desligado: AGENTISTICS_FLOWS' : 'experimental disabled: AGENTISTICS_FLOWS' }
  const cmd = commands.find(c => c.verb === verb)
  return cmd ? { run: cmd } : { refuse: s.engineVerbNotProvided(verb) }
}

/** Loads the engine and runs (or refuses) the verb. Returns the exit code. */
export async function runEngineVerb(verb: EngineVerb, args: string[], lang: CliLang): Promise<number> {
  const { engine, engineStatus, loadEngine } = await import('./load')
  await loadEngine()
  const decided = resolveEngineVerb(verb, engineStatus(), engine()?.commands ?? [], lang, nativeExperimentalOn(), flowsExperimentalOn(), args)
  if ('refuse' in decided) {
    console.error(decided.refuse)
    return ENGINE_ABSENT_EXIT
  }
  return decided.run.run(args, {
    out: line => process.stdout.write(line.endsWith('\n') ? line : `${line}\n`),
    err: line => process.stderr.write(line.endsWith('\n') ? line : `${line}\n`),
  })
}

const NAME_COL = 16
const WRAP = 88

function wrap(text: string, first: string, indent: string): string[] {
  const out: string[] = []
  let line = first
  for (const word of text.split(/\s+/)) {
    if (line.length + word.length + 1 > WRAP && line.trim() !== first.trim()) {
      out.push(line.trimEnd())
      line = indent
    }
    line += (line.endsWith(' ') || line === '' ? '' : ' ') + word
  }
  out.push(line.trimEnd())
  return out
}

/**
 * PURE. The engine verbs' lines for `agentop --help`: the engine's own summary where it offers the
 * verb, else a one-liner marked `(official build)` — hiding the verbs would make the docs lie to a
 * community user. The native verbs are the exception: hidden while the experimental flag is off.
 */
export function engineHelpLines(commands: readonly EngineCommand[] | null, nativeOn = true, flowsOn = true): string[] {
  const lines: string[] = []
  for (const verb of ENGINE_VERBS) {
    // `code` and `provider` are the experimental native harness: with the flag off they are not
    // documented here at all, exactly as before v2.103 (the verb still answers, in its sentence).
    if (!nativeHarnessVisible(nativeOn) && NATIVE_VERBS.includes(verb)) continue
    if (!flowsOn && FLOW_VERBS.includes(verb)) continue
    const cmd = commands?.find(c => c.verb === verb)
    if (!cmd && MAINTAINER_VERBS.includes(verb)) continue
    const text = cmd ? cmd.summary.en : `${ENGINE_VERB_HELP[verb]} (official build)`
    lines.push(...wrap(text, `  ${verb.padEnd(NAME_COL - 2)}`, ' '.repeat(NAME_COL)))
  }
  return lines
}

/** The help's engine section for THIS build, loading the engine to ask what it offers. */
export async function engineHelpSection(): Promise<string> {
  const { engine, loadEngine } = await import('./load')
  await loadEngine({ log: () => {} })
  return engineHelpLines(engine()?.commands ?? null, nativeExperimentalOn(), flowsExperimentalOn()).join('\n')
}
