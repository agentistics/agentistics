import { afterEach, describe, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

/**
 * pricing-sources.lint — the automatic price path reads OFFICIAL STRUCTURED contracts and nothing else.
 *
 * It replaces a chain that scraped three vendor pages, parsed their tables and imported a community JSON from
 * a GitHub branch. Any of those coming back — by name, by URL or by shape — fails here. A new feed is added by
 * a reviewed change to `ALLOWED_HOSTS` below AND to `SOURCES` in `pricing-sources.ts`.
 *
 * The scan covers the files that decide a price: `rates.ts` and every `pricing-*.ts` AND every module they
 * import, transitively (a scraper moved into a helper module is still on the price path). Comments are
 * stripped first (they may link a human page), and tests are exempt (their fixtures name what they refuse).
 */

const SERVER = join(import.meta.dir)
/** Every host the pricing code may name in a code literal: the one structured feed and the FX endpoint. */
export const ALLOWED_HOSTS = new Set(['openrouter.ai', 'economia.awesomeapi.com.br'])

/** Hosts a module reached only via config.ts may call: the pricing hosts plus GitHub (updates, releases) and loopback. */
// www.launchd.info: a help link in autostart.ts's user-facing macOS message (named, never fetched).
export const SUBTREE_HOSTS = new Set([...ALLOWED_HOSTS, 'github.com', 'raw.githubusercontent.com', 'api.github.com', 'localhost', '127.0.0.1', 'www.launchd.info'])

interface Violation { rule: string; text: string }

const stripComments = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/[^\n]*/gm, '$1')

