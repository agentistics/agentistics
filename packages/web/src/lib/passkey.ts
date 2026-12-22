/**
 * VAULT.PERSONAL §7 — the phone's passkey, browser side. Registration sends what the browser already
 * decodes (`getPublicKey()` SPKI, `getPublicKeyAlgorithm()`, `getAuthenticatorData()`), so the service
 * needs no CBOR parser; `attestation: 'none'`, `userVerification: 'required'`. The service verifies
 * everything (vault/webauthn.ts); this module only drives `navigator.credentials` and encodes bytes.
 */
import { vaultGet, vaultPost, type Reply } from './vaultApi'

export const b64urlEncode = (b: ArrayBuffer | Uint8Array): string => {
  const u = b instanceof Uint8Array ? b : new Uint8Array(b)
  let s = ''
  for (const x of u) s += String.fromCharCode(x)
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}
export const b64urlBytes = (s: string): Uint8Array<ArrayBuffer> => {
  const b = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4))
  const out = new Uint8Array(new ArrayBuffer(b.length))
  for (let i = 0; i < b.length; i++) out[i] = b.charCodeAt(i)
  return out
}

/** PURE. Can this page use a passkey at all? (WebAuthn exists only in a secure context.) */
export function passkeySupport(w: { isSecureContext?: boolean; PublicKeyCredential?: unknown }): 'ok' | 'insecure' | 'unsupported' {
  if (!w.isSecureContext) return 'insecure'
  return w.PublicKeyCredential ? 'ok' : 'unsupported'
}

export interface MobileState { passkeys: { id: string; label: string; rpId: string; createdAt: string }[]; codeReveal: boolean; loopback: boolean; devices?: { id: string; label: string; createdAt: string }[] }
export const mobileState = () => vaultGet<MobileState>('/api/vault/personal/mobile')
// COFRE.DISPOSITIVOS-POR-APARELHO: "here" is THIS browser's own credential, never "some passkey exists for
// this host" (every device of one host shares the rpId, so the old rule made the 2nd device look enrolled).
const LOCAL_PASSKEY_KEY = 'agentistics.vault.passkeyId'
/** The credential id this browser enrolled (guarded: a private window makes the accessor throw). */
export function readLocalPasskeyId(): string | null {
  try { return window.localStorage.getItem(LOCAL_PASSKEY_KEY) || null } catch { return null }
}
export function writeLocalPasskeyId(id: string | null): void {
  try { if (id) window.localStorage.setItem(LOCAL_PASSKEY_KEY, id); else window.localStorage.removeItem(LOCAL_PASSKEY_KEY) } catch { /* private window */ }
}
/** PURE. Does the server still hold the credential THIS browser enrolled? */
export function holdsLocalPasskey(ids: readonly string[] | undefined, localId: string | null): boolean {
  return Boolean(localId && ids?.includes(localId))
}
/**
 * PURE. An assertion identifies THIS device only when the server still knows the credential AND the
 * browser says the authenticator is the device's own (`authenticatorAttachment === 'platform'`). A
 * `cross-platform` answer (QR / "use a phone", a security key) or a missing attachment (older
 * browsers) proves nothing about this device and is never remembered — failing safe leaves the
 * enrol card visible, which is recoverable; a wrong "this device" is not.
 */
export function rememberLocalCredential(state: { passkeyIds?: readonly string[] }, assertionId: string, attachment: string | null | undefined): string | null {
  if (attachment !== 'platform') return null
  return holdsLocalPasskey(state.passkeyIds, assertionId) ? assertionId : null
}
/**
 * Recover an older enrolment using the existing button's gesture. This only remembers a UI hint;
 * every vault action still needs its own server-verified assertion. Never send an empty allow list
 * (that would ask for unrelated discoverable credentials).
 */
