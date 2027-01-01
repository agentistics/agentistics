/**
 * DOCKER.AMBIENTES S5 — what the screen says about WHERE agent commands run, and the one copy of the state it reads.
 *
 * Everything comes from `/api/env/*`, the same answer the CLI and the MCP give; nothing here decides a backend. The
 * words (PT/EN) live in this file because the server's lines are English sentences for a terminal.
 */
import { useEffect, useState, useSyncExternalStore } from 'react'
import type { DockerFacts, EnvBackend, EnvBackendPrefs, EnvDecision, EnvInstallHint, EnvOs, EnvScope } from '@agentistics/core'

type StepId = 'gates' | 'processes' | 'snapshot' | 'containers' | 'volumes' | 'network' | 'cache' | 'worktree' | 'verify'
export interface CleanupStepView { id: StepId; state: 'pending' | 'running' | 'done' | 'skipped' | 'failed'; count?: number; bytes?: number; detail?: string }
export interface CleanupView {
  id: string; target: { kind: 'run' | 'session'; id: string; label?: string }
  startedAt: string; finishedAt?: string; state: 'running' | 'done' | 'refused' | 'failed' | 'interrupted'
  refusals: { code: string; detail: string }[]; steps: CleanupStepView[]
  snapshot?: { path: string; files: number; bytes: number; verified: boolean }
  progress: number; freedBytes: number; line: string
}
export interface EnvStatusView {
  flag: boolean; docker: DockerFacts; platform: { os: EnvOs; docker: 'available' | 'unavailable' }
  decision: EnvDecision; choice: { backend?: EnvBackend; source: EnvScope | 'none' }; prefs: EnvBackendPrefs
  image: { ok: true; key: string } | { ok: false; missing: string[] }
  offeredFor: string; alreadyOffered: boolean; install?: EnvInstallHint; chosenAt?: string
  projects?: { key: string; name: string }[]
  session?: { id: string; environment: 'docker' | 'removed' | 'none'; project?: { key: string; name: string }; lastCleanup?: CleanupView }
}
export type Lang = 'pt' | 'en'
export const isPt = (l: Lang) => l === 'pt'

export interface EnvNotice { type: 'info' | 'error'; code?: string; meta?: Record<string, unknown>; title?: string; message?: string }
let notifier: (n: EnvNotice) => void = () => {}
/** The app hands its notification function in once, so these screens never import the notification store. */
export function setEnvNotifier(fn: (n: EnvNotice) => void): void { notifier = fn }
export const notifyEnv = (n: EnvNotice): void => notifier(n)

/** What Docker is to this person right now — the states of the approved prototype. */
export type DockerState = 'running' | 'stopped' | 'none' | 'refused' | 'unavailable' | 'using'
export function dockerState(s: EnvStatusView): DockerState {
  if (s.choice.backend === 'namespace' && s.choice.source === 'all') return 'refused'
  if (!s.docker.present) return 'none'
  if (!s.docker.running) return 'stopped'
  if (s.platform.docker === 'unavailable') return 'unavailable'
  return s.choice.backend === 'docker' ? 'using' : 'running'
}

/** The card on top of the session list: shown while nobody chose anything for the whole machine or any part of it. */
export function offerState(s: EnvStatusView | null): Exclude<DockerState, 'refused' | 'using'> | null {
  if (!s?.flag) return null
  const chosen = s.prefs.all || Object.keys(s.prefs.projects ?? {}).length || Object.keys(s.prefs.sessions ?? {}).length
  if (chosen) return null
  const st = dockerState(s)
  return st === 'refused' || st === 'using' ? null : st
}

