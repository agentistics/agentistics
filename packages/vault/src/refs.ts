/**
 * refs.ts — PURE. The three places a `vault://` reference can name (CLOUD.COFRE §4, motor slice M.1).
 *
 *   vault://org.<name>   the organization's vault (only by the full name)
 *   vault://ws.<name>    the vault of the machine's workspace (only by the full name)
 *   vault://me.<name>    the personal vault, explicitly
 *   vault://<name>       the personal vault — what every reference written before M.1 means, unchanged
 *
 * `org.`, `ws.` and `me.` are RESERVED prefixes, checked on the NORMALISED key (`refKey`) so `ORG.x`,
 * `Org x`… cannot slip past. A personal item may not be created or renamed into one; an item that
 * already carried one before M.1 loses its short name and is reachable only as `vault://me.<key>`
 * (so `vault://org.x` can never mean anything but the organization's `x`).
 *
 * Environment variables (the rule, deterministic and documented in docs/security.md §7a):
 *   personal  `VAULT_<KEY>[_<FIELD>]`, upper-cased, every run of non [A-Z0-9_] and `_` collapsed to ONE `_`
 *             (`envNameFor`, unchanged) — so a personal variable NEVER contains `__`.
 *   org / ws  `VAULT_ORG__<REST>` / `VAULT_WS__<REST>` — the place, then a DOUBLE underscore, then the rest
 *             of the key normalised the same way. The double separator is what no personal variable can
 *             produce, so `vault://org.x` (`VAULT_ORG__X`) and a personal `org-x` (`VAULT_ORG_X`) never meet.
 *             Two remote keys that still land on one variable make the grant refuse (`grant-env-clash`).
 */

export type RemotePlace = 'org' | 'ws'
export type RefPlace = RemotePlace | 'me'
export const RESERVED_REF_PLACES: readonly RefPlace[] = ['org', 'ws', 'me']

/** A reference key from a name: `Banco Itaú` → `banco-itau` (what `vault://` carries). */
export function refKey(name: string): string {
  const k = name.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9_.-]+/g, '-').replace(/^-+|-+$/g, '')
  return (k || 'secret').slice(0, 100)
}

/** The reserved place a normalised key starts with (`org.x` → `org`), or null. */
export function reservedPlaceOf(key: string): RefPlace | null {
  for (const p of RESERVED_REF_PLACES) if (key.startsWith(`${p}.`)) return p
  return null
}

/** Would this personal item NAME normalise into a reserved prefix? (The doors refuse such a name.) */
export function isReservedName(name: string): boolean { return reservedPlaceOf(refKey(name)) !== null }

/** The sentence every door shows when a personal name is refused for its prefix. */
export const RESERVED_NAME_SENTENCE = {
  en: 'Names starting with "org.", "ws." or "me." are reserved for the organization, workspace and personal references. Choose another name.',
  pt: 'Nomes que começam com "org.", "ws." ou "me." são reservados para as referências da organização, do workspace e do cofre pessoal. Escolha outro nome.',
} as const

/**
 * The reference(s) of a personal item whose (already de-duplicated) key is `key`: `ref` is the one the grant
 * shows, `alias` the explicit `vault://me.<key>` form that names the same item. A key that is itself
 * reserved (an item from before M.1) gets ONLY the `me.` form.
 */
export function personalRefs(key: string): { ref: string; alias: string | null } {
  return reservedPlaceOf(key) !== null ? { ref: `vault://me.${key}`, alias: null } : { ref: `vault://${key}`, alias: `vault://me.${key}` }
}

/** The env var of an org/ws key (`org.stripe-prod` → `VAULT_ORG__STRIPE_PROD`). */
export function remoteEnvName(place: RemotePlace, rest: string): string {
  const body = rest.toUpperCase().replace(/[^A-Z0-9_]/g, '_').replace(/_+/g, '_')
  return `VAULT_${place.toUpperCase()}__${body}`
}

/** One entry of `GET /v1/vault/names` (contract 1.18.0, `VaultNames`), validated. Never a value. */
export interface RemoteVaultName { id: string; place: RemotePlace; name: string; ref: string; kind: string }

const REMOTE_ID = /^vk_[A-Za-z0-9_-]{1,64}$/
const REMOTE_REF = /^vault:\/\/(org|ws)\.([a-z0-9_.-]{1,100})$/

/**
 * A Cloud-written label reaches the model's briefing and the confirmation prompt: line breaks, other
 * control characters, zero-width marks, bidi overrides/isolates, soft hyphen, variation selectors and the tag block (ASCII smuggling) become ONE space (never a new line).
 */
const UNSAFE_TEXT = /[\u0000-\u001f\u007f-\u009f\u00ad\u034f\u061c\u180e\u2028\u2029\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufe00-\ufe0f\ufeff\u{e0000}-\u{e007f}]+/gu
const plainText = (s: string): string => s.replace(UNSAFE_TEXT, ' ').replace(/ {2,}/g, ' ').trim()
/** Cut by code point, never through a surrogate pair. */
const cut = (s: string, n: number): string => Array.from(s).slice(0, n).join('').trim()

/**
 * The Cloud's answer → the entries this machine will offer. Total and strict: an entry whose id, place or
 * reference does not have the contract's shape, or whose reference names another place than `place`, is
 * DROPPED (never repaired); a repeated id keeps the first. Anything that is not the contract's object → [].
 */
export function parseVaultNames(raw: unknown): RemoteVaultName[] {
  const keys = raw && typeof raw === 'object' ? (raw as { keys?: unknown }).keys : undefined
  if (!Array.isArray(keys)) return []
  const out: RemoteVaultName[] = []
  const seen = new Set<string>()
  for (const k of keys.slice(0, 500)) {
    if (!k || typeof k !== 'object') continue
    const o = k as Record<string, unknown>
    if (typeof o.id !== 'string' || !REMOTE_ID.test(o.id) || seen.has(o.id)) continue
    if (o.place !== 'org' && o.place !== 'ws') continue
    const m = typeof o.ref === 'string' ? REMOTE_REF.exec(o.ref) : null
    if (!m || m[1] !== o.place) continue
    const name = (typeof o.name === 'string' ? cut(plainText(o.name), 120) : '') || m[2]!
    seen.add(o.id)
    out.push({ id: o.id, place: o.place, name, ref: o.ref as string, kind: typeof o.kind === 'string' ? cut(plainText(o.kind), 40) || 'env' : 'env' })
  }
  return out
}

/** The env var a validated remote entry becomes, from its reference (never from the Cloud's `envKey`). */
export function remoteEnvOf(n: Pick<RemoteVaultName, 'place' | 'ref'>): string {
  return remoteEnvName(n.place, n.ref.slice(`vault://${n.place}.`.length))
}
