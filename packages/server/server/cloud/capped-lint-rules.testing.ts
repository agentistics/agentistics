/**
 * The patterns both capped-body lints share (cloud/** and every other server module that talks to the Cloud).
 *
 * A heuristic, on purpose: the behaviour tests cover the readers; this closes the usual ways of writing an unbounded read.
 * STAYS OUT (named, not hidden): `for await (… of res.body)` (the tunnel's loopback SSE stream does exactly that, bounded by its own MAX_SSE_PENDING), a helper that is handed a `Response` by a caller and lives in a file that never imports the
 * Cloud, a body reached through an alias of an alias (`const r = res; const j = r.json`), and `eval`-style access. A file
 * that does none of the above and still slips through is caught by the behaviour tests, not by this grep.
 */
const NAMES = 'json|text|arrayBuffer|bytes|blob|formData'

/** A body read that bypasses `capped-body.ts`. */
export const UNBOUNDED_READS: readonly RegExp[] = [
  new RegExp(`\\.(?:${NAMES})\\s*\\(\\s*\\)`), // res.json()
  new RegExp(`\\[\\s*['"\`](?:${NAMES})['"\`]\\s*\\]`), // res['json']()
  new RegExp(`\\{[^}]*\\b(?:${NAMES})\\b[^}]*\\}\\s*=\\s*(?:await\\s+)?(?:res|resp|response|reply)\\s*(?:[;)\\n]|$)`, 'i'), // const { json } = res
  /\breadableStreamTo\w+/, // Bun.readableStreamToText(res.body)
  /\.getReader\s*\(/, // a hand-rolled reader has no cap
]

export const readsUnbounded = (src: string): boolean => UNBOUNDED_READS.some((r) => r.test(src))

/** A file that reaches the Cloud: static or DYNAMIC import of a cloud/ module, any `@agentistics/contract` subpath, or the client. */
export const TALKS_TO_CLOUD = new RegExp(
  [
    `(?:from|import\\s*\\()\\s*['"](?:\\.\\.?/)+cloud/`,
    `(?:from|import\\s*\\()\\s*['"]@agentistics/contract(?:/[^'"]*)?['"]`,
    '\\bMachineClient\\b',
    '\\bcloudFetch\\b',
  ].join('|'),
)
