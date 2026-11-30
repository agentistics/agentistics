import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test'
import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { act } from 'react'
import type { Root } from 'react-dom/client'
import type { PackCard } from '../../lib/agentiskills'

let createRoot: typeof import('react-dom/client').createRoot
let M: typeof import('./Agentiskills')
let root: Root | undefined
let host: HTMLDivElement
let previousAct: unknown
beforeAll(async () => {
  GlobalRegistrator.register()
  window.matchMedia = (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as never
  previousAct = (globalThis as any).IS_REACT_ACT_ENVIRONMENT
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  createRoot = (await import('react-dom/client')).createRoot
  M = await import('./Agentiskills')
})
afterEach(async () => { await act(async () => { root?.unmount() }); root = undefined; host?.remove(); document.body.innerHTML = '' })
afterAll(async () => { (globalThis as any).IS_REACT_ACT_ENVIRONMENT = previousAct; await GlobalRegistrator.unregister() })

const card = (id: string, title: string): PackCard => ({
  id, title, oneLiner: `${title} one line`, canDo: ['Does a', 'Does b'],
  proofs: [{ label: 'Real site', kind: 'site', url: 'https://agentistics.com.br', thumb: '' }, { label: 'Soon', kind: 'video', url: '', thumb: '' }],
  stages: ['Briefing', 'Build', 'Preview'], status: 'ready',
})
const PACKS = [card('site-builder', 'Sites 3D e animados'), card('video-local', 'Vídeo de produto')]

async function mount(node: React.ReactNode) {
  host = document.createElement('div'); document.body.append(host)
  await act(async () => { root = createRoot(host); root.render(node) })
}
const key = (el: Element, k: string) => el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }))

test('community build: the icon is disabled and says it comes with the official agentistics', async () => {
  let opened = 0
  await mount(<M.AgentiskillsButton lang="pt" count={0} state="community" onOpen={() => opened++} />)
  const b = host.querySelector<HTMLButtonElement>('[data-agentiskills-button]')!
  expect(b.disabled).toBe(true)
  expect(b.title).toBe('Disponível no agentistics oficial')
  b.click()
  expect(opened).toBe(0)
})

test('official build: the icon opens; its count badge shows the chips', async () => {
  let opened = 0
  await mount(<M.AgentiskillsButton lang="pt" count={2} state="ready" onOpen={() => opened++} />)
  const b = host.querySelector<HTMLButtonElement>('[data-agentiskills-button]')!
  expect(b.disabled).toBe(false)
  expect(b.getAttribute('aria-label')).toBe('Agentiskills')
  expect(b.textContent).toContain('2')
  await act(async () => { b.click() })
  expect(opened).toBe(1)
})

test('picker: cards, space toggles, Adicionar (n) returns the ids; Esc cancels', async () => {
  let got = null as string[] | null
  let cancelled = 0
  await mount(<M.AgentiskillsModal lang="pt" state="ready" packs={PACKS} chosen={[]} onCancel={() => cancelled++} onConfirm={ids => { got = ids }} />)
  const dialog = document.querySelector('[data-agentiskills-modal]')!
  expect(dialog.getAttribute('role')).toBe('dialog')
  expect(dialog.textContent).toContain('Agentiskills')
  expect(dialog.textContent).toContain('Exclusivo agentistics')
  expect(dialog.textContent).toContain('Feito com ela')
  const cards = Array.from(document.querySelectorAll<HTMLElement>('[data-pack-card]'))
  expect(cards.map(c => c.dataset.packCard)).toEqual(['site-builder', 'video-local'])
  const ok = document.querySelector<HTMLButtonElement>('[data-agentiskills-ok]')!
  expect(ok.disabled).toBe(true)
  expect(ok.textContent).toBe('Adicionar')
  await act(async () => { key(cards[0]!, ' ') })
  await act(async () => { cards[1]!.click() })
  expect(cards[0]!.getAttribute('aria-checked')).toBe('true')
  expect(ok.textContent).toBe('Adicionar (2)')
  expect(document.querySelector('.ags-foot .sum')!.textContent).toBe('2 selecionadas')
  await act(async () => { ok.click() })
  expect(got).toEqual(['site-builder', 'video-local'])
  await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })) })
  expect(cancelled).toBe(1)
})

