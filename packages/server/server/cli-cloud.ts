/**
 * `agentop cloud login | status | logout` — pairing this machine with Agentistics Cloud.
 *
 *   agentop cloud --help   (the verbs are `CLOUD_VERBS` below: one table for the dispatcher and the help)
 *
 * This process is a vault CLIENT: it holds no key and no token. It resolves the Cloud URL, asks the
 * running service (`vault.sock`, cloud/ops.ts) and prints the answer. Exit 0 only when the command
 * did what it was asked (`status`: connected).
 */
import { hostname } from 'node:os'
import { pollUntilFinal } from './cloud/client'
import { CALLBACK_HINT_MS, detectOs, planLogin, type LoginEnv } from './cloud/login-env'
import type { LoopbackListener } from './cloud/loopback'
import { resolveAccountUrl, resolveCloudUrl } from './cloud/url'
import { cloudVisible } from './cloud/launch'
import type { CloudReply } from './cloud/ops'
import { parsePasskeyArgs, recoverWithChoice, runPasskey, stdinLines, type PasskeyCommand } from './cli-passkey'

export type CloudCommand =
  | { kind: 'help' }
  | { kind: 'login'; name?: string; device: boolean }
  | { kind: 'status' }
  | { kind: 'logout'; local: boolean }
  | { kind: 'forget' }
  | { kind: 'machine-key'; verb: 'rotate' | 'revert' }
  | { kind: 'tunnel'; verb: 'status' | 'on' | 'off' }
  | { kind: 'viewers'; verb: ViewersVerb; args: readonly string[] }
  | { kind: 'keys'; verb: 'setup' | 'recover' | 'status' | 'words' }
  | { kind: 'passkey'; cmd: PasskeyCommand }
  | { kind: 'error'; message: string }

export interface CloudVerb {
  /** What is typed after `agentop cloud`. */
  words: readonly string[]
  /** The same, with its options, as `--help` prints it. */
  usage: string
  summary: string
  /** Arguments after `words` that are valid for this verb (keeps the table honest, see the test). */
  example: readonly string[]
  /** null = these arguments are not this verb's. */
  parse: (rest: readonly string[]) => CloudCommand | null
}

const bare = (cmd: CloudCommand) => (rest: readonly string[]) => (rest.length === 0 ? cmd : null)
const keys = (verb: 'setup' | 'recover' | 'status' | 'words', summary: string): CloudVerb =>
  ({ words: ['keys', verb], usage: `keys ${verb}`, summary, example: [], parse: bare({ kind: 'keys', verb }) })
const tunnel = (verb: 'status' | 'on' | 'off', summary: string): CloudVerb =>
  ({ words: ['tunnel', verb], usage: `tunnel ${verb}`, summary, example: [], parse: bare({ kind: 'tunnel', verb }) })
/** V1V.7 (E12): who may reach this computer through the tunnel. `n` = how many arguments the verb takes. */
export type ViewersVerb = 'list' | 'revoke' | 'pair' | 'reveal' | 'confirm' | 'cancel' | 'untrust' | 'pending' | 'offer' | 'sync'
const viewers = (verb: ViewersVerb, args: string, n: number, summary: string, example: readonly string[]): CloudVerb => ({
  words: ['viewers', verb], usage: `viewers ${verb}${args}`, summary, example,
  parse: (rest) => (rest.length === n && rest.every((a) => a.length > 0 && a.length <= 4096) ? { kind: 'viewers', verb, args: [...rest] } : null),
})
const passkey = (verb: PasskeyCommand['verb'], args: string, summary: string, example: readonly string[] = []): CloudVerb => ({
  words: ['backup', 'passkey', verb], usage: `backup passkey ${verb}${args}`, summary, example,
  parse: (rest) => { const cmd = parsePasskeyArgs([verb, ...rest]); return cmd ? { kind: 'passkey', cmd } : null },
})

function parseLogin(rest: readonly string[]): CloudCommand | null {
  let name: string | undefined
  let device = false
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === '--device') device = true
    else if (rest[i] === '--name' && rest[i + 1]?.trim() && name === undefined) name = rest[++i]
    else return null
  }
  return { kind: 'login', device, ...(name !== undefined ? { name } : {}) }
}

