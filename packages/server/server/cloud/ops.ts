/**
 * cloud/ops.ts — what the SERVICE does for `agentop cloud …` (vault/ops.ts dispatches the
 * `cloud-*` ops here). Only the service opens the sealed keys and credential (SECRETS.4 §5.2), so
 * pairing, refresh and every Cloud request run here; a reply carries only what a person is shown.
 * The device code, both tokens and the private keys never leave this process.
 */
import { randomUUID } from 'node:crypto'
import { PATHS, FLOW_NAMES } from '@agentistics/contract'
import { CloudError, MachineClient, PairingRequiredError, readFlows, type CloudFetch, type LoopbackStart } from './client'
import { isCode, isState } from './loopback'
import { CloudStoreError, loadCredential, loadOrCreateIdentity, publicIdentity, removeCredential, type SealedStore } from './identity'
import { normalizeCloudUrl } from './url'
import { cloudSealedName } from '../data-dir'
import { cloudFetch, readCappedObject, readCappedObjectOrEmpty, SMALL_BODY_MAX } from './capped-body'
import { clampMode } from './tunnel/remote-open'
import { runIntentRefusal, validCloudRunIntentBody, validRunIntentBody } from './run-intent'

/** The cap on a Cloud object read in full (a few dozen rows). */
const VIEWERS_READ_MAX = 512 * 1024

export type CloudReply =
  | ({ ok: true } & Record<string, unknown>)
  | {
      ok: false; code: string; sentence: string
      /** Sign-in only: the local vault refused (`sentence` is the vault's own). */
      vault?: true
      /** `cloud-run-intent` only: the word the Cloud refused. */
      field?: string
      /** Set beside `vault` when the Cloud at this URL did not answer either. */
      cloudUnreachable?: string
    }

/** What the host offers for the Cloud machine key (vault/machine-secrets-host.ts); this module imports nothing from the vault. */
export type CloudMachineResult = { ok: true; already?: boolean } | { ok: false; code: string; sentence: string }
export interface CloudMachineAdmin {
  forget(): Promise<CloudMachineResult>
  rotate(): Promise<CloudMachineResult>
  revert(): Promise<CloudMachineResult>
}

export interface CloudDeps {
  store: SealedStore
  /** The machine-key gestures; absent = those ops answer `unsupported` (never a silent success). */
  machine?: CloudMachineAdmin
  fetch?: CloudFetch
  now?: () => number
  remoteSessions?: () => Promise<boolean>
  /** The vault's step-up for `cloud-tunnel pair-confirm` (`cloud-viewer-approve`); absent = refused (fail closed). */
  stepUp?: (header: Record<string, unknown>) => Promise<{ ok: true } | { ok: false; code?: string; sentence?: string }>
}

export const CLOUD_OPS = ['cloud-login-start', 'cloud-login-par', 'cloud-login-exchange', 'cloud-login-poll', 'cloud-status', 'cloud-logout', 'cloud-forget', 'cloud-mk-rotate', 'cloud-mk-revert', 'cloud-account', 'cloud-consent-set', 'cloud-tunnel', 'cloud-run-intent'] as const
export type CloudOp = (typeof CLOUD_OPS)[number]

/** Pairings waiting for the person's approval: in memory only, gone with the code or a restart. */
const MAX_PENDING = 4
const pending = new Map<string, { client: MachineClient; deviceCode: string; url: string; expiresAt: number }>()
/** (1.5) Loopback pairings waiting for the browser's code; the PKCE verifier lives here and nowhere else. */
const pendingLoopback = new Map<string, { client: MachineClient; start: LoopbackStart; url: string; expiresAt: number }>()
const OS_TOKEN = /^[A-Za-z0-9._-]{1,32}$/
const osOf = (v: unknown): { os?: string } => (typeof v === 'string' && OS_TOKEN.test(v) ? { os: v } : {})

const refuse = (code: string, sentence: string): CloudReply => ({ ok: false, code, sentence })

const PAIR_AGAIN = 'The Cloud no longer accepts this machine\'s credential. Run `agentop cloud login` to pair again.'

function failure(err: unknown, url: string): CloudReply {
  if (err instanceof CloudStoreError) return refuse(err.code, err.message)
  // By name: importing the class would pull the vault's file writers into this module.
  if (err instanceof Error && err.name === 'VaultRefusalError') return refuse(String((err as { code?: unknown }).code), err.message)
  if (err instanceof PairingRequiredError) return refuse('pairing_required', PAIR_AGAIN)
  if (err instanceof CloudError) return refuse(err.code, `The Cloud at ${url} refused the request: ${err.message}.`)
  // Never the transport's own text: it can quote the request.
  return refuse('unreachable', `Cloud unreachable: the Cloud at ${url} could not be reached.`)
}

/** Sign out of this computer: the credential and the audit queue go (both formats of each); the identity keys stay. Idempotent, needs no key. */
async function removeLocalConnection(store: SealedStore): Promise<void> {
  try { await removeCredential(store) } finally { await store.remove(cloudSealedName('audit')) }
}

const PROBE_TIMEOUT_MS = 5_000

