import { describe, expect, test } from 'bun:test'
import { AREAS, FEATURE_BY_KEY } from '../telemetry/catalog'
import {
  BUG_BUCKETS, countCodeLines, CRITERIA_VERSION, isBugBucket, isGenericTitle, similarity, validateBugReport,
  type BugReportBody, type CriteriaContext, type RefusalCode,
} from './criteria'

const NOW = Date.UTC(2026, 11, 6)
const DAY = 86_400_000
const FEATURE = [...FEATURE_BY_KEY.keys()][0] as string

const ctx = (over: Partial<CriteriaContext> = {}): CriteriaContext => ({
  now: NOW,
  mode: 'app',
  releases: [
    { version: '2.253.3', publishedAt: NOW - 1 * DAY },
    { version: '2.253.2', publishedAt: NOW - 2 * DAY },
    { version: '2.253.1', publishedAt: NOW - 3 * DAY },
    { version: '2.200.0', publishedAt: NOW - 90 * DAY },
    { version: '2.100.0', publishedAt: NOW - 200 * DAY },
  ],
  ...over,
})

const good = (over: Partial<BugReportBody> = {}): BugReportBody => ({
  feature: FEATURE,
  title: 'Session list freezes after reconnect',
  steps: ['Open the sessions page', 'Disconnect the network for ten seconds', 'Reconnect and watch the list'],
  expected: 'The list refreshes by itself after the network returns',
  actual: 'The list stays frozen until the page is reloaded',
  evidence: 'Error: stream closed unexpectedly (code=1006)',
  severity: 'atrapalha',
  impactNegative: 'People lose live status of their running sessions',
  impactPositive: 'Live status keeps working across short outages',
  version: '2.253.3',
  os: 'linux',
  wsl: false,
  harness: 'claude',
  ...over,
})

const codes = (input: unknown, c = ctx()): RefusalCode[] => validateBugReport(input, c).refusals.map(r => r.code)

describe('a good report', () => {
  test('passes, carries a derived signature and no refusals', () => {
    const r = validateBugReport(good(), ctx())
    expect(r.ok).toBe(true)
    expect(r.refusals).toEqual([])
    expect(r.signature).toEqual({ signature: 'error: stream closed unexpectedly (code=N)', generic: false })
    expect(r.body?.feature).toBe(FEATURE)
  })
  test('criteria version is 1', () => { expect(CRITERIA_VERSION).toBe(1) })
  test('a non-object is refused, never thrown on', () => {
    for (const v of [null, 1, 'x', [], undefined]) expect(codes(v)).toEqual(['campo_invalido'])
  })
  test('wrong field types are named', () => {
    const r = validateBugReport({ ...good(), steps: 'x', title: 4 }, ctx())
    expect(r.ok).toBe(false)
    expect(r.refusals.filter(x => x.code === 'campo_invalido').map(x => x.field).sort()).toEqual(['steps', 'title'])
  })
})

describe('C1 feature', () => {
  test('catalog key accepted, including a measured:false one', () => {
    const unmeasured = [...FEATURE_BY_KEY.values()].find(f => (f as { measured?: false }).measured === false)
    expect(unmeasured).toBeDefined()
    expect(codes(good({ feature: unmeasured!.key }))).toEqual([])
  })
  test('every general bucket accepted, one per catalog area plus the eight fixed ones', () => {
    expect(BUG_BUCKETS.length).toBe(8 + AREAS.length)
    expect(AREAS.length).toBe(19)
    for (const b of BUG_BUCKETS) expect(codes(good({ feature: b }))).toEqual([])
    expect(isBugBucket('geral.outro')).toBe(true)
    expect(isBugBucket('geral.area.nao-existe')).toBe(false)
  })
  test('unknown refused with the reason', () => { expect(codes(good({ feature: 'web.rota.inventada' }))).toEqual(['feature_desconhecida']) })
  test('an injected lookup replaces the catalog', () => {
    expect(codes(good({ feature: 'x.y' }), ctx({ featureExists: k => k === 'x.y' }))).toEqual([])
  })
})