/** Every verb of `agentop cloud`: the dispatcher reads this table and `--help` prints it. */
export const CLOUD_VERBS: readonly CloudVerb[] = [
  { words: ['login'], usage: 'login [--name <machine name>] [--device]', summary: 'Sign this machine in to Agentistics Cloud through your browser (it comes back to a one-shot 127.0.0.1 address); --device: with a code instead, approved in any browser on any device.', example: ['--name', 'box', '--device'], parse: parseLogin },
  { words: ['status'], usage: 'status', summary: 'Show whether this machine is connected, and as what.', example: [], parse: bare({ kind: 'status' }) },
  { words: ['logout'], usage: 'logout [--local]', summary: 'Disconnect this machine (--local: forget the credential without telling the Cloud).', example: ['--local'], parse: (rest) => (rest.length === 0 || (rest.length === 1 && rest[0] === '--local') ? { kind: 'logout', local: rest.length === 1 } : null) },
  tunnel('status', 'Show whether remote access is connected, how many viewers are on it and the last error.'),
  tunnel('on', 'Turn remote access on for this computer (it also needs to be on in the Cloud). Off by default.'),
  tunnel('off', 'Turn remote access off for this computer: the tunnel closes at once.'),
  viewers('list', '', 0, 'List the browsers and phones approved to reach this computer, the trusted machines and the open pairings.', []),
  viewers('revoke', ' <viewer id>', 1, 'Remove an approved viewer: its channels close now and your trusted machines are told.', ['v-1']),
  viewers('pair', ' <request json>', 1, 'Start approving a new viewer (or one of your machines) shown on the other device: answers this computer\'s nonce.', ['{}']),
  viewers('reveal', ' <pairing id> <nonce>', 2, 'Check the nonce the other device revealed against its commitment.', ['p-1', 'AAAA']),
  viewers('confirm', ' <pairing id> <6 digits>', 2, 'Type the six digits the other device shows; the vault asks you to confirm, then it is approved.', ['p-1', '123456']),
  viewers('cancel', ' <pairing id>', 1, 'Drop an open pairing.', ['p-1']),
  viewers('untrust', ' <machine id>', 1, 'Stop trusting another of your machines to approve viewers here.', ['m-2']),
  viewers('pending', '', 0, 'List your devices waiting in the Cloud for approval (fingerprints, never a key).', []),
  viewers('offer', ' <viewer id>', 1, 'Answer a waiting device through the Cloud, then wait for it to reveal; you type its six digits next.', ['v-1']),
  viewers('sync', '', 0, 'Read the sealed approvals and revocations waiting in the Cloud for this computer now.', []),
  keys('setup', 'Make the backup key and show its 24 recovery words.'),
  keys('recover', 'Open the backup key on this machine with the 24 words or a recovery passkey.'),
  keys('status', 'Show where the backup key is and what is still pending.'),
  keys('words', 'Write the 24 recovery words down and confirm them.'),
  passkey('add', ' [--label <name>]', 'Add a recovery passkey for your backups.', ['--label', 'phone']),
  passkey('list', '', 'List the approved recovery passkeys.'),
  passkey('remove', ' <id>', 'Remove a recovery passkey.', ['id']),
  passkey('test', ' [<id>]', 'Prove that a recovery passkey opens your backup key.', ['id']),
]

/**
 * Verbs that work whenever the service answers but are LISTED in `--help` only where a Cloud URL is configured: the Cloud is
 * hidden from people until it launches, so a machine that never set one is not shown how to renew a key it does not have.
 * `parseCloudArgs` accepts them either way (`agentop cloud logout --forget` must still work on a machine whose URL was removed).
 */
export const CLOUD_HIDDEN_VERBS: readonly CloudVerb[] = [
  { words: ['logout', '--forget'], usage: 'logout --forget', summary: 'Forget this computer completely: the connection, its keys and its keychain entry, without asking the Cloud (works offline).', example: [], parse: bare({ kind: 'forget' }) },
  { words: ['machine-key', 'rotate'], usage: 'machine-key rotate', summary: 'Renew the key that ties this computer to the Cloud; the connection stays and the old key is removed.', example: [], parse: bare({ kind: 'machine-key', verb: 'rotate' }) },
  { words: ['machine-key', 'revert'], usage: 'machine-key revert', summary: 'Keep the Cloud connection in your vault again instead of the computer\'s keychain (the vault must be unlocked).', example: [], parse: bare({ kind: 'machine-key', verb: 'revert' }) },
]

const HELP_WIDTH = Math.max(...[...CLOUD_VERBS, ...CLOUD_HIDDEN_VERBS].map((v) => v.usage.length))
const helpLine = (v: CloudVerb) => `  agentop cloud ${v.usage.padEnd(HELP_WIDTH)}  ${v.summary}`
const USAGE = ['usage:', ...CLOUD_VERBS.map(helpLine)].join('\n')
/** The help a machine with a Cloud URL gets: the public table, then the verbs that are listed only here. */
const USAGE_CONFIGURED = [USAGE, ...CLOUD_HIDDEN_VERBS.map(helpLine)].join('\n')
export const cloudUsage = (configured: boolean): string => (configured ? USAGE_CONFIGURED : 'agentop cloud: not available on this machine.')

export function parseCloudArgs(args: readonly string[]): CloudCommand {
  if (args[0] === 'help' || args.includes('--help') || args.includes('-h')) return { kind: 'help' }
  // the longest spelling first (`logout --forget` before `logout`), and a verb whose arguments are not its own does not end the search
  for (const v of [...CLOUD_HIDDEN_VERBS, ...CLOUD_VERBS]) {
    if (!v.words.every((w, i) => args[i] === w)) continue
    const parsed = v.parse(args.slice(v.words.length))
    if (parsed) return parsed
  }
  return { kind: 'error', message: USAGE }
}

const NOT_SIGNED_IN = 'Not signed in to Agentistics Cloud.'

/** Text from the Cloud is printed to a terminal: no control characters. */
const clean = (v: unknown): string => cut(v, 500)
/** `clean` with a longer limit (a vault sentence carries its fix at the end). Separate so `.map(clean)` never passes an index as the limit. */
const cut = (v: unknown, max: number): string => String(v ?? '').replace(/[\u0000-\u001f\u007f-\u009f]/g, '').slice(0, max)

const machineName = (name: string): string => clean(name).trim().slice(0, 80) || 'agentop'

