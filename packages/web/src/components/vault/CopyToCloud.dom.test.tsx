// RN.6c — "Copy to my workspace" on the screen: the disclosure is read before anything is sent, a use-only key says
// what stays true of it, the menu entry exists only on a paired computer with the Cloud launched, and the state is
// asked every 3 s or slower until the request ends.
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test'
import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { act, createElement, type ReactElement } from 'react'
import { COPY_POLL_MAX_MS, COPY_POLL_MS, copyStep, type CopyStateReply } from '../../lib/vaultCloudCopy'
import { setCloudLaunchedForTests } from '../../lib/cloudLaunch'
import { pt_ } from '../../lib/personalText'
import type { PersonalMeta } from '../../lib/vaultPersonal'

let createRoot: typeof import('react-dom/client').createRoot
let unmounts: (() => Promise<void>)[] = []
const fetchBefore = globalThis.fetch
let calls: { method: string; path: string; body: any }[] = []
/** The links the dialog followed (recorded, never navigated). */
let opened: string[] = []

beforeAll(async () => {
  GlobalRegistrator.register({ width: 1280, height: 900 })
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  Object.defineProperty(Element.prototype, 'animate', { value: undefined, configurable: true, writable: true })
  window.matchMedia = (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as never
  HTMLAnchorElement.prototype.click = function () { opened.push(this.getAttribute('href') ?? '') }
  createRoot = (await import('react-dom/client')).createRoot
})
afterEach(async () => {
  for (const u of unmounts.splice(0)) await u()
  document.body.innerHTML = ''
  calls = []
  opened = []
  globalThis.fetch = fetchBefore
  setCloudLaunchedForTests(null)
})
afterAll(async () => { await GlobalRegistrator.unregister(); delete (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT })

const settle = () => act(async () => { await new Promise(r => setTimeout(r, 20)) })
async function mount(el: ReactElement) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  await act(async () => { root.render(el) })
  await settle()
  const unmount = () => act(async () => root.unmount())
  unmounts.push(unmount)
}
const $ = <T extends Element = HTMLButtonElement>(sel: string) => document.body.querySelector<T>(sel)
const click = async (el: Element | null | undefined) => { expect(el).toBeTruthy(); await act(async () => { (el as HTMLElement).click() }); await settle() }
const byText = (sel: string, label: string) => Array.from(document.body.querySelectorAll(sel)).find(b => b.textContent?.trim() === label)
const text = () => document.body.textContent ?? ''

const meta = (over: Partial<PersonalMeta> = {}): PersonalMeta => ({
  v: 1, id: 'it_1', kind: 'api-key', name: 'OpenAI', groupId: null, tags: [], notes: '', url: '', fields: ['value'],
  createdAt: '2026-12-01T10:00:00.000Z', updatedAt: '2026-12-01T10:00:00.000Z', version: 1, deletedAt: null, ...over,
} as PersonalMeta)

const fakeFetch = (answer: (method: string, path: string) => Response) => {
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const path = String(input)
    calls.push({ method: init?.method ?? 'GET', path, body: init?.body ? JSON.parse(String(init.body)) : null })
    return answer(init?.method ?? 'GET', path)
  }) as typeof fetch
}
const started = () => Response.json({ ok: true, intentId: 'i-1', exp: '2999-01-01T00:00:00.000Z', link: 'https://cloud.test/app/copiar#i=i-1' })

async function dialog(m: PersonalMeta, o: { lang?: 'en' | 'pt'; read?: () => Promise<CopyStateReply> } = {}) {
  const { CopyToCloud } = await import('./CopyToCloud')
  await mount(createElement(CopyToCloud, { m, lang: o.lang ?? 'pt', isMobile: false, send: run => run(), onClose: () => {}, ...(o.read ? { read: o.read } : {}) }))
}
const sendButton = () => $('[data-vault-copy-cloud-send]')

