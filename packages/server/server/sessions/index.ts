/**
 * index.ts — the only place that branches on platform.
 *
 * ## Why there is still no native Windows backend
 *
 * The design called for a per-session ConPTY host here. It is not written, and the reason is worth
 * recording so nobody re-derives it:
 *
 *  - **Bun.Terminal exists** (Bun >= 1.3.5; ConPTY on Windows from 1.3.14) and was measured to
 *    survive `bun build --compile` — docs/superpowers/research/14-pty-shell-options.md. The earlier
 *    claim here, that Bun has no PTY primitive, is false.
 *  - **It still cannot replace tmux, and that is the real limit.** `Bun.Terminal` is in-process and
 *    exposes no fd a second process can join, so a session hosted on it cannot be attached from
 *    another process (the cockpit, `agentop session attach`, the VS Code extension) and cannot
 *    survive an `agentop server` restart. tmux gives both because the pty outlives the process that
 *    opened it.
 *
 * So the honest state is: Windows needs WSL, and it is told so in those words rather than being
 * handed a generic "tmux is not installed" it cannot act on. A verb that cannot work is absent and
 * its reason is stated — never present and failing.
 *
 * A `SessionBackend` on `Bun.Terminal` would fit here without touching the rest of the session
 * manager, but only as a backend that gives up cross-process attach and restart survival; the
 * Windows ConPTY path has not been exercised in this project.
 */

import { SERVICES, type Services } from '../runtime-profile'
import { tmuxBackend } from './backend-tmux'
import { spawnCapabilities } from './codex-capabilities'
import type { SessionBackend } from './types'

export const NO_TERMINAL_SENTENCE =
  'This runtime has no terminal sessions (edge runtime): only structured chat sessions can be started here.'

/**
 * The base `SessionBackend` of the edge runtime: there is no terminal multiplexer, and nothing here
 * may start one.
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

/**
 * The tmux backend, wrapped so that on Windows the reason names the actual remedy.
 *
 * Wrapped rather than branched at every call site: `unavailable()` is the ONE question every caller
 * already asks before doing anything, so the platform answer belongs inside it.
 */
const windowsBackend: SessionBackend = {
  ...tmuxBackend,
  async unavailable() {
    return 'session management needs tmux, which Windows has no native equivalent of — run agentop '
      + 'inside WSL to manage sessions. Everything else works here.'
  },
}

/**
 * The backend under the structured composite. The edge runtime (`SERVICES.terminals === false`) has
 * no terminal multiplexer: its base never starts one. The full profile gets exactly `tmuxBackend`.
 */
export function baseBackendFor(services: Pick<Services, 'terminals'>): SessionBackend {
  return services.terminals ? tmuxBackend : noTerminalBackend
}

/**
 * Once, the tmux backend wrapped by the STRUCTURED composite (`structured-backend.ts`, F2.0 — which
 * generalises A5.4's ACP composite). A web-born spawn with the `adapter-chat` flag on runs over its
 * harness's protocol when a driver is ready (`engine.structured`, or a 1.9 engine's `engine.acp`);
 * A5.4's opt-in (`preferences.acpHarnesses`) still routes as before; every other verb is tmux's,
 * unchanged. A structured session whose driver fails is resumed in tmux by its conversation id.
 */
let composite: SessionBackend | null = null

/** Tests install a recording backend; never the owner's tmux. `null` restores the real one. */
export function __setSessionBackendForTest(next: SessionBackend | null): void { composite = next }

export async function recordProvisionFallback(id: string, fallback: import('./types').ProvisionFallback): Promise<void> {
  const registry = await import('./registry')
  try {
    if (!await registry.patchSession(id, { provisionFallback: fallback })) throw new Error('could not record provisioning fallback')
    registry.rememberProvisionFallback(id, null)
  } catch (e) {
    registry.rememberProvisionFallback(id, fallback)
    throw e
  }
}

