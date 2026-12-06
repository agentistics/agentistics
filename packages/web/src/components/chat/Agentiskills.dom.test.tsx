import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test'
import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { act } from 'react'
import type { Root } from 'react-dom/client'
import type { PackCard } from '../../lib/agentiskills'
import { AGENTISKILLS_PRODUCT_NAME } from '../../lib/agentiskills'

let createRoot: typeof import('react-dom/client').createRoot
let M: typeof import('./Agentiskills')
let root: Root | undefined
let host: HTMLDivElement
let previousAct: unknown
let reducedMotion = false
let intersectionVisible = true
let phone = false
beforeAll(async () => {
  GlobalRegistrator.register()
  window.matchMedia = ((query: string) => ({
    matches: (query.includes('prefers-reduced-motion') && reducedMotion) || (query.includes('max-width: 580px') && phone),
    addEventListener() {},
    removeEventListener() {},
  })) as never
  Object.assign(window, {
    IntersectionObserver: class {
      constructor(private readonly callback: IntersectionObserverCallback) {}
      observe(target: Element) { this.callback([{ target, isIntersecting: intersectionVisible } as IntersectionObserverEntry], this as never) }
      disconnect() {}
      unobserve() {}
      takeRecords() { return [] }
    },
  })
  previousAct = (globalThis as any).IS_REACT_ACT_ENVIRONMENT
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  createRoot = (await import('react-dom/client')).createRoot
  M = await import('./Agentiskills')
})
afterEach(async () => {
  phone = false
  reducedMotion = false
  intersectionVisible = true
  await act(async () => { root?.unmount() })
  root = undefined
  host?.remove()
  document.body.innerHTML = ''
})
afterAll(async () => { (globalThis as any).IS_REACT_ACT_ENVIRONMENT = previousAct; await GlobalRegistrator.unregister() })

const card = (id: string, title: string): PackCard => ({
  id, title, oneLiner: `${title} one line`, category: id === 'video-local' ? 'video' : id === 'character-3d' ? '3d' : 'site', canDo: ['Does a', 'Does b'],
  proofs: [{ label: 'Real site', kind: id === 'character-3d' ? 'image' : 'site', url: 'https://agentistics.com.br', thumb: '' }, { label: 'Soon', kind: 'video', url: '', thumb: '' }],
  stages: ['Briefing', 'Build', 'Preview'], status: 'ready',
})
const UNCOVERED_3D: PackCard = { ...card('other-3d', 'Personagens 3D'), category: '3d' }
const PACKS = [card('site-builder', 'Sites 3D e animados'), card('video-local', 'Vídeo de produto')]
const FILTER_PACKS = [
  card('site-builder', 'Interface para café'),
  card('video-local', 'Vídeo de produto'),
  card('character-3d', 'Personagens 3D'),
]

