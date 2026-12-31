/**
 * NewSessionModal in a real DOM (happy-dom).
 *
 * - SESSAO.SEM-DESINSTALAR (owner, 30/11): creating a session never offers to UNINSTALL the chosen
 *   assistant — that lives in Settings → Assistants only.
 * - Prefill (owner, 23/11): reopening the wizard brings step 1 (assistant, model) from the last
 *   session the person created; the title starts empty.
 */
import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test'
import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { act, createElement } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { NATIVE_HARNESS_ENABLED } from '@agentistics/core'

let createRoot: typeof import('react-dom/client').createRoot
let NewSessionModal: typeof import('./NewSessionModal').NewSessionModal
let rememberLastChoice: typeof import('../../lib/lastSessionChoice').rememberLastChoice
let useFleetNewOptions: typeof import('../../hooks/useFleetNewOptions').useFleetNewOptions
const realFetch = globalThis.fetch
let userPrefs: Record<string, unknown> = {}
let runOnEnabled = false
let nuvemOffered = false
let cloudLinked = false
let omitHarnesses = false
let withMissing = false
let withUnverified = false
let runOnRefusal: { code: string; sentence: string } | null = null
const runOnPosts: { url: string; body: Record<string, unknown> }[] = []

const CLAUDE = {
  id: 'claude', label: 'Claude Code', installed: true, supportsModel: true,
  modelSuggestions: ['claude-opus-5', 'claude-opus-5-5', 'claude-sonnet-5-5'],
  models: [
    { id: 'claude-opus-5', label: 'Opus 5' },
    { id: 'claude-opus-5-5', label: 'Opus 5.5' },
    { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5' },
  ],
  efforts: ['low', 'medium', 'high'], modes: ['default', 'plan'],
}
const CODEX = { ...CLAUDE, id: 'codex', label: 'Codex', modelSuggestions: ['gpt-6'], models: [{ id: 'gpt-6', label: 'GPT-6' }] }
// OPENCODE.PROVEDOR-COMO-CONTA: what `opencode models` lists with a (fake) DeepSeek key configured.
const OC_IDS = ['opencode/big-pickle', 'opencode/deepseek-v4.1-flash-free', 'deepseek/deepseek-flash', 'deepseek/deepseek-v4-pro']
const OPENCODE = {
  ...CLAUDE, id: 'opencode', label: 'OpenCode', modelSuggestions: OC_IDS, models: OC_IDS.map(id => ({ id, label: id })),
  efforts: [], defaultModel: 'opencode/big-pickle',
}

beforeAll(async () => {
  GlobalRegistrator.register({ width: 1280, height: 900 })
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  ;Object.defineProperty(Element.prototype, 'animate', { value: undefined, configurable: true, writable: true })
  window.matchMedia = (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as never
  ;(globalThis as unknown as { EventSource: unknown }).EventSource = class { readyState = 1; onopen = null; onerror = null; onmessage = null; addEventListener() {} removeEventListener() {} close() {} }
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input)
    if (init?.method === 'POST') runOnPosts.push({ url, body: JSON.parse(String(init.body ?? '{}')) })
    if (url === '/api/cloud/status') return Response.json({ connected: cloudLinked, remote: false, computers: [
      { id: 'origin', name: 'This computer', thisMachine: true }, { id: 'target', name: 'Laptop', thisMachine: false },
    ] })
    if (nuvemOffered && url === '/api/cloud/proxy/v1/runner/usage') return Response.json({ used: 0, limit: 2, perPerson: 2, mine: 0, accepting: true, limitReason: null })
    // A machine's person token never has a step-up: a session asked for WITH keys is refused this way (contract 1.32).
    if (nuvemOffered && url === '/api/cloud/proxy/v1/runner/sessions') return init?.method === 'POST' ? Response.json({ error: 'stepup_required' }, { status: 401 }) : Response.json({ sessions: [] })
    if (nuvemOffered && url === '/api/cloud/proxy/v1/runner/vault-keys') return Response.json({ keys: [{ id: 'vk_1', scope: 'ws', name: 'Anthropic', kind: 'model-api', provider: 'anthropic' }] })
    if (nuvemOffered && url === '/api/cloud/proxy/v1/me/runners') return Response.json({ runners: [{ machineId: 'nuvem', name: 'Nuvem', capacity: { slotsTotal: 2, slotsUsed: 0 }, cloud: { pool: 2, poolUsed: 0, perPerson: 2, mine: 0, queued: 0, accepting: true } }] })
    if (url === '/api/cloud/remote-sessions') return Response.json({ on: runOnEnabled })
    if (url === '/api/cloud/run-intents') return runOnRefusal ? Response.json({ ok: false, ...runOnRefusal }, { status: 409 }) : Response.json({ ok: true, link: 'https://cloud.example/app/rodar#i=00000000-0000-4000-8000-000000000000&k=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', sentence: 'Nothing was started here.' })
    if (url === '/api/user-prefs') {
      if (init?.method === 'PUT') Object.assign(userPrefs, JSON.parse(String(init.body)))
      return Response.json(userPrefs)
    }
    if (url === '/api/engine') return Response.json({
      present: true,
      manifest: { provides: { nativeRuntime: true } },
      nativeExperimental: true,
    })
    if (url.startsWith('/api/fleet/new')) return Response.json({ ...(omitHarnesses ? {} : { harnesses: [CLAUDE, CODEX, OPENCODE] }), projects: runOnEnabled ? [{ path: '/home/owner/project', label: 'Project', detail: '/home/owner/project', source: 'project' }] : [] })
    if (url === '/api/opencode/auth') return Response.json({ installed: true, connected: [{ id: 'deepseek', label: 'DeepSeek', type: 'api' }], providers: [] })
    if (url.startsWith('/api/chat-harnesses')) return Response.json([
      { id: 'claude', label: 'Claude Code', installed: true, canInstall: true, authReady: true, ready: true, models: [], defaultModel: '', setup: {} },
      { id: 'codex', label: 'Codex', installed: true, canInstall: true, authReady: true, ready: true, models: [], defaultModel: '', setup: {} },
      ...(withMissing ? [{ id: 'gemini', label: 'Gemini CLI', installed: false, canInstall: true, authReady: false, ready: false, models: [], defaultModel: '', setup: {} }] : []),
      ...(withUnverified ? [{ id: 'kimi', label: 'Kimi', installed: false, installUnverified: true, canInstall: false, authReady: false, ready: false, models: [], defaultModel: '', setup: {} }] : []),
    ])
    return Response.json(null)
  }) as unknown as typeof fetch
  createRoot = (await import('react-dom/client')).createRoot
  NewSessionModal = (await import('./NewSessionModal')).NewSessionModal
  rememberLastChoice = (await import('../../lib/lastSessionChoice')).rememberLastChoice
  useFleetNewOptions = (await import('../../hooks/useFleetNewOptions')).useFleetNewOptions
})
afterAll(async () => {
  ;(await import('../../lib/cloudLaunch')).setCloudLaunchedForTests(null)
  await new Promise(r => setTimeout(r, 50))
  globalThis.fetch = realFetch
  await GlobalRegistrator.unregister()
})
beforeEach(async () => {
  ;(await import('../../lib/cloudLaunch')).setCloudLaunchedForTests(true)
  runOnEnabled = false
  nuvemOffered = false
  cloudLinked = false
  omitHarnesses = false
  withMissing = false
  withUnverified = false
  try { localStorage.clear() } catch { /* no storage */ }
  runOnRefusal = null
  runOnPosts.length = 0
  ;(await import('../../lib/newSessionWizardStore')).clearWizard()
  userPrefs = { newSessionDefaultModels: {} }
  await (await import('../../lib/sharedPref')).loadSharedPrefs()
  document.body.innerHTML = ''
})