test('picker traps focus: Tab/Shift+Tab cycle inside, Esc closes and focus returns to the logo button', async () => {
  const { useState } = await import('react')
  function Host() {
    const [open, setOpen] = useState(false)
    return (
      <>
        <button type="button" data-behind>page behind</button>
        <M.AgentiskillsButton lang="pt" count={0} state="ready" onOpen={() => setOpen(true)} />
        {open && <M.AgentiskillsModal lang="pt" state="ready" packs={PACKS} chosen={[]} onCancel={() => setOpen(false)} onConfirm={() => setOpen(false)} />}
      </>
    )
  }
  await mount(<Host />)
  const logo = host.querySelector<HTMLButtonElement>('[data-agentiskills-button]')!
  logo.focus()
  await act(async () => { logo.click() })
  await act(async () => { await new Promise(r => setTimeout(r, 90)) })
  const dialog = document.querySelector<HTMLElement>('[data-agentiskills-modal]')!
  const cards = Array.from(document.querySelectorAll<HTMLElement>('[data-pack-card]'))
  const close = document.querySelector<HTMLElement>('.ags-close')!
  const ok = document.querySelector<HTMLButtonElement>('[data-agentiskills-ok]')!
  expect(ok.disabled).toBe(true)
  const lastEnabled = Array.from(dialog.querySelectorAll<HTMLButtonElement>('.ags-foot button')).filter(b => !b.disabled).pop()!
  const tab = (shift = false) => {
    const ev = new KeyboardEvent('keydown', { key: 'Tab', shiftKey: shift, bubbles: true, cancelable: true })
    ;(document.activeElement ?? document.body).dispatchEvent(ev)
    return ev.defaultPrevented
  }
  // the dialog's first stop is the close button (it comes before the grid in DOM order)
  close.focus()
  expect(tab(true)).toBe(true)
  expect(document.activeElement).toBe(lastEnabled)
  expect(tab()).toBe(true)
  expect(document.activeElement).toBe(close)
  // in the middle, Tab is the browser's own move (not intercepted)
  cards[0]!.focus()
  expect(tab()).toBe(false)
  // focus that escaped to the page behind is pulled back in
  host.querySelector<HTMLButtonElement>('[data-behind]')!.focus()
  expect(tab()).toBe(true)
  expect(dialog.contains(document.activeElement)).toBe(true)
  await act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
  expect(document.querySelector('[data-agentiskills-modal]')).toBeNull()
  expect(document.activeElement).toBe(logo)
})

test('a proof without a link is shown as soon, never as a dead link', async () => {
  await mount(<M.AgentiskillsModal lang="pt" state="ready" packs={PACKS} chosen={[]} onCancel={() => {}} onConfirm={() => {}} />)
  const links = Array.from(document.querySelectorAll<HTMLAnchorElement>('a.ags-proof'))
  expect(links.every(a => a.href.startsWith('https://') && a.target === '_blank' && a.rel.includes('noopener'))).toBe(true)
  expect(document.querySelectorAll('.ags-proof.soon').length).toBe(2)
})

test('empty / offline catalog: a sentence, Adicionar off, never a block', async () => {
  await mount(<M.AgentiskillsModal lang="pt" state="offline" packs={[]} chosen={[]} onCancel={() => {}} onConfirm={() => {}} />)
  expect(document.querySelector('.ags-note')!.textContent).toContain('Você pode escrever normalmente')
  expect(document.querySelector<HTMLButtonElement>('[data-agentiskills-ok]')!.disabled).toBe(true)
})

