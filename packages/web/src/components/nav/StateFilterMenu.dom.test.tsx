/**
 * SESSOES.FILTRO-STATUS — the ⋮ menu's "Status" option list is rendered FROM the state mapping
 * (`STATE_FILTER_KINDS`, the row icon's words and glyph), and picking an option keeps the menu open
 * (multi-select) while "Todos" clears.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test'
import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { act, createElement } from 'react'

let createRoot: typeof import('react-dom/client').createRoot
let menuMod: typeof import('../sessions/SessionRowMenu')
let sfm: typeof import('../../lib/stateFilterMenu')
let ls: typeof import('../../lib/lineStatus')

beforeAll(async () => {
  GlobalRegistrator.register()
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  createRoot = (await import('react-dom/client')).createRoot
  menuMod = await import('../sessions/SessionRowMenu')
  sfm = await import('../../lib/stateFilterMenu')
  ls = await import('../../lib/lineStatus')
})
afterAll(async () => { await GlobalRegistrator.unregister() })
const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const c of cleanups.splice(0)) await c()
  document.body.innerHTML = ''
})

async function mount(entries: import('../../lib/rowMenu').MenuEntry[]) {
  const picked: string[] = []
  let closed = 0
  const host = document.createElement('div'); document.body.appendChild(host)
  const root = createRoot(host)
  cleanups.push(async () => { await act(async () => { root.unmount() }); host.remove() })
  await act(async () => {
    root.render(createElement(menuMod.SessionRowMenu, { x: 40, y: 40, entries, onPick: (a: string) => { picked.push(a) }, onClose: () => { closed++ } }))
  })
  const item = (label: string, within?: Element | null) => Array.from((within ?? document).querySelectorAll('[role="menuitem"]'))
    .find(b => b.querySelector('[data-menu-title]')?.textContent === label) as HTMLButtonElement
  return { picked, closed: () => closed, item, sub: () => document.querySelector('[data-submenu]') }
}
const click = (el: Element) => act(async () => { (el as HTMLElement).click() })

describe('the Status option list', () => {
  test('pure: one option per kind of the mapping, in its words, after "Todos"', () => {
    const e = sfm.stateFilterMenuEntry([], new Map([['writing', 3]]), true)
    expect(e.children!.map(c => c.label)).toEqual(['Todos', ...ls.STATE_FILTER_KINDS.map(k => `${ls.lineStatusWord(k, true)} (${k === 'writing' ? 3 : 0})`)])
    expect(e.children!.slice(1).map(c => c.statusKind)).toEqual([...ls.STATE_FILTER_KINDS])
    expect(e.children![0]!.checked).toBe(true)
    expect(e.children![1]!.label).toBe('trabalhando (3)')
    expect(e.hint).toBe('Todos')
    const on = sfm.stateFilterMenuEntry(['you', 'cmd'], new Map(), false)
    expect(on.hint).toBe('2')
    expect(on.children!.filter(c => c.checked).map(c => c.statusKind)).toEqual(['cmd', 'you'])
    expect(sfm.stateKindOfAction('ov:state:you')).toBe('you')
    expect(sfm.stateKindOfAction(sfm.STATE_ALL_ACTION)).toBeNull()
    expect(sfm.stateKindOfAction('ov:state:junk')).toBeNull()
  })

  test('DOM: the submenu draws each option with the row icon glyph, and a pick keeps it open', async () => {
    const m = await mount([sfm.stateFilterMenuEntry(['writing'], new Map(), true)])
    await click(m.item('Status'))
    const sub = m.sub()
    expect(sub).not.toBeNull()
    const labels = Array.from(sub!.querySelectorAll('[data-menu-title]')).map(n => n.textContent)
    expect(labels).toEqual(['Todos', ...ls.STATE_FILTER_KINDS.map(k => `${ls.lineStatusWord(k, true)} (0)`)])
    // The same glyph the row icon draws: an svg in the icon slot of every state option.
    for (const k of ls.STATE_FILTER_KINDS) {
      expect(m.item(`${ls.lineStatusWord(k, true)} (0)`, sub).querySelector('svg')).not.toBeNull()
    }
    await click(m.item('esperando você (0)', sub))
    expect(m.picked).toEqual(['ov:state:you'])
    expect(m.closed()).toBe(0)
    expect(m.sub()).not.toBeNull()
  })
})
