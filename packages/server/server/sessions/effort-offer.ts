/**
 * effort-offer.ts — PURE. Which reasoning efforts a harness's picker may OFFER on THIS machine.
 *
 * A spawn spec lists the efforts its CLI/protocol knows (`efforts`), but some only exist from a version on
 * (`effortSince`: opencode's ACP `effort` select appears in 2.2.5; 1.x states none and would ignore the value). The
 * picker then shows the efforts only when the installed version is at least that — a version that cannot be read
 * counts as "not proven", so the picker is absent rather than showing a control that may do nothing.
 */

/** Numeric dotted compare of the leading `a.b.c` of each; missing parts are 0. `null` when either has no digits. */
export function versionAtLeast(version: string, minimum: string): boolean | null {
  const parts = (v: string) => /^v?(\d+(?:\.\d+)*)/.exec(v.trim())?.[1]?.split('.').map(Number) ?? null
  const a = parts(version)
  const b = parts(minimum)
  if (!a || !b) return null
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0)
    if (diff !== 0) return diff > 0
  }
  return true
}

export function effortsOffered(spec: { efforts?: string[]; effortSince?: string }, installedVersion: string | undefined): string[] {
  const efforts = spec.efforts ?? []
  if (!spec.effortSince) return efforts
  return installedVersion && versionAtLeast(installedVersion, spec.effortSince) === true ? efforts : []
}
