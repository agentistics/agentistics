import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'bun:test'
import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { act } from 'react'
import type { Root } from 'react-dom/client'
import type { ControlSession } from '@agentistics/tui/control/session-fleet'
import type { Filters } from '@agentistics/core'

let createRoot: typeof import('react-dom/client').createRoot
let MemoryRouter: typeof import('react-router-dom').MemoryRouter
let SessionsAside: typeof import('./SessionsAside').SessionsAside
let TITLE_ONE_LINE: typeof import('./SessionLine').TITLE_ONE_LINE
let TITLE_ONE_LINE_CLASS: string
let loadSharedPrefs: typeof import('../../lib/sharedPref').loadSharedPrefs
let writePrefs: typeof import('../../lib/sessionsAsidePrefs').writeAsideGroupPrefs
let readPrefs: typeof import('../../lib/sessionsAsidePrefs').readAsideGroupPrefs
let groups: typeof import('../../lib/sessionUserGroups')
let originalFetch: typeof fetch
let originalEventSource: typeof EventSource
let originalAct: boolean | undefined
let svgAnimate: PropertyDescriptor | undefined
const filters = { dateRange: 'all', customStart: '', customEnd: '', projects: [], models: [] } as Filters
const prefs = {
  sessionsAside: { leadersOnly: false, collapsedUserGroups: [], expandedEndedGroups: [] },
  pinnedSessions: ['pin-ended'],
  fellDismissed: [],
  sessionGroups: { groups: [
    { id: 'parent', name: 'Active parent', sessionKeys: ['parent-live', 'parent-ended'] },
    { id: 'active-child', name: 'Active child', parentId: 'parent', sessionKeys: ['child-live'] },
    { id: 'idle-child', name: 'Finished child', parentId: 'parent', sessionKeys: ['child-ended'] },
    { id: 'unknown-child', name: 'Unknown child with a full title that must wrap', parentId: 'parent', sessionKeys: ['child-unknown'] },
    { id: 'empty-child', name: 'Empty child', parentId: 'parent', sessionKeys: [] },
    { id: 'archived', name: 'Archived parent', sessionKeys: ['archived-direct'] },
    { id: 'archived-child', name: 'Archived child', parentId: 'archived', sessionKeys: ['archived-nested'] },
    { id: 'hidden', name: 'Hidden folder', hidden: true, sessionKeys: ['hidden-live'] },
  ] },
}
const row = (id: string, state: ControlSession['state']) => ({
  id, title: `Title ${id}`, harness: 'codex', state, stateLabel: state, cwd: '/p', project: 'p',
  searchFields: { name: `Title ${id}`, folder: '', harness: 'codex', note: '', task: '', prompt: '' },
  actionable: true, attached: false,
}) as ControlSession
const fleet = [row('parent-live', 'working'), row('parent-ended', 'exited'), row('child-live', 'waiting'),
  row('child-ended', 'closed'), row('child-unknown', 'unknown'), row('archived-direct', 'closed'),
  row('archived-nested', 'exited'), row('hidden-live', 'working'), row('loose', 'waiting'), row('pin-ended', 'closed')]

