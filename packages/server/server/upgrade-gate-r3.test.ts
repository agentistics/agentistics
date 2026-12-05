/** r3 A1: the routes that WRITE upgrade state sit behind the same gates as the upgrade itself. */
import { describe, expect, test } from 'bun:test'
import { capabilityDenied, routeCapability } from './capability-guard'
import { capabilitiesFor } from './exposure'
import { buildHostAllowlist, hostGate } from './host-allow'

const local = capabilitiesFor('local', { exposure: undefined, allowLocalShell: false, tls: false })
const exposed = capabilitiesFor('public', { exposure: 'public', allowLocalShell: true, tls: true })

describe.each(['/api/upgrade/report', '/api/upgrade/dismiss'])('%s', path => {
  test('needs the capability POST /api/upgrade needs', () => {
    expect(routeCapability(path, 'POST')).toBe('localShell')
    expect(routeCapability(path, 'POST')).toBe(routeCapability('/api/upgrade', 'POST'))
  })
  test('is refused when localShell is off', () => {
    const needed = routeCapability(path, 'POST')
    expect(needed && capabilityDenied(needed, exposed)?.status).toBe(403)
  })
  test('is refused under a foreign Host', () => {
    const list = buildHostAllowlist({ hostname: 'box', interfaceAddresses: ['127.0.0.1'], ports: [47291], allowedOrigins: [], secureOrigin: null })
    expect(hostGate(path, 'evil.example:47291', list, local)?.status).toBe(421)
  })
})