/** Handed in by cli.ts (vault/client.ts `cloudCliIo`), so this module reaches no file or socket. */
export interface CloudCliDeps {
  prefs: () => Promise<{ cloud?: { url?: string } }>
  /** Asks the service; null when nothing answers. */
  ask: (req: { op: string } & Record<string, unknown>) => Promise<unknown>
  /** What to say when nothing answers. */
  serviceDown: string
  /** False only when this machine holds no Cloud credential, so `logout` has nothing to undo. Absent = ask the service. */
  paired?: () => Promise<boolean>
  env?: Record<string, string | undefined>
  out?: (line: string) => void
  err?: (line: string) => void
  sleep?: (ms: number) => Promise<unknown>
  /** Where the browser sign-in can work (defaults to this machine). */
  loginEnv?: LoginEnv
  /** The one-shot loopback listener (defaults to a real one on 127.0.0.1). */
  listen?: (state: string, opts: { accountOrigin: string }) => LoopbackListener | Promise<LoopbackListener>
  /** Hands a URL to the desktop browser; false when nothing took it. Without it, the code path is used. */
  openBrowser?: (url: string) => Promise<boolean>
  /** After this long without a callback the code path is offered too. */
  hintMs?: number
  /** Typed text (the 3 confirmation words). Defaults to the terminal prompt. */
  prompt?: (question: string) => Promise<string>
  /** After a successful sign-in: the automatic backup set-up (PV.9c). Absent = nothing is set up. */
  afterLogin?: () => Promise<void>
  /** `owner/repo` of the configured GitHub backup, for what logout says comes next. */
  githubRepo?: () => Promise<string | null>
  /** Typed text with the echo off (the 24 recovery words). Defaults to the terminal's masked prompt. */
  secret?: (question: string) => Promise<string>
  /** Lines typed while a passkey ceremony waits (the `agk1.` paste). Defaults to stdin on a terminal. */
  lines?: () => AsyncIterator<string>
  /** Language of the keys page. */
  lang?: 'pt' | 'en'
  /** Draw the terminal QR (default true). */
  showQr?: boolean
}

/** A login the local vault refused: its own sentence and fix, plus the Cloud's own when that failed too. */
function vaultRefusal(r: Extract<CloudReply, { ok: false }>): string {
  return [
    `The vault on this computer cannot protect the sign-in keys, so nothing was connected: ${cut(r.sentence, 2000)}`,
    'Check it with `agentop vault status`, fix what it reports, then run `agentop cloud login` again.',
    ...(r.cloudUnreachable ? [`Cloud unreachable: the Cloud at ${clean(r.cloudUnreachable)} could not be reached either.`] : []),
  ].join('\n')
}

class Refused extends Error {
  /** The Cloud does not offer this way in: the caller may use the other one. */
  constructor(message: string, readonly fallback = false, readonly code = '') {
    super(message)
  }
}