async function mount(node: React.ReactNode) {
  host = document.createElement('div'); document.body.append(host)
  await act(async () => { root = createRoot(host); root.render(node) })
}
const key = (el: Element, k: string) => el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }))
function typeIn(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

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
  expect(b.getAttribute('aria-label')).toBe(AGENTISKILLS_PRODUCT_NAME.pt)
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
  expect(dialog.textContent).toContain(AGENTISKILLS_PRODUCT_NAME.pt)
  expect(dialog.querySelector('.ags-body-label')!.textContent).toBe('Escolha as habilidades para esta conversa2 disponíveis')
  expect(dialog.textContent).toContain('Exclusivo agentistics')
  expect(dialog.querySelectorAll('a.ags-proof')).toHaveLength(2)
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

test('picker filters by dynamic category and reactive accent-insensitive search', async () => {
  await mount(<M.AgentiskillsModal lang="pt" state="ready" packs={FILTER_PACKS} chosen={[]} onCancel={() => {}} onConfirm={() => {}} />)
  const search = document.querySelector<HTMLInputElement>('input[aria-label="Buscar habilidades"]')!
  expect(document.querySelectorAll('[data-pack-card]')).toHaveLength(3)
  const video = Array.from(document.querySelectorAll<HTMLButtonElement>('.ags-category')).find(b => b.textContent === 'Vídeo')!
  await act(async () => { video.click() })
  expect(document.querySelectorAll('[data-pack-card]')).toHaveLength(1)
  expect(document.querySelector('[data-pack-card]')!.getAttribute('data-pack-card')).toBe('video-local')
  const all = Array.from(document.querySelectorAll<HTMLButtonElement>('.ags-category')).find(b => b.textContent === 'Todas')!
  await act(async () => { all.click() })
  await act(async () => {
    typeIn(search, 'cafe')
    await new Promise(resolve => setTimeout(resolve, 150))
  })
  expect(document.querySelectorAll('[data-pack-card]')).toHaveLength(1)
  expect(document.querySelector('[data-pack-card]')!.getAttribute('data-pack-card')).toBe('site-builder')
})

test('picker explains an empty filtered result and offers an accessible reset', async () => {
  await mount(<M.AgentiskillsModal lang="en" state="ready" packs={FILTER_PACKS} chosen={[]} onCancel={() => {}} onConfirm={() => {}} />)
  const search = document.querySelector<HTMLInputElement>('input[aria-label="Search skills"]')!
  await act(async () => {
    typeIn(search, 'no such skill')
    await new Promise(resolve => setTimeout(resolve, 150))
  })
  expect(!!document.querySelector('[data-pack-card]')).toBe(false)
  expect(document.querySelector('[role="status"]')!.textContent).toContain('No skills match')
  await act(async () => { document.querySelector<HTMLButtonElement>('.ags-clear')!.click() })
  expect(document.querySelectorAll('[data-pack-card]')).toHaveLength(3)
})

test('the 3D preview is still when motion is reduced or its card is outside the viewport', async () => {
  reducedMotion = true
  await mount(<M.AgentiskillsModal lang="pt" state="ready" packs={[UNCOVERED_3D]} chosen={[]} onCancel={() => {}} onConfirm={() => {}} />)
  const preview = document.querySelector<HTMLElement>('[data-3d-preview]')!
  expect(preview.dataset.previewMotion).toBe('paused')
  await act(async () => { root!.unmount(); root = createRoot(host); reducedMotion = false; intersectionVisible = false; root.render(<M.AgentiskillsModal lang="pt" state="ready" packs={[UNCOVERED_3D]} chosen={[]} onCancel={() => {}} onConfirm={() => {}} />) })
  expect(document.querySelector<HTMLElement>('[data-3d-preview]')!.dataset.previewMotion).toBe('paused')
})

test('the count line says available, then the result count (singular for one) once narrowed', async () => {
  await mount(<M.AgentiskillsModal lang="pt" state="ready" packs={FILTER_PACKS} chosen={[]} onCancel={() => {}} onConfirm={() => {}} />)
  const count = () => Array.from(document.querySelectorAll('.ags-count')).map(e => e.textContent)
  expect(count()).toEqual(['3 disponíveis'])
  const video = Array.from(document.querySelectorAll<HTMLButtonElement>('.ags-category')).find(b => b.textContent === 'Vídeo')!
  await act(async () => { video.click() })
  expect(count()).toEqual(['1 habilidade'])
})

test('Esc with text in the search clears it first; the second Esc closes', async () => {
  let cancelled = 0
  await mount(<M.AgentiskillsModal lang="pt" state="ready" packs={FILTER_PACKS} chosen={[]} onCancel={() => cancelled++} onConfirm={() => {}} />)
  const search = document.querySelector<HTMLInputElement>('input.ags-search')!
  await act(async () => { typeIn(search, 'video'); await new Promise(r => setTimeout(r, 150)) })
  expect(document.querySelectorAll('[data-pack-card]')).toHaveLength(1)
  await act(async () => { search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })
  expect(cancelled).toBe(0)
  expect(search.value).toBe('')
  expect(document.querySelectorAll('[data-pack-card]')).toHaveLength(3)
  await act(async () => { search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })
  expect(cancelled).toBe(1)
})

test('the 3D preview pauses while the tab is hidden and resumes when it is back', async () => {
  let state: DocumentVisibilityState = 'visible'
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state })
  try {
    await mount(<M.AgentiskillsModal lang="pt" state="ready" packs={[UNCOVERED_3D]} chosen={[]} onCancel={() => {}} onConfirm={() => {}} />)
    const motion = () => document.querySelector<HTMLElement>('[data-3d-preview]')!.dataset.previewMotion
    expect(motion()).toBe('running')
    await act(async () => { state = 'hidden'; document.dispatchEvent(new Event('visibilitychange')) })
    expect(motion()).toBe('paused')
    await act(async () => { state = 'visible'; document.dispatchEvent(new Event('visibilitychange')) })
    expect(motion()).toBe('running')
  } finally { delete (document as { visibilityState?: unknown }).visibilityState }
})

