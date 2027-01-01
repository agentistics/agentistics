/** RN.12 · every state of the Cloud screens, the rules of the dialogs, and total absence with the flag off. */
import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test'
import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { act, createElement, type ReactElement } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { setCloudLaunchedForTests } from '../../lib/cloudLaunch'
import type { CloudData, CloudRunnerClient, CloudSession, VaultName } from '../../lib/cloudRunner'
import { crt, type CRLang } from '../../lib/cloudRunnerText'

let createRoot: typeof import('react-dom/client').createRoot
let View: typeof import('../../pages/CloudSessionsPage').CloudSessionsView
let Run: typeof import('./RunOnCloud')
let Aside: typeof import('./AsideSlots').AsideSlots
let Gated: typeof import('../cloud/launchGated')
let Dialogs: typeof import('./Dialogs')
let Pickers: typeof import('./Pickers')
const realFetch = globalThis.fetch

beforeAll(async () => {
  GlobalRegistrator.register({ width: 1280, height: 900 })
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  ;Object.defineProperty(Element.prototype, 'animate', { value: undefined, configurable: true, writable: true })
  window.matchMedia = (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as never
  globalThis.fetch = (async () => Response.json(null)) as unknown as typeof fetch
  createRoot = (await import('react-dom/client')).createRoot
  View = (await import('../../pages/CloudSessionsPage')).CloudSessionsView
  Run = await import('./RunOnCloud')
  Aside = (await import('./AsideSlots')).AsideSlots
  Gated = await import('../cloud/launchGated')
  Dialogs = await import('./Dialogs')
  Pickers = await import('./Pickers')
})
afterAll(async () => {
  setCloudLaunchedForTests(null)
  await new Promise(r => setTimeout(r, 50))
  globalThis.fetch = realFetch
  await GlobalRegistrator.unregister()
})
beforeEach(() => { setCloudLaunchedForTests(true); document.body.innerHTML = '' })

const settle = () => act(async () => { await new Promise(r => setTimeout(r, 20)) })
async function mount(el: ReactElement) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  await act(async () => { root.render(createElement(MemoryRouter, null, el)) })
  await settle()
  return { host, unmount: () => act(async () => root.unmount()) }
}
const text = () => document.body.textContent ?? ''
const buttons = () => Array.from(document.body.querySelectorAll('button'))
const button = (label: string) => buttons().find(b => b.textContent?.trim() === label)
const click = (b: Element | undefined) => act(async () => { (b as HTMLElement).click() })

const session = (over: Partial<CloudSession> = {}): CloudSession => ({
  id: 's1', kind: 'start', state: 'active', harness: 'claude', repo: 'acme/app', branch: 'main', model: null,
  createdAt: 1, updatedAt: 1, position: null, reason: null, portable: true, ...over,
} as CloudSession)
const nuvem = { pool: 2, poolUsed: 1, perPerson: 2, mine: 1, queued: 0, accepting: true, slotsTotal: 2, slotsUsed: 1 }
function usage(over: object) { return { used: 1, limit: 2, perPerson: 2, mine: 1, accepting: true, limitReason: null as 'plan' | 'unpaid' | null, ...over } }
const data = (over: Partial<CloudData> = {}): CloudData => ({
  nuvem, usage: usage({}), sessions: [], machines: [], ...over,
} as CloudData)
const calls: string[] = []
function client(d: CloudData, keys: VaultName[] = []): CloudRunnerClient {
  const ok = async () => ({ ok: true as const, value: undefined })
  const gap = async () => ({ ok: false as const, error: 'not_available' as const })
  return {
    load: async () => d, listKeys: async () => ({ ok: true, value: keys }), listRepos: gap,
    confirmInBrowser: async input => { calls.push(`confirm ${JSON.stringify(input)}`); return { ok: true, link: 'https://cloud.example/app/rodar#i=x&k=y' } },
    create: async input => { calls.push(`create ${JSON.stringify(input)}`); return { ok: true, value: session() } },
    resume: async id => { calls.push(`resume ${id}`); return ok() }, cancel: ok, suspend: ok, remove: ok, takeOut: gap, sendToCloud: gap,
  }
}
const view = (d: CloudData, id?: string, lang: CRLang = 'pt') => mount(createElement(View, { lang, id, client: client(d), onOpen: () => {}, onNavigate: () => {} }))

