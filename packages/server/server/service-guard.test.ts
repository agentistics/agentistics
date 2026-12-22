/**
 * service-guard.test.ts — E-PUB-1: the route table of the edge runtime. Pure: it walks the table
 * (the way `host-allow.test.ts` walks the capability table), so a route added there is covered by
 * having been added, including a sub-path nobody has written yet under every prefix.
 */
import { describe, expect, test } from 'bun:test'
import { HARNESS_ORDER } from '@agentistics/core'
import {
  harnessOutOfScope,
  registeredServiceRoutes,
  serviceDenied,
  serviceForRoute,
  servicesFor,
  type ServiceName,
} from './runtime-profile'

const FULL = servicesFor('full', {})
const EDGE = servicesFor('edge', {})

/** A path under a prefix that no route has ever used. */
const invented = (prefix: string) => `${prefix}/never-written-yet/deeper`

describe('the service route table', () => {
  test('registers every route named by the design', () => {
    const expected: Array<[string, ServiceName]> = [
      ['/api/browser', 'browser'],
      ['/api/shell', 'terminals'],
      ['/api/fleet/stream', 'terminals'],
      ['/api/fleet/input', 'terminals'],
      ['/api/fleet/resize', 'terminals'],
      ['/api/exec', 'terminals'],
      ['/api/chat-tty', 'foreignHarnesses'],
      ['/api/chat-harnesses', 'foreignHarnesses'],
      ['/api/claude-sessions', 'foreignHarnesses'],
      ['/api/codex-sessions', 'foreignHarnesses'],
      ['/api/gemini-sessions', 'foreignHarnesses'],
      ['/api/copilot-sessions', 'foreignHarnesses'],
      ['/api/nay-sessions', 'foreignHarnesses'],
      ['/api/projects-list', 'foreignHarnesses'],
      ['/api/billing/detect', 'foreignHarnesses'],
      ['/api/plan-limits', 'foreignHarnesses'],
      ['/api/journal/import', 'foreignHarnesses'],
      ['/api/fleet/transcribe', 'stt'],
      ['/api/clean', 'housekeeping'],
      ['/api/upgrade', 'updateCheck'],
    ]
    for (const [path, service] of expected) expect({ path, service: serviceForRoute(path) }).toEqual({ path, service })
  })

  test('the attach ticket is a terminal on GET and a chat attachment upload on POST', () => {
    expect(serviceForRoute('/api/fleet/attach', 'GET')).toBe('terminals')
    expect(serviceForRoute('/api/fleet/attach')).toBe('terminals') // no method: the stricter answer
    expect(serviceForRoute('/api/fleet/attach', 'POST')).toBeNull()
  })

  test('what the edge keeps on is not in the table', () => {
    for (const path of [
      '/api/fleet', '/api/fleet/new', '/api/fleet/nay', '/api/fleet/spawn', '/api/fleet/act', '/api/fleet/chat',
      '/api/fleet/chat-stream', '/api/fleet/events', '/api/fleet/closed', '/api/tasks', '/api/health', '/api/data',
      '/api/session', '/api/vault', '/api/preferences', '/api/session-message',
    ]) expect({ path, service: serviceForRoute(path, 'POST') }).toEqual({ path, service: null })
  })

  test('a name that merely starts like a prefix is not under it', () => {
    expect(serviceForRoute('/api/shellfish')).toBeNull()
    expect(serviceForRoute('/api/browser-x')).toBeNull()
    expect(serviceForRoute('/api/clean-up')).toBeNull()
  })

  test('walks every registered route: edge refuses it with 403 service_disabled, full lets it through', async () => {
    const routes = registeredServiceRoutes()
    expect(routes.length).toBeGreaterThan(15)
    for (const r of routes) {
      const paths = r.match === 'prefix' ? [r.path, invented(r.path)] : [r.path]
      for (const path of paths) {
        for (const method of ['GET', 'POST']) {
          if (r.method && r.method !== method) continue
          const service = serviceForRoute(path, method)
          expect({ path, method, service }).toEqual({ path, method, service: r.service })
          const denied = serviceDenied(service!, EDGE, 'edge')
          expect({ path, status: denied?.status }).toEqual({ path, status: 403 })
          expect(await denied!.json()).toEqual({ error: 'service_disabled', service: r.service, profile: 'edge' })
          expect({ path, denied: serviceDenied(service!, FULL, 'full') }).toEqual({ path, denied: null })
        }
      }
    }
  })

  test('speech to text follows its own switch: on once the edge opts in', () => {
    const optedIn = servicesFor('edge', { AGENTISTICS_EDGE_STT: '1' })
    expect(serviceDenied('stt', optedIn, 'edge')).toBeNull()
    expect(serviceDenied('stt', EDGE, 'edge')?.status).toBe(403)
  })

  test('the full profile changes nothing: every service is on, so no route is ever refused', () => {
    for (const r of registeredServiceRoutes()) expect(serviceDenied(r.service, FULL, 'full')).toBeNull()
    expect(FULL.harnessScope).toEqual(HARNESS_ORDER)
    for (const id of HARNESS_ORDER) expect(harnessOutOfScope(id, FULL, 'full')).toBeNull()
  })
})

describe('harness scope on a start', () => {
  test('the edge starts hermes and refuses every other harness with 403 harness_out_of_scope', async () => {
    expect(harnessOutOfScope('hermes', EDGE, 'edge')).toBeNull()
    for (const id of HARNESS_ORDER.filter(h => h !== 'hermes')) {
      const denied = harnessOutOfScope(id, EDGE, 'edge')
      expect({ id, status: denied?.status }).toEqual({ id, status: 403 })
      expect(await denied!.json()).toEqual({ error: 'harness_out_of_scope', harness: id, profile: 'edge' })
    }
  })

  test('a harness that is not a string or not known is out of scope too (fail closed)', () => {
    for (const bad of [undefined, null, 7, {}, 'not-a-harness', '']) {
      expect(harnessOutOfScope(bad, EDGE, 'edge')?.status).toBe(403)
    }
  })
})