export async function runCloud(args: readonly string[], deps: CloudCliDeps): Promise<number> {
  const out = deps.out ?? ((l) => console.log(l))
  const err = deps.err ?? ((l) => console.error(l))
  const cmd = parseCloudArgs(args)
  if (cmd.kind === 'help' || cmd.kind === 'error') {
    // The verb table is listed only once the Cloud has launched or the person set a Cloud URL themselves; the error
    // path never carries it either (a wrong verb on a machine without the Cloud learns nothing about it).
    const visible = cloudVisible(deps.env ?? process.env, await deps.prefs())
    const text = cloudUsage(visible)
    if (cmd.kind === 'help') { out(text); return 0 }
    err(visible ? (cmd.message === USAGE ? text : cmd.message) : text); return 2
  }
  if (cmd.kind === 'forget' || cmd.kind === 'machine-key') return runMachineKey(cmd, deps, out, err)
  if (cmd.kind === 'keys') return runKeys(cmd.verb, deps, out, err)
  if (cmd.kind === 'tunnel') return runTunnel(cmd.verb, deps, out, err)
  if (cmd.kind === 'viewers') return runViewers(cmd.verb, cmd.args, deps, out, err)
  if (cmd.kind === 'passkey') {
    try { return await runPasskey(cmd.cmd, await passkeyDeps(deps, out, err)) } catch (e) { if (!(e instanceof Refused)) throw e; err(e.message); return 1 }
  }
  if (cmd.kind === 'logout' && await deps.paired?.() === false) { out(NOT_SIGNED_IN); return 0 }
  // A machine already paired keeps its own Cloud unless something is configured; otherwise the default account page.
  const pairedUrl = cmd.kind === 'logout' || (await deps.paired?.()) !== true
    ? null
    : await deps.ask({ op: 'cloud-status' }).then((r) => { const x = r as { ok?: boolean; cloudUrl?: unknown } | null; return x?.ok && typeof x.cloudUrl === 'string' ? x.cloudUrl : null }).catch(() => null)
  // `logout` names no default: the credential knows which Cloud issued it.
  const configured = cmd.kind === 'logout' ? resolveCloudUrl(deps.env ?? process.env, await deps.prefs()) : resolveAccountUrl(deps.env ?? process.env, await deps.prefs(), pairedUrl)
  // `logout` needs no configured URL: the credential names the Cloud that issued it.
  if (!configured.ok && cmd.kind !== 'logout') { err(configured.sentence); return 1 }
  const cloudUrl = configured.ok ? configured.url : ''

  const call = async (req: { op: string } & Record<string, unknown>) => {
    const r = await deps.ask(req) as CloudReply | null
    if (!r) throw new Refused(deps.serviceDown)
    // An older running service does not know these ops and answers a bare `bad-request`.
    if (!r.ok && r.vault) throw new Refused(vaultRefusal(r))
    if (!r.ok) throw new Refused(r.code === 'bad-request' ? 'The running agentop service did not accept this command. Restart it (`agentop restart server`) and try again.' : clean(r.sentence) || clean(r.code), r.code === 'loopback_disabled' || (r.code === 'bad-request' && req.op === 'cloud-login-par'))
    return r as Record<string, unknown>
  }
  const flows = (f: unknown) => Object.entries((f ?? {}) as Record<string, unknown>).map(([k, v]) => `${clean(k)} ${v === true ? 'on' : 'off'}`).join(', ')
  /** The paired Cloud wins over the setting; say so when they differ. */
  const otherUrl = (paired: unknown) => {
    if (cloudUrl && paired && paired !== cloudUrl) out(`Note: this machine is paired with ${clean(paired)}, not the configured ${cloudUrl}.`)
  }

  const login = async (cmd: { name?: string; device: boolean }): Promise<number> => {
    const name = machineName(cmd.name ?? hostname())
    const lenv = deps.loginEnv ?? (await import('./cloud/login-env')).readLoginEnv()
    const os = detectOs(lenv)
    const sleep = deps.sleep

    const paired = async (r: Record<string, unknown>): Promise<number> => {
      out(`Connected. Machine ${clean(r.machineId)}, workspace ${clean(r.workspaceId)}.`)
      out(`Allowed: ${flows(r.flows)}`)
      // The sign-in worked; whatever the automatic backup set-up says, it never turns that into a failure.
      await deps.afterLogin?.().catch(() => out('Backups to Cloud were not set up. Run `agentop cloud keys status` to see what is missing.'))
      return 0
    }

    /** The device flow: a link and a code approved in any browser, on any device. */
    const deviceFlow = async (cancelled: { value: boolean } = { value: false }): Promise<Record<string, unknown> | null> => {
      const start = await call({ op: 'cloud-login-start', url: cloudUrl, name, os })
      out(`To connect this machine, open ${clean(start.verificationUriComplete)}`)
      out(`and confirm the code ${clean(start.userCode)} (or type it at ${clean(start.verificationUri)}).`)
      out('Waiting for approval… (Ctrl+C to give up)')
      const result = await pollUntilFinal(
        { interval: Number(start.interval), expiresIn: Number(start.expiresIn) },
        async () => cancelled.value
          ? { status: 'expired' }
          : await call({ op: 'cloud-login-poll', handle: start.handle }) as Record<string, unknown> & { status: string },
        // A cancelled wait must not hold the process for a whole interval.
        sleep ?? ((ms) => new Promise((r) => { const t = setTimeout(r, ms); if (cancelled.value) { clearTimeout(t); r(undefined) } })),
      )
      if (result.status === 'paired') return result as Record<string, unknown>
      if (cancelled.value) return null
      err(result.status === 'denied' ? 'The pairing was refused.' : 'The code expired before it was approved. Run `agentop cloud login` again.')
      return null
    }
    const viaDevice = async (): Promise<number> => {
      const r = await deviceFlow()
      return r ? paired(r) : 1
    }

    const plan = planLogin(lenv, { device: cmd.device })
    if (plan.mode === 'device') {
      if (plan.reason === 'ssh') out('This looks like an SSH session, so there is no browser to sign in on this machine: using a code instead.')
      else if (plan.reason === 'headless') out('No display was found, so there is no browser to sign in on this machine: using a code instead.')
      return viaDevice()
    }

    const { newState } = await import('./cloud/loopback')
    const state = newState()
    let listener: LoopbackListener
    try {
      listener = await (deps.listen ?? (await import('./cloud/loopback')).startLoopbackListener)(state, { accountOrigin: cloudUrl })
    } catch {
      out('Could not open a local address for the browser to come back to: using a code instead.')
      return viaDevice()
    }
    try {
      let par: Record<string, unknown>
      try {
        par = await call({ op: 'cloud-login-par', url: cloudUrl, name, os, port: listener.port, state })
      } catch (e) {
        if (!(e instanceof Refused) || !e.fallback) throw e
        out('Signing in through the browser is not offered by this Cloud right now: using a code instead.')
        return viaDevice()
      }
      // The code is redeemed before the browser is answered; the browser then lands on the account page.
      listener.onCode?.(async (code) => (await deps.ask({ op: 'cloud-login-exchange', handle: par.handle, code })) as CloudReply | null)
      const launched = await (deps.openBrowser?.(String(par.authorizationUrl)) ?? false)
      if (!launched) {
        out('No browser could be opened on this machine: using a code instead.')
        return viaDevice()
      }
      out('Opened your browser to sign in. Waiting for you to finish there… (Ctrl+C to give up)')
      const total = Math.max(1, Number(par.expiresIn)) * 1000
      const hint = Math.min(deps.hintMs ?? CALLBACK_HINT_MS, total)

      let outcome = await listener.wait(hint)
      let deviceResult: Promise<Record<string, unknown> | null> | null = null
      const cancelled = { value: false }
      if (outcome.status === 'timeout') {
        out('The browser has not come back yet. Prefer a code? Use this one instead (either finishes the sign-in):')
        deviceResult = deviceFlow(cancelled).catch((e) => { if (e instanceof Refused) { err(e.message); return null } throw e })
        const first = await Promise.race([
          listener.wait(total - hint).then((o) => ({ from: 'loopback' as const, o })),
          deviceResult.then((r) => ({ from: 'device' as const, r })),
        ])
        if (first.from === 'device') {
          return first.r ? paired(first.r) : 1
        }
        outcome = first.o
        cancelled.value = true
      }
      if (outcome.status === 'timeout') { err('The sign-in was not finished in time. Run `agentop cloud login` again.'); return 1 }
      if (outcome.status === 'exchanged') {
        const r = outcome.reply as CloudReply | null
        if (!r) throw new Refused(deps.serviceDown)
        if (!r.ok) throw new Refused(clean(r.sentence) || clean(r.code))
        return paired(r as Record<string, unknown>)
      }
      if (outcome.status === 'error') {
        err(outcome.error === 'access_denied' ? 'The sign-in was declined in the browser. Nothing was connected.' : 'The Cloud could not finish the sign-in. Run `agentop cloud login` again.')
        return 1
      }
      return paired(await call({ op: 'cloud-login-exchange', handle: par.handle, code: outcome.code }))
    } finally {
      listener.close()
    }
  }

  try {
    if (cmd.kind === 'login') return await login(cmd)

    if (cmd.kind === 'status') {
      const r = await call({ op: 'cloud-status' })
      if (!r.connected) {
        err(r.pairAgain ? clean(r.pairAgain) : 'Not connected. Run `agentop cloud login`.')
        return 1
      }
      const m = r.machine as Record<string, unknown>
      out(`Connected to ${clean(r.cloudUrl)}`)
      out(`  machine    ${clean(m.name)} (${clean(m.kind)}) ${clean(m.id)}`)
      if (m.os) out(`  os         ${clean(m.os)}`)
      const plan = m.plan as { id?: unknown; backup?: { quotaBytes?: unknown; usedBytes?: unknown } | null } | null
      if (plan?.id) out(`  plan       ${clean(plan.id)}${plan.backup ? ` (backup ${clean(plan.backup.usedBytes)} of ${clean(plan.backup.quotaBytes)} bytes)` : ''}`)
      out(`  workspace  ${clean(m.workspaceId)}`)
      out(`  paired     ${clean(m.pairedAt)}`)
      out(`  allowed    ${flows(m.flows)}`)
      out(`  signing    ${clean(r.signingFingerprint)}`)
      out(`  envelope   ${clean(r.envelopeFingerprint)}`)
      otherUrl(r.cloudUrl)
      return 0
    }

    const r = await call({ op: 'cloud-logout', local: cmd.local })
    if (!r.connected) { out(NOT_SIGNED_IN); return 0 }
    out(r.outcome === 'removed-locally'
      ? `The credential was removed from this machine. ${clean(r.cloudUrl)} was not told: remove the machine there too.`
      : r.outcome === 'already-revoked'
        ? `${clean(r.cloudUrl)} had already revoked this machine. The local credential was removed.`
        : `Disconnected from ${clean(r.cloudUrl)}. Local data stays on this machine.`)
    // §7.7: what happens to the next backups. Nothing is deleted anywhere.
    const repo = await deps.githubRepo?.().catch(() => null)
    out(repo ? `Backups already in Cloud stay until your plan's retention ends. The next ones go to GitHub (${clean(repo)}) again.` : 'Backups already in Cloud stay until your plan\'s retention ends. The next ones stay on this disk only.')
    otherUrl(r.cloudUrl)
    return 0
  } catch (e) {
    if (!(e instanceof Refused)) throw e
    err(e.message)
    if (cmd.kind === 'logout' && !cmd.local) err('Nothing was removed. `agentop cloud logout --local` forgets the credential without telling the Cloud.')
    return 1
  }
}