beforeAll(async () => {
  originalFetch = globalThis.fetch
  originalEventSource = globalThis.EventSource
  originalAct = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT
  GlobalRegistrator.register({ width: 1280, height: 900 })
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  globalThis.EventSource = class { close() {} addEventListener() {} removeEventListener() {} } as never
  svgAnimate = Object.getOwnPropertyDescriptor(SVGElement.prototype, 'animate')
  Object.defineProperty(SVGElement.prototype, 'animate', { configurable: true, writable: true, value: undefined })
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method && init.method !== 'GET') return Response.json({ ok: true })
    if (String(input) === '/api/user-prefs') return Response.json(prefs, { headers: { 'X-Prefs-Writable': 'false' } })
    if (String(input) === '/api/session-roles') return Response.json({ roles: {} })
    if (String(input).startsWith('/api/fleet/new')) return Response.json({ harnesses: [], projects: [] })
    return Response.json({ rows: [], sessions: [], options: [] })
  }) as typeof fetch
  createRoot = (await import('react-dom/client')).createRoot
  MemoryRouter = (await import('react-router-dom')).MemoryRouter
  SessionsAside = (await import('./SessionsAside')).SessionsAside
  ;({ TITLE_ONE_LINE, TITLE_ONE_LINE_CLASS } = await import('./SessionLine'))
  loadSharedPrefs = (await import('../../lib/sharedPref')).loadSharedPrefs
  const asidePrefs = await import('../../lib/sessionsAsidePrefs')
  writePrefs = asidePrefs.writeAsideGroupPrefs
  readPrefs = asidePrefs.readAsideGroupPrefs
  groups = await import('../../lib/sessionUserGroups')
})
afterAll(async () => {
  await new Promise(resolve => setTimeout(resolve, 50))
  if (svgAnimate) Object.defineProperty(SVGElement.prototype, 'animate', svgAnimate)
  else delete (SVGElement.prototype as unknown as { animate?: unknown }).animate
  globalThis.fetch = originalFetch
  globalThis.EventSource = originalEventSource
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = originalAct
  await GlobalRegistrator.unregister()
})
let host: HTMLDivElement
let root: Root
beforeEach(async () => {
  await loadSharedPrefs()
  act(() => writePrefs({ leadersOnly: false, foldedPinned: false, foldedGroupsSection: false, collapsedUserGroups: [], expandedEndedGroups: [], tab: 'groups', foldedTeams: [] }))
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})
const render = async (rows = fleet, width = 1280, lang: 'en' | 'pt' = 'en', valueFilters = filters, activeOnly = false, fellCount = 0, sleepingActions = false) => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width })
  window.matchMedia = ((q: string) => ({ matches: q.includes('max-width') && width < 768, addEventListener() {}, removeEventListener() {} })) as never
  const fallen = new Map(Array.from({ length: fellCount }, (_, i) => {
    const session = { id: `fell-${i}`, title: `Fallen ${i}`, fell: true, verbs: [{ action: 'resume', label: 'Reopen', enabled: true }] }
    return [session.id, session] as const
  }))
  if (sleepingActions) fallen.set('pin-ended', { id: 'pin-ended', title: 'Maestro', fell: false, verbs: [{ action: 'resume', label: 'Reabrir', enabled: true }] } as never)
  await act(async () => root.render(<MemoryRouter><SessionsAside rows={rows} lang={lang} filters={valueFilters} activeOnly={activeOnly}
    loading={false} unsupported={false} finishedTasks={[]} hideNew={fellCount === 0} rowsById={fallen}
    {...(fellCount > 0 || sleepingActions ? { act: async () => ({ ok: true, message: '' }) } : {})} /></MemoryRouter>))
}
const folder = (id: string) => host.querySelector<HTMLElement>(`[data-session-folder="${id}"]`)
const ended = (id: string) => host.querySelector<HTMLButtonElement>(`[data-ended-folders="${id}"]`)!
const click = async (button: HTMLElement) => { await act(async () => button.click()) }

