/**
 * A RUNNING tool group in a real DOM (happy-dom): the click toggles it, and the choice survives
 * live updates and the end of the run.
 */
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'bun:test'
import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { act, createElement } from 'react'
import type { Root } from 'react-dom/client'
import type { ActivityGroup } from '../../lib/toolActivity'

let createRoot: typeof import('react-dom/client').createRoot
let ToolActivity: typeof import('./ToolActivity').ToolActivity
let stepsOfTurn: typeof import('../../lib/toolActivity').stepsOfTurn
let originalActEnvironment: boolean | undefined

beforeAll(async () => {
  originalActEnvironment = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT
  GlobalRegistrator.register({ width: 1200, height: 800 })
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  window.matchMedia = (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as never
  createRoot = (await import('react-dom/client')).createRoot
  ToolActivity = (await import('./ToolActivity')).ToolActivity
  stepsOfTurn = (await import('../../lib/toolActivity')).stepsOfTurn
})
afterAll(async () => {
  await new Promise(resolve => setTimeout(resolve, 50))
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = originalActEnvironment
  await GlobalRegistrator.unregister()
})

let host: HTMLDivElement
let root: Root
beforeEach(() => { host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host) })
afterEach(() => { act(() => root.unmount()); host.remove() })

const group = (n: number, running: boolean): ActivityGroup => {
  const steps = []
  for (let i = 0; i < n; i++) {
    const [s] = stepsOfTurn({ role: 'assistant', text: '', tools: [{ name: 'Bash', ref: `r${i}` }] })
    s!.status = running && i === n - 1 ? 'running' : 'done'
    steps.push(s!)
  }
  return { key: 'g', steps, running }
}
const show = (g: ActivityGroup) => act(() => { root.render(createElement(ToolActivity, { group: g, lang: 'en', variant: 'live', now: 0 })) })
const toggle = () => host.querySelector('button[aria-expanded]') as HTMLButtonElement
const stepRows = () => host.querySelectorAll('button.ag-act-row').length
const click = () => act(() => { toggle().click() })

test('a running group opens on click and COLLAPSES on the next one, instead of falling back to the tail', () => {
  show(group(2, true))
  expect(toggle().getAttribute('aria-expanded')).toBe('false')
  expect(stepRows()).toBe(0) // closed running = ONE live line, no tail of steps
  expect(host.querySelector('[data-live-line]')).toBeTruthy()
  click()
  expect(toggle().getAttribute('aria-expanded')).toBe('true')
  expect(stepRows()).toBe(2)
  expect(host.querySelectorAll('[data-run-kind]').length).toBe(1) // two consecutive commands = one run
  click()
  expect(toggle().getAttribute('aria-expanded')).toBe('false')
  expect(stepRows()).toBe(0) // genuinely collapsed — no tail card
})

test('the choice persists across live updates and after the run finishes', () => {
  show(group(2, true))
  click(); click() // collapsed by the reader
  show(group(3, true)) // a live update
  expect(toggle().getAttribute('aria-expanded')).toBe('false')
  expect(stepRows()).toBe(0)
  click() // opened by the reader
  show(group(4, true))
  expect(stepRows()).toBe(4)
  show(group(4, false)) // the run ends
  expect(toggle().getAttribute('aria-expanded')).toBe('true')
  expect(stepRows()).toBe(4)
})

// Item 35 (OPENCODE.TRAVA-FORM MED-1): a command shows what it PRINTED — collapsed by default, opened on demand.
test('a step that carries output offers it collapsed, and opens it on click', () => {
  const steps = stepsOfTurn({ role: 'assistant', text: '', pending: true, tools: [{ name: 'bash', canonical: 'execute', detail: 'echo hi; ls /nope', ref: 'c1', output: 'hi\nls: /nope: No such file' }] })
  act(() => { root.render(createElement(ToolActivity, { group: { key: 'o', steps, running: true }, lang: 'pt', variant: 'live', now: 0, defaultOpen: true })) })
  const outToggle = () => Array.from(host.querySelectorAll('button')).find(b => (b.getAttribute('aria-label') ?? '').includes('saída'))!
  expect(outToggle()).toBeTruthy()
  expect(outToggle().getAttribute('aria-expanded')).toBe('false')
  expect(host.querySelector('[data-testid="tool-output"]')).toBeNull()
  act(() => { outToggle().click() })
  expect(host.querySelector('[data-testid="tool-output"]')!.textContent).toBe('hi\nls: /nope: No such file')
  act(() => { outToggle().click() })
  expect(host.querySelector('[data-testid="tool-output"]')).toBeNull()
  // a step with no output draws no toggle
  const bare = stepsOfTurn({ role: 'assistant', text: '', tools: [{ name: 'bash', ref: 'c2' }] })
  act(() => { root.render(createElement(ToolActivity, { group: { key: 'b', steps: bare, running: false }, lang: 'pt', variant: 'live', now: 0, defaultOpen: true })) })
  expect(outToggle()).toBeUndefined()
})

