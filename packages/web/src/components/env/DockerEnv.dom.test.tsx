/** DOCKER.AMBIENTES S5 — offer card, chip, dialogs, clean note, notices and Settings, over a fake `/api/env`. */
import React, { act } from 'react'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { GlobalRegistrator } from '@happy-dom/global-registrator'
import type { Root } from 'react-dom/client'
import type { CleanupView, EnvStatusView } from '../../lib/dockerEnv'

let createRoot: typeof import('react-dom/client').createRoot
let E: typeof import('./DockerEnv'), T: typeof import('./EnvToast'), L: typeof import('../../lib/dockerEnv')
let Toasts: typeof import('../NotificationToasts').NotificationToasts, Strip: typeof import('../OfflineStrip').OfflineStrip
let Settings: typeof import('../../pages/settings/EnvironmentSettings').default
let router: typeof import('react-router-dom')
const originalFetch = globalThis.fetch, originalEventSource = globalThis.EventSource
beforeAll(async () => {
  GlobalRegistrator.register({ width: 1280, height: 860 })
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  globalThis.EventSource = class { addEventListener() {} removeEventListener() {} close() {} } as never
  createRoot = (await import('react-dom/client')).createRoot
  L = await import('../../lib/dockerEnv'); E = await import('./DockerEnv'); T = await import('./EnvToast')
  Toasts = (await import('../NotificationToasts')).NotificationToasts; Strip = (await import('../OfflineStrip')).OfflineStrip
  L.setEnvNotifier((await import('../../lib/notifications')).pushLocalNotification)
  router = await import('react-router-dom'); Settings = (await import('../../pages/settings/EnvironmentSettings')).default
})
afterAll(async () => { globalThis.fetch = originalFetch; globalThis.EventSource = originalEventSource; await GlobalRegistrator.unregister() })

let host: HTMLDivElement, root: Root, status: EnvStatusView, posts: { url: string; body: any }[], cleanups: CleanupView[], refuse: string
const base = (): EnvStatusView => ({
  flag: true, docker: { present: true, running: true, version: '27.3', kind: 'native', apiVersion: '1.54' }, platform: { os: 'wsl2', docker: 'available' },
  decision: { backend: 'namespace', reason: 'suggest-docker', line: '', suggest: 'use-docker', docker: false } as EnvStatusView['decision'],
  choice: { source: 'none' }, prefs: {}, image: { ok: true, key: 'bun' }, offeredFor: 'k1', alreadyOffered: false,
  projects: [{ key: '/home/me/app', name: 'app' }], session: { id: 's1', environment: 'none', project: { key: '/home/me/app', name: 'app' } },
})
const done: CleanupView = {
  id: 'c1', target: { kind: 'session', id: 's1', label: 'docker-s5' }, startedAt: '2026-12-29T14:32:00Z', state: 'done', refusals: [], progress: 100, freedBytes: 1024 ** 3, line: '',
  snapshot: { path: '/home/me/.agentistics/docker/snapshots/s1', files: 1, bytes: 1, verified: true }, steps: [{ id: 'containers', state: 'done', count: 3 }, { id: 'worktree', state: 'skipped' }],
}
beforeEach(() => {
  status = base(); posts = []; cleanups = []; refuse = ''
  localStorage.clear(); sessionStorage.clear(); L.__resetEnvForTest()
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (init?.method === 'POST') { posts.push({ url, body: JSON.parse(String(init.body)) }); return url === '/api/env/use' ? Response.json(refuse ? { ok: false, error: refuse } : { ok: true }) : Response.json([{ ...JSON.parse(String(init.body)), id: crypto.randomUUID(), ts: Date.now(), read: false }]) }
    if (url.startsWith('/api/env/status')) { const { session, ...machine } = status; return Response.json(url.includes('session=') ? { ...machine, session } : machine) }
    if (url.startsWith('/api/env/cleanups')) return Response.json({ ok: true, cleanups })
    return Response.json([])
  }) as typeof fetch
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
})
afterEach(async () => { await act(async () => root.unmount()); host.remove() })
const settle = () => act(async () => { await new Promise(r => setTimeout(r, 15)) })
const show = async (el: React.ReactNode) => { await act(async () => root.render(el)); await settle() }
const button = (label: string) => Array.from(document.querySelectorAll('button')).find(b => b.textContent?.trim().startsWith(label))
const press = async (label: string) => { const b = button(label); if (!b) throw new Error(`no button "${label}"`); await act(async () => b.click()); await settle() }
/** A boolean, never the element: a failing `expect(element)` prints the whole DOM and takes gigabytes. */
const shown = (selector: string) => document.querySelector(selector) !== null
const uses = () => posts.filter(p => p.url === '/api/env/use').map(p => p.body)
const notices = () => posts.filter(p => p.url !== '/api/env/use').map(p => p.body.code)
const all = (id?: string) => <><E.DockerOfferCard lang="pt" /><E.DockerChip id={id ?? 's1'} lang="pt" /><E.DockerCleanNote id={id ?? 's1'} lang="pt" /><E.DockerDialogHost lang="pt" /></>