export interface EnvChipView { text: string; color: string; icon: 'dot' | 'check' | 'alert' }
/** The session header's chip: where THIS session's commands run. `null` = nothing to say (flag off, or never offered). */
export function chipView(s: EnvStatusView | null, lang: Lang): EnvChipView | null {
  if (!s?.flag) return null
  const pt = isPt(lang), last = s.session?.lastCleanup
  if (last?.state === 'running') return { text: pt ? `Docker · limpando ${last.progress}%` : `Docker · cleaning ${last.progress}%`, color: 'var(--accent-cyan)', icon: 'dot' }
  // Docker is still there and the last cleanup did not take it: say so, never plain "Docker".
  if (last && last.state !== 'done' && s.session?.environment === 'docker') return { text: last.state === 'refused' ? (pt ? 'Docker · mantido' : 'Docker · kept') : pt ? 'Docker · limpeza incompleta' : 'Docker · cleanup unfinished', color: 'var(--anthropic-orange)', icon: 'alert' }
  if (s.session?.environment === 'removed') return { text: pt ? 'Docker · limpo' : 'Docker · cleaned', color: 'var(--accent-green)', icon: 'check' }
  if (s.decision.docker) return { text: 'Docker', color: 'var(--accent-cyan)', icon: 'dot' }
  const base = pt ? 'Isolamento padrão' : 'Default isolation'
  const warn = (why: string): EnvChipView => ({ text: `${base} · ${why}`, color: 'var(--anthropic-orange)', icon: 'alert' })
  switch (s.decision.reason) {
    case 'suggest-docker': return null
    case 'no-image': return warn(`${pt ? 'sem imagem (falta' : 'no image (missing'}: ${s.image.ok ? '?' : s.image.missing.join(', ')})`)
    case 'docker-stopped-offered': case 'docker-stopped-chosen': return warn(pt ? 'Docker parado' : 'Docker stopped')
    case 'docker-gone': return warn(pt ? 'Docker não encontrado' : 'Docker not found')
    case 'api-too-old': return warn(pt ? 'Docker desatualizado' : 'Docker is out of date')
    default: return { text: base, color: 'var(--text-tertiary)', icon: 'dot' }
  }
}

export function bytesText(n: number, lang: Lang): string {
  const gb = n >= 1024 ** 3
  const v = gb ? (n / 1024 ** 3).toFixed(1) : String(Math.round(n / 1024 ** 2))
  return `${isPt(lang) ? v.replace('.', ',') : v} ${gb ? 'GB' : 'MB'}`
}

const STEP_TEXT: Record<StepId, { pt: [string, string]; en: [string, string] }> = {
  gates: { pt: ['Conferência', 'trabalho commitado e enviado, agente parado'], en: ['Checks', 'work committed and pushed, agent stopped'] },
  processes: { pt: ['Processos', 'o que ainda rodava dentro'], en: ['Processes', 'whatever still ran inside'] },
  snapshot: { pt: ['Cópia de segurança', 'pasta pessoal e temporários do agente, conferida relendo o arquivo'], en: ['Safety copy', 'agent home and temp folders, verified by re-reading it'] },
  containers: { pt: ['Contêineres', 'todas as caixas da sessão'], en: ['Containers', 'every box of the session'] },
  volumes: { pt: ['Volumes', 'dependências (node_modules) e área de trabalho'], en: ['Volumes', 'dependencies (node_modules) and scratch area'] },
  network: { pt: ['Rede', 'a ligação de rede da sessão'], en: ['Network', 'the session network link'] },
  cache: { pt: ['Cache', 'cache da sessão (o compartilhado fica)'], en: ['Cache', 'session cache (the shared one stays)'] },
  worktree: { pt: ['Pasta de trabalho', 'removida só depois de publicada; o branch fica'], en: ['Working folder', 'removed only once published; the branch stays'] },
  verify: { pt: ['Conferência final', 'nada da sessão ficou para trás'], en: ['Final check', 'nothing of the session was left behind'] },
}
/** What a person thinks of as the cleanup; the rest are the checks around it. */
const REMOVED: readonly StepId[] = ['snapshot', 'containers', 'volumes', 'network', 'cache']
export interface StepRow { id: StepId; label: string; sub: string; value: string; state: CleanupStepView['state'] }
/** The steps of ONE cleanup, or (no record) what a cleanup will do. A step that did not run says so, never as done. */
export function stepRows(c: CleanupView | null, lang: Lang, short = false): StepRow[] {
  const words = (id: StepId) => STEP_TEXT[id][lang]
  if (!c) return REMOVED.map(id => ({ id, label: words(id)[0], sub: words(id)[1], value: '', state: 'pending' }))
  return c.steps.filter(s => !short || REMOVED.includes(s.id) || s.state === 'failed').map(s => {
    const value = [s.count !== undefined ? String(s.count) : '', s.bytes !== undefined ? bytesText(s.bytes, lang) : ''].filter(Boolean).join(' · ')
    const off = c.state === 'refused' && s.id === 'gates' ? (isPt(lang) ? 'não passou' : 'did not pass') : c.state === 'refused' && (s.state === 'skipped' || s.state === 'pending') ? (isPt(lang) ? 'não executado' : 'not run') : s.state === 'skipped' ? (isPt(lang) ? 'não se aplica' : 'not needed') : s.state === 'failed' ? (isPt(lang) ? 'falhou' : 'failed') : ''
    return { id: s.id, label: words(s.id)[0], sub: words(s.id)[1], value: off || value, state: s.state }
  })
}