export async function resolveBackend(): Promise<SessionBackend> {
  if (process.platform === 'win32' && SERVICES.terminals) return windowsBackend
  if (!composite) {
    const { withStructured } = await import('./structured-backend')
    const { featureOn } = await import('@agentistics/core')
    composite = withStructured(baseBackendFor(SERVICES), {
      // The load is awaited (memoized; asked only for a web spawn with the flag on, and by the boot
      // re-attach, which can run before the server's own `loadEngine()` settles — reading "no engine"
      // then would end every surviving session).
      structured: async () => { const m = await import('../engine/load'); await m.loadEngine(); return m.engine()?.structured ?? null },
      acp: async () => (await import('../engine/load')).engine()?.acp ?? null,
      engineAbsent: async () => { const m = await import('../engine/load'); await m.loadEngine(); const st = m.engineStatus(); return st.present ? null : st.reason },
      allowed: async () => ((await (await import('../preferences')).readPreferences()).acpHarnesses ?? []),
      // 1.20 — the screen's language, for the sentences a driver writes into the chat (a stalled turn).
      lang: async () => { try { return (await (await import('../preferences')).readPreferences()).lang === 'pt' ? 'pt' : 'en' } catch { return 'en' } },
      flagOn: () => featureOn('adapter-chat'),
      async resumeSpawn(req, conversationId) {
        const i = req.structured
        if (!i) return null
        const { planSpawn } = await import('./spawn-spec')
        const planned = planSpawn({
          harness: i.harness, cwd: req.cwd, resumeId: conversationId,
          ...(i.model ? { model: i.model } : {}), ...(i.effort ? { effort: i.effort } : {}),
          // MODE.EVERYWHERE — the TUI continues in the mode the session was IN, where its CLI has a flag
          // for it; one it has none for opens in the harness's default, and the chip then says so.
          ...(i.mode ? { mode: i.mode } : {}),
        }, await spawnCapabilities(i.harness))
        if (!planned.ok) return null
        // PLAN.ACCOUNTS D3 — the TUI that continues a structured session stays in its account root:
        // carry its isolation value or explicit removal from the original spawn.
        const { resumeAccountEnvironment } = await import('./account-plan')
        return { id: req.id, cwd: req.cwd, argv: planned.plan.argv, ...resumeAccountEnvironment(planned.plan, req, i.harness) }
      },
      onStarted(id, driver) {
        void import('./registry').then(r => r.patchSession(id, { structuredDriver: driver })).catch(() => {})
      },
      async onEnded(id, endedAt) {
        const { patchSession } = await import('./registry')
        return patchSession(id, { endedAt: endedAt ?? new Date().toISOString() })
      },
      async closed(id) {
        const row = (await (await import('./registry')).readRegistry()).find(r => r.id === id)
        return !!row?.endedAt
      },
      async onConversation(id, conversationId) {
        // Refused (and logged) when another row owns that conversation — CROSSBIND, `registry.ts`. A
        // contended lock is retried on the next poll; a live holder later, in case it ends.
        const r = await import('./registry')
        const out = await r.linkConversationVerified(id, {
          conversationId, conversationLink: 'assigned', conversationLinkVia: 'protocol-stated',
        }, () => composite ? composite.list() : Promise.reject(new Error('no backend'))).catch(() => null)
        if (!out) return { retry: true, retryMs: 30_000 }
        if (out.ok) return
        return out.contended ? { retry: true } : { retry: true, retryMs: 30_000 }
      },
      async prepare() {
        const { ensureSessionIdentityKey } = await import('./session-identity')
        await ensureSessionIdentityKey()
      },
      onFallback(id, o) {
        if (o.structured) console.warn(`[sessions] structured session ${id} came back structured (resumed by conversation id): ${o.reason}`)
        else console.warn(`[sessions] structured session ${id} fell back to tmux (${o.resumed ? 'resumed by conversation id' : 'could not resume'}): ${o.reason}`)
      },
      onProvisionFallback: recordProvisionFallback,
      // F2.0b — a structured child runs under a relay that outlives this process (`structured-durable.ts`).
      durable: (await import('./structured-durable')).defaultDurableStore(),
      modelOf: async id => (await import('./model-record')).recordedModelOf(id),
      async conversationOf(id) {
        const row = (await (await import('./registry')).readRegistry()).find(r => r.id === id)
        return row?.conversationId ?? null
      },
      onReattach(id, o) {
        if (o.ok) console.log(`[sessions] structured session ${id} re-attached after the restart`)
        else console.warn(`[sessions] structured session ${id} could not be re-attached (${o.resumed ? 'resumed in tmux by conversation id' : 'not resumed'}): ${o.reason}`)
      },
    })
  }
  return composite
}

/**
 * F2.0b — take back the structured sessions whose child outlived the previous server. Called ONCE, by
 * `agentop server` at boot: the server is the process that owns them. The prompt host also recovers
 * relays created by a CLI after boot before sending. Other processes only list these rows.
 */
export async function reattachStructuredSessions(): Promise<void> {
  const b = await resolveBackend()
  await b.reattach?.()
}

export * from './types'
export { SPAWN_SPECS, planSpawn } from './spawn-spec'
export { reconcileSessions, resolveSessionRef } from './session-ref'
export {
  addSession, newSessionId, patchSession, readRegistry, removeSession, retireSession, touchSessions,
} from './registry'
export { SESSION_POLL_MS, createSessionsPoller, type SessionSnapshot } from './sessions-host'
export { APPROVAL_SPECS, approvalFor, type ApprovalSpec } from './approval-spec'
export {
  CRASH_WINDOW_MS, HEARTBEAT_MS, planCrashGroup, type CrashGroup,
} from './crash-group'
export {
  attentionCount, bellTransitions, buildSessionViews, needsAttention, type SessionView,
} from './session-view'
export { ATTENTION_RULES, rulesFor } from './attention-rules'
export { QUIET_MS, approvalTail, attentionOf, digestFrame } from './attention'