/** Does anything answer at this URL? No key, no credential; any HTTP answer, a redirect included, counts. */
async function cloudAnswers(url: string, fetchImpl: CloudFetch = cloudFetch): Promise<boolean> {
  try {
    await fetchImpl(new Request(url, { method: 'HEAD', redirect: 'manual', signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) }))
    return true
  } catch {
    return false
  }
}

/** One GET as this machine; null for a route this Cloud does not have or an answer that is not an object. */
async function readJson(c: MachineClient, path: string): Promise<Record<string, unknown> | null> {
  const res = await c.request(path)
  if (res.status !== 200) return null
  const v = await readCappedObject(res, VIEWERS_READ_MAX).catch(() => null)
  return v
}

export async function handleCloudOp(op: CloudOp, header: Record<string, unknown>, deps: CloudDeps): Promise<CloudReply> {
  if (op === 'cloud-tunnel') {
    const { handleTunnelOp } = await import('./tunnel/service')
    return await handleTunnelOp(header, deps.stepUp) as CloudReply
  }
  const { store } = deps
  const now = deps.now ?? Date.now
  const client = (url: string) => new MachineClient({ cloudUrl: url, store, ...(deps.fetch ? { fetch: deps.fetch } : {}), now })
  let url = ''
  try {
    if (op === 'cloud-login-start' || op === 'cloud-login-par') {
      const target = normalizeCloudUrl(header.url)
      const name = typeof header.name === 'string' ? header.name.trim() : ''
      if (!target || !name || name.length > 80) return refuse('bad-request', 'bad request')
      const port = Number(header.port)
      const state = typeof header.state === 'string' ? header.state : ''
      if (op === 'cloud-login-par' && (!Number.isInteger(port) || port < 1024 || port > 65535 || !isState(state))) return refuse('bad-request', 'bad request')
      url = target
      const existing = await loadCredential(store)
      if (existing) {
        url = existing.cloudUrl
        try {
          await client(url).refresh()
          return refuse('already_connected', `This machine is already connected to ${url}. Run \`agentop cloud logout\` first.`)
        } catch (err) {
          // Only a credential the Cloud rejected may be paired over; anything else is left alone.
          if (!(err instanceof PairingRequiredError)) throw err
        }
        url = target
      }
      const c = client(url)
      if (op === 'cloud-login-par') {
        const start = await c.startLoopback({ name, ...osOf(header.os), redirectUri: `http://127.0.0.1:${port}/cb`, state })
        for (const [h, p] of pendingLoopback) if (p.expiresAt <= now()) pendingLoopback.delete(h)
        while (pendingLoopback.size >= MAX_PENDING) pendingLoopback.delete(pendingLoopback.keys().next().value!)
        const handle = randomUUID()
        pendingLoopback.set(handle, { client: c, start, url, expiresAt: now() + start.expiresIn * 1000 })
        return { ok: true, handle, authorizationUrl: start.authorizationUrl, expiresIn: start.expiresIn }
      }
      const start = await c.startPairing({ name, ...osOf(header.os) })
      for (const [h, p] of pending) if (p.expiresAt <= now()) pending.delete(h)
      while (pending.size >= MAX_PENDING) pending.delete(pending.keys().next().value!)
      const handle = randomUUID()
      pending.set(handle, { client: c, deviceCode: start.deviceCode, url, expiresAt: now() + start.expiresIn * 1000 })
      return {
        ok: true, handle,
        userCode: start.userCode,
        verificationUri: start.verificationUri,
        verificationUriComplete: start.verificationUriComplete,
        expiresIn: start.expiresIn,
        interval: start.interval,
      }
    }

    if (op === 'cloud-login-exchange') {
      const handle = typeof header.handle === 'string' ? header.handle : ''
      const code = typeof header.code === 'string' ? header.code : ''
      const p = pendingLoopback.get(handle)
      if (!p) return refuse('no_pairing', 'That sign-in is no longer waiting (the service may have restarted). Run `agentop cloud login` again.')
      if (!isCode(code)) return refuse('bad-request', 'bad request')
      url = p.url
      // One try: a code is single-use whatever the answer.
      pendingLoopback.delete(handle)
      return { ok: true, ...(await p.client.exchangeCode(code, p.start)) }
    }

    if (op === 'cloud-login-poll') {
      const handle = typeof header.handle === 'string' ? header.handle : ''
      const p = pending.get(handle)
      if (!p) return refuse('no_pairing', 'That pairing is no longer waiting (the service may have restarted). Run `agentop cloud login` again.')
      url = p.url
      const r = await p.client.poll(p.deviceCode)
      if (r.status !== 'pending' && r.status !== 'slow_down') pending.delete(handle)
      return { ok: true, ...r }
    }

    if (op === 'cloud-mk-rotate' || op === 'cloud-mk-revert') {
      // Local to this computer: no request to the Cloud is ever made, so these work with the network down.
      if (!deps.machine) return refuse('unsupported', 'This build cannot change the Cloud connection key.')
      const r = await (op === 'cloud-mk-rotate' ? deps.machine.rotate() : deps.machine.revert())
      return r.ok ? { ok: true, ...(r.already ? { already: true } : {}) } : refuse(r.code, r.sentence)
    }

    if (op === 'cloud-forget') {
      // Everything of this computer's Cloud connection, locally, with nothing asked of the Cloud, the vault or the key: the
      // credential first (it cuts the leases and wipes the audit queue), then the machine key's own gesture. Idempotent.
      if (!deps.machine) return refuse('unsupported', 'This build cannot forget this computer.')
      pending.clear()
      pendingLoopback.clear()
      await removeLocalConnection(store).catch(() => {})
      const r = await deps.machine.forget()
      return r.ok ? { ok: true, forgotten: true, ...(r.already ? { already: true } : {}) } : refuse(r.code, r.sentence)
    }

    if (op === 'cloud-logout' && header.local === true) {
      // Signing out of THIS computer needs no key and no network: a credential that cannot be opened (a lost key) is removed all the same.
      let known: string | null | undefined
      try { known = (await loadCredential(store))?.cloudUrl ?? null } catch { known = undefined }
      if (known === null) return { ok: true, connected: false }
      await removeLocalConnection(store)
      return { ok: true, connected: true, cloudUrl: known ?? '', outcome: 'removed-locally' }
    }

    const credential = await loadCredential(store)
    if (!credential) return { ok: true, connected: false }
    url = credential.cloudUrl

    if (op === 'cloud-run-intent') {
      if (!(await deps.remoteSessions?.())) return refuse('remote_sessions_off', 'Remote sessions are switched off on this computer.')
      // A computer of the person's is asked for at most Ask (no ceiling is announced); the Cloud form has its own (never Bypass).
      const intent = validCloudRunIntentBody(header.intent) ? header.intent
        : validRunIntentBody(header.intent) ? { ...header.intent, mode: clampMode(header.intent.mode, 'ask').mode } : null
      if (!intent) return refuse('bad-request', 'bad request')
      if (intent.mode === 'bypass') return refuse('bad-request', 'bad request')
      const res = await client(url).request('/v1/machine/run-intents', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(intent),
      })
      // Never echo the Cloud body: it may contain ciphertext or quote a request.
      const answer = await readCappedObject(res, SMALL_BODY_MAX)
      if (res.status === 201) return { ok: true }
      const { code, field } = runIntentRefusal(res.status, answer)
      return { ok: false, code, sentence: `The Cloud refused the request (HTTP ${res.status}).`, ...(field ? { field } : {}) }
    }

    if (op === 'cloud-status') {
      const local = publicIdentity(await loadOrCreateIdentity(store))
      try {
        const m = await client(url).getMachine()
        return {
          ok: true, connected: true, cloudUrl: url,
          machine: { id: m.id, name: m.name, kind: m.kind, os: m.os ?? null, plan: m.plan ?? null, workspaceId: m.workspaceId, pairedAt: m.pairedAt, flows: m.flows },
          signingFingerprint: local.signingFingerprint,
          envelopeFingerprint: local.envelopeFingerprint,
        }
      } catch (err) {
        if (err instanceof PairingRequiredError) return { ok: true, connected: false, cloudUrl: url, pairAgain: PAIR_AGAIN }
        throw err
      }
    }

    // cloud-logout
    if (op === 'cloud-account') {
      // (1.6) A Cloud older than 1.6 answers 404: that half is simply absent, never an empty list.
      const c = client(url)
      const [account, computers] = await Promise.all([readJson(c, PATHS.account), readJson(c, PATHS.computers)])
      return { ok: true, connected: true, account, computers }
    }

    if (op === 'cloud-consent-set') {
      const flow = header.flow
      if (!(FLOW_NAMES as readonly unknown[]).includes(flow) || typeof header.on !== 'boolean') return refuse('bad-request', 'bad request')
      const res = await client(url).request(PATHS.consent, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ flows: { [flow as string]: header.on } }) })
      const body = await readCappedObjectOrEmpty(res, SMALL_BODY_MAX) as { error?: unknown; flows?: unknown; manageUrl?: unknown }
      if (res.status === 200) return { ok: true, flows: readFlows(body.flows) }
      if (res.status === 403 && body.error === 'browser_required') return { ...refuse('browser_required', 'Only you, in the browser, can switch this on.'), ...(typeof body.manageUrl === 'string' ? { manageUrl: body.manageUrl } : {}) }
      return refuse('refused', `The Cloud at ${url} refused the change (HTTP ${res.status}).`)
    }

    const outcome = await client(url).disconnect()
    await store.remove(cloudSealedName('audit')) // the queue is bound to the pairing: it goes with the credential, not on a listener's schedule
    return { ok: true, connected: true, cloudUrl: url, outcome }
  } catch (err) {
    const reply = failure(err, url)
    // A vault that refuses stops a sign-in before any request, so the Cloud is checked on its own.
    if (!reply.ok && err instanceof Error && err.name === 'VaultRefusalError' && (op === 'cloud-login-start' || op === 'cloud-login-par')) {
      return { ...reply, vault: true, ...(await cloudAnswers(url, deps.fetch) ? {} : { cloudUnreachable: url }) }
    }
    return reply
  }
}