const listStates: Array<[string, CloudData, string]> = [
  ['queue full', data({ nuvem: { ...nuvem, poolUsed: 2, queued: 1 }, sessions: [session({ state: 'queued', position: 1 })] }), crt('queueFull', 'pt', { position: 1 })],
  ['cap', data({ nuvem: { ...nuvem, pool: 6, poolUsed: 2, mine: 2 }, sessions: [session({ id: 'q', state: 'queued', position: 1 }), session()] }), crt('atCap', 'pt', { count: 2, pool: 6, rest: 4 })],
  ['beta full', data({ sessions: [session({ state: 'queued', position: 1 })] }), crt('betaFull', 'pt')],
  ['resume queue', data({ nuvem: { ...nuvem, poolUsed: 2 }, sessions: [session({ kind: 'resume', state: 'queued', position: 2 })] }), crt('resumeQueue', 'pt', { position: 2 })],
  ['paused', data({ usage: usage({ accepting: false }) }), crt('pausedList', 'pt')],
  ['downgrade', data({ nuvem: null, usage: usage({ limit: 0, limitReason: 'plan' }), sessions: [session({ state: 'suspended' })] }), crt('downgrade', 'pt')],
  // (RN.12 r2) The server's real answer for an unpaid plan: limit 0 AND limitReason 'unpaid', no Nuvem in the directory.
  ['payment', data({ nuvem: null, usage: usage({ limit: 0, perPerson: 0, used: 0, mine: 0, limitReason: 'unpaid' }) }), crt('noPayment', 'pt')],
  ['payment with saved sessions is not a downgrade', data({ nuvem: null, usage: usage({ limit: 0, limitReason: 'unpaid' }), sessions: [session({ state: 'suspended' })] }), crt('noPayment', 'pt')],
  ['a Nuvem that could not be read', data({ nuvem: null }), crt('readFailed', 'pt')],
  ['a list that could not be read', data({ listFailed: true }), crt('listFailed', 'pt')],
]
for (const [name, d, sentence] of listStates) test(`list state: ${name}`, async () => {
  const m = await view(d)
  try { expect(text()).toContain(sentence) } finally { await m.unmount() }
})

test('a queue entry that expired says so and can be asked again', async () => {
  const m = await view(data({ sessions: [session({ state: 'canceled', reason: 'queue_timeout' })] }))
  try {
    expect(document.querySelector('[data-session-row="expired"]')).not.toBeNull()
    expect(button(crt('requestAgain', 'pt'))).toBeDefined()
  } finally { await m.unmount() }
})

test('paused: a suspended session cannot be resumed but can be taken out', async () => {
  const m = await view(data({ usage: usage({ accepting: false }), sessions: [session({ state: 'suspended' })] }))
  try {
    expect((button(crt('resume', 'pt')) as HTMLButtonElement).disabled).toBe(true)
    expect((button(crt('takeTo', 'pt')) as HTMLButtonElement).disabled).toBe(false)
  } finally { await m.unmount() }
})