for (const width of [1280, 390]) for (const lang of ['en', 'pt'] as const) {
  test(`idle folders collect once at the end of their parent and the list (${lang}, ${width}px)`, async () => {
    document.documentElement.dataset.theme = lang === 'pt' ? 'light' : 'dark'
    await render(fleet, width, lang)
    expect(folder('active-child')).not.toBeNull()
    for (const id of ['idle-child', 'unknown-child', 'empty-child', 'archived', 'archived-child', 'hidden']) expect(folder(id)).toBeNull()
    expect(ended('parent').textContent).toContain(lang === 'pt' ? '3 pastas' : '3 folders')
    expect(ended('parent').textContent).toContain(lang === 'pt' ? '1 sessão' : '1 session')
    expect(ended('parent').getAttribute('aria-expanded')).toBe('false')
    expect(ended('root').textContent).toContain(lang === 'pt' ? '1 pasta' : '1 folder')
    // The ended folders close the tree; only "New folder" follows them.
    expect(host.querySelector('[data-ended-root-folders]')!.nextElementSibling).toBe(host.querySelector('[data-new-folder]'))
    await click(ended('parent'))
    expect(folder('idle-child')).not.toBeNull()
    expect(folder('unknown-child')?.textContent).toContain('Unknown child with a full title that must wrap')
    expect(folder('parent')?.querySelectorAll('[data-ended-folders]')).toHaveLength(1)
    expect(folder('idle-child')?.textContent).toContain('Title child-ended')
    const parent = folder('parent')!
    expect(parent.querySelector('[data-ended-folders]')!.compareDocumentPosition(parent.querySelector('[title="Title parent-live"]')!) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy()
    await click(ended('root'))
    expect(folder('archived')?.contains(folder('archived-child'))).toBe(true)
    expect(folder('archived')?.textContent).toContain('Title archived-direct')
    expect(folder('archived')?.textContent).toContain('Title archived-nested')
    expect(folder('archived')?.querySelector('[data-ended-folders]')).toBeNull()
    expect(folder('archived')?.querySelector('[title="Drag to reorder"], [title="Arrastar para reordenar"]')?.getAttribute('draggable')).toBe('true')
    expect(folder('idle-child')?.querySelector('[draggable="true"]')).not.toBeNull()
    expect(readPrefs().expandedEndedGroups).toContain('parent')
    await act(async () => root.unmount())
    root = createRoot(host)
    await render(fleet, width, lang)
    expect(ended('parent').getAttribute('aria-expanded')).toBe('true')
    expect(ended('root').getAttribute('aria-expanded')).toBe('true')
  })
}

test('new activity restores a child and its root to the original tree and order', async () => {
  await render()
  const resumed = fleet.map(r => r.id === 'child-ended' || r.id === 'archived-nested' ? { ...r, state: 'waiting-approval' as const } : r)
  await render(resumed)
  expect(folder('parent')?.contains(folder('idle-child'))).toBe(true)
  expect(folder('idle-child')?.contains(ended('parent'))).toBe(false)
  expect(ended('parent').textContent).toContain('2 folders')
  expect(folder('archived')?.contains(folder('archived-child'))).toBe(true)
  expect(host.querySelector('[data-ended-root-folders]')).toBeNull()
  expect(Array.from(host.querySelectorAll('[data-session-folder]')).map(el => el.getAttribute('data-session-folder')))
    .toEqual(['parent', 'active-child', 'idle-child', 'archived', 'archived-child'])
  expect(groups.getSessionGroups().groups.map(g => g.id)).toEqual(prefs.sessionGroups.groups.map(g => g.id))
})

test('filters never reclassify live folders; ended results can still be found with search', async () => {
  await render(fleet, 390, 'en', { ...filters, harnesses: ['claude'] })
  expect(folder('parent')).not.toBeNull()
  expect(folder('archived')).toBeNull()
  await render()
  const search = host.querySelector<HTMLInputElement>('input[type="search"], input[placeholder*="Search"]')!
  const setValue = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!
  await act(async () => { setValue.call(search, 'archived-nested'); search.dispatchEvent(new window.Event('input', { bubbles: true })) })
  expect(ended('root').getAttribute('aria-expanded')).toBe('true')
  expect(folder('archived-child')?.textContent).toContain('Title archived-nested')
})

test('an archived folder grip still reorders through the original drag handler', async () => {
  await render()
  await click(ended('root'))
  const grip = folder('archived')!.querySelector('[title="Drag to reorder"]')!
  const data = new window.DataTransfer()
  const event = (type: string) => {
    const e = new window.Event(type, { bubbles: true, cancelable: true })
    Object.defineProperty(e, 'dataTransfer', { value: data })
    return e
  }
  await act(async () => { grip.dispatchEvent(event('dragstart')) })
  await act(async () => { folder('parent')!.firstElementChild!.dispatchEvent(event('drop')) })
  const roots = groups.getSessionGroups().groups.filter(g => !g.parentId).map(g => g.id)
  expect(roots.indexOf('archived')).toBeLessThan(roots.indexOf('parent'))
  expect(groups.getSessionGroups().groups.find(g => g.id === 'archived-child')?.parentId).toBe('archived')
})


test('ended trees remain readable while Active only is on, and their expansion starts collapsed', async () => {
  await render(fleet, 390, 'en', filters, true)
  expect(ended('root').getAttribute('aria-expanded')).toBe('false')
  await click(ended('root'))
  const archived = folder('archived')!
  const heading = archived.querySelector<HTMLButtonElement>('button[aria-expanded]')!
  await click(heading)
  expect(archived.textContent).toContain('Title archived-direct')
  const child = folder('archived-child')!
  await click(child.querySelector<HTMLButtonElement>('button[aria-expanded]')!)
  expect(child.textContent).toContain('Title archived-nested')
})


for (const width of [1280, 390]) for (const lang of ['pt', 'en'] as const) for (const count of [1, 4]) {
  test(`what fell is a discreet line in Ativas and a full section only in Encerradas (${lang}, ${count}, ${width}px)`, async () => {
    act(() => writePrefs({ tab: 'active' }))
    const fallenRows = Array.from({ length: count }, (_, i) => ({ ...row(`fell-${i}`, 'lost'), title: `Fallen ${i}` }))
    await render([...fleet, ...fallenRows], width, lang, filters, false, count)
    // Ativas: no banner, no fallen row — only the quiet foot line.
    expect(host.querySelector('[data-fell-banner]')).toBeNull()
    expect(host.querySelector('[data-tab-body="active"]')!.textContent).not.toContain('Fallen 0')
    const line = host.querySelector<HTMLElement>('[data-fell-line]')!
    expect(line.textContent).toContain(lang === 'pt' ? (count === 1 ? '1 caiu' : `${count} caíram`) : `${count} fell`)
    expect(line.parentElement!.lastElementChild).toBe(line)
    // The tab carries the count.
    const endedTab = host.querySelector<HTMLButtonElement>('[data-segment="ended"]')!
    expect(endedTab.textContent).toContain(String(count))
    await click(Array.from(line.querySelectorAll('button')).find(b => b.textContent === (lang === 'pt' ? 'Ver' : 'See'))!)
    expect(readPrefs().tab).toBe('ended')
    const banner = host.querySelector<HTMLElement>('[data-fell-banner]')!
    const sentence = lang === 'pt' ? (count === 1 ? 'Reabrir 1 sessão que caiu' : `Reabrir ${count} sessões que caíram`)
      : (count === 1 ? 'Reopen 1 session that fell' : `Reopen ${count} sessions that fell`)
    expect(banner.querySelector<HTMLButtonElement>('[data-fell-reopen]')!.title).toBe(sentence)
    const section = host.querySelector<HTMLElement>('[data-ended-section="fell"]')!
    for (let i = 0; i < count; i++) expect(section.textContent).toContain(`Fallen ${i}`)
    // Nothing but a session TITLE truncates — the title is one line with "…" by the owner's decision
    // of 2026-11-26 (SESSAO.ESTADO-ICONE), its full text on hover.
    for (const el of Array.from(host.querySelectorAll<HTMLElement>('[data-tab-body] *:not([data-line-title])'))) expect(el.style.textOverflow).not.toBe('ellipsis')
  })
}

for (const width of [1280, 390]) test(`sleeping and pinned leader names wrap, badges stay intact, and row buttons are siblings (${width}px)`, async () => {
  const { SessionRow } = await import('./SessionsAside')
  const { markReopening, clearReopening } = await import('../../lib/reopeningStore')
  const name = 'Agentistics Side Tasks — revisão de todas as correções'
  const session = { ...row('leader-row', 'closed'), title: `[ LÍDER ] - ${name}`, task: 'Perfis de sessão + modus operandi', model: 'claude-opus-5-5' }
  ;(window as unknown as { happyDOM: { setViewport(v: { width: number; height: number }): void } }).happyDOM.setViewport({ width, height: 900 })
  let opened = 0, pinned = 0, resumed = 0
  try {
    for (const compact of [false, true]) {
      await act(async () => root.render(<SessionRow session={session} compact={compact} selected={false} pinned cardColor="wash" lang="pt"
        onOpen={() => { opened++ }} onPin={() => { pinned++ }} onReopen={() => { resumed++ }}
        reopenVerb={{ action: 'resume', label: 'Reabrir', enabled: true }} />))
      const card = host.querySelector<HTMLElement>('[data-session-row]')!
      const open = card.querySelector<HTMLButtonElement>('[data-session-open]')!
      const pin = card.querySelector<HTMLButtonElement>('[aria-label="Desafixar"]')!
      expect(open.textContent).toContain(name)
      expect(open.textContent).not.toContain('[ LÍDER ]')
      expect(open.querySelector('[data-role-icon="leader"]')).not.toBeNull()
      expect(pin.tagName).toBe('BUTTON')
      expect(pin.parentElement).toBe(open.parentElement)
      expect(card.querySelector('button button, button [role="button"]')).toBeNull()
      for (const el of Array.from(card.querySelectorAll<HTMLElement>('*'))) expect(el.style.textOverflow).not.toBe('ellipsis')
      await click(pin)
      expect(opened).toBe(compact ? 1 : 0)
      await click(open)
      const resume = Array.from(card.querySelectorAll('button')).find(el => el.getAttribute('aria-label') === 'Reabrir')!
      await click(resume)
      await act(async () => markReopening(session.id))
      expect(open.textContent).toContain('Reabrindo…')
      const badge = open.querySelector<HTMLElement>('[data-role-icon="leader"]')!
      expect(badge.style.flexShrink).toBe('0')
      expect(card.style.flexWrap).toBe(compact ? 'nowrap' : 'wrap')
      await act(async () => clearReopening(session.id))
    }
    expect(opened).toBe(2); expect(pinned).toBe(2); expect(resumed).toBe(2)
  } finally { await act(async () => clearReopening(session.id)) }
})

for (const width of [1280, 390]) test(`ended-only groups suppress the false empty message and names wrap at words (${width}px)`, async () => {
  await act(async () => { groups.renameSessionGroup('archived', 'Agentistics Side Tasks') })
  await render(fleet.filter(r => r.id.startsWith('archived-')), width, 'pt')
  expect(host.textContent).not.toContain('Nenhuma sessão nesta máquina ainda.')
  await click(ended('root'))
  const heading = folder('archived')!.querySelector<HTMLButtonElement>('button[aria-expanded]')!
  const name = Array.from(heading.querySelectorAll<HTMLElement>('span')).find(el => el.textContent === 'Agentistics Side Tasks')!
  expect(name.style.overflowWrap).toBe('normal')
  expect(heading.querySelector('[data-folder-count]')).toBeNull()
})

test('action feedback uses the session title, reserves space, and can be dismissed', async () => {
  act(() => writePrefs({ tab: 'active' }))
  const session = { ...row('b4f46fa8d9-session', 'waiting'), title: '[ LÍDER ] - Maestro' }
  await act(async () => root.render(<MemoryRouter><SessionsAside rows={[session]} lang="pt" filters={filters} activeOnly={false}
    loading={false} unsupported={false} finishedTasks={[]} hideNew={false}
    rowsById={new Map([[session.id, { verbs: [{ action: 'kill', label: 'Encerrar', enabled: true }] }]])}
    act={async () => ({ ok: true, message: 'b4f46fa8d9 encerrada.' })} /></MemoryRouter>))
  const card = host.querySelector<HTMLElement>('[data-session-row]')!
  await act(async () => card.dispatchEvent(new window.MouseEvent('contextmenu', { bubbles: true, clientX: 10, clientY: 10 })))
  const kill = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')).find(el => el.textContent === 'Encerrar')!
  await click(kill)
  // A short confirmation is a transient toast at the BOTTOM of the screen (on <body>), with a progress bar.
  const notice = Array.from(document.querySelectorAll<HTMLElement>('[role="status"]')).find(el => el.textContent === 'Maestro encerrada.')!
  expect(notice).toBeDefined()
  const toast = notice.closest<HTMLElement>('[data-action-notice]')!
  expect(toast.classList.contains('ag-action-toast')).toBe(true)
  expect(host.contains(toast)).toBe(false)
  expect(toast.querySelector('[data-notice-progress]')).not.toBeNull()
  expect(notice.textContent).not.toContain('b4f46fa8d9')
  await click(document.querySelector<HTMLElement>('[aria-label="Fechar aviso"]')!)
  expect(notice.isConnected).toBe(false)
}, 10000)

for (const width of [1440, 390]) test(`a pinned session that stopped sleeps in Encerradas, and search narrows it (${width}px)`, async () => {
  act(() => writePrefs({ tab: 'ended' }))
  await render(fleet, width, 'pt', { ...filters, harnesses: ['claude'] }, true)
  const sleeping = () => host.querySelector<HTMLElement>('[data-ended-section="sleeping"]')
  expect(sleeping()?.textContent).toContain('Dormindo')
  expect(sleeping()?.textContent).toContain('Title pin-ended')
  const input = host.querySelector<HTMLInputElement>('input[placeholder]')!
  const nativeSet = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!
  await act(async () => {
    nativeSet.call(input, 'no-such-title')
    input.dispatchEvent(new window.Event('input', { bubbles: true }))
  })
  expect(sleeping()).toBeNull()
})

test('ended folders hide totals even for pinned or not-yet-loaded members', async () => {
  await act(async () => {
    groups.addSessionToGroup('archived', 'pin-ended')
  })
  await render(fleet.filter(r => r.id !== 'archived-direct'), 1440, 'en', filters, true)
  await click(ended('root'))
  const header = folder('archived')!.querySelector('button[aria-expanded]')!
  // Two direct memberships (one deferred, one pinned) plus the nested ended member.
  expect(header.querySelector('[data-folder-count]')).toBeNull()
  expect(folder('parent')?.querySelector('[data-folder-count]')).not.toBeNull()
  expect(folder('archived')!.querySelector('[title="Title pin-ended"]')).toBeNull()
})

for (const sidebar of [288, 220, 390]) test(`ended folders reserve icon space and the top carries no counters line (${sidebar}px)`, async () => {
  await act(async () => groups.renameSessionGroup('archived', 'Agentistics Side Tasks'))
  const rows = fleet.map(r => r.id === 'pin-ended' ? { ...r, title: '[ LÍDER ] - Maestro (superskill)' } : r)
  await render(rows, sidebar === 390 ? 390 : 1440, 'pt', filters, true, 0, true)
  await click(ended('root'))
  expect(folder('archived')!.querySelector('[data-folder-count]')).toBeNull()
  expect(folder('parent')!.querySelector('[data-folder-count]')).not.toBeNull()
  expect(host.querySelector('[aria-label="Resumo das sessões"]')).toBeNull()
  const grip = folder('archived')!.querySelector<HTMLElement>('span[draggable]')!
  expect(grip.parentElement!.style.paddingLeft).toBe('8px')
  expect(grip.querySelector('svg')).not.toBeNull()
})

test('the ⋮ button hands the caller ONE stable ref across re-renders (no update loop on /sessions)', async () => {
  // App measures the filters anchor into state from this ref; an inline ref re-ran it every render
  // and looped ("Maximum update depth exceeded"). Re-render with a fresh caller callback each time.
  const seen: (HTMLButtonElement | null)[] = []
  const draw = async () => {
    await act(async () => root.render(<MemoryRouter><SessionsAside rows={fleet} lang="en" filters={filters} activeOnly={false}
      loading={false} unsupported={false} finishedTasks={[]} hideNew filtersButtonRef={el => { seen.push(el) }} /></MemoryRouter>))
  }
  await draw(); await draw(); await draw()
  expect(seen.filter(Boolean)).toHaveLength(1)
  expect(seen.filter(el => el === null)).toHaveLength(0)
})

for (const width of [1280, 390]) {
  test(`ended falls dismiss without hiding rows, until a new session falls (${width}px)`, async () => {
    act(() => writePrefs({ tab: 'ended' }))
    const fallen = [row('fell-0', 'lost'), row('fell-1', 'lost')]
    await render([...fleet, fallen[0]!], width, 'en', filters, false, 1)
    const block = host.querySelector('[data-ended-section="fell"]')!
    expect(block.querySelector('[data-fell-banner]')).not.toBeNull()
    expect(block.querySelector('[data-fell-banner]')?.textContent).toBe('Reopen')
    expect(block.querySelector('[data-session-line]')?.textContent).toBe('Title fell-0'.concat(block.querySelector('[data-line-time]')?.textContent ?? ''))
    expect(block.querySelector('[data-session-open]')?.getAttribute('title')).toContain('fell')
    await click(host.querySelector<HTMLButtonElement>('[aria-label="Dismiss fallen sessions notice"]')!)
    expect(host.querySelector('[data-fell-banner]')).toBeNull()
    expect(block.querySelectorAll('[data-session-line]').length).toBe(1)
    expect((await import('../../lib/fellDismissal')).readDismissedFell()).toEqual(['fell-0'])
    expect(JSON.parse(localStorage.getItem('agentistics-fell-dismissed-v1')!)).toEqual(['fell-0'])
    await act(async () => root.unmount())
    root = createRoot(host)
    await render([...fleet, fallen[0]!], width, 'en', filters, false, 1)
    expect(host.querySelector('[data-fell-banner]')).toBeNull()
    await render([...fleet, ...fallen], width, 'en', filters, false, 2)
    expect(host.querySelector('[data-fell-banner]')).not.toBeNull()
    expect(host.querySelectorAll('[data-ended-section="fell"] [data-session-line]').length).toBe(2)
  })
}

for (const width of [1280, 390]) test(`external row with missing cwd and conversation offers cleanup at ${width}px`, async () => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width })
  act(() => writePrefs({ tab: 'active' }))
  const session = { ...row('external:claude:missing-conversation', 'unknown'), cwd: '/missing/deleted', actionable: false }
  const { fleetRow } = await import('../../../../server/server/sessions/fleet-row')
  const { controlStrings } = await import('@agentistics/tui/control/i18n')
  const verbs = fleetRow({ ...session, pid: 4242 }, controlStrings('pt')).verbs
  const calls: string[] = []
  await act(async () => root.render(<MemoryRouter><SessionsAside rows={[session]} lang="pt" filters={filters} activeOnly={false}
    loading={false} unsupported={false} finishedTasks={[]} hideNew={false}
    rowsById={new Map([[session.id, { verbs }]])}
    act={async req => { calls.push(req.action); return { ok: true, message: 'ok' } }} /></MemoryRouter>))
  const card = host.querySelector<HTMLElement>('[data-session-row]')!
  const open = async () => act(async () => card.dispatchEvent(new window.MouseEvent('contextmenu', { bubbles: true, clientX: 10, clientY: 10 })))
  await open()
  const items = () => Array.from(document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'))
  expect(items().find(el => el.textContent?.includes('Encerrar'))?.disabled).toBe(false)
  await click(items().find(el => el.textContent === 'Remover da lista')!)
  expect(calls).toEqual([])
  const confirm = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')).find(el => el.textContent === 'Remover da lista')!
  expect(confirm).toBeDefined()
  await click(confirm)
  expect(calls).toEqual(['forget'])
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1280 })
}, 10000)

