import { useEffect } from 'react'
import { useLocation, matchPath } from 'react-router-dom'
import { type FeatureName } from '@agentistics/core'
import { installActionObserver } from './usageActions'

/** Explicit aliases preserve the receiver's 233-entry catalogue. Dynamic parameters never leave. */
export const USAGE_ROUTES: Record<string, FeatureName | null> = {
  '/': 'web.rota.inicio', '/usage': 'web.rota.custos', '/usage/plan': 'web.acao.custos.limites', '/usage/limits': 'web.acao.custos.limites', '/usage/history': 'web.rota.custos',
  '/leadership': 'web.rota.sessoes', '/leadership/checkins': 'web.rota.sessoes', '/leadership/handoffs': 'web.rota.sessoes', '/leadership/away': 'web.rota.sessoes',
  '/costs': 'web.rota.custos', '/top': 'web.rota.top', '/sessions': 'web.rota.sessoes', '/sessions/:sessionId': 'web.rota.sessoes.detalhe', '/sessions/:sessionId/terminal': 'web.rota.sessoes.terminal',
  '/workflows': 'web.rota.fluxos', '/projects': 'web.rota.repositorios', '/repositories': 'web.rota.repositorios', '/repo/:id': 'web.rota.repositorios.detalhe',
  '/tasks': 'web.rota.tarefas', '/tasks/metrics': 'web.acao.tarefa.metricas', '/tasks/board': 'web.rota.tarefas', '/tasks/table': 'web.rota.tarefas', '/tasks/live': 'web.acao.live.abrir', '/tasks/calendar': 'web.acao.calendario.abrir', '/tasks/activity': 'web.rota.tarefas', '/tasks/:id': 'web.rota.tarefas.detalhe',
  '/tags': 'web.rota.etiquetas', '/tags/:id': 'web.rota.etiquetas.detalhe', '/vault': null, '/tools': 'web.rota.ferramentas', '/custom': 'web.rota.personalizado', '/hardware': 'web.acao.hardware.abrir', '/compare': 'web.rota.comparar', '/benchmark': 'web.rota.comparar', '/benchmark/como-funciona': 'web.rota.comparar', '/export': 'web.rota.exportar', '/x/:surfaceId': 'web.rota.personalizado',
  '/settings': 'web.rota.config.preferencias',
  '/settings/preferences': 'web.rota.config.preferencias', '/settings/accessibility': 'web.rota.config.acessibilidade', '/settings/notifications': 'web.rota.config.notificacoes', '/settings/sessions': 'web.rota.config.sessoes', '/settings/data-sources': 'web.rota.config.fontes', '/settings/backup': 'web.rota.config.backup', '/settings/cloud': 'web.rota.config.conexao', '/settings/harnesses': 'web.rota.config.harnesses', '/settings/pricing': 'web.rota.config.precos', '/settings/billing': 'web.rota.config.cobranca', '/settings/install': 'web.rota.config.instalar', '/settings/whatsnew': 'web.rota.config.preferencias', '/settings/live': 'web.rota.config.live', '/settings/chat': 'web.rota.config.chat', '/settings/browser': 'web.rota.config.preferencias', '/settings/vault': 'web.rota.config.preferencias', '/settings/providers': 'web.rota.config.harnesses', '/settings/memory': 'web.rota.config.preferencias', '/settings/*': 'web.rota.config.preferencias', '/live': 'web.acao.live.abrir', '/*': 'web.rota.inicio',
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
    let pending = 1
    let touched = false
    const active = () => document.visibilityState === 'visible' && document.hasFocus()
    const interact = () => { if (active()) touched = true }
    const flush = () => {
      if (!touched || !active()) return
      const activeOnly = pending === 0; pending = 0; touched = false
      void fetch('/api/telemetry/track', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ events: [{ name, surface: 'web', activeOnly }] }), keepalive: true }).catch(() => {})
    }
    interact()
    document.addEventListener('pointerdown', interact); document.addEventListener('keydown', interact); document.addEventListener('scroll', interact, { passive: true })
    const timer = setInterval(flush, 30000)
    return () => { flush(); clearInterval(timer); document.removeEventListener('pointerdown', interact); document.removeEventListener('keydown', interact); document.removeEventListener('scroll', interact) }
  }, [pathname])
}
