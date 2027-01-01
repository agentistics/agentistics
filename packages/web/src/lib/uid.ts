/**
 * The web's one way to mint an id.
 *
 * `crypto.randomUUID` only exists in a secure context (https or localhost). The app is also opened
 * over plain http through a LAN/Tailscale IP, where calling it throws — that is what stopped every
 * send with "Could not save in this browser". `crypto.getRandomValues` works in both, so the
 * fallback builds the same UUID v4 from it. `uid.lint.test.ts` keeps `randomUUID` inside this file.
 */
export function randomId(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  bytes[6] = (bytes[6]! & 0x0f) | 0x40 // version 4
  bytes[8] = (bytes[8]! & 0x3f) | 0x80 // RFC 4122 variant
  const hex = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}