for (const lang of ['pt', 'en'] as const) {
  test(`detail: suspended, suspended with lost processes, lost twice (${lang})`, async () => {
    const plain = await view(data({ sessions: [session({ state: 'suspended', reason: 'idle' })] }), 's1', lang)
    expect(text()).toContain(crt('suspendedIdle', lang))
    expect(button(crt('delete', lang))).toBeDefined()
    await click(button(crt('resume', lang))); await settle()
    expect(calls).toContain('resume s1')
    await plain.unmount()
    const bg = await view(data({ sessions: [session({ state: 'suspended', lostProcesses: [{ command: 'bun dev', note: 'port 3000' }] })] }), 's1', lang)
    expect(text()).toContain(crt('suspendedBg', lang))
    expect(document.querySelector('[data-lost-processes]')?.textContent).toContain('bun dev')
    await bg.unmount()
    const twice = await view(data({ sessions: [session({ state: 'suspended', reason: 'lease_expired' })] }), 's1', lang)
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(crt('lost2', lang))
    expect(buttons().filter(b => b.textContent?.trim() === crt('takeTo', lang))).toHaveLength(1)
    await twice.unmount()
    for (const reason of ['container_exited', 'oom']) {
      const lost = await view(data({ sessions: [session({ state: 'suspended', reason })] }), 's1', lang)
      expect(document.querySelector('[role="alert"]')?.textContent).toContain(crt('lost2', lang))
      await lost.unmount()
    }
  })

  test(`take to: Claude picks a machine, Gemini is refused in words (${lang})`, async () => {
    const machines = [{ id: 'm1', name: 'Laptop', approved: true }, { id: 'm2', name: 'Old', approved: false }]
    const taken: string[] = []
    const props = { lang, machines, onClose: () => {}, onTake: (id: string) => { taken.push(id) } }
    const a = await mount(createElement(Dialogs.TakeoutDialog, { ...props, sessions: [session({ state: 'suspended' }), session({ id: 's2', state: 'suspended' })] }))
    expect(text()).toContain(crt('takeAllTitle', lang, { count: 2 }))
    expect(buttons().find(b => b.textContent?.includes('Old'))!.disabled).toBe(true)
    await click(button(crt('takeAllConfirm', lang, { count: 2, name: 'Laptop' })))
    expect(taken).toEqual(['m1'])
    await a.unmount()
    const b = await mount(createElement(Dialogs.TakeoutDialog, { ...props, sessions: [session({ harness: 'gemini' })] }))
    expect(text()).toContain(crt('notVerified', lang))
    expect(text()).toContain(crt('notVerifiedTag', lang))
    expect(buttons().some(x => x.textContent?.includes(crt('takeConfirm', lang, { name: 'Laptop' })))).toBe(false)
    await b.unmount()
  })

  test(`send to the Cloud: the consent sentence always shows and a subscription needs a model key (${lang})`, async () => {
    const sent: Array<string | null> = []
    const m = await mount(createElement(Dialogs.SendToCloudDialog, {
      lang, needsKey: true, onClose: () => {}, onSend: k => { sent.push(k) },
      keys: [{ id: 'k1', place: 'ws', name: 'Anthropic', ref: 'vault://anthropic', kind: 'model-api', provider: 'anthropic' }] as VaultName[],
    }))
    expect(document.querySelector('[data-consent-phrase]')?.textContent).toContain(crt('phrase', lang))
    expect((button(crt('sendConfirm', lang)) as HTMLButtonElement).disabled).toBe(true)
    const select = document.querySelector('select')!
    await act(async () => { select.value = 'k1'; select.dispatchEvent(new Event('change', { bubbles: true })) })
    await click(button(crt('sendConfirm', lang)))
    expect(sent).toEqual(['k1'])
    await m.unmount()
  })

  test(`delete says it cannot be undone and offers to take the session first (${lang})`, async () => {
    const m = await mount(createElement(Dialogs.DeleteSessionDialog, { lang, session: session(), onClose: () => {}, onTake: () => {}, onDelete: () => {} }))
    expect(text()).toContain(crt('deleteWarn', lang))
    expect(button(crt('takeTo', lang))).toBeDefined()
    await m.unmount()
  })

  test(`harnesses and modes: Gemini on, Codex struck, Copilot absent, no bypass (${lang})`, async () => {
    function Harness() {
      const cloud = Run.useCloudRunOn(lang, true, fixed)
      return createElement(Run.CloudRunFields, { lang, cloud })
    }
    const fixed = client(data())
    const m = await mount(createElement(Harness))
    const h = (id: string) => document.querySelector<HTMLButtonElement>(`[data-harness="${id}"]`)
    expect(h('claude')!.disabled).toBe(false)
    expect(h('gemini')!.disabled).toBe(false)
    expect(h('codex')!.disabled).toBe(true)
    expect(h('codex')!.style.textDecoration).toBe('line-through')
    expect(h('copilot')).toBeNull()
    expect(text()).not.toContain('Copilot')
    expect(text()).not.toMatch(/bypass|sem perguntas|no questions/i)
    // RODAR-SEG: no "Mode" row in the Cloud form.
    expect(Array.from(document.querySelectorAll('span')).filter(s => s.textContent === (lang === 'pt' ? 'Modo' : 'Mode')).length).toBe(0)
    await m.unmount()
  })

  test(`a generic key requires "which process or MCP" (${lang})`, async () => {
    const keys = [
      { id: 'm', place: 'ws', name: 'Anthropic', ref: 'vault://anthropic', kind: 'model-api', provider: 'anthropic' },
      { id: 'g', place: 'ws', name: 'Stripe', ref: 'vault://stripe', kind: 'generic' },
    ] as VaultName[]
    const open = (target: string) => mount(createElement(Pickers.KeysDialog, { lang, keys, chosen: ['m', 'g'], target, onToggle: () => {}, onTarget: () => {}, onBack: () => {}, onConfirm: () => {} }))
    const empty = await open('  ')
    expect(document.querySelector('input[aria-required="true"]')).not.toBeNull()
    expect((button(crt('grantAndRun', lang)) as HTMLButtonElement).disabled).toBe(true)
    expect(text()).toContain(crt('whichProcessHint', lang))
    expect(document.querySelector('[data-model-key-note]')?.textContent).toBe(crt('keysHint', lang))
    await empty.unmount()
    const filled = await open('stripe-mcp')
    expect((button(crt('grantAndRun', lang)) as HTMLButtonElement).disabled).toBe(false)
    await filled.unmount()
  })
}

