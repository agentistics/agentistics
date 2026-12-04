/**
 * The boot guard of the runtime profile: refuse a contradictory configuration, otherwise write the
 * edge runtime's forced flags. Every entry point that serves runs it — `bin/cli.ts`, and through
 * `runtime-enforce.ts` the files `bun run dev` / `bun run watch` start directly.
 *
 * Idempotent: the compiled binary goes through both doors.
 */
import { applyRuntimeFlags, EXIT_RUNTIME_CONFLICT, resolveRuntime } from './runtime-profile'

export function enforceRuntimeAtBoot(env: Record<string, string | undefined> = process.env): void {
  const { profile, conflict } = resolveRuntime(env)
  if (conflict) {
    console.error(`[startup] refusing to start: ${conflict}`)
    process.exit(EXIT_RUNTIME_CONFLICT)
  }
  applyRuntimeFlags(profile, env)
}
