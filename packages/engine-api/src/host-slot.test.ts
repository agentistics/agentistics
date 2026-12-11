// 1.34 — `Engine.hostSlot`: the module the host announces must be a safe asset path, served by the engine.
import { describe, expect, it } from 'bun:test'
import { checkEngine, type Engine, type EngineManifest } from './engine'
import { ENGINE_API_VERSION } from './version'

const manifest: EngineManifest = {
  name: 'agentistics-engine', version: '0', apiVersion: ENGINE_API_VERSION,
  provides: { nativeRuntime: false, replay: [], live: [], providers: [] },
}
const route = { prefix: '/api/engine/x', capability: 'localShell' as const, handle: async () => null }
const check = (routes: typeof route[], hostSlot?: Engine['hostSlot']) =>
  checkEngine({ manifest, routes, commands: [], hostSlot }, ENGINE_API_VERSION, () => 'localShell')

describe('checkEngine and hostSlot', () => {
  it('accepts no member, nothing to announce yet, and a module under the asset prefix', () => {
    expect(check([route])).toEqual([])
    expect(check([route], () => null)).toEqual([])
    expect(check([route], () => ({ module: '/api/engine/x/ui/entry.js' }))).toEqual([])
  })
  it('refuses a module outside the asset prefix, with dot segments or of another type', () => {
    for (const module of ['https://evil.example/e.js', '/api/engine/e.js', '/api/engine/x/../x.js', '/api/engine/x/e.css', '/api/engine/x/e.js?v=1']) {
      expect(check([route], () => ({ module }))).toEqual([{ kind: 'host-slot', module }])
    }
  })
  it('refuses a hook that throws', () => {
    expect(check([route], () => { throw new Error('boom') })).toEqual([{ kind: 'host-slot', module: '' }])
  })
  it('refuses a host slot with no route to serve it', () => {
    expect(check([], () => null)).toEqual([{ kind: 'host-slot-no-route' }])
  })
})
