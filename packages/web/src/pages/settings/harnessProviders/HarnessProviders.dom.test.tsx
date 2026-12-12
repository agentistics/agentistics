/**
 * HARNESS.CONFIG-PELA-INTERFACE S9 — the provider list (option C) and the 4-step connect window (option B's window),
 * driven in a DOM: every provider of the catalogue listed, search, the access form drawn from the method's fields, models
 * with a default, the test step (ok / refused / cannot tell), the Hermes default window, and the community fallback.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { act, createElement as h } from 'react'
import type { Root } from 'react-dom/client'

let createRoot: typeof import('react-dom/client').createRoot
let Section: typeof import('./HarnessProvidersSection').default
let root: Root | undefined
const originalFetch = globalThis.fetch
const KEY = 'sk-ant-TEST-0123456789abcdef'

beforeAll(async () => {
  GlobalRegistrator.register({ width: 1280, height: 900 })
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  window.matchMedia = (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia
  ;({ createRoot } = await import('react-dom/client'))
  Section = (await import('./HarnessProvidersSection')).default
})
afterAll(async () => { globalThis.fetch = originalFetch; await GlobalRegistrator.unregister() })

const testOk = { state: 'ok', at: new Date().toISOString(), latencyMs: 420, models: 20, sentence: { en: 'ok', pt: 'ok' } }
const connection = (over: Record<string, unknown> = {}) => ({
  id: 'openrouter', name: 'OpenRouter', harnessIds: { opencode: 'openrouter', hermes: 'openrouter' }, useIn: { opencode: true, hermes: true }, storage: 'sealed', terminal: {},
  methodId: 'api', fields: [{ key: 'key', set: true, last4: 'a91f' }], models: { opencode: { enabled: null, default: 'anthropic/claude-sonnet-4.6' } }, lastTest: testOk, protectable: false, ...over,
})
const apiMethod = { id: 'api', type: 'api', label: 'API key', fields: [{ key: 'key', kind: 'text', label: 'API key', secret: true }] }
const providers = [
  { id: 'anthropic', name: 'Anthropic', harness: 'opencode', sharedId: 'anthropic', env: ['ANTHROPIC_API_KEY'], family: 'anthropic', methods: [apiMethod], modelCount: 20, models: [], popular: 2, connected: false, logo: '/api/harness-providers/logo/anthropic' },
  { id: 'openrouter', name: 'OpenRouter', harness: 'opencode', sharedId: 'openrouter', env: [], family: 'openrouter', methods: [apiMethod], modelCount: 371, models: [], popular: 1, connected: true },
  { id: 'azure', name: 'Azure', harness: 'opencode', sharedId: null, env: [], family: 'other', methods: [{ id: 'api:0', type: 'api', label: 'API key', fields: [{ key: 'resourceName', kind: 'text', label: 'Resource name', secret: false }, { key: 'key', kind: 'text', label: 'API key', secret: true }] }], modelCount: 40, models: [], popular: null, connected: false },
  { id: 'github-copilot', name: 'GitHub Copilot', harness: 'opencode', sharedId: null, env: [], family: 'other', methods: [{ id: 'oauth:0', type: 'oauth', label: 'GitHub.com', fields: [] }], modelCount: 30, models: [], popular: null, connected: false },
  ...Array.from({ length: 40 }, (_, i) => ({ id: `p${i}`, name: `Provider ${String(i).padStart(2, '0')}`, harness: 'opencode', sharedId: null, env: [], family: 'openai-compatible', methods: [apiMethod], modelCount: 1, models: [], popular: null, connected: false })),
]

let posts: { path: string; body: any }[] = []
let engine = true
let connectAnswer: () => Response = () => Response.json({ ok: true, value: connection({ id: 'anthropic', name: 'Anthropic', harnessIds: { opencode: 'anthropic', hermes: 'anthropic' } }) })

beforeEach(() => {
  posts = []; engine = true
  connectAnswer = () => Response.json({ ok: true, value: connection({ id: 'anthropic', name: 'Anthropic', harnessIds: { opencode: 'anthropic', hermes: 'anthropic' } }) })
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (init?.method === 'POST') {
      const path = url.replace('/api/harness-providers', '')
      posts.push({ path, body: JSON.parse(String(init.body)) })
      if (path === '/connect') return connectAnswer()
      if (path === '/set-models') return Response.json({ ok: true, value: connection() })
      if (path === '/test') return Response.json({ ok: true, value: testOk })
      return Response.json({ ok: true, value: connection() })
    }
    if (url === '/api/harness-providers') return Response.json(engine ? { engine: true, harnesses: [{ harness: 'opencode', available: true }, { harness: 'hermes', available: true }] } : { engine: false, harnesses: [] })
    if (url === '/api/harness-providers/connections') return Response.json({ ok: true, value: [connection()] })
    if (url.startsWith('/api/harness-providers/catalog?harness=hermes')) return Response.json({ ok: true, value: { harness: 'hermes', source: 'registry', generatedAt: 'x', providers: [
      { ...providers[1], harness: 'hermes' }, { id: 'nous', name: 'Nous Portal', harness: 'hermes', sharedId: null, env: [], family: 'other', methods: [{ id: 'hermes:oauth', type: 'oauth', label: 'Sign in', fields: [], unsupported: { en: 'later', pt: 'depois' } }], modelCount: 3, models: [], popular: null, connected: false },
      { id: 'deepseek', name: 'DeepSeek', harness: 'hermes', sharedId: 'deepseek', env: [], family: 'other', methods: [apiMethod], modelCount: 2, models: [], popular: null, connected: false },
    ] } })
    if (url.startsWith('/api/harness-providers/catalog')) return Response.json({ ok: true, value: { harness: 'opencode', source: 'serve', generatedAt: 'x', providers } })
    if (url.startsWith('/api/harness-providers/models')) return Response.json({ ok: true, value: [{ id: 'claude-sonnet-5', name: 'Claude Sonnet 5', context: 200000, costIn: 3, costOut: 15 }, { id: 'claude-haiku-5', name: 'Claude Haiku 5' }] })
    return Response.json({})
  }) as typeof fetch
})
afterEach(() => { act(() => root?.unmount()); root = undefined; document.body.innerHTML = '' })

const flush = async () => { for (let i = 0; i < 8; i++) await act(async () => { await new Promise(r => setTimeout(r, 0)) }) }
const $ = (sel: string) => document.querySelector(sel) as HTMLElement | null
const $$ = (sel: string) => Array.from(document.querySelectorAll(sel)) as HTMLElement[]
const click = async (el: Element | null) => { expect(el).not.toBeNull(); await act(async () => { (el as HTMLElement).click() }); await flush() }
const byText = (sel: string, text: string) => $$(sel).find(e => (e.textContent ?? '').includes(text)) ?? null
async function type(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!
  await act(async () => { setter.call(input, value); input.dispatchEvent(new Event('input', { bubbles: true })) })
  await flush()
}

async function mount(lang: 'en' | 'pt' = 'en') {
  const el = document.createElement('div'); document.body.append(el)
  root = createRoot(el)
  act(() => root!.render(h(Section, { lang, fallback: h('div', { 'data-fallback': true }, 'old form') })))
  await flush()
  return el
}

describe('provider list (option C)', () => {
  test('r5 a successful Remove clears the previous failure notice', async () => {
    const fetchBefore = globalThis.fetch
    let failed = false
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith('/remove') && !failed) {
        failed = true
        return Response.json({ ok: false, sentence: { en: 'Failed previous removal', pt: 'Falhou antes' } })
      }
      return fetchBefore(input, init)
    }) as typeof fetch
    await mount()
    await click($('[data-hp-connection="openrouter"] button[aria-expanded]'))
    await click($('[data-hp-remove]'))
    await click(byText('[role="dialog"] button', 'Remove'))
    expect(document.body.textContent).toContain('Failed previous removal')
    await click($('[data-hp-remove]'))
    await click(byText('[role="dialog"] button', 'Remove'))
    expect(document.body.textContent).not.toContain('Failed previous removal')
  })
  test('r4 Remove revokes the key in terminal files too', async () => {
    await mount()
    await click($('[data-hp-connection="openrouter"] button[aria-expanded]'))
    await click($('[data-hp-remove]'))
    await click(byText('[role="dialog"] button', 'Remove'))
    expect(posts.find(p => p.path === '/remove')?.body).toEqual({ connectionId: 'openrouter', terminal: true })
  })
  test('a connection shows its harness chips, its test state, and opens in its row', async () => {
    await mount('pt')
    expect($('[data-hp-connection="openrouter"]')).not.toBeNull()
    expect($('[data-hp-chip="opencode"]')!.dataset.on).toBe('true')
    expect($('[data-hp-chip="hermes"]')!.dataset.on).toBe('true')
    expect($('[data-hp-state="ok"]')!.textContent).toBe('Funcionando')
    expect($('[data-hp-detail]')).toBeNull()
    await click($('[data-hp-connection="openrouter"] button[aria-expanded]'))
    const detail = $('[data-hp-detail]')!
    expect(detail.textContent).toContain('Chave no cofre · termina em a91f')
    expect(detail.textContent).toContain('Trocar chave')
    expect(detail.textContent).toContain('Testar agora')
    expect(detail.textContent).toContain('Usar também fora do agentistics')
    // each assistant's default has its own row
    expect($('[data-hp-default-row="opencode"]')!.textContent).toContain('OpenRouter · anthropic/claude-sonnet-4.6')
    expect($('[data-hp-default-row="hermes"]')!.textContent).toContain('Nenhum escolhido')
  })

  test('r10 (RE-QA r9 c): a CUSTOM connection shows the same visible switch + unencrypted warning, and sends what it shows', async () => {
    const original = globalThis.fetch
    const custom = connection({ id: 'custom:litellm', name: 'LiteLLM', harnessIds: { opencode: 'litellm' }, useIn: { opencode: true }, custom: { baseUrl: 'https://llm.example.com/v1' }, terminal: {} })
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url === '/api/harness-providers/connections') return Response.json({ ok: true, value: [custom] })
      if (url.endsWith('/discover')) return Response.json({ ok: true, value: { models: ['m-a'], test: testOk } })
      return original(input, init)
    }) as typeof fetch
    await mount()
    await click($('[data-hp-connection="custom:litellm"] button[aria-expanded]'))
    // the row's own switch carries the warning too
    expect($('[data-hp-outside]')!.textContent).toContain('unencrypted')
    // the row switch opens the custom window: the switch is VISIBLE there, on as asked, with the warning
    await click($('[data-hp-detail] [role="switch"]'))
    expect($('[data-hp-connect]')!.dataset.flow).toBe('custom')
    const sw = $('[data-hp-connect] [data-hp-terminal] [role="switch"]')!
    expect(sw).not.toBeNull()
    expect(sw.getAttribute('aria-checked')).toBe('true')
    expect($('[data-hp-connect] [data-hp-terminal]')!.textContent).toContain('unencrypted')
    // turning it off in the window is what is sent
    await click(sw)
    const inputs = $$('[data-hp-connect] input') as HTMLInputElement[]
    if (!inputs[0]!.value) await type(inputs[0]!, 'LiteLLM')
    if (!inputs[1]!.value) await type(inputs[1]!, 'https://llm.example.com/v1')
    await click($('[data-hp-primary]'))
    await click($('[data-hp-primary]'))
    expect(posts.find(p => p.path === '/custom')!.body.terminal).toBe(false)
    globalThis.fetch = original
  })

  test('r10: a NEW custom provider starts with the switch visible and OFF, and sends terminal:false', async () => {
    const original = globalThis.fetch
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => String(input).endsWith('/discover')
      ? Response.json({ ok: true, value: { models: ['m-a'], test: testOk } }) : original(input, init)) as typeof fetch
    await mount()
    await click($('[data-hp-connect-open]'))
    await click($('[data-hp-row="custom"]'))
    const sw = $('[data-hp-connect] [data-hp-terminal] [role="switch"]')!
    expect(sw.getAttribute('aria-checked')).toBe('false')
    expect(sw.getAttribute('aria-label') ?? '').toContain('unencrypted')
    const inputs = $$('[data-hp-connect] input') as HTMLInputElement[]
    await type(inputs[0]!, 'Proxy')
    await type(inputs[1]!, 'https://example.com/v1')
    await click($('[data-hp-primary]'))
    await click($('[data-hp-primary]'))
    expect(posts.find(p => p.path === '/custom')!.body.terminal).toBe(false)
    globalThis.fetch = original
  })

  test('"Testar agora" asks the host to test that connection', async () => {
    await mount()
    await click($('[data-hp-connection="openrouter"] button[aria-expanded]'))
    await click($('[data-hp-test-now]'))
    expect(posts.find(p => p.path === '/test')?.body).toEqual({ connectionId: 'openrouter' })
  })

  /** `/connections` answers with `rows`; `/extend` answers with the first one extended to Hermes. */
  const withConnections = (rows: Record<string, unknown>[]) => {
    const base = globalThis.fetch
    let current = rows
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === '/api/harness-providers/connections') return Response.json({ ok: true, value: current })
      if (String(input).endsWith('/extend')) {
        posts.push({ path: '/extend', body: JSON.parse(String(init!.body)) })
        current = [{ ...current[0]!, useIn: { opencode: true, hermes: true } }]
        return Response.json({ ok: true, value: current[0] })
      }
      return base(input, init)
    }) as typeof fetch
  }
  const onlyOpencode = (over: Record<string, unknown> = {}) => connection({ useIn: { opencode: true }, harnessIds: { opencode: 'openrouter' }, models: {}, ...over })

  test('D10: the other assistant\'s chip gives it the saved key — no wizard, no secret, nothing re-pasted', async () => {
    withConnections([onlyOpencode()])
    await mount('pt')
    const chip = $('[data-hp-add="hermes"]')!
    expect(chip.getAttribute('aria-label')).toBe('Usar OpenRouter também no Hermes, com a mesma chave')
    await click(chip)
    expect(posts).toEqual([{ path: '/extend', body: { connectionId: 'openrouter', harness: 'hermes' } }])
    expect($('[data-hp-connect]')).toBeNull()
    expect($('[data-hp-chip="hermes"]')!.dataset.on).toBe('true')
    expect($('[data-hp-add]')).toBeNull()
    expect($('[data-hp-detail]')).not.toBeNull()
    // Hermes had no default model anywhere: it is asked for now
    expect(document.body.textContent).toContain('OpenRouter · Hermes')
  })

  for (const [what, over, why] of [
    ['a sign-in', { storage: 'oauth', methodId: 'oauth:0', fields: [] }, 'Account sign-in stays in OpenCode'],
    ['a key still in plain text', { storage: 'harness-file', protectable: true }, 'Protect the key first'],
    ['a provider Hermes does not know', { id: 'azure', name: 'Azure', harnessIds: { opencode: 'azure' } }, 'Hermes does not know this provider'],
  ] as const) test(`D10: ${what} has no add button and says why`, async () => {
    withConnections([onlyOpencode(over)])
    await mount()
    expect($('[data-hp-add]')).toBeNull()
    expect($('[data-hp-chip="hermes"]')!.getAttribute('title')).toContain(why)
  })

  test('with no engine the previous OpenCode form is drawn instead', async () => {
    engine = false
    await mount()
    expect($('[data-fallback]')).not.toBeNull()
    expect($('[data-harness-providers]')).toBeNull()
  })

  test('no bottom-border accent on a selected chip or step (glass + gradient edge instead)', async () => {
    await mount()
    const on = $('[data-hp-chip="opencode"]')!
    expect(on.style.borderBottom).toBe(on.style.borderTop)
    // the gradient edge itself is checked in the live frames (happy-dom drops a layered background)
    expect(on.getAttribute('style') ?? '').toContain('border: 1px solid transparent')
  })
})

