/**
 * The host's engine door (`load.ts`), the CLI verbs (`cli.ts`), the journal fed through it, and the
 * slot generator — driven against the FAKE engine and against no engine at all, so both builds are
 * exercised by public CI whichever slot this checkout happens to hold.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { NATIVE_HARNESS_ENABLED, type AgentisticsEvent } from '@agentistics/core'
import type { CreateEngine, EngineHostServices } from '@agentistics/engine-api'
import { CAPS } from '../exposure'
import { readJsonLimited } from '../limits'
import { safeError } from '../errors'
import { analyzeJournalStatus, appendEngineHealth } from '../health'
import type { HealthIssue } from '@agentistics/core'
import { createShadow } from '../journal/shadow'
import { openJournal } from '../journal/journal'
import { renderJournalStatus, type JournalReport } from '../cli-journal'
import { chooseSlot, renderSlot } from '../../scripts/engine-slot'
import { engine, engineDisabled, engineIntegrations, engineStatus, loadEngine, refusalLine, resetEngineForTests } from './load'
import { ENGINE_ABSENT_EXIT, engineHelpLines, isEngineVerb, resolveEngineVerb } from './cli'
import { makeFakeEngine, type FakeEngineOptions } from './fixtures/fake-engine'
import { buildReuseSurface } from './reuse-surface'

const READERS = await buildReuseSurface()

function host(): EngineHostServices<AgentisticsEvent> {
  return {
    paths: { dataDir: '/tmp/x', defaultDataDir: '/tmp/x', contentDir: '/tmp/x/c', home: '/tmp', harnessRoots: {}, opencodeDbPath: '/tmp/x/opencode.db' },
    journal: { sink: async () => null, status: () => ({ state: 'disabled', reason: 'flag-off' }) },
    protectedGlobs: [],
    protectedPaths: [],
    isCentral: () => false,
    caps: CAPS,
    flag: () => false,
    audit: () => {},
    readJsonLimited,
    safeError,
    spawnBudget: async () => ({ budget: { max: 1, used: 0, left: 1, percent: 0 }, unmeasured: false }),
    notify: () => {},
    lang: () => 'en',
    tasks: { fileNative: async () => ({ ok: false, reason: 'test' }), unfileNative: async () => {} },
    readers: READERS,
    originPolicy: () => ({ allowedOrigins: [], dev: false }),
    now: () => new Date('2026-09-30T12:00:00.000Z'),
  }
}

/** The fake engine is written against the minimal event mirror; the host instantiates it with its own. */
const fake = (o: FakeEngineOptions = {}) => makeFakeEngine(o) as unknown as CreateEngine<AgentisticsEvent>
const quiet = { host, log: () => {}, env: {} }

// `loadEngine` answers once per process, and another test file in the same run may already have
// loaded the real slot — so every test starts from an unloaded host, not only the ones after it.
beforeEach(() => resetEngineForTests())
afterEach(() => resetEngineForTests())

