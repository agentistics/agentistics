/**
 * native-gate.ts — the NATIVE harness and the model PROVIDERS are experimental (owner decision,
 * 2026-10-03): visible and usable only when the central harness switch and experimental flag are on
 * (`agentop experimental enable` writes `AGENTISTICS_PROVIDER=1` at boot — `applyExperimental`).
 * ONE reading, here, for every surface:
 *
 * - the engine's native and provider routes answer 403 `experimental` (an engine that is present but
 *   gated — never the 404 `engine-absent` of a community build);
 * - `GET /api/engine` says `nativeExperimental`, which the web, the TUI and the MCP read;
 * - the projection query hides the native harness's figures (`agentistics`) and refuses to be asked
 *   for them by name.
 */
import { nativeHarnessVisible } from '@agentistics/core'
import { providerFlagOn } from './config'

/** The native runtime's harness id in the journal and the projections. */
export const NATIVE_HARNESS = 'agentistics'

/** The engine prefixes that belong to the native harness and the providers. */
export const NATIVE_PREFIXES = ['/api/runtime/sessions', '/api/provider'] as const

/** The HOST routes (not engine prefixes) that serve native sessions' own data — notes and filings
 *  keyed by their `ses_` ids. Gated like the prefixes (RE-QA r7 F1c); `native-gate.test.ts` keeps every
 *  index.ts route that names "native" in this list. */
export const NATIVE_HOST_ROUTES = ['/api/fleet/native-notes', '/api/tasks/native-filing', '/api/tasks/native-filings'] as const

export function nativeExperimentalOn(env: Record<string, string | undefined> = process.env): boolean {
  return nativeHarnessVisible(providerFlagOn(env))
}

export function flowsExperimentalOn(env: Record<string, string | undefined> = process.env): boolean {
  return env.AGENTISTICS_FLOWS === '1'
}

export const EXPERIMENTAL_SENTENCE = {
  en: 'The native Agentistics harness is still in development and is not available in this version.',
  pt: 'O harness nativo do Agentistics ainda está em desenvolvimento e não está disponível nesta versão.',
} as const

export const EXPERIMENTAL_REFUSAL = { error: 'experimental', sentence: EXPERIMENTAL_SENTENCE.en, sentencePt: EXPERIMENTAL_SENTENCE.pt } as const

/** The 403 for a native/provider path while the flag is off; `null` when the path is not one, or it is on. */
export function nativeGateRefusal(pathname: string, on: boolean): { status: 403; body: typeof EXPERIMENTAL_REFUSAL } | null {
  if (on) return null
  const native = NATIVE_PREFIXES.some(p => pathname === p || pathname.startsWith(p + '/'))
    || (NATIVE_HOST_ROUTES as readonly string[]).includes(pathname)
  return native ? { status: 403, body: EXPERIMENTAL_REFUSAL } : null
}