/**
 * `agentop cloud keys …`. The service makes and holds the keys; this process only shows the 24 words once,
 * asks for three of them back, and relays the typed words of a recovery. Nothing here is stored or logged.
 */
/** The service call that throws `Refused` (with the code) on a refusal, as every other verb here does. */
function serviceCall(deps: CloudCliDeps) {
  return async (req: { op: string } & Record<string, unknown>) => {
    const r = await deps.ask(req) as CloudReply | null
    if (!r) throw new Refused(deps.serviceDown)
    if (!r.ok) throw new Refused(r.code === 'bad-request' ? 'The running agentop service did not accept this command. Restart it (`agentop restart server`) and try again.' : clean(r.sentence) || clean(r.code), false, r.code)
    return r as Record<string, unknown>
  }
}

export async function passkeyDeps(deps: CloudCliDeps, out: (l: string) => void, err: (l: string) => void) {
  const prompt = deps.prompt ?? (async (q: string) => (await import('./cli-ui')).input(q))
  const lines = deps.lines ?? stdinLines()
  return { call: serviceCall(deps), out, err, prompt, lang: deps.lang ?? 'en' as const, ...(lines ? { lines } : {}), ...(deps.showQr === false ? { showQr: false } : {}) }
}

async function runKeys(verb: 'setup' | 'recover' | 'status' | 'words', deps: CloudCliDeps, out: (l: string) => void, err: (l: string) => void): Promise<number> {
  const call = async (req: { op: string } & Record<string, unknown>) => {
    const r = await deps.ask(req) as CloudReply | null
    if (!r) throw new Refused(deps.serviceDown)
    if (!r.ok) throw new Refused(r.code === 'bad-request' ? 'The running agentop service did not accept this command. Restart it (`agentop restart server`) and try again.' : clean(r.sentence) || clean(r.code))
    return r as Record<string, unknown>
  }
  const ui = async () => await import('./cli-ui')
  const prompt = deps.prompt ?? (async (q: string) => (await ui()).input(q))
  const secret = deps.secret ?? (async (q: string) => (await ui()).maskedInput(q))
  try {
    if (verb === 'status') {
      const r = await call({ op: 'cloud-keys-status' })
      out(`backup key on this machine: ${r.local ? 'yes' : 'no'}`)
      out(`backup key in the Cloud:    ${r.cloud ? 'yes' : 'no'}`)
      if (r.fingerprint) out(`fingerprint:                ${clean(r.fingerprint)}`)
      if (r.wordsPending) out('your 24 recovery words are NOT written down yet: run `agentop cloud keys words`.')
      if (r.waitingForKey) out('waiting for your key: backups from here stay on this disk until you run `agentop cloud keys recover`.')
      out(r.confirmedDestination ? 'backups were confirmed to leave this machine for the Cloud.' : 'backups have not been confirmed to leave this machine yet (`agentop backup --to cloud`).')
      return 0
    }
    if (verb === 'words') {
      const r = await call({ op: 'cloud-keys-words-begin' })
      const words = (r.words as unknown[]).map(clean)
      out('These 24 words are the ONLY way to recover your backups if you lose every machine. Nobody can read them back for you — not even us.')
      out('')
      for (let i = 0; i < words.length; i += 6) out(words.slice(i, i + 6).map((w, j) => `${String(i + j + 1).padStart(2)}. ${w.padEnd(10)}`).join(' '))
      out('')
      const positions = (r.positions as number[]).map(Number)
      for (let attempt = 0; attempt < 3; attempt++) {
        const typed: string[] = []
        for (const p of positions) typed.push((await prompt(`Type word number ${p}`)).trim())
        try {
          await call({ op: 'cloud-keys-words-confirm', handle: r.handle, typed })
          out('Confirmed. The words were deleted from this machine; your backup key stays. Keep your paper safe.')
          return 0
        } catch (e) {
          if (!(e instanceof Refused) || attempt === 2 || !/not the words/.test(e.message)) throw e
          err(e.message)
        }
      }
      return 1
    }
    if (verb === 'recover') {
      const st = await call({ op: 'cloud-keys-status' })
      if (!st.local && st.cloud) {
        const pick = await recoverWithChoice(st, await passkeyDeps(deps, out, err))
        if (pick.via === 'passkey') { if (!pick.ok) err(pick.sentence); return pick.ok ? 0 : 1 }
      }
      out('Type your 24 recovery words, separated by spaces. They open your backup key on this machine and are never stored.')
      const words = await secret('Recovery words (never echoed)')
      if (!words.trim()) { err('The words are required.'); return 1 }
      const r = await call({ op: 'cloud-keys-recover', words: words.trim() })
      out(`Done. This machine now holds your backup key (${clean(r.fingerprint)}) and published its own device key.`)
      return 0
    }
    const begin = await call({ op: 'cloud-keys-setup-begin' })
    const words = (begin.words as unknown[]).map(clean)
    out('These 24 words are the ONLY way to recover your backups if you lose every machine.')
    out('Nobody can read them back for you — not even us. Write them on paper and keep them somewhere safe. They are shown once.')
    out('')
    for (let i = 0; i < words.length; i += 6) out(words.slice(i, i + 6).map((w, j) => `${String(i + j + 1).padStart(2)}. ${w.padEnd(10)}`).join(' '))
    out('')
    const positions = (begin.positions as number[]).map(Number)
    for (let attempt = 0; attempt < 3; attempt++) {
      const typed: string[] = []
      for (const p of positions) typed.push((await prompt(`Type word number ${p}`)).trim())
      try {
        const r = await call({ op: 'cloud-keys-setup-commit', handle: begin.handle, typed })
        out(`Your backup key is set (${clean(r.fingerprint)}). Only these words — or a machine that already holds the key — can open your backups.`)
        out('Next: `agentop backup --to cloud`.')
        return 0
      } catch (e) {
        if (!(e instanceof Refused) || attempt === 2 || !/not the words/.test(e.message)) throw e
        err(e.message)
      }
    }
    return 1
  } catch (e) {
    if (!(e instanceof Refused)) throw e
    err(e.message)
    return 1
  }
}