export async function recoverLocalPasskey(state: { passkeyIds?: readonly string[] }, rpId: string): Promise<'remembered' | 'absent' | 'cancelled'> {
  if (!state.passkeyIds?.length) return 'absent'
  let cred: PublicKeyCredential | null
  try {
    cred = await navigator.credentials.get({
      publicKey: {
        challenge: crypto.getRandomValues(new Uint8Array(32)), rpId, userVerification: 'required', timeout: 60_000,
        allowCredentials: localFirst(state.passkeyIds.map(id => ({ id })), readLocalPasskeyId())
          .map(({ id }) => ({ type: 'public-key' as const, id: b64urlBytes(id) })),
        // Ask for this device's own authenticator so Chrome does not open the QR / "use a phone" dialog.
        hints: ['client-device'],
      } as PublicKeyCredentialRequestOptions,
    }) as PublicKeyCredential | null
  } catch (error) {
    // NotAllowedError also means no matching credential on a new device. Continue to the
    // separate creation confirmation; its excludeCredentials prevents duplicate enrolment.
    if (error instanceof Error && error.name === 'NotAllowedError') return 'absent'
    return 'cancelled'
  }
  if (!cred) return 'absent'
  // Another authenticator's credential (QR / a phone / a key) is not this device: enrol continues.
  if (cred.authenticatorAttachment !== 'platform') return 'absent'
  const id = rememberLocalCredential(state, b64urlEncode(cred.rawId), cred.authenticatorAttachment)
  if (!id) return 'cancelled'
  writeLocalPasskeyId(id)
  return 'remembered'
}
/** PURE. Does THIS browser hold its own passkey for this host (its id stored here AND matched in the server list)? */
export function hasPasskeyHere(s: MobileState | null, host: string, localId: string | null = readLocalPasskeyId()): boolean {
  return holdsLocalPasskey(s?.passkeys.filter(p => p.rpId === host).map(p => p.id), localId)
}
/** PURE. This browser's credential first: it is the one the device's own authenticator (Touch ID, Hello) answers. */
export function localFirst<T extends { id: string }>(allow: readonly T[], localId: string | null): T[] {
  return [...allow].sort((a, b) => Number(b.id === localId) - Number(a.id === localId))
}
/** PURE. Computer or phone, from the platform hints / user agent — never from where the page was opened. */
export function deviceKind(n: { userAgent?: string; platform?: string; maxTouchPoints?: number; userAgentData?: { mobile?: boolean } }): 'phone' | 'computer' {
  if (typeof n.userAgentData?.mobile === 'boolean') return n.userAgentData.mobile ? 'phone' : 'computer'
  const ua = n.userAgent ?? ''
  if (/iPhone|iPod|Android.+Mobile|Mobile.+Firefox|Windows Phone/i.test(ua)) return 'phone'
  return 'computer'
}

export const setCodeReveal = (enabled: boolean, code?: string) => vaultPost<{ codeReveal: boolean }>('/api/vault/personal/mobile/code-reveal', { enabled, ...(code ? { code } : {}) })
export const removePasskey = (id: string, code?: string) => vaultPost('/api/vault/personal/mobile/passkeys/remove', { id, ...(code ? { code } : {}) })

// Registering a phone is two halves on two devices since §10 — see `phoneVault.ts` (`requestEnrol` → `enrolPasskey`).

/**
 * One phone gesture for ONE action on ONE target → a single-use token the next call carries. The begin
 * may ask the code (the read grant); the caller passes it.
 */
export async function phoneGesture(action: string, target: string, code?: string): Promise<Reply<{ gestureToken: string }>> {
  const b = await vaultPost<{ challengeId: string; challenge: string; allowCredentials: string[]; rpId: string }>('/api/vault/personal/mobile/assert/begin', { action, target, ...(code ? { code } : {}) })
  if (!b.ok) return b
  let cred: PublicKeyCredential | null
  try {
    cred = await navigator.credentials.get({
      publicKey: { challenge: b64urlBytes(b.challenge), rpId: b.rpId, allowCredentials: localFirst(b.allowCredentials.map(id => ({ id })), readLocalPasskeyId()).map(({ id }) => ({ type: 'public-key' as const, id: b64urlBytes(id) })), userVerification: 'required', timeout: 60_000 },
    }) as PublicKeyCredential | null
  } catch { cred = null }
  if (!cred) return { ok: false, code: 'passkey-cancelled', sentence: '', status: 0 }
  const r = cred.response as AuthenticatorAssertionResponse
  const credentialId = b64urlEncode(cred.rawId)
  const result = await vaultPost<{ gestureToken: string }>('/api/vault/personal/mobile/assert/finish', {
    challengeId: b.challengeId, credentialId, clientDataJSON: b64urlEncode(r.clientDataJSON),
    authenticatorData: b64urlEncode(r.authenticatorData), signature: b64urlEncode(r.signature),
  })
  const localId = rememberLocalCredential({ passkeyIds: b.allowCredentials }, credentialId, cred.authenticatorAttachment)
  if (result.ok && localId) writeLocalPasskeyId(localId)
  return result
}