describe('loadEngine — the community build and the official one', () => {
  it('a null slot is a community build: no engine, no integrations, said as such', async () => {
    expect(await loadEngine({ ...quiet, create: null })).toEqual({ present: false, reason: 'community-build' })
    expect(engine()).toBeNull()
    expect(engineIntegrations()).toEqual({})
    expect(engineStatus()).toEqual({ present: false, reason: 'community-build' })
  })

  it('an engine in the slot is loaded, judged and frozen', async () => {
    const st = await loadEngine({ ...quiet, create: fake() })
    expect(st.present).toBe(true)
    expect(Object.keys(engineIntegrations())).toEqual(['claude', 'codex'])
    expect(Object.isFrozen(engine()!.routes)).toBe(true)
  })

  it('AGENTISTICS_ENGINE=0 switches a present engine off without creating it', async () => {
    let created = 0
    const create: CreateEngine<AgentisticsEvent> = async h => { created++; return fake()(h) }
    expect(await loadEngine({ ...quiet, create, env: { AGENTISTICS_ENGINE: '0' } })).toEqual({ present: false, reason: 'disabled' })
    expect(created).toBe(0)
    expect(engineDisabled({ AGENTISTICS_ENGINE: 'off' })).toBe(true)
    expect(engineDisabled({ AGENTISTICS_ENGINE: '1' })).toBe(false)
    expect(engineDisabled({})).toBe(false)
  })

  it('a contract mismatch is refused, logged and runs as a community build', async () => {
    const log: string[] = []
    expect(await loadEngine({ ...quiet, log: l => { log.push(l) }, create: fake({ apiVersion: '2.0.0' }) }))
      .toEqual({ present: false, reason: 'api-mismatch' })
    expect(engine()).toBeNull()
    expect(log.some(l => l.includes('contract 2.0.0'))).toBe(true)
  })

  it('an engine built against 1.25 (it reads no host.book) loads and runs on a 1.26 host that offers a book port', async () => {
    let seen: EngineHostServices<AgentisticsEvent> | undefined
    const create: CreateEngine<AgentisticsEvent> = async h => { seen = h; return fake({ apiVersion: '1.25.0' })(h) }
    const withBook = () => ({ ...host(), book: { spawnSuccessor: async () => ({ ok: false as const, sentence: 'unused' }), stop: async () => ({ closed: true }), retire: async () => ({ retired: true }), isAlive: async () => true, taskOf: async () => undefined, verifySession: async () => false } })
    const st = await loadEngine({ ...quiet, host: withBook, create })
    expect(st.present).toBe(true)
    expect(engine()?.manifest.apiVersion).toBe('1.25.0')
    expect(seen?.book).toBeDefined()
    expect(Object.keys(engineIntegrations())).toEqual(['claude', 'codex'])
  })

  it('an engine that throws at creation never takes the host down', async () => {
    const create: CreateEngine<AgentisticsEvent> = async () => { throw new Error('boom') }
    const log: string[] = []
    expect(await loadEngine({ ...quiet, log: l => { log.push(l) }, create })).toEqual({ present: false, reason: 'load-failed' })
    expect(log.join('\n')).toContain('ref ')
  })

  it('a route that would weaken the guard on its prefix is refused at load', async () => {
    const create: CreateEngine<AgentisticsEvent> = async h => {
      const e = await fake()(h)
      return { ...e, routes: e.routes.map(r => ({ ...r, capability: 'localTranscripts' as const })) }
    }
    expect(await loadEngine({ ...quiet, create })).toEqual({ present: false, reason: 'load-failed' })
  })

  it('an engine announcing a surface outside /api/engine/x/ is refused at load; a good one loads', async () => {
    const surface = { id: 'demo', placement: 'nay-dock' as const, label: { pt: 'Demo', en: 'Demo' }, module: '/api/engine/x/demo/mount.js' }
    const route = { prefix: '/api/engine/x', capability: 'localShell' as const, handle: async () => null }
    const withSurface = (module: string): CreateEngine<AgentisticsEvent> => async h => {
      const e = await fake()(h)
      return { ...e, routes: [...e.routes, route], manifest: { ...e.manifest, surfaces: [{ ...surface, module }] } }
    }
    expect(await loadEngine({ ...quiet, create: withSurface('https://evil.example/a.js') })).toEqual({ present: false, reason: 'load-failed' })
    resetEngineForTests()
    const st = await loadEngine({ ...quiet, create: withSurface(surface.module) })
    expect(st.present).toBe(true)
    expect(engine()?.manifest.surfaces?.[0]?.id).toBe('demo')
  })

  it('loads once: a second caller gets the first answer', async () => {
    await loadEngine({ ...quiet, create: null })
    expect(await loadEngine({ ...quiet, create: fake() })).toEqual({ present: false, reason: 'community-build' })
  })

  it('every refusal has its own sentence', () => {
    expect(refusalLine({ kind: 'route-not-reserved', prefix: '/api/exec' })).toContain('/api/exec')
    expect(refusalLine({ kind: 'duplicate-command', verb: 'code' })).toContain('code')
    expect(refusalLine({ kind: 'surface', id: 'demo', reason: 'bad-module' })).toContain('bad-module')
    expect(refusalLine({ kind: 'surface-no-route' })).toContain('/api/engine/x')
    expect(refusalLine({ kind: 'route-capability', prefix: '/api/provider', declared: 'localChat', expected: 'localShell' }))
      .toContain('localShell')
  })
})

