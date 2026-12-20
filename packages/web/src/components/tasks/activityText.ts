import { priorityLabel } from './board'
import { statusLabel, type Lang } from './copy'
import { HARNESS_LABELS } from '../../lib/harness'

/** The event shape this sentence reads — a subset of `TaskEvent`, kept local so the helper stays pure. */
export interface ActivityEventLike { kind: string; detail?: string; from?: string; to?: string }

/**
 * The sentence an Activity row says after the actor's name. Data (a harness id, a priority id, a
 * status id the board does not know) is printed as it is; only the words around it are translated.
 * en keeps the exact historical wording.
 */
export function activitySentence(e: ActivityEventLike, lang: Lang): string {
  return knownActivitySentence(e, lang) ?? (lang === 'pt' ? 'atualizou a tarefa' : e.kind)
}

/**
 * The same words, or `null` for a kind this board has no sentence for. The one kind→text source:
 * the Activity page reuses it (capitalised) instead of keeping a second table.
 */
export function knownActivitySentence(e: ActivityEventLike, lang: Lang): string | null {
  const pt = lang === 'pt'
  const st = (id?: string) => (id === undefined ? '?' : pt ? statusLabel(id, 'pt') : id)
  const pr = (id?: string) => (id === undefined ? '?' : pt ? priorityLabel(id, 'pt') : id)
  switch (e.kind) {
    case 'status': return pt ? `moveu ${st(e.from)} → ${st(e.to)}` : `moved ${e.from ?? '?'} → ${e.to ?? '?'}`
    case 'claim': return e.detail === 'takeover' ? (pt ? 'assumiu a reserva' : 'took over') : (pt ? 'reservou' : 'claimed it')
    case 'release': return pt ? 'liberou a reserva' : 'released it'
    case 'priority': return pt ? `mudou a prioridade ${pr(e.from)} → ${pr(e.to)}` : `set priority ${e.from ?? '?'} → ${e.to ?? '?'}`
    case 'assign': return pt ? `definiu o responsável como ${e.to || 'ninguém'}` : `set the owner to ${e.to || 'nobody'}`
    case 'session': return pt ? `vinculou uma sessão ${e.detail ?? ''}`.trim() : `filed a ${e.detail ?? ''} session`.trim()
    case 'move': return pt ? 'reordenou' : 'reordered it'
    case 'comment': return pt ? 'comentou' : 'comment'
    case 'step': return pt ? `avançou para o passo ${e.to ?? '?'}` : `moved to step ${e.to ?? '?'}`
    case 'type': return pt ? 'mudou o tipo' : 'changed the type'
    case 'repo': return pt ? `mudou o repositório ${e.from || '—'} → ${e.to || '—'}` : `set repository ${e.from || '—'} → ${e.to || '—'}`
    case 'checkin': return pt ? 'registrou uma rodada de acompanhamento' : 'recorded a check-in round'
    case 'create': return pt ? 'criou a tarefa' : 'created the task'
    case 'criterion.added': return pt ? 'adicionou um critério' : 'added a criterion'
    case 'criterion.edited': return pt ? 'editou um critério' : 'edited a criterion'
    case 'criterion.met': return pt ? 'marcou um critério como cumprido' : 'marked a criterion as met'
    case 'criterion.failed': return pt ? 'marcou um critério como não cumprido' : 'marked a criterion as failed'
    case 'criterion.waived': return pt ? 'dispensou um critério' : 'waived a criterion'
    case 'criterion.reopened': return pt ? 'reabriu um critério' : 'reopened a criterion'
    case 'auto_deliver_held': return pt ? 'segurou a conclusão automática: há critérios em aberto' : 'held the automatic delivery: some criteria are still open'
    case 'overdue': return pt ? 'registrou que a tarefa está atrasada' : 'recorded the task as overdue'
    default: return null
  }
}

export const internalId = /\b(?:[tsec]-[a-z0-9]{6,}|[a-f0-9]{8,}(?:-[a-f0-9-]+)?)\b/i

/** Actors are free text in old logs: retain names, never expose machine identifiers. */
export function activityActor(actor: string, lang: Lang): string {
  const pt = lang === 'pt'
  const value = actor.trim()
  if (['you', 'owner', 'person'].includes(value)) return pt ? 'Você' : 'You'
  if (value === 'assistant') return pt ? 'Assistente' : 'Assistant'
  const harness = Object.keys(HARNESS_LABELS).find(h => value === h || value.startsWith(`${h}:`))
  if (harness) return HARNESS_LABELS[harness as keyof typeof HARNESS_LABELS]
  if (!value || value.startsWith('session:') || internalId.test(value) || /^[{\[]/.test(value)) return pt ? 'Sessão' : 'Session'
  return value
}
