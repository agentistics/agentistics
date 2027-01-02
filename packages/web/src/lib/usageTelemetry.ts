import { useEffect } from 'react'
import { useLocation, matchPath } from 'react-router-dom'
import { type FeatureName } from '@agentistics/core'
import { createUsageQueue, installActionObserver, sendUsage, sendUsageOnLeave, type UsageEvent } from './usageActions'

/** Explicit aliases preserve the receiver's 233-entry catalogue. Dynamic parameters never leave. */
export const USAGE_ROUTES: Record<string, FeatureName | null> = {
  '/': 'web.rota.inicio', '/usage': 'web.rota.custos', '/usage/plan': 'web.acao.custos.limites', '/usage/limits': 'web.acao.custos.limites', '/usage/history': 'web.rota.custos', '/usage/accounts': 'web.acao.custos.limites', '/usage/schedule': 'web.acao.custos.limites',
  // Not counted: the receiver's catalogue has no name for the experimental Home screen.
  '/home': null,
  '/leadership': 'web.rota.sessoes', '/leadership/checkins': 'web.rota.sessoes', '/leadership/handoffs': 'web.rota.sessoes', '/leadership/away': 'web.rota.sessoes',
  '/costs': 'web.rota.custos', '/top': 'web.rota.top', '/sessions': 'web.rota.sessoes', '/sessions/:sessionId': 'web.rota.sessoes.detalhe', '/sessions/:sessionId/terminal': 'web.rota.sessoes.terminal',
  '/workflows': 'web.rota.fluxos', '/projects': 'web.rota.repositorios', '/repositories': 'web.rota.repositorios', '/repo/:id': 'web.rota.repositorios.detalhe',
  '/tasks': 'web.rota.tarefas', '/tasks/metrics': 'web.acao.tarefa.metricas', '/tasks/board': 'web.rota.tarefas', '/tasks/table': 'web.rota.tarefas', '/tasks/live': 'web.acao.live.abrir', '/tasks/calendar': 'web.acao.calendario.abrir', '/tasks/activity': 'web.rota.tarefas', '/tasks/:id': 'web.rota.tarefas.detalhe',
  '/tags': 'web.rota.etiquetas', '/tags/:id': 'web.rota.etiquetas.detalhe', '/vault': null, '/cloud-sessions': null, '/cloud-sessions/:id': null, '/tools': 'web.rota.ferramentas', '/custom': 'web.rota.personalizado', '/hardware': 'web.acao.hardware.abrir', '/compare': 'web.rota.comparar', '/benchmark': 'web.rota.comparar', '/benchmark/como-funciona': 'web.rota.comparar', '/export': 'web.rota.exportar', '/x/:surfaceId': 'web.rota.personalizado',
  '/settings': 'web.rota.config.preferencias',
  '/settings/preferences': 'web.rota.config.preferencias', '/settings/accessibility': 'web.rota.config.acessibilidade', '/settings/notifications': 'web.rota.config.notificacoes', '/settings/sessions': 'web.rota.config.sessoes', '/settings/data-sources': 'web.rota.config.fontes', '/settings/backup': 'web.rota.config.backup', '/settings/cloud': 'web.rota.config.conexao', '/settings/harnesses': 'web.rota.config.harnesses', '/settings/environment': 'web.rota.config.preferencias', '/settings/pricing': 'web.rota.config.precos', '/settings/billing': 'web.rota.config.cobranca', '/settings/install': 'web.rota.config.instalar', '/settings/whatsnew': 'web.rota.config.preferencias', '/settings/live': 'web.rota.config.live', '/settings/chat': 'web.rota.config.chat', '/settings/browser': 'web.rota.config.preferencias', '/settings/vault': 'web.rota.config.preferencias', '/settings/providers': 'web.rota.config.harnesses', '/settings/memory': 'web.rota.config.preferencias', '/settings/*': 'web.rota.config.preferencias', '/live': 'web.acao.live.abrir', '/*': 'web.rota.inicio',
}
export function routeUsageName(path: string): FeatureName | undefined {
  return Object.entries(USAGE_ROUTES).filter(([p]) => !p.includes('*')).find(([p]) => matchPath({ path: p, end: true }, path))?.[1] ?? undefined
}
export function useUsageTelemetry() {
  const { pathname } = useLocation()
  // Actions are counted at the request that performs them (see `usageActions.ts`).
  useEffect(() => installActionObserver(window), [])
  useEffect(() => {
    const name = routeUsageName(pathname)
    if (!name) return
    return watchRouteView(name, { document, window, queue: queueView, leave: event => sendUsageOnLeave(event) })
  }, [pathname])
}

/** One batch for the whole app, so it outlives the screen that was counted. */
const queueView = createUsageQueue(events => sendUsage(events))

export interface RouteViewEnv {
  document: Pick<Document, 'visibilityState' | 'hasFocus' | 'addEventListener' | 'removeEventListener'>
  window: Pick<Window, 'addEventListener' | 'removeEventListener'>
  queue: (event: UsageEvent) => void
  leave: (event: UsageEvent) => void
}

/**
 * One screen view, sent as soon as it is counted (on arrival with the page focused, else at the first
 * focused interaction). A request made while a page is going away is lost now and then under the PWA's
 * service worker, so leaving only carries the activity mark: later focused interactions, also sent every
 * 30 s and on changing screen. Returns the cleanup.
 */
export function watchRouteView(name: FeatureName, { document, window, queue, leave }: RouteViewEnv): () => void {
  let counted = false
  let touched = false
  const active = () => document.visibilityState === 'visible' && document.hasFocus()
  const activity: UsageEvent = { name, surface: 'web', activeOnly: true }
  const interact = () => {
    if (!active()) return
    if (counted) { touched = true; return }
    counted = true
    queue({ name, surface: 'web', activeOnly: false })
  }
  const take = () => { const had = touched; touched = false; return had }
  const flush = () => { if (active() && take()) queue(activity) }
  const away = () => { if (take()) leave(activity) }
  const hidden = () => { if (document.visibilityState === 'hidden') away() }
  interact()
  document.addEventListener('pointerdown', interact); document.addEventListener('keydown', interact); document.addEventListener('scroll', interact, { passive: true })
  document.addEventListener('visibilitychange', hidden); window.addEventListener('pagehide', away)
  const timer = setInterval(flush, 30000)
  return () => {
    flush(); clearInterval(timer)
    document.removeEventListener('pointerdown', interact); document.removeEventListener('keydown', interact); document.removeEventListener('scroll', interact)
    document.removeEventListener('visibilitychange', hidden); window.removeEventListener('pagehide', away)
  }
}