/** Every reason the server keeps an environment for (`dockerEnv.test.ts` reads them off its source). */
export const REFUSED: Record<string, [string, string]> = {
  nao_commitado: ['há mudanças não commitadas', 'there are uncommitted changes'],
  nao_enviado: ['há commit que não foi enviado', 'a commit was not pushed'],
  sem_remoto: ['o projeto não tem um repositório remoto', 'the project has no remote repository'],
  remoto_inacessivel: ['o repositório remoto não respondeu', 'the remote repository did not answer'],
  sem_entrega: ['a entrega ainda não foi feita', 'the work was not handed over yet'],
  descartavel_grande: ['o que precisa ser copiado é grande demais', 'what must be copied is too big'],
  docker_inacessivel: ['o Docker não respondeu', 'Docker did not answer'],
  execucao_em_andamento: ['um comando ainda está rodando', 'a command is still running'],
  processo_vivo: ['um programa da sessão ainda está rodando', 'a program of the session is still running'],
  processos_ilegiveis: ['não deu para ver todos os programas em execução', 'not every running program could be read'],
  sessao_viva: ['a sessão ainda está ativa', 'the session is still active'],
  sessao_aberta: ['a sessão ainda está aberta', 'the session is still open'],
  sessao_desconhecida: ['a sessão não foi encontrada', 'the session was not found'],
  sessao_invalida: ['a identificação da sessão não é válida', 'the session id is not valid'],
  encerrada_agora: ['a sessão acabou de encerrar; aguardando um pouco', 'the session has just ended; waiting a little'],
  reserva_sem_dono: ['uma instalação antiga reservou espaço e não dá para saber se terminou', 'an older install reserved space and nothing says whether it finished'],
  limpeza_em_andamento: ['outra limpeza já está em andamento', 'another cleanup is already running'],
  pasta_ausente: ['a pasta de trabalho não existe mais e ainda há itens do Docker', 'the working folder is gone and Docker items remain'],
  pasta_mantida: ['a pasta de trabalho precisa ficar', 'the working folder has to stay'],
  pasta_insegura: ['uma pasta aponta para fora do lugar esperado', 'a folder points outside its expected place'],
  pasta_ilegivel: ['não deu para ler a pasta de trabalho', 'the working folder could not be read'],
  pasta_nao_verificada: ['a pasta de trabalho não pôde ser conferida', 'the working folder could not be verified'],
  sem_prova: ['não há prova de que isto foi criado pelo agentistics', 'nothing proves agentistics created this'],
  registro_invalido: ['o registro do ambiente está ilegível', 'the environment record is unreadable'],
  orfao_sem_registro: ['há itens do Docker sem registro', 'there are Docker items with no record'],
  volume_nao_nosso: ['um volume não foi criado pelo agentistics', 'a volume was not created by agentistics'],
  volume_preexistente: ['um volume já existia antes', 'a volume already existed'],
  nm_host_nao_vazio: ['a pasta de dependências tem arquivos seus', 'the dependencies folder holds files of yours'],
  nm_contaminado: ['as dependências foram alteradas por fora', 'the dependencies were changed from outside'],
  tamanho_desconhecido: ['não deu para medir o que precisa ser copiado', 'what must be copied could not be measured'],
  sem_imagem: ['a imagem usada na cópia não está disponível', 'the image used for the copy is not available'],
}
/** The one sentence of a cleanup: the chat note, the toast and the report's title line. */
export function cleanupSentence(c: CleanupView, lang: Lang): string {
  const pt = isPt(lang)
  if (c.state === 'running') return pt ? `Limpando o ambiente · ${c.progress}%` : `Cleaning the environment · ${c.progress}%`
  if (c.state === 'interrupted') return pt ? 'A limpeza foi interrompida; ela continua sozinha' : 'The cleanup was interrupted; it resumes by itself'
  if (c.state === 'failed') return pt ? 'A limpeza não terminou; ela será tentada de novo' : 'The cleanup did not finish; it will be tried again'
  if (c.state === 'refused') {
    const why = [...new Set(c.refusals.map(r => REFUSED[r.code]?.[pt ? 0 : 1]).filter(Boolean))].join('; ')
    return `${pt ? 'Ambiente mantido' : 'Environment kept'}: ${why || (pt ? 'algo ainda não pôde ser conferido' : 'something could not be verified')}`
  }
  const of = (id: StepId) => c.steps.find(s => s.id === id && s.state === 'done')
  const n = (id: StepId, one: string, many: string) => { const k = of(id)?.count; return k ? `${k} ${k === 1 ? one : many}` : '' }
  const what = [
    n('containers', pt ? 'contêiner' : 'container', pt ? 'contêineres' : 'containers'), n('volumes', 'volume', 'volumes'),
    of('network')?.count ? (pt ? 'rede' : 'network') : '',
    of('cache')?.bytes ? (pt ? `${bytesText(of('cache')!.bytes!, lang)} de cache` : `${bytesText(of('cache')!.bytes!, lang)} cache`) : '',
    of('worktree')?.count ? (pt ? 'pasta de trabalho' : 'working folder') : '',
  ].filter(Boolean).join(', ')
  return [pt ? 'Ambiente limpo' : 'Environment cleaned', what, c.snapshot?.verified ? (pt ? 'cópia conferida' : 'copy verified') : ''].filter(Boolean).join(' · ')
}

