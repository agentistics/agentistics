import { expect, test } from 'bun:test'
import { cliTelemetryEvent, isOwnInvocation } from './remote'
import { readFileSync } from 'node:fs'

test('asking for the version is not a catalogued verb on any channel', () => {
  for (const flag of ['--version', '-v']) {
    expect(cliTelemetryEvent(flag, true)).toBeUndefined()
    expect(cliTelemetryEvent(flag, false)).toBeUndefined()
  }
})

test('verbs Agentistics runs on itself are not usage; the same verbs typed or run by an agent are', () => {
  expect(isOwnInvocation('journal', ['import', '--background'], false)).toBe(true)
  expect(isOwnInvocation('upgrade', [], true)).toBe(true)
  expect(isOwnInvocation('journal', ['import'], false)).toBe(false)
  expect(isOwnInvocation('journal', ['status'], false)).toBe(false)
  expect(isOwnInvocation('upgrade', [], false)).toBe(false)
  expect(isOwnInvocation('session', ['list'], true)).toBe(false)
})

test('the CLI entry point drops its own invocations and reads the real upgrade lock variable', () => {
  const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8')
  const cli = read('../../../server/bin/cli.ts')
  const lock = /UPGRADE_LOCK_ENV = '([A-Z_]+)'/.exec(read('../../../server/server/upgrade.ts'))![1]!
  expect(cli).toContain(`isOwnInvocation(command, args, process.env.${lock} !== undefined)`)
  expect(cli).toContain('own ? undefined : cliTelemetryEvent(')
})

test('hyphenated verbs are catalogued and automatic update checks are not human activity', () => {
  expect(cliTelemetryEvent('check-update', true)).toEqual({ name: 'cli.verbo.check_update', surface: 'agente' })
  expect(cliTelemetryEvent('setup-token', true)).toEqual({ name: 'cli.verbo.setup_token', surface: 'cli' })
  expect(cliTelemetryEvent('ci-push', false)).toEqual({ name: 'cli.verbo.ci_push', surface: 'agente' })
  expect(cliTelemetryEvent('unknown-private-argument', true)).toBeUndefined()
})
