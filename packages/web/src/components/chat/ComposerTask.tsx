import { useRef, useState } from 'react'
import { ClipboardList } from 'lucide-react'
import type { ComposerTaskOptions } from '@agentistics/core'
import { ComposerIconButton } from './ComposerShell'
import { ComposerTip } from './VoiceMessage'
import { randomId } from '../../lib/uid'

/**
 * CHAT.TAREFA-ALTERNAR (owner, 2026-12-01): the clipboard is a SWITCH. On, the next send becomes an Agentask task
 * and the switch turns itself off; priority and due date come from the message text or are decided by the
 * session's leader (the server flags what nobody stated — `triage`). There is no form to fill any more.
 *
 * `options` stays an object (`{}` = on) because the wire still accepts a stated priority/date from scripted callers.
 * The switch belongs to ONE send; a refused send restores the same id for an honest retry.
 */
export function useComposerTask() {
  const [options, setOptions] = useState<ComposerTaskOptions | null>(null)
  const retry = useRef<{ key: string; id: string } | null>(null)
  return {
    options, setOptions,
    complete() { retry.current = null },
    take(text: string): { asTask?: ComposerTaskOptions; messageId?: string } {
      if (!options) return {}
      const key = JSON.stringify([text, options])
      if (retry.current?.key !== key) retry.current = { key, id: randomId() }
      setOptions(null)
      return { asTask: options, messageId: retry.current.id }
    },
  }
}

/** The composer's on/off clipboard. Its active look is the toolbar's own pressed tint (ComposerMicButton's). */
export function ComposerTaskButton({ options, onChange, disabled, pt }: {
  options: ComposerTaskOptions | null; onChange: (v: ComposerTaskOptions | null) => void; disabled: boolean; pt: boolean
}) {
  const on = options !== null
  const label = pt ? 'Registrar tarefa' : 'Register a task'
  const body = on
    ? (pt ? 'Ligado: a próxima mensagem vira tarefa no Agentask e o botão desliga sozinho. Prazo e prioridade vêm do texto ou o líder define.'
      : 'On: the next message becomes an Agentask task and the switch turns itself off. Due date and priority come from the text, or the leader decides.')
    : (pt ? 'A próxima mensagem vira tarefa no Agentask.' : 'The next message becomes an Agentask task.')
  return (
    <ComposerTip title={label} body={body} align="start">
      <ComposerIconButton data-agx-write data-composer-task-trigger aria-label={label} aria-pressed={on} disabled={disabled}
        onClick={() => onChange(on ? null : {})}
        // Never `undefined` for background: that would drop ComposerIconButton's `transparent`.
        style={on ? { background: 'var(--anthropic-orange-dim)', color: 'var(--anthropic-orange)' } : undefined}>
        <ClipboardList size={15} aria-hidden />
      </ComposerIconButton>
    </ComposerTip>
  )
}
