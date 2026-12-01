import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test'
import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { act } from 'react'
import type { Root } from 'react-dom/client'
import { ComposerTaskButton, useComposerTask } from './ComposerTask'

let createRoot: typeof import('react-dom/client').createRoot
let root: Root | undefined
let host: HTMLDivElement
let previousAct: unknown
beforeAll(async () => {
  GlobalRegistrator.register()
  window.matchMedia = (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as never
  previousAct = (globalThis as any).IS_REACT_ACT_ENVIRONMENT
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  createRoot = (await import('react-dom/client')).createRoot
})
afterEach(async () => { await act(async () => { root?.unmount() }); root = undefined; host?.remove() })
afterAll(async () => { (globalThis as any).IS_REACT_ACT_ENVIRONMENT = previousAct; await GlobalRegistrator.unregister() })

// CHAT.TAREFA-ALTERNAR (owner, 01/12): the clipboard only switches on/off — no modal, no priority, no date.
test('the clipboard is an on/off switch that opens nothing; a send carries {} and turns it off', async () => {
  const sent: Array<{ messageId?: string; asTask?: unknown }> = []
  let state!: ReturnType<typeof useComposerTask>
  function Harness() {
    state = useComposerTask()
    return <><ComposerTaskButton options={state.options} onChange={state.setOptions} disabled={false} pt={false} />
      <button onClick={() => sent.push(state.take('Fix calendar'))}>Send</button></>
  }
  host = document.createElement('div'); document.body.append(host)
  await act(async () => { root = createRoot(host); root.render(<Harness />) })
  const toggle = () => host.querySelector<HTMLButtonElement>('[data-composer-task-trigger]')!
  const send = () => Array.from(host.querySelectorAll('button')).find(b => b.textContent === 'Send')!
  expect(toggle().getAttribute('aria-pressed')).toBe('false')
  expect(toggle().hasAttribute('aria-haspopup')).toBe(false)
  await act(async () => { toggle().click() })
  expect(toggle().getAttribute('aria-pressed')).toBe('true')
  expect(document.querySelector('[role="dialog"]')).toBeNull()
  expect(document.querySelector('input')).toBeNull()
  // Clicking again turns it off without sending anything.
  await act(async () => { toggle().click() })
  expect(toggle().getAttribute('aria-pressed')).toBe('false')
  await act(async () => { toggle().click() })
  await act(async () => { send().click() })
  expect(toggle().getAttribute('aria-pressed')).toBe('false')
  expect(sent[0]?.asTask).toEqual({})
  // A refused send restores the switch (SessionChat puts asTask back) and the retry keeps its id.
  await act(async () => { state.setOptions(sent[0]!.asTask as never) })
  expect(toggle().getAttribute('aria-pressed')).toBe('true')
  await act(async () => { send().click() })
  expect(sent[1]?.messageId).toBe(sent[0]?.messageId)
  state.complete()
  await act(async () => { toggle().click() })
  await act(async () => { send().click() })
  expect(sent[2]?.messageId).not.toBe(sent[0]?.messageId)
  await act(async () => { send().click() })
  expect(sent[3]).toEqual({})
})

test('on wears the toolbar pressed tint (no border/underline); the tooltip says what happens, pt and en', async () => {
  let state!: ReturnType<typeof useComposerTask>
  let pt = true
  function Harness() {
    state = useComposerTask()
    return <ComposerTaskButton options={state.options} onChange={state.setOptions} disabled={false} pt={pt} />
  }
  host = document.createElement('div'); document.body.append(host)
  await act(async () => { root = createRoot(host); root.render(<Harness />) })
  const trigger = host.querySelector<HTMLButtonElement>('[data-composer-task-trigger]')!
  expect(trigger.classList.contains('ag-composer-icon')).toBe(true)
  expect(trigger.style.borderStyle).toContain('none')
  expect(host.querySelector('[role="tooltip"]')?.textContent).toBe('Registrar tarefaA próxima mensagem vira tarefa no Agentask.')
  await act(async () => trigger.click())
  expect(trigger.style.color).toBe('var(--anthropic-orange)')
  expect(trigger.style.background).toBe('var(--anthropic-orange-dim)')
  expect(trigger.style.borderBottomStyle).toBe('none') // owner rule: no underline accent
  expect(trigger.style.boxShadow).toBe('')
  expect(host.querySelector('[role="tooltip"]')?.textContent).toContain('o líder define')
  pt = false
  await act(async () => { state.setOptions(null) })
  expect(trigger.style.color).toBe('')
  expect(host.querySelector('[role="tooltip"]')?.textContent).toBe('Register a taskThe next message becomes an Agentask task.')
})

test('disabled while the session cannot take a prompt', async () => {
  function Harness() {
    const state = useComposerTask()
    return <ComposerTaskButton options={state.options} onChange={state.setOptions} disabled pt />
  }
  host = document.createElement('div'); document.body.append(host)
  await act(async () => { root = createRoot(host); root.render(<Harness />) })
  expect(host.querySelector<HTMLButtonElement>('[data-composer-task-trigger]')!.disabled).toBe(true)
})