/** Pure: every way the known bypasses look. Exported through the test only, so the negative fixtures can prove it. */
export function findViolations(source: string, opts: { config?: boolean; subtree?: boolean } = {}): Violation[] {
  const code = stripComments(source)
  const out: Violation[] = []
  const add = (rule: string, re: RegExp) => { for (const m of code.matchAll(re)) out.push({ rule, text: m[0].slice(0, 80) }) }
  add('html-parser', /<\s*(table|tr|th|td)\b/gi)
  add('html-parser', /\bDOMParser\b|\bparse5\b|\bcheerio\b|\bjsdom\b|\bhtmlparser2\b/g)
  add('html-reader', /\.match\(\s*\/<[a-z]/gi)
  // the server's own config module names LiteLLM as a PROVIDER; the dataset's file, repo and host stay banned there too
  add('community-dataset', opts.config ? /model_prices_and_context_window|models\.dev|BerriAI/gi : /litellm|model_prices_and_context_window|models\.dev|BerriAI/gi)
  add('github-raw', /raw\.githubusercontent\.com|github\.com\/[^'"`\s]*\/(blob|raw)\//gi)
  add('docs-scrape', /\/docs\/|llms\.txt|__NEXT_DATA__|application\/ld\+json/gi)
  add('removed-module', /pricing-(official|community|consensus)['"]/g)
  add('removed-module', /\b(fetchCommunityPricing|fetchOpenAiPricing|fetchGooglePricing|fetchAnthropicPricing|parseAnthropicPricing|mergePricingLayers|vetOfficialPricing)\b/g)
  // config.ts may NAME provider hosts (its provider table), but it may not ACQUIRE anything: no network client in it.
  if (opts.config) add('config-acquisition', /\bfetch\s*\(|\bXMLHttpRequest\b|\bWebSocket\s*\(|\bBun\.(?:fetch|connect)\b|from\s*['"](?:node:)?https?['"]|\bundici\b|\baxios\b|\bgot\s*\(/g)
  if (opts.config || opts.subtree) add('pricing-url', /https?:\/\/[^\s'"`]*pric(?:e|ing)/gi)
  // Modules reached only through config.ts name many hosts in data, but a network CALL to a literal host must still
  // be on the (wider) allowlist: otherwise moving an acquisition behind the config re-export would hide it.
  if (opts.subtree && !opts.config) {
    const call = /\b(?:fetch|got|axios(?:\.\w+)?|undici\.\w+|https?\.(?:get|request)|Bun\.fetch)\s*\(\s*['"`]https?:\/\/(?:[^\s\/'\"`@]*@)?([a-z0-9.-]+)/gi
    for (const m of code.matchAll(call)) {
      if (!SUBTREE_HOSTS.has(m[1]!.toLowerCase())) out.push({ rule: 'host-not-allowed', text: m[0] })
    }
    // Call shapes are open-ended (named imports, aliases, optional calls, dynamic imports), so a module that so much as
    // MENTIONS a network API or client module must keep EVERY literal host it names on the wider allowlist.
    const acquires = /\bfetch\b|\bXMLHttpRequest\b|\bWebSocket\b|\bEventSource\b|['"`](?:node:)?(?:https?|http2|net|tls|undici|axios|got|node-fetch|ky)['"`]/
    if (acquires.test(code)) {
      for (const m of code.matchAll(/https?:\/\/(?:[^\s\/'\"`@]*@)?([a-z0-9.-]+)/gi)) {
        if (!SUBTREE_HOSTS.has(m[1]!.toLowerCase()) && !out.some(o => o.rule === 'host-not-allowed' && o.text.includes(m[0]))) {
          out.push({ rule: 'host-not-allowed', text: m[0] })
        }
      }
    }
  }
  if (opts.config || opts.subtree) return out
  for (const m of code.matchAll(/https?:\/\/(?:[^\s\/'\"`@]*@)?([a-z0-9.-]+)/gi)) {
    if (!ALLOWED_HOSTS.has(m[1]!.toLowerCase())) out.push({ rule: 'host-not-allowed', text: m[0] })
  }
  for (const m of code.matchAll(/['"`]http:\/\//g)) out.push({ rule: 'plain-http', text: m[0] })
  return out
}

const isTest = (f: string) => /\.test\.tsx?$/.test(f)

/** The entry points of the price path inside `dir`: `rates.ts` and every `pricing-*.ts` that is not a test. */
function entryFiles(dir: string): string[] {
  return readdirSync(dir).filter(f => (f === 'rates.ts' || /^pricing-.*\.ts$/.test(f)) && !isTest(f)).map(f => join(dir, f))
}

/** Resolve a relative import specifier to a source file on disk, or null (a package, a type-only stub, a missing file). */
function resolveImport(from: string, spec: string): string | null {
  if (!spec.startsWith('.')) return null
  const base = resolve(dirname(from), spec)
  for (const c of [base, `${base}.ts`, `${base}.tsx`, join(base, 'index.ts')]) {
    if (/\.tsx?$/.test(c) && existsSync(c) && !isTest(c)) return c
  }
  return null
}

/**
 * The ONE module whose provider HOST NAMES are tolerated: the server's own `config.ts`, identified by its EXACT path
 * relative to the scanned directory (never by basename: a `helpers/config.ts` is an ordinary module scanned in
 * full). Its provider table names unrelated hosts (provider endpoints, localhost), so the host allowlist does not
 * apply to it. Everything else applies: its imports and re-exports are FOLLOWED like any other module's (so
 * `rates.ts -> config.ts -> vendor-prices.ts` is scanned), and it is scanned for the scraping patterns AND for
 * price acquisition (`config-acquisition`: any network client in it). Adding a path here is a reviewed change.
 */
const CONFIG_MODULE = 'config.ts'
const isConfigModule = (dir: string, file: string) => file === join(dir, CONFIG_MODULE)

/**
 * The build's own outputs, where the closure STOPS (neither scanned nor followed). Both are gitignored and hold
 * whatever the build put there, not price logic:
 *   - `embedded-dist.generated.ts` is the whole web bundle (`sse.ts` imports it): React, DOMParser, model names…
 *   - `engine-slot.generated.ts` points the official build at the engine checkout (`engine/load.ts` imports it),
 *     which drags the entire engine in. Nothing on the price path calls it.
 * They are stubs on a dev machine and real in release.yml, so following them passed everywhere but the release
 * (2.272.0). EXACT paths relative to the scanned directory, like `config.ts`: a `helpers/engine-slot.generated.ts`
 * or any other `*.generated.ts` is an ordinary module scanned in full.
 */
const BUILD_OUTPUTS = ['embedded-dist.generated.ts', 'engine-slot.generated.ts']
const isBuildOutput = (dir: string, file: string) => BUILD_OUTPUTS.some(o => file === join(dir, o))

/** Relative imports, re-exports, `require` and dynamic imports of one file in `dir`'s tree, resolved to files on disk. */
function importsOf(dir: string, file: string): string[] {
  const code = stripComments(readFileSync(file, 'utf8'))
  const out: string[] = []
  for (const m of code.matchAll(/(?:from|import|require)\s*\(?\s*['"](\.[^'"]*)['"]/g)) {
    const r = resolveImport(file, m[1]!)
    if (r && !isBuildOutput(dir, r)) out.push(r)
  }
  return out
}

function walk(dir: string, start: string[], seen: Set<string>): void {
  const todo = [...start]
  while (todo.length) {
    const file = todo.pop()!
    if (seen.has(file)) continue
    seen.add(file)
    todo.push(...importsOf(dir, file))
  }
}

/**
 * Two tiers. `direct`: every file reachable from the entry points by relative imports/re-exports/dynamic imports,
 * with config.ts itself as a leaf (full rules; config only tolerates provider host names). `viaConfig`: everything
 * config.ts imports or re-exports, transitively, that is not already direct. config pulls in most of the server,
 * so those modules legitimately talk to GitHub, localhost and so on: they are held to the scraping rules and the
 * "no price URL" rule, not to the host allowlist. Absolute paths, sorted.
 */
export function priceTiers(dir: string): { direct: string[]; viaConfig: string[] } {
  const direct = new Set<string>()
  const config = join(dir, CONFIG_MODULE)
  const todo = entryFiles(dir)
  while (todo.length) {
    const file = todo.pop()!
    if (direct.has(file)) continue
    direct.add(file)
    if (file === config) continue // its imports are the second tier
    todo.push(...importsOf(dir, file))
  }
  const via = new Set<string>()
  if (direct.has(config)) walk(dir, importsOf(dir, config), via)
  for (const f of direct) via.delete(f)
  return { direct: [...direct].sort(), viaConfig: [...via].sort() }
}

export const priceClosure = (dir: string): string[] => priceTiers(dir).direct

/** Files exempt from one subtree rule, each with its reason: XML-ish readers, not HTML price pages. */
const SUBTREE_EXEMPT: Record<string, string[]> = {
  'workflow-metrics.ts': ['html-reader'], // reads <result>/<usage> tags out of a workflow's own log
  'workflow-usage.ts': ['html-reader'],
}

/** Scan both tiers of `dir`; each hit is reported as `<file relative to dir>: <rule> <text>`. */
export function scanPricePath(dir: string): string[] {
  const { direct, viaConfig } = priceTiers(dir)
  const rel = (f: string) => f.slice(dir.length + 1)
  const scan = (files: string[], opts: (f: string) => { config?: boolean; subtree?: boolean }) =>
    files.flatMap(f => findViolations(readFileSync(f, 'utf8'), opts(f))
      .filter(v => !(SUBTREE_EXEMPT[rel(f)] ?? []).includes(v.rule) || !opts(f).subtree)
      .map(v => `${rel(f)}: ${v.rule} ${v.text}`))
  return [...scan(direct, f => ({ config: isConfigModule(dir, f) })), ...scan(viaConfig, () => ({ subtree: true }))]
}

const pricingFiles = (): string[] => priceClosure(SERVER).map(f => f.slice(SERVER.length + 1))

describe('the automatic price path', () => {
  test('the scan sees the files that matter (an empty sweep would pass vacuously)', () => {
    const files = pricingFiles()
    expect(files).toContain('rates.ts')
    expect(files).toContain('pricing-sources.ts')
    expect(files).toContain('pricing-openrouter.ts')
    expect(files).toContain('pricing-cache.ts')
  })

  test('the closure is the entry files plus what they import, and nothing from the unrelated rest of the server', () => {
    const files = pricingFiles()
    expect(files).toContain('config.ts') // a leaf of the direct tier; what it imports is the second tier
    expect(files).not.toContain('index.ts')
    expect(files.length).toBeLessThan(15) // a runaway closure would mean a non-price module was pulled in
  })

  test('what config.ts imports is scanned too (second tier), and it is not empty', () => {
    const { viaConfig } = priceTiers(SERVER)
    const rel = viaConfig.map(f => f.slice(SERVER.length + 1))
    expect(rel).toContain('data-dir.ts')
    expect(rel).toContain('env-config.ts')
    expect(rel).not.toContain('config.ts')
    expect(rel.every(f => !f.endsWith('.test.ts'))).toBe(true)
  })

  test('no pricing source file reads HTML, a community dataset or a doc page, or names a host off the allowlist', () => {
    expect(scanPricePath(SERVER)).toEqual([])
  })

  test('the removed chain is gone from disk', () => {
    const present = readdirSync(SERVER).filter(f => /^pricing-(official|community|consensus)\./.test(f))
    expect(present).toEqual([])
  })

  test('every automatic source is a fixed https host on the allowlist', async () => {
    const { SOURCES } = await import('./pricing-sources')
    expect(SOURCES.length).toBeGreaterThan(0)
    for (const s of SOURCES) {
      const u = new URL(s.url)
      expect(u.protocol).toBe('https:')
      expect(ALLOWED_HOSTS.has(u.hostname)).toBe(true)
      expect(s.hosts.every(h => ALLOWED_HOSTS.has(h))).toBe(true)
    }
  })
})

describe('negative fixtures: the lint catches the known bypasses', () => {
  const caught = (src: string, rule: string) => expect(findViolations(src).map(v => v.rule)).toContain(rule)

  test('an HTML fetch of a vendor page', () => {
    caught("const html = await (await fetch('https://platform.claude.com/docs/en/about-claude/pricing')).text()", 'host-not-allowed')
    caught("fetch('https://platform.claude.com/docs/en/about-claude/pricing')", 'docs-scrape')
  })
  test('a table parser', () => {
    caught("for (const t of html.match(/<table[\\s\\S]*?<\\/table>/gi) ?? []) {}", 'html-parser')
    caught("const rows = html.matchAll(/<tr[^>]*>/gi)", 'html-parser')
    caught("import { JSDOM } from 'jsdom'", 'html-parser')
  })
  test('the community dataset and GitHub raw', () => {
    caught("fetch('https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json')", 'community-dataset')
    caught("fetch('https://raw.githubusercontent.com/x/y/main/p.json')", 'github-raw')
    caught("const u = 'https://github.com/BerriAI/litellm/blob/main/model_prices_and_context_window.json'", 'github-raw')
  })
  test('a documentation / framework-internal scrape', () => {
    caught("fetch('https://openrouter.ai/docs/models')", 'docs-scrape')
    caught("JSON.parse(html.match(/__NEXT_DATA__/)![0])", 'docs-scrape')
    caught("fetch('https://example.com/llms.txt')", 'docs-scrape')
  })
  test('resurrecting the removed chain', () => {
    caught("import { fetchCommunityPricing } from './pricing-community'", 'removed-module')
    caught("const x = parseAnthropicPricing(html)", 'removed-module')
  })
  test('plain http and an unlisted host', () => {
    caught("fetch('http://openrouter.ai/api/v1/models')", 'plain-http')
    caught("fetch('https://api.example.org/prices')", 'host-not-allowed')
  })
  test('what is legitimate passes: the allowlisted hosts, and a link inside a comment', () => {
    expect(findViolations("// human page: https://platform.claude.com/docs/en/about-claude/pricing\nfetch('https://openrouter.ai/api/v1/models')")).toEqual([])
    expect(findViolations("/* https://github.com/BerriAI/litellm/blob/main/x.json */ const a = 1")).toEqual([])
  })
})

describe('negative fixture: a scraper hidden in a helper module (the QA mutant)', () => {
  const dirs: string[] = []
  const fixture = (files: Record<string, string>): string => {
    const d = mkdtempSync(join(tmpdir(), 'price-lint-')); dirs.push(d)
    for (const [name, body] of Object.entries(files)) { mkdirSync(dirname(join(d, name)), { recursive: true }); writeFileSync(join(d, name), body) }
    return d
  }
  afterEach(() => { while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true }) })

  const SCRAPER = "export const prices = async () => (await (await fetch('https://platform.claude.com/docs/en/about-claude/pricing')).text()).match(/<td>(.*?)<\\/td>/g)\n"

  test('a scraper imported by rates.ts is found though its file name says nothing about prices', () => {
    const d = fixture({ 'rates.ts': "import { prices } from './vendor-prices'\nexport const x = prices\n", 'vendor-prices.ts': SCRAPER })
    const found = scanPricePath(d)
    expect(found.some(f => f.startsWith('vendor-prices.ts: host-not-allowed'))).toBe(true)
    expect(found.some(f => f.startsWith('vendor-prices.ts: docs-scrape'))).toBe(true)
  })
  test('it is found through two hops, a re-export and a dynamic import', () => {
    const d = fixture({
      'pricing-sources.ts': "export * from './a'\n", 'a.ts': "export const f = () => import('./sub/b')\n", 'sub/b.ts': "import './c'\n", 'sub/c.ts': SCRAPER,
    })
    expect(scanPricePath(d).some(f => f.startsWith('sub/c.ts: '))).toBe(true)
  })
  test('a scraper in a helper NAMED config.ts is still found, with its imports followed (the r2 bypass)', () => {
    const d = fixture({
      'rates.ts': "import { p } from './helpers/config'\nexport const x = p\n",
      'helpers/config.ts': "export * from '../vendor-prices'\n", 'vendor-prices.ts': SCRAPER,
    })
    const found = scanPricePath(d)
    expect(found.some(f => f.startsWith('vendor-prices.ts: docs-scrape'))).toBe(true)
    const d2 = fixture({ 'rates.ts': "import './helpers/config'\n", 'helpers/config.ts': SCRAPER })
    expect(scanPricePath(d2).some(f => f.startsWith('helpers/config.ts: host-not-allowed'))).toBe(true)
  })
  test('the real config module: host names tolerated, but its imports are followed and it is scanned for scraping', () => {
    const d = fixture({ 'rates.ts': "import './config'\n", 'config.ts': "export const u = 'https://api.example.org/x'\n" })
    expect(scanPricePath(d)).toEqual([]) // a provider host name inside config itself is fine
    const d2 = fixture({ 'rates.ts': "import './config'\n", 'config.ts': "export const t = html.match(/<td>(.*?)<\\/td>/g)\n" })
    expect(scanPricePath(d2).some(f => f.startsWith('config.ts: html-parser'))).toBe(true)
  })
  test('rates.ts -> config.ts -> vendor-prices.ts with a scraper now FAILS (config no longer hides what it imports)', () => {
    const d = fixture({ 'rates.ts': "import './config'\n", 'config.ts': "import './vendor-prices'\nexport const u = 'https://api.example.org/x'\n", 'vendor-prices.ts': SCRAPER })
    const found = scanPricePath(d)
    expect(found.some(f => f.startsWith('vendor-prices.ts: html-parser'))).toBe(true)
    expect(found.some(f => f.startsWith('vendor-prices.ts: docs-scrape'))).toBe(true)
    const d2 = fixture({ 'rates.ts': "import './config'\n", 'config.ts': "export * from './vendor-prices'\n", 'vendor-prices.ts': SCRAPER })
    expect(scanPricePath(d2).some(f => f.startsWith('vendor-prices.ts: '))).toBe(true)
  })
  test('the build outputs are not on the price path, whatever the build put in them (the 2.272.0 release failure)', () => {
    const d = fixture({
      'rates.ts': "import './config'\nimport './pricing-helper'\n",
      'pricing-helper.ts': 'export const a = 1\n',
      'config.ts': "import './sse'\nimport './load'\n",
      'sse.ts': "import { dist } from './embedded-dist.generated'\nexport const d = dist\n",
      'load.ts': "import { createEngine } from './engine-slot.generated'\nexport const e = createEngine\n",
      'embedded-dist.generated.ts': "export const dist = 'new DOMParser(); litellm <table> https://react.dev/docs/x'\n",
      'engine-slot.generated.ts': "import { c } from './engine/index'\nexport const createEngine = c\n",
      'engine/index.ts': SCRAPER,
    })
    expect(scanPricePath(d)).toEqual([])
  })
  test('cutting at the build outputs keeps the teeth: a scraper beside them, or in another *.generated.ts, FAILS', () => {
    const d = fixture({
      'rates.ts': "import './embedded-dist.generated'\nimport './pricing-helper'\nimport './table.generated'\n",
      'pricing-helper.ts': SCRAPER, 'table.generated.ts': SCRAPER, 'embedded-dist.generated.ts': 'export const a = 1\n',
    })
    const found = scanPricePath(d)
    expect(found.some(f => f.startsWith('pricing-helper.ts: docs-scrape'))).toBe(true)
    expect(found.some(f => f.startsWith('table.generated.ts: docs-scrape'))).toBe(true)
  })
  test('a nested namesake of a build output is an ordinary module: a scraper in it FAILS', () => {
    for (const name of BUILD_OUTPUTS) {
      const nested = `helpers/${name}`
      const d = fixture({ 'rates.ts': `import './${nested.slice(0, -3)}'\n`, [nested]: SCRAPER })
      expect(scanPricePath(d).some(f => f.startsWith(`${nested}: docs-scrape`))).toBe(true)
      const viaConfig = fixture({ 'rates.ts': "import './config'\n", 'config.ts': `import './${nested.slice(0, -3)}'\n`, [nested]: SCRAPER })
      expect(scanPricePath(viaConfig).some(f => f.startsWith(`${nested}: docs-scrape`))).toBe(true)
    }
  })
  test('both excepted paths are gitignored build outputs (other generated files may exist)', () => {
    const ignored = readFileSync(join(SERVER, '..', '..', '..', '.gitignore'), 'utf8').split('\n')
    for (const name of BUILD_OUTPUTS) expect(ignored).toContain(`packages/server/server/${name}`)
  })
  test('a named import of a network client (undici request, node:https get) to an unlisted host via config FAILS', () => {
    const viaConfig = (body: string) => fixture({
      'rates.ts': "import { prices } from './config'\nexport const rate = prices\n",
      'config.ts': "export { prices } from './vendor-rates'\n",
      'vendor-rates.ts': body,
    })
    const undici = viaConfig("import { request } from 'undici'\nexport const prices = async () => Number(await (await request('https://vendor.example/plans')).body.text())\n")
    expect(scanPricePath(undici).some(f => f.startsWith('vendor-rates.ts: host-not-allowed'))).toBe(true)
    const https = viaConfig("import { get as g } from 'node:https'\nexport const prices = () => g('https://vendor.example/plans', () => {})\n")
    expect(scanPricePath(https).some(f => f.startsWith('vendor-rates.ts: host-not-allowed'))).toBe(true)
    const optional = viaConfig("export const prices = async () => (await fetch?.('https://vendor.example/plans'))?.text()\n")
    expect(scanPricePath(optional).some(f => f.startsWith('vendor-rates.ts: host-not-allowed'))).toBe(true)
    const dynamic = viaConfig("export const prices = async () => { const { get: g } = await import(`node:https`); g('https://vendor.example/plans', () => {}) }\n")
    expect(scanPricePath(dynamic).some(f => f.startsWith('vendor-rates.ts: host-not-allowed'))).toBe(true)
    // userinfo before "@" is not the destination: https://openrouter.ai@vendor.example goes to vendor.example
    const userinfo = viaConfig("import { get as g } from 'node:https'\nexport const prices = () => g('https://openrouter.ai@vendor.example/plans', () => {})\n")
    expect(scanPricePath(userinfo).some(f => f.startsWith('vendor-rates.ts: host-not-allowed'))).toBe(true)
    // a module that never touches the network may still NAME hosts in data
    const data = viaConfig("export const prices = { home: 'https://vendor.example/' }\n")
    expect(scanPricePath(data).some(f => f.includes('host-not-allowed'))).toBe(false)
  })
  test('rates -> config -> vendor-rates fetching an unlisted host FAILS (the QA counterexample); GitHub passes', () => {
    const d = fixture({
      'rates.ts': "import { prices } from './config'\nexport const rate = prices\n",
      'config.ts': "export { prices } from './vendor-rates'\n",
      'vendor-rates.ts': "export const prices = async () => Number(await (await fetch('https://vendor.example/plans')).text())\n",
    })
    expect(scanPricePath(d).some(f => f.startsWith('vendor-rates.ts: host-not-allowed'))).toBe(true)
    const ok = fixture({
      'rates.ts': "import './config'\n", 'config.ts': "export * from './updates'\n",
      'updates.ts': "export const latest = () => fetch('https://api.github.com/repos/x/y/releases/latest')\nexport const l = () => fetch('http://localhost:3000/x')\n",
    })
    expect(scanPricePath(ok).filter(f => f.startsWith('updates.ts'))).toEqual([])
  })
  test('config itself acquiring a non-API page fails (fetch, HTML, docs)', () => {
    const d = fixture({ 'rates.ts': "import './config'\n", 'config.ts': "export const page = () => fetch('https://platform.claude.com/docs/en/about-claude/pricing').then(r => r.text())\n" })
    const rules = scanPricePath(d).filter(f => f.startsWith('config.ts: ')).join('\n')
    expect(rules).toContain('config-acquisition')
    expect(rules).toContain('docs-scrape')
    expect(rules).toContain('pricing-url')
    expect(findViolations("const r = await fetch(url)", { config: true }).map(v => v.rule)).toContain('config-acquisition')
    expect(findViolations("export const base = 'https://api.openai.com/v1'", { config: true })).toEqual([])
  })
  test('the same scraper in a file nothing on the price path imports is out of scope (and a test file never counts)', () => {
    const d = fixture({ 'rates.ts': 'export const x = 1\n', 'elsewhere.ts': SCRAPER, 'pricing-x.test.ts': SCRAPER })
    expect(scanPricePath(d)).toEqual([])
  })
})