test('mobile session actions offer end and confirm list removal for an external row', async () => {
  const { SessionActions } = await import('../sessions/SessionActions')
  const { fleetRow } = await import('../../../../server/server/sessions/fleet-row')
  const { controlStrings } = await import('@agentistics/tui/control/i18n')
  const session = { ...row('external:claude:missing', 'unknown'), pid: 4242, cwd: '/deleted', actionable: false }
  const calls: string[] = []
  await act(async () => root.render(<SessionActions inline row={fleetRow(session, controlStrings('pt')) as never} lang="pt"
    act={async req => { calls.push(req.action); return { ok: true, message: 'ok' } }} />))
  const buttons = () => Array.from(document.querySelectorAll<HTMLButtonElement>('button'))
  expect(buttons().find(el => el.textContent === 'Encerrar sessão')?.disabled).toBe(false)
  await click(buttons().find(el => el.textContent === 'Encerrar sessão')!)
  expect(calls).toEqual([])
  await click(buttons().find(el => el.textContent?.trim() === 'Encerrar')!)
  expect(calls).toEqual(['kill'])
  calls.length = 0
  await click(buttons().find(el => el.textContent === 'Remover da lista')!)
  expect(calls).toEqual([])
  const confirm = document.querySelector<HTMLButtonElement>('[role="dialog"] button:last-child')!
  expect(confirm.textContent).toBe('Remover da lista')
  await click(confirm)
  expect(calls).toEqual(['forget'])
})