// A pack with no embedded cover keeps the r2-a CSS art; a real (remote) thumb never goes into the picker.
test('a pack without a cover keeps the r2-a art (site window, video frame, cube in orbit), never a real thumb', async () => {
  const withThumb = (c: PackCard): PackCard => ({ ...c, proofs: c.proofs.map(p => ({ ...p, thumb: 'https://agentistics.com.br/og.png' })) })
  const video: PackCard = { ...card('other-video', 'Vídeo'), category: 'video', proofs: [{ label: 'Soon', kind: 'video', url: '', thumb: '' }] }
  const packs = [withThumb(card('other-site', 'Site')), video, UNCOVERED_3D]
  await mount(<M.AgentiskillsModal lang="pt" state="ready" packs={packs} chosen={[]} onCancel={() => {}} onConfirm={() => {}} />)
  const [site, vid, cube] = Array.from(document.querySelectorAll<HTMLElement>('[data-pack-card]'))
  expect(site!.querySelector('.ags-site-copy')!.textContent).toContain('Ideias que\nganham forma')
  expect(site!.querySelector('.ags-site-sphere')).not.toBeNull()
  expect(site!.querySelector('.ags-site-orbit')).not.toBeNull()
  expect(site!.querySelector<HTMLElement>('.ags-art')!.getAttribute('style')).toBeNull()
  for (const sel of ['.ags-video-frame', '.ags-video-sphere', '.ags-timeline']) expect(vid!.querySelector(sel)).not.toBeNull()
  expect(cube!.querySelector('.ags-orbit')).not.toBeNull()
  expect(cube!.querySelector('.ags-3d-cube')).not.toBeNull()
  expect(Array.from(document.querySelectorAll('.ags-tag')).map(t => t.textContent)).toEqual(['Site', 'Vídeo', '3D'])
  expect(document.querySelector('.ags-tag svg')).toBeNull()
  expect(document.querySelector('[data-pack-cover]')).toBeNull()
})

test('a covered pack shows its real cover (image or muted loop video), with tag and check on top', async () => {
  const withThumb = (c: PackCard): PackCard => ({ ...c, proofs: c.proofs.map(p => ({ ...p, thumb: 'https://agentistics.com.br/og.png' })) })
  await mount(<M.AgentiskillsModal lang="pt" state="ready" packs={[withThumb(card('site-builder', 'Site')), card('video-local', 'Vídeo'), card('character-3d', 'Personagens 3D')]} chosen={[]} onCancel={() => {}} onConfirm={() => {}} />)
  const [site, vid, d3] = Array.from(document.querySelectorAll<HTMLElement>('[data-pack-card]'))
  const siteImg = site!.querySelector<HTMLImageElement>('img[data-pack-cover="site-builder"]')!
  expect(siteImg.getAttribute('src')).toContain('site-builder-picker-cover.webp')
  const source = site!.querySelector('picture source')!
  expect(source.getAttribute('srcset')).toContain('site-builder-picker-cover-mobile.webp')
  expect(source.getAttribute('media')).toBe('(max-width: 580px)')
  const video = vid!.querySelector<HTMLVideoElement>('video[data-pack-cover="video-local"]')!
  expect(video.getAttribute('src')).toContain('video-local-picker-cover.mp4')
  expect(video.getAttribute('poster')).toContain('video-local-picker-cover.webp')
  expect(video.muted).toBe(true)
  for (const attr of ['autoplay', 'loop', 'playsinline']) expect(video.hasAttribute(attr)).toBe(true)
  expect(d3!.querySelector('img[data-pack-cover="character-3d"]')!.getAttribute('src')).toContain('character-3d-picker-cover.webp')
  expect(d3!.querySelector('[data-3d-preview]')).toBeNull()
  expect(document.querySelector('.ags-site-frame, .ags-video-frame, .ags-orbit')).toBeNull()
  expect(document.body.innerHTML).not.toContain('og.png')
  for (const c of [site!, vid!, d3!]) {
    const media = c.querySelector('.ags-media')!
    expect(media.querySelector('.ags-tag')).not.toBeNull()
    expect(media.querySelector('.ags-check')).not.toBeNull()
  }
})