describe('before anything leaves', () => {
  test('the disclosure is on screen and nothing was sent until the person presses the button', async () => {
    fakeFetch(started)
    for (const lang of ['pt', 'en'] as const) {
      await dialog(meta(), { lang })
      expect(text()).toContain(lang === 'pt' ? 'A Cloud decifra quando uma sessão autorizada usa.' : 'The Cloud decrypts it when an authorized session uses it.')
      expect(text()).toContain(pt_('copyCloudKeeps', lang))
      expect(calls).toEqual([])
      for (const u of unmounts.splice(0)) await u()
    }
  })

  test('a use-only key adds the sentence about staying use only; an ordinary one does not', async () => {
    fakeFetch(started)
    await dialog(meta({ useOnly: true }))
    expect(text()).toContain('Esta chave é só uso: na Cloud ela continua só uso e o produto nunca mostra o valor. Quem pode usá-la nesse workspace, até um convidado, consegue liberá-la para um computador próprio e extraí-la lá.')
    for (const u of unmounts.splice(0)) await u()
    await dialog(meta())
    expect(text()).not.toContain('Esta chave é só uso')
  })

  test('a login says only the password goes', async () => {
    fakeFetch(started)
    await dialog(meta({ kind: 'login', fields: ['login', 'password'] }))
    expect(text()).toContain(pt_('copyCloudLogin', 'pt'))
  })

  test('a key goes as it is, or as a model key once a provider is chosen', async () => {
    fakeFetch(started)
    await dialog(meta(), { lang: 'en' })
    await click(sendButton())
    expect(calls[0]).toMatchObject({ method: 'POST', path: '/api/vault/personal/cloud-copy', body: { id: 'it_1' } })
    expect(calls[0]!.body.provider).toBeUndefined()
    for (const u of unmounts.splice(0)) await u()
    calls = []
    await dialog(meta(), { lang: 'en' })
    await click(byText('button', 'API key'))
    await click(byText('button, [role="option"]', 'Model API'))
    expect(sendButton()!.disabled).toBe(true)
    await click($('[data-vault-provider] button'))
    await click(byText('button, [role="option"]', 'Groq'))
    await click(sendButton())
    expect(calls[0]!.body).toEqual({ id: 'it_1', provider: 'groq' })
  })

  test('a non-key offers no provider', async () => {
    fakeFetch(started)
    await dialog(meta({ kind: 'note' }), { lang: 'en' })
    expect($('[data-vault-provider]')).toBeNull()
    expect(byText('button', 'API key')).toBeUndefined()
  })

  test('a refusal shows the server’s own sentence and stays on the question', async () => {
    fakeFetch(() => Response.json({ ok: false, code: 'personal_workspace_required', sentence: 'Connect it to your own personal workspace.' }, { status: 403 }))
    await dialog(meta(), { lang: 'en' })
    await click(sendButton())
    expect(text()).toContain('Connect it to your own personal workspace.')
    expect($('[data-vault-copy-cloud="ask"]')).not.toBeNull()
  })

  test('once sent: waiting for the confirmation, with the way to open it, and no state asked before 3 s', async () => {
    fakeFetch(started)
    let asked = 0
    await dialog(meta(), { lang: 'en', read: async () => { asked++; return { ok: true, state: 'copied', exp: '2999-01-01T00:00:00.000Z' } } })
    await click(sendButton())
    expect(text()).toContain(pt_('copyCloudWaiting', 'en'))
    // The link carries the id and nothing else.
    expect(opened).toEqual(['https://cloud.test/app/copiar#i=i-1'])
    await click($('[data-vault-copy-cloud-open]'))
    expect(opened.length).toBe(2)
    await act(async () => { await new Promise(r => setTimeout(r, 200)) })
    expect(asked).toBe(0)
  })
})