const badRepos: Array<['repo' | 'branch', string, string]> = [['repo', 'acme/app ', 'main'], ['branch', 'acme/app', 'main\u202e']]
for (const [field, fullName, defaultBranch] of badRepos) test(`a ${field} the Cloud would refuse is said on the field and nothing is sent`, async () => {
  let cloud: import('./RunOnCloud').CloudRunOn | undefined
  const fixed = client(data())
  calls.length = 0
  function Probe() {
    cloud = Run.useCloudRunOn('pt', true, fixed)
    return createElement(Run.CloudRunFields, { lang: 'pt', cloud })
  }
  const m = await mount(createElement(Probe))
  await act(async () => cloud!.setRepo({ fullName, defaultBranch }))
  expect(cloud!.badField).toBe(field)
  expect(cloud!.ready).toBe(false)
  expect(document.querySelector(`[data-cloud-field="${field}"]`)?.textContent).toBe(crt(field === 'repo' ? 'badRepo' : 'badBranch', 'pt'))
  await act(async () => { await cloud!.submit() })
  expect(calls).toEqual([])
  await act(async () => cloud!.setRepo({ fullName: 'acme/app', defaultBranch: 'feat/a-b' }))
  expect(cloud!.badField).toBeNull()
  expect(cloud!.ready).toBe(true)
  await m.unmount()
})

for (const withKey of [false, true]) test(`a word the Cloud refused marks its field (${withKey ? 'browser confirmation' : 'direct create'})`, async () => {
  let cloud: import('./RunOnCloud').CloudRunOn | undefined
  const fixed: CloudRunnerClient = {
    ...client(data(), [{ id: 'a1', place: 'ws', name: 'A1', ref: 'vault://ws.a1', kind: 'model-api', provider: 'anthropic' }] as VaultName[]),
    create: async () => ({ ok: false, error: 'failed', field: 'model' }),
    confirmInBrowser: async () => ({ ok: false, sentence: 'generic', field: 'model' }),
  }
  function Probe() {
    cloud = Run.useCloudRunOn('pt', true, fixed)
    return createElement(Run.CloudRunFields, { lang: 'pt', cloud })
  }
  const m = await mount(createElement(Probe))
  if (withKey) await act(async () => cloud!.toggleKey('a1'))
  await act(async () => { await cloud!.submit() })
  expect(document.querySelector('[data-cloud-field="model"]')?.textContent).toBe(crt('badModel', 'pt'))
  expect(cloud!.notice).toBe('')
  expect(cloud!.ready).toBe(false)
  await act(async () => cloud!.setHarness('gemini'))
  expect(cloud!.badField).toBeNull()
  await m.unmount()
})

// The runner answers for real here: an ungated aside would draw the slot bars, so "nothing" means the gate held.
for (const launched of [false, true]) test(`the gated aside block with a Cloud that answers, launched=${launched}`, async () => {
  setCloudLaunchedForTests(launched)
  const before = globalThis.fetch
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input)
    if (url.endsWith('/v1/runner/usage')) return Response.json(usage({}))
    if (url.endsWith('/v1/runner/sessions')) return Response.json({ sessions: [] })
    return Response.json(url.endsWith('/v1/me/runners') ? { runners: [] } : null)
  }) as unknown as typeof fetch
  try {
    const m = await mount(createElement(Gated.CloudAsideBlock, { lang: 'pt' }))
    await settle()
    expect(document.querySelector('[data-cloud-slots]') !== null).toBe(launched)
    if (!launched) expect(m.host.innerHTML).toBe('')
    await m.unmount()
  } finally { globalThis.fetch = before }
})

