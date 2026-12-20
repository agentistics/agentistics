import type { TaskEvent } from '../lib/tasks'
import { knownActivitySentence, activityActor, internalId } from '../components/tasks/activityText'

export { activityActor }

type Lang = 'pt' | 'en'
type Status = { id: string; label: string }
const builtinStatuses: Record<string, [string, string]> = {
  backlog: ['Fila', 'Backlog'], todo: ['A fazer', 'To do'],
  in_progress: ['Em andamento', 'In progress'], in_review: ['Em revisão', 'In review'],
  blocked: ['Bloqueada', 'Blocked'], done: ['Concluída', 'Done'], abandoned: ['Abandonada', 'Abandoned'],
}
/** Interpret known event shapes. Unknown events get a sentence, never a raw payload fallback. */
export function activitySentence(event: TaskEvent, lang: Lang, statuses: readonly Status[] = []): string {
  const pt = lang === 'pt'
  if (event.kind === 'comment') {
    try {
      const message = JSON.parse(event.detail ?? '').message
      if (message?.kind === 'handback') return pt ? 'Enviou trabalho para revisão.' : 'Sent work for review.'
      if (message?.kind === 'block') return pt ? 'Comunicou um bloqueio.' : 'Reported a blocker.'
      if (message?.kind === 'question') return pt ? 'Enviou uma pergunta.' : 'Sent a question.'
      if (message?.kind === 'notice') return pt ? 'Enviou um aviso.' : 'Sent a notice.'
    } catch { /* Older comments store a target phrase instead of message metadata. */ }
    const target = event.detail?.match(/^on (subtask|group) "(.+)"$/)
    if (target && !internalId.test(target[2]!)) return pt
      ? `Comentou ${target[1] === 'group' ? 'no grupo' : 'na subtarefa'} “${target[2]}”.`
      : `Commented on ${target[1]} “${target[2]}”.`
    return pt ? 'Adicionou um comentário.' : 'Added a comment.'
  }
  if (event.kind === 'status') {
    const built = builtinStatuses[event.to ?? '']
    const label = built?.[pt ? 0 : 1] ?? statuses.find(s => s.id === event.to)?.label
    return label && !internalId.test(label)
      ? (pt ? `Moveu a tarefa para “${label}”.` : `Moved the task to “${label}”.`)
      : (pt ? 'Alterou o status da tarefa.' : 'Changed the task status.')
  }
  if (event.kind === 'session') return event.to
    ? (pt ? 'Vinculou uma sessão à tarefa.' : 'Linked a session to the task.')
    : (pt ? 'Desvinculou uma sessão da tarefa.' : 'Unlinked a session from the task.')
  const sentences: Record<string, [string, string]> = {
    create: ['Criou a tarefa.', 'Created the task.'],
    claim: ['Assumiu a tarefa.', 'Claimed the task.'], release: ['Devolveu a tarefa à fila.', 'Released the task.'],
    assign: ['Alterou o responsável pela tarefa.', 'Changed the task assignee.'],
    priority: ['Alterou a prioridade da tarefa.', 'Changed the task priority.'],
    type: ['Alterou o tipo da tarefa.', 'Changed the task type.'],
    shared: ['Alterou o compartilhamento da tarefa.', 'Changed task sharing.'],
    move: ['Reordenou a tarefa no quadro.', 'Reordered the task on the board.'],
    subtask: ['Atualizou uma subtarefa.', 'Updated a subtask.'],
    edit: ['Atualizou a tarefa.', 'Updated the task.'],
    file: ['Atualizou os anexos da tarefa.', 'Updated task attachments.'],
    link: ['Atualizou os links da tarefa.', 'Updated task links.'],
  }
  const own = sentences[event.kind]?.[pt ? 0 : 1]
  if (own) return own
  // Every other kind reads the board's own words (activityText.ts): one kind→text source.
  const shared = knownActivitySentence(event, lang)
  if (shared) return `${shared.charAt(0).toUpperCase()}${shared.slice(1)}.`
  return pt ? 'Atualizou a tarefa.' : 'Updated the task.'
}