describe('the engine verbs at the command line', () => {
  it('recognises exactly the three verbs', () => {
    expect(['code', 'provider', 'ingest'].every(isEngineVerb)).toBe(true)
    expect(isEngineVerb('server')).toBe(false)
    expect(isEngineVerb(undefined)).toBe(false)
  })

  it('a community build SAYS the verb is in the official build, in both languages', () => {
    const en = resolveEngineVerb('ingest', { present: false, reason: 'community-build' }, [], 'en')
    expect('refuse' in en && en.refuse).toContain('official build')
    const pt = resolveEngineVerb('ingest', { present: false, reason: 'community-build' }, [], 'pt')
    expect('refuse' in pt && pt.refuse).toContain('build oficial')
    expect(ENGINE_ABSENT_EXIT).toBe(2)
  })

  it('RE-QA r3 R3: a build without the engine never advertises the hidden native harness', () => {
    for (const reason of ['community-build', 'disabled', 'api-mismatch', 'load-failed'] as const) {
      for (const verb of ['code', 'provider'] as const) {
        for (const lang of ['en', 'pt'] as const) {
          const d = resolveEngineVerb(verb, { present: false, reason }, [], lang)
          const said = 'refuse' in d ? d.refuse : ''
          expect(said).toBe(lang === 'pt' ? `\`agentop ${verb}\` não está disponível nesta versão.` : `\`agentop ${verb}\` is not available in this version.`)
          expect(said).not.toMatch(/native|nativo|harness|official|oficial|http/i)
        }
      }
    }
  })

  it('the native harness and providers stay unavailable while the central switch is off, `ingest` does not', () => {
    const present = { present: true } as never
    const cmds = [{ verb: 'code', run: async () => 0 }, { verb: 'provider', run: async () => 0 }, { verb: 'ingest', run: async () => 0 }] as never
    for (const verb of ['code', 'provider'] as const) {
      const en = resolveEngineVerb(verb, present, cmds, 'en', false)
      expect('refuse' in en && en.refuse).toContain('not available in this version')
      const pt = resolveEngineVerb(verb, present, cmds, 'pt', false)
      expect('refuse' in pt && pt.refuse).toContain('não está disponível nesta versão')
      // runtime visible, but the central switch is off: still refused
      const on = resolveEngineVerb(verb, present, cmds, 'en', true)
      expect('refuse' in on && on.refuse).toContain('not available in this version')
    }
    expect('run' in resolveEngineVerb('ingest', present, cmds, 'en', false)).toBe(true)
  })

  it('with the flows flag off, ONLY `flow enable|disable ciclo-limpeza` and `flow limpeza` run; every other flow form is refused', () => {
    const present = { present: true } as never
    const cmds = [{ verb: 'flow', run: async () => 0 }] as never
    const runs = (args: string[]) => 'run' in resolveEngineVerb('flow', present, cmds, 'en', true, false, args)
    expect(runs(['disable', 'ciclo-limpeza'])).toBe(true)
    expect(runs(['enable', 'ciclo-limpeza'])).toBe(true)
    expect(runs(['limpeza'])).toBe(true)
    expect(runs(['limpeza', '--limit', '5'])).toBe(true)
    for (const args of [[], ['run', 'ciclo-limpeza'], ['enable', 'limpeza-real'], ['disable', 'ciclo-worktrees'], ['enable'], ['enable', 'ciclo-limpeza', 'x'], ['limpeza-real']]) {
      const d = resolveEngineVerb('flow', present, cmds, 'en', true, false, args)
      expect('refuse' in d && d.refuse).toContain('experimental disabled')
    }
    expect('run' in resolveEngineVerb('flow', present, cmds, 'en', true, true, ['run', 'ciclo-limpeza'])).toBe(true)
  })

  it('with the flows flag off, a help request (--help / -h, any position) passes to the engine; nothing else changes', () => {
    const present = { present: true } as never
    const cmds = [{ verb: 'flow', run: async () => 0 }] as never
    const runs = (args: string[]) => 'run' in resolveEngineVerb('flow', present, cmds, 'en', true, false, args)
    for (const args of [['--help'], ['-h'], ['ciclo-limpeza', '--help'], ['--help', 'ciclo-limpeza'], ['run', 'ciclo-limpeza', '-h'], ['ciclo-worktrees', '--limit', '5', '--help'], ['enable', 'ciclo-limpeza', '--help'], ['limpeza', '--help']]) {
      expect(runs(args)).toBe(true)
    }
    for (const args of [['ciclo-limpeza'], ['run', 'ciclo-limpeza'], ['ciclo-limpeza', '--limit', '5'], ['ciclo-limpeza', '--helpful'], ['ciclo-limpeza', '-x'], ['ciclo-limpeza', 'help']]) {
      const d = resolveEngineVerb('flow', present, cmds, 'en', true, false, args)
      expect('refuse' in d && d.refuse).toContain('experimental disabled')
    }
    expect(runs(['disable', 'ciclo-limpeza'])).toBe(true)
    expect(runs(['enable', 'ciclo-limpeza', 'x'])).toBe(false)
  })

  it('each absent reason is a different sentence', () => {
    const reasons = ['community-build', 'disabled', 'api-mismatch', 'load-failed'] as const
    const said = reasons.map(reason => {
      const d = resolveEngineVerb('ingest', { present: false, reason }, [], 'en')
      return 'refuse' in d ? d.refuse : ''
    })
    expect(new Set(said).size).toBe(reasons.length)
  })

  it('the native verb is refused while the harness is disabled, even when the engine offers it', async () => {
    const e = await fake()(host())
    const st = { present: true as const, manifest: e.manifest }
    const missing = resolveEngineVerb('code', st, e.commands, 'en')
    const found = resolveEngineVerb('provider', st, e.commands, 'en')
    expect(NATIVE_HARNESS_ENABLED).toBe(false)
    expect('refuse' in missing && missing.refuse).toContain('not available in this version')
    expect('refuse' in found && found.refuse).toContain('not available in this version')
  })

  it('the help lists every engine verb, marking the ones this build lacks', async () => {
    const none = engineHelpLines(null).join('\n')
    for (const v of ['ingest', 'flow', 'book']) expect(none).toContain(`  ${v}`)
    expect(none).not.toContain('  code')
    expect(none).not.toContain('  provider')
    expect(none.match(/\(official build\)/g)?.length).toBe(3)
    const e = await fake()(host())
    const some = engineHelpLines(e.commands).join('\n')
    expect(some.includes('fake provider command')).toBe(false)
    expect(some.match(/\(official build\)/g)?.length).toBe(3)
  })

  it('the help leaves the native verbs out even when a caller says the runtime is visible', () => {
    const off = engineHelpLines(null, true).join('\n')
    expect(off).not.toContain('  code')
    expect(off).not.toContain('  provider')
    expect(off).toContain('  ingest')
  })
})

