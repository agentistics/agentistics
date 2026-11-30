// PV.7b — the CLI half of the recovery passkey: arguments, the terminal QR, the ceremony loop (poll + paste) and the
// "words or passkey" choice of a restore, with the service stubbed.
import { describe, expect, test } from 'bun:test'
import { parseCloudArgs, runCloud } from './cli-cloud'
import { runRestoreCloud } from './cli-backup'
import { cliStrings } from './cli-i18n'
import { terminalQr } from './cli-passkey'
import type { CloudAsk } from './cloud/backup-destination'

const URL_ = 'https://keys.agentistics.com.br/#v=1&op=register&s=L2uaJQp-9-cfGR6oSpMXeA&e=YphM4ET4EwFjHvQcEN-Lx3Y0aBZJISwb-RYWzANTpDQ&u=bicu921MGVqbTJo_eYv_7g&n=agentistics+backup+key&l=en&x=1795000000'

function lines(items: string[], gapMs = 0): () => AsyncIterator<string> {
  return () => {
    let i = 0
    return { next: async () => { if (gapMs) await new Promise(r => setTimeout(r, gapMs)); return i < items.length ? { done: false, value: items[i++]! } : new Promise<IteratorResult<string>>(() => {}) }, return: async () => ({ done: true, value: undefined }) }
  }
}

describe('arguments', () => {
  test('cloud backup passkey …', () => {
    expect(parseCloudArgs(['backup', 'passkey', 'add'])).toEqual({ kind: 'passkey', cmd: { verb: 'add' } })
    expect(parseCloudArgs(['backup', 'passkey', 'add', '--label', 'iPhone'])).toEqual({ kind: 'passkey', cmd: { verb: 'add', label: 'iPhone' } })
    expect(parseCloudArgs(['backup', 'passkey', 'list'])).toEqual({ kind: 'passkey', cmd: { verb: 'list' } })
    expect(parseCloudArgs(['backup', 'passkey', 'remove', 'abc123'])).toEqual({ kind: 'passkey', cmd: { verb: 'remove', id: 'abc123' } })
    expect(parseCloudArgs(['backup', 'passkey', 'test'])).toEqual({ kind: 'passkey', cmd: { verb: 'test' } })
    expect(parseCloudArgs(['backup', 'passkey', 'remove']).kind).toBe('error')
    expect(parseCloudArgs(['backup', 'passkey', 'add', '--label']).kind).toBe('error')
  })
})

test('the terminal QR is drawn in half blocks with a quiet zone, and a link too long for it draws nothing', () => {
  const qr = terminalQr(URL_)!
  expect(qr.length).toBeGreaterThan(10)
  expect(new Set(qr.map(l => l.length)).size).toBe(1)
  expect(qr[0]).toMatch(/^█+$/)
  expect(terminalQr('x'.repeat(400))).toBeNull()
})

function stubService(script: { poll: Record<string, unknown>[]; paste?: Record<string, unknown> }) {
  const calls: Record<string, unknown>[] = []
  const ask = async (req: { op: string } & Record<string, unknown>) => {
    calls.push(req)
    switch (req.op) {
      case 'cloud-passkey-begin': return { ok: true, handle: 'h1', url: URL_, code: 'BJTFQM', expiresIn: 600 }
      case 'cloud-passkey-poll': return script.poll.shift() ?? new Promise(() => {})
      case 'cloud-passkey-paste': return script.paste
      case 'cloud-passkey-list': return { ok: true, passkeys: [{ credentialId: '5fduuoYwR0FVty-NUYdPZQ', label: 'iPhone', createdAt: '2026-11-29T10:00:00Z' }], recoveryPasskey: { active: true, tested: true } }
      case 'cloud-passkey-remove': return { ok: true, removed: '5fduuoYwR0FVty-NUYdPZQ', left: 0 }
      case 'cloud-keys-status': return { ok: true, local: false, cloud: true, passkeys: [{ credentialId: 'c', label: 'iPhone', createdAt: 'x' }] }
    }
    return { ok: false, code: 'x', sentence: 'x' }
  }
  return { calls, ask }
}