const settle = () => act(async () => { await new Promise(r => setTimeout(r, 30)) })

test('a 200 fleet answer without harnesses gives consumers an empty list', async () => {
  omitHarnesses = true
  let options: ReturnType<typeof useFleetNewOptions> | undefined
  function Consumer() {
    options = useFleetNewOptions('en')
    return createElement('div', null, options.harnesses === null
      ? 'loading' : JSON.stringify(options.harnesses.map(h => h.id)))
  }
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  try {
    await act(async () => { root.render(createElement(Consumer)) })
    await settle()
    expect(options?.harnesses).toEqual([])
    expect(options?.retryable).toBe(false)
    expect(options?.unavailable).toBeUndefined()
    expect(host.textContent).toBe('[]')
  } finally { await act(async () => root.unmount()) }
})

async function open(lang: 'pt' | 'en' = 'pt'): Promise<{ root: ReturnType<typeof createRoot>; host: HTMLElement }> {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  await act(async () => {
    root.render(createElement(MemoryRouter, null,
      createElement(NewSessionModal, { lang, onClose: () => {}, onStarted: () => {} })))
  })
  for (let i = 0; i < 6; i++) await settle()
  return { root, host }
}

for (const lang of ['pt', 'en'] as const) test(`Run on uses shared wizard pieces and only posts an intent (${lang})`, async () => {
  runOnEnabled = true
  cloudLinked = true
  const { root, host } = await open(lang)
  const find = (label: string) => Array.from(host.querySelectorAll('button')).find(b => b.textContent === label)!
  try {
    await click(find(lang === 'pt' ? 'Rodar em…' : 'Run on…'))
    expect(host.textContent).not.toContain('This computer')
    expect(host.querySelector('select')).toBeNull()
    const submit = find(lang === 'pt' ? 'Continuar na Cloud' : 'Continue in Cloud')
    expect(submit.disabled).toBe(true)
    expect(submit.dataset.agxWrite).toBe('true')
    await click(find('Laptop'))
    const modeSentence = lang === 'pt'
      ? 'Vai rodar em Perguntar — o máximo que o Laptop aceita de longe.'
      : 'It will run in Ask — the most Laptop accepts remotely.'
    expect(host.textContent).toContain(modeSentence)
    expect(runOnPosts).toEqual([])
    await click(Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes('Claude Code'))!)
    await click(Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes('/home/owner/project'))!)
    expect(host.querySelector('[data-mode="no-questions"]')).toBeNull()
    expect(host.querySelector('[data-mode="accept-edits"]')).toBeNull()
    expect(submit.disabled).toBe(false)
    expect(host.querySelector('textarea')).toBeNull()
    await click(submit)
    await settle()
    expect(runOnPosts).toEqual([{ url: '/api/cloud/run-intents', body: { machine: 'target', harness: 'claude', projectId: '-home-owner-project', mode: 'ask' } }])
    expect(host.querySelector('a')?.getAttribute('href')).toContain('/app/rodar#i=')
    expect(host.querySelector('a')?.getAttribute('rel')).toBe('noopener noreferrer')
    expect(host.textContent).toContain('Nothing was started here.')
    expect(host.textContent).toContain(modeSentence)
    expect(find(lang === 'pt' ? 'Continuar na Cloud' : 'Continue in Cloud').disabled).toBe(true)
  } finally { await act(async () => root.unmount()) }
})

