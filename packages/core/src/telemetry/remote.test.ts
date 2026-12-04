import { expect, test } from 'bun:test'
import { cliTelemetryEvent } from './remote'

test('hyphenated verbs are catalogued and automatic update checks are not human activity', () => {
  expect(cliTelemetryEvent('check-update', true)).toEqual({ name: 'cli.verbo.check_update', surface: 'agente' })
  expect(cliTelemetryEvent('setup-token', true)).toEqual({ name: 'cli.verbo.setup_token', surface: 'cli' })
  expect(cliTelemetryEvent('ci-push', false)).toEqual({ name: 'cli.verbo.ci_push', surface: 'agente' })
  expect(cliTelemetryEvent('unknown-private-argument', true)).toBeUndefined()
})