const WHY: Record<string, string> = {
  not_paired: 'This computer is not connected to Agentistics Cloud. Run `agentop cloud login`.',
  disabled: 'Remote access is off on this computer. Run `agentop cloud tunnel on` to turn it on.',
  flow_off: 'Remote access is off for this computer in the Cloud. Switch it on there.',
  pairing_required: 'The Cloud no longer accepts this computer. Run `agentop cloud login` to pair again.',
  vault: 'The vault could not open the remote-access records. Check `agentop vault status`.',
}

/** `viewers offer` re-reads the Cloud's attempt every 3 s for up to 5 minutes (the attempt itself lives 10). */
const OFFER_POLL_MS = 3_000
const OFFER_POLLS = 100

/** What reached the Cloud's mailbox (02 §5.2), in one sentence; nothing when there was nothing to post. */
function deliveryLine(d: unknown, out: (l: string) => void): void {
  if (!d || typeof d !== 'object') return
  const x = d as Record<string, unknown>
  if (typeof x.error === 'string') out(`Not delivered through the Cloud yet (${clean(x.error)}). It is kept and sent again by itself; 'agentop cloud viewers sync' sends it now.`)
  else if (Number(x.posted) > 0) out(`Delivered to the Cloud's mailbox: ${clean(x.posted)} sealed item(s).`)
}

