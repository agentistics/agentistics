/** DOCKER.AMBIENTES S5 — the words and the state a person reads. Pure. */
import { describe, expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { REFUSED, bytesText, chipView, cleanupSentence, dialogFor, dockerState, homeText, installText, noImageText, offerState, stepRows, type CleanupView, type EnvStatusView } from './dockerEnv'

type Over = Omit<Partial<EnvStatusView>, 'docker' | 'decision'> & { docker?: Partial<EnvStatusView['docker']>; decision?: Partial<EnvStatusView['decision']> }
const status = (o: Over = {}): EnvStatusView => ({
  flag: true, platform: { os: 'wsl2', docker: 'available' }, choice: { source: 'none' }, prefs: {}, image: { ok: true, key: 'bun' }, offeredFor: 'k', alreadyOffered: false, ...o,
  docker: { present: true, running: true, version: '27.3', kind: 'native', apiVersion: '1.54', ...o.docker },
  decision: { backend: 'namespace', reason: 'suggest-docker', line: '', suggest: 'use-docker', docker: false, ...o.decision } as EnvStatusView['decision'],
})
const GB = 1024 ** 3, MB = 1024 ** 2
const cleanup = (o: Partial<CleanupView> = {}): CleanupView => ({
  id: 'c1', target: { kind: 'session', id: 's1', label: 'docker-s5' }, startedAt: '2026-12-29T14:32:00Z', state: 'done', refusals: [], progress: 100, freedBytes: 1.8 * GB, line: '',
  snapshot: { path: '/home/me/.agentistics/docker/snapshots/s1', files: 3, bytes: 412 * MB, verified: true },
  steps: [
    { id: 'gates', state: 'done' }, { id: 'processes', state: 'done' }, { id: 'snapshot', state: 'done', bytes: 412 * MB }, { id: 'containers', state: 'done', count: 3 },
    { id: 'volumes', state: 'done', count: 2, bytes: 1.6 * GB }, { id: 'network', state: 'done', count: 1 }, { id: 'cache', state: 'done', bytes: 240 * MB }, { id: 'worktree', state: 'skipped', detail: 'x' }, { id: 'verify', state: 'done' },
  ], ...o,
})

describe('what Docker is to this person', () => {
  const none = { present: false, running: false }, stopped = { running: false }
  test('each state, and what the offer says about it', () => {
    const rows: [EnvStatusView, string, string | null][] = [
      [status(), 'running', 'running'], [status({ docker: stopped }), 'stopped', 'stopped'], [status({ docker: none }), 'none', 'none'],
      [status({ platform: { os: 'macos', docker: 'unavailable' } }), 'unavailable', 'unavailable'],
      [status({ choice: { backend: 'docker', source: 'all' }, prefs: { all: 'docker' } }), 'using', null],
      [status({ docker: none, choice: { backend: 'namespace', source: 'all' }, prefs: { all: 'namespace' } }), 'refused', null],
    ]
    for (const [s, state, offer] of rows) expect([dockerState(s), offerState(s)]).toEqual([state, offer] as never)
  })
  test('any choice anywhere ends the offer; the flag off or no answer never offers', () => {
    expect(offerState(status({ prefs: { sessions: { s1: 'docker' } } }))).toBeNull()
    expect(offerState(status({ prefs: { projects: { '/r': 'namespace' } } }))).toBeNull()
    expect(offerState(status({ prefs: { projects: {}, sessions: {} } }))).toBe('running')
    expect([offerState(null), offerState(status({ flag: false }))]).toEqual([null, null])
  })
  test('the dialog each state opens', () => {
    expect([dialogFor(status()), dialogFor(status({ docker: stopped })), dialogFor(status({ docker: none }))]).toEqual(['scope', 'start', 'install'])
  })
})

describe('the session chip', () => {
  const text = (o: Over) => chipView(status(o), 'pt')?.text
  test('says where the commands run and why not Docker', () => {
    expect(chipView(null, 'pt')).toBeNull()
    expect(text({})).toBeUndefined()
    expect(text({ flag: false })).toBeUndefined()
    expect(text({ decision: { docker: true, backend: 'docker', reason: 'chosen-docker' } })).toBe('Docker')
    expect(text({ decision: { reason: 'chosen-namespace' } })).toBe('Isolamento padrão')
    expect(text({ decision: { reason: 'docker-stopped-chosen' } })).toBe('Isolamento padrão · Docker parado')
    expect(text({ decision: { reason: 'no-image' }, image: { ok: false, missing: ['git'] } })).toBe('Isolamento padrão · sem imagem (falta: git)')
  })
  test('a running cleanup, then the cleaned environment, come before the choice', () => {
    const using = { docker: true, backend: 'docker', reason: 'chosen-docker' } as const
    expect(text({ decision: using, session: { id: 's1', environment: 'docker', lastCleanup: cleanup({ state: 'running', progress: 40 }) } })).toBe('Docker · limpando 40%')
    expect(text({ decision: using, session: { id: 's1', environment: 'removed', lastCleanup: cleanup() } })).toBe('Docker · limpo')
  })
  test('a kept or unfinished cleanup is said, and gives way once the environment is gone', () => {
    const using = { docker: true, backend: 'docker', reason: 'chosen-docker' } as const
    const chip = (state: CleanupView['state'], environment: 'docker' | 'removed' | 'none' = 'docker') => chipView(status({ decision: using, session: { id: 's1', environment, lastCleanup: cleanup({ state }) } }), 'pt')
    expect(chip('refused')).toEqual({ text: 'Docker · mantido', color: 'var(--anthropic-orange)', icon: 'alert' })
    expect([chip('failed')?.text, chip('interrupted')?.text]).toEqual(['Docker · limpeza incompleta', 'Docker · limpeza incompleta'])
    expect([chip('done')?.text, chip('refused', 'none')?.text, chip('refused', 'removed')?.text]).toEqual(['Docker', 'Docker', 'Docker · limpo'])
  })
  test('the note about a missing image names the tool, and only for that reason', () => {
    expect(noImageText(status({ decision: { reason: 'no-image' }, image: { ok: false, missing: ['git'] } }), 'pt')).toBe('Rodou no isolamento padrão: nenhuma imagem do catálogo tem git')
    expect(noImageText(status({ image: { ok: false, missing: ['git'] } }), 'pt')).toBe('')
  })
})

describe('what a cleanup did', () => {
  test('one sentence with only what was really removed', () => {
    expect(cleanupSentence(cleanup(), 'pt')).toBe('Ambiente limpo · 3 contêineres, 2 volumes, rede, 240 MB de cache · cópia conferida')
    const less = cleanup({ snapshot: undefined, steps: cleanup().steps.map(s => (s.id === 'containers' ? { ...s, count: 1 } : s.id === 'volumes' ? { ...s, state: 'failed' } : s)) })
    expect(cleanupSentence(less, 'pt')).toBe('Ambiente limpo · 1 contêiner, rede, 240 MB de cache')
    expect(cleanupSentence(cleanup({ snapshot: { path: '', files: 1, bytes: 1, verified: false } }), 'en')).not.toContain('verified')
  })
  test('a kept, failed or interrupted one never reads as cleaned', () => {
    expect(cleanupSentence(cleanup({ state: 'refused', refusals: [{ code: 'nao_enviado', detail: 'commit' }] }), 'pt')).toBe('Ambiente mantido: há commit que não foi enviado')
    expect(cleanupSentence(cleanup({ state: 'refused', refusals: [{ code: 'novo', detail: 'raw english' }] }), 'pt')).toBe('Ambiente mantido: algo ainda não pôde ser conferido')
    for (const state of ['failed', 'interrupted', 'running'] as const) expect(cleanupSentence(cleanup({ state }), 'pt')).not.toContain('limpo')
  })
  test('every reason is said, and every code the server can give has words', () => {
    expect(cleanupSentence(cleanup({ state: 'refused', refusals: [{ code: 'nao_commitado', detail: '' }, { code: 'nao_enviado', detail: '' }, { code: 'nao_enviado', detail: 'b' }] }), 'pt')).toBe('Ambiente mantido: há mudanças não commitadas; há commit que não foi enviado')
    const server = join(import.meta.dir, '../../../server/server'), codes = new Set<string>()
    for (const dir of ['env-lifecycle', 'docker-env', 'clean']) for (const f of readdirSync(join(server, dir))) {
      // `disk-watch`, `docker-run` and `staging` name why a RUN or an install stopped, never why a cleanup was refused.
      if (!f.endsWith('.ts') || /\.(test|testing)\.ts$/.test(f) || /^(disk-watch|docker-run|staging)\.ts$/.test(f)) continue
      for (const m of readFileSync(join(server, dir, f), 'utf8').matchAll(/(?:code: |(?:refuse|no|push|add)\()'([a-z]+(?:_[a-z]+)+)'/g)) codes.add(m[1]!)
    }
    expect(codes.size).toBeGreaterThan(20)
    expect([...codes].filter(c => !REFUSED[c]).sort()).toEqual([])
  })
  test('a refused cleanup removed nothing: no step reads as done or as not needed', () => {
    const kept = cleanup({ state: 'refused', refusals: [{ code: 'nao_enviado', detail: '' }], steps: cleanup().steps.map(s => ({ id: s.id, state: 'skipped' as const })) })
    const rows = stepRows(kept, 'pt')
    expect(rows.find(r => r.id === 'gates')!.value).toBe('não passou') // the check is what refused
    expect(new Set(rows.filter(r => r.id !== 'gates').map(r => r.value))).toEqual(new Set(['não executado']))
  })
  test('the steps: planned, done with numbers, skipped said as such; the short list still shows a failure', () => {
    expect(stepRows(null, 'pt').map(r => r.label)).toEqual(['Cópia de segurança', 'Contêineres', 'Volumes', 'Rede', 'Cache'])
    const all = stepRows(cleanup(), 'pt')
    expect(all).toHaveLength(9)
    expect(all.find(r => r.id === 'volumes')!.value).toBe('2 · 1,6 GB')
    expect(all.find(r => r.id === 'worktree')!.value).toBe('não se aplica')
    expect(stepRows(cleanup(), 'pt', true).map(r => r.id)).toEqual(['snapshot', 'containers', 'volumes', 'network', 'cache'])
    const bad = cleanup({ steps: cleanup().steps.map(s => (s.id === 'verify' ? { ...s, state: 'failed' } : s)) })
    expect(stepRows(bad, 'pt', true).at(-1)).toMatchObject({ id: 'verify', value: 'falhou' })
  })
})

test('sizes and paths in the person\'s words', () => {
  expect([bytesText(1.8 * GB, 'pt'), bytesText(1.8 * GB, 'en'), bytesText(240 * MB, 'pt')]).toEqual(['1,8 GB', '1.8 GB', '240 MB'])
  expect([homeText('/home/me/a'), homeText('/Users/me'), homeText('/srv/home/me')]).toEqual(['~/a', '~', '/srv/home/me'])
})
test('install text: every system has a cost, steps and an official page; only unmeasured systems say they are being tested', () => {
  for (const os of ['linux', 'wsl2', 'macos', 'windows'] as const) for (const lang of ['pt', 'en'] as const) {
    const t = installText(os, lang)
    expect([t.cost.length > 1, t.steps.length > 1, t.url.startsWith('https://docs.docker.com/'), t.testing]).toEqual([true, true, true, os === 'macos' || os === 'windows'])
  }
})
