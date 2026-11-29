/**
 * `agentop cloud login | status | logout` — pairing this machine with Agentistics Cloud.
 *
 *   agentop cloud login [--name <machine name>] [--device]
 *   agentop cloud status
 *   agentop cloud logout [--local]        (--local: forget the credential without telling the Cloud)
 *   agentop cloud keys setup | recover | status | words   (the backup key of your Cloud backups, PV.4c)
 *
 * This process is a vault CLIENT: it holds no key and no token. It resolves the Cloud URL, asks the
 * running service (`vault.sock`, cloud/ops.ts) and prints the answer. Exit 0 only when the command
 * did what it was asked (`status`: connected).
 */
import { hostname } from 'node:os'
import { pollUntilFinal } from './cloud/client'
import { CALLBACK_HINT_MS, detectOs, planLogin, type LoginEnv } from './cloud/login-env'
import type { LoopbackListener } from './cloud/loopback'
import { resolveCloudUrl } from './cloud/url'
import type { CloudReply } from './cloud/ops'

const USAGE = [
  'usage: agentop cloud login [--name <machine name>] [--device]',
  '       agentop cloud status',
  '       agentop cloud logout [--local]',
  '       agentop cloud keys setup | recover | status | words',
].join('\n')

export type CloudCommand =
  | { kind: 'login'; name?: string; device: boolean }
  | { kind: 'status' }
  | { kind: 'logout'; local: boolean }
  | { kind: 'keys'; verb: 'setup' | 'recover' | 'status' | 'words' }
  | { kind: 'error'; message: string }

export function parseCloudArgs(args: readonly string[]): CloudCommand {
  const [verb, ...rest] = args
  if (verb === 'status' && rest.length === 0) return { kind: 'status' }
  if (verb === 'logout' && (rest.length === 0 || (rest.length === 1 && rest[0] === '--local'))) return { kind: 'logout', local: rest.length === 1 }
  if (verb === 'keys' && rest.length === 1 && (rest[0] === 'setup' || rest[0] === 'recover' || rest[0] === 'status' || rest[0] === 'words')) return { kind: 'keys', verb: rest[0] }
  if (verb === 'login') {
    let name: string | undefined
    let device = false
    for (let i = 0; i < rest.length; i++) {
      if (rest[i] === '--device') device = true
      else if (rest[i] === '--name' && rest[i + 1]?.trim() && name === undefined) name = rest[++i]
      else return { kind: 'error', message: USAGE }
    }
    return { kind: 'login', device, ...(name !== undefined ? { name } : {}) }
  }
  return { kind: 'error', message: USAGE }
}

/** Text from the Cloud is printed to a terminal: no control characters. */
const clean = (v: unknown): string => String(v ?? '').replace(/[\u0000-\u001f\u007f-\u009f]/g, '').slice(0, 500)

const machineName = (name: string): string => clean(name).trim().slice(0, 80) || 'agentop'

/** Handed in by cli.ts (vault/client.ts `cloudCliIo`), so this module reaches no file or socket. */
export interface CloudCliDeps {
  prefs: () => Promise<{ cloud?: { url?: string } }>
  /** Asks the service; null when nothing answers. */
  ask: (req: { op: string } & Record<string, unknown>) => Promise<unknown>
  /** What to say when nothing answers. */
  serviceDown: string
  env?: Record<string, string | undefined>
  out?: (line: string) => void
  err?: (line: string) => void
  sleep?: (ms: number) => Promise<unknown>
  /** Where the browser sign-in can work (defaults to this machine). */
  loginEnv?: LoginEnv
  /** The one-shot loopback listener (defaults to a real one on 127.0.0.1). */
  listen?: (state: string) => LoopbackListener
  /** Hands a URL to the desktop browser; false when nothing took it. */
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
}

class Refused extends Error {
  /** The Cloud does not offer this way in: the caller may use the other one. */
  constructor(message: string, readonly fallback = false) {
    super(message)
  }
}

export async function runCloud(args: readonly string[], deps: CloudCliDeps): Promise<number> {
  const out = deps.out ?? ((l) => console.log(l))
  const err = deps.err ?? ((l) => console.error(l))
  const cmd = parseCloudArgs(args)
  if (cmd.kind === 'error') { err(cmd.message); return 2 }
  if (cmd.kind === 'keys') return runKeys(cmd.verb, deps, out, err)
  const url = resolveCloudUrl(deps.env ?? process.env, await deps.prefs())
  if (!url.ok) { err(url.sentence); return 1 }

  const call = async (req: { op: string } & Record<string, unknown>) => {
    const r = await deps.ask(req) as CloudReply | null
    if (!r) throw new Refused(deps.serviceDown)
    // An older running service does not know these ops and answers a bare `bad-request`.
    if (!r.ok) throw new Refused(r.code === 'bad-request' ? 'The running agentop service did not accept this command. Restart it (`agentop restart server`) and try again.' : clean(r.sentence) || clean(r.code), r.code === 'loopback_disabled' || (r.code === 'bad-request' && req.op === 'cloud-login-par'))
    return r as Record<string, unknown>
  }
  const flows = (f: unknown) => Object.entries((f ?? {}) as Record<string, unknown>).map(([k, v]) => `${clean(k)} ${v === true ? 'on' : 'off'}`).join(', ')
  /** The paired Cloud wins over the setting; say so when they differ. */
  const otherUrl = (paired: unknown) => {
    if (paired && paired !== url.url) out(`Note: this machine is paired with ${clean(paired)}, not the configured ${url.url}.`)
  }

  const login = async (cmd: { name?: string; device: boolean }): Promise<number> => {
    const name = machineName(cmd.name ?? hostname())
    const lenv = deps.loginEnv ?? await (await import('./cloud/login-env')).readLoginEnv()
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
      const start = await call({ op: 'cloud-login-start', url: url.url, name, os })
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
      listener = deps.listen ? deps.listen(state) : (await import('./cloud/loopback')).startLoopbackListener(state)
    } catch {
      out('Could not open a local address for the browser to come back to: using a code instead.')
      return viaDevice()
    }
    try {
      let par: Record<string, unknown>
      try {
        par = await call({ op: 'cloud-login-par', url: url.url, name, os, port: listener.port, state })
      } catch (e) {
        if (!(e instanceof Refused) || !e.fallback) throw e
        out('Signing in through the browser is not offered by this Cloud right now: using a code instead.')
        return viaDevice()
      }
      const open = deps.openBrowser ?? (await import('./cloud/login-env')).openBrowser
      if (!(await open(String(par.authorizationUrl)))) {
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
    if (!r.connected) { out('Not connected: there is nothing to log out of.'); return 0 }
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