describe('the offer', () => {
  test('found: a card and ONE notice; choosing "all" writes it', async () => {
    await show(all())
    expect(document.querySelector('[data-testid="docker-offer"]')!.textContent).toContain('Docker encontrado nesta máquina')
    expect(shown('[data-testid="session-env-chip"]')).toBe(false)
    expect(notices()).toEqual(['env.docker_found'])
    await press('Usar Docker')
    expect(document.querySelectorAll('[role="radio"]')).toHaveLength(1) // the machine only: no session was named
    const save = Array.from(document.querySelectorAll('[role="dialog"] button')).find(b => b.textContent === 'Usar Docker') as HTMLButtonElement
    status = { ...status, prefs: { all: 'docker' }, choice: { backend: 'docker', source: 'all' }, decision: { ...status.decision, docker: true } }
    await act(async () => save.click()); await settle()
    expect(uses()).toEqual([{ backend: 'docker', scope: 'all' }])
    expect(shown('[role="dialog"]')).toBe(false)
    expect(shown('[data-testid="docker-offer"]')).toBe(false)
    expect(document.querySelector('[data-testid="session-env-chip"]')!.textContent).toBe('Docker')
  })
  test('with a session open the dialog offers it and its project, the session first', async () => {
    await show(<><E.DockerOfferCard lang="pt" session="s1" /><E.DockerDialogHost lang="pt" /></>)
    await press('Usar Docker')
    const radios = Array.from(document.querySelectorAll('[role="radio"]'))
    expect(radios.map(r => r.textContent!.split('·')[0]!.trim().slice(0, 12))).toEqual(['Só esta sess', 'Este projeto', 'Todas as ses'])
    expect(radios[0]!.getAttribute('aria-checked')).toBe('true')
  })
  test('the same Docker is announced once per browser', async () => {
    localStorage.setItem('agentistics-docker-found', 'k1')
    await show(all())
    expect(notices()).toEqual([])
  })
  test('a phone on the open session has no list: the notice still comes, from the app', async () => {
    await show(<E.DockerDialogHost lang="pt" />)
    expect(notices()).toEqual(['env.docker_found'])
  })
  test('declining is written for the machine and says how to change it; × only hides', async () => {
    localStorage.setItem('agentistics-docker-found', 'k1')
    await show(all())
    await act(async () => (document.querySelector('[aria-label="Dispensar"]') as HTMLButtonElement).click())
    expect([shown('[data-testid="docker-offer"]'), uses().length]).toEqual([false, 0])
    L.__resetEnvForTest(); sessionStorage.clear()
    await show(<div key="again">{all()}</div>)
    await press('Agora não')
    expect(uses()).toEqual([{ backend: 'namespace', scope: 'all' }])
    expect(notices()).toEqual(['env.docker_declined'])
  })
  test('on Settings → Environment the page is the offer: no notice, and it still comes elsewhere', async () => {
    await show(<E.DockerDialogHost lang="pt" pathname="/settings/environment" />)
    expect(notices()).toEqual([])
    await show(<E.DockerDialogHost lang="pt" pathname="/sessions/s1" />)
    expect(notices()).toEqual(['env.docker_found'])
  })
  test('the "Docker found" toast leaves when the dialog opens', async () => {
    const found = () => shown('[data-testid="notification-toast"]')
    await show(<router.MemoryRouter><Toasts lang="pt" /></router.MemoryRouter>)
    await act(async () => L.notifyEnv({ type: 'info', code: 'env.docker_found', meta: { docker: 'toast' } })); await settle()
    expect(found()).toBe(true)
    await act(async () => L.openEnvDialog({ kind: 'scope' })); await act(async () => { await new Promise(r => setTimeout(r, 400)) })
    expect(found()).toBe(false)
  })
  test('stopped: the card opens "Iniciar o Docker" with the command, check again and close', async () => {
    status.docker = { ...status.docker, running: false }
    await show(all())
    await press('Como iniciar')
    const dialog = () => document.querySelector('[role="dialog"]')!
    expect(dialog().textContent).toContain('Iniciar o Docker')
    expect(dialog().querySelector('code')!.textContent).toBe('sudo service docker start')
    expect(Array.from(dialog().querySelectorAll('button')).map(b => b.textContent)).toEqual(['Fechar', 'Verificar de novo'])
    await press('Fechar')
    expect(shown('[role="dialog"]')).toBe(false)
  })
  test('the install dialog has the official page and the refusal, no extra close; stacked, the page is last on screen', async () => {
    status.docker = { present: false, running: false, version: null, kind: 'none', apiVersion: null }
    await show(all())
    await press('Instalar Docker')
    const actions = Array.from(document.querySelectorAll('[role="dialog"] .env-actions > *')).map(e => e.textContent!.trim())
    expect(actions).toEqual(['Abrir as instruções oficiais', 'Não quero Docker'])
    const { readFileSync } = await import('node:fs')
    expect(readFileSync(new URL('./DockerEnv.css', import.meta.url), 'utf8')).toMatch(/max-width: 767px[\s\S]*\.env-actions \{ flex-direction: column-reverse; \}/)
  })
  test('the retry button of the offline strip never breaks its words', async () => {
    let asked = 0
    await show(<Strip text="x" lang="pt" isMobile onRetry={() => { asked++ }} />)
    const b = button('Tentar de novo')!
    expect([b.style.whiteSpace, b.style.flexShrink]).toEqual(['nowrap', '0'])
    await act(async () => b.click())
    expect(asked).toBe(1)
  })
  test('a refused write is said and nothing closes', async () => {
    refuse = 'person_unproven'
    status.choice = { backend: 'docker', source: 'all' }; status.prefs = { all: 'docker' }; status.decision.docker = true
    await show(all())
    await act(async () => (document.querySelector('[data-testid="session-env-chip"]') as HTMLButtonElement).click())
    await press('Usar isolamento padrão')
    expect(document.querySelector('[role="alert"]')!.textContent).toContain('Não deu para confirmar que é você')
    expect(shown('[role="dialog"]')).toBe(true)
  })
  test('not installed: the guide opens on this system and never writes; flag off: nothing at all', async () => {
    status.docker = { present: false, running: false, version: null, kind: 'none', apiVersion: null }
    await show(all())
    await press('Instalar Docker')
    expect(document.querySelector('.env-install')!.textContent).toContain('Docker Engine DENTRO do WSL')
    await press('macOS')
    expect(document.querySelector('.env-install')!.textContent).toContain('Ainda em teste')
    expect(uses()).toEqual([])
    await act(async () => L.openEnvDialog(null))
    status = { flag: false } as EnvStatusView; L.__resetEnvForTest()
    await show(<div key="off">{all()}</div>)
    expect(host.textContent).toBe('')
  })
})