test('flag on: the aside shows the slots', async () => {
  const m = await mount(createElement(Aside, { lang: 'pt', client: client(data()) }))
  expect(document.querySelector('[data-cloud-slots="ok"]')?.textContent).toContain('1 / 2')
  await m.unmount()
})

test('a read that failed is never "payment pending", offers retry and reads again', async () => {
  let reads = 0
  const m = await mount(createElement(View, { lang: 'pt', onOpen: () => {}, onNavigate: () => {}, client: { ...client(data()), load: async () => (reads++ ? data() : data({ nuvem: null })) } }))
  try {
    expect(text()).not.toContain(crt('noPayment', 'pt'))
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(crt('readFailed', 'pt'))
    await click(button(crt('retry', 'pt'))); await settle()
    expect(text()).not.toContain(crt('readFailed', 'pt'))
  } finally { await m.unmount() }
})

test('the HTTP client reads once per screen load, and a failed read says so', async () => {
  const asked: string[] = []
  const lib = await import('../../lib/cloudRunner')
  const http = lib.httpCloudRunner(async input => {
    asked.push(String(input))
    if (String(input).endsWith('/v1/runner/sessions')) return Response.json({ sessions: [session({ state: 'suspended', reason: 'owner' }), session({ id: 's2', state: 'queued', position: 1 })] })
    if (String(input).endsWith('/v1/runner/usage')) return Response.json(usage({}))
    return new Response('{}', { status: 500 })
  })
  const d = (await http.load())!
  expect(asked).toHaveLength(3)
  expect(d.sessions[0]!.reason).toBe('owner')
  expect(lib.cloudState(d)).toBe('error')
})

test('a session list that cannot be read is marked so, never as an empty list', async () => {
  const lib = await import('../../lib/cloudRunner')
  const d = (await lib.httpCloudRunner(async input => String(input).endsWith('/v1/runner/usage')
    ? Response.json(usage({}))
    : new Response('{}', { status: 500 })).load())!
  expect(d.listFailed).toBe(true)
  expect(d.sessions).toEqual([])
})

test('the Vault: not served and a failed read are said as they are, never "no keys"', async () => {
  const lib = await import('../../lib/cloudRunner')
  for (const [status, key] of [[404, 'keysNotHere'], [500, 'keysFailed']] as const) {
    const r = await lib.httpCloudRunner(async () => new Response('{}', { status })).listKeys()
    expect(r.ok ? 'ok' : lib.keysProblemKey(r.error)).toBe(key)
    const m = await mount(createElement(Pickers.KeysDialog, { lang: 'pt', keys: [], keysProblem: key, chosen: [], target: '', onToggle: () => {}, onTarget: () => {}, onBack: () => {}, onConfirm: () => {} }))
    expect(text()).toContain(crt(key, 'pt'))
    expect(text()).not.toContain(crt('noKeys', 'pt'))
    await m.unmount()
    const send = await mount(createElement(Dialogs.SendToCloudDialog, { lang: 'pt', needsKey: true, keys: [], keysProblem: key, onClose: () => {}, onSend: () => {} }))
    expect(text()).toContain(crt(key, 'pt'))
    expect(text()).not.toContain(crt('noKeys', 'pt'))
    await send.unmount()
  }
})

for (const [reason, key] of [['idle', 'suspendedIdle'], ['owner', 'suspendedOwner'], ['queue_timeout', 'suspendedExpired'], ['canceled_by_owner', 'suspendedCanceled'], ['suspend_timeout', 'suspendedLate'], ['oom_at_max', 'suspendedOomMax'], ['too_many_losses', 'suspendedManyLosses'], ['start_failed', 'suspendedStartFailed'],[null, 'suspendedOther']] as const) {
  test(`suspended says why: ${reason}`, async () => {
    const m = await view(data({ sessions: [session({ state: 'suspended', reason })] }), 's1')
    try {
      expect(text()).toContain(crt(key, 'pt'))
      if (reason !== 'idle') expect(text()).not.toContain(crt('suspendedIdle', 'pt'))
    } finally { await m.unmount() }
  })
}