describe('the journal, fed through the engine', () => {
  const dirs: string[] = []
  afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }) })
  const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'agentistics-engine-')); dirs.push(d); return d }

  it('with no integrations the journal is on, EMPTY, and says why — no file is opened', async () => {
    const dir = tmp()
    const statusPath = join(dir, 'journal.db.status.json')
    let opened = 0
    let registered: (() => unknown) | null = null
    const shadow = createShadow({
      enabled: true,
      integrations: {},
      open: async () => { opened++; throw new Error('must not open') },
      statusPath,
      registerStatus: s => { registered = s },
    })
    expect(await shadow.ingest([{ session_id: 'a' }])).toEqual({ status: 'off', reason: 'no-integrations' })
    expect(opened).toBe(0)
    expect(JSON.parse(readFileSync(statusPath, 'utf8')).off).toBe('no-integrations')
    const issues: HealthIssue[] = []
    analyzeJournalStatus((registered as unknown as () => Parameters<typeof analyzeJournalStatus>[0])(), issues)
    expect(issues).toHaveLength(1)
    expect(issues[0]!.severity).toBe('info')
    expect(issues[0]!.id).toBe('journal-no-integrations')
  })

  it("with the engine's integrations it replays through them (a getter, read per run)", async () => {
    const dir = tmp()
    const e = await fake()(host())
    let registry = {}
    const journal = await openJournal({ path: join(dir, 'journal.db') })
    const shadow = createShadow({
      enabled: true,
      integrations: () => registry,
      open: async () => journal,
      statusPath: null,
      stamps: null,
      registerStatus: () => {},
    })
    expect((await shadow.ingest([{ session_id: 'fake-session' }])).status).toBe('off')
    registry = e.integrations
    const ran = await shadow.ingest([{ session_id: 'fake-session' }])
    expect(ran.status).toBe('ran')
    if (ran.status === 'ran') expect(ran.sources).toBe(1)
    journal.close()
  })

  it('`agentop journal status` says the same sentence', () => {
    const report: JournalReport = {
      path: '/x/journal.db', present: false, pathKind: 'local', flag: '1', sinceBoot: null, differential: null,
      noIntegrations: true,
    }
    expect(renderJournalStatus(report)).toContain('no integration to feed the journal')
    expect(renderJournalStatus({ ...report, noIntegrations: false })).not.toContain('Feeder')
  })

  it("an engine's health that throws contributes one issue and never takes the check down", async () => {
    const issues: HealthIssue[] = []
    await appendEngineHealth(issues, async () => { throw new Error('boom') })
    expect(issues.map(i => i.id)).toEqual(['engine-health-failed'])
    await appendEngineHealth(issues, null)
    expect(issues).toHaveLength(1)
  })
})