test('reduced motion: the video cover is only its poster', async () => {
  reducedMotion = true
  await mount(<M.AgentiskillsModal lang="pt" state="ready" packs={[card('video-local', 'Vídeo')]} chosen={[]} onCancel={() => {}} onConfirm={() => {}} />)
  expect(document.querySelector('video')).toBeNull()
  expect(document.querySelector('img[data-pack-cover="video-local"]')!.getAttribute('src')).toContain('video-local-picker-cover.webp')
})

test('on the phone the video cover is only its poster (a static picture, like the board)', async () => {
  phone = true
  await mount(<M.AgentiskillsModal lang="pt" state="ready" packs={[card('video-local', 'Vídeo')]} chosen={[]} onCancel={() => {}} onConfirm={() => {}} />)
  expect(document.querySelector('video')).toBeNull()
  expect(document.querySelector('img[data-pack-cover="video-local"]')!.getAttribute('src')).toContain('video-local-picker-cover.webp')
})

test('without a published category the pack id says what it is: tag and filter chips', async () => {
  const bare = (id: string): PackCard => ({ ...card(id, id), category: '', proofs: [{ label: 'x', kind: 'site', url: '', thumb: '' }] })
  await mount(<M.AgentiskillsModal lang="pt" state="ready" packs={[bare('character-3d'), bare('video-local'), bare('site-builder')]} chosen={[]} onCancel={() => {}} onConfirm={() => {}} />)
  expect(Array.from(document.querySelectorAll('.ags-tag')).map(t => t.textContent)).toEqual(['3D', 'Vídeo', 'Site'])
  expect(Array.from(document.querySelectorAll('.ags-category')).map(t => t.textContent)).toEqual(['Todas', 'Modelagem 3D', 'Vídeo', 'Interface'])
})

test('the phone crop: video at 76%, 3D at 16% (the card is ~104px wide there)', async () => {
  const css = await Bun.file(new URL('./agentiskills.css', import.meta.url)).text()
  const phone = css.slice(css.indexOf('@media (max-width: 580px)'), css.indexOf('@media (max-width: 768px)'))
  expect(phone).toContain('[data-pack-cover="video-local"] { object-position: 76% 50%; }')
  expect(phone).toContain('[data-pack-cover="character-3d"] { object-position: 16% 50%; }')
})

test('the popover is outside the grid scope and keeps the real thumb', async () => {
  const packs = [{ ...PACKS[0]!, proofs: [{ label: 'Real site', kind: 'site' as const, url: 'https://agentistics.com.br', thumb: 'https://agentistics.com.br/og.png' }] }]
  await mount(<M.AgentiskillChips ids={['site-builder']} packs={packs} lang="pt" />)
  await act(async () => { host.querySelector<HTMLElement>('[data-agentiskill-chip]')!.click() })
  const popover = document.querySelector('[data-agentiskills-popover]')!
  expect(popover.querySelector('.ags-grid')).toBeNull()
  expect(popover.querySelector('.ags-art')!.getAttribute('style')).toContain('og.png')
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
  expect(host.textContent).toContain('Habilidade sugerida')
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