describe('agentop cloud backup passkey add', () => {
  test('link + QR + code, waits, shows the approval link, then runs the test unlock', async () => {
    const s = stubService({ poll: [
      { ok: true, state: 'waiting' },
      { ok: true, state: 'pending', credentialId: '5fduuoYwR0FVty-NUYdPZQ', label: 'iPhone', approveUrl: 'https://cloud.example.test/keys/approve/x' },
      { ok: true, state: 'tested', label: 'iPhone' },
    ] })
    const out: string[] = [], err: string[] = []
    const code = await runCloud(['backup', 'passkey', 'add', '--label', 'iPhone'], {
      prefs: async () => ({}), serviceDown: 'down', ask: s.ask, out: l => out.push(l), err: l => err.push(l), prompt: async () => '',
    })
    expect(code).toBe(0)
    const text = out.join('\n')
    expect(text).toContain(URL_)
    expect(text).toContain('BJTFQM')
    expect(text).toContain('▄')
    expect(text).toContain('https://cloud.example.test/keys/approve/x')
    expect(text).toContain('reminder to save them is now monthly')
    expect(s.calls.filter(c => c.op === 'cloud-passkey-begin').map(c => c.purpose)).toEqual(['register', 'test'])
    expect(s.calls.find(c => c.op === 'cloud-passkey-begin')).toMatchObject({ label: 'iPhone' })
  })

  test('a pasted agk1. line goes to the service at once; junk is answered and the wait goes on', async () => {
    const s = stubService({ poll: [], paste: { ok: true, state: 'pending', credentialId: 'abcdef123456', label: 'Mac', approveUrl: 'https://cloud.example.test/a' } })
    const out: string[] = [], err: string[] = []
    const code = await runCloud(['backup', 'passkey', 'add'], {
      prefs: async () => ({}), serviceDown: 'down', ask: s.ask, out: l => out.push(l), err: l => err.push(l), prompt: async () => 'skip', showQr: false,
      lines: lines(['hello', 'agk1.eyJ2IjoxfQ'], 5),
    })
    expect(code).toBe(0)
    expect(err.join('\n')).toContain('starts with "agk1."')
    expect(s.calls.find(c => c.op === 'cloud-passkey-paste')).toMatchObject({ handle: 'h1', text: 'agk1.eyJ2IjoxfQ' })
    expect(out.join('\n')).toContain('Skipped')
  })

  test('expired and unsupported are said in words', async () => {
    for (const [poll, words] of [[{ ok: true, state: 'expired' }, 'expired'], [{ ok: true, state: 'unsupported', sentence: 'This password manager cannot hold backup keys yet' }, 'cannot hold backup keys']] as const) {
      const s = stubService({ poll: [poll] })
      const err: string[] = []
      const code = await runCloud(['backup', 'passkey', 'add'], { prefs: async () => ({}), serviceDown: 'down', ask: s.ask, out: () => {}, err: l => err.push(l), prompt: async () => '', showQr: false })
      expect(code).toBe(1)
      expect(err.join('\n')).toContain(words)
    }
  })

  test('list and remove', async () => {
    const s = stubService({ poll: [] })
    const out: string[] = []
    expect(await runCloud(['backup', 'passkey', 'list'], { prefs: async () => ({}), serviceDown: 'down', ask: s.ask, out: l => out.push(l) })).toBe(0)
    expect(out.join('\n')).toContain('iPhone')
    expect(await runCloud(['backup', 'passkey', 'remove', 'PZQ'], { prefs: async () => ({}), serviceDown: 'down', ask: s.ask, out: l => out.push(l) })).toBe(0)
    expect(out.join('\n')).toContain('your 24 recovery words are again the only way in')
  })
})

describe('restore: words or passkey', () => {
  test('with approved passkeys the restore offers the choice; "2" opens the key through the page, no words asked', async () => {
    const s = stubService({ poll: [{ ok: true, state: 'opened', label: 'iPhone', fingerprint: 'ffff' }] })
    let wordsAsked = false
    const ask: CloudAsk = async (req) => {
      if (req.op === 'cloud-backup-list') return { ok: true, machineId: 'm', backups: [], recoverable: [], overQuota: false }
      return (await s.ask(req)) as never
    }
    const log: string[] = []
    await runRestoreCloud([], l => log.push(l), cliStrings('en'), { ask, prompt: async () => '2', words: async () => { wordsAsked = true; return null }, showQr: false })
    expect(wordsAsked).toBe(false)
    expect(s.calls.find(c => c.op === 'cloud-passkey-begin')).toMatchObject({ purpose: 'unlock' })
    expect(log.join('\n')).toContain('opened your backup key')
  })

  test('"1" keeps the words path', async () => {
    const s = stubService({ poll: [] })
    let wordsAsked = false
    const ask: CloudAsk = async (req) => (req.op === 'cloud-keys-recover' ? { ok: false, code: 'wrong-words', sentence: 'no' } : (await s.ask(req)) as never)
    const code = await runRestoreCloud([], () => {}, cliStrings('en'), { ask, prompt: async () => '1', words: async () => { wordsAsked = true; return 'abandon' }, showQr: false })
    expect(code).toBe(1)
    expect(wordsAsked).toBe(true)
    expect(s.calls.some(c => c.op === 'cloud-passkey-begin')).toBe(false)
  })
})