/** A home path the way a person reads it. */
export const homeText = (p: string): string => p.replace(/^\/(?:home|Users)\/[^/]+(?=\/|$)/, '~')

/** Docker was chosen and this session still runs without it: the tool no image has. */
export function noImageText(s: EnvStatusView | null, lang: Lang): string {
  if (!s?.flag || s.decision.reason !== 'no-image' || s.image.ok) return ''
  const what = s.image.missing.join(', ')
  return isPt(lang) ? `Rodou no isolamento padrão: nenhuma imagem do catálogo tem ${what}` : `Ran in default isolation: no catalogue image has ${what}`
}

export const OS_LABEL: Record<EnvOs, string> = { linux: 'Linux', wsl2: 'WSL2', macos: 'macOS', windows: 'Windows' }
export interface InstallText { what: string; cost: [string, string][]; steps: string[]; button: string; testing: boolean; url: string }
/** The install text of each system in the person's words. Nothing is ever installed by agentistics. */
export function installText(os: EnvOs, lang: Lang): InstallText {
  const t = (pt: string, en: string) => (isPt(lang) ? pt : en)
  const back = t('Volte aqui: a tela muda sozinha para "Rodando".', 'Come back here: the screen switches to "Running" by itself.')
  const engine = 'https://docs.docker.com/engine/install/'
  const small: [string, string] = [t('Espaço', 'Disk'), t('~0,5 GB', '~0.5 GB')]
  const desktop: [string, string][] = [[t('Espaço', 'Disk'), t('2–4 GB (estimativa)', '2–4 GB (estimate)')], [t('Máquina virtual', 'Virtual machine'), t('sim, com memória reservada', 'yes, with reserved memory')], [t('Licença', 'Licence'), t('paga para empresas grandes', 'paid for large companies')]]
  const official = t('Abrir as instruções oficiais', 'Open the official instructions'), page = t('Abrir a página do Docker Desktop', 'Open the Docker Desktop page')
  const start = t('Abra o Docker Desktop e espere ele dizer que está rodando.', 'Start Docker Desktop and wait until it says it is running.')
  const get = t('Baixe o Docker Desktop na página oficial e abra o instalador.', 'Download Docker Desktop from the official page and open the installer.')
  switch (os) {
    case 'linux': return {
      what: t('Docker Engine da sua distribuição (sem máquina virtual)', 'Docker Engine from your distribution (no virtual machine)'), testing: false, url: engine, button: official,
      cost: [small, [t('Permissão', 'Permission'), t('administrador para instalar', 'an administrator to install')], [t('Atenção', 'Note'), t('estar no grupo "docker" equivale a ser administrador da máquina', 'being in the "docker" group is equivalent to being the machine administrator')]],
      steps: [t('Abra as instruções oficiais da sua distribuição e siga-as.', 'Open the official instructions for your distribution and follow them.'), t('Inicie o serviço do Docker.', 'Start the Docker service.'), t('Entre no grupo "docker" só se aceitar o aviso acima; depois saia e entre de novo.', 'Join the "docker" group only if you accept the note above, then log in again.'), back],
    }
    case 'wsl2': return {
      what: t('Docker Engine DENTRO do WSL (medido aqui), não o Docker Desktop', 'Docker Engine INSIDE WSL (measured here), not Docker Desktop'), testing: false, url: engine, button: official,
      cost: [small, [t('Máquina virtual', 'Virtual machine'), t('a do WSL, que você já tem', 'the WSL one you already have')], [t('Atenção', 'Note'), t('projetos em /mnt/c ficam lentos; deixe-os dentro do WSL', 'projects under /mnt/c are slow; keep them inside WSL')]],
      steps: [t('Abra um terminal do WSL (não o PowerShell).', 'Open a WSL terminal (not PowerShell).'), t('Siga as instruções de Linux da sua distribuição.', 'Follow the Linux instructions for your distribution.'), t('Se o serviço não iniciar, ligue o systemd no WSL e reinicie-o.', 'If the service does not start, enable systemd in WSL and restart it.'), back],
    }
    case 'macos': return { what: 'Docker Desktop', testing: true, url: 'https://docs.docker.com/desktop/setup/install/mac-install/', button: page, cost: desktop, steps: [get, start] }
    case 'windows': return {
      what: t('Docker Desktop (as sessões rodam dentro do WSL)', 'Docker Desktop (sessions run inside WSL)'), testing: true, url: 'https://docs.docker.com/desktop/setup/install/windows-install/', button: page, cost: desktop,
      steps: [get, t('Escolha o WSL 2 e ligue a integração com a sua distribuição.', 'Choose WSL 2 and enable integration with your distribution.'), start],
    }
  }
}