describe('C2 version', () => {
  test.each([
    ['latest', '2.253.3', []],
    ['one of the last three, even if old', '2.253.1', []],
    ['published within 60 days', '2.200.0', ['versao_antiga']],
    ['older than 60 days and not among last three', '2.100.0', ['versao_antiga']],
    ['not semver', 'latest', ['versao_invalida']],
    ['almost semver', '2.253', ['versao_invalida']],
    ['unpublished and lower than the newest', '2.150.0', ['versao_invalida']],
  ])('%s (%s)', (_n, version, expected) => { expect(codes(good({ version }))).toEqual(expected as RefusalCode[]) })
  test('within 60 days passes even beyond the last three', () => {
    const c = ctx({ releases: [
      { version: '3.0.4', publishedAt: NOW - 1 * DAY }, { version: '3.0.3', publishedAt: NOW - 2 * DAY },
      { version: '3.0.2', publishedAt: NOW - 3 * DAY }, { version: '3.0.1', publishedAt: NOW - 30 * DAY },
    ] })
    expect(codes(good({ version: '3.0.1' }), c)).toEqual([])
  })
  test('a higher unpublished version is accepted and flagged', () => {
    const r = validateBugReport(good({ version: '2.254.0' }), ctx())
    expect(r.ok).toBe(true)
    expect(r.flags).toEqual(['versao_nao_confirmada'])
  })
  test('with no known releases a semver is accepted and flagged', () => {
    const r = validateBugReport(good(), ctx({ releases: [] }))
    expect(r.ok).toBe(true)
    expect(r.flags).toEqual(['versao_nao_confirmada'])
  })
})

describe('C3 environment', () => {
  test.each([['freebsd'], [''], ['Linux']])('os %p refused', os => { expect(codes(good({ os: os as never }))).toEqual(['ambiente_invalido']) })
  test.each([['linux'], ['darwin'], ['win32']])('os %p accepted', os => { expect(codes(good({ os: os as never }))).toEqual([]) })
  test('wsl must be a boolean', () => { expect(codes({ ...good(), wsl: 'yes' })).toEqual(['campo_invalido']) })
  test('unknown harness refused, known accepted', () => {
    expect(codes(good({ harness: 'emacs' }))).toEqual(['ambiente_invalido'])
    expect(codes(good({ harness: 'codex' }))).toEqual([])
  })
})

describe('C4 steps', () => {
  test.each([
    ['one step', ['Open the settings page now']],
    ['eleven steps', Array.from({ length: 11 }, () => 'Click the same button again')],
    ['a step with two words', ['Open settings', 'Click the save button']],
    ['empty list', []],
  ])('%s refused', (_n, steps) => { expect(codes(good({ steps }))).toEqual(['passos_insuficientes']) })
  test('two and ten accepted', () => {
    expect(codes(good({ steps: ['Open the settings page', 'Click the save button'] }))).toEqual([])
    expect(codes(good({ steps: Array.from({ length: 10 }, () => 'Click the same button again') }))).toEqual([])
  })
  test('a step over 300 characters is a field error, not vagueness', () => {
    expect(codes(good({ steps: ['word '.repeat(70), 'Click the save button'] }))).toEqual(['campo_invalido'])
  })
})

describe('C5 expected vs actual', () => {
  test.each([
    ['too short', 'works', 'does not'],
    ['two words', 'it works well', 'it fails'],
    ['same text', 'The list refreshes by itself after reconnect', 'The list refreshes by itself after reconnect'],
    ['nearly same (jaccard >= 0.8)', 'the list refreshes by itself after reconnect now', 'the list refreshes by itself after reconnect'],
  ])('%s refused', (_n, expected, actual) => { expect(codes(good({ expected, actual }))).toEqual(['esperado_obtido_vago']) })
  test('different wording accepted', () => { expect(codes(good())).toEqual([]) })
  test('jaccard helper', () => {
    expect(similarity('a b c', 'a b c')).toBe(1)
    expect(similarity('a b', 'c d')).toBe(0)
    expect(similarity('a b c d', 'a b c e')).toBeCloseTo(3 / 5)
  })
  test('over 600 characters is a field error', () => {
    expect(codes(good({ expected: 'long text here '.repeat(50) }))).toEqual(['campo_invalido'])
  })
})