describe('flag off', () => {
  test('asks once and never again; a return to the tab asks once, and an "on" answer wakes the screen', async () => {
    const realTimeout = globalThis.setTimeout, realInterval = globalThis.setInterval
    const armed: number[] = []
    globalThis.setTimeout = ((f: () => void, ms?: number) => { if ((ms ?? 0) >= 2_000) armed.push(ms!); return realTimeout(f, ms) }) as typeof setTimeout
    globalThis.setInterval = ((f: () => void, ms?: number) => { armed.push(ms ?? 0); return realInterval(f, ms) }) as typeof setInterval
    const inner = globalThis.fetch, asked: string[] = []
    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => { if (String(input).startsWith('/api/env/')) asked.push(String(input)); return inner(input, init) }) as typeof fetch
    const Last = () => { L.useLastCleanup(L.useEnvStatus()?.flag === true); return null }
    const tabBack = async () => { await act(async () => { document.dispatchEvent(new Event('visibilitychange')) }); await settle() }
    try {
      const on = status
      status = { flag: false } as EnvStatusView
      await show(<>{all()}<Last /></>)
      expect(armed).toEqual([])
      const first = asked.length
      expect(asked.filter(u => u.includes('cleanups'))).toEqual([])
      // Another session opened: the answer is already known, nothing is asked.
      await show(<>{all('s2')}<Last /></>)
      expect([asked.length, armed, host.textContent]).toEqual([first, [], ''])
      await tabBack()
      expect([asked.length - first, armed]).toEqual([1, []])
      status = on
      await tabBack()
      expect(shown('[data-testid="docker-offer"]')).toBe(true)
      expect(armed).toContain(60_000)
    } finally { globalThis.setTimeout = realTimeout; globalThis.setInterval = realInterval }
  })
})

