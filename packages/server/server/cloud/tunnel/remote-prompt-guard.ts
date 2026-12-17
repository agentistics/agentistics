/**
 * cloud/tunnel/remote-prompt-guard.ts — L-4: a prompt that arrives from afar never starts an assistant command.
 *
 * On harnesses whose prompt is typed into the TUI, a text opening with `!` or `/` (or a look-alike) runs a shell
 * or a slash command and walks around the closed body and the mode ceiling of `session.open`. This guard runs on
 * the remote paths ONLY (`open` = the virtual session.open, `composer` = the `prompt` verb of /api/fleet/act that
 * came through the tunnel); the local composer never calls it.
 *
 * Pure. It never logs, and nothing it returns carries the text but the normalized `text` it hands back.
 * Spec: leader/specs/l4-remote-prompt-guard-v1.md. Changing the table bumps REMOTE_PROMPT_TRIGGERS_VERSION.
 */
export const REMOTE_PROMPT_TRIGGERS_VERSION = 2

/** `answer` = the free text of the `approve` verb: typed into the panel like the composer, but one line only. */
export type PromptPath = 'open' | 'composer' | 'answer'
export type GuardCode = 'control' | 'bidi' | 'surrogate' | 'trigger'

/** Every first character that is a command, or might be, in a TUI composer we have not measured. */
const STRICT = '!/#&$:@>\\'

export interface PromptTriggers {
  /** The characters that open a command on this harness. */
  triggers: string
  /** How the text reaches the composer on `open`: a single submission (argv/flag) checks the first line only. */
  open: 'first' | 'every'
}

export const REMOTE_PROMPT_TRIGGERS: Readonly<Record<string, PromptTriggers>> = {
  claude: { triggers: '!/#&', open: 'first' },
  codex: { triggers: '!/', open: 'first' },
  gemini: { triggers: '!/', open: 'first' },
  opencode: { triggers: '!/', open: 'first' },
  copilot: { triggers: '!/', open: 'every' },
  antigravity: { triggers: STRICT, open: 'first' },
  kimi: { triggers: STRICT, open: 'every' },
  hermes: { triggers: STRICT, open: 'every' },
}
/** A harness outside the table is STRICT on every line: the permissive default is the bug. */
const OTHER: PromptTriggers = { triggers: STRICT, open: 'every' }

export type PromptGuardResult =
  | { ok: true; text: string }
  | { ok: false; code: GuardCode; line: number }

export const REMOTE_PROMPT_REFUSAL = {
  trigger: {
    pt: 'O texto começa com um comando do assistente; comandos não são aceitos de longe.',
    en: 'The text starts with an assistant command; commands are not accepted remotely.',
  },
  control: {
    pt: 'O texto tem caracteres de controle de terminal; não são aceitos de longe.',
    en: 'The text has terminal control characters; they are not accepted remotely.',
  },
} as const

/** The sentence for a refusal code (bidi and surrogate are control-like: same sentence). */
export function remotePromptSentence(code: GuardCode, lang: 'pt' | 'en' = 'en'): string {
  return REMOTE_PROMPT_REFUSAL[code === 'trigger' ? 'trigger' : 'control'][lang]
}

/** The audit detail: the class and the line, never the text. */
export const remotePromptAuditDetail = (code: GuardCode, line: number): string => `l4:${code}, line ${line}`

const LEADING = /^[\p{White_Space}\p{M}\p{Default_Ignorable_Code_Point}᠎ㅤﾠ﻿]+/u
const FOLD: Record<string, string> = { '⁄': '/', '∕': '/', '⧸': '/', 'ǃ': '!', '−': '-' }

function headOf(line: string): string | null {
  const rest = line.replace(LEADING, '')
  if (rest === '') return null
  const first = String.fromCodePoint(rest.codePointAt(0)!)
  const folded = FOLD[first] ?? first
  const n = folded.normalize('NFKC')
  const head = String.fromCodePoint(n.codePointAt(0) ?? 0)
  return FOLD[head] ?? head
}

