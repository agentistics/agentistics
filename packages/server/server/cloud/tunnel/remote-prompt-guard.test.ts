// L-4 · remote prompt guard, table v1 (leader/specs/l4-remote-prompt-guard-v1.md): every REFUSED / ACCEPTED example,
// the line policy per harness, and the wiring on both remote paths (and only those).
import { describe, expect, test } from 'bun:test'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { Box, type BoxPorts, type LocalApi } from './box'
import { REMOTE_PROMPT_TRIGGERS, REMOTE_PROMPT_TRIGGERS_VERSION, remotePromptAuditDetail, remotePromptGuard, remotePromptSentence, type PromptPath } from './remote-prompt-guard'
import { SESSION_OPEN_PATH } from './routes'

const code = (h: string, t: string, p: PromptPath) => { const r = remotePromptGuard(h, t, p); return r.ok ? 'ok' : r.code }

describe('table v1', () => {
  test('the version and the harnesses of the table', () => {
    expect(REMOTE_PROMPT_TRIGGERS_VERSION).toBe(1)
    expect(Object.keys(REMOTE_PROMPT_TRIGGERS).sort()).toEqual(['antigravity', 'claude', 'codex', 'copilot', 'gemini', 'hermes', 'kimi', 'opencode'])
  })
  test('the sentences', () => {
    expect(remotePromptSentence('trigger', 'pt')).toBe('O texto começa com um comando do assistente; comandos não são aceitos de longe.')
    expect(remotePromptSentence('trigger', 'en')).toBe('The text starts with an assistant command; commands are not accepted remotely.')
    expect(remotePromptSentence('control', 'pt')).toBe('O texto tem caracteres de controle de terminal; não são aceitos de longe.')
    expect(remotePromptSentence('bidi')).toBe(remotePromptSentence('control'))
    expect(remotePromptAuditDetail('trigger', 2)).toBe('l4:trigger, line 2')
  })
})

describe('REFUSED', () => {
  const triggers: [string, string][] = [
    ['!id', 'plain bang'], ['/permissions', 'slash'], ['#lembre de x', 'claude memory'], ['&faça isto', 'claude background'],
    ['  /x', 'spaces'], ['\t!id', 'tab'], ['　/x', 'ideographic space'], ['﻿/x', 'BOM'], ['​!id', 'ZWSP'],
    ['‎/x', 'LRM'], ['⁠#x', 'word joiner'], ['️/x', 'variation selector'], ['／permissions', 'fullwidth slash'],
    ['！id', 'fullwidth bang'], ['∕x', 'division slash'], ['⁄x', 'fraction slash'], ['⧸x', 'big solidus'],
    ['ǃid', 'click bang'], ['﹗id', 'small bang'], ['＃x', 'fullwidth hash'], ['ㅤ/x', 'hangul filler'], ['­/x', 'soft hyphen'],
    ['᠎/x', 'mongolian vowel sep'], ['\u{E0100}/x', 'variation selector sup'], ['؜!x', 'arabic letter mark'],
  ]
  for (const [t, why] of triggers) test(`claude/open trigger: ${why}`, () => expect(code('claude', t, 'open')).toBe('trigger'))
  test('control', () => {
    for (const t of ['\u001b[31m/x', '\u001b[200~/x\u001b[201~', 'ok\u009b2J', 'a\u0007', 'a\u007fb', 'a\u0085b', 'a\u0000b', 'a\u000bb'])
      for (const p of ['open', 'composer'] as const) expect(code('claude', t, p)).toBe('control')
  })
  test('bidi', () => {
    for (const t of ['ok ‮/x', '⁦ok⁩', 'a‪b', 'a⁧b'])
      for (const p of ['open', 'composer'] as const) expect(code('claude', t, p)).toBe('bidi')
  })
  test('surrogate', () => {
    expect(code('claude', '\ud800x', 'open')).toBe('surrogate')
    expect(code('claude', 'x\udc00', 'composer')).toBe('surrogate')
    expect(code('claude', 'x\ud83d', 'open')).toBe('surrogate')
  })
  test('codex/composer: every line', () => {
    for (const t of ['ok\n!rm -rf ~', 'ok\r/permissions', 'ok\r\n/x', 'ok\u2028/x', 'ok\u2029/x']) expect(code('codex', t, 'composer')).toBe('trigger')
  })
  test('copilot/open: every line', () => expect(code('copilot', 'ok\n/x', 'open')).toBe('trigger'))
  test('kimi: strict', () => {
    for (const t of ['$ ls', ':q', '@x', '> x', '\\x', '#x', '&x'])
      for (const p of ['open', 'composer'] as const) expect(code('kimi', t, p)).toBe('trigger')
  })
  test('a harness outside the table is STRICT on every line (the permissive default is the bug)', () => {
    for (const h of ['somenew', '', 'constructor', '__proto__', 'toString']) {
      expect(code(h, '$ ls', 'open')).toBe('trigger')
      expect(code(h, 'ok\n:q', 'open')).toBe('trigger')
      expect(code(h, 'ok\n/x', 'composer')).toBe('trigger')
    }
  })
  test('the audit line number', () => {
    expect(remotePromptGuard('codex', 'a\nb\n\n/x', 'composer')).toEqual({ ok: false, code: 'trigger', line: 4 })
    expect(remotePromptGuard('codex', 'a\r\nb\u0007', 'composer')).toEqual({ ok: false, code: 'control', line: 2 })
  })
})