export function envErrorText(code: string | undefined, lang: Lang): string {
  const pt = isPt(lang)
  if (code === 'person_unproven') return pt ? 'Não deu para confirmar que é você. Abra o agentistics nesta máquina e tente de novo.' : 'Could not confirm it is you. Open agentistics on this machine and try again.'
  if (code === 'flag_off') return pt ? 'Este recurso experimental está desligado.' : 'This experimental feature is off.'
  return pt ? 'Não foi possível salvar. Tente de novo.' : 'Could not save. Try again.'
}

// ── the one copy of the state ──────────────────────────────────────────────────────────────────────────────────

const MACHINE = ''
const cache = new Map<string, EnvStatusView>()
const watchers = new Map<string, number>()
const listeners = new Set<() => void>()
const emit = () => { for (const l of listeners) l() }
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l) } }
let timer: ReturnType<typeof setTimeout> | null = null
/** Docker does not come and go: a minute is enough, except while something is being cleaned in front of the person. */
const IDLE_MS = 60_000, BUSY_MS = 2_000

async function load(session: string, probe = false): Promise<void> {
  try {
    const r = await fetch(`/api/env/status${session ? `?session=${encodeURIComponent(session)}` : ''}`, { cache: 'no-store' })
    const body = r.ok ? await r.json() as EnvStatusView : null
    if (!body) return
    // A "yes" after a "no" forgets every "off" answer, or `off()` would stay true on a stale one.
    if (probe && body.flag) cache.clear()
    cache.set(session, body); emit()
  } catch { /* keep what is on screen */ }
}
/** The experiment is off on this machine (one flag, whoever was asked): nothing polls; only a return to the tab re-asks. */
const off = (): boolean => [...cache.values()].some(s => !s.flag)
function arm(): void {
  if (timer) { clearTimeout(timer); timer = null }
  if (!watchers.size || off()) return
  const busy = [...watchers.keys()].some(k => cache.get(k)?.session?.lastCleanup?.state === 'running')
  timer = setTimeout(() => { void refreshEnv() }, busy ? BUSY_MS : IDLE_MS)
}
/** Ask again now, for everything on screen: after a choice, and when the person says "check again". */
export async function refreshEnv(): Promise<void> {
  if (typeof document === 'undefined' || document.visibilityState !== 'hidden') {
    // Off: one question answers for every key, and an answer that says "on" wakes the rest.
    if (off()) { const first = watchers.keys().next().value; if (first !== undefined) await load(first, true) }
    if (!off()) await Promise.all([...watchers.keys()].map(k => load(k)))
  }
  arm()
}
const back = () => { if (document.visibilityState === 'visible') void refreshEnv() }
/** The state for one session, or for the machine (`undefined`). `null` until the first answer. */
export function useEnvStatus(session?: string): EnvStatusView | null {
  const key = session ?? MACHINE
  useEffect(() => {
    // ONE listener for the app, however many components watch: one return to the tab asks once.
    if (!watchers.size) document.addEventListener('visibilitychange', back)
    watchers.set(key, (watchers.get(key) ?? 0) + 1)
    if (watchers.get(key) === 1) {
      if (!off()) void load(key).then(arm)
      // Already known to be off: a screen that opens now reads that, without asking.
      else if (!cache.has(key)) { cache.set(key, { flag: false } as EnvStatusView); emit() }
    }
    return () => {
      const n = (watchers.get(key) ?? 1) - 1
      if (n) watchers.set(key, n); else watchers.delete(key)
      if (watchers.size) return
      document.removeEventListener('visibilitychange', back)
      if (timer) { clearTimeout(timer); timer = null }
    }
  }, [key])
  return useSyncExternalStore(subscribe, () => cache.get(key) ?? null, () => null)
}

