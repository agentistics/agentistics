/** RN.12 · every state of the Cloud screens, the rules of the dialogs, and total absence with the flag off. */
import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test'
import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { act, createElement, type ReactElement } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { setCloudLaunchedForTests } from '../../lib/cloudLaunch'
import type { CloudData, CloudRunnerClient, CloudSession, Incoming, IncomingSession, SendFacts, SendJob, VaultName } from '../../lib/cloudRunner'
import { crt, type CRLang } from '../../lib/cloudRunnerText'

let createRoot: typeof import('react-dom/client').createRoot
let View: typeof import('../../pages/CloudSessionsPage').CloudSessionsView
let Run: typeof import('./RunOnCloud')
let Aside: typeof import('./AsideSlots').AsideSlots
let Gated: typeof import('../cloud/launchGated')
let Dialogs: typeof import('./Dialogs')
let Pickers: typeof import('./Pickers')
let Send: typeof import('./SendToCloud')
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
  Send = await import('./SendToCloud')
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
const FACTS: SendFacts = { repo: 'acme/api', branch: 'main', commits: 1, size: 2048, excluded: ['.env', 'keys/id_rsa'], moreExcluded: 4, conversationSecrets: 2 }
function client(d: CloudData, keys: VaultName[] = []): CloudRunnerClient {
  const ok = async () => ({ ok: true as const, value: undefined })
  const gap = async () => ({ ok: false as const, error: 'not_available' as const })
  return {
    load: async () => d, listKeys: async () => ({ ok: true, value: keys }), listRepos: gap,
    confirmInBrowser: async input => { calls.push(`confirm ${JSON.stringify(input)}`); return { ok: true, link: 'https://cloud.example/app/rodar#i=x&k=y' } },
    create: async input => { calls.push(`create ${JSON.stringify(input)}`); return { ok: true, value: session() } },
    resume: async (id, anyway) => { calls.push(`resume ${id}${anyway ? ' anyway' : ''}`); return ok() }, cancel: ok, suspend: ok, remove: ok, takeOut: gap, checkSend: gap, sendToCloud: gap, sends: async () => ({ ok: true, value: { jobs: [], sent: {} } }),
    cancelTakeOut: async id => { calls.push(`keep ${id}`); return ok() }, incoming: gap, bring: async id => { calls.push(`bring ${id}`); return ok() },
    reviewed: async folder => { calls.push(`reviewed ${folder}`); return ok() },
    clear: async folder => { calls.push(`clear ${folder}`); return ok() },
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

  test(`take to: any own computer can be picked, Gemini says it takes code and conversation (${lang})`, async () => {
    const machines = [{ id: 'm1', name: 'Laptop' }, { id: 'm2', name: 'Old', thisMachine: true }]
    const taken: string[] = []
    const props = { lang, machines, onClose: () => {}, onTake: (id: string) => { taken.push(id) } }
    const a = await mount(createElement(Dialogs.TakeoutDialog, { ...props, sessions: [session({ state: 'suspended' }), session({ id: 's2', state: 'suspended' })] }))
    expect(text()).toContain(crt('takeAllTitle', lang, { count: 2 }))
    expect(text()).not.toContain(crt('takeCodeOnly', lang, { name: 'app' }))
    // This computer is the first choice; another one is a click away.
    await click(button(crt('takeAllConfirm', lang, { count: 2, name: 'Old' })))
    await click(buttons().find(b => b.textContent?.includes('Laptop')))
    await click(button(crt('takeAllConfirm', lang, { count: 2, name: 'Laptop' })))
    expect(taken).toEqual(['m2', 'm1'])
    await a.unmount()
    const b = await mount(createElement(Dialogs.TakeoutDialog, { ...props, sessions: [session({ harness: 'gemini', state: 'suspended' })] }))
    expect(text()).toContain(crt('takeCodeOnly', lang, { name: 'app' }))
    await click(button(crt('takeConfirm', lang, { name: 'Old' })))
    expect(taken).toEqual(['m2', 'm1', 'm2'])
    await b.unmount()
  })

  test(`send to the Cloud: the sentence, what goes and what stays show before the one button, and no key is asked here (${lang})`, async () => {
    const did: string[] = []
    let jobs: SendJob[] = []
    const c: CloudRunnerClient = {
      ...client(data()), checkSend: async id => { did.push(`check ${id}`); return { ok: true, value: FACTS } },
      sendToCloud: async id => { did.push(`send ${id}`); jobs = [{ sessionId: id, id: 'c1', link: 'https://cloud.example/app/rodar#i=x&k=y', facts: FACTS, state: 'waiting' }]; return { ok: true, value: { link: jobs[0]!.link! } } },
      sends: async () => ({ ok: true, value: { jobs, sent: {} } }),
    }
    const m = await mount(createElement(Send.SendToCloud, { lang, sessionId: 's9', onClose: () => {}, client: c }))
    expect(document.querySelector('[data-consent-phrase]')?.textContent).toContain(crt('phrase', lang))
    expect(text()).toContain('acme/api · main')
    for (const f of FACTS.excluded) expect(document.querySelector('[data-excluded]')?.textContent).toContain(f)
    expect(document.querySelector('[data-excluded]')?.textContent).toContain(crt('sendStaysIgnored', lang)); expect(text()).toContain(crt('bringReviewMore', lang, { count: 4 }))
    expect(text()).toContain(crt('sendTalkSecrets', lang, { count: 2 })); expect(text()).toContain(crt('sendNext', lang))
    expect(document.querySelector('[data-not-scanned]')?.textContent).toBe(crt('sendNotScanned', lang))
    // The order a phone shows them in: consent, the keys in the conversation, what is not scanned, then the facts.
    const body = document.querySelector('[data-send]')!.textContent!
    const at = [crt('phrase', lang), crt('sendTalkSecrets', lang, { count: 2 }), crt('sendNotScanned', lang), 'acme/api · main'].map(s => body.indexOf(s))
    expect(at.every(i => i >= 0)).toBe(true)
    expect(at).toEqual([...at].sort((a, b) => a - b))
    // The request itself goes before the person confirms: "nothing leaves" would not be true.
    for (const k of ['sendNext', 'sendWaiting'] as const) { expect(crt(k, lang)).not.toMatch(/nada|nothing/i); for (const named of lang === 'pt' ? ['repositório', 'branch', 'modelo'] : ['repository', 'branch', 'model']) expect(crt(k, lang)).toContain(named) }
    expect(document.querySelector('select')).toBeNull()
    expect(did).toEqual(['check s9'])
    await click(button(crt('continueInBrowser', lang))); await settle()
    expect(did).toEqual(['check s9', 'send s9'])
    expect(text()).toContain(crt('sendWaiting', lang)); expect(document.querySelector('[data-send="moving"] a')?.getAttribute('href')).toBe(jobs[0]!.link!)
    expect(text()).not.toContain(crt('sentBody', lang))
    await m.unmount()
    // Opened again later: it is where it got to, and only the Cloud's own word makes it "done".
    for (const [state, key] of [['holding', 'sendHolding'], ['packing', 'sendPacking'], ['sending', 'sendSending']] as const) {
      jobs = [{ ...jobs[0]!, state }]
      const again = await mount(createElement(Send.SendToCloud, { lang, sessionId: 's9', onClose: () => {}, client: c }))
      expect(text()).toContain(crt(key, lang)); expect(text()).not.toContain(crt('sentTitle', lang)); await again.unmount()
    }
    jobs = [{ ...jobs[0]!, state: 'done' }]
    const done = await mount(createElement(Send.SendToCloud, { lang, sessionId: 's9', onClose: () => {}, client: c }))
    expect(text()).toContain(crt('sentTitle', lang)); expect(text()).toContain(crt('sentBody', lang)); expect(button(crt('sentOpen', lang))).toBeDefined()
    await done.unmount()
  })

  test(`send to the Cloud: a refusal is said in its own words and offers no way on (${lang})`, async () => {
    const c: CloudRunnerClient = { ...client(data()), checkSend: async () => ({ ok: false, error: 'failed', sentence: 'WHY: app.ts' }) }
    const m = await mount(createElement(Send.SendToCloud, { lang, sessionId: 's9', onClose: () => {}, client: c }))
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('WHY: app.ts')
    expect(button(crt('continueInBrowser', lang))).toBeUndefined(); expect(button(crt('retry', lang))).toBeDefined()
    await m.unmount()
  })

  test(`an ended session that went says where it goes on; any other says nothing (${lang})`, async () => {
    const c: CloudRunnerClient = { ...client(data()), sends: async () => ({ ok: true, value: { jobs: [], sent: { conv1: { cloudId: 'c1', rowId: 's9', at: 'x' } } } }) }
    const m = await mount(createElement(Send.ContinuesInCloud, { lang, conversationId: 'conv1', client: c }))
    expect(document.querySelector('[data-continues-in-cloud]')?.textContent).toContain(crt('sentTitle', lang)); await m.unmount()
    const other = await mount(createElement(Send.ContinuesInCloud, { lang, conversationId: 'conv2', client: c }))
    expect(document.querySelector('[data-continues-in-cloud]')).toBeNull(); await other.unmount()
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

const machines = [{ id: 'm1', name: 'Laptop' }]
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
    expect(text()).not.toContain(crt('leavingTag', 'pt'))
    await click(button(crt('suspendNamed', 'pt', { name: 'app' }))); await settle()
    expect(suspended).toEqual(['run'])
  } finally { await m.unmount() }
})

test('"Take all…" takes Claude and Gemini and leaves the running and the leaving ones, by name', async () => {
  const taken: string[][] = []
  const d = data({ nuvem: null, usage: usage({ limit: 0, limitReason: 'plan' }), machines, sessions: [
    session({ id: 'c1', state: 'suspended' }), session({ id: 'g1', state: 'suspended', harness: 'gemini', repo: 'acme/gem' }), session({ id: 'r1', repo: 'acme/run' }),
    session({ id: 'l1', state: 'suspended', repo: 'acme/gone', handoff: { machineId: 'm1', seq: 2, expiresAt: '2026-12-31T12:00:00.000Z' } }),
  ] })
  const m = await mount(createElement(View, { lang: 'pt', client: takeClient(d, taken), onOpen: () => {}, onNavigate: () => {} }))
  try {
    await click(button(crt('takeAll', 'pt'))); await settle()
    expect(text()).toContain(crt('takeCodeOnly', 'pt', { name: 'gem' }))
    expect(text()).toContain(crt('leftLeaving', 'pt', { name: 'gone' }))
    expect(text()).toContain(crt('leftRunning', 'pt', { name: 'run' }))
    await click(button(crt('takeAllConfirm', 'pt', { count: 2, name: 'Laptop' }))); await settle()
    expect(taken).toEqual([['c1', 'g1']])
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

// RN.9 · taking a session to a computer, and bringing it to this one.
const offered = (over: Partial<IncomingSession> = {}): IncomingSession => ({ id: 'h1', sessionId: 's1', seq: 3, size: 10, harness: 'claude', repo: 'acme/app', resumable: true, expiresAt: '2026-12-31T12:00:00.000Z', ...over })
const parked = (over: Partial<CloudSession> = {}) => session({ state: 'suspended', reason: 'idle', ...over })
function movingClient(d: CloudData, incoming: () => Incoming, over: Partial<CloudRunnerClient> = {}): CloudRunnerClient {
  return {
    ...client(d), incoming: async () => ({ ok: true, value: incoming() }),
    takeOut: async (ids, mid) => { calls.push(`take ${ids} ${mid}`); return { ok: true, value: { going: ids.map(sessionId => ({ sessionId, handoffId: `h-${sessionId}` })), refused: [] } } },
    ...over,
  }
}
const open = (c: CloudRunnerClient, id?: string, lang: CRLang = 'pt') => mount(createElement(View, { lang, id, client: c, onOpen: () => {}, onNavigate: to => { calls.push(`go ${to}`) } }))

for (const lang of ['pt', 'en'] as const) test(`a session offered here waits for the person's click, then says where it landed (${lang})`, async () => {
  calls.length = 0
  let list = [offered()]
  const m = await open(movingClient(data(), () => ({ machineId: 'm1', handoffs: list })), undefined, lang)
  try {
    expect(text()).toContain(crt('incomingReady', lang, { name: 'app' }))
    expect(calls).toEqual([]) // nothing comes by itself
    list = [offered({ job: { state: 'done', folder: '/home/me/code/app-nuvem-s1', resumable: true, review: [], more: 0, warn: ['package.json'] } })]
    await click(button(crt('bringHere', lang))); await settle()
    expect(calls).toEqual(['bring h1'])
    expect(document.querySelector('[data-brought-folder]')?.textContent).toBe('/home/me/code/app-nuvem-s1')
    expect(text()).toContain(crt('bringDoneResume', lang))
    expect(document.querySelector('[data-review]')).toBeNull()
    expect(document.querySelector('[data-warn]')?.textContent).toBe(crt('bringWarn', lang, { files: 'package.json' }))
    // It arrives closed: the only way on is the list of sessions, by hand.
    await click(button(crt('goToSessions', lang)))
    expect(calls).toEqual(['bring h1', 'go /sessions'])
  } finally { await m.unmount() }
})

// Security review r1: nothing opens a brought folder before the person's word, and that survives a restart and a broken connection.
for (const lang of ['pt', 'en'] as const) test(`a folder with files that run by themselves waits for the person's word (${lang})`, async () => {
  const folder = '/home/me/code/app-nuvem-s1'
  const waiting = { folder, sessionId: 's1', at: '2026-12-31T12:00:00.000Z', repo: 'acme/app', review: ['.mcp.json', 'pkg/.claude/settings.json'], more: 3, warn: ['package.json'] }
  const justBrought = [offered({ job: { state: 'done', folder, resumable: true, review: waiting.review } })]
  for (const [cloud, handoffs, problem] of [[data(), justBrought, undefined], [data(), [], undefined], [null, [], 'Este computador não está conectado à sua conta.']] as const) {
    calls.length = 0
    let folders = [waiting]
    const m = await open({ ...movingClient(data(), () => ({ machineId: 'm1', handoffs: [...handoffs], folders, ...(problem ? { problem } : {}) })), load: async () => cloud as CloudData }, undefined, lang)
    try {
      if (problem) expect(text()).toContain(problem)
      expect(text()).toContain(crt('bringReview', lang)); expect(document.querySelectorAll('[data-brought-folder]')).toHaveLength(1)
      expect(Array.from(document.querySelectorAll('[data-review] li')).map(x => x.textContent)).toEqual(waiting.review)
      expect(document.querySelector('[data-review-more]')?.textContent).toBe(crt('bringReviewMore', lang, { count: 3 }))
      expect(text()).toContain(crt('bringWarn', lang, { files: 'package.json' })); expect(text()).toContain(crt('reviewOutside', lang))
      // No way on, and no invitation to open, until the person confirms.
      expect(button(crt('goToSessions', lang))).toBeUndefined(); expect(text()).not.toContain(crt('bringDoneResume', lang))
      await click(button(crt('reviewDone', lang))); await settle()
      expect(text()).toContain(crt('reviewBody', lang, { name: 'app' })); expect(calls).toEqual([])
      await click(button(crt('cancel', lang))); await settle(); expect(calls).toEqual([])
      await click(button(crt('reviewDone', lang))); await settle()
      folders = []
      await click(buttons().filter(b => b.textContent?.trim() === crt('reviewDone', lang)).at(-1)); await settle()
      expect(calls).toEqual([`reviewed ${folder}`])
      expect(document.querySelector('[data-to-review]')).toBeNull()
      expect(button(crt('goToSessions', lang)) !== undefined).toBe(handoffs.length > 0)
    } finally { await m.unmount() }
  }
})

for (const lang of ['pt', 'en'] as const) test(`a bring cut off in the middle is said and deleted only after confirming (${lang})`, async () => {
  const folder = '/home/me/code/app-nuvem-s1'
  let folders = [{ folder, sessionId: 's1', at: '2026-12-31T12:00:00.000Z', repo: 'acme/app', review: [] as string[], more: 0, warn: [] as string[], arriving: true as const }]
  calls.length = 0
  const m = await open({ ...movingClient(data(), () => ({ machineId: 'm1', handoffs: [], folders })), load: async () => data() }, undefined, lang)
  try {
    expect(text()).toContain(crt('cutOff', lang, { name: 'app' })); expect(button(crt('reviewDone', lang))).toBeUndefined()
    await click(button(crt('cutOffDelete', lang))); await settle()
    expect(text()).toContain(crt('cutOffBody', lang, { folder })); expect(calls).toEqual([])
    await click(button(crt('cancel', lang))); await settle(); expect(calls).toEqual([])
    await click(button(crt('cutOffDelete', lang))); await settle()
    folders = []
    await click(buttons().filter(b => b.textContent?.trim() === crt('cutOffDelete', lang)).at(-1)); await settle()
    expect(calls).toEqual([`clear ${folder}`])
    expect(document.querySelector('[data-cut-off]')).toBeNull()
  } finally { await m.unmount() }
})

test('each step of a bring has its words: in line, running, failed with the reason and a retry, code only', async () => {
  for (const [job, said] of [
    [{ state: 'waiting' }, crt('bringWaiting', 'pt', { name: 'app' })],
    [{ state: 'running' }, crt('bringRunning', 'pt', { name: 'app' })],
    [{ state: 'failed', code: 'clone_failed', sentence: 'O git não clonou.' }, crt('bringFailed', 'pt', { name: 'app', why: 'O git não clonou.' })],
    [{ state: 'done', folder: '/p', resumable: false, review: [] }, crt('bringDoneCode', 'pt')],
  ] as const) {
    calls.length = 0
    const m = await open(movingClient(data(), () => ({ machineId: 'm1', handoffs: [offered({ job: job as never })] })))
    expect(text()).toContain(said)
    expect(text()).not.toContain(crt('bringReview', 'pt'))
    if (job.state === 'failed') { await click(button(crt('retry', 'pt'))); await settle(); expect(calls).toEqual(['bring h1']) }
    await m.unmount()
  }
  const g = await open(movingClient(data(), () => ({ machineId: 'm1', handoffs: [offered({ harness: 'gemini', resumable: false })] })))
  expect(text()).toContain(crt('takeCodeOnly', 'pt', { name: 'app' }))
  await g.unmount()
})

test('a refusal to bring is said in the words of the local app', async () => {
  const m = await open(movingClient(data(), () => ({ machineId: 'm1', handoffs: [offered()] }), { bring: async () => ({ ok: false, error: 'failed', sentence: 'Esse pedido venceu.' }) }))
  try {
    await click(button(crt('bringHere', 'pt'))); await settle()
    expect(text()).toContain('Esse pedido venceu.')
  } finally { await m.unmount() }
})

for (const [here, expected] of [['m1', ['take s1 m1', 'bring h-s1']], ['m9', ['take s1 m1']]] as const) test(`taking to ${here === 'm1' ? 'this computer brings it at once' : 'another computer only asks'}`, async () => {
  calls.length = 0
  const m = await open(movingClient(data({ machines, sessions: [parked()] }), () => ({ machineId: here, handoffs: [] })))
  try {
    await click(button(crt('takeTo', 'pt'))); await settle()
    expect(text().includes(crt('thisComputer', 'pt'))).toBe(here === 'm1')
    await click(button(crt('takeConfirm', 'pt', { name: 'Laptop' }))); await settle()
    expect(calls).toEqual([...expected])
    expect(text().includes(crt('going', 'pt'))).toBe(here !== 'm1')
  } finally { await m.unmount() }
})

test('a session on its way cannot be resumed or taken again, and can be kept in the Cloud', async () => {
  const s = parked({ handoff: { machineId: 'm1', seq: 2, expiresAt: '2026-12-31T12:00:00.000Z' } })
  for (const id of [undefined, 's1']) {
    calls.length = 0
    const m = await open(movingClient(data({ machines, sessions: [s] }), () => ({ machineId: 'm9', handoffs: [] })), id)
    expect(text()).toContain(id ? 'Laptop' : crt('leavingChip', 'pt', { machine: 'Laptop' }))
    expect(button(crt('takeTo', 'pt'))).toBeUndefined()
    const resume = button(crt('resume', 'pt')) as HTMLButtonElement | undefined
    expect(!resume || resume.disabled).toBe(true)
    await click(button(crt('cancelLeaving', 'pt'))); await settle()
    expect(calls).toEqual(['keep s1'])
    await m.unmount()
  }
})

test('a session already on a computer says so, and runs here again only after the person confirms', async () => {
  calls.length = 0
  const s = parked({ takenTo: { machineId: 'm1', at: '2026-12-30T12:00:00.000Z', seq: 2 } })
  const m = await open(movingClient(data({ machines, sessions: [s] }), () => ({ machineId: 'm9', handoffs: [] }), {
    resume: async (id, anyway) => { calls.push(`resume ${id}${anyway ? ' anyway' : ''}`); return anyway ? { ok: true, value: undefined } : { ok: false, error: 'taken_elsewhere' } },
  }))
  try {
    expect(text()).toContain(crt('takenChip', 'pt', { machine: 'Laptop' }))
    await click(button(crt('resume', 'pt'))); await settle()
    expect(text()).toContain(crt('anywayBody', 'pt', { name: 'app' }))
    expect(calls).toEqual(['resume s1'])
    await click(button(crt('anywayConfirm', 'pt'))); await settle()
    expect(calls).toEqual(['resume s1', 'resume s1 anyway'])
  } finally { await m.unmount() }
})

test('the HTTP client: the person’s request goes through the proxy, the computer’s through its own routes', async () => {
  const { httpCloudRunner } = await import('../../lib/cloudRunner')
  const seen: string[] = []
  const answers: Record<string, Response> = {
    'POST /api/cloud/proxy/v1/runner/sessions/a/handoff': Response.json({ id: 'h1', machineId: 'm1', seq: 1 }, { status: 201 }),
    'POST /api/cloud/proxy/v1/runner/sessions/b/handoff': Response.json({ error: 'unknown_machine' }, { status: 404 }),
    'POST /api/cloud/handoffs/h1/bring': Response.json({ ok: false, code: 'busy', sentence: 'Espere.' }, { status: 409 }),
  }
  const c = httpCloudRunner(async (input, init) => {
    const key = `${init?.method} ${input}`
    seen.push(key + (init?.body ? ` ${init.body}` : ''))
    return answers[key]?.clone() ?? Response.json({ ok: true, machineId: 'm1', handoffs: [] })
  })
  const r = await c.takeOut(['a', 'b'], 'm1')
  expect(r).toMatchObject({ ok: true, value: { going: [{ sessionId: 'a', handoffId: 'h1' }], refused: [{ sessionId: 'b', result: { error: 'unknown_machine' } }] } })
  expect(await c.takeOut(['b'], 'm1')).toMatchObject({ ok: false, error: 'unknown_machine' })
  expect(await c.bring('h1')).toEqual({ ok: false, error: 'failed', sentence: 'Espere.' })
  expect(await c.incoming()).toMatchObject({ ok: true, value: { machineId: 'm1', handoffs: [] } })
  seen.length = 0
  expect(await c.reviewed('/home/me/x')).toEqual({ ok: true, value: undefined })
  expect(await c.clear('/home/me/x')).toEqual({ ok: true, value: undefined })
  expect(seen).toEqual(['POST /api/cloud/handoffs/reviewed {"folder":"/home/me/x"}', 'POST /api/cloud/handoffs/clear {"folder":"/home/me/x"}'])
  seen.length = 0
  await c.resume('a'); await c.resume('a', true); await c.cancelTakeOut('a')
  expect(seen).toEqual([
    'POST /api/cloud/proxy/v1/runner/sessions/a/resume', 'POST /api/cloud/proxy/v1/runner/sessions/a/resume {"anyway":true}',
    'DELETE /api/cloud/proxy/v1/runner/sessions/a/handoff',
  ])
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