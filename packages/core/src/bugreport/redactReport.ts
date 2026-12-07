/**
 * redactReport.ts — the four-layer redaction a bug report goes through before it is shown, stored
 * or sent. It composes what the repo already has; it adds only the last layer.
 *
 *   0. `normalizeText`       — fold look-alike and invisible characters (so no layer can be dodged)
 *   1. `redactSecrets`       — credentials by shape and by `KEY=value` name (core/redact.ts), then
 *                              `redactStrictSecrets` (strictSecrets.ts): the stricter rules only text
 *                              that leaves the machine can afford (short passwords, `-u user:pass`, ...)
 *   2. the vault scrubber    — the exact VALUES of secrets the person granted, injected by the
 *                              caller (`opts.scrub`); the vault package is not a dependency of core
 *   3. `redactSignedUrls`    — what `sanitizeUpgradeText` adds for secrets (core/redact.ts)
 *   4. `redactPersonal`      — e-mail, IP, internal host, URL credential/query, absolute path
 *
 * The home-folder swap of `sanitizeUpgradeText` (`/home/ana` -> `~`) is NOT run here: it would cut a
 * folder name with spaces in half before layer 4 saw the whole path, and it rewrites public URLs.
 * Layer 4 replaces every home path itself.
 *
 * The passes repeat until the text stops changing, because replacing one thing can bring two others
 * together. The result is a fixed point: `redactReport(redactReport(x))` equals `redactReport(x)`,
 * so a receiver running the same code accepts what the app produced.
 *
 * PURE: no disk, no network, no clock.
 */
import { redactSecrets, redactSignedUrls } from '../redact'
import { normalizeText } from './normalize'
import { redactPersonal } from './redactPersonal'
import { redactStrictSecrets } from './strictSecrets'

export interface RedactOptions {
  /** Layer 2: replaces the exact values of granted vault secrets. Absent when there is no vault. */
  scrub?: (text: string) => string
  /** The machine's own home folder, when it is not under `/home` or `/Users`. */
  home?: string
}

const MAX_PASSES = 6

const secretRules = (text: string): string => redactStrictSecrets(redactSecrets(text))

/**
 * In a JSON-escaped log the line break is the two characters `\n`, and its `n` glues itself to the
 * token that opens the next line (`\nghp_...`), so no word-boundary rule fires. The rules run as they
 * are first (a PEM block needs its `\n` intact), then again with a control character after each escape.
 */
function secretsAcrossEscapes(text: string): string {
  const out = secretRules(text)
  if (!/\\[nrt]/.test(out)) return out
  return secretRules(out.replace(/\\[nrt]/g, '$&\u0001')).replace(/\u0001/g, '')
}

/** Layers 1 and 3: every secret rule a report is held to. A receiver checks with this one. */
export function redactReportSecrets(text: string): string {
  return redactSignedUrls(secretsAcrossEscapes(text))
}

export function redactReport(text: string, opts: RedactOptions = {}): string {
  if (typeof text !== 'string' || text === '') return ''
  const pass = (t: string): string => {
    let out = secretsAcrossEscapes(normalizeText(t))
    if (opts.scrub) out = opts.scrub(out)
    return redactPersonal(redactSignedUrls(out), { home: opts.home })
  }
  let out = pass(text)
  for (let i = 1; i < MAX_PASSES; i++) {
    const next = pass(out)
    if (next === out) break
    out = next
  }
  return out
}