for (const lang of ['pt', 'en'] as const) for (const [state, reason, chip, body] of [['failed', 'start_failed', 'failedOpenChip', 'failedOpen'], ['canceled', 'canceled_by_owner', 'canceledChip', 'canceledBody']] as const) {
  test(`${state} is explained in ${lang} and can be deleted, from the list and the detail`, async () => {
    const d = data({ sessions: [session({ state, reason })] })
    const list = await view(d, undefined, lang)
    expect(document.querySelector(`[data-session-row="${state}"]`)?.textContent).toContain(crt(chip, lang))
    await click(button(crt('delete', lang))); await settle()
    expect(text()).toContain(crt('deleteWarn', lang))
    expect(button(crt('takeTo', lang))).toBeUndefined()
    await list.unmount()
    const detail = await view(d, 's1', lang)
    expect(text()).toContain(crt(body, lang))
    expect(button(crt('delete', lang))).toBeDefined()
    await detail.unmount()
  })
}

const machines = [{ id: 'm1', name: 'Laptop', approved: true }]
function takeClient(d: CloudData, taken: string[][]): CloudRunnerClient {
  return { ...client(d), takeOut: async ids => { taken.push(ids); return { ok: false, error: 'not_available' } } }
}

test('"Take to one of my computers" on a queued resume takes THAT session, and only it', async () => {
  const taken: string[][] = []
  const d = data({ nuvem: { ...nuvem, poolUsed: 2 }, machines, sessions: [session({ id: 'other', state: 'suspended' }), session({ id: 'waiting', kind: 'resume', state: 'queued', position: 1 })] })
  const m = await mount(createElement(View, { lang: 'pt', client: takeClient(d, taken), onOpen: () => {}, onNavigate: () => {} }))
  try {
    await click(button(crt('takeToMine', 'pt'))); await settle()
    await click(button(crt('takeConfirm', 'pt', { name: 'Laptop' }))); await settle()
    expect(taken).toEqual([['waiting']])
    expect(text()).toContain(crt('notAvailable', 'pt'))
  } finally { await m.unmount() }
})

test('"Take all…" with only a running session says why and lets it be suspended', async () => {
  const d = data({ nuvem: null, usage: usage({ limit: 0, limitReason: 'plan' }), machines, sessions: [session({ id: 'run' })] })
  calls.length = 0
  const suspended: string[] = []
  const m = await mount(createElement(View, { lang: 'pt', client: { ...client(d), suspend: async id => { suspended.push(id); return { ok: true, value: undefined } } }, onOpen: () => {}, onNavigate: () => {} }))
  try {
    await click(button(crt('takeAll', 'pt'))); await settle()
    expect(text()).toContain(crt('leftRunning', 'pt', { name: 'app' }))
    expect(text()).toContain(crt('runningTag', 'pt'))
    expect(text()).not.toContain(crt('notVerifiedTag', 'pt'))
    await click(button(crt('suspendNamed', 'pt', { name: 'app' }))); await settle()
    expect(suspended).toEqual(['run'])
  } finally { await m.unmount() }
})

test('"Take all…" takes the Claude ones and names the Gemini one it leaves', async () => {
  const taken: string[][] = []
  const d = data({ nuvem: null, usage: usage({ limit: 0, limitReason: 'plan' }), machines, sessions: [
    session({ id: 'c1', state: 'suspended' }), session({ id: 'g1', state: 'suspended', harness: 'gemini', repo: 'acme/gem' }), session({ id: 'r1', repo: 'acme/run' }),
  ] })
  const m = await mount(createElement(View, { lang: 'pt', client: takeClient(d, taken), onOpen: () => {}, onNavigate: () => {} }))
  try {
    await click(button(crt('takeAll', 'pt'))); await settle()
    expect(text()).toContain(crt('leftNotVerified', 'pt', { name: 'gem' }))
    expect(text()).toContain(crt('leftRunning', 'pt', { name: 'run' }))
    await click(button(crt('takeConfirm', 'pt', { name: 'Laptop' }))); await settle()
    expect(taken).toEqual([['c1']])
  } finally { await m.unmount() }
})

test('what an action answered scrolls itself into view', async () => {
  const seen: string[] = []
  // Restore the DESCRIPTOR: the method is inherited from Element.prototype, and assigning it back would leave an own
  // property on HTMLElement.prototype that shadows every later test's stub (happy-dom classes outlive the file).
  const before = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView')
  HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) { seen.push(this.textContent ?? '') }
  try {
    const m = await mount(createElement(Dialogs.TakeoutDialog, { lang: 'pt', sessions: [session({ state: 'suspended' })], machines, result: 'notAvailable', onClose: () => {}, onTake: () => {} }))
    expect(seen).toContain(crt('notAvailable', 'pt'))
    await m.unmount()
  } finally {
    if (before) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', before)
    else Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView')
  }
})

