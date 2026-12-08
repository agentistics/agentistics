/**
 * The personal-browser access grant, held in memory only. The app establishes the person and grants silently;
 * the Vault is asked only where the server cannot identify a local caller (`vault-proof-fallback`).
 */
import { useSyncExternalStore } from 'react'
import { vaultPost } from './vaultApi'

export const PERSONAL_GRANT_HEADER = 'X-Agentop-Personal-Grant'
/** MUST equal the server's `PERSONAL_GRANT_PROTOCOL` (`browser/personal-grant.ts`). */
export const PERSONAL_GRANT_PROTOCOL = 'agentop-personal'

let grant: { token: string; exp: number } | null = null
const subs = new Set<() => void>()
const emit = () => { for (const s of subs) s() }

export function setPersonalGrant(token: string, expiresAt: number): void { grant = { token, exp: expiresAt }; emit() }
export function clearPersonalGrant(): void { if (grant === null) return; grant = null; emit() }
export function getPersonalGrant(now: number = Date.now()): string | null {
  if (grant && grant.exp <= now) { grant = null; emit() }
  return grant?.token ?? null
}
export function subscribePersonalGrant(fn: () => void): () => void { subs.add(fn); return () => { subs.delete(fn) } }
/** Re-renders when the grant appears, is cleared (a refusal said it is no longer valid) or expires. */
export function usePersonalGrant(): string | null {
  return useSyncExternalStore(subscribePersonalGrant, () => getPersonalGrant(), () => null)
}

export function personalGrantHeaders(): Record<string, string> {
  const g = getPersonalGrant()
  return g ? { [PERSONAL_GRANT_HEADER]: g } : {}
}
/** `new WebSocket(url, protocols)`: the marker the server echoes, then the grant. Undefined without one. */
export function personalInputProtocols(): string[] | undefined {
  const g = getPersonalGrant()
  return g ? [PERSONAL_GRANT_PROTOCOL, g] : undefined
}

/** Why the personal browser does not open here. Never mentions the Vault (server twin: `personalAccessSentence`). */
export function accessRefusedSentence(pt: boolean): string {
  return pt
    ? 'O navegador pessoal só abre neste computador ou pela sua rede Tailscale. Abra o app por um desses dois caminhos.'
    : 'The personal browser opens only on this computer or over your Tailscale network. Open the app one of those two ways.'
}

/** Only for the `vault-proof-fallback` screen (a server with no /proc). */
export function unlockSentence(pt: boolean): string {
  return pt
    ? 'Para usar o navegador pessoal, confirme que é você com o Cofre (senha, Windows Hello ou Touch ID).'
    : 'To use your own browser, confirm it is you with the Vault (password, Windows Hello or Touch ID).'
}

const UNAVAILABLE = new Set(['owner-proof-unavailable', 'owner_proof_unavailable'])

function refusalSentence(code: string, server: string, pt: boolean): string {
  if (UNAVAILABLE.has(code)) {
    return pt
      ? 'Para usar o navegador pessoal, o agentistics precisa confirmar que é você. Abra o Cofre e crie uma senha (ou ative o Windows Hello / Touch ID); depois tente de novo.'
      : 'To use your own browser, agentistics needs to confirm it is you. Open the Vault and set a password (or turn on Windows Hello / Touch ID), then try again.'
  }
  if (code === 'personal-proof-required') return accessRefusedSentence(pt)
  if (code === 'session_cannot_unlock') return pt ? 'Só a pessoa pode usar o navegador pessoal.' : 'Only the person can use the personal browser.'
  if (server && server.trim()) return server
  return pt ? 'Não foi possível confirmar que é você. Tente de novo.' : 'Could not confirm it is you. Try again.'
}

export type UnlockOutcome = { ok: true } | { ok: false; code: string; sentence: string; openVault: boolean }
/** `silent`: the panel's own ask when it opens — the server answers it only for the person it can verify, never with a dialog. */
export type AskGrant = (opts?: { silent?: boolean }) => Promise<{ ok: true; personalGrant: string; expiresAt: number } | { ok: false; code: string; sentence: string }>

async function accessPost(body: unknown): Promise<Record<string, unknown>> {
  const response = await fetch('/api/vault/personal-browser', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })
  return await response.json() as Record<string, unknown>
}

/** The silent ask is a plain request (never the Vault client's password retry); the fallback button's ask is the Vault's. */
const askServer: AskGrant = async (opts) => {
  const r = (opts?.silent
    ? await accessPost({ silent: true })
    : await vaultPost<{ personalGrant: string; expiresAt: number }>('/api/vault/personal-browser', {})) as { ok?: unknown; personalGrant?: unknown; expiresAt?: unknown; code?: unknown; sentence?: unknown }
  if (r.ok === true && typeof r.personalGrant === 'string') return { ok: true, personalGrant: r.personalGrant, expiresAt: Number(r.expiresAt) || Date.now() + 3_600_000 }
  return { ok: false, code: String(r.code ?? 'failed'), sentence: String(r.sentence ?? '') }
}

/** The fallback button's proof (only ever drawn after a `vault-proof-fallback` answer). */
export async function requestPersonalGrant(ask: AskGrant = askServer, pt = false): Promise<UnlockOutcome> {
  const r = await ask()
  if (r.ok) { setPersonalGrant(r.personalGrant, r.expiresAt); return { ok: true } }
  return { ok: false, code: r.code, sentence: refusalSentence(r.code, r.sentence, pt), openVault: UNAVAILABLE.has(r.code) }
}

export type SilentOutcome = 'granted' | 'vault' | 'refused'

/**
 * BARRA-SEM-SENHA (owner 01/12, 07/12): opening the browser asks nobody for anything. The server grants the person
 * it identifies (this computer or the tailnet) and refuses the rest in words. `vault` is only a server that cannot
 * identify a local caller at all (no /proc: macOS, native Windows) — the one place the Vault is still offered.
 */
export async function requestPersonalGrantSilently(ask: AskGrant = askServer): Promise<SilentOutcome> {
  try {
    const r = await ask({ silent: true })
    if (!r.ok) return r.code === 'vault-proof-fallback' ? 'vault' : 'refused'
    setPersonalGrant(r.personalGrant, r.expiresAt)
    return 'granted'
  } catch { return 'refused' }
}

/** End the grant here and on the server (a "lock the browser again"). */
export async function revokePersonalGrant(): Promise<void> {
  const g = getPersonalGrant()
  clearPersonalGrant()
  if (!g) return
  try { await accessPost({ revoke: true, grant: g }) } catch { /* the server forgets it on restart anyway */ }
}