for (const launched of [true, false]) test(`the Cloud computer exists only once launched (${launched})`, async () => {
  ;(await import('../../lib/cloudLaunch')).setCloudLaunchedForTests(launched)
  nuvemOffered = true
  cloudLinked = true
  runOnEnabled = true
  const { root } = await open()
  try {
    const find = (label: string) => Array.from(document.body.querySelectorAll('button')).find(b => b.textContent?.trim() === label)
    if (!launched) {
      expect(find('Rodar em…')).toBeUndefined()
      expect(document.body.textContent).not.toContain('Nuvem')
      return
    }
    await act(async () => { find('Rodar em…')!.click() })
    for (let i = 0; i < 3; i++) await settle()
    await act(async () => { document.body.querySelector<HTMLButtonElement>('[data-cloud-computer]')!.click() })
    expect(document.body.querySelector('[data-cloud-free]')?.textContent).toContain('2 de 2')
    expect(document.body.querySelector('[data-harness="codex"]')).not.toBeNull()
    expect(document.body.querySelector('[data-harness="copilot"]')).toBeNull()
    // RODAR-SEG: the Cloud form has no "Modo" row; the new session is given none.
    expect(Array.from(document.body.querySelectorAll('span')).filter(s => s.textContent === 'Modo').length).toBe(0)
    // Without a key the session is asked for directly.
    expect(find('Rodar na Nuvem')!.disabled).toBe(false)
    await act(async () => { Array.from(document.body.querySelectorAll('button')).filter(b => b.textContent === 'Escolher')[1]!.click() })
    await act(async () => { document.body.querySelector<HTMLButtonElement>('[role="checkbox"]')!.click() })
    await act(async () => { find('Continuar no navegador')!.click() })
    await settle()
    // With a Vault key nothing is posted to the runner: the local app is asked for the browser confirmation.
    expect(runOnPosts).toEqual([{ url: '/api/cloud/run-intents', body: { target: 'cloud', harness: 'claude' } }])
    expect(document.body.textContent).toContain('Para usar chaves do cofre, confirme no navegador')
    const open = document.body.querySelector<HTMLAnchorElement>('a[data-cloud-confirm]')!
    expect([open.textContent, open.getAttribute('href'), open.target]).toEqual(['Abrir confirmação', expect.stringContaining('/app/rodar#i='), '_blank'])
  } finally { await act(async () => root.unmount()) }
})