test('opened, steps are grouped into consecutive runs by kind and a kind that returns opens a NEW run', () => {
  const t = (name: string, at: string) => stepsOfTurn({ role: 'assistant', text: '', at, tools: [{ name, ref: name + at }] })[0]!
  const steps = [t('Read', '2026-12-23T10:00:00Z'), t('Bash', '2026-12-23T10:00:02Z'), t('Read', '2026-12-23T10:00:05Z'), t('mcp__agentistics__agentistics_browser_click', '2026-12-23T10:00:06Z')]
  act(() => { root.render(createElement(ToolActivity, { group: { key: 'r', steps, running: false, startedAt: '2026-12-23T10:00:00Z', endedAt: '2026-12-23T10:00:10Z' }, lang: 'pt', variant: 'live', now: 0, defaultOpen: true })) })
  const runs = Array.from(host.querySelectorAll('[data-run-kind]')).map(e => e.getAttribute('data-run-kind'))
  expect(runs).toEqual(['read', 'run', 'read', 'mcp'])
  expect(Array.from(host.querySelectorAll('[data-run-label]')).map(e => e.textContent)).toEqual(['Leitura', 'Comando', 'Leitura', 'Navegador'])
  expect(host.querySelectorAll('[data-duration-bar]').length).toBe(4)
})

test('a failed step shows its error in red under the row', () => {
  const steps = stepsOfTurn({ role: 'assistant', text: '', tools: [{ name: 'Bash', failed: true, ref: 'x', output: 'TypeError: boom\nat x' }] })
  act(() => { root.render(createElement(ToolActivity, { group: { key: 'e', steps, running: false }, lang: 'en', variant: 'live', now: 0, defaultOpen: true })) })
  expect(host.querySelector('[data-step-error]')!.textContent).toBe('TypeError: boom')
})

test('a worker step opens its arguments and answer in place', () => {
  const steps = stepsOfTurn({ role: 'assistant', text: '', tools: [{ name: 'Agent', detail: 'prompt: confira', output: 'ok sem rolagem' }] })
  act(() => { root.render(createElement(ToolActivity, { group: { key: 'w', steps, running: false }, lang: 'pt', variant: 'live', now: 0, defaultOpen: true })) })
  expect(host.querySelector('[data-testid="step-args"]')).toBeNull()
  act(() => { (Array.from(host.querySelectorAll('button')).find(b => (b.getAttribute('aria-label') ?? '').includes('detalhes')) as HTMLButtonElement).click() })
  expect(host.querySelector('[data-testid="step-args"]')!.textContent).toBe('prompt: confira')
  expect(host.querySelector('[data-testid="tool-output"]')!.textContent).toBe('ok sem rolagem')
})

test('the closed summary is the line alone: no coloured strip under it, in any variant, open or closed', () => {
  const t = (name: string, at: string) => stepsOfTurn({ role: 'assistant', text: '', at, tools: [{ name }] })[0]!
  const steps = [t('Read', '2026-12-23T10:00:00Z'), t('Bash', '2026-12-23T10:00:02Z'), t('mcp__agentistics__agentistics_browser_click', '2026-12-23T10:00:06Z')]
  for (const variant of ['divider', 'inline', 'live'] as const) {
    for (const defaultOpen of [false, true]) {
      act(() => { root.render(createElement(ToolActivity, { key: `${variant}${defaultOpen}`, group: { key: 's', steps, running: false, startedAt: '2026-12-23T10:00:00Z', endedAt: '2026-12-23T10:00:10Z' }, lang: 'pt', variant, defaultOpen, now: 0 })) })
      expect(host.querySelector('[data-activity-strip], [data-strip-seg]')).toBeNull()
      expect(toggle().querySelector('[title]')).not.toBeNull() // the summary text sits directly in the toggle
      expect(toggle().style.flexDirection).toBe('')
    }
  }
})

