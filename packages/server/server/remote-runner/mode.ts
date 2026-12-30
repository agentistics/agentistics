/**
 * remote-runner/mode.ts — PURE: the permission modes a remote execution accepts.
 *
 * Plan, Ask and Accept-edits only. `bypass` is REFUSED, not clamped: the sandbox is disposable, but a request for
 * "no questions" is a different decision from "ask me", and answering it with a quietly stricter mode would hide that.
 */
export const REMOTE_MODES = ['plan', 'ask', 'accept-edits'] as const
export type RemoteMode = (typeof REMOTE_MODES)[number]

export type ModeCheck = { ok: true; mode: RemoteMode } | { ok: false; reason: 'bypass_refused' | 'unknown_mode' }

export function checkRemoteMode(asked: string | undefined): ModeCheck {
  if (asked === undefined || asked === '') return { ok: true, mode: 'ask' }
  if (asked === 'bypass') return { ok: false, reason: 'bypass_refused' }
  return (REMOTE_MODES as readonly string[]).includes(asked) ? { ok: true, mode: asked as RemoteMode } : { ok: false, reason: 'unknown_mode' }
}
