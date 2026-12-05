import { FEATURE_BY_KEY, type FeatureName } from './catalog'

/**
 * A verb Agentistics ran on itself is not a use of it: the server's own `journal import --background`
 * and the detached auto-update (`upgrade` holding the update lock). Arguments are only read here.
 */
export function isOwnInvocation(command: string | undefined, args: readonly string[], upgradeLockHeld: boolean): boolean {
  if (command === 'journal') return args[0] === 'import' && args.includes('--background')
  return command === 'upgrade' && upgradeLockHeld
}

/**
 * Map only a command verb, never its arguments, to the closed catalogue. A flag such as `--version`
 * is not a catalogued verb, so it is never counted on any channel.
 */
export function cliTelemetryEvent(command: string | undefined, tty: boolean): { name: FeatureName; surface: 'cli' | 'agente' } | undefined {
  const verb = command === 'tui' ? 'start' : command ?? 'start'
  const name = `cli.verbo.${verb.replaceAll('-', '_')}` as FeatureName
  if (!FEATURE_BY_KEY.has(name)) return undefined
  return { name, surface: tty && verb !== 'check-update' ? 'cli' : 'agente' }
}

/** The TUI screens the catalogue counts, once per screen opened. */
export const TUI_SCREEN_FEATURES: Partial<Record<string, FeatureName>> = {
  services: 'tui.tela.servicos', sessions: 'tui.tela.sessoes', backup: 'tui.tela.backup', dashboard: 'tui.tela.painel', hardware: 'tui.tela.hardware',
  logs: 'tui.tela.logs', cheatsheet: 'tui.tela.atalhos', help: 'tui.tela.ajuda', contribute: 'tui.tela.contribuir',
}

/** Fire-and-forget local instrumentation. Arguments, paths and dynamic names are never copied. */
export async function trackRemote(base: string, name: FeatureName, surface: 'cli' | 'tui' | 'vscode' | 'agente', activeOnly = false): Promise<void> {
  if (!FEATURE_BY_KEY.has(name)) return
  try { await fetch(`${base}/api/telemetry/track`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ events: [{ name, surface, ...(activeOnly ? { activeOnly: true } : {}) }] }), signal: AbortSignal.timeout(1500) }) } catch { /* telemetry cannot fail a command */ }
}