describe('C6 evidence', () => {
  test('empty or blank refused', () => {
    expect(codes(good({ evidence: '' }))).toEqual(['sem_evidencia'])
    expect(codes(good({ evidence: '  \n ' }))).toEqual(['sem_evidencia'])
  })
  test('41 lines refused, 40 accepted', () => {
    expect(codes(good({ evidence: Array.from({ length: 41 }, (_, i) => `line ${i}`).join('\n') }))).toEqual(['evidencia_longa'])
    expect(codes(good({ evidence: Array.from({ length: 40 }, (_, i) => `line ${i}`).join('\n') }))).toEqual([])
  })
  test('2001 characters refused, 2000 accepted', () => {
    expect(codes(good({ evidence: 'x '.repeat(1000) + 'y' }))).toEqual(['evidencia_longa'])
    expect(codes(good({ evidence: 'x '.repeat(1000) }))).toEqual([])
  })
})

describe('C7 title', () => {
  test.each([['too short'], ['x'.repeat(121)], ['não funciona'], ['Not working'], ['  ERRO  ' + 'x'.repeat(0)]])('%p refused', title => {
    expect(codes(good({ title }))).toEqual(['titulo_vago'])
  })
  test('12 and 120 characters accepted', () => {
    expect(codes(good({ title: 'abcdefghijkl' }))).toEqual([])
    expect(codes(good({ title: 'a'.repeat(120) }))).toEqual([])
  })
  test('generic detection ignores accents and punctuation but not specific titles', () => {
    expect(isGenericTitle('Não funciona!')).toBe(true)
    expect(isGenericTitle('Help')).toBe(true)
    expect(isGenericTitle('Task board does not work on Safari')).toBe(false)
  })
})

describe('C8 closed lists', () => {
  test('severity and frequency', () => {
    expect(codes(good({ severity: 'grave' as never }))).toEqual(['campo_invalido'])
    expect(codes(good({ frequency: 'sempre' }))).toEqual([])
    expect(codes(good({ frequency: 'daily' as never }))).toEqual(['campo_invalido'])
  })
  test('impacts need 10+ characters', () => {
    expect(codes(good({ impactNegative: 'bad' }))).toEqual(['campo_invalido'])
    expect(codes(good({ impactPositive: '' }))).toEqual(['campo_invalido'])
  })
  test('workaround is capped', () => { expect(codes(good({ workaround: 'x'.repeat(301) }))).toEqual(['campo_invalido']) })
})

