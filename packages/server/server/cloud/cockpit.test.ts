import { expect, test } from 'bun:test'
import { cockpitCloudLine, cockpitCloudUrl } from './cockpit'
import { cloudLaunched, setCloudLaunchedForTests } from './launch'
import { DEFAULT_ACCOUNT_URL } from './url'

test('the cockpit row states signed in, signed out or an unanswering service', () => {
  expect(cockpitCloudLine(null, 'en')).toEqual({ signedIn: false, line: 'service not answering' })
  expect(cockpitCloudLine({ ok: true, connected: false }, 'pt').line).toContain('entrar')
  expect(cockpitCloudLine({ ok: true, connected: true, machine: { name: 'box\u001b[31m', plan: { id: 'pro' } } }, 'en'))
    .toEqual({ signedIn: true, line: 'signed in · box[31m · pro' })
})

test('the cockpit row\'s URL: the default account page counts once launched, a bad configured URL does not', () => {
  // Nothing configured: the machine can still sign in at the one account page, so it has a row.
  expect(cockpitCloudUrl({}, {}, true)).toEqual({ ok: true, url: DEFAULT_ACCOUNT_URL })
  expect(cockpitCloudUrl({ AGENTISTICS_CLOUD_URL: 'https://c.example/' }, {}, true)).toEqual({ ok: true, url: 'https://c.example' })
  expect(cockpitCloudUrl({}, { cloud: { url: 'https://p.example' } }, true)).toEqual({ ok: true, url: 'https://p.example' })
  // A configured but unusable URL is never replaced by the default.
  expect(cockpitCloudUrl({ AGENTISTICS_CLOUD_URL: 'ftp://x' }, {}, true)?.ok).toBe(false)
})

test('before the launch the cockpit draws no Cloud row at all, whatever is configured', () => {
  expect(cloudLaunched()).toBe(false)
  expect(cockpitCloudUrl({}, {})).toBeNull()
  expect(cockpitCloudUrl({ AGENTISTICS_CLOUD_URL: 'https://c.example' }, { cloud: { url: 'https://p.example' } })).toBeNull()
  setCloudLaunchedForTests(true)
  try { expect(cockpitCloudUrl({}, {})?.ok).toBe(true) } finally { setCloudLaunchedForTests(null) }
  expect(cockpitCloudUrl({}, {})).toBeNull()
})
