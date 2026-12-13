import { describe, expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { UseRequestDialog, grantAsk, grantAskWords, useRequestWords } from './VaultUseRequestCard'
import { installWindowStub } from '../../lib/windowStub.testutil'
import type { VaultUseRequest } from '../../lib/vaultApi'

const req: VaultUseRequest = { id: 'use-1', sessionTitle: 'Painel', harness: 'codex', name: 'OpenAI', field: 'value', command: 'curl https://example.invalid', flags: ['network'], count: 1, expiresAt: 0 }

describe('VaultUseRequestCard', () => {
  test('pt and en words: who asks, which secret, the command, the warning, Approve/Deny — and never a value', () => {
    const pt = useRequestWords(req, 'pt'), en = useRequestWords(req, 'en')
    expect(pt.title).toBe('Um agente quer usar um segredo'); expect(en.title).toBe('An agent wants to use a secret')
    expect([pt.confirm, pt.cancel]).toEqual(['Aprovar', 'Negar']); expect([en.confirm, en.cancel]).toEqual(['Approve', 'Deny'])
    expect(pt.message).toContain('Painel (codex) — OpenAI · value'); expect(pt.message).toContain('curl https://example.invalid'); expect(pt.message).toContain('Pode guardar o segredo.')
    expect(en.message).toContain('This command may keep the secret.')
    expect(useRequestWords(req, 'pt', true).confirm).toBe('Confirmando…'); expect(useRequestWords(req, 'en', true).confirm).toBe('Confirming…')
    expect(useRequestWords({ ...req, flags: [], command: null }, 'en').message).toBe('Painel (codex) — OpenAI · value')
  })
  test('renders through the shared ConfirmModal with both buttons', () => {
    const stub = installWindowStub({ innerWidth: 1280 })
    try {
    for (const lang of ['pt', 'en'] as const) {
      const html = renderToStaticMarkup(<UseRequestDialog request={req} lang={lang} busy={false} onDecide={() => {}} onClose={() => {}} />)
      const w = useRequestWords(req, lang)
      expect(html).toContain(w.cancel); expect(html).toContain(w.confirm)
    }
    } finally { stub.restore() }
  })
})

describe('COFRE.M3 — an agent asks for references from the three places', () => {
  const ask = { id: 'vgq_1', sessionId: 'mgd-session-1', refs: ['vault://org.stripe', 'vault://ws.db', 'vault://mine'], reason: 'deploy', at: 0 }
  test('each reference names its place; personal ones point at the :vault picker', () => {
    const pt = grantAskWords(ask, 'pt'), en = grantAskWords(ask, 'en')
    expect(pt.message).toContain('vault://org.stripe · Organização')
    expect(pt.message).toContain('vault://ws.db · Workspace')
    expect(en.message).toContain('vault://mine · Personal')
    expect(en.message).toContain(':vault picker')
    expect([pt.confirm, en.confirm]).toEqual(['Liberar', 'Grant'])
    expect(grantAskWords({ ...ask, refs: ['vault://mine'] }, 'en').confirm).toBe('Got it')
  })
  test('granting asks the Cloud for the ASKING session id, remote refs only; personal refs are left to the picker', async () => {
    const calls: { sessionId: string; ids: string[] }[] = []
    const source = { kind: 'cloud', load: async () => ({ state: 'ready', keys: [
      { id: 'k1', place: 'org', name: 'Stripe', ref: 'vault://org.stripe' }, { id: 'k2', place: 'ws', name: 'DB', ref: 'vault://ws.db' },
    ] }) } as any
    const r = await grantAsk(ask, {
      source,
      personal: (sid: string) => async () => ({ ok: true }) as any,
      grant: (async (a: any) => { calls.push({ sessionId: a.sessionId, ids: a.remote.map((x: any) => x.id) }); return { ok: true } }) as any,
    })
    expect(r).toEqual({ ok: true, missing: [] })
    expect(calls).toEqual([{ sessionId: 'mgd-session-1', ids: ['k1', 'k2'] }])
  })
  test('a reference the Cloud does not list is reported missing, nothing granted for it', async () => {
    const source = { kind: 'cloud', load: async () => ({ state: 'ready', keys: [] }) } as any
    const r = await grantAsk({ ...ask, refs: ['vault://org.gone'] }, { source, personal: (() => async () => ({ ok: true })) as any, grant: (async () => { throw new Error('must not grant') }) as any })
    expect(r).toEqual({ ok: false, missing: ['vault://org.gone'] })
  })
  test('a remote-only ask while the personal vault is locked asks for the unlock, reads again and grants; never the generic "not granted"', async () => {
    let unlocked = false, asked = 0
    const source = { kind: 'machine', load: async () => (unlocked ? { state: 'ready', keys: [{ id: 'k1', place: 'org', name: 'Stripe', ref: 'vault://org.stripe' }] } : { state: 'locked', keys: [] }) } as any
    const calls: string[][] = []
    const r = await grantAsk({ ...ask, refs: ['vault://org.stripe'] }, {
      source, personal: (() => async () => ({ ok: true })) as any,
      grant: (async (a: any) => { calls.push(a.remote.map((x: any) => x.id)); return { ok: true } }) as any,
      unlock: async () => { asked++; unlocked = true; return true },
    })
    expect(asked).toBe(1)
    expect(r).toEqual({ ok: true, missing: [] })
    expect(calls).toEqual([['k1']])
  })
  test('locked and the unlock is declined: the sentence names the unlock, nothing is granted', async () => {
    const source = { kind: 'machine', load: async () => ({ state: 'locked', keys: [] }) } as any
    for (const [lang, line] of [['en', 'need your vault unlocked'], ['pt', 'precisam do cofre destrancado']] as const) {
      const r = await grantAsk({ ...ask, refs: ['vault://org.stripe'] }, { source, personal: (() => async () => ({ ok: true })) as any, grant: (async () => { throw new Error('must not grant') }) as any, unlock: async () => false }, lang)
      expect(r.ok).toBe(false)
      expect(r.sentence).toContain(line)
    }
  })
})