describe('one session', () => {
  test('the chip opens the scope dialog with session and project; each writes its own target', async () => {
    status.choice = { backend: 'namespace', source: 'project' }; status.prefs = { projects: { '/home/me/app': 'namespace' } }; status.decision = { ...status.decision, reason: 'chosen-namespace' }
    await show(all())
    const chip = document.querySelector('[data-testid="session-env-chip"]') as HTMLButtonElement
    expect(chip.textContent).toBe('Isolamento padrão')
    await act(async () => chip.click())
    expect(document.querySelectorAll('[role="radio"]')).toHaveLength(3)
    await press('Usar Docker')
    await act(async () => chip.click())
    await press('Este projeto · app')
    await press('Usar Docker')
    expect(uses()).toEqual([{ backend: 'docker', scope: 'session', target: 's1' }, { backend: 'docker', scope: 'project', target: '/home/me/app' }])
  })
  test('cleaned: chip and note say it, and both open the report', async () => {
    status.session = { ...status.session!, environment: 'removed', lastCleanup: done }
    await show(all())
    expect(document.querySelector('[data-testid="session-env-chip"]')!.textContent).toBe('Docker · limpo')
    await press('Ambiente limpo · 3 contêineres')
    expect(document.querySelectorAll('[role="dialog"] [data-step]')).toHaveLength(2)
    expect(document.querySelector('[role="dialog"]')!.textContent).toContain('~/.agentistics/docker/snapshots/s1')
  })
  test('kept: the chip and the note give the reason, the report repeats it and still leads to the choice', async () => {
    status.choice = { backend: 'docker', source: 'all' }; status.prefs = { all: 'docker' }; status.decision.docker = true
    status.session = { ...status.session!, environment: 'docker', lastCleanup: { ...done, state: 'refused', freedBytes: 0, snapshot: undefined, refusals: [{ code: 'nao_commitado', detail: 'x' }, { code: 'processo_vivo', detail: 'y' }], steps: [{ id: 'containers', state: 'skipped' }] } }
    await show(all())
    const why = 'Ambiente mantido: há mudanças não commitadas; um programa da sessão ainda está rodando'
    expect(document.querySelector('[data-testid="env-clean-note"]')!.textContent).toBe(why)
    const chip = document.querySelector('[data-testid="session-env-chip"]') as HTMLButtonElement
    expect(chip.textContent).toBe('Docker · mantido')
    await act(async () => chip.click())
    expect(document.querySelector('[role="dialog"]')!.textContent).toContain(why)
    expect(document.querySelector('[role="dialog"] [data-step="containers"]')!.textContent).toContain('não executado')
    await press('Usar Docker em…')
    expect(document.querySelectorAll('[role="radio"]')).toHaveLength(3)
  })
  test('while it runs the steps are in the conversation', async () => {
    status.session = { ...status.session!, environment: 'docker', lastCleanup: { ...done, state: 'running', progress: 50, steps: [{ id: 'containers', state: 'running' }] } }
    await show(all())
    expect(document.querySelector('[data-testid="env-clean-note"]')!.textContent).toContain('Limpando o ambiente · 50%')
    expect(document.querySelector('[data-testid="env-clean-note"] [data-step="containers"]')!.getAttribute('data-state')).toBe('running')
  })
})

test('the notices act: undo forgets the refusal, the report is the one the notice names', async () => {
  cleanups = [{ ...done, id: 'c2' }, done]
  const note = (code: string, meta = {}) => ({ id: 'n', type: 'info' as const, code, meta, ts: 0, read: false })
  await show(<><T.EnvToastActions note={note('env.docker_declined')} lang="pt" done={() => {}} /><T.EnvToastActions note={note('env.cleaned', { session: 's1', record: 'c1' })} lang="pt" done={() => {}} /><T.EnvToastActions note={note('other')} lang="pt" done={() => {}} /></>)
  expect(host.querySelectorAll('button')).toHaveLength(2)
  await press('Desfazer')
  expect(uses()).toEqual([{ backend: 'inherit', scope: 'all' }])
  let seen: unknown
  const Probe = () => { seen = L.useEnvDialog(); return null }
  await show(<><T.EnvToastActions note={note('env.cleaned', { session: 's1', record: 'c1' })} lang="pt" done={() => {}} /><Probe /></>)
  await press('Ver relatório')
  expect(seen).toMatchObject({ kind: 'report', cleanup: { id: 'c1' } })
})