describe('C9 redaction', () => {
  // assembled at runtime so no secret-shaped literal is committed
  const KEY = ['sk', 'ant', 'A1b2C3d4E5f6G7h8I9j0K1l2'].join('-')
  test('app mode redacts first, then passes; the stored body is clean', () => {
    const r = validateBugReport(good({
      evidence: `Error: failed for ana@example.com from 203.0.113.7 reading /home/ana/app/a.ts using ${KEY}`,
    }), ctx())
    expect(r.ok).toBe(true)
    expect(r.body!.evidence).toBe('Error: failed for [EMAIL] from [IP] reading [CAMINHO]/a.ts using [REDACTED]')
  })
  test('app mode redacts every free-text field', () => {
    const r = validateBugReport(good({
      title: 'Crash when opening C:\\Users\\Ana\\notes.txt today', steps: ['Open ~/secret/plan.md in app', 'Mail ana@example.com about it'],
      workaround: 'use https://u:p@db.internal/x?y=1',
    }), ctx())
    expect(r.refusals).toEqual([])
    const all = JSON.stringify(r.body)
    for (const leak of ['Ana', 'secret', 'ana@', 'u:p', 'db.internal', 'y=1']) expect(all).not.toContain(leak)
  })
  test('the vault scrubber layer runs', () => {
    const r = validateBugReport(good({ actual: 'The page showed hunter2-super-secret in the header' }), ctx({ redact: { scrub: t => t.split('hunter2-super-secret').join('«vault:x»') } }))
    expect(r.body!.actual).toBe('The page showed «vault:x» in the header')
  })
  test('server mode verifies and refuses, never rewrites', () => {
    const s = ctx({ mode: 'server' })
    expect(codes(good({ evidence: `Error with ${KEY} in it` }), s)).toEqual(['contem_segredo'])
    expect(codes(good({ evidence: 'Error https://a:b@example.com/x' }), s)).toEqual(['contem_segredo', 'contem_dado_pessoal'])
    for (const evidence of ['Error for ana@example.com', 'Error at 203.0.113.7', 'Error at ::1 host', 'Error at https://example.com/x?q=1', 'Error at nas.local', 'Error in /home/ana/a.ts', 'Error in C:\\Users\\a\\b.txt'])
      expect(codes(good({ evidence }), s)).toEqual(['contem_dado_pessoal'])
  })
  test('server mode accepts text the app already redacted', () => {
    const app = validateBugReport(good({ evidence: 'Error for ana@example.com at /home/ana/a.ts' }), ctx())
    expect(app.ok).toBe(true)
    expect(validateBugReport(app.body, ctx({ mode: 'server' })).ok).toBe(true)
  })
  test('server mode sees through full-width and invisible spellings', () => {
    expect(codes(good({ evidence: 'Error for ana＠example.com' }), ctx({ mode: 'server' }))).toEqual(['contem_dado_pessoal'])
    expect(codes(good({ evidence: 'Error for an\u200Ba@example.com' }), ctx({ mode: 'server' }))).toEqual(['contem_dado_pessoal'])
  })
})

describe('C10 code', () => {
  const code = Array.from({ length: 8 }, (_, i) => `const v${i} = compute(${i});`).join('\n')
  test('16 code-looking lines refused, 15 accepted', () => {
    const lines = (n: number) => Array.from({ length: n }, (_, i) => `x${i}();`).join('\n')
    expect(codes(good({ actual: `The result was wrong\n${lines(8)}`, expected: `Should be right\n${lines(8)}` }))).toEqual(['codigo_demais'])
    expect(countCodeLines(lines(15))).toBe(15)
    expect(countCodeLines(lines(16))).toBe(16)
  })
  test('what counts as code', () => {
    expect(countCodeLines('import x from "y"\nfunction f() {\n}')).toBe(3)
    expect(countCodeLines('prose line\n    indented a\n    indented b\nprose')).toBe(2)
    expect(countCodeLines('prose\n    only one indented\nprose')).toBe(0)
    expect(countCodeLines(code)).toBe(8)
  })
  test('a stack trace is evidence, not code', () => {
    const trace = ['Error: boom', ...Array.from({ length: 30 }, (_, i) => `    at fn${i} (/a/b.ts:${i}:1)`)].join('\n')
    expect(countCodeLines(trace)).toBe(0)
  })
})

describe('C11 size and binary', () => {
  test.each([
    ['data uri', 'See data:image/png;base64,iVBORw0KGgo= here'],
    ['long base64', 'blob ' + 'QUJDZGVmMTIz'.repeat(20)],
    ['control character', 'bad \u0007 bell'],
    ['lone surrogate', 'bad \uD800 half'],
  ])('%s refused as binary', (_n, actual) => {
    const r = codes(good({ actual: actual + ' and the rest of the text', evidence: 'Error: fail' }), ctx({ mode: 'server' }))
    expect(r).toContain('binario')
  })
  test('body over 16 KB refused', () => {
    const cjk = (n: number, ch = '漢字語') => `${ch} `.repeat(Math.floor(n / 4))
    const wide = good({ steps: Array.from({ length: 10 }, () => cjk(1200)), expected: cjk(1500, '語字漢'), actual: cjk(1500), workaround: cjk(290), impactNegative: cjk(390), impactPositive: cjk(390), evidence: Array.from({ length: 40 }, () => 'line of evidence').join('\n') })
    expect(codes(wide, ctx({ mode: 'server' }))).toContain('grande_demais')
  })
})