test('chips: logo + title + x; x removes; click opens the card popover; read-only has no x', async () => {
  const removed: string[] = []
  await mount(<M.AgentiskillChips ids={['site-builder', 'video-local']} packs={PACKS} lang="pt" onRemove={id => removed.push(id)} />)
  const chips = Array.from(host.querySelectorAll<HTMLElement>('[data-agentiskill-chip]'))
  expect(chips.map(c => c.textContent)).toEqual(['Sites 3D e animados', 'Vídeo de produto'])
  expect(chips[0]!.querySelector('img')).not.toBeNull()
  await act(async () => { chips[0]!.click() })
  expect(document.querySelector('[data-agentiskills-popover]')!.textContent).toContain('Sites 3D e animados one line')
  await act(async () => { chips[1]!.querySelector<HTMLButtonElement>('[data-chip-x]')!.click() })
  expect(removed).toEqual(['video-local'])
  await act(async () => { root!.render(<M.AgentiskillChips ids={['site-builder']} packs={PACKS} lang="pt" readOnly />) })
  expect(host.querySelector('[data-chip-x]')).toBeNull()
  expect(host.querySelector('[data-agentiskill-chips]')!.getAttribute('data-agentiskill-chips')).toBe('sent')
})

test('suggestion card: Usar / Agora não answer, Ver detalhes opens the card', async () => {
  const answers: boolean[] = []
  const s = { packId: 'site-builder', reason: 'Você aprova o visual antes.', at: '2026-11-28T12:00:00Z', card: PACKS[0]! }
  await mount(<M.PackSuggestionCard suggestion={s} lang="pt" onAnswer={a => answers.push(a)} />)
  const btn = (t: string) => Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(b => b.textContent === t)!
  expect(host.textContent).toContain('Agentiskill sugerida')
  expect(host.textContent).toContain('Você aprova o visual antes.')
  await act(async () => { btn('Ver detalhes').click() })
  expect(document.querySelector('[data-agentiskills-popover]')).not.toBeNull()
  await act(async () => { btn('Usar').click() })
  expect(answers).toEqual([true])
  expect(host.textContent).toContain('Usando ✓')
  expect(host.querySelector('.acts')).toBeNull()
})

test('a suggestion already declined reads as such, with no buttons', async () => {
  await mount(<M.PackSuggestionCard suggestion={{ packId: 'x1', reason: 'r', at: '', card: null, answer: 'declined' }} lang="pt" onAnswer={() => {}} />)
  expect(host.textContent).toContain('Ok, sigo sem')
  expect(host.querySelectorAll('button').length).toBe(0)
})

test('running pill: title · em execução · stage (n/m), then a calm check', async () => {
  const a = { packId: 'site-builder', title: 'Sites 3D e animados', by: 'user' as const, stage: 'Build', index: 2, of: 3, done: false }
  await mount(<M.PackRunPill active={a} card={PACKS[0]} lang="pt" />)
  expect(host.textContent).toContain('Sites 3D e animados · em execução · Build (2/3)')
  expect(host.textContent).toContain('escolhida por você')
  expect(host.querySelector('.ags-ring')).not.toBeNull()
  await act(async () => { root!.render(<M.PackRunPill active={{ ...a, stage: 'Preview', index: 3, done: true }} card={PACKS[0]} lang="pt" />) })
  expect(host.textContent).toContain('concluída · Preview ✓')
  expect(host.querySelector('.ags-ring')).toBeNull()
})

test('running pill with no stage reported (owner 29/11): "em execução · há N min", no dashes, no "começando"', async () => {
  const since = new Date(Date.now() - 7 * 60_000 - 5_000).toISOString()
  await mount(<M.PackRunPill active={{ packId: 'site-builder', title: 'Sites 3D e animados', by: 'leader', of: 3, done: false, since }} card={PACKS[0]} lang="pt" />)
  expect(host.textContent).toContain('Sites 3D e animados · em execução · há 7 min')
  expect(host.textContent).not.toContain('começando')
  expect(host.querySelector('.ags-dots')).toBeNull()
  await act(async () => { root!.render(<M.PackRunPill active={{ packId: 'site-builder', title: 'Sites 3D e animados', by: 'leader', of: 3, done: false }} card={PACKS[0]} lang="pt" />) })
  expect(host.querySelector('.txt')!.textContent).toBe('Sites 3D e animados · em execução')
})

test('badge names the running pack', async () => {
  await mount(<M.PackBadge packs={[{ packId: 'site-builder', title: 'Sites 3D e animados', done: false }]} lang="pt" />)
  expect(host.querySelector('[data-pack-badge]')!.getAttribute('aria-label')).toBe('Rodando: Sites 3D e animados')
})