for (const state of ['closed', 'exited', 'lost'] as const) test(`ended ${state} row menu has Reopen and Remove, never End session`, async () => {
  act(() => writePrefs({ tab: 'ended' }))
  const session = { ...row(`ended-${state}`, state), endedAt: Date.now() - 33 * 86_400_000 }
  const verbs = [
    { action: 'kill', label: 'Encerrar sessão', enabled: true },
    { action: 'resume', label: 'Reabrir', enabled: true },
    { action: 'forget', label: 'Remover da lista', enabled: true },
  ]
  await act(async () => root.render(<MemoryRouter><SessionsAside rows={[session]} lang="pt" filters={filters} activeOnly={false}
    loading={false} unsupported={false} finishedTasks={[]} hideNew
    rowsById={new Map([[session.id, { verbs }]])} /></MemoryRouter>))
  // The old row is in Ended, outside the recent recovery group.
  expect(host.querySelector('[data-fell-banner]')).toBeNull()
  await click(host.querySelector<HTMLElement>('[data-ended-toggle="older"]')!)
  const line = host.querySelector<HTMLElement>('[data-session-line]')!
  await act(async () => line.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 100, clientY: 100 })))
  const labels = Array.from(document.querySelectorAll('[role="menuitem"]')).map(el => el.textContent)
  expect(labels).toContain('Reabrir')
  expect(labels).toContain('Remover da lista')
  expect(labels).not.toContain('Encerrar sessão')
})