describe('connect window (4 steps)', () => {
  for (const [name, baseUrl] of [['LiteLLM', 'http://localhost:4000'], ['OmniRoute', 'http://localhost:20128/v1']]) test(`r5 ${name} preset discovers proxy aliases without a key`, async () => {
    await mount()
    await click($('[data-hp-connect-open]'))
    await click($('[data-hp-row="custom"]'))
    await click($(`[data-hp-preset="${name}"]`))
    const inputs = $$('[data-hp-connect] input') as HTMLInputElement[]
    expect(inputs[0]!.value).toBe(name!)
    expect(inputs[1]!.value).toBe(baseUrl!)
    expect(inputs[2]!.value).toBe('')
    const orig = globalThis.fetch
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith('/discover')) { posts.push({ path: '/discover', body: JSON.parse(String(init!.body)) }); return Response.json({ ok: true, value: { models: ['proxy-alias'], test: testOk } }) }
      return orig(input, init)
    }) as typeof fetch
    await click($('[data-hp-primary]'))
    expect(posts.find(p => p.path === '/discover')!.body).toEqual({ baseUrl })
    expect($('[data-hp-connect]')!.textContent).toContain('proxy-alias')
  })
  test('step 1 lists EVERY provider of the catalogue, popular first, and the search narrows it', async () => {
    await mount()
    await click($('[data-hp-connect-open]'))
    expect($('[data-hp-connect]')!.dataset.step).toBe('1')
    expect($('[data-hp-step="current"]')!.textContent).toContain('Provider')
    const rows = $$('[data-hp-connect] [data-hp-row]').map(r => r.dataset.hpRow)
    expect(rows.filter(r => r !== 'custom')).toHaveLength(providers.length)
    expect(rows.slice(0, 2)).toEqual(['openrouter', 'anthropic'])
    expect(rows.at(-1)).toBe('custom')
    await type($('[data-hp-connect] input')! as HTMLInputElement, 'provider 1')
    const hits = $$('[data-hp-connect] [data-hp-row]').map(r => r.dataset.hpRow).filter(r => r !== 'custom')
    expect(hits).toHaveLength(10)
    expect((byText('[data-hp-connect] [role="presentation"]', 'result') ?? $('[data-hp-connect]'))!.textContent).toContain('10 results')
  })

  test('the whole flow: provider → key → models + default → test ok + use in', async () => {
    await mount()
    await click($('[data-hp-connect-open]'))
    await click($('[data-hp-row="anthropic"]'))
    await click($('[data-hp-primary]'))
    expect($('[data-hp-connect]')!.dataset.step).toBe('2')
    expect($('[data-hp-connect]')!.textContent).toContain('Paste the key')
    expect($('[data-hp-secure]')).not.toBeNull()
    expect($('[data-hp-terminal]')).not.toBeNull()
    // r9 (RE-QA r8 item 3): writing the key to the harness's own file is an explicit, labelled opt-in, OFF by default
    const termSwitch = $('[data-hp-terminal] [role="switch"], [data-hp-terminal] button')!
    expect(termSwitch.getAttribute('aria-checked') ?? termSwitch.getAttribute('aria-pressed')).toBe('false')
    expect(termSwitch.getAttribute('aria-label') ?? '').toContain('unencrypted')
    expect($('[data-hp-terminal]')!.textContent).toContain('off by default')
    // nothing typed: the screen says what to do, and stays
    await click($('[data-hp-primary]'))
    expect($('[data-hp-error]')!.textContent).toBe('Fill in the marked fields.')
    await type($('[data-hp-connect] input[data-masked]')! as HTMLInputElement, KEY)
    await click($('[data-hp-primary]'))
    expect($('[data-hp-connect]')!.dataset.step).toBe('3')
    expect($('[data-hp-models]')!.textContent).toContain('Claude Sonnet 5')
    await click($('[data-hp-make-default="claude-sonnet-5"]'))
    expect($('[data-hp-row="model-claude-sonnet-5"]')!.textContent).toContain('Default')
    // r7 (b): the default badge wears the prototype's accent pill (.pill.info), never a grey one
    const badge = $('[data-hp-row="model-claude-sonnet-5"] [data-hp-default-badge]')!
    expect(badge.style.color).toBe('var(--accent-blue)')
    expect(badge.style.background).toBe('var(--accent-blue-dim)')
    await click($('[data-hp-primary]'))
    expect($('[data-hp-connect]')!.dataset.step).toBe('4')
    const connect = posts.find(p => p.path === '/connect')!
    expect(connect.body).toMatchObject({ providerId: 'anthropic', harness: 'opencode', methodId: 'api', fields: { key: { value: KEY } }, useIn: ['opencode', 'hermes'], terminal: false, test: true })
    expect(posts.find(p => p.path === '/set-models')!.body).toMatchObject({ connectionId: 'anthropic', harness: 'opencode', enabled: ['claude-sonnet-5'], default: 'claude-sonnet-5' })
    expect($('[data-hp-test="ok"]')!.textContent).toContain('Working')
    expect($('[data-hp-row="usein-hermes"]')!.textContent).toContain('no need to paste the key again')
    expect($('[data-hp-primary]')!.textContent).toBe('Done')
    // the typed key is never echoed back onto the screen as text
    expect(document.body.textContent).not.toContain(KEY)
    await click($('[data-hp-primary]'))
    expect($('[data-hp-connect]')).toBeNull()
  })

  for (const lang of ['en', 'pt'] as const) test(`asked from outside for Hermes: the window opens on it, a default is pre-marked, and a refused write is said (${lang})`, async () => {
    const { providerConnectStore } = await import('../../../lib/accountSignIn')
    const refusal = { en: 'Hermes did not accept the model setting.', pt: 'O Hermes não aceitou a configuração do modelo.' }
    const before = globalThis.fetch
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith('/set-models')) { posts.push({ path: '/set-models', body: JSON.parse(String(init!.body)) }); return Response.json({ ok: false, code: 'write-failed', sentence: refusal }, { status: 422 }) }
      return before(input, init)
    }) as typeof fetch
    providerConnectStore.request('hermes')
    await mount(lang)
    expect(providerConnectStore.get()).toBeNull() // taken once
    await click($('[data-hp-row="deepseek"]'))
    await click($('[data-hp-primary]'))
    await type($('[data-hp-connect] input[data-masked]')! as HTMLInputElement, KEY)
    await click($('[data-hp-primary]'))
    expect($('[data-hp-row="model-claude-sonnet-5"] [data-hp-default-badge]')).not.toBeNull()
    await click($('[data-hp-primary]'))
    expect(posts.find(p => p.path === '/set-models')!.body).toMatchObject({ harness: 'hermes', default: 'claude-sonnet-5', enabled: null })
    expect($('[data-hp-error]')!.textContent).toBe(refusal[lang])
    expect($('[data-hp-test="ok"]')).toBeNull()
  })

  test('a refused key: the screen says so and asks for another one', async () => {
    connectAnswer = () => Response.json({ ok: false, code: 'test-refused', sentence: { en: 'refused', pt: 'recusada' } }, { status: 422 })
    await mount('pt')
    await click($('[data-hp-connect-open]'))
    await click($('[data-hp-row="anthropic"]'))
    await click($('[data-hp-primary]'))
    await type($('[data-hp-connect] input[data-masked]')! as HTMLInputElement, KEY)
    await click($('[data-hp-primary]'))
    await click($('[data-hp-primary]'))
    expect($('[data-hp-test="refused"]')!.textContent).toContain('Chave recusada')
    expect($('[data-hp-test="refused"]')!.textContent).toContain('gere outra no site')
    expect($('[data-hp-connect]')!.textContent).toContain('Colar outra chave')
    expect($('[data-hp-primary]')!.textContent).toBe('Testar de novo')
  })

  test('no network is "could not test", never "key refused"', async () => {
    connectAnswer = () => Response.json({ ok: true, value: connection({ id: 'anthropic', name: 'Anthropic', lastTest: { state: 'unknown', at: 'x', sentence: { en: '', pt: '' } } }) })
    await mount()
    await click($('[data-hp-connect-open]'))
    await click($('[data-hp-row="anthropic"]'))
    await click($('[data-hp-primary]'))
    await type($('[data-hp-connect] input[data-masked]')! as HTMLInputElement, KEY)
    await click($('[data-hp-primary]'))
    await click($('[data-hp-primary]'))
    expect($('[data-hp-test="unknown"]')!.textContent).toContain('Could not test right now')
    expect($('[data-hp-test="unknown"]')!.textContent).not.toContain('refused')
    expect($('[data-hp-primary]')!.textContent).toBe('Finish anyway')
    expect($('[data-hp-secondary]')!.textContent).toBe('Test again')
  })

  test('the access form is drawn from the method fields (Azure: resource name + key)', async () => {
    await mount()
    await click($('[data-hp-connect-open]'))
    await click($('[data-hp-row="azure"]'))
    await click($('[data-hp-primary]'))
    const text = $('[data-hp-connect]')!.textContent!
    expect(text).toContain('Resource name')
    expect($$('[data-hp-connect] input').length).toBe(2)
  })

  for (const lang of ['en', 'pt'] as const) test(`r6 custom step 2 keeps address and models together, then tests and saves (${lang})`, async () => {
    await mount(lang)
    await click($('[data-hp-connect-open]'))
    await click($('[data-hp-row="custom"]'))
    expect($('[data-hp-connect]')!.dataset.flow).toBe('custom')
    expect($('[data-hp-step="current"]')!.textContent).toContain(lang === 'pt' ? 'Endereço' : 'Address')
    globalThis.fetch = ((orig => async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith('/discover')) { posts.push({ path: '/discover', body: JSON.parse(String(init!.body)) }); return Response.json({ ok: true, value: { models: ['gpt-5.6-terra', 'qwen3.8-coder'], test: testOk } }) }
      return orig(input, init)
    })(globalThis.fetch)) as typeof fetch
    const inputs = $$('[data-hp-connect] input') as HTMLInputElement[]
    await type(inputs[0]!, 'Company LiteLLM')
    await type(inputs[1]!, 'https://llm.example.com/v1')
    await click($('[data-hp-primary]'))
    expect(posts.find(p => p.path === '/discover')!.body).toEqual({ baseUrl: 'https://llm.example.com/v1' })
    expect($('[data-hp-connect]')!.dataset.step).toBe('2')
    expect($('[data-hp-models]')!.textContent).toContain('gpt-5.6-terra')
    const fields = $$('[data-hp-connect] input') as HTMLInputElement[]
    expect(fields.slice(0, 3).map(i => i.value)).toEqual(['Company LiteLLM', 'https://llm.example.com/v1', ''])
    expect(fields[1]!.compareDocumentPosition($('[data-hp-models]')!) & 4).toBe(4)
    expect($$('[data-hp-step]').map(s => s.textContent)).toEqual(lang === 'pt' ? ['Endereço', '2Modelos', '3Teste'] : ['Address', '2Models', '3Test'])
    expect($('[data-hp-primary]')!.textContent).toBe(lang === 'pt' ? 'Testar e salvar' : 'Test and save')
    expect($('[data-hp-secondary]')!.textContent).toBe(lang === 'pt' ? 'Voltar' : 'Back')
    expect($('[data-hp-secondary]')!.compareDocumentPosition($('[data-hp-primary]')!) & 4).toBe(4)
    expect($('[data-hp-primary]')!.parentElement!.parentElement!.style.position).toBe('sticky')
    // r8: it covers the dialog's bottom padding (no row peeks out beneath the footer)
    expect($('[data-hp-footer]')!.style.bottom).toBe('calc(-1 * 22px)')
    expect($('[data-hp-footer]')!.style.marginBottom).toBe('calc(-1 * 22px)')
    // r9: the model search is always there (2 models here), and "+ Add a model" sits in the title line, BEFORE the list
    expect($('[data-hp-models] input')).not.toBeNull()
    expect($('[data-hp-row="add-model"]')!.compareDocumentPosition($('[data-hp-row="model-gpt-5.6-terra"]')!) & 4).toBe(4)
    // r7 (b): "+ Add a model" is the prototype's quiet line (.li .m), not a full list row
    expect($('[data-hp-row="add-model"]')!.style.color).toBe('var(--text-tertiary)')
    expect($('[data-hp-row="add-model"]')!.style.fontSize).toBe('11.5px')
    await click($('[data-hp-row="add-model"]'))
    const manual = ($$('[data-hp-connect] input') as HTMLInputElement[]).at(-1)!
    await type(manual, 'proxy-manual-alias')
    await click($$('[data-hp-connect] button').find(b => b.textContent === (lang === 'pt' ? 'Adicionar' : 'Add'))!)
    expect($('[data-hp-models]')!.textContent).toContain('proxy-manual-alias')
    await click($('[data-hp-primary]'))
    expect($('[data-hp-connect]')!.dataset.step).toBe('3')
    expect(posts.find(p => p.path === '/custom')!.body).toMatchObject({ name: 'Company LiteLLM', baseUrl: 'https://llm.example.com/v1', models: ['proxy-manual-alias'] })
  })

  test('custom flow: unchecking "Use in" on the last step is sent on finish', async () => {
    globalThis.fetch = ((orig => async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith('/discover')) return Response.json({ ok: true, value: { models: ['model-a'], test: testOk } })
      return orig(input, init)
    })(globalThis.fetch)) as typeof fetch
    await mount()
    await click($('[data-hp-connect-open]'))
    await click($('[data-hp-row="custom"]'))
    const inputs = $$('[data-hp-connect] input') as HTMLInputElement[]
    await type(inputs[0]!, 'Proxy')
    await type(inputs[1]!, 'https://example.com/v1')
    for (let i = 0; i < 3 && !$('[data-hp-row="usein-hermes"]'); i++) await click($('[data-hp-primary]'))
    const before = posts.filter(p => p.path === '/custom').length
    await click($('[data-hp-row="usein-hermes"] [role="checkbox"]')!)
    expect($('[data-hp-row="usein-hermes"] [role="checkbox"]')!.getAttribute('aria-checked')).toBe('false')
    await click($('[data-hp-primary]'))
    const sent = posts.filter(p => p.path === '/custom')
    expect(sent.length).toBe(before + 1)
    expect(sent.at(-1)!.body.useIn).toEqual(['opencode'])
  })

  test('an unavailable Hermes is not selected or submitted for a custom provider', async () => {
    const original = globalThis.fetch
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === '/api/harness-providers') return Response.json({ engine: true, harnesses: [{ harness: 'opencode', available: true }, { harness: 'hermes', available: false }] })
      if (String(input).endsWith('/discover')) return Response.json({ ok: true, value: { models: ['model-a'], test: testOk } })
      return original(input, init)
    }) as typeof fetch
    await mount()
    await click($('[data-hp-connect-open]'))
    await click($('[data-hp-row="custom"]'))
    const inputs = $$('[data-hp-connect] input') as HTMLInputElement[]
    await type(inputs[0]!, 'Proxy')
    await type(inputs[1]!, 'https://example.com/v1')
    await click($('[data-hp-primary]'))
    await click($('[data-hp-primary]'))
    expect(posts.find(p => p.path === '/custom')!.body.useIn).toEqual(['opencode'])
    expect($('[data-hp-row="usein-hermes"] [role="checkbox"]')!.getAttribute('aria-checked')).toBe('false')
    // r9: an absent Hermes says it is not installed (not "does not know this provider")
    expect($('[data-hp-row="usein-hermes"]')!.textContent).toContain('not installed')
  })

  test('r8 OAuth: the sign-in page opens from a link the person clicks (no script popup), and only an http(s) one', async () => {
    const original = globalThis.fetch
    const opened: unknown[] = []
    const realOpen = window.open
    window.open = ((...a: unknown[]) => { opened.push(a); return null }) as typeof window.open
    let url = 'https://github.com/login/device'
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => String(input).endsWith('/oauth/start')
      ? Response.json({ ok: true, value: { flowId: 'f1', url, instructions: 'Code ABCD-1234' } }) : original(input, init)) as typeof fetch
    try {
      for (const u of ['https://github.com/login/device', 'javascript:alert(1)']) {
        url = u
        await mount()
        await click($('[data-hp-connect-open]'))
        await click($('[data-hp-row="github-copilot"]'))
        await click($('[data-hp-primary]'))
        // r9: ONE sign-in CTA (the body's); the footer says Continue and waits for the sign-in to start
        expect($$('button').filter(b => (b.textContent ?? '').includes('Sign in with GitHub Copilot')).length).toBe(1)
        expect($('[data-hp-primary]')!.textContent).toBe('Continue')
        expect(($('[data-hp-primary]') as HTMLButtonElement).disabled).toBe(true)
        // r9: "Change" keeps its own width, so the provider name stays visible beside it (390)
        expect($('[data-hp-swap]')!.style.width).toBe('auto')
        expect($('[data-hp-chosen]')!.textContent).toContain('GitHub Copilot')
        await click($('[data-hp-oauth-start]'))
        expect(opened).toEqual([])
        expect($('[data-hp-oauth-start]')).toBeNull()
        const link = $('[data-hp-oauth-link]') as HTMLAnchorElement | null
        if (u.startsWith('https')) {
          expect(link!.getAttribute('href')).toBe(u)
          expect(link!.getAttribute('target')).toBe('_blank')
          expect(link!.getAttribute('rel')).toBe('noopener noreferrer')
          expect(document.body.textContent).toContain('Code ABCD-1234')
        } else expect(link).toBeNull()
        act(() => root?.unmount()); root = undefined; document.body.innerHTML = ''
      }
    } finally { window.open = realOpen }
  })

  test('a sign-in provider ticks OpenCode only in "Use in", and says why for Hermes', async () => {
    const original = globalThis.fetch
    const signIn = { id: 'openrouter', name: 'OpenRouter', harness: 'opencode', sharedId: 'openrouter', env: [], family: 'openrouter', methods: [{ id: 'oauth:0', type: 'oauth', label: 'Sign in', fields: [] }], modelCount: 3, models: [], popular: 1, connected: false }
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.startsWith('/api/harness-providers/catalog?harness=opencode')) return Response.json({ ok: true, value: { harness: 'opencode', source: 'serve', generatedAt: 'x', providers: [signIn] } })
      if (url.endsWith('/oauth/start')) return Response.json({ ok: true, value: { flowId: 'f1', url: 'https://example.com/signin', mode: 'code', instructions: '' } })
      if (url.endsWith('/oauth/finish')) return Response.json({ ok: true, value: connection({ storage: 'oauth', methodId: 'oauth:0', useIn: { opencode: true }, fields: [] }) })
      return original(input, init)
    }) as typeof fetch
    await mount()
    await click($('[data-hp-connect-open]'))
    await click($('[data-hp-row="openrouter"]'))
    await click($('[data-hp-primary]'))
    await click($('[data-hp-oauth-start]'))
    await type($('[data-hp-connect] input') as HTMLInputElement, 'code-123')
    for (let i = 0; i < 3 && !$('[data-hp-row="usein-hermes"]'); i++) await click($('[data-hp-primary]'))
    expect($('[data-hp-row="usein-opencode"] [role="checkbox"]')!.getAttribute('aria-checked')).toBe('true')
    const hermes = $('[data-hp-row="usein-hermes"] [role="checkbox"]')!
    expect(hermes.getAttribute('aria-checked')).toBe('false')
    await click(hermes)
    expect(hermes.getAttribute('aria-checked')).toBe('false')
    expect($('[data-hp-row="usein-hermes"]')!.textContent).toContain('Account sign-in stays in OpenCode')
  })

  for (const lang of ['pt', 'en'] as const) test(`429 tells the person to wait (${lang})`, async () => {
    const original = globalThis.fetch
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => String(input).endsWith('/discover')
      ? Response.json({ ok: false }, { status: 429 }) : original(input, init)) as typeof fetch
    await mount(lang)
    await click($('[data-hp-connect-open]'))
    await click($('[data-hp-row="custom"]'))
    const inputs = $$('[data-hp-connect] input') as HTMLInputElement[]
    await type(inputs[0]!, 'Proxy')
    await type(inputs[1]!, 'https://example.com/v1')
    await click($('[data-hp-primary]'))
    expect($('[data-hp-error]')!.textContent).toContain(lang === 'pt' ? 'Aguarde' : 'wait')
    // r9: VISIBLE — it lives inside the sticky footer, right above the actions, never below the fold of the body
    expect($('[data-hp-footer] [data-hp-error]')).not.toBeNull()
    expect($('[data-hp-footer] [data-hp-error]')!.compareDocumentPosition($('[data-hp-primary]')!) & 4).toBe(4)
  })

  test('the Hermes default window: connected ones ready, the others connectable', async () => {
    await mount('pt')
    await click($('[data-hp-default-open="hermes"]'))
    const box = $('[data-hp-default="hermes"]')!
    expect(box.textContent).toContain('Hermes conhece 3 provedores')
    expect($('[data-hp-row="ready-openrouter"]')!.textContent).toContain('Pronto')
    expect($('[data-hp-row="other-deepseek"]')).not.toBeNull()
    expect($('[data-hp-row="other-openrouter"]')).toBeNull()
    expect(box.textContent).toContain('sem “hermes setup”')
    // a provider that is not connected opens the connect window on it, in Hermes' catalogue
    await click($('[data-hp-row="other-deepseek"]'))
    expect($('[data-hp-connect]')!.dataset.step).toBe('2')
    expect($('[data-hp-connect]')!.textContent).toContain('DeepSeek')
  })
})
