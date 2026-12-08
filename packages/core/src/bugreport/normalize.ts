/**
 * normalize.ts — the first thing every bug-report text goes through, so that a pattern cannot be
 * dodged by spelling it with look-alike or invisible characters.
 *
 * PURE and runtime-neutral (Bun, browsers, Workers): no Buffer, no node APIs. The same file is
 * mirrored into the telemetry Worker.
 *
 * What it does, repeated until nothing changes (removing one thing can bring two others together:
 * `e` + zero width space + combining accent only composes once the space is gone):
 *  - strips ANSI escape sequences, so a coloured log reads like a plain one;
 *  - one line-break convention (`\r\n`, `\r`, U+2028, U+2029, U+0085 -> `\n`);
 *  - drops zero-width / bidi / tag / variation-selector characters, which carry no text and exist
 *    in a secret or an e-mail only to break a pattern;
 *  - drops C0/C1 control characters except `\n` and `\t`;
 *  - NFKC, which folds full-width `＠` / `．` / digits and circled forms onto their ASCII shape.
 *
 * It is lossy on purpose: a bug report is read, never reproduced byte for byte.
 */

const INVISIBLE =
  /[\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180B-\u180F\u200B-\u200F\u202A-\u202E\u2060-\u206F\u3164\uFE00-\uFE0F\uFEFF\uFFA0\uFFF9-\uFFFB\u{E0000}-\u{E007F}\u{E0100}-\u{E01EF}]/gu
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g

const ANSI = /(?:\u001B\[|\u009B)[0-?]*[ -/]*[@-~]|\u001B\][^\u0007\u001B]*(?:\u0007|\u001B\\)|\u001B[@-Z\\-_]/g
const MAX_PASSES = 4

/**
 * Unicode normalization reorders each run of combining marks, and that costs time quadratic in the
 * run's length (100 KB of `e` + two marks took 13 s). No language stacks more than a handful of marks
 * on one letter, so a run is cut at 8. This is the ONLY function allowed in front of a `normalize` call
 * in this folder; redactReport.test.ts greps for a bare one.
 */
export function squeezeMarks(text: string): string {
  return text.replace(/(\p{M}{8})\p{M}+/gu, '$1')
}

export function normalizeText(text: string): string {
  if (typeof text !== 'string' || text === '') return ''
  let out = text
  for (let pass = 0; pass < MAX_PASSES; pass++) {
    const next = squeezeMarks(
      out
        .replace(ANSI, '')
        .replace(/\r\n?|[\u2028\u2029\u0085]/g, '\n')
        .replace(INVISIBLE, '')
        .replace(CONTROL, ''),
    ).normalize('NFKC')
    if (next === out) break
    out = next
  }
  return out
}