for (const lang of ['en', 'pt'] as const) {
  test(`the "new group" button opens an anchored popover under itself, not a centred modal (${lang})`, async () => {
    await render(fleet, 1280, lang)
    const button = host.querySelector<HTMLElement>('[data-new-folder]')!
    expect(button.textContent).toBe(lang === 'pt' ? 'Novo grupo' : 'New group')
    expect(button.textContent).not.toMatch(/pasta|folder/i)
    await click(button)
    const pop = host.ownerDocument.querySelector<HTMLElement>('[data-new-group-popover]')
    expect(pop).not.toBeNull()
    expect(pop!.getAttribute('aria-label')).toBe(lang === 'pt' ? 'Novo grupo' : 'New group')
    // Anchored: the form is positioned itself and the scrim does not dim the page.
    expect(pop!.style.display).not.toBe('flex')
    expect(pop!.querySelector<HTMLElement>('form')!.style.position).toBe('fixed')
    expect(pop!.querySelector<HTMLElement>('div')!.style.background).toBe('transparent')
  })
}

for (const width of [1280, 390]) for (const lang of ['en', 'pt'] as const) {
  test(`engine sections share the Sessions sub-navigation and preserve their mounted element (${lang}, ${width}px)`, async () => {
    await render([], width, lang)
    const state = await import('../../lib/engineSurfaceHost')
    const { EngineSurfaceHost, EngineSurfaceNaySlot } = await import('../EngineSurfaceHost')
    state.resetEngineSurfaceHostForTests()
    const surface = { id: 'section-demo', placement: 'nay-sessions' as const, label: { pt: 'Interface extra', en: 'Extra interface' }, module: '/api/engine/x/section.js' }
    let mounts = 0, unmounts = 0, element: HTMLElement | undefined
    const load = async () => ({ mount(el: HTMLElement, ctx: { keepAlive(on: boolean): void }) { mounts++; element = el; el.textContent = 'section content'; ctx.keepAlive(true) }, unmount() { unmounts++ } })
    const draw = async (enabled: boolean) => act(async () => root.render(<MemoryRouter>
      <SessionsAside rows={[]} lang={lang} filters={filters} activeOnly={false} loading={false} unsupported={false} finishedTasks={[]} hideNew
        extraTabs={enabled ? [{ id: 'engine:section-demo', label: surface.label[lang], onSelect: () => state.openEngineSurface(surface, { sessionId: null, lang }), content: <EngineSurfaceNaySlot surfaceId={surface.id} /> }] : []} />
      <EngineSurfaceHost load={load} />
    </MemoryRouter>))
    await draw(true)
    const section = host.querySelector<HTMLElement>('[data-segment="engine:section-demo"]')!
    expect(section.textContent).toBe(surface.label[lang])
    const strip = section.closest('[role="tablist"]')!
    expect(strip.querySelector('[data-segment="active"]')).not.toBeNull()
    expect(strip.querySelector('[data-segment="groups"]')).not.toBeNull()
    expect(strip.querySelector('[data-segment="ended"]')).not.toBeNull()
    expect(strip.classList.contains('ag-aside-tabs')).toBe(true)
    await click(section)
    const stable = element!
    expect(host.querySelector('[data-engine-nay-sessions]')?.contains(stable)).toBe(true)
    expect(section.getAttribute('aria-selected')).toBe('true')
    await click(host.querySelector<HTMLElement>('[data-segment="groups"]')!)
    expect(stable.closest('[data-engine-parked]')).not.toBeNull()
    await click(section)
    expect(element).toBe(stable)
    expect(mounts).toBe(1)
    expect(unmounts).toBe(0)
    await draw(false)
    expect(host.querySelector('[data-segment="engine:section-demo"]')).toBeNull()
    expect(host.querySelector('[data-engine-nay-sessions]')).toBeNull()
    await act(async () => { state.resetEngineSurfaceHostForTests() })
  })
}

