/**
 * WorkingNote — the quiet line that says the session is busy, under the last message.
 *
 * NOT a message, and styled so it cannot be mistaken for one: no bubble, no mark, no surface, dim
 * and small. It sits AFTER the conversation because that is where the next thing will appear, and
 * it is the only place the reasoning and the tool calls surface at all — rendering them as chat
 * entries drowned the two or three sentences actually addressed to the user under forty commands.
 *
 * It says WHAT is happening in one line, not everything that is happening. The terminal view is one
 * click away for anyone who wants the detail, and this exists so a session that thinks for four
 * minutes does not look stuck.
 */

import { Loader } from 'lucide-react'
import { toolDisplayName } from '../../lib/toolActivity'

/** Left inset of the busy line. Zero: it starts where the chat's tool-activity rows start. */
export const WORKING_NOTE_INSET = 0

export interface WorkingNoteProps {
  lang: 'pt' | 'en'
  /** The tools the newest turn invoked, if any. */
  tools?: Array<{ name: string; detail?: string }>
  /** True when the assistant recorded reasoning but no text on the newest turn. */
  thinking?: boolean
  /**
   * The assistant is FORMULATING a question — its question tool has started streaming and the card is
   * on its way (`structured-composing.ts`). Outranks `tools`/`thinking` (those are the previous turn's).
   */
  composing?: 'question' | null
}

export function WorkingNote({ lang, tools, thinking, composing }: WorkingNoteProps) {
  const pt = lang === 'pt'
  // A person reads "agentistics task subtask", not the wire's `mcp__agentistics__agentistics_task_subtask`:
  // `toolDisplayName` (the same table and format the activity rows use, PT/EN) names the tool, MCP server included.
  const names = (tools ?? []).map(t => toolDisplayName(t.name, pt))

  const what = composing === 'question'
    ? (pt ? 'formulando perguntas…' : 'formulating questions…')
    : names.length > 0
    // Named, but only up to two: a turn can invoke eight tools and the line is not a manifest.
    ? (names.length <= 2
        ? names.join(', ')
        : pt ? `${names.slice(0, 2).join(', ')} +${names.length - 2}` : `${names.slice(0, 2).join(', ')} +${names.length - 2}`)
    : thinking
      ? (pt ? 'pensando' : 'thinking')
      : (pt ? 'trabalhando' : 'working')

  return (
    <div
      role="status"
      style={{
        display: 'flex', alignItems: 'center', gap: 8,
        // The same left edge as the tool-activity row and the injected-note row above it: no inset of
        // its own (it used to sit 36px in, under the bubbles' text, and read as misaligned).
        paddingLeft: WORKING_NOTE_INSET, minWidth: 0,
        fontSize: 11.5, color: 'var(--text-tertiary)',
      }}
    >
      <Loader size={12} className="ag-working-spin" style={{ flexShrink: 0 }} />
      <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
        {what}
      </span>
      {/* The first tool's own detail, when there is one and there is room. The line stays one line:
          a command is routinely longer than the pane and this is a status, not content. Withheld
          while formulating a question: `tools` here is still the PREVIOUS turn's, and a stale command
          reads as something happening right now. */}
      {!composing && tools?.[0]?.detail && (
        <code style={{
          minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
          fontFamily: "'JetBrains Mono', 'Fira Code', Menlo, Consolas, monospace",
          fontSize: 10.5, opacity: 0.75,
        }}>
          {tools[0].detail}
        </code>
      )}
    </div>
  )
}