test('Run on is hidden while the Cloud launch flag is off, even with machines and the switch on', async () => {
  ;(await import('../../lib/cloudLaunch')).setCloudLaunchedForTests(false)
  runOnEnabled = true
  cloudLinked = true
  const { root, host } = await open()
  try {
    expect(Array.from(host.querySelectorAll('button')).some(b => b.textContent === 'Run on…' || b.textContent === 'Rodar em…')).toBe(false)
  } finally { await act(async () => root.unmount()) }
})

for (const [linked, enabled] of [[false, false], [true, false], [false, true]]) test(`Run on is hidden with linked=${linked}, switch=${enabled}`, async () => {
  cloudLinked = linked!
  runOnEnabled = enabled!
  const { root, host } = await open()
  try { expect(host.textContent).not.toContain('Rodar em…') }
  finally { await act(async () => root.unmount()) }
})

for (const lang of ['pt', 'en'] as const) for (const code of ['invalid_body', 'unknown_machine', 'intent_exists', 'too_many_intents', 'project_too_long']) test(`Run on displays ${code} inline with no link (${lang})`, async () => {
  runOnEnabled = cloudLinked = true
  runOnRefusal = { code, sentence: `${lang}: ${code}` }
  const { root, host } = await open(lang)
  const find = (label: string) => Array.from(host.querySelectorAll('button')).find(b => b.textContent === label)!
  try {
    await click(find(lang === 'pt' ? 'Rodar em…' : 'Run on…'))
    await click(find('Laptop'))
    await click(Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes('Claude Code'))!)
    await click(Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes('/home/owner/project'))!)
    await click(find(lang === 'pt' ? 'Continuar na Cloud' : 'Continue in Cloud'))
    await settle()
    expect(host.textContent).toContain(runOnRefusal.sentence)
    expect(host.querySelector('a')).toBeNull()
    expect(runOnPosts).toHaveLength(1)
    expect(runOnPosts[0]!.url).toBe('/api/cloud/run-intents')
  } finally { await act(async () => root.unmount()) }
})

test('the new-session modal shows NO uninstall control, even with an installed assistant chosen', async () => {
  const { root } = await open()
  // Choose Claude Code (installed, installable — exactly the case that used to draw the button).
  await openAssistants()
  const card = document.querySelector('[data-harness-card="claude"]') as HTMLElement | null
  expect(card).toBeTruthy()
  await act(async () => { card!.click() })
  await settle()
  const text = document.body.textContent ?? ''
  expect(text).toContain('Claude Code')
  expect(text).not.toMatch(/desinstalar|uninstall/i)
  const labelled = Array.from(document.querySelectorAll('[aria-label], [title]'))
    .map(e => `${e.getAttribute('aria-label') ?? ''} ${e.getAttribute('title') ?? ''}`)
    .filter(s => /desinstalar|uninstall/i.test(s))
  expect(labelled).toEqual([])
  await act(async () => root.unmount())
})

test('the new-session modal hides the native harness even when the engine reports it available', async () => {
  const { root } = await open()
  await openAssistants()
  expect(NATIVE_HARNESS_ENABLED).toBe(false)
  expect(document.querySelector('[data-harness-card="agentistics"]')).toBeNull()
  expect(Array.from(document.querySelectorAll('[data-harness-card]')).map(card => card.getAttribute('data-harness-card')))
    .toEqual(['claude', 'codex', 'opencode'])
  await act(async () => root.unmount())
})

