/**
 * capability-guard.test.ts — the route→capability mapping and the 403 it produces.
 * Pure: every case passes an explicit Capabilities object, never the runtime singleton.
 */
import { describe, expect, it, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { routeCapability, capabilityDenied, registeredRoutes, fleetActNeeds } from './capability-guard'
import { capabilitiesFor, resolveProfile, type ExposureEnv } from './exposure'
import { RESERVED_PREFIXES } from '@agentistics/engine-api'

const publicCaps = capabilitiesFor('public', {
  exposure: 'public',
  allowLocalShell: true,
  tls: true,
})
const localCaps = capabilitiesFor('local', {
  exposure: undefined,
  allowLocalShell: false,
  tls: false,
})

describe('routeCapability', () => {
  it('maps the projection query to localTranscripts, and only that runtime route', () => {
    // It reads this machine's projection store — derived from host transcripts (models, repo and
    // project paths, task ids, tools) — so an exposed profile must not reach it.
    expect(routeCapability('/api/runtime/metrics')).toBe('localTranscripts')
    expect(routeCapability('/api/runtime/metrics/anything-added-later')).toBe('localTranscripts')
    expect(routeCapability('/api/runtime/metricsx')).toBeNull()
    expect(capabilityDenied('localTranscripts', publicCaps)?.status).toBe(403)
    expect(capabilityDenied('localTranscripts', localCaps)).toBeNull()
  })

  it('maps the shell route', () => {
    expect(routeCapability('/api/exec')).toBe('localShell')
    // It downloads a release binary, EXECUTES it and restarts the service serving the page. If
    // this ever stops resolving, a published profile gains a remote code-execution button.
    expect(routeCapability('/api/upgrade')).toBe('localShell')
  })

  const CHAT = [
    '/api/fleet', '/api/fleet/events', '/api/fleet/closed', '/api/fleet/new', '/api/fleet/spawn', '/api/fleet/nay',
    '/api/fleet/act', '/api/fleet/chat', '/api/fleet/chat-stream', '/api/fleet/chat-search', '/api/fleet/skills',
    '/api/fleet/attachment', '/api/fleet/attachment/by-name',
  ]
  const HOST = [
    '/api/fleet/stream', '/api/fleet/input', '/api/fleet/resize', '/api/fleet/attach', '/api/fleet/snapshot',
    '/api/fleet/tree', '/api/fleet/tree/file', '/api/fleet/file', '/api/fleet/media', '/api/fleet/viewed',
    '/api/fleet/artifacts', '/api/fleet/step', '/api/fleet/skill', '/api/fleet/subagents', '/api/fleet/workflows',
    '/api/fleet/switch-account', '/api/fleet/transcribe', '/api/fleet/conversation', '/api/fleet/prs', '/api/fleet/holds',
  ]

  it('maps each chat operation of the fleet to localChat, and public grants it', () => {
    for (const path of CHAT) {
      expect([path, routeCapability(path)]).toEqual([path, 'localChat'])
      expect(capabilityDenied(routeCapability(path)!, publicCaps)).toBeNull()
    }
  })

  it('keeps terminal, screen, file and transcript routes on localShell, refused on public', () => {
    for (const path of HOST) {
      expect([path, routeCapability(path)]).toEqual([path, 'localShell'])
      expect(capabilityDenied(routeCapability(path)!, publicCaps)?.status).toBe(403)
    }
  })

  it('tells the attachment upload (chat) from the attach ticket (terminal) by method', () => {
    expect(routeCapability('/api/fleet/attach', 'POST')).toBe('localChat')
    expect(routeCapability('/api/fleet/attach', 'GET')).toBe('localShell')
    expect(routeCapability('/api/fleet/attach', 'DELETE')).toBe('localShell')
    expect(routeCapability('/api/fleet/stream', 'POST')).toBe('localShell')
  })

  it('refuses the terminal and board verbs of /api/fleet/act without localShell', () => {
    for (const verb of ['terminal', 'task', 'deleteTask']) expect(fleetActNeeds(verb)).toBe('localShell')
    for (const verb of ['prompt', 'approve', 'interrupt', 'kill', 'resume', 'rename', 'setMode', undefined, 7]) expect(fleetActNeeds(verb)).toBeNull()
  })

  it('guards a fleet route nobody has written yet', () => {
    // The registration is a PREFIX on purpose: an unregistered route is assumed harmless, so the
    // next fleet route must be guarded by having been added at all, never by someone having
    // remembered a second table. This assertion is what keeps that true.
    expect(routeCapability('/api/fleet/anything-added-later')).toBe('localShell')
    // …without swallowing a neighbour that merely starts with the same letters.
    expect(routeCapability('/api/fleetwide')).toBeNull()
  })

  it('maps the backup routes, and any sub-path added later', () => {
    // The status read walks the metrics layer and the run spawns `git` across every known
    // repository and, depending on layers, copies raw harness directories to disk — the same
    // shell-and-filesystem power /api/exec carries.
    expect(routeCapability('/api/vault')).toBe('localShell')
    expect(routeCapability('/api/vault/lock')).toBe('localShell')
    expect(routeCapability('/api/backup/status')).toBe('localShell')
    expect(routeCapability('/api/backup/run')).toBe('localShell')
    // A PREFIX, so a future backup route is guarded by having been added at all.
    expect(routeCapability('/api/backup/anything-added-later')).toBe('localShell')
    expect(routeCapability('/api/backupwide')).toBeNull()
  })

  it('maps the local chat routes', () => {
    expect(routeCapability('/api/chat-tty')).toBe('localShell')
    expect(capabilityDenied(routeCapability('/api/chat-tty')!, publicCaps)?.status).toBe(403)
    expect(capabilityDenied(routeCapability('/api/chat-tty')!, localCaps)).toBeNull()
    expect(routeCapability('/api/chat-harnesses')).toBe('localChat')
  })

  it('keeps installing assistant CLIs a host operation', () => {
    expect(routeCapability('/api/harnesses/codex/install')).toBe('localShell')
    expect(routeCapability('/api/harnesses/codex/update')).toBe('localShell')
    expect(routeCapability('/api/harnesses/codex/uninstall')).toBe('localShell')
  })

  it('maps every host transcript reader, including detail sub-paths', () => {
    expect(routeCapability('/api/claude-sessions')).toBe('localTranscripts')
    expect(routeCapability('/api/claude-sessions/abc-123')).toBe('localTranscripts')
    expect(routeCapability('/api/codex-sessions/x')).toBe('localTranscripts')
    expect(routeCapability('/api/gemini-sessions')).toBe('localTranscripts')
    expect(routeCapability('/api/copilot-sessions/y')).toBe('localTranscripts')
    expect(routeCapability('/api/nay-sessions')).toBe('localTranscripts')
    expect(routeCapability('/api/projects-list')).toBe('localTranscripts')
    expect(routeCapability('/api/team/proposals')).toBe('localTranscripts')
    // Billing detection reads ~/.claude.json and the settings files. It extracts only non-secret
    // fields, but the answer is still host configuration read out of the most sensitive files this
    // product touches — there is no deployment that should read a transcript but not this.
    expect(routeCapability('/api/billing/detect')).toBe('localTranscripts')
  })

  it('does not guard a near-miss billing path', () => {
    // EXACT is exact: a typo in the registration must fail loudly here rather than silently
    // leaving a host-reading route unguarded.
    expect(routeCapability('/api/billing/detection')).toBeNull()
    expect(routeCapability('/api/billing')).toBeNull()
  })

  it('maps the mcp admin routes', () => {
    // `/api/mcp-list` and `/api/mcp-action` are GONE: they had no client and read two files that
    // hold no MCP servers at all, so their entries went with them rather than guarding nothing.
    expect(routeCapability('/api/mcp-action')).toBeNull()
    expect(routeCapability('/api/mcp-list')).toBeNull()
    // The MCP PANEL rides a prefix, so the next route under it is guarded by having been added at
    // all — the same reason `/api/fleet` is a prefix. Both writes run `claude mcp` on this host.
    expect(routeCapability('/api/mcp')).toBe('mcpAdmin')
    expect(routeCapability('/api/mcp/servers')).toBe('mcpAdmin')
    expect(routeCapability('/api/mcp/install')).toBe('mcpAdmin')
    expect(routeCapability('/api/mcp/remove')).toBe('mcpAdmin')
    expect(routeCapability('/api/mcp/anything-added-later')).toBe('mcpAdmin')
    // …and it may not swallow a neighbour that merely starts with the same letters.
    expect(routeCapability('/api/mcpanything')).toBeNull()
  })

  it('maps /api/mcp/check and /api/mcp/tools to localShell, not the mcpAdmin prefix — reading config and RUNNING a server are different powers', () => {
    expect(routeCapability('/api/mcp/check')).toBe('localShell')
    expect(routeCapability('/api/mcp/tools')).toBe('localShell')
  })

  it('returns null for ordinary metric routes', () => {
    expect(routeCapability('/api/data')).toBeNull()
    expect(routeCapability('/api/tags/abc')).toBeNull()
    expect(routeCapability('/api/health')).toBeNull()
  })


  it('does not match a route that merely starts with the same characters', () => {
    expect(routeCapability('/api/execute-order-66')).toBeNull()
    expect(routeCapability('/api/claude-sessions-export')).toBeNull()
  })
})

describe('capabilityDenied', () => {
  it('returns null when the capability is granted', () => {
    expect(capabilityDenied('localShell', localCaps)).toBeNull()
    expect(capabilityDenied('localTranscripts', localCaps)).toBeNull()
  })

  it('returns a 403 with a stable code when the capability is revoked', async () => {
    const res = capabilityDenied('localShell', publicCaps)
    expect(res).not.toBeNull()
    expect(res!.status).toBe(403)
    expect(await res!.json()).toEqual({ error: 'capability_disabled', capability: 'localShell' })
  })

  it('revokes the transcript readers on a public profile even with the opt-in flag set', () => {
    expect(capabilityDenied('localTranscripts', publicCaps)).not.toBeNull()
    expect(capabilityDenied('mcpAdmin', publicCaps)).not.toBeNull()
  })
})

test('/api/live-sessions is deliberately NOT blanket-guarded, and the reason is load-bearing', () => {
  // The route reads /proc and IS gated — by `CAPS.localProcesses`, inside the handler
  // (`readLocalLiveSnapshot` in index.ts), which answers with the reason (`capability-off`)
  // instead of a bare 403. Registering the path here would turn that sentence into a refusal.
  expect(routeCapability('/api/live-sessions')).toBeNull()
  const src = readFileSync(new URL('./index.ts', import.meta.url), 'utf-8')
  expect(src).toContain('CAPS.localProcesses')
  // The gate must be the ONLY way into the /proc reader, or it is trivially bypassed by the next
  // route that wants a live snapshot. One import site = one place the capability is checked.
  expect(src.match(/import\('\.\/live-sessions'\)/g)?.length).toBe(1)
  const helper = src.slice(src.indexOf('async function readLocalLiveSnapshot'))
  expect(helper.indexOf('CAPS.localProcesses')).toBeLessThan(helper.indexOf("import('./live-sessions')"))
})

test('THE UTILITY SHELL rides localShell, by prefix', () => {
  // It spawns `$SHELL` on the host in a directory of the caller's session and types whatever
  // arrives into it — more powerful than `/api/fleet` itself, which at least only ever runs a
  // named assistant CLI.
  expect(routeCapability('/api/shell/open')).toBe('localShell')
  expect(routeCapability('/api/shell/list')).toBe('localShell')
  expect(routeCapability('/api/shell/close')).toBe('localShell')
  // The disabled-shell empty state's "Enable now" button — it sets the in-memory override, but it
  // is still a route that starts the same PTY power once the override lands, so it rides the same
  // capability as every other shell route rather than a softer one.
  expect(routeCapability('/api/shell/enable-now')).toBe('localShell')
})

test('a shell route nobody has written yet is guarded by having been ADDED', () => {
  // A prefix and not three names, for the reason the fleet entry gives: a route that is not
  // registered here is assumed harmless, so the next one must be guarded by existing under the
  // prefix, never by somebody remembering a second table.
  expect(routeCapability('/api/shell/not-written-yet')).toBe('localShell')
})

test('THE BROWSER HOST rides localShell, by prefix (NAVEGADOR)', () => {
  // It starts Chromium on this machine and (from S2) drives it; status and every future route are
  // guarded by the one prefix entry.
  expect(routeCapability('/api/browser')).toBe('localShell')
  expect(routeCapability('/api/browser/status')).toBe('localShell')
  expect(routeCapability('/api/browser/not-written-yet')).toBe('localShell')
  expect(routeCapability('/api/browsers-elsewhere')).toBeNull()
})

test('the prefix does not swallow a neighbouring path', () => {
  // `/api/shells-of-someone-else` is not under `/api/shell`, and a prefix that matched it would be
  // guarding a route nobody registered — which reads as security and is an accident.
  expect(routeCapability('/api/shellfish')).toBeNull()
})

test('every /api/provider route is guarded by the one prefix entry', () => {
  // UI.1 wrote the routes (`provider-web.ts`): the list, PUT/DELETE on one provider, and its `/test`
  // and `/models` sub-resources. They touch a host secret (the stored API key, credentials.ts), and
  // they are guarded by the prefix entry registered ahead of them — never by a second table somebody
  // had to remember. A future sub-route is covered by having been ADDED.
  for (const p of [
    '/api/provider',
    '/api/provider/anthropic',
    '/api/provider/openrouter',
    '/api/provider/ollama/test',
    '/api/provider/openai/models',
    '/api/provider/anthropic/some-future-verb',
  ]) {
    expect(routeCapability(p)).toBe('localShell')
  }
  // The prefix does not swallow a neighbour.
  expect(routeCapability('/api/providers')).toBeNull()
})

describe('registeredRoutes — the table, exported for walking', () => {
  it('reports every registration, and each one resolves to the capability it claims', () => {
    const routes = registeredRoutes()
    // Spot-check both tables are in it — the host-allow walk is only as good as this list.
    expect(routes.some(r => r.path === '/api/exec' && r.match === 'exact' && r.capability === 'localShell')).toBe(true)
    expect(routes.some(r => r.path === '/api/fleet' && r.match === 'prefix' && r.capability === 'localShell')).toBe(true)
    for (const r of routes) {
      // `/api/fleet` is both: the list itself is chat (exact), everything under it is not (prefix).
      const shadowed = r.match === 'prefix' && routes.some(o => o.match === 'exact' && o.path === r.path)
      if (!shadowed) expect(routeCapability(r.path)).toBe(r.capability)
      if (r.match === 'prefix') expect(routeCapability(`${r.path}/not-written-yet`)).toBe(r.capability)
    }
  })

  it('is read-only: a caller cannot widen or narrow the guard through it', () => {
    const routes = registeredRoutes() as RegisteredRouteMutable[]
    expect(() => { routes.push({ path: '/api/x', match: 'exact', capability: 'localShell' }) }).toThrow()
    expect(() => { (routes[0] as { capability: string }).capability = 'mcpAdmin' }).toThrow()
    expect(routeCapability('/api/exec')).toBe('localShell')
  })
})

type RegisteredRouteMutable = { path: string; match: 'exact' | 'prefix'; capability: string }

describe('the dev config routes (/api/config*) — they write the file the server boots from', () => {
  // `PUT /api/config` rewrites `.env.config` and `POST /api/config/restore` copies its backup over
  // it; `loadEnvConfig` feeds that file into process.env at the next start. Unguarded, a profile
  // that refused `/api/fleet` would leave writable the file that can re-open it.
  const lanEnv: ExposureEnv = { exposure: 'lan', allowLocalShell: false, tls: false }
  const lanCaps = capabilitiesFor(resolveProfile(lanEnv), lanEnv)

  it('maps both writes, and any sub-path added later, to localShell', () => {
    expect(routeCapability('/api/config')).toBe('localShell')
    expect(routeCapability('/api/config/restore')).toBe('localShell')
    expect(routeCapability('/api/config/anything-added-later')).toBe('localShell')
    // …without swallowing a neighbour that merely starts with the same letters.
    expect(routeCapability('/api/configuration')).toBeNull()
  })

  it('is refused wherever localShell is off: lan without the opt-in, and public even with it', () => {
    // On `lan` host power is off unless the operator opted in — so both routes answer 403 there.
    expect(resolveProfile(lanEnv)).toBe('lan')
    for (const path of ['/api/config', '/api/config/restore']) {
      const cap = routeCapability(path)!
      expect(capabilityDenied(cap, lanCaps)?.status).toBe(403)
      expect(capabilityDenied(cap, publicCaps)?.status).toBe(403)
      // The solo machine keeps its dev panel.
      expect(capabilityDenied(cap, localCaps)).toBeNull()
    }
  })
})

describe("the engine's reserved prefixes", () => {
  // An engine route may only live under one of these and must declare exactly the capability this
  // PUBLIC table holds for it (`engine/load.ts` refuses anything else). So the guard exists — and is
  // tested here — whether or not an engine is loaded; a prefix missing from the table would be a
  // door the engine could open with no capability at all.
  it('every reserved prefix resolves to a capability, and so does every path under it', () => {
    for (const prefix of RESERVED_PREFIXES) {
      expect(routeCapability(prefix)).not.toBeNull()
      expect(routeCapability(`${prefix}/anything/deeper`)).toBe(routeCapability(prefix))
    }
  })

  it('each one is denied on an exposed profile — no engine route is reachable there', () => {
    for (const prefix of RESERVED_PREFIXES) {
      expect(capabilityDenied(routeCapability(prefix)!, publicCaps)?.status).toBe(403)
    }
  })

  it('pins the capability each reserved prefix carries', () => {
    expect(Object.fromEntries(RESERVED_PREFIXES.map(p => [p, routeCapability(p)]))).toEqual({
      '/api/runtime/sessions': 'localShell',
      '/api/provider': 'localShell',
      '/api/ingest': 'localTranscripts',
      '/v1/logs': 'localTranscripts',
      '/v1/metrics': 'localTranscripts',
      '/v1/traces': 'localTranscripts',
      '/api/engine/x': 'localShell',
    })
  })
})

test('F14: /api/benchmark reads the board, the registry and the token store, so it rides localShell by prefix', () => {
  expect(routeCapability('/api/benchmark/observed')).toBe('localShell')
  expect(routeCapability('/api/benchmark/experiments')).toBe('localShell')
  expect(routeCapability('/api/benchmark/anything-added-later')).toBe('localShell')
  expect(routeCapability('/api/benchmarks-neighbour')).toBeNull()
})

test('DOCKER.AMBIENTES: /api/env and every verb under it is host power (localShell), refused on an exposed profile', () => {
  for (const p of ['/api/env', '/api/env/status', '/api/env/use', '/api/env/grant', '/api/env/install-hint', '/api/env/anything-added-later']) {
    expect(routeCapability(p)).toBe('localShell')
  }
  expect(routeCapability('/api/environment')).toBeNull()
  expect(capabilityDenied('localShell', publicCaps)?.status).toBe(403)
})