describe('ACCEPTED', () => {
  const fine = ['Corrija o bug em /src/app.ts', '2/3 dos testes falham', 'veja https://x.dev/a', 'Rode os testes!', 'C# ou F#?', 'use !important só aqui',
    '👨‍💻 revise o PR', '¡Hola!', '« /x »', '「/x」', 'ok\tfim', '', '\n\n', '  \n ']
  for (const t of fine) for (const p of ['open', 'composer'] as const) test(`claude/${p}: ${JSON.stringify(t)}`, () => expect(code('claude', t, p)).toBe('ok'))
  test('#123 on codex/gemini/opencode (# is not their trigger)', () => {
    for (const h of ['codex', 'gemini', 'opencode']) for (const p of ['open', 'composer'] as const) expect(code(h, '#123 quebrou', p)).toBe('ok')
  })
  test('claude/open: only the first line is checked (argv is one submission)', () => {
    expect(code('claude', 'Explique:\n/etc/hosts está errado\n## Passos', 'open')).toBe('ok')
    expect(code('claude', 'Explique:\n/etc/hosts está errado\n## Passos', 'composer')).toBe('trigger')
  })
  test('first-only harnesses on open skip lines after the first non-empty one; a leading blank line does not count as it', () => {
    for (const h of ['claude', 'codex', 'gemini', 'opencode', 'antigravity']) {
      expect(code(h, 'ok\n/x', 'open')).toBe('ok')
      expect(code(h, '\n \n/x', 'open')).toBe('trigger')
    }
    for (const h of ['copilot', 'kimi', 'hermes']) expect(code(h, 'ok\n/x', 'open')).toBe('trigger')
  })
  test('the delivered text is the normalized one: \\r, \\r\\n, U+2028/9 become \\n and nothing else changes', () => {
    expect(remotePromptGuard('claude', 'a\r\nb\rc\u2028d\u2029e\tf', 'open')).toEqual({ ok: true, text: 'a\nb\nc\nd\ne\tf' })
    expect(remotePromptGuard('claude', '', 'open')).toEqual({ ok: true, text: '' })
  })
})