/** `agentop cloud viewers …` (V1V.7): the same op as the MCP and HTTP doors; prints ids, labels, fingerprints. */
async function runViewers(verb: ViewersVerb, args: readonly string[], deps: CloudCliDeps, out: (l: string) => void, err: (l: string) => void): Promise<number> {
  let header: Record<string, unknown>
  switch (verb) {
    case 'list': header = { verb: 'viewers' }; break
    case 'revoke': header = { verb: 'revoke', viewerId: args[0] }; break
    case 'untrust': header = { verb: 'untrust', machineId: args[0] }; break
    case 'cancel': header = { verb: 'pair-cancel', pairingId: args[0] }; break
    case 'reveal': header = { verb: 'pair-reveal', pairingId: args[0], nonce: args[1] }; break
    case 'confirm': header = { verb: 'pair-confirm', pairingId: args[0], digits: args[1] }; break
    case 'pending': header = { verb: 'remote-pending' }; break
    case 'offer': header = { verb: 'remote-offer', viewerId: args[0] }; break
    case 'sync': header = { verb: 'mailbox-sync' }; break
    case 'pair': {
      let request: unknown
      try { request = JSON.parse(args[0]!) } catch { err('The pairing request is not JSON.'); return 2 }
      header = { verb: 'pair-begin', request }
      break
    }
  }
  const r = await deps.ask({ op: 'cloud-tunnel', ...header }) as Record<string, unknown> | null
  if (!r) { err(deps.serviceDown); return 1 }
  if (r.ok !== true) { err(cut(r.sentence, 2000) || clean(r.code)); return 1 }
  const rows = (v: unknown) => (Array.isArray(v) ? v as Record<string, unknown>[] : [])
  if (verb === 'list') {
    const vs = rows(r.viewers)
    out(vs.length ? 'approved viewers' : 'no approved viewers')
    for (const v of vs) out(`  ${clean(v.viewerId)}  ${clean(v.label) || '(no label)'}  ${clean(v.scope)}  ${clean(v.fingerprint)}  ${clean(v.source)} ${clean(v.approvedAt)}`)
    const ms = rows(r.machines)
    if (ms.length) out('trusted machines')
    for (const m of ms) out(`  ${clean(m.machineId)}  ${clean(m.label) || '(no label)'}  ${clean(m.fingerprint)}  ${clean(m.trustedAt)}`)
    for (const p of rows(r.pairings)) out(`open pairing ${clean(p.pairingId)}  ${clean(p.kind)} ${clean(p.id)}  ${p.revealed === true ? 'waiting for the six digits' : 'waiting for the nonce'}  until ${clean(p.expiresAt)}`)
    if (Number(r.failedAttempts) > 0) out(`failed attempts since the service started: ${clean(r.failedAttempts)}`)
    return 0
  }
  if (verb === 'pair') {
    out(`pairing    ${clean(r.pairingId)}`)
    out(`answer     {"publicKey":"${clean(r.publicKey)}","nonce":"${clean(r.nonce)}"}`)
    out(`expires    ${clean(r.expiresAt)}`)
    out('Give the answer to the other device; when it reveals its nonce, run `agentop cloud viewers reveal <pairing id> <nonce>`.')
    return 0
  }
  if (verb === 'reveal') { out('The nonce matches its commitment. Type the six digits the other device shows: `agentop cloud viewers confirm <pairing id> <digits>`.'); return 0 }
  if (verb === 'pending') {
    const vs = rows(r.viewers)
    out(vs.length ? 'devices waiting for approval' : 'no device is waiting for approval')
    for (const v of vs) {
      const a = (v.attempt ?? null) as Record<string, unknown> | null
      const state = !a ? 'no open request' : a.revealed === true ? 'revealed' : a.answered === true ? (v.pairingId ? 'answered by this computer' : 'answered by another device') : `open until ${clean(a.expiresAt)}`
      out(`  ${clean(v.viewerId)}  ${clean(v.label) || '(no label)'}  ${clean(v.fingerprint)}  ${state}`)
    }
    return 0
  }
  if (verb === 'sync') {
    const l = (r.last ?? null) as Record<string, unknown> | null
    if (r.paired !== true) { out('This computer is not connected to Agentistics Cloud: there is no mailbox to read.'); return 0 }
    if (r.lastError) { err(`The mailbox could not be read (${clean(r.lastError)}).`); return 1 }
    out(`read ${clean(l?.read ?? 0)}  applied ${clean(l?.applied ?? 0)}  refused ${clean(l?.refused ?? 0)}  kept for later ${clean(l?.held ?? 0)}`)
    return 0
  }
  if (verb === 'offer') {
    const pairingId = clean(r.pairingId)
    out(`pairing    ${pairingId}  (device ${clean(r.viewerId)}, until ${clean(r.expiresAt)})`)
    out('Answered through the Cloud. Waiting for the other device to reveal…')
    const wait = deps.sleep ?? ((ms: number) => new Promise((res) => setTimeout(res, ms)))
    for (let i = 0; i < OFFER_POLLS; i++) {
      const rv = await deps.ask({ op: 'cloud-tunnel', verb: 'remote-reveal', pairingId: r.pairingId }) as Record<string, unknown> | null
      if (!rv) { err(deps.serviceDown); return 1 }
      if (rv.ok !== true) { err(cut(rv.sentence, 2000) || clean(rv.code)); return 1 }
      if (rv.revealed === true) {
        out('It revealed and its nonce matches its commitment.')
        out(`Type the six digits the other device shows: \`agentop cloud viewers confirm ${pairingId} <digits>\`.`)
        return 0
      }
      await wait(OFFER_POLL_MS)
    }
    out(`It has not revealed yet. Check again later: \`agentop cloud viewers confirm ${pairingId} <digits>\` once it shows six digits.`)
    return 0
  }
  if (verb === 'confirm') {
    const n = Array.isArray(r.sealedFor) ? r.sealedFor.length : 0
    out(r.kind === 'machine' ? `Trusted: the machine ${clean(r.id)} may now approve viewers here.` : `Approved: the viewer ${clean(r.id)} may now reach this computer.`)
    // Tunnel 1.4 §5.5: the code back. The other device trusts this computer only once the person types it there.
    const code = typeof r.confirmCode === 'string' && /^\d{6}$/.test(r.confirmCode) ? r.confirmCode : ''
    if (code) out(`${r.kind === 'machine' ? 'Type this code on the other machine' : 'Type this code on the browser'}: ${code.slice(0, 3)} ${code.slice(3)}  (Digite este código ${r.kind === 'machine' ? 'na outra máquina' : 'no navegador'}; valid for 10 minutes)`)
    if (r.kind === 'viewer' && n > 0) out(`Sealed for ${n} trusted machine(s) of yours; it reaches them when the Cloud delivers it.`)
    deliveryLine(r.delivery, out)
    return 0
  }
  if (verb === 'revoke') {
    out(r.removed === true ? 'Removed. Its channels are closed.' : 'It was not approved here (a tombstone was kept anyway).')
    deliveryLine(r.delivery, out)
    return 0
  }
  if (verb === 'untrust') { out(r.removed === true ? 'No longer trusted.' : 'It was not trusted here.'); return 0 }
  out(r.cancelled === true ? 'Cancelled.' : 'No such pairing.')
  return 0
}

