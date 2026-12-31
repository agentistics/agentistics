/**
 * assistantRows.ts — PURE. What Usage → Assistants says: the header counts, which assistants sit in the
 * open list and which behind "Show N not installed", and the one sentence under each row.
 *
 * The verbs are NOT decided here: `harnessRowActions` is the one answer (also used by the install
 * dialogs' callers), so a harness agentistics cannot install gets the official link, never a dead button.
 */
import type { HarnessChatStatus } from '../hooks/useChatHarnesses'
import { harnessRowActions, type HarnessRowActions } from './harnessRowActions'
import { harnessSetupNote } from './harnessNotes'

export type AssistantState = 'ok' | 'update' | 'signin' | 'missing' | 'link' | 'unverified'

export function assistantState(h: HarnessChatStatus): AssistantState {
  if (h.installUnverified) return 'unverified'
  if (!h.installed) return harnessRowActions(h).primary === 'link' ? 'link' : 'missing'
  if (h.updateAvailable) return 'update'
  if (!h.authReady && h.authKnown !== false) return 'signin'
  return 'ok'
}

export interface AssistantSummary { total: number; installed: number; updates: number; needSignIn: number }

export function assistantSummary(catalog: readonly HarnessChatStatus[]): AssistantSummary {
  const states = catalog.map(assistantState)
  return {
    total: catalog.length,
    installed: catalog.filter(h => h.installed).length,
    updates: states.filter(s => s === 'update').length,
    needSignIn: states.filter(s => s === 'signin').length,
  }
}

/** "5 de 8 instalados · 1 atualização · 1 precisa entrar" — a count that is zero is not said. */
export function assistantHeader(s: AssistantSummary, lang: 'pt' | 'en'): string {
  const pt = lang === 'pt'
  const parts = [pt ? `${s.installed} de ${s.total} instalados` : `${s.installed} of ${s.total} installed`]
  if (s.updates > 0) parts.push(pt ? `${s.updates} ${s.updates === 1 ? 'atualização' : 'atualizações'}` : `${s.updates} ${s.updates === 1 ? 'update' : 'updates'}`)
  if (s.needSignIn > 0) parts.push(pt ? `${s.needSignIn} ${s.needSignIn === 1 ? 'precisa entrar' : 'precisam entrar'}` : `${s.needSignIn} ${s.needSignIn === 1 ? 'needs sign-in' : 'need sign-in'}`)
  return parts.join(' · ')
}

/** Installed ones first (in the catalog's order), the rest behind the fold. */
export function splitAssistants(catalog: readonly HarnessChatStatus[]): { open: HarnessChatStatus[]; folded: HarnessChatStatus[] } {
  // An unverified install is neither a claim of "installed" nor of "missing": it stays in the open list.
  const open = catalog.filter(h => h.installed || h.installUnverified)
  return { open, folded: catalog.filter(h => !open.includes(h)) }
}

export function foldLabel(n: number, shown: boolean, lang: 'pt' | 'en'): string {
  const pt = lang === 'pt'
  return pt ? `${shown ? 'Ocultar' : 'Mostrar'} ${n} ${n === 1 ? 'não instalado' : 'não instalados'}` : `${shown ? 'Hide' : 'Show'} ${n} not installed`
}

/** The sentence under a row: what is going on with THIS assistant, in plain words. */
export function assistantMeta(h: HarnessChatStatus, lang: 'pt' | 'en', accounts?: number): string {
  const pt = lang === 'pt'
  switch (assistantState(h)) {
    case 'update':
      return pt ? 'Nova versão pronta. Suas sessões abertas continuam até você reabrir.' : 'A new version is ready. Your open sessions keep going until you reopen them.'
    case 'signin':
      return pt ? 'Instalado, falta entrar na conta para medir limites de uso.' : 'Installed — sign in to an account to measure usage limits.'
    case 'missing':
      return harnessSetupNote(h.id, lang) ?? (pt ? 'Instala em segundo plano; você acompanha o andamento.' : 'Installs in the background; you can follow the progress.')
    case 'link':
      return harnessSetupNote(h.id, lang) ?? (pt ? 'Este assistente é instalado pelo site oficial.' : 'This assistant is installed from its official site.')
    case 'unverified':
      return pt ? 'Não foi possível verificar se está instalado neste computador.' : 'Could not check whether it is installed on this computer.'
    case 'ok': {
      // "2 contas · modelos e padrão no menu": the count of accounts, then where the models live. Never a model id.
      const parts: string[] = []
      if (accounts !== undefined && accounts > 0) parts.push(pt ? `${accounts} ${accounts === 1 ? 'conta' : 'contas'}` : `${accounts} ${accounts === 1 ? 'account' : 'accounts'}`)
      if (h.models.length > 0) parts.push(pt ? 'modelos e padrão no menu' : 'models and default in the menu')
      return parts.join(' · ')
    }
  }
}

export type MenuEntry = 'models' | 'sign-in' | 'uninstall'

/** What the "⋯" menu holds for this row; an empty list means no menu is drawn at all. */
export function assistantMenu(h: HarnessChatStatus): MenuEntry[] {
  if (!h.installed || h.installUnverified) return []
  const verbs: HarnessRowActions = harnessRowActions(h)
  const out: MenuEntry[] = []
  if (h.models.length > 0) out.push('models')
  // "Sign in" is the primary button when it is the next step; otherwise it is the way to add ANOTHER account.
  if (verbs.primary !== 'sign-in') out.push('sign-in')
  if (verbs.uninstall) out.push('uninstall')
  return out
}

/** Assistants whose update is waiting, for the notice at the top of Usage. */
export function pendingUpdates(catalog: readonly HarnessChatStatus[]): HarnessChatStatus[] {
  return catalog.filter(h => assistantState(h) === 'update')
}