describe('Settings → Environment', () => {
  const page = () => show(<router.MemoryRouter><router.Routes><router.Route element={<router.Outlet context={{ lang: 'pt' }} />}><router.Route path="*" element={<Settings />} /></router.Route></router.Routes></router.MemoryRouter>)
  test('in use: version, scope and what a cleanup will do; "chosen projects" forgets the machine default', async () => {
    status.choice = { backend: 'docker', source: 'all' }; status.prefs = { all: 'docker' }
    await page()
    expect(document.querySelector('[data-testid="docker-card"]')!.getAttribute('data-state')).toBe('using')
    expect(host.textContent).toContain('Rodando · v27.3 · API 1.54')
    expect(host.textContent).toContain('Herdar (Docker)')
    expect(host.querySelectorAll('[data-testid="env-cleanup-panel"] [data-step]')).toHaveLength(5)
    await press('Projetos escolhidos')
    expect(uses()).toEqual([{ backend: 'inherit', scope: 'all' }])
  })
  test('the last cleanup takes the place of the plan', async () => {
    cleanups = [done]
    await page()
    expect(document.querySelector('[data-testid="env-cleanup-panel"]')!.textContent).toContain('docker-s5')
    expect(host.textContent).toContain('Última limpeza')
  })
  test('a kept environment is the last cleanup, with its reason', async () => {
    cleanups = [{ ...done, state: 'refused', freedBytes: 0, refusals: [{ code: 'nao_enviado', detail: 'x' }], steps: [{ id: 'containers', state: 'skipped' }] }, done]
    await page()
    const panel = document.querySelector('[data-testid="env-cleanup-panel"]')!.textContent!
    expect([panel.includes('Atenção'), panel.includes('Ambiente mantido: há commit que não foi enviado'), panel.includes('Limpo')]).toEqual([true, true, false])
  })
  // The assistant cards left Settings for Usage (2.271.0), so only the environment screen is read here.
  test('Docker is drawn by the shared settings card, projects by the shared record card', async () => {
    await page()
    const card = document.querySelector('[data-testid="docker-card"]') as HTMLElement
    expect(card.hasAttribute('data-settings-card')).toBe(true)
    const { readFileSync } = await import('node:fs'), at = (f: string) => readFileSync(new URL(`../../pages/settings/${f}`, import.meta.url), 'utf8')
    for (const f of ['EnvironmentSettings.tsx']) expect([f, at(f).includes('<SettingsCard'), at(f).includes("padding: '14px 16px'")]).toEqual([f, true, false])
    expect([at('EnvironmentSettings.tsx').includes('<RecordCard'), host.textContent!.includes('~/app')]).toEqual([true, true])
  })
  test('Docker not usable: the machine default is dimmed with no segment lit, inheritance still names it', async () => {
    const lit = () => Array.from(host.querySelectorAll<HTMLButtonElement>('fieldset button')).filter(b => b.style.fontWeight === '700').map(b => b.textContent)
    for (const not of [
      () => { status.docker = { ...status.docker, running: false } },
      () => { status.docker = { present: false, running: false, version: null, kind: 'none', apiVersion: null } },
      () => { status.platform = { os: 'macos', docker: 'unavailable' } },
      () => { status.choice = { backend: 'namespace', source: 'all' }; status.prefs = { all: 'namespace' } },
    ]) {
      status = base(); not(); L.__resetEnvForTest()
      await page()
      expect([lit(), (host.querySelector('fieldset') as HTMLFieldSetElement).disabled]).toEqual([[], true])
      await act(async () => root.unmount()); root = createRoot(host)
    }
    status = { ...base(), docker: { ...base().docker, running: false }, prefs: { all: 'docker' } }; L.__resetEnvForTest()
    status.projects = [{ key: '/home/me/app', name: 'app' }, { key: '/home/me/cloud', name: 'cloud' }]
    await page()
    expect(host.textContent!.split('Herdar (Docker)')).toHaveLength(3)
  })
  test('the lit segment uses the token that passes AA in the light theme', async () => {
    await page()
    const on = Array.from(host.querySelectorAll<HTMLButtonElement>('fieldset button')).find(b => b.style.fontWeight === '700')!
    expect([on.textContent, on.style.color]).toEqual(['Projetos escolhidos', 'var(--accent-amber)'])
  })
  test('declined: the date and a way back; stopped: the scope cannot be changed', async () => {
    status.choice = { backend: 'namespace', source: 'all' }; status.prefs = { all: 'namespace' }; status.chosenAt = '2026-11-25T12:00:00Z'
    await page()
    expect(host.textContent).toContain('Você escolheu não usar Docker em 25/11')
    await press('Oferecer de novo')
    expect(uses()).toEqual([{ backend: 'inherit', scope: 'all' }])
    status = { ...base(), docker: { ...base().docker, running: false } }
    await act(async () => { await L.refreshEnv() })
    expect((host.querySelector('fieldset') as HTMLFieldSetElement).disabled).toBe(true)
    expect(button('Verificar de novo')).toBeDefined()
  })
})