describe('reporting', () => {
  test('all refusals are returned together, in criterion order, with the content flag only on C4–C7', () => {
    const r = validateBugReport(good({ feature: 'nope', steps: ['a b'], evidence: '', title: 'bug' }), ctx())
    expect(r.refusals.map(x => x.criterion)).toEqual(['C1', 'C4', 'C6', 'C7'])
    expect(r.refusals.map(x => x.content)).toEqual([false, true, true, true])
    expect(r.body).toBeUndefined()
  })
})

describe('shared vector file', () => {
  test('is well formed', async () => {
    const v = (await import('./__fixtures__/vectors.json')).default
    expect(Object.keys(v).sort()).toEqual(['canonicalJson', 'note', 'redactPersonal', 'redactReport', 'signature'])
  })
})

describe('other scripts, versions and line endings', () => {
  test.each(['Список сессий зависает после переподключения', '再接続後にセッション一覧が固まってしまう問題'])('title %s', title => {
    expect(codes(good({ title }))).toEqual([])
  })
  test('steps written without spaces are counted by characters', () => {
    expect(codes(good({ steps: ['セッション画面を開く', '保存ボタンを押す'] }))).toEqual([])
    expect(codes(good({ steps: ['開く', '押す'] }))).toEqual(['passos_insuficientes'])
  })
  test('repeating a generic title does not make it specific', () => {
    expect(codes(good({ title: 'nao funciona nao funciona' }))).toEqual(['titulo_vago'])
  })
  test.each(['2.253.3-ana.silva.acme', '2.254.0-ana.silva.acme', '2.254.0+host.acme'])('no free text in version %s', version => {
    expect(codes(good({ version }))).toEqual(['versao_invalida'])
  })
  test('a closed pre-release suffix of a newer version is accepted', () => {
    expect(validateBugReport(good({ version: '2.254.0-beta.1' }), ctx()).flags).toEqual(['versao_nao_confirmada'])
  })
  test('every line ending counts', () => {
    expect(codes(good({ evidence: 'Error a\r'.repeat(60) }), ctx({ mode: 'server' }))).toContain('evidencia_longa')
  })
})

describe('evidence that is not code, and code that is not a trace', () => {
  test('an indented JSON response passes', () => {
    const evidence = JSON.stringify({ error: { code: 500, message: 'boom happened', details: { a: 1, b: [1, 2], c: null, d: true } }, meta: { z: { q: 1, w: 2, e: 3, r: 4 } } }, null, 4)
    expect(codes(good({ evidence }))).toEqual([])
  })
  test('a line that only starts with "at" is not a stack frame', () => {
    expect(codes(good({ evidence: Array(38).fill('at x = foo();').join('\n') }))).toEqual(['codigo_demais'])
  })
  test.each(['data:,hello%20world', 'data:;base64,iVBORw0KGgo'])('%s is binary', uri => {
    expect(codes(good({ evidence: `Error ${uri}` }))).toEqual(['binario'])
  })
})

describe('size is refused before anything is redacted', () => {
  test.each(['app', 'server'] as const)('%s mode answers a 100 KB field at once', mode => {
    let redactions = 0
    const c = ctx({ mode, redact: { scrub: t => { redactions++; return t } } })
    const started = performance.now()
    expect(codes(good({ evidence: 'pass-'.repeat(20_000) }), c)).toEqual(['evidencia_longa', 'grande_demais'])
    expect(performance.now() - started).toBeLessThan(100)
    expect(redactions).toBe(0)
  })
})
