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
let cloudLinked = false
let omitHarnesses = false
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
  cloudLinked = false
  omitHarnesses = false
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
  const card = Array.from(document.querySelectorAll('button, [role="radio"], [role="option"]'))
    .find(b => (b.textContent ?? '').includes('Claude Code')) as HTMLElement | undefined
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
  const { root, host } = await open()
  expect(NATIVE_HARNESS_ENABLED).toBe(false)
  expect(host.querySelector('[data-harness-card="agentistics"]')).toBeNull()
  expect(Array.from(host.querySelectorAll('[data-harness-card]')).map(card => card.getAttribute('data-harness-card')))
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
  await click(button('Usar Opus 5 como modelo padrão de Claude Code'))
  await click(button('Modelo'))
  const sonnet = Array.from(document.querySelectorAll('[role="option"]')).find(b => b.textContent?.includes('Sonnet')) as HTMLElement
  await click(sonnet)
  await click(button('Usar Sonnet 5.5 como modelo padrão de Claude Code'))
  expect(userPrefs.newSessionDefaultModels).toEqual({ claude: 'claude-sonnet-5-5' })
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
  const codex = Array.from(document.querySelectorAll('button')).find(b => b.textContent?.includes('Codex'))!
  await click(codex)
  expect(button('Modelo').textContent).toContain('GPT-6')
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
  await click(button('Modelo'))
  await click(Array.from(document.querySelectorAll('[role="option"]')).find(b => b.textContent?.includes('Sonnet')) as HTMLElement)
  userPrefs = { newSessionDefaultModels: { claude: 'claude-opus-5' } }
  await act(async () => { await (await import('../../lib/sharedPref')).loadSharedPrefs() })
  expect(button('Modelo').textContent).toContain('Sonnet 5.5')
  await act(async () => root.unmount())
})

test('OpenCode: a configured provider (DeepSeek) is a selectable account and picking it loads only its models', async () => {
  const { root } = await open()
  const oc = Array.from(document.querySelectorAll('button')).find(b => b.textContent?.includes('OpenCode'))!
  await click(oc)
  await click(button('Conta (provedor)'))
  const options = Array.from(document.querySelectorAll('[role="option"]')).map(o => o.textContent ?? '')
  expect(options.some(t => t.includes('DeepSeek'))).toBe(true)
  await click(Array.from(document.querySelectorAll('[role="option"]')).find(o => o.textContent?.includes('DeepSeek')) as HTMLElement)
  expect(button('Conta (provedor)').textContent).toContain('DeepSeek')
  // The account lands on its own first model — never the default of another provider.
  expect(button('Modelo').textContent).toContain('deepseek/deepseek-flash')
  await click(button('Modelo'))
  // Every row that names a model id (the unset "choose a model" row names none).
  const models = Array.from(document.querySelectorAll('[role="listbox"][aria-label="Modelo"] [role="option"]')).map(o => o.textContent ?? '').filter(t => t.includes('/'))
  expect(models.length).toBe(2)
  expect(models.every(t => t.includes('deepseek/'))).toBe(true)
  expect(models.some(t => t.includes('opencode/'))).toBe(false)
  await act(async () => root.unmount())
})