test('no step text is cut with an ellipsis: summary and objects wrap to two lines, and the row has its pass count and MCP chevron', () => {
  const long = 'bun test packages/web/src/components/sessions/LoginButton.dom.test.tsx --timeout 20000'
  const steps = [
    ...stepsOfTurn({ role: 'assistant', text: '', at: '2026-12-23T10:00:00Z', tools: [{ name: 'Bash', detail: long, ref: 'r1', output: ' 2 pass\n 0 fail' }] }),
    ...stepsOfTurn({ role: 'assistant', text: '', at: '2026-12-23T10:00:03Z', tools: [{ name: 'mcp__agentistics__agentistics_task_comment', ref: 'r2', output: 'ok' }] }),
  ]
  act(() => { root.render(createElement(ToolActivity, { group: { key: 'n', steps, running: false, startedAt: '2026-12-23T10:00:00Z', endedAt: '2026-12-23T10:00:05Z' }, lang: 'pt', variant: 'live', now: 0, defaultOpen: true })) })
  expect(host.innerHTML).not.toContain('text-overflow')
  expect(host.textContent).toContain(long)
  expect(host.textContent).toContain('2 passaram')
  expect(host.textContent).toContain('Comentou na tarefa')
  expect(host.textContent).toContain('›')
  expect(host.textContent).toContain('agentistics · task_comment')
})

// r3 (re-QA R-1/R-2): the edit line wears the "Live ↗" chip and its "+12 −3"; every openable step shows its ↗ AT REST.
const editGroup = (output?: string): ActivityGroup => {
  const steps = stepsOfTurn({ role: 'assistant', text: '', tools: [
    { name: 'Edit', canonical: 'edit', detail: 'src/LoginButton.tsx', ref: 'e1', ...(output ? { output } : {}) },
    { name: 'Bash', canonical: 'execute', detail: 'ls', ref: 'c1' },
  ] })
  return { key: 'g', steps: steps.map(s => ({ ...s, status: 'done' as const })), running: false }
}
const openIt = (g: ActivityGroup) => { show(g); click() }

test('the edit line carries the "Live ↗" chip and the green/red counts when the diff is known', () => {
  openIt(editGroup('@@ -1,3 +1,4 @@\n-old\n+new\n+newer'))
  expect(host.querySelector('[data-live-chip]')?.textContent).toContain('Live')
  const counts = host.querySelector('[data-diff-counts]')
  expect(counts?.textContent).toBe('+2 −1')
})

test('at 390 the edit line shows no counts (desktop detail, as in the prototype), only the file name', () => {
  const width = window.innerWidth
  Object.defineProperty(window, 'innerWidth', { value: 390, configurable: true })
  try {
    openIt(editGroup('@@ -1,3 +1,4 @@\n-old\n+new\n+newer'))
    expect(host.querySelector('[data-diff-counts]')).toBeNull()
    expect(host.textContent).toContain('LoginButton.tsx')
  } finally {
    Object.defineProperty(window, 'innerWidth', { value: width, configurable: true })
  }
})

test('no known diff: just the file name — no counts element, never "+0 −0"', () => {
  openIt(editGroup())
  expect(host.querySelector('[data-diff-counts]')).toBeNull()
  expect(host.querySelector('[data-live-chip]')).toBeTruthy() // the chip does not depend on the counts
})

test('the ↗ of an openable step is visible WITHOUT hover (never opacity 0 at rest)', () => {
  openIt(editGroup())
  expect(host.querySelectorAll('[data-act-go]').length).toBe(1) // the command row; the edit row wears the chip
  const css = require('node:fs').readFileSync(require('node:path').join(import.meta.dir, '../../index.css'), 'utf8') as string
  const rest = /\.ag-act-row \.ag-act-go\s*\{([^}]*)\}/.exec(css)![1]!
  const opacity = Number(/opacity:\s*([\d.]+)/.exec(rest)![1])
  expect(opacity).toBeGreaterThan(0.4)
})