const lineAt = (s: string, i: number): number => {
  let n = 1
  for (let k = 0; k < i; k++) {
    const c = s.charCodeAt(k)
    if (c === 0x0a || c === 0x2028 || c === 0x2029) n++
    else if (c === 0x0d) { if (s.charCodeAt(k + 1) !== 0x0a) n++ }
  }
  return n
}

export function remotePromptGuard(harness: string, text: string, path: PromptPath): PromptGuardResult {
  // 1. Refuse (never clean) what a terminal would act on.
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    if (c >= 0xd800 && c <= 0xdbff) {
      const d = text.charCodeAt(i + 1)
      if (d >= 0xdc00 && d <= 0xdfff) { i++; continue }
      return { ok: false, code: 'surrogate', line: lineAt(text, i) }
    }
    if (c >= 0xdc00 && c <= 0xdfff) return { ok: false, code: 'surrogate', line: lineAt(text, i) }
    if ((c < 0x20 && c !== 0x09 && c !== 0x0a && c !== 0x0d) || c === 0x7f || (c >= 0x80 && c <= 0x9f)) return { ok: false, code: 'control', line: lineAt(text, i) }
    if ((c >= 0x202a && c <= 0x202e) || (c >= 0x2066 && c <= 0x2069)) return { ok: false, code: 'bidi', line: lineAt(text, i) }
  }
  // 2. One kind of line break; this is what gets delivered.
  const normalized = text.replace(/\r\n/g, '\n').replace(/[\r\u2028\u2029]/g, '\n')
  // 4. Check heads.
  const table = Object.hasOwn(REMOTE_PROMPT_TRIGGERS, harness) ? REMOTE_PROMPT_TRIGGERS[harness]! : OTHER
  // An answer is typed into a dialog: a line break would submit it and start another line.
  if (path === 'answer') { const k = normalized.indexOf('\n'); if (k >= 0) return { ok: false, code: 'control', line: lineAt(text, k) } }
  const everyLine = path !== 'open' || table.open === 'every'
  const lines = normalized.split('\n')
  let seenFirst = false
  for (let i = 0; i < lines.length; i++) {
    const head = headOf(lines[i]!)
    if (head === null) continue
    if (seenFirst && !everyLine) break
    const first = !seenFirst
    seenFirst = true
    // v2: on `open` the text is an argv element; a leading `-` is a flag of the CLI (bypass, --settings), on every harness.
    if (path === 'open' && first && head === '-') return { ok: false, code: 'trigger', line: i + 1 }
    if (table.triggers.includes(head)) return { ok: false, code: 'trigger', line: i + 1 }
  }
  return { ok: true, text: normalized }
}

/**
 * The remote session.open TITLE is refused (never cleaned) when a terminal or a reader would act on it:
 * C0 but \t, DEL, C1, bidi, and every line break (a title is one line). Class and line only, never the text.
 */
export function remoteTitleGuard(title: string): { ok: true } | { ok: false; code: 'control' | 'bidi'; line: number } {
  for (let i = 0; i < title.length; i++) {
    const c = title.charCodeAt(i)
    if ((c >= 0x202a && c <= 0x202e) || (c >= 0x2066 && c <= 0x2069)) return { ok: false, code: 'bidi', line: lineAt(title, i) }
    if ((c < 0x20 && c !== 0x09) || c === 0x7f || (c >= 0x80 && c <= 0x9f) || c === 0x2028 || c === 0x2029) return { ok: false, code: 'control', line: lineAt(title, i) }
  }
  return { ok: true }
}

/**
 * The remote session.open MODEL becomes `--model <value>` in the CLI's argv, and a yargs parser reads a value that starts
 * with `-` as a FLAG (`--auto`, `--yolo`, `--mdns`). Refused when the head (after the same white-space/invisible strip, NFKC
 * and dash fold as the prompt) is `-`, and when any character is outside [A-Za-z0-9._:/@+-]. The value is never logged.
 */
export function remoteModelGuard(model: string): boolean {
  if (headOf(model) === '-') return false
  return /^[A-Za-z0-9._:/@+-]{1,128}$/.test(model) && !model.startsWith('-')
}
