/**
 * `agentop cloud backup passkey add [--label <name>] | list | remove <id> | test [<id>]` and the passkey half of a
 * restore (PV.7b). This process is a vault CLIENT: the ephemeral key, the PRF output and the backup key live only in
 * the service (cloud/backup-passkey.ts). Here: the keys page link, a terminal QR, the check code, the long-poll loop
 * and the paste fallback — and the sentences.
 */
import { createInterface } from 'node:readline'
import { qrMatrix } from '../../web/src/lib/qr'

/** Text from the service/Cloud printed to a terminal: no control characters. */
const clean = (v: unknown): string => String(v ?? '').replace(/[\u0000-\u001f\u007f-\u009f]/g, '').slice(0, 2000)

export type PasskeyCall = (req: { op: string } & Record<string, unknown>) => Promise<Record<string, unknown>>

/** A QR in half blocks (two module rows per text line), dark modules on a light quiet zone. Null when it does not fit. */
export function terminalQr(text: string): string[] | null {
  let m: boolean[][]
  try { m = qrMatrix(text) } catch { return null }
  const q = 2
  const size = m.length + 2 * q
  const dark = (r: number, c: number) => r >= q && c >= q && r < m.length + q && c < m.length + q && m[r - q]![c - q] === true
  const lines: string[] = []
  for (let r = 0; r < size; r += 2) {
    let line = ''
    for (let c = 0; c < size; c++) {
      const top = dark(r, c), bottom = r + 1 < size && dark(r + 1, c)
      // Light is the printed block: the code reads on a dark terminal background too.
      line += top && bottom ? ' ' : top ? '▄' : bottom ? '▀' : '█'
    }
    lines.push(line)
  }
  return lines
}

export interface CeremonyIo {
  out: (l: string) => void
  err: (l: string) => void
  /** Lines the person types while the ceremony waits (the `agk1.` paste). Absent = no paste. */
  lines?: () => AsyncIterator<string>
  now?: () => number
  showQr?: boolean
}

export type CeremonyResult = { ok: true; reply: Record<string, unknown> } | { ok: false; sentence: string }

/**
 * Show the link, then wait: each poll is a long-poll in the service (≤ 25 s). A line typed meanwhile that starts with
 * `agk1.` is handed to the service as the page's answer; anything else is ignored with a hint.
 */
export async function runCeremony(call: PasskeyCall, begin: Record<string, unknown>, io: CeremonyIo): Promise<CeremonyResult> {
  const b = await call({ op: 'cloud-passkey-begin', ...begin })
  const url = clean(b.url)
  const code = clean(b.code)
  io.out('')
  io.out(begin.purpose === 'register'
    ? 'Open this link on your PHONE (recommended: the passkey is born in its password manager and goes with you to a new phone):'
    : 'Open this link where your recovery passkey lives (your phone, or this computer\'s password manager):')
  io.out(`  ${url}`)
  const qr = io.showQr === false ? null : terminalQr(url)
  if (qr) { io.out(''); for (const l of qr) io.out(`  ${l}`) }
  io.out('')
  io.out(`Check: the page must show the code ${code}. If it shows another, close it.`)
  io.out(`The link works for ${Math.round(Number(b.expiresIn ?? 600) / 60)} minutes. If the page shows text starting with "agk1.", paste it here and press Enter.`)

  const iter = io.lines?.()
  let pending: Promise<IteratorResult<string>> | null = iter ? iter.next() : null
  let poll: Promise<Record<string, unknown>> | null = null
  try {
    for (;;) {
      poll ??= call({ op: 'cloud-passkey-poll', handle: b.handle, wait: 25 })
      const first = pending
        ? await Promise.race([poll.then(r => ({ kind: 'poll' as const, r })), pending.then(line => ({ kind: 'line' as const, line }))])
        : { kind: 'poll' as const, r: await poll }
      if (first.kind === 'poll') {
        poll = null
        const done = settled(first.r)
        if (done) return done
        continue
      }
      // A typed line; the poll in flight is kept and awaited on the next turn.
      pending = first.line.done || !iter ? null : iter.next()
      const text = first.line.done ? '' : first.line.value.trim()
      if (!text) continue
      if (!text.startsWith('agk1.')) { io.err('That is not the text the keys page shows (it starts with "agk1."). Still waiting…'); continue }
      try {
        const done = settled(await call({ op: 'cloud-passkey-paste', handle: b.handle, text }))
        if (done) { poll?.catch(() => {}); return done }
      } catch (e) {
        if (e instanceof Error && (e as { code?: unknown }).code === 'seal_refused') { io.err(e.message); continue }
        poll?.catch(() => {})
        throw e
      }
    }
  } finally {
    await iter?.return?.()
  }
}

