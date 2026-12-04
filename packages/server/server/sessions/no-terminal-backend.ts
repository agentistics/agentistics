/**
 * no-terminal-backend.ts — the base `SessionBackend` of the edge runtime: there is no terminal
 * multiplexer, and nothing here may start one.
 *
 * It sits under `withStructured` exactly where `tmuxBackend` does on the full profile. Structured
 * sessions never reach it (the composite answers for them); what does reach it is the part that
 * would otherwise run tmux — the fleet poll's `list()`, a resume into a TUI, a kill or a key sent
 * to a session the composite does not own.
 *
 * `unavailable()` is deliberately `undefined`: callers treat a string there as "session management
 * cannot run here" and would then refuse the structured spawn too. Every terminal verb instead
 * answers its own honest "nothing" (an empty list, `false`, `null`), and a TUI `spawn` throws.
 *
 * No optional member is defined on purpose: an absent `captureMany` / `listPanePids` / … is how
 * callers know the backend has no such capability, and a stub would be one more place to reach tmux.
 */
import type { SessionBackend } from './types'

export const NO_TERMINAL_SENTENCE =
  'This runtime has no terminal sessions (edge runtime): only structured chat sessions can be started here.'

export const noTerminalBackend: SessionBackend = {
  id: 'tmux',
  async unavailable() { return undefined },
  async spawn() { throw new Error(NO_TERMINAL_SENTENCE) },
  async list() { return [] },
  async capture() { return [] },
  async captureTerminal() { return null },
  async sendText() { return false },
  async sendTextRaw() { return false },
  async sendKey() { return false },
  async sendPaste() { return false },
  async kill() { return false },
  attachCommand() { return [] },
  async detachHint() { return '' },
}
