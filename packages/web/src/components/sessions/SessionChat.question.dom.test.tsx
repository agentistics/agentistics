/**
 * OPENCODE.PERGUNTA-PRESA r2 — the question card, the composer and what they leave behind, in a real DOM.
 *  - a free-text answer whose dialog closes BEFORE the server's reply must not stay "not read yet";
 *  - a "question open" refusal (and its terminal button) goes when a card that can answer shows;
 *  - on a card that cannot answer, the terminal button is the only way out and stays.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { act, createElement } from 'react'
import type { ControlSession } from '@agentistics/tui/control/session-fleet'
import type { FleetRow } from '../../lib/fleet'
import { handAnswerOver, peekHandedAnswer } from '../../lib/answerHandoff'
import { approvalIdentity } from '../../lib/approvalQuestion'
import { scratchKey, sessionScratch } from '../../lib/sessionScratch'

let createRoot: typeof import('react-dom/client').createRoot
let SessionChat: typeof import('./SessionChat').SessionChat
let MemoryRouter: typeof import('react-router-dom').MemoryRouter
let root: import('react-dom/client').Root | undefined
let host: HTMLDivElement | undefined

const realFetch = globalThis.fetch
const realEventSource = (globalThis as { EventSource?: unknown }).EventSource

beforeAll(async () => {
  GlobalRegistrator.register({ width: 1200, height: 800 })
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  window.matchMedia = (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as never
  ;Object.defineProperty(Element.prototype, 'animate', { value: undefined, configurable: true, writable: true })
  ;(globalThis as { EventSource?: unknown }).EventSource = class { addEventListener() {} removeEventListener() {} close() {} }
  globalThis.fetch = (async (url: string) => {
    const body = String(url).startsWith('/api/fleet/chat') ? await chatRead()
      : String(url).startsWith('/api/fleet/switch-account') ? { ok: true, supported: false, options: [] } : {}
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as unknown as typeof fetch
  createRoot = (await import('react-dom/client')).createRoot
  MemoryRouter = (await import('react-router-dom')).MemoryRouter
  SessionChat = (await import('./SessionChat')).SessionChat
})

beforeEach(() => { localStorage.clear(); sessionStorage.clear(); chatRead = emptyChat })

afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = undefined
  host?.remove()
  host = undefined
  document.body.innerHTML = ''
})

afterAll(async () => {
  await GlobalRegistrator.unregister()
  globalThis.fetch = realFetch
  ;(globalThis as { EventSource?: unknown }).EventSource = realEventSource
})

type Act = (req: { action: string; text?: string; choice?: number; choices?: number[] }) => Promise<{ ok: boolean; message: string; failure?: 'prompt' }>

/** What the chat read answers. A test that needs the read to be late replaces it. */
const emptyChat = async (): Promise<object> => ({ turns: [], live: true })
let chatRead = emptyChat

let n = 0
function open(send: Act) {
  const id = `q${++n}`
  const session = {
    id, title: 't', harness: 'opencode', cwd: '/w', project: 'w', state: 'working', stateLabel: 'working', actionable: true, attached: false,
    searchFields: { name: '', folder: '', harness: '', note: '', task: '', prompt: '' },
  } as ControlSession
  const base = {
    id, title: 't', harness: 'opencode', cwd: '/w', project: 'w', state: 'working', stateLabel: 'working', actionable: true, attachCommand: '', structured: true,
    verbs: [{ action: 'prompt', label: 'Send a prompt', enabled: true }, { action: 'approve', label: 'Answer', enabled: true }],
  }
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  /** Draws the chat for the row as the fleet states it now: no `ask` means no dialog on screen. */
  return async (ask?: { question: string; step?: number; chooseBlind?: string; row?: object }) => {
    const row = {
      ...base,
      ...(ask ? {
        state: 'waiting-approval',
        approvalLines: [ask.question, '', '1. Red', '2. Other'],
        dialogOptions: [{ number: 1, label: 'Red' }, { number: 2, label: 'Other', freeText: true }],
        ...(ask.step ? { dialogForm: { position: { at: ask.step, of: 2 } } } : {}),
        ...(ask.chooseBlind ? { chooseBlind: ask.chooseBlind } : {}),
        ...ask.row,
      } : {}),
    } as unknown as FleetRow
    await act(async () => {
      root!.render(createElement(MemoryRouter, null, createElement(SessionChat, {
        session, row, lang: 'en', act: send as never, onOpenTerminal: () => {},
      })))
    })
    await act(async () => { await new Promise(r => setTimeout(r, 20)) })
  }
}