test('"which process or MCP" reaches create, and no mode does', async () => {
  let cloud: import('./RunOnCloud').CloudRunOn | undefined
  const fixed = client(data(), [
    { id: 'm', place: 'ws', name: 'Anthropic', ref: 'vault://anthropic', kind: 'model-api', provider: 'anthropic' },
    { id: 'g', place: 'ws', name: 'Stripe', ref: 'vault://stripe', kind: 'generic' },
  ] as VaultName[])
  calls.length = 0
  function Probe() { cloud = Run.useCloudRunOn('pt', true, fixed); return null }
  const m = await mount(createElement(Probe))
  await act(async () => { cloud!.toggleKey('m'); cloud!.toggleKey('g'); cloud!.setTarget(' stripe-mcp ') })
  await act(async () => { await cloud!.submit() })
  expect(calls[0]).not.toContain('"mode"')
  expect(calls[0]).toContain('"keyTarget":"stripe-mcp"')
  await m.unmount()
})

test('only the keys of the assistant’s provider are offered and sent, one model key at a time', async () => {
  let cloud: import('./RunOnCloud').CloudRunOn | undefined
  const fixed = client(data(), [
    { id: 'a1', place: 'ws', name: 'A1', ref: 'vault://ws.a1', kind: 'model-api', provider: 'anthropic' },
    { id: 'a2', place: 'org', name: 'A2', ref: 'vault://org.a2', kind: 'model-api', provider: 'anthropic' },
    { id: 'g1', place: 'ws', name: 'G1', ref: 'vault://ws.g1', kind: 'model-api', provider: 'gemini' },
    { id: 'u', place: 'ws', name: 'U', ref: 'vault://ws.u', kind: 'model-api' },
  ] as VaultName[])
  calls.length = 0
  function Probe() { cloud = Run.useCloudRunOn('pt', true, fixed); return null }
  const m = await mount(createElement(Probe))
  expect(cloud!.keys.map(k => k.id)).toEqual(['a1', 'a2'])
  await act(async () => cloud!.toggleKey('a1'))
  await act(async () => cloud!.toggleKey('a2'))
  expect(cloud!.chosen).toEqual(['a2'])
  // Switching the assistant drops a pick of the other provider.
  await act(async () => cloud!.setHarness('gemini'))
  expect(cloud!.keys.map(k => k.id)).toEqual(['g1'])
  expect(cloud!.chosen).toEqual([])
  await act(async () => cloud!.toggleKey('g1'))
  await act(async () => { await cloud!.submit() })
  // With a Vault key the session is asked for in the browser, never by the direct POST.
  expect(calls).toHaveLength(1)
  expect(calls[0]!.startsWith('confirm ')).toBe(true)
  expect(calls[0]).toContain('"keyIds":["g1"]')
  expect(cloud!.confirmLink).toContain('/app/rodar')
  expect(cloud!.ready).toBe(false)
  // What is on screen changed: that confirmation is not of it any more.
  await act(async () => cloud!.setHarness('claude'))
  expect(cloud!.confirmLink).toBe('')
  await m.unmount()
})

test('without a key the session is asked for directly', async () => {
  let cloud: import('./RunOnCloud').CloudRunOn | undefined
  const fixed = client(data())
  calls.length = 0
  function Probe() { cloud = Run.useCloudRunOn('pt', true, fixed); return null }
  const m = await mount(createElement(Probe))
  await act(async () => { await cloud!.submit() })
  expect(calls).toHaveLength(1)
  expect(calls[0]!.startsWith('create ')).toBe(true)
  await m.unmount()
})

