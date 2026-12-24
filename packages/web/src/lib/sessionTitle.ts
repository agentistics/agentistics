/**
 * sessionTitle.ts — PURE: the title a new session gets when nobody typed one.
 *
 * The New session screen never asks for a title (it used to, and a blank one greyed the Start
 * button over a field below the fold). The title comes from what the person wrote — the first
 * non-empty line of the message — or, with no message yet, from where it runs: "assistant · folder".
 * Whatever the person types into the header's pencil wins over both, and none of this is ever a
 * reason to refuse a start.
 */

const MAX = 60

/** The last path segment, tolerant of a trailing slash and of Windows separators. */
export function folderName(cwd: string): string {
  const parts = cwd.split(/[\\/]+/).filter(Boolean)
  return parts[parts.length - 1] ?? ''
}

/** The first non-empty line, whitespace collapsed, cut at a word boundary with an ellipsis. */
export function titleFromMessage(prompt: string): string {
  const line = prompt.split('\n').map(l => l.replace(/\s+/g, ' ').trim()).find(l => l !== '') ?? ''
  if (line.length <= MAX) return line
  const cut = line.slice(0, MAX)
  const space = cut.lastIndexOf(' ')
  return `${(space > MAX / 2 ? cut.slice(0, space) : cut).replace(/[\s.,;:!?-]+$/, '')}…`
}

/** What the session is called if the person typed nothing. Never empty. */
export function derivedTitle(input: { prompt: string; harnessLabel: string; cwd: string; pt: boolean }): string {
  const fromMessage = titleFromMessage(input.prompt)
  if (fromMessage) return fromMessage
  const folder = folderName(input.cwd)
  if (input.harnessLabel && folder) return `${input.harnessLabel} · ${folder}`
  return input.harnessLabel || folder || (input.pt ? 'Nova sessão' : 'New session')
}

/** The title that is sent and shown: the typed one when there is one, otherwise the derived one. */
export function effectiveTitle(typed: string, derived: string): string {
  return typed.trim() !== '' ? typed.trim() : derived
}