const field = () => document.querySelector('textarea')!
const button = (label: RegExp) => Array.from(document.querySelectorAll('button')).find(b => label.test(b.textContent ?? ''))

async function typeAndSend(text: string) {
  const el = field()
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(el, text)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => { el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
  await act(async () => { await new Promise(r => setTimeout(r, 20)) })
}

const notRead = () => /not read yet|reads this when its turn ends/.test(document.body.textContent ?? '')

describe('a free-text answer typed for the question card', () => {
  for (const steps of [1, 2]) {
    test(`${steps}-step question: the dialog closes before the reply arrives, and the bubble does not stay unread`, async () => {
      let reply: (v: { ok: boolean; message: string }) => void = () => {}
      const acts: unknown[] = []
      const draw = open(req => { acts.push(req); return new Promise(resolve => { reply = resolve }) })
      if (steps === 2) await draw({ question: 'Which color?', step: 1 })
      await draw({ question: 'Which size?', ...(steps === 2 ? { step: 2 } : {}) })
      await act(async () => { button(/Other/)!.click() })
      await typeAndSend('MY_OWN_ANSWER')
      expect(acts).toContainEqual(expect.objectContaining({ action: 'approve', choice: 2, text: 'MY_OWN_ANSWER' }))
      expect(notRead()).toBe(true)
      // The fleet push says the question is gone while the HTTP reply is still on its way.
      await draw()
      await act(async () => { reply({ ok: true, message: 'answered' }) })
      await act(async () => { await new Promise(r => setTimeout(r, 20)) })
      expect(notRead()).toBe(false)
    })
  }

  test('the reply arrives while the card is still drawn: the bubble waits, and goes when the card does', async () => {
    const draw = open(async () => ({ ok: true, message: 'answered' }))
    await draw({ question: 'Which size?' })
    await act(async () => { button(/Other/)!.click() })
    await typeAndSend('MY_OWN_ANSWER')
    expect(notRead()).toBe(true)
    await draw()
    expect(notRead()).toBe(false)
  })
})

describe('a write-your-own answer picked on the Home screen', () => {
  const dialogOptions = [{ number: 1, label: 'Red', checked: false }, { number: 2, label: 'Green', checked: false }, { number: 3, label: 'Other', checked: false, freeText: true }]
  const ask = { question: 'Which colors?', row: { approvalLines: ['Which colors?', '', '1. Red', '2. Green', '3. Other'], dialogOptions, dialogForm: { multi: true, together: true } } }
  const shape = approvalIdentity(ask.row.approvalLines, dialogOptions)
  const ticked = () => Array.from(document.querySelectorAll('[role=checkbox]')).map(b => b.getAttribute('aria-checked'))

  test('the chat opens already answering, with the ticks, and sends both together', async () => {
    const acts: unknown[] = []
    const draw = open(async req => { acts.push(req); return { ok: true, message: 'answered' } })
    const id = `q${n}`
    handAnswerOver(id, { number: 3, label: 'Other', choices: [2], shape })
    await draw(ask)
    expect(ticked()).toEqual(['false', 'true', 'true'])
    expect(document.body.textContent).toContain('Answering the question — Other')
    expect(peekHandedAnswer(id, shape)).toBeNull()
    await typeAndSend('Purple')
    expect(acts).toEqual([{ id, action: 'approve', choices: [2, 3], text: 'Purple' }])
  })

  test('a different question on screen is not answered with it', async () => {
    const draw = open(async () => ({ ok: true, message: 'answered' }))
    handAnswerOver(`q${n}`, { number: 3, label: 'Other', choices: [2], shape: 'another question' })
    await draw(ask)
    expect(ticked()).toEqual(['false', 'false', 'false'])
    expect(document.body.textContent).not.toContain('Answering the question')
    // The fresh read confirmed it: the handoff is gone, not waiting for that question to come back.
    expect(peekHandedAnswer(`q${n}`, 'another question')).toBeNull()
  })

  /** The chat was left on question A; the Home card then answered question B, and the read of B is late. */
  async function overCachedQuestion(send: Act) {
    const before = { approvalLines: ['Which size?', '', '1. Small', '2. Large', '3. Other'], dialogOptions: [{ number: 1, label: 'Small', checked: false }, { number: 2, label: 'Large', checked: false }, { number: 3, label: 'Other', checked: false, freeText: true }] }
    let resolve: (chat: object) => void = () => {}
    chatRead = () => new Promise(r => { resolve = r })
    const draw = open(send)
    const id = `q${n}`
    sessionScratch.writeChat(scratchKey({ id }), { turns: [], live: true, ...before } as never)
    handAnswerOver(id, { number: 3, label: 'Other', choices: [2], shape })
    await draw(ask)
    // Still the cached question, and it is not answered with the other one's option.
    expect(document.body.textContent).toContain('Which size?')
    expect(ticked()).toEqual(['false', 'false', 'false'])
    expect(document.body.textContent).not.toContain('Answering the question')
    const arrive = async (chat: object) => {
      await act(async () => { resolve({ turns: [], live: true, ...chat }) })
      await act(async () => { await new Promise(r => setTimeout(r, 20)) })
    }
    return { id, before, arrive }
  }

  test('a cached older question does not lose it: the fresh read opens the chat answering, with the ticks', async () => {
    const acts: unknown[] = []
    const { id, arrive } = await overCachedQuestion(async req => { acts.push(req); return { ok: true, message: 'answered' } })
    await arrive({ approvalLines: ask.row.approvalLines, dialogOptions })
    expect(document.body.textContent).toContain('Which colors?')
    expect(document.body.textContent).toContain('Answering the question — Other')
    expect(ticked()).toEqual(['false', 'true', 'true'])
    expect(peekHandedAnswer(id, shape)).toBeNull()
    await typeAndSend('Purple')
    expect(acts).toEqual([{ id, action: 'approve', choices: [2, 3], text: 'Purple' }])
  })

  test('a read that was already on its way and still says the older question does not lose it either', async () => {
    const { id, before, arrive } = await overCachedQuestion(async () => ({ ok: true, message: 'answered' }))
    await arrive({ ...before, note: 'older than the row' })
    expect(document.body.textContent).not.toContain('Answering the question')
    expect(peekHandedAnswer(id, shape)).not.toBeNull()
  })
})

describe('a message refused because a question was open', () => {
  const refuse: Act = async () => ({ ok: false, failure: 'prompt', message: 'REFUSED_QUESTION_OPEN' })
  const TERMINAL = /Open the question in the terminal/

  test('the card that can answer retires the sentence and the terminal button', async () => {
    const draw = open(refuse)
    await draw()
    await typeAndSend('hello')
    expect(button(TERMINAL)).toBeDefined()
    expect(document.body.textContent).toContain('REFUSED_QUESTION_OPEN')
    await draw({ question: 'Which color?' })
    expect(button(TERMINAL)).toBeUndefined()
    expect(document.body.textContent).not.toContain('REFUSED_QUESTION_OPEN')
  })

  test('a card that cannot answer from here keeps the terminal button, the only way out', async () => {
    const draw = open(refuse)
    await draw()
    await typeAndSend('hello')
    await draw({ question: 'Which color?', chooseBlind: 'Attach to answer this one.' })
    expect(button(TERMINAL)).toBeDefined()
    expect(document.body.textContent).toContain('REFUSED_QUESTION_OPEN')
  })
})
