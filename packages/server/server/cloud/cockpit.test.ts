import { expect, test } from 'bun:test'
import { cockpitCloudLine } from './cockpit'

test('the cockpit row states signed in, signed out or an unanswering service', () => {
  expect(cockpitCloudLine(null, 'en')).toEqual({ signedIn: false, line: 'service not answering' })
  expect(cockpitCloudLine({ ok: true, connected: false }, 'pt').line).toContain('entrar')
  expect(cockpitCloudLine({ ok: true, connected: true, machine: { name: 'box\u001b[31m', plan: { id: 'pro' } } }, 'en'))
    .toEqual({ signedIn: true, line: 'signed in · box[31m · pro' })
})