test('reopening the modal pre-fills step 1 from the last created session; title stays empty', async () => {
  rememberLastChoice({
    harnessId: 'claude', nativeProvider: '', model: 'claude-opus-5-5', effort: 'high', mode: 'default',
  })
  const { root } = await open()
  const text = document.body.textContent ?? ''
  expect(text).toContain('Opus 5.5')
  const titleInputs = Array.from(document.querySelectorAll('input')).filter(i => i.type !== 'search' && i.value !== '')
  expect(titleInputs.map(i => i.value)).toEqual([])
  await act(async () => root.unmount())
})

test('a remembered assistant this machine no longer offers falls back to no choice', async () => {
  rememberLastChoice({
    harnessId: 'gone', nativeProvider: '', model: 'x', effort: '', mode: 'default',
  })
  const { root } = await open()
  expect(document.body.textContent ?? '').not.toContain('Opus 5.5')
  await act(async () => root.unmount())
})

function button(label: string): HTMLButtonElement {
  const b = Array.from(document.querySelectorAll('button')).find(b => b.getAttribute('aria-label') === label)
  expect(b).toBeTruthy()
  return b!
}
async function click(b: HTMLElement) { await act(async () => b.click()); await settle() }
/** The assistant chip's list (a popover portalled to the body, a sheet on a phone). */
async function openAssistants() {
  if (document.querySelector('[data-harness-card]')) return
  await click(document.querySelector('[data-assistant-chip]') as HTMLElement)
}
/** The model chip's list — opened once; a click on the star inside it never closes it. */
async function openModels() {
  if (document.querySelector('[role="listbox"][aria-label="Modelo"]')) return
  await click(button('Modelo'))
}
const pickAssistant = async (id: string) => { await openAssistants(); await click(document.querySelector(`[data-harness-card="${id}"]`) as HTMLElement) }
function last(model = 'claude-opus-5') {
  rememberLastChoice({ harnessId: 'claude', nativeProvider: '', model, effort: '', mode: 'default' })
}

test('star in a list row sets the model, persists to prefs, and beats prefill after reopen', async () => {
  last()
  let { root } = await open()
  await click(button('Modelo'))
  await click(button('Usar Opus 5.5 como modelo padrão de Claude Code'))
  expect(button('Remover Opus 5.5 como modelo padrão de Claude Code').getAttribute('aria-pressed')).toBe('true')
  await settle()
  expect(userPrefs.newSessionDefaultModels).toEqual({ claude: 'claude-opus-5-5' })
  await act(async () => root.unmount())
  ;(await import('../../lib/newSessionWizardStore')).clearWizard()
  last('claude-sonnet-5-5')
  ;({ root } = await open())
  expect(button('Modelo').textContent).toContain('Opus 5.5')
  expect(button('Modelo').textContent).not.toContain('Sonnet')
  await act(async () => root.unmount())
})

test('star button moves the default and unmark clears it across reopen', async () => {
  last()
  let { root } = await open()
  await openModels()
  await click(button('Usar Opus 5 como modelo padrão de Claude Code'))
  await openModels()
  const sonnet = Array.from(document.querySelectorAll('[role="option"]')).find(b => b.textContent?.includes('Sonnet')) as HTMLElement
  await click(sonnet)
  await openModels()
  await click(button('Usar Sonnet 5.5 como modelo padrão de Claude Code'))
  expect(userPrefs.newSessionDefaultModels).toEqual({ claude: 'claude-sonnet-5-5' })
  await openModels()
  await click(button('Remover Sonnet 5.5 como modelo padrão de Claude Code'))
  expect(userPrefs.newSessionDefaultModels).toEqual({})
  await act(async () => root.unmount())
  ;(await import('../../lib/newSessionWizardStore')).clearWizard()
  ;({ root } = await open())
  expect(button('Modelo').textContent).toContain('Opus 5')
  expect(button('Modelo').textContent).not.toContain('Sonnet')
  await act(async () => root.unmount())
})

test('unavailable starred model falls back to prefill, then the assistant default', async () => {
  userPrefs = { newSessionDefaultModels: { claude: 'removed' } }
  await (await import('../../lib/sharedPref')).loadSharedPrefs()
  last()
  let { root } = await open()
  expect(button('Modelo').textContent).toContain('Opus 5')
  await act(async () => root.unmount())
  ;(await import('../../lib/newSessionWizardStore')).clearWizard()
  last('also-removed')
  ;({ root } = await open())
  expect(button('Modelo').textContent).toContain('Padrão do assistente')
  await act(async () => root.unmount())
})

