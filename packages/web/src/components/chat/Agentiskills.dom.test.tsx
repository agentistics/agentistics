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

test('running pill: title · em execução · stage (n/m), then leaves the chat on completion', async () => {
  const a = { packId: 'site-builder', title: 'Sites 3D e animados', by: 'user' as const, stage: 'Build', index: 2, of: 3, done: false }
  await mount(<M.PackRunPill active={a} card={PACKS[0]} lang="pt" liveState="writing" />)
  expect(host.textContent).toContain('Sites 3D e animados · em execução · Build (2/3)')
  expect(host.textContent).toContain('escolhida por você')
  expect(host.querySelector('.ags-ring')).not.toBeNull()
  await act(async () => { root!.render(<M.PackRunPill active={{ ...a, stage: 'Preview', index: 3, done: true }} card={PACKS[0]} lang="pt" liveState="writing" />) })
  expect(host.textContent).toBe('')
  expect(host.querySelector('[data-pack-running]')).toBeNull()
  expect(host.querySelector('.ags-ring')).toBeNull()
})

test('running pill with no stage reported (owner 29/11): "em execução · há N min", no dashes, no "começando"', async () => {
  const since = new Date(Date.now() - 7 * 60_000 - 5_000).toISOString()
  await mount(<M.PackRunPill active={{ packId: 'site-builder', title: 'Sites 3D e animados', by: 'leader', of: 3, done: false, since }} card={PACKS[0]} lang="pt" liveState="cmd" />)
  expect(host.textContent).toContain('Sites 3D e animados · em execução · há 7 min')
  expect(host.textContent).not.toContain('começando')
  expect(host.querySelector('.ags-dots')).toBeNull()
  await act(async () => { root!.render(<M.PackRunPill active={{ packId: 'site-builder', title: 'Sites 3D e animados', by: 'leader', of: 3, done: false }} card={PACKS[0]} lang="pt" liveState="cmd" />) })
  expect(host.querySelector('.txt')!.textContent).toBe('Sites 3D e animados · em execução')
})

test('badge names the running pack', async () => {
  await mount(<M.PackBadge packs={[{ packId: 'site-builder', title: 'Sites 3D e animados', done: false }]} lang="pt" />)
  expect(host.querySelector('[data-pack-badge]')!.getAttribute('aria-label')).toBe('Rodando: Sites 3D e animados')
})

const active3d = { packId: 'character-3d', title: 'Personagens e objetos 3D', by: 'user' as const, stage: 'Referência', index: 1, of: 7, done: false }

test('pack follows running → waiting for the person → running without losing its stage', async () => {
  await mount(<M.PackRunPill active={active3d} lang="pt" liveState="writing" />)
  const button = () => host.querySelector('.ags-run')!
  expect(button().textContent).toContain('em execução · Referência (1/7)')
  expect(button().querySelector('.ags-ring')).not.toBeNull()
  await act(async () => { root!.render(<M.PackRunPill active={active3d} lang="pt" liveState="you" />) })
  expect(button().textContent).toContain('esperando você · Referência (1/7)')
  expect(button().classList.contains('waiting')).toBe(true)
  expect(button().querySelector('.ags-ring')).toBeNull()
  expect(button().querySelectorAll('.ags-dots i').length).toBe(7)
  expect(button().querySelectorAll('.ags-dots .cur').length).toBe(1)
  await act(async () => { root!.render(<M.PackRunPill active={active3d} lang="pt" liveState="cmd" />) })
  expect(button().textContent).toContain('em execução · Referência (1/7)')
  expect(button().classList.contains('waiting')).toBe(false)
  expect(button().querySelector('.ags-ring')).not.toBeNull()
})

