/**
 * packPill.ts — where the "pack running" pill sits in the rendered conversation: right after the item holding the last
 * assistant turn.
 *
 * It is a property of the LIST, never of one turn's render: a turn that only used tools (loading a pack and reporting
 * its stages through MCP is exactly that) is drawn as a tool-activity group, so a pill drawn inside the turn's own
 * render disappeared with it, and showed only once the model happened to answer in words.
 */
import { anchorItemPosition } from './browserCard'

/**
 * `items` is the activity-line list, or null when that line is off (one rendered item per turn of the window).
 * `lastAssistantAt` is an index into the whole conversation. Null: draw no pill.
 */
export function packPillPosition(
  items: Parameters<typeof anchorItemPosition>[0] | null,
  lastAssistantAt: number,
  firstShown: number,
): number | null {
  const rel = lastAssistantAt - firstShown
  if (lastAssistantAt < 0 || rel < 0) return null
  return items ? anchorItemPosition(items, rel) : rel
}