// ENCERRADAS.COLAPSAR — the headings of the Encerradas tab fold like every other group.
// "Finished today" is the reader's local calendar day, so the fixture may not say "one hour ago":
// between 00:00 and 01:00 that is yesterday and the row would (correctly) land in "older".
// Midway between local midnight and now is always today, at any hour the suite runs.
const endedTodayAt = () => {
  const midnight = new Date().setHours(0, 0, 0, 0)
  return midnight + Math.floor((Date.now() - midnight) / 2)
}
const endedFleet = () => [
  { ...row('slept', 'closed'), endedAt: endedTodayAt() },
  { ...row('pin-ended', 'closed'), endedAt: Date.now() - 7_200_000 },
  { ...row('old-one', 'closed'), endedAt: Date.now() - 33 * 86_400_000 },
  { ...row('old-two', 'exited'), endedAt: Date.now() - 40 * 86_400_000 },
]
const endedHead = (id: string) => host.querySelector<HTMLButtonElement>(`[data-ended-toggle="${id}"]`)
const endedLines = (section: string) => host.querySelectorAll(`[data-ended-section="${section}"] [data-session-line]`).length

for (const width of [1280, 390]) test(`Encerradas headings fold, show a count when folded, and remember it (${width}px)`, async () => {
  act(() => writePrefs({ tab: 'ended', foldedEndedSections: ['older'] }))
  await render(endedFleet(), width, 'pt')
  // Default: sleeping + today expanded, "Antes de hoje" folded with its count.
  const older = endedHead('older')!
  expect(older.getAttribute('aria-expanded')).toBe('false')
  expect(older.querySelector('[data-ended-count]')?.textContent).toBe('2')
  expect(endedHead('sleeping')!.getAttribute('aria-expanded')).toBe('true')
  expect(endedHead('today')!.getAttribute('aria-expanded')).toBe('true')
  expect(endedHead('today')!.querySelector('[data-ended-count]')).toBeNull()
  expect(endedLines('finished')).toBe(1)
  await click(older)
  expect(older.getAttribute('aria-expanded')).toBe('true')
  expect(endedLines('finished')).toBe(3)
  expect(readPrefs().foldedEndedSections).toEqual([])
  // Fold "today" too: its rows go, its count appears, and the choice is stored.
  await click(endedHead('today')!)
  expect(endedHead('today')!.getAttribute('aria-expanded')).toBe('false')
  expect(endedHead('today')!.querySelector('[data-ended-count]')?.textContent).toBe('1')
  expect(endedLines('finished')).toBe(2)
  expect(readPrefs().foldedEndedSections).toEqual(['today'])
  // A reload (fresh mount) reads the stored state, not the default.
  await act(async () => root.unmount())
  root = createRoot(host)
  await render(endedFleet(), width, 'pt')
  expect(endedHead('older')!.getAttribute('aria-expanded')).toBe('true')
  expect(endedHead('today')!.getAttribute('aria-expanded')).toBe('false')
  // The heading is a real <button>: keyboard activation is the browser's click.
  expect(endedHead('sleeping')!.tagName).toBe('BUTTON')
  expect(endedHead('sleeping')!.getAttribute('type')).toBe('button')
})

// SESSAO.ESTADO-ICONE (owner 2026-11-26) — a long title is ONE line ending in "…", never split mid-word.
for (const width of [1280, 390]) test(`a long session title is one line with "…" and its full text on hover (${width}px)`, async () => {
  act(() => writePrefs({ tab: 'active', foldedTeams: [] }))
  const long = 'MODO.AUTONOMO-SIMPLES · só liga/desliga + agenda igual à de uso (Sonnet high) e mais um pedaço grande de texto'
  await render([{ ...row('long-one', 'working'), title: long }], width, 'pt')
  const title = host.querySelector<HTMLElement>('[data-line-title]')!
  expect(title).not.toBeNull()
  expect(title.classList.contains(TITLE_ONE_LINE_CLASS)).toBe(true)
  expect(TITLE_ONE_LINE).toMatchObject({ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' })
  expect(title.style.whiteSpace).toBe('nowrap')
  expect(title.style.textOverflow).toBe('ellipsis')
  // The whole title stays reachable (hover) and copyable.
  expect(title.closest('[data-session-open]')!.getAttribute('title')).toBe(long)
  expect(title.textContent).toBe(long)
})
