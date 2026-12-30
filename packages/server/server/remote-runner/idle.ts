/**
 * remote-runner/idle.ts — PURE: when is a remote execution idle enough to suspend?
 *
 * DESIGN (r6). Every signal derived from the pty frame — `working`, `waiting`, a "confirmed" turn end — is forgeable by any
 * process of the sandbox: it runs as the harness's uid and can write a byte to the pane's tty. Rounds 3 to 5 traded one hole for
 * another by moving which frame signal reset the 60 minutes. So the 60-minute rule no longer reads the frame at all:
 *   - its clock is `lastOutsideEventAt`: the newest of (a) a model call the credential relay (`relay.ts`) forwarded to the LLM
 *     provider — POST `/p/anthropic/v1/messages` or `/p/gemini/…:generateContent|streamGenerateContent` — that came back 2xx,
 *     and (b) an approved viewer being connected. Both are observed OUTSIDE the sandbox's reach: the relay holds the only mTLS
 *     credential, and only the owner's approved viewer passes the tunnel handshake (§6).
 *   - 60 minutes with neither, and no viewer now → `hard`, whatever the frame says and wherever the CPU comes from. A real
 *     `working` turn calls the model all the time (Claude's longest tool runs 10 minutes), so it is never cut; a pane scribbled
 *     into `working` forever, a forged turn end and a `waiting-approval` flicker no longer buy a single minute. A real turn that
 *     ends (or stops on an approval) right after its last call gives the person 60 minutes from THAT call.
 *   - the 5-minute quiet rule is unchanged (it still reads `waitingForPerson` from the frame: forging it can only make the
 *     execution suspend SOONER, or hold it up to the 60-minute rule, which the frame cannot touch).
 * ACCEPTED RISK, recorded: a sandbox process can itself POST a tiny `/v1/messages` through the relay (the proxy adds the person's
 * credential). Forging activity therefore costs the person's tokens at least once every 60 minutes; that costs money and shows in
 * their consumption. Free calls (`count_tokens`, `countTokens`, `GET /v1/models`) and non-2xx answers do not count.
 * With no relay (a plain-HTTP proxy, development only) there is no model signal: the 60 minutes run from the last viewer.
 *
 * An execution is IDLE when, for 5 minutes in a row, all three hold:
 *   1. the harness waits for the person (end of turn, a question or an approval);
 *   2. the CPU of the process tree (without agentop and the harness) is below 0.02 vCPU, and the total below 0.05;
 *   3. there is no child process beyond the harness and the base MCPs: a dev server, a test run, a build or a
 *      `watch` is activity, and "waiting" is not "stopped".
 * Or (§3.3, `hard`): 60 minutes with no outside event (above) and no viewer connected; the resume lists the processes lost.
 *
 * The measurement is INJECTED (`IdleSample`); the clock is the sample's own `at`, so a fake clock drives it.
 */

export const IDLE_MS = 5 * 60_000
export const HARD_IDLE_MS = 60 * 60_000
/** vCPU of the tree without agentop and the harness. */
export const TREE_CPU_MAX = 0.02
/** vCPU of everything. */
export const TOTAL_CPU_MAX = 0.05

export interface IdleSample {
  /** ms epoch of the measurement. */
  at: number
  /** The harness is at the end of a turn, asking, or waiting on an approval. */
  waitingForPerson: boolean
  /** vCPU used by the process tree excluding agentop and the harness. */
  treeCpu: number
  /** vCPU used by every process. */
  totalCpu: number
  /** Command lines of the child processes beyond the harness and the base MCPs. */
  children: readonly string[]
  /** The busiest processes of the machine, whatever role they play (an MCP included), as `cmd [0.09 vCPU]`; named on the `hard` suspension. */
  active?: readonly string[]
  /** ms epoch of the last event seen from OUTSIDE the sandbox: a 2xx model call through the relay, or a viewer connected. Never the frame. */
  lastOutsideEventAt: number
  /** Is a viewer connected to this execution? */
  viewerConnected: boolean
}

export type IdleVerdict =
  | { idle: false; /** What keeps it alive, for the screen ("running in the background: bun test"). */ busy: string[] }
  | { idle: true; reason: 'quiet' | 'hard'; /** Processes that will not survive the suspension (always listed for `hard`). */ lost: string[] }

export interface IdleOptions {
  idleMs?: number
  hardMs?: number
  treeCpuMax?: number
  totalCpuMax?: number
}

/** The three conditions of one sample, and what holds the execution up when one fails. */
export function quietNow(s: IdleSample, o: IdleOptions = {}): { quiet: boolean; busy: string[] } {
  const busy: string[] = []
  if (!s.waitingForPerson) busy.push('harness working')
  if (!(s.treeCpu < (o.treeCpuMax ?? TREE_CPU_MAX)) || !(s.totalCpu < (o.totalCpuMax ?? TOTAL_CPU_MAX))) busy.push('cpu')
  for (const c of s.children) busy.push(c)
  return { quiet: busy.length === 0, busy }
}

export interface IdleDetector {
  observe(s: IdleSample): IdleVerdict
  /** Forget the quiet streak (a prompt arrived, a viewer sent input). */
  reset(): void
}

export function createIdleDetector(o: IdleOptions = {}): IdleDetector {
  const idleMs = o.idleMs ?? IDLE_MS
  const hardMs = o.hardMs ?? HARD_IDLE_MS
  let quietSince: number | null = null
  return {
    reset() { quietSince = null },
    observe(s) {
      // The 60-minute rule first: it holds even when a background process (or CPU the filters hide) keeps the quiet streak from
      // ever starting, and it reads nothing the sandbox can forge — not the frame, not the CPU's owner.
      if (!s.viewerConnected && s.at - s.lastOutsideEventAt >= hardMs) {
        return { idle: true, reason: 'hard', lost: s.children.length > 0 ? [...s.children] : [...(s.active ?? [])] }
      }
      const q = quietNow(s, o)
      if (!q.quiet) { quietSince = null; return { idle: false, busy: q.busy } }
      quietSince ??= s.at
      return s.at - quietSince >= idleMs ? { idle: true, reason: 'quiet', lost: [] } : { idle: false, busy: [] }
    },
  }
}
