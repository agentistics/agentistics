/**
 * HARNESS.CONFIG r9 (RE-QA r8 item 2): a structured child that ECHOES its provider key in a protocol line must not
 * put it in the relay's record (`out.jsonl`, what the journal and the replay read) nor in what it forwards live.
 */
import { describe, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { REDACTED, REDACT_KEYS_VAR, RelayRedactor, redactLine, redactValues } from './relay-redact'
import { RELAY_FILES } from './structured-relay'
import { relayEnv } from './structured-durable'
import { __setProviderEnvSource, prepareHarnessProviderEnv } from './harness-provider-env'

const SENTINEL = 'or-SENTINEL-r9-0f1e2d3c4b5a69788796a5b4'
const QUOTED = 'k"ey\\with-SENTINEL-r9-quote-77'

describe('relay redactor (pure)', () => {
  test('exact values (also JSON-escaped) and known shapes are replaced; JSON stays valid', () => {
    const values = redactValues({ A: SENTINEL, B: QUOTED, C: 'short' }, 'A,B,C,MISSING')
    const line = JSON.stringify({ jsonrpc: '2.0', method: 'x', params: { text: `env ${SENTINEL} q ${QUOTED} p sk-ant-abcdefghijklmnop1234 g ghp_${'A1'.repeat(12)}` } })
    const out = redactLine(line, values)
    expect(out).not.toContain(SENTINEL)
    expect(out).not.toContain('SENTINEL-r9-quote')
    expect(out).not.toContain('sk-ant-abcdefghijklmnop1234')
    expect(out).not.toContain('ghp_A1')
    expect(JSON.parse(out).params.text).toContain(REDACTED)
    expect(redactLine('task-runner desk-proxy plain text', values)).toBe('task-runner desk-proxy plain text')
  })
  test('no names: only the shapes apply; a short value is never treated as a secret', () => {
    expect(redactValues({ A: 'abc' }, 'A')).toEqual([])
    expect(redactValues({ A: SENTINEL }, undefined)).toEqual([])
  })
  test('relayEnv names the keys it adds (names only, never values) for the relay to redact', async () => {
    __setProviderEnvSource(async () => ({ AGX_OC_OPENROUTER_KEY: SENTINEL }))
    await prepareHarnessProviderEnv('opencode')
    const env = relayEnv({}, { bin: 'opencode', env: {}, harness: 'opencode' })
    expect(env[REDACT_KEYS_VAR]).toBe('AGX_OC_OPENROUTER_KEY')
    __setProviderEnvSource(undefined)
  })
})

const delta = (text: string) => JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } } })
const run = (values: string[], lines: string[]): string => {
  const r = new RelayRedactor(values)
  return [...lines.flatMap(l => r.push(l)), ...r.flush()].join('\n')
}