// ── wiring ─────────────────────────────────────────────────────────────────────────────────────────────────
const enc = new TextEncoder()
const UUID = '0b6f3c1e-1111-4222-8333-444455556666'
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64')
function rig() {
  const sent: Record<string, unknown>[] = []
  const audits: Record<string, unknown>[] = []
  const logs: string[] = []
  const opened: unknown[] = []
  const forwarded: { path: string; body: string }[] = []
  const local: LocalApi = {
    async fetch(_m, path, _h, body) {
      if (path === '/api/fleet') return { status: 200, headers: {} as Record<string, string>, body: enc.encode(JSON.stringify({ sessions: [{ id: 's-codex', harness: 'codex' }, { id: 's-claude', harness: 'claude' }] })) }
      forwarded.push({ path, body: body ? new TextDecoder().decode(body) : '' })
      return { status: 200, headers: { 'content-type': 'application/json' }, body: enc.encode('{"ok":true}') }
    },
  }
  const ports: BoxPorts = {
    local, stream: () => () => {}, remoteSessions: () => true,
    openSession: async (r) => { opened.push(r); return { ok: true, sessionId: 'x', harness: r.harness, model: '', permissionMode: 'ask', clamped: false, state: 'starting' } },
    audit: (o, e) => audits.push({ o, ...e }), log: (l) => logs.push(l),
  }
  const box = new Box(ports, { viewerId: 'v', label: 'p', scope: 'interact', userId: 'o', ownerUserId: 'o' }, (x) => sent.push(x))
  const call = (x: unknown) => box.handle(enc.encode(JSON.stringify(x)))
  const reply = (i: number) => JSON.parse(Buffer.from(sent[i]!.body as string, 'base64').toString()) as Record<string, unknown>
  return { sent, audits, logs, opened, forwarded, call, reply }
}
const open = (r: ReturnType<typeof rig>, harness: string, prompt: string) =>
  r.call({ t: 'req', id: '1', method: 'POST', path: SESSION_OPEN_PATH, body: b64({ idempotencyKey: UUID, projectId: 'p1', harness, prompt }) })
const act = (r: ReturnType<typeof rig>, id: string, text: string) =>
  r.call({ t: 'req', id: '2', method: 'POST', path: '/api/fleet/act', body: b64({ action: 'prompt', id, text }) })

describe('session.open → 400 invalid', () => {
  test('a trigger, a control, bidi: refused, the opener never runs, the audit and the log carry the class and the line and never the text', async () => {
    for (const [t, cls] of [['!SECRET-id', 'trigger'], ['/SECRET', 'trigger'], ['SECRET\u001b[31m', 'control'], ['SECRET ‮', 'bidi'], ['SECRET\ud800', 'surrogate']] as const) {
      const r = rig()
      await open(r, 'claude', t)
      expect(r.sent[0]).toMatchObject({ status: 400 })
      expect(r.reply(0).error).toBe('invalid')
      expect(r.opened).toHaveLength(0)
      expect(r.audits).toEqual([{ o: 'refused', code: 'invalid', harness: 'claude', detail: `l4:${cls}, line 1` }])
      expect(r.logs).toHaveLength(1)
      expect(r.logs[0]).toContain(`l4:${cls}, line 1`)
      expect(JSON.stringify([r.sent, r.audits, r.logs])).not.toContain('SECRET')
    }
  })
  test('an unknown harness is STRICT here too', async () => {
    const r = rig(); await open(r, 'brandnew', '$ ls')
    expect(r.sent[0]).toMatchObject({ status: 400 }); expect(r.opened).toHaveLength(0)
  })
  test('the NORMALIZED text is what the opener gets', async () => {
    const r = rig(); await open(r, 'claude', 'a\r\nb\rc\u2028d')
    expect(r.sent[0]).toMatchObject({ status: 201 })
    expect((r.opened[0] as { prompt: string }).prompt).toBe('a\nb\nc\nd')
  })
  test('no prompt, an empty one and a plain one open as before', async () => {
    for (const p of ['', 'Corrija o bug em /src/app.ts']) { const r = rig(); await open(r, 'claude', p); expect(r.sent[0]).toMatchObject({ status: 201 }) }
  })
})