describe('the slot generator', () => {
  const base = { nullRequested: false, engineDir: undefined, packageExists: false }

  it('chooses in order: --null, an engine dir, the package, else null', () => {
    expect(chooseSlot({ ...base, nullRequested: true, engineDir: '/e', packageExists: true })).toEqual({ kind: 'null' })
    expect(chooseSlot({ ...base, engineDir: '/e', packageExists: true })).toEqual({ kind: 'dir', dir: '/e' })
    expect(chooseSlot({ ...base, packageExists: true })).toEqual({ kind: 'package' })
    expect(chooseSlot(base)).toEqual({ kind: 'null' })
    expect(chooseSlot({ ...base, engineDir: '  ' })).toEqual({ kind: 'null' })
  })

  it('the null slot names no engine; the others import exactly one', () => {
    const nul = renderSlot({ kind: 'null' }, '/r/packages/server/server')
    expect(nul).toContain('createEngine: CreateEngine<AgentisticsEvent> | null = null')
    expect(nul).not.toMatch(/from '(\.\/engine|@agentistics\/engine')/)
    expect(renderSlot({ kind: 'package' }, '/r')).toContain("from '@agentistics/engine'")
    expect(renderSlot({ kind: 'dir', dir: '/r/engine/src/index.ts' }, '/r/packages/server/server'))
      .toContain("from '../../../engine/src/index.ts'")
  })
})