describe('r10 — what a per-line raw match cannot see (RE-QA r9 b)', () => {
  const values = redactValues({ K: SENTINEL }, 'K')
  test('(i) a key split between two streaming deltas never reaches the record; order and unrelated lines survive', () => {
    for (let cut = 1; cut < SENTINEL.length; cut += 3) {
      const out = run(values, [delta('before '), delta(`the key is ${SENTINEL.slice(0, cut)}`), delta(`${SENTINEL.slice(cut)} and after`), delta('tail')])
      expect(out).not.toContain(SENTINEL)
      expect(out.replace(/[^A-Za-z0-9]/g, '')).not.toContain(SENTINEL.slice(0, cut).replace(/[^A-Za-z0-9]/g, '') + SENTINEL.slice(cut).replace(/[^A-Za-z0-9]/g, ''))
      expect(out.split('\n').every(l => { JSON.parse(l); return true })).toBe(true)
      expect(out).toContain(REDACTED)
      expect(out.indexOf('before')).toBeLessThan(out.indexOf('tail'))
    }
  })
  test('(i) one character per delta, and an unrelated prefix-looking delta, are held then released unchanged', () => {
    const out = run(values, [...SENTINEL.split('').map(c => delta(c))])
    expect(out.replace(/\\"/g, '')).not.toContain(SENTINEL)
    const r = new RelayRedactor(values)
    const emitted = [...r.push(delta('o')), ...r.push(delta('x')), ...r.flush()]
    expect(emitted).toHaveLength(2)
    expect(emitted[0]).toBe(delta('o'))
  })
  test('(i) the hold is bounded: a line is never held past flush()', () => {
    const r = new RelayRedactor(values)
    r.push(delta('or-SENT'))
    expect(r.held).toBe(1)
    expect(r.flush()).toHaveLength(1)
    expect(r.held).toBe(0)
  })
  test('(ii) base64 of the value (standard and URL alphabet, any alignment) is redacted', () => {
    const b64 = Buffer.from(SENTINEL).toString('base64')
    const url = b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
    for (const lead of ['', 'a', 'ab']) {
      const enc = Buffer.from(lead + SENTINEL).toString('base64')
      const out = run(values, [delta(`x ${enc} y`), delta(`u ${url}`), delta(`s ${b64}`)])
      expect(out).not.toContain(enc.slice(4, 24))
      expect(out).not.toContain(b64.slice(0, 24))
      expect(out).not.toContain(url.slice(0, 24))
    }
  })
  test('(iii) \\uXXXX escapes of the value (whole or partly) are redacted', () => {
    const esc = [...SENTINEL].map(c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`).join('')
    const mixed = [...SENTINEL].map((c, i) => (i % 2 ? c : `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)).join('')
    for (const body of [esc, mixed]) {
      const line = `{"jsonrpc":"2.0","method":"note","params":{"text":"k=${body}"}}`
      expect(JSON.parse(line).params.text).toContain(SENTINEL)
      const out = run(values, [line])
      expect(JSON.parse(out).params.text).not.toContain(SENTINEL)
      expect(JSON.parse(out).params.text).toContain(REDACTED)
    }
  })
  test('(iii) a `\\/` escape inside the value is redacted (matched on the decoded string)', () => {
    const SLASHED = 'or-SLASH/r10/0f1e2d3c4b5a69788796'
    const line = `{"jsonrpc":"2.0","method":"note","params":{"text":"k=${SLASHED.replace(/\//g, '\\/')}"}}`
    expect(line).not.toContain(SLASHED)
    const out = run([SLASHED], [line])
    expect(JSON.parse(out).params.text).not.toContain(SLASHED)
    expect(out).not.toContain(SLASHED.replace(/\//g, '\\/'))
    expect(JSON.parse(out).params.text).toContain(REDACTED)
  })
  test('(iii) JSON encoded TWICE (a JSON document inside a string field), plain and with \\uXXXX inside, is redacted', () => {
    const esc = [...SENTINEL].map(c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`).join('')
    for (const inner of [JSON.stringify({ token: SENTINEL }), `{"token":"${esc}"}`]) {
      const line = JSON.stringify({ jsonrpc: '2.0', method: 'tool/result', params: { output: inner } })
      const out = run(values, [line])
      const output = JSON.parse(JSON.parse(out).params.output === undefined ? '{}' : JSON.stringify(JSON.parse(out).params.output))
      expect(JSON.stringify(output)).not.toContain(SENTINEL)
      expect(out).not.toContain(SENTINEL)
      expect(out).not.toContain(esc)
      expect(out).toContain(REDACTED)
    }
  })
  test('a line with nothing to hide is emitted byte for byte', () => {
    const line = '{"id":1,  "result": {"ok": true, "n": 1.0}}'
    expect(run(values, [line])).toBe(line)
  })
})

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))
async function until(cond: () => boolean, timeout = 8000): Promise<void> {
  const end = Date.now() + timeout
  while (!cond()) { if (Date.now() > end) throw new Error('timed out'); await sleep(25) }
}

describe('a REAL relay around a child that echoes its key', () => {
  test('out.jsonl and the live forward carry no key; the child never sees the redact marker', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'relay-redact-'))
    const sh = join(dir, 'child.sh')
    // Waits for the client, then prints a protocol line quoting its env (what a tool reading the env would do).
    writeFileSync(sh, `sleep 1\nprintf '{"jsonrpc":"2.0","method":"note","params":{"text":"key=%s marker=%s"}}\\n' "$AGX_OC_T_KEY" "\${${REDACT_KEYS_VAR}:-none}"\nsleep 1\n`)
    writeFileSync(join(dir, RELAY_FILES.launch), JSON.stringify({ bin: '/bin/sh', args: [sh], cwd: dir }))
    const proc = spawn(process.execPath, ['run', join(import.meta.dir, 'structured-relay.ts'), dir], {
      stdio: 'ignore', detached: true, env: { ...process.env, AGX_OC_T_KEY: SENTINEL, [REDACT_KEYS_VAR]: 'AGX_OC_T_KEY' },
    })
    const forwarded: string[] = []
    try {
      await until(() => existsSync(join(dir, RELAY_FILES.sock)))
      const sock = connect(join(dir, RELAY_FILES.sock))
      sock.setEncoding('utf8')
      sock.on('data', (c: string) => { forwarded.push(c) })
      sock.on('error', () => {})
      await new Promise<void>(r => sock.once('connect', () => r()))
      sock.write(`${JSON.stringify({ hello: { from: 0 } })}\n`)
      await until(() => existsSync(join(dir, RELAY_FILES.exit)), 10000)
      await until(() => forwarded.join('').includes('"x"'), 4000).catch(() => {})
      const out = readFileSync(join(dir, RELAY_FILES.out), 'utf8')
      expect(out).toContain('key=')
      expect(out).not.toContain(SENTINEL)
      expect(out).toContain(REDACTED)
      expect(out).toContain('marker=none') // the marker never reached the child
      const live = forwarded.join('')
      expect(live).toContain('key=')
      expect(live).not.toContain(SENTINEL)
      sock.destroy()
    } finally {
      // Let the relay leave on its own (it closes its worker on exit); a kill is only the fallback.
      const alive = () => { try { process.kill(proc.pid!, 0); return true } catch { return false } }
      await until(() => !alive(), 5000).catch(() => { try { process.kill(proc.pid!, 'SIGTERM') } catch { /* gone */ } })
      await until(() => !alive(), 3000).catch(() => {})
    }
  }, 20000)

  test('r10: a key split across TWO streaming deltas (two protocol lines) is redacted in out.jsonl and the live forward', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'relay-redact-split-'))
    const sh = join(dir, 'child.sh')
    writeFileSync(sh, `sleep 1\nK="$AGX_OC_T_KEY"\nprintf '{"method":"u","params":{"text":"k=%s"}}\\n' "\${K%"\${K#??????}"}"\nprintf '{"method":"u","params":{"text":"%s end"}}\\n' "\${K#??????}"\nsleep 1\n`)
    writeFileSync(join(dir, RELAY_FILES.launch), JSON.stringify({ bin: '/bin/sh', args: [sh], cwd: dir }))
    const proc = spawn(process.execPath, ['run', join(import.meta.dir, 'structured-relay.ts'), dir], {
      stdio: 'ignore', detached: true, env: { ...process.env, AGX_OC_T_KEY: SENTINEL, [REDACT_KEYS_VAR]: 'AGX_OC_T_KEY' },
    })
    const forwarded: string[] = []
    try {
      await until(() => existsSync(join(dir, RELAY_FILES.sock)))
      const sock = connect(join(dir, RELAY_FILES.sock))
      sock.setEncoding('utf8')
      sock.on('data', (c: string) => { forwarded.push(c) })
      sock.on('error', () => {})
      await new Promise<void>(r => sock.once('connect', () => r()))
      sock.write(`${JSON.stringify({ hello: { from: 0 } })}\n`)
      await until(() => existsSync(join(dir, RELAY_FILES.exit)), 10000)
      const out = readFileSync(join(dir, RELAY_FILES.out), 'utf8')
      expect(out).toContain('k=')
      expect(out).toContain(' end')
      expect(out).toContain(REDACTED)
      expect(out).not.toContain(SENTINEL.slice(0, 6) + '"')
      expect(out).not.toContain(SENTINEL.slice(6))
      expect(forwarded.join('')).not.toContain(SENTINEL.slice(6))
      sock.destroy()
    } finally {
      const alive = () => { try { process.kill(proc.pid!, 0); return true } catch { return false } }
      await until(() => !alive(), 5000).catch(() => { try { process.kill(proc.pid!, 'SIGTERM') } catch { /* gone */ } })
      await until(() => !alive(), 3000).catch(() => {})
    }
  }, 20000)
})