/**
 * `agentop cloud logout --forget` and `agentop cloud machine-key rotate|revert`. All three act on THIS computer only and
 * never ask the Cloud for anything, so they work with it unreachable. What is printed comes from the service's closed answer.
 */
async function runMachineKey(cmd: { kind: 'forget' } | { kind: 'machine-key'; verb: 'rotate' | 'revert' }, deps: CloudCliDeps, out: (l: string) => void, err: (l: string) => void): Promise<number> {
  const op = cmd.kind === 'forget' ? 'cloud-forget' : cmd.verb === 'rotate' ? 'cloud-mk-rotate' : 'cloud-mk-revert'
  const r = await deps.ask({ op }) as CloudReply | null
  if (!r) { err(deps.serviceDown); return 1 }
  if (!r.ok) {
    // An older running service does not know these ops and answers a bare `bad-request`.
    err(r.code === 'bad-request' ? 'The running agentop service did not accept this command. Restart it (`agentop restart server`) and try again.' : cut(r.sentence, 2000) || clean(r.code))
    return 1
  }
  if (cmd.kind === 'forget') {
    out(r.already === true ? 'Nothing of this computer\'s Cloud connection was left here.' : 'This computer was forgotten: its Cloud connection, its keys and its keychain entry are gone.')
    out('The Cloud was not told. When it is reachable, remove this computer under Cloud › Computers.')
  } else if (cmd.verb === 'rotate') {
    out('The key that ties this computer to the Cloud was renewed; the old one was removed.')
  } else {
    out(r.already === true ? 'The Cloud connection is already kept in your vault.' : 'The Cloud connection is kept in your vault again, and the keychain entry was removed.')
  }
  return 0
}

/** `agentop cloud tunnel status|on|off`: states, counts and one sentence; never a key, token or content. */
async function runTunnel(verb: 'status' | 'on' | 'off', deps: CloudCliDeps, out: (l: string) => void, err: (l: string) => void): Promise<number> {
  const r = await deps.ask({ op: 'cloud-tunnel', verb }) as Record<string, unknown> | null
  if (!r) { err(deps.serviceDown); return 1 }
  if (r.ok !== true) { err(clean(r.sentence) || clean(r.code)); return 1 }
  const t = (r.tunnel ?? null) as Record<string, unknown> | null
  out(`remote access  ${r.enabled === true ? 'on' : 'off'} on this computer`)
  out(`cloud switch   ${r.cloudFlow === true ? 'on' : r.cloudFlow === false ? 'off' : 'unknown'}`)
  out(`approved       ${clean(r.approvedViewers)} viewer(s)`)
  if (t) {
    out(`tunnel         ${clean(t.state)}${t.connectedSince ? ` since ${clean(t.connectedSince)}` : ''}`)
    out(`viewers now    ${clean(t.viewers)}`)
    if (t.lastError) out(`last error     ${clean(t.lastError)}${t.lastErrorAt ? ` (${clean(t.lastErrorAt)})` : ''}`)
  } else {
    out('tunnel         not running')
    if (typeof r.why === 'string' && WHY[r.why]) out(WHY[r.why]!)
  }
  return verb === 'status' && !t ? 1 : 0
}