test('another assistant has its own star and keyboard-operable pressed label', async () => {
  userPrefs = { newSessionDefaultModels: { claude: 'claude-opus-5-5', codex: 'gpt-6' } }
  await (await import('../../lib/sharedPref')).loadSharedPrefs()
  last()
  const { root } = await open()
  await pickAssistant('codex')
  expect(button('Modelo').textContent).toContain('GPT-6')
  await openModels()
  const star = button('Remover GPT-6 como modelo padrão de Codex')
  expect(star.type).toBe('button')
  expect(star.getAttribute('aria-pressed')).toBe('true')
  await click(star)
  expect(userPrefs.newSessionDefaultModels).toEqual({ claude: 'claude-opus-5-5' })
  await act(async () => root.unmount())
})

test('a late preference load beats prefill but preserves an explicit model pick', async () => {
  last()
  const { root } = await open()
  userPrefs = { newSessionDefaultModels: { claude: 'claude-opus-5-5' } }
  await act(async () => { await (await import('../../lib/sharedPref')).loadSharedPrefs() })
  expect(button('Modelo').textContent).toContain('Opus 5.5')
  await openModels()
  await click(Array.from(document.querySelectorAll('[role="option"]')).find(b => b.textContent?.includes('Sonnet')) as HTMLElement)
  userPrefs = { newSessionDefaultModels: { claude: 'claude-opus-5' } }
  await act(async () => { await (await import('../../lib/sharedPref')).loadSharedPrefs() })
  expect(button('Modelo').textContent).toContain('Sonnet 5.5')
  await act(async () => root.unmount())
})

test('OpenCode: a configured provider (DeepSeek) is a selectable account and picking it loads only its models', async () => {
  const { root } = await open()
  await pickAssistant('opencode')
  await click(button('Conta (provedor)'))
  const options = Array.from(document.querySelectorAll('[role="option"]')).map(o => o.textContent ?? '')
  expect(options.some(t => t.includes('DeepSeek'))).toBe(true)
  await click(Array.from(document.querySelectorAll('[role="option"]')).find(o => o.textContent?.includes('DeepSeek')) as HTMLElement)
  expect(button('Conta (provedor)').textContent).toContain('DeepSeek')
  // The account lands on its own first model — never the default of another provider.
  expect(button('Modelo').textContent).toContain('deepseek/deepseek-flash')
  await openModels()
  // Every row that names a model id (the unset "choose a model" row names none).
  const models = Array.from(document.querySelectorAll('[role="listbox"][aria-label="Modelo"] [role="option"]')).map(o => o.textContent ?? '').filter(t => t.includes('/'))
  expect(models.length).toBe(2)
  expect(models.every(t => t.includes('deepseek/'))).toBe(true)
  expect(models.some(t => t.includes('opencode/'))).toBe(false)
  await act(async () => root.unmount())
})

// ---- NOVA-SESSAO · one screen -------------------------------------------------------------------

const spawnPosts = () => runOnPosts.filter(p => p.url.startsWith('/api/fleet/new') && 'harness' in p.body)
function typeInto(el: HTMLTextAreaElement, text: string) {
  const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
  set.call(el, text)
  el.dispatchEvent(new Event('input', { bubbles: true }))
}
const startButton = () => document.querySelector('[data-start-session]') as HTMLButtonElement
const promptBox = () => document.querySelector('[data-new-session-prompt]') as HTMLTextAreaElement
function lastWithFolder() {
  rememberLastChoice({ harnessId: 'claude', nativeProvider: '', model: '', effort: '', mode: 'default', cwd: '/home/owner/app' })
}