describe('session.open title: refused, never cleaned', () => {
  const t = (title: string) => r0(title)
  const r0 = async (title: string) => { const r = rig(); await r.call({ t: 'req', id: '1', method: 'POST', path: SESSION_OPEN_PATH, body: b64({ idempotencyKey: UUID, projectId: 'p1', harness: 'claude', title }) }); return r }
  test('each class is a 400 invalid with `l4:<class>, line N` and the opener never runs', async () => {
    const cases: [string, string, number][] = [
      ['Hi\u001b[31m SECRET', 'control', 1], ['SECRET\u0007', 'control', 1], ['SECRET\u007f', 'control', 1], ['SECRET\u009b2J', 'control', 1],
      ['SECRET\nx', 'control', 1], ['SECRET\rx', 'control', 1], ['SECRET\u2028x', 'control', 1], ['SECRET\u2029x', 'control', 1],
      ['SECRET \u202e', 'bidi', 1], ['SECRET\u2066x\u2069', 'bidi', 1],
    ]
    for (const [title, cls] of cases) {
      const r = await t(title)
      expect(r.sent[0]).toMatchObject({ status: 400 })
      expect(r.reply(0).error).toBe('invalid')
      expect(r.opened).toHaveLength(0)
      expect(r.audits).toHaveLength(1)
      expect(r.audits[0]).toMatchObject({ o: 'refused', code: 'invalid', harness: 'claude' })
      expect(String(r.audits[0]!.detail)).toStartWith(`l4:${cls}, line `)
      expect(JSON.stringify([r.sent, r.audits, r.logs])).not.toContain('SECRET')
    }
  })
  test('a plain title (with a tab, accents, an emoji) is accepted and delivered as is', async () => {
    for (const title of ['Revisar o PR #12', 'tab\there', 'Olá, ação ✓ 👨\u200d💻']) {
      const r = await t(title)
      expect(r.sent[0]).toMatchObject({ status: 201 })
      expect((r.opened[0] as { title: string }).title).toBe(title)
    }
  })
})

describe('tunnel act prompt → {ok:false, reason:"remote_command_trigger"}', () => {
  test('refused on the harness of the session (codex: every line), nothing reaches the local door', async () => {
    const r = rig(); await act(r, 's-codex', 'ok\nSECRET!rm\n!rm -rf ~')
    expect(r.sent[0]).toMatchObject({ status: 200 })
    expect(r.reply(0)).toMatchObject({ ok: false, reason: 'remote_command_trigger' })
    expect(r.forwarded).toHaveLength(0)
    expect(r.logs[0]).toContain('l4:trigger, line 3')
    expect(JSON.stringify([r.sent, r.logs])).not.toContain('SECRET')
  })
  test('control characters too; a session the machine does not list is STRICT', async () => {
    const r = rig(); await act(r, 's-claude', 'x\u001b[2J')
    expect(r.reply(0)).toMatchObject({ ok: false, reason: 'remote_command_trigger' })
    const u = rig(); await act(u, 'ghost', '$ ls')
    expect(u.reply(0)).toMatchObject({ ok: false, reason: 'remote_command_trigger' })
    expect(u.forwarded).toHaveLength(0)
  })
  test('an accepted prompt is forwarded NORMALIZED, other fields intact', async () => {
    const r = rig(); await act(r, 's-claude', 'veja /etc/hosts\r\nfim')
    expect(r.forwarded).toEqual([{ path: '/api/fleet/act', body: JSON.stringify({ action: 'prompt', id: 's-claude', text: 'veja /etc/hosts\nfim' }) }])
  })
  test('the other verbs are untouched', async () => {
    const r = rig()
    await r.call({ t: 'req', id: '3', method: 'POST', path: '/api/fleet/act', body: b64({ action: 'interrupt', id: 's-claude' }) })
    expect(r.forwarded).toHaveLength(1)
  })
})

describe('the guard is remote-only', () => {
  test('nothing but box.ts imports it: the local composer ("!ls" is bash mode there) never sees it', () => {
    const root = join(import.meta.dir, '..', '..')
    const hits: string[] = []
    const walk = (d: string) => {
      for (const e of readdirSync(d, { withFileTypes: true })) {
        const p = join(d, e.name)
        if (e.isDirectory()) { if (e.name !== 'node_modules') walk(p) }
        else if (/\.tsx?$/.test(e.name) && !/\.test\.ts$/.test(e.name) && readFileSync(p, 'utf8').includes('remote-prompt-guard')) hits.push(p.slice(root.length + 1))
      }
    }
    walk(root)
    expect(hits.sort()).toEqual(['cloud/tunnel/box.ts', 'cloud/tunnel/remote-prompt-guard.ts'])
  })
})