test('the HTTP client asks the local app for the browser confirmation: a Cloud intent, never the keys', async () => {
  const lib = await import('../../lib/cloudRunner')
  const asked: { url: string; body: string | null }[] = []
  let answer = () => Response.json({ ok: true, link: 'https://c/app/rodar#i=a&k=b' })
  const http = lib.httpCloudRunner(async (input, init) => { asked.push({ url: String(input), body: (init?.body as string) ?? null }); return answer() })
  const input = { harness: 'claude', repo: 'acme/app', branch: 'main', model: null, keyIds: ['k'], keyTarget: null }
  expect(await http.confirmInBrowser(input)).toEqual({ ok: true, link: 'https://c/app/rodar#i=a&k=b' })
  expect(asked[0]!.url).toBe('/api/cloud/run-intents')
  expect(JSON.parse(asked[0]!.body!)).toEqual({ target: 'cloud', harness: 'claude', repo: 'acme/app', branch: 'main' })
  answer = () => Response.json({ ok: false, sentence: 'no' }, { status: 409 })
  expect(await http.confirmInBrowser(input)).toEqual({ ok: false, sentence: 'no' })
  answer = () => Response.json({ ok: false, sentence: 'no', field: 'branch' }, { status: 409 })
  expect(await http.confirmInBrowser(input)).toEqual({ ok: false, sentence: 'no', field: 'branch' })
  answer = () => Response.json({ error: 'invalid_body', field: 'repo' }, { status: 400 })
  expect(await http.create(input)).toEqual({ ok: false, error: 'failed', field: 'repo' })
  answer = () => Response.json({ error: 'invalid_body', field: '<x>' }, { status: 400 })
  expect(await http.create(input)).toEqual({ ok: false, error: 'failed' })
})

test('the HTTP client reads the runner’s key names and sends `keyIds`, never a provider; step-up is said', async () => {
  const lib = await import('../../lib/cloudRunner')
  const asked: { url: string; body: string | null }[] = []
  const http = lib.httpCloudRunner(async (input, init) => {
    asked.push({ url: String(input), body: (init?.body as string) ?? null })
    if (String(input).endsWith('/v1/runner/vault-keys')) return Response.json({ keys: [{ id: 'k', name: 'x', scope: 'org', kind: 'model-api', provider: 'anthropic' }] })
    return Response.json({ error: 'stepup_required' }, { status: 401 })
  })
  expect(await http.listKeys()).toEqual({ ok: true, value: [{ id: 'k', place: 'org', name: 'x', ref: 'vault://org.x', kind: 'model-api', provider: 'anthropic' }] })
  expect(await http.create({ harness: 'claude', repo: null, branch: null, model: null, keyIds: ['k'], keyTarget: null })).toEqual({ ok: false, error: 'stepup_required' })
  expect(asked[1]!.url).toBe('/api/cloud/proxy/v1/runner/sessions')
  expect(JSON.parse(asked[1]!.body!)).toEqual({ harness: 'claude', keyIds: ['k'] })
})

for (const lang of ["pt", "en"] as const) {
  test(`the lost request: redone on resume, or interrupted, in words (${lang})`, async () => {
    const say = async (over: Partial<CloudSession>) => {
      const m = await view(data({ sessions: [session(over)] }), "s1", lang)
      const seen = [text().includes(crt("redoPending", lang)), text().includes(crt("redoInterrupted", lang))]
      await m.unmount()
      return seen
    }
    expect(await say({ state: "suspended", redoPending: true })).toEqual([true, false])
    expect(await say({ state: "active", redoPending: true })).toEqual([false, false])
    expect(await say({ state: "suspended", discarded: { redone: false } })).toEqual([false, true])
    expect(await say({ state: "suspended", discarded: { redone: true } })).toEqual([false, false])
    expect(await say({ state: "suspended" })).toEqual([false, false])
  })

  // The Cloud drops `discarded` once a newer turn passes it: absent is silence, whatever the checkpoint's date says.
  test(`no \`discarded\`, no interrupted notice, in any state (${lang})`, async () => {
    for (const state of ["active", "suspended", "failed"] as const) {
      const m = await view(data({ sessions: [session({ state })] }), "s1", lang)
      expect(text().includes(crt("redoInterrupted", lang))).toBe(false)
      await m.unmount()
    }
  })

  test(`take to: a request still to be redone does not go along, and the dialog says so (${lang})`, async () => {
    const props = { lang, machines: [{ id: "m1", name: "Laptop", approved: true }], onClose: () => {}, onTake: () => {} }
    const warning = crt("takeNoRedo", lang, { name: "app" })
    for (const redoPending of [true, false]) {
      const m = await mount(createElement(Dialogs.TakeoutDialog, { ...props, sessions: [session({ state: "suspended", redoPending })] }))
      expect(text().includes(warning)).toBe(redoPending)
      await m.unmount()
    }
  })
}