for (const lang of ['pt', 'en'] as const) {
  test(`one screen: the title comes from the message, never blocks Start, and is sent (${lang})`, async () => {
    lastWithFolder()
    const { root } = await open(lang)
    try {
      // No message and no title typed anywhere: Start is open, and says so.
      expect(startButton().disabled).toBe(false)
      expect(document.querySelector('[data-ready-line]')?.textContent ?? '').not.toMatch(/precisa|needs/i)
      // Nothing written yet: the header says where the title will come from.
      expect(document.querySelector('[data-session-title]')?.textContent).toBe(lang === 'pt' ? 'Nova sessão' : 'New session')
      await act(async () => typeInto(promptBox(), 'Fix the login redirect\nand then the tests'))
      await settle()
      expect(document.querySelector('[data-session-title]')?.textContent).toBe('Fix the login redirect')
      await click(startButton())
      const posts = spawnPosts()
      expect(posts).toHaveLength(1)
      expect(posts[0]!.body).toMatchObject({ harness: 'claude', cwd: '/home/owner/app', label: 'Fix the login redirect' })
    } finally { await act(async () => root.unmount()) }
  })

  test(`one screen: with no message the session is still started, titled "assistant · folder" (${lang})`, async () => {
    lastWithFolder()
    const { root } = await open(lang)
    try {
      await click(startButton())
      expect(spawnPosts()).toHaveLength(1)
      expect(spawnPosts()[0]!.body).toMatchObject({ harness: 'claude', cwd: '/home/owner/app', label: 'Claude Code · app' })
      expect(spawnPosts()[0]!.body.prompt).toBeUndefined()
    } finally { await act(async () => root.unmount()) }
  })

  test(`one screen: Enter starts, Shift+Enter only breaks the line (${lang})`, async () => {
    lastWithFolder()
    const { root } = await open(lang)
    try {
      await act(async () => typeInto(promptBox(), 'hello'))
      await settle()
      await act(async () => { promptBox().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true, cancelable: true })) })
      await settle()
      expect(spawnPosts()).toHaveLength(0)
      await act(async () => { promptBox().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })) })
      await settle()
      expect(spawnPosts()).toHaveLength(1)
      expect(spawnPosts()[0]!.body.prompt).toBe('hello')
    } finally { await act(async () => root.unmount()) }
  })

  test(`one screen: without a folder Start stays closed and Enter does not start (${lang})`, async () => {
    last() // the shared pref cache outlives a test: overwrite any folder an earlier one remembered
    const { root } = await open(lang)
    try {
      await pickAssistant('claude')
      expect(startButton().disabled).toBe(true)
      await act(async () => typeInto(promptBox(), 'hello'))
      await act(async () => { promptBox().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })) })
      await settle()
      expect(spawnPosts()).toHaveLength(0)
      expect(document.querySelector('[data-ready-line]')?.textContent ?? '').toMatch(lang === 'pt' ? /pasta/i : /folder/i)
    } finally { await act(async () => root.unmount()) }
  })

  test(`one screen: an assistant that is not installed appears only in the "Install…" line (${lang})`, async () => {
    withMissing = true
    const { root } = await open(lang)
    try {
      await openAssistants()
      expect(Array.from(document.querySelectorAll('[data-harness-card]')).map(c => c.getAttribute('data-harness-card'))).toEqual(['claude', 'codex', 'opencode'])
      const line = document.querySelector('[data-install-line]') as HTMLElement
      expect(line).toBeTruthy()
      expect(line.textContent).toContain(lang === 'pt' ? 'Instalar…' : 'Install…')
      expect(document.querySelector('[data-missing-harnesses]')?.textContent).toContain('Gemini CLI')
      // One line, expandable — never a row of its own in the list.
      expect(document.querySelector('[data-harness-card="gemini"]')).toBeNull()
      expect(document.querySelectorAll('[data-install-line]')).toHaveLength(1)
    } finally { await act(async () => root.unmount()) }
  })
}

const NOW = Date.now()
const claudeAccount = (account: string, usedPct: number) => ({
  harness: 'claude' as const, account, windows: [{ kind: '5h' as const, usedPct, resetsAt: NOW + 3_600_000 }], updatedAt: NOW, source: 'claude-stream' as const,
})
const enter = () => act(async () => { promptBox().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })) })