describe('the menu entry', () => {
  const menu = async () => {
    const { SecretsArea } = await import('../../pages/VaultPage')
    const personal = { items: [meta()], setItems: () => {}, groups: [], setGroups: () => {}, systemItems: [], gated: async () => ({ ok: false }), load: async () => {} }
    await mount(createElement(SecretsArea as never, { lang: 'en', isMobile: false, personal, pending: 0, onFlash: () => {} }))
    await click($('[data-vault-row="secret"] button[aria-haspopup="menu"], button[aria-haspopup="menu"]'))
    return Array.from(document.body.querySelectorAll('[role="menuitem"]')).map(i => (i.textContent ?? '').trim())
  }

  test('offered when this computer is connected', async () => {
    setCloudLaunchedForTests(true)
    fakeFetch(() => Response.json({ ok: true, available: true }))
    expect(await menu()).toContain('Copy to my workspace')
  })

  test('absent when it is not connected', async () => {
    setCloudLaunchedForTests(true)
    fakeFetch(() => Response.json({ ok: true, available: false }))
    expect(await menu()).not.toContain('Copy to my workspace')
  })

  test('with the Cloud not launched nothing is asked and nothing is offered', async () => {
    setCloudLaunchedForTests(false)
    fakeFetch(() => Response.json({ ok: true, available: true }))
    expect(await menu()).not.toContain('Copy to my workspace')
    expect(calls.filter(c => c.path.includes('cloud-copy'))).toEqual([])
  })
})

describe('copyStep', () => {
  const exp = '2030-01-01T00:10:00.000Z'
  const before = Date.parse('2030-01-01T00:05:00.000Z')
  const after = Date.parse('2030-01-01T00:11:00.000Z')
  const o = { exp, now: before, delay: COPY_POLL_MS, last: 'waiting_person' as const }
  const ok = (state: string, ref?: string) => ({ ok: true, state, exp, ...(ref ? { ref } : {}) }) as CopyStateReply
  const no = (code: string) => ({ ok: false, code, sentence: `s:${code}`, status: 403 }) as CopyStateReply

  test('never faster than 3 s, and slower after a refusal that may pass', () => {
    expect(COPY_POLL_MS).toBeGreaterThanOrEqual(3000)
    expect(copyStep(ok('waiting_person'), o).again).toBeGreaterThanOrEqual(3000)
    let delay = COPY_POLL_MS
    for (let i = 0; i < 8; i++) {
      const s = copyStep(no('rate'), { ...o, delay })
      expect(s.again!).toBeGreaterThanOrEqual(3000)
      expect(s.again!).toBeLessThanOrEqual(COPY_POLL_MAX_MS)
      delay = s.again!
    }
    expect(delay).toBe(COPY_POLL_MAX_MS)
  })

  test('a deadline nobody can read stops with an error instead of polling for ever', () => {
    for (const bad of ['', 'soon']) expect(copyStep(ok('waiting_person'), { ...o, exp: bad })).toEqual({ phase: 'error', again: null })
  })

  test('the pt disclosure is the contract’s own sentence', async () => {
    const { VAULT_COPY } = await import('../../../../contract/src/index')
    expect(pt_('copyCloudDisclosure', 'pt').toLowerCase()).toBe(`${VAULT_COPY.disclosure}.`.toLowerCase())
  })

  test('every end stops: copied with its ref, canceled, refused, expired', () => {
    expect(copyStep(ok('copied', 'vault://ws.x'), o)).toEqual({ phase: 'copied', ref: 'vault://ws.x', again: null })
    for (const s of ['canceled', 'refused', 'expired']) expect(copyStep(ok(s), o)).toEqual({ phase: s as never, again: null })
  })

  test('past the deadline it is expired, whatever is answered, and it stops', () => {
    for (const r of [ok('waiting_person'), no('unknown_intent'), no('rate'), no('network')]) expect(copyStep(r, { ...o, now: after })).toEqual({ phase: 'expired', again: null })
    expect(copyStep(ok('copied'), { ...o, now: after }).phase).toBe('copied')
  })

  test('lost access and an unknown request stop at once with their sentence: no retry loop', () => {
    for (const c of ['access_lost', 'unknown_intent', 'local-only', 'unpaired']) expect(copyStep(no(c), o)).toEqual({ phase: 'error', sentence: `s:${c}`, again: null })
  })
})