/** The experiment is on here (Settings → Environment exists). */
export const useDockerEnvOn = (): boolean => useEnvStatus()?.flag === true

/** The newest session cleanup on this machine, for Settings. `on` = the experiment is on; off asks nothing. */
export function useLastCleanup(on: boolean): CleanupView | null {
  const [last, setLast] = useState<CleanupView | null>(null)
  const running = last?.state === 'running'
  useEffect(() => {
    if (!on) return
    let live = true
    const ask = () => fetch('/api/env/cleanups?kind=session&limit=1', { cache: 'no-store' }).then(r => (r.ok ? r.json() : null)).then((b: { cleanups?: CleanupView[] } | null) => { if (live && b) setLast(b.cleanups?.[0] ?? null) }).catch(() => {})
    void ask()
    const t = setInterval(ask, running ? BUSY_MS : IDLE_MS)
    return () => { live = false; clearInterval(t) }
  }, [on, running])
  return last
}

/** The report a notice points at; the session's newest when that one is no longer kept. */
export async function fetchCleanup(session: string, record: string): Promise<CleanupView | null> {
  const list = await fetch(`/api/env/cleanups?session=${encodeURIComponent(session)}`, { cache: 'no-store' }).then(r => (r.ok ? r.json() : null)).then((b: { cleanups?: CleanupView[] } | null) => b?.cleanups ?? []).catch(() => [] as CleanupView[])
  return list.find(c => c.id === record) ?? list[0] ?? null
}

/** `inherit` forgets the choice at that scope. */
export async function chooseEnv(backend: EnvBackend | 'inherit', scope: EnvScope, target?: string): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const r = await fetch('/api/env/use', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ backend, scope, ...(target ? { target } : {}) }) })
    const b = await r.json().catch(() => ({})) as { ok?: boolean; error?: string }
    if (!b.ok) return { ok: false, error: b.error ?? 'failed' }
    await refreshEnv()
    return { ok: true }
  } catch { return { ok: false, error: 'failed' } }
}

// ── the dialog (one for the app) and the card's "later" ────────────────────────────────────────────────────────

export type EnvDialog = { kind: 'scope' | 'install' | 'start'; session?: string } | { kind: 'report'; cleanup: CleanupView }
let dialog: EnvDialog | null = null
export function openEnvDialog(d: EnvDialog | null): void { dialog = d; emit() }
export const useEnvDialog = (): EnvDialog | null => useSyncExternalStore(subscribe, () => dialog, () => null)
/** Which dialog answers a click on the chip, the card or the toast in this state. */
export const dialogFor = (s: EnvStatusView): 'scope' | 'install' | 'start' => !s.docker.present ? 'install' : !s.docker.running ? 'start' : 'scope'

const LATER_KEY = 'agentistics-docker-offer-later'
let later = (() => { try { return Number(sessionStorage.getItem(LATER_KEY)) || 0 } catch { return 0 } })()
/** Hide the card on this browser for a while (× = until the tab is closed). Never a choice: the offer comes back. */
export function snoozeOffer(ms = 12 * 3_600_000): void { later = Date.now() + ms; try { sessionStorage.setItem(LATER_KEY, String(later)) } catch { /* this page only */ } emit() }
export const useOfferSnoozed = (): boolean => useSyncExternalStore(subscribe, () => later > Date.now(), () => false)

/** Test seam. */
export function __resetEnvForTest(): void { cache.clear(); watchers.clear(); if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', back); dialog = null; later = 0; if (timer) { clearTimeout(timer); timer = null } emit() }