function settled(r: Record<string, unknown>): CeremonyResult | null {
  if (r.state === 'waiting') return null
  if (r.state === 'expired') return { ok: false, sentence: 'The link expired before the keys page answered (ten minutes). Nothing was changed. Start again.' }
  if (r.state === 'unsupported') return { ok: false, sentence: clean(r.sentence) || 'This password manager cannot hold backup keys yet. Keep using your 24 recovery words.' }
  return { ok: true, reply: r }
}

export interface PasskeyCliDeps {
  call: PasskeyCall
  out: (l: string) => void
  err: (l: string) => void
  lang: 'pt' | 'en'
  prompt: (q: string) => Promise<string>
  lines?: () => AsyncIterator<string>
  showQr?: boolean
}

export type PasskeyCommand =
  | { verb: 'add'; label?: string }
  | { verb: 'list' }
  | { verb: 'remove'; id: string }
  | { verb: 'test'; id?: string }

export function parsePasskeyArgs(rest: readonly string[]): PasskeyCommand | null {
  const [verb, ...a] = rest
  if (verb === 'list' && a.length === 0) return { verb: 'list' }
  if (verb === 'remove' && a.length === 1 && a[0]) return { verb: 'remove', id: a[0] }
  if (verb === 'test' && a.length <= 1) return { verb: 'test', ...(a[0] ? { id: a[0] } : {}) }
  if (verb === 'add') {
    if (a.length === 0) return { verb: 'add' }
    if (a.length === 2 && a[0] === '--label' && a[1]?.trim()) return { verb: 'add', label: a[1] }
  }
  return null
}

const shortId = (id: unknown) => `…${clean(id).slice(-6)}`