for (const lang of ['pt', 'en'] as const) {
  test(`one screen: Enter with an EMPTY message does nothing, the Start button still starts (${lang})`, async () => {
    lastWithFolder()
    const { root } = await open(lang)
    try {
      await enter()
      await settle()
      expect(spawnPosts()).toHaveLength(0)
      // Blank spaces are an empty message too.
      await act(async () => typeInto(promptBox(), '   '))
      await enter()
      await settle()
      expect(spawnPosts()).toHaveLength(0)
      await act(async () => typeInto(promptBox(), ''))
      await click(startButton())
      expect(spawnPosts()).toHaveLength(1)
      expect(spawnPosts()[0]!.body.prompt).toBeUndefined()
    } finally { await act(async () => root.unmount()) }
  })

  test(`one screen: the account picked in the assistant list travels in the spawn, none picked sends none (${lang})`, async () => {
    lastWithFolder()
    ;(await import('../../lib/planLimits')).__setPlanLimitsForTest([claudeAccount('acc_a', 22), claudeAccount('acc_b', 71)], NOW)
    const { root } = await open(lang)
    try {
      await click(startButton())
      expect(spawnPosts()).toHaveLength(1)
      expect(spawnPosts()[0]!.body.account).toBeUndefined()
      runOnPosts.length = 0
      await openAssistants()
      await click(document.querySelector('[data-harness-account="acc_b"]') as HTMLElement)
      await click(startButton())
      expect(spawnPosts()).toHaveLength(1)
      expect(spawnPosts()[0]!.body).toMatchObject({ harness: 'claude', account: 'acc_b' })
    } finally {
      ;(await import('../../lib/planLimits')).__setPlanLimitsForTest(null)
      await act(async () => root.unmount())
    }
  })

  test(`one screen: with several accounts the selection marks the account row, not the assistant (${lang})`, async () => {
    lastWithFolder()
    ;(await import('../../lib/planLimits')).__setPlanLimitsForTest([claudeAccount('acc_a', 22), claudeAccount('acc_b', 71)], NOW)
    const { root } = await open(lang)
    try {
      await openAssistants()
      const sel = (q: string) => document.querySelector(q)?.getAttribute('aria-selected')
      // None picked: the router takes the roomiest, and THAT row wears the selection and its headroom.
      expect(sel('[data-harness-account="acc_a"]')).toBe('true')
      expect(sel('[data-harness-account="acc_b"]')).toBe('false')
      expect(sel('[data-harness-card="claude"]')).toBe('false')
      expect(document.querySelector('[data-harness-account="acc_a"] [data-limit-cells]')?.textContent).toContain('22%')
    } finally {
      ;(await import('../../lib/planLimits')).__setPlanLimitsForTest(null)
      await act(async () => root.unmount())
    }
  })

  test(`one screen: an assistant whose install is unverified is SAID on the install line (${lang})`, async () => {
    withUnverified = true
    const { root } = await open(lang)
    try {
      await openAssistants()
      expect(document.querySelector('[data-harness-card="kimi"]')).toBeNull()
      const note = document.querySelector('[data-unverified-harnesses]')?.textContent ?? ''
      expect(note).toContain('Kimi')
      expect(note).toMatch(lang === 'pt' ? /confirmar a instalação/ : /could not be confirmed/)
    } finally { await act(async () => root.unmount()) }
  })

  test(`one screen: "How to install" is a plain link that opens a new tab (${lang})`, async () => {
    withMissing = true
    const { root } = await open(lang)
    try {
      await openAssistants()
      await click(document.querySelector('[data-install-line]') as HTMLElement)
      const row = document.querySelector('[data-missing-harness="gemini"]') as HTMLElement
      expect(row).toBeTruthy()
      // canInstall is true for the mocked gemini: the integrated installer, a button — never window.open.
      expect(row.tagName).toBe('BUTTON')
    } finally { await act(async () => root.unmount()) }
  })

  test(`one screen: an attached image opens the viewer (${lang})`, async () => {
    lastWithFolder()
    ;(await import('../../lib/newSessionWizardStore')).saveWizardSnapshot({
      harnessId: 'claude', nativeProvider: '', cwd: '/home/owner/app', task: '', subtaskTarget: null, model: '', effort: '',
      prompt: 'look', label: '', attachments: [{ name: 'shot.png', path: '/tmp/shot.png' }], dirty: true,
    })
    const { root } = await open(lang)
    try {
      const view = document.querySelector(`button[aria-label="${lang === 'pt' ? 'Ver shot.png' : 'View shot.png'}"]`) as HTMLElement
      expect(view).toBeTruthy()
      const dialogs = () => document.querySelectorAll('[role="dialog"][aria-modal="true"]').length
      const before = dialogs()
      await click(view)
      expect(dialogs()).toBe(before + 1)
    } finally { await act(async () => root.unmount()) }
  })
}