for (const liveState of ['you', 'approval', 'idle', 'notice', 'ended', 'fell'] as const) {
  test(`pack is static in ${liveState}, with the session's words in pt and en`, async () => {
    const words = { you: ['esperando você', 'waiting for you'], approval: ['esperando você', 'waiting for you'], idle: ['esperando você', 'waiting for you'], notice: ['leu um aviso', 'read a notice'], ended: ['encerrada', 'ended'], fell: ['caiu', 'fell'] }
    await mount(<M.PackRunPill active={active3d} lang="pt" liveState={liveState} />)
    expect(host.textContent).toContain(`${words[liveState][0]} · Referência (1/7)`)
    expect(host.querySelector('.ags-ring')).toBeNull()
    expect(host.querySelector('.ags-run.waiting')).not.toBeNull()
    await act(async () => { root!.render(<M.PackRunPill active={active3d} lang="en" liveState={liveState} />) })
    expect(host.textContent).toContain(words[liveState][1]!)
    await act(async () => { root!.render(<M.PackRunPill active={{ ...active3d, done: true }} lang="pt" liveState={liveState} />) })
    expect(host.textContent).toBe('')
    expect(host.querySelector('[data-pack-running]')).toBeNull()
  })
}

for (const liveState of ['writing', 'cmd', 'task', 'queue', 'workers'] as const) {
  test(`pack animates while session is ${liveState}`, async () => {
    await mount(<M.PackRunPill active={active3d} lang="pt" liveState={liveState} />)
    expect(host.textContent).toContain('em execução · Referência (1/7)')
    expect(host.querySelector('.ags-ring')).not.toBeNull()
    expect(host.querySelector('.ags-run.waiting')).toBeNull()
  })
}

test('waiting without a reported stage does not show elapsed running time', async () => {
  await mount(<M.PackRunPill active={{ ...active3d, stage: undefined, index: undefined, since: '2026-11-30T10:00:00Z' }} lang="pt" liveState="you" />)
  expect(host.querySelector('.txt')!.textContent).toBe('Personagens e objetos 3D · esperando você')
  expect(host.querySelector('.ags-dots')).toBeNull()
})

test('running → done → new run: delivery stays in the timeline, no completed pill follows later work, including reload', async () => {
  const { ChatBubble } = await import('../sessions/ChatBubble')
  const { parseSessionPacks } = await import('../../lib/agentiskills')
  // The existing transcript already records delivery. Do not add a second completion row or
  // relocate it whenever a new assistant turn arrives (the original pinned-pill regression).
  const delivery = { role: 'assistant' as const, text: 'Personagens e objetos 3D: entrega concluída.', at: '2026-11-30T21:00:00Z' }
  const later = { role: 'assistant' as const, text: 'Agora vou verificar o outro trabalho.', at: '2026-11-30T21:05:00Z' }
  const render = (active: typeof active3d[], completed: boolean) => {
    const data = parseSessionPacks(JSON.parse(JSON.stringify({ active })))
    return <>
      <section data-timeline>
        {completed && <div data-delivery><ChatBubble turn={delivery} lang="pt" harness="codex" /></div>}
        <div data-later><ChatBubble turn={later} lang="pt" harness="codex" /></div>
      </section>
      <footer>{data.active.map(a => <M.PackRunPill key={a.packId} active={a} lang="pt" liveState="writing" />)}</footer>
    </>
  }
  await mount(render([active3d], false))
  expect(host.querySelector('footer [data-pack-running]')).not.toBeNull()
  const done = { ...active3d, stage: 'Entrega', index: 7, done: true }
  await act(async () => { root!.render(render([done], true)) })
  const assertFinished = () => {
    expect(host.querySelector('footer')!.textContent).toBe('')
    expect(host.querySelector('[data-pack-running]')).toBeNull()
    expect(host.querySelectorAll('[data-delivery]').length).toBe(1)
    expect(host.querySelector('[data-timeline]')!.textContent).toContain('entrega concluída')
    expect(host.querySelector('[data-delivery]')!.nextElementSibling).toBe(host.querySelector('[data-later]'))
  }
  assertFinished()
  await act(async () => { root!.unmount(); root = createRoot(host); root.render(render([done], true)) })
  assertFinished()
  // Restarting this pack and starting a different pack both restore the live pill from data.
  for (const packId of ['character-3d', 'video-local']) {
    await act(async () => { root!.render(render([done, { ...active3d, packId, done: false }].filter((a, i) => i !== 0 || packId !== done.packId), true)) })
    expect(host.querySelectorAll('footer [data-pack-running]').length).toBe(1)
    expect(host.querySelector('footer [data-pack-running]')!.getAttribute('data-pack-running')).toBe(packId)
    expect(host.querySelector('footer .ags-ring')).not.toBeNull()
    expect(host.querySelectorAll('[data-delivery]').length).toBe(1)
  }
})