export async function runPasskey(cmd: PasskeyCommand, d: PasskeyCliDeps): Promise<number> {
  const { call, out, err } = d
  if (cmd.verb === 'list') {
    const r = await call({ op: 'cloud-passkey-list' })
    const list = (r.passkeys as { credentialId: string; label: string; createdAt: string }[]) ?? []
    if (!list.length) out('No approved recovery passkey. Add one with `agentop cloud backup passkey add --label "My phone"`.')
    for (const p of list) out(`  ${clean(p.label).padEnd(24)} ${shortId(p.credentialId)}  added ${clean(p.createdAt).slice(0, 10)}  id ${clean(p.credentialId)}`)
    const rp = r.recoveryPasskey as { active?: boolean; tested?: boolean } | null
    if (list.length) out(rp?.tested ? 'A test unlock passed on this machine.' : 'No test unlock has passed on this machine yet: `agentop cloud backup passkey test`.')
    out('Passkeys waiting for approval are listed only in the Cloud (browser).')
    return 0
  }
  if (cmd.verb === 'remove') {
    const r = await call({ op: 'cloud-passkey-remove', credentialId: cmd.id })
    out(`Removed the passkey ${shortId(r.removed)}: its wrap is destroyed, so it no longer opens anything. Delete it from your password manager too.`)
    if (r.left === 0) out('You have no recovery passkey left: your 24 recovery words are again the only way in.')
    return 0
  }
  if (cmd.verb === 'test') {
    out('A test unlock: the passkey opens your backup key once, here, to prove it works. Nothing is changed but that record.')
    const res = await runCeremony(call, { purpose: 'test', lang: d.lang, ...(cmd.id ? { credentialId: cmd.id } : {}) }, { out, err, ...(d.lines ? { lines: d.lines } : {}), ...(d.showQr === false ? { showQr: false } : {}) })
    if (!res.ok) { err(res.sentence); return 1 }
    out(`The passkey "${clean(res.reply.label)}" opens your backup key. Your 24 words stay the master key; the reminder to save them is now monthly.`)
    return 0
  }

  out('Your 24 recovery words stay the master key. A recovery passkey is one more way to open your backups.')
  out('Note: anyone who gets into your Google or Apple account AND your agentistics account can open your backups. Protect both.')
  const res = await runCeremony(call, { purpose: 'register', lang: d.lang, label: cmd.label ?? 'My phone' }, { out, err, ...(d.lines ? { lines: d.lines } : {}), ...(d.showQr === false ? { showQr: false } : {}) })
  if (!res.ok) { err(res.sentence); return 1 }
  out('')
  out(`The passkey "${clean(res.reply.label)}" (${shortId(res.reply.credentialId)}) is waiting for your approval. Approve it in the browser within 24 hours:`)
  out(`  ${clean(res.reply.approveUrl)}`)
  const again = (await d.prompt('After approving, press Enter to run a test unlock (or type "skip")')).trim().toLowerCase()
  if (again === 'skip' || again === 's') { out('Skipped. Test it later with `agentop cloud backup passkey test`.'); return 0 }
  try {
    // The passkey is registered either way: a failed test is said, and is not a failed `add`.
    const t = await runPasskey({ verb: 'test', id: String(res.reply.credentialId) }, d)
    if (t !== 0) err('The passkey is added; the test did not pass. Try again later with `agentop cloud backup passkey test`.')
  } catch (e) {
    err(`${e instanceof Error ? e.message : String(e)} The passkey is added; test it later with \`agentop cloud backup passkey test\`.`)
  }
  return 0
}

/**
 * The passkey half of a recovery: when the Cloud lists approved passkeys, ask "words or passkey"; a passkey opens the
 * key through the page, otherwise the caller asks for the words. Returns `words` when the person chose them.
 */
export async function recoverWithChoice(
  status: Record<string, unknown>, d: PasskeyCliDeps,
): Promise<{ via: 'words' } | { via: 'passkey'; ok: true; fingerprint: string } | { via: 'passkey'; ok: false; sentence: string }> {
  const labels = ((status.passkeys as { label: string }[] | undefined) ?? []).map(p => clean(p.label))
  if (!labels.length) return { via: 'words' }
  d.out(`Open your backup key with: 1) your 24 recovery words, or 2) a recovery passkey (${labels.join(', ')}).`)
  const pick = (await d.prompt('1 or 2')).trim()
  if (pick !== '2') return { via: 'words' }
  const res = await runCeremony(d.call, { purpose: 'unlock', lang: d.lang }, { out: d.out, err: d.err, ...(d.lines ? { lines: d.lines } : {}), ...(d.showQr === false ? { showQr: false } : {}) })
  if (!res.ok) return { via: 'passkey', ok: false, sentence: res.sentence }
  d.out(`The passkey "${clean(res.reply.label)}" opened your backup key, and it was sealed on this machine. Your other machines were told.`)
  d.out('Lost your 24 words? Make new ones from a machine that has the key: `agentop cloud keys words`.')
  return { via: 'passkey', ok: true, fingerprint: clean(res.reply.fingerprint) }
}

/** stdin lines, for the paste fallback (a TTY only: a pipe is not a person). */
export function stdinLines(): (() => AsyncIterator<string>) | undefined {
  if (process.stdin.isTTY !== true) return undefined
  return () => {
    const rl = createInterface({ input: process.stdin, terminal: false })
    const it = rl[Symbol.asyncIterator]()
    return { next: () => it.next(), return: async () => { rl.close(); return { done: true, value: undefined } } }
  }
}
