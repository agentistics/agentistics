import { afterEach, beforeEach, expect, test } from 'bun:test'
import { CloudAsideBlock, CloudBanners, CloudChip, CloudHost } from './launchGated'
import { setCloudLaunchedForTests } from '../../lib/cloudLaunch'

beforeEach(() => setCloudLaunchedForTests(false))
afterEach(() => setCloudLaunchedForTests(null))

// Everything LC4 shows a person at the app level — the chip, the sign-in / recovery banners, the dialog
// host (whose title says "your account") and the aside block — is one of these four wrappers.
test('with the launch flag off, no app-level Cloud entry renders anything (owner order, 2026-12-17)', () => {
  expect(CloudChip({ lang: 'en' })).toBeNull()
  expect(CloudBanners({ lang: 'pt' })).toBeNull()
  expect(CloudHost({ lang: 'en' })).toBeNull()
  expect(CloudAsideBlock({ lang: 'pt', collapsed: false })).toBeNull()
})

test('with the flag on, each one renders its part', () => {
  setCloudLaunchedForTests(true)
  expect(CloudChip({ lang: 'en' })).not.toBeNull()
  expect(CloudBanners({ lang: 'en' })).not.toBeNull()
  expect(CloudHost({ lang: 'en' })).not.toBeNull()
  expect(CloudAsideBlock({ lang: 'en' })).not.toBeNull()
})
