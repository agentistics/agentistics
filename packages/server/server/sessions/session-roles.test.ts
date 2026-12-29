import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  SESSION_ROLES_FILE, applyRoleTitle, clearStoredRole, deliverStoredRole, ensureSpawnRole, loadRoles, markRoleDelivered, migrateLegacyRoles, parseRoles, rekeyStoredRole, rekeyStoredRoleBatch, roleOfRow, originOfRow, listRoleOrigins, spawnRoleOrigin, roleSenderFromBody, markParentVerified, markCallerVerified, roleOp, roleStatus, writeRolesDoc, gateAnswerOf, handoffGateViaServer, type RoleDeps,
} from './session-roles'

let dir = ''
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'roles-')) })
afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

interface Row { id: string; conversationId?: string; title: string }
function fake(rows: Row[], extra: Partial<RoleDeps> = {}) {
  const renames: Array<[string, string]> = []
  const prompts: Array<[string, string]> = []
  const deps: RoleDeps = {
    dataDir: dir,
    rows: async () => rows,
    legacyPref: async () => undefined,
    uiLang: async () => 'en',
    rename: async (id, title) => { renames.push([id, title]); const r = rows.find(x => x.id === id); if (r) r.title = title; return { ok: true } },
    prompt: async (id, text) => { prompts.push([id, text]); return { ok: true } },
    parentOf: async () => undefined,
    ...extra,
  }
  return { deps, renames, prompts }
}

describe('store + migration', () => {
  test('parseRoles keeps only valid roles', () => {
    expect(parseRoles({ a: 'leader', b: 'worker', c: 'boss', d: 1 })).toEqual({ a: 'leader', b: 'worker' })
    expect(parseRoles(null)).toEqual({})
    expect(parseRoles([])).toEqual({})
  })
  test('migrates the legacy preference once; the store wins on conflict', async () => {
    const m = migrateLegacyRoles({ version: 1, migrated: false, roles: { a: 'worker' } }, { a: 'leader', b: 'leader' })
    expect(m).toEqual({ version: 1, migrated: true, roles: { a: 'worker', b: 'leader' } })
    expect(migrateLegacyRoles(m, { z: 'leader' })).toBe(m)
  })
  test('migration and read preserve lastDeliveredRole', async () => {
    const doc = migrateLegacyRoles({ version: 1, migrated: false, roles: { a: 'worker' }, lastDeliveredRole: { a: 'worker' } }, { b: 'leader' })
    expect(doc.lastDeliveredRole).toEqual({ a: 'worker' })
    await writeRolesDoc(dir, doc)
    expect((await loadRoles({ dataDir: dir, legacyPref: async () => undefined })).lastDeliveredRole).toEqual({ a: 'worker' })
  })
  test('loadRoles persists the migration and never re-reads the legacy pref', async () => {
    let reads = 0
    const legacyPref = async () => { reads++; return { c1: 'leader' } }
    expect((await loadRoles({ dataDir: dir, legacyPref })).roles).toEqual({ c1: 'leader' })
    expect((await loadRoles({ dataDir: dir, legacyPref })).roles).toEqual({ c1: 'leader' })
    expect(reads).toBe(1)
    expect(JSON.parse(await readFile(join(dir, SESSION_ROLES_FILE), 'utf-8')).migrated).toBe(true)
  })
  test('a corrupt file reads as empty', async () => {
    await writeFile(join(dir, SESSION_ROLES_FILE), '{nope')
    expect((await loadRoles({ dataDir: dir, legacyPref: async () => undefined })).roles).toEqual({})
  })
  test('roleOfRow finds a role by conversation key or managed id', () => {
    expect(roleOfRow({ conv: 'leader' }, { id: 'm1', conversationId: 'conv' })).toBe('leader')
    expect(roleOfRow({ m1: 'worker' }, { id: 'm1', conversationId: 'conv' })).toBe('worker')
    expect(roleOfRow({}, { id: 'm1' })).toBeUndefined()
  })
})

describe('registry role repair batch', () => {
  test('repairs 1,600 identities once and the second boot performs zero rekeys or writes', async () => {
    const { deps } = fake([])
    const links = new Map(Array.from({ length: 1600 }, (_, i) => [`managed-${i}`, `conversation-${i}`]))
    await writeRolesDoc(dir, {
      version: 1, migrated: true,
      roles: Object.fromEntries([...links.keys()].map(key => [key, 'worker' as const])),
      at: Object.fromEntries([...links.keys()].map(key => [key, 10])),
      origins: Object.fromEntries([...links.keys()].map(key => [key, 'auto' as const])),
      lastDeliveredRole: Object.fromEntries([...links.keys()].map(key => [key, 'worker' as const])),
    })
    expect(await rekeyStoredRoleBatch(links, deps)).toBe(1600)
    const doc = await loadRoles(deps)
    for (const [from, to] of links) {
      expect(doc.roles[from]).toBeUndefined()
      expect(doc.at?.[from]).toBeUndefined()
      expect(doc.origins?.[from]).toBeUndefined()
      expect(doc.lastDeliveredRole?.[from]).toBeUndefined()
      expect(doc.roles[to]).toBe('worker')
      expect(doc.at?.[to]).toBe(10)
      expect(doc.origins?.[to]).toBe('auto')
      expect(doc.lastDeliveredRole?.[to]).toBe('worker')
    }
    const file = join(dir, SESSION_ROLES_FILE)
    const before = await stat(file)
    expect(await rekeyStoredRoleBatch(links, deps)).toBe(0)
    const after = await stat(file)
    expect([after.ino, after.mtimeMs]).toEqual([before.ino, before.mtimeMs])
  })

  test('preserves newer assignments, origins, timestamps and delivery-only records', async () => {
    const { deps } = fake([])
    await writeRolesDoc(dir, {
      version: 1, migrated: true,
      roles: { old: 'worker', conversation: 'leader', newer: 'leader', target: 'worker' },
      at: { old: 10, conversation: 20, newer: 30, target: 20 },
      origins: { old: 'auto', conversation: 'manual', newer: 'auto', target: 'manual' },
      lastDeliveredRole: { old: 'worker', conversation: 'leader', only: 'worker' },
    })
    expect(await rekeyStoredRoleBatch(new Map([['old', 'conversation'], ['newer', 'target'], ['only', 'delivered']]), deps)).toBe(3)
    expect(await loadRoles(deps)).toMatchObject({
      roles: { conversation: 'leader', target: 'leader' },
      at: { conversation: 20, target: 30 },
      origins: { conversation: 'manual', target: 'auto' },
      lastDeliveredRole: { conversation: 'leader', delivered: 'worker' },
    })
    expect(Object.keys((await loadRoles(deps)).roles)).toEqual(['conversation', 'target'])
  })

  test('serializes a batch with a concurrent role assignment without losing either', async () => {
    const { deps } = fake([])
    await writeRolesDoc(dir, { version: 1, migrated: true, roles: { old: 'leader' } })
    await Promise.all([
      rekeyStoredRoleBatch(new Map([['old', 'conversation']]), deps),
      ensureSpawnRole(['unrelated'], 'worker', deps),
      markRoleDelivered(['conversation'], 'leader', deps),
    ])
    expect(await loadRoles(deps)).toMatchObject({
      roles: { conversation: 'leader', unrelated: 'worker' },
      lastDeliveredRole: { conversation: 'leader' },
    })
  })
})

describe('spawn role assignment and delivery', () => {
  test('a leader spawn applies the localized title prefix through rename', async () => {
    const rows = [{ id: 'm1', title: 'Child' }]
    const { deps, renames } = fake(rows)
    expect(await applyRoleTitle('m1', 'Child', 'leader', 'pt', deps)).toBe(true)
    expect(renames).toEqual([['m1', '[ LÍDER ] - Child']])
    expect(await applyRoleTitle('m1', '[ LÍDER ] - Child', 'leader', 'pt', deps)).toBe(false)
  })

  test('a stored worker role strips the leader prefix, even from a placeholder title', async () => {
    const rows = [{ id: 'm2', title: '[ LÍDER ] - sessão sem registro 8c8c707d07' }]
    const { deps, renames } = fake(rows)
    expect(await applyRoleTitle('m2', '[ LÍDER ] - sessão sem registro 8c8c707d07', 'worker', 'pt', deps)).toBe(true)
    expect(renames).toEqual([['m2', 'sessão sem registro 8c8c707d07']])
    expect(await applyRoleTitle('m2', 'Plain', 'worker', 'pt', deps)).toBe(false)
  })

  test('a child defaults to worker, a handoff can request leader, and an explicit role wins', async () => {
    const { deps } = fake([])
    expect(await ensureSpawnRole(['child'], 'worker', deps)).toBe('worker')
    expect(await ensureSpawnRole(['handoff'], 'leader', deps)).toBe('leader')
    await writeRolesDoc(dir, { version: 1, migrated: true, roles: { child: 'worker', handoff: 'leader', explicit: 'leader' }, lastDeliveredRole: {} })
    expect(await ensureSpawnRole(['explicit', 'new-id'], 'worker', deps)).toBe('leader')
    expect(await ensureSpawnRole([], 'worker', deps)).toBe('worker')
    expect((await loadRoles(deps)).roles).toEqual({ child: 'worker', handoff: 'leader', explicit: 'leader' })
  })

  test('stores the managed id when the offered conversation id is not accepted', async () => {
    const { deps } = fake([])
    await ensureSpawnRole(['offered-conversation', 'managed-id'], 'worker', deps)
    expect((await loadRoles(deps)).roles).toEqual({ 'offered-conversation': 'worker', 'managed-id': 'worker' })
  })

  test('rekeys role and delivery state from an old managed id to a reopened id', async () => {
    const { deps, prompts } = fake([{ id: 'new-id', title: 'T' }])
    await writeRolesDoc(dir, { version: 1, migrated: true, roles: { 'old-id': 'leader' }, lastDeliveredRole: { 'old-id': 'leader' } })
    await rekeyStoredRole(['old-id'], ['new-id'], deps)
    expect((await loadRoles(deps)).roles).toEqual({ 'new-id': 'leader' })
    expect((await loadRoles(deps)).lastDeliveredRole).toEqual({ 'new-id': 'leader' })
    expect(await deliverStoredRole('new-id', undefined, deps)).toBe(false)
    expect(prompts).toHaveLength(0)
  })

  test('rekeys to a newly discovered conversation while retaining the delivery watermark', async () => {
    const { deps } = fake([{ id: 'managed', title: 'T' }])
    await writeRolesDoc(dir, { version: 1, migrated: true, roles: { managed: 'worker' }, lastDeliveredRole: { managed: 'worker' } })
    await rekeyStoredRole(['managed'], ['managed', 'conversation'], deps)
    expect((await loadRoles(deps)).roles).toEqual({ managed: 'worker', conversation: 'worker' })
    expect((await loadRoles(deps)).lastDeliveredRole).toEqual({ managed: 'worker', conversation: 'worker' })
  })

  test('a rekey never leaves two contradictory entries for one session', async () => {
    const { deps } = fake([])
    await writeRolesDoc(dir, { version: 1, migrated: true, roles: { offered: 'worker', conversation: 'leader' }, at: { offered: 10, conversation: 20 } })
    await rekeyStoredRole(['offered'], ['conversation', 'managed'], deps)
    expect((await loadRoles(deps)).roles).toEqual({ conversation: 'leader', managed: 'leader' })
  })

  test('rekey chooses a newer target assignment over the source', async () => {
    const { deps } = fake([])
    await writeRolesDoc(dir, { version: 1, migrated: true, roles: { old: 'worker', conversation: 'leader' }, at: { old: 10, conversation: 20 } })
    await rekeyStoredRole(['old'], ['conversation', 'managed'], deps)
    expect((await loadRoles(deps)).roles).toEqual({ conversation: 'leader', managed: 'leader' })
  })

  test('rekey chooses a newer source assignment over the target', async () => {
    const { deps } = fake([])
    await writeRolesDoc(dir, { version: 1, migrated: true, roles: { old: 'leader', conversation: 'worker' }, at: { old: 20, conversation: 10 } })
    await rekeyStoredRole(['old'], ['conversation', 'managed'], deps)
    expect((await loadRoles(deps)).roles).toEqual({ conversation: 'leader', managed: 'leader' })
  })

  test('serializes rekey and delivery writes without losing either field', async () => {
    const { deps } = fake([])
    await writeRolesDoc(dir, { version: 1, migrated: true, roles: { old: 'leader' }, lastDeliveredRole: {} })
    await Promise.all([
      rekeyStoredRole(['old'], ['new'], deps),
      markRoleDelivered(['new'], 'leader', deps),
    ])
    expect(await loadRoles(deps)).toMatchObject({
      roles: { new: 'leader' },
      lastDeliveredRole: { new: 'leader' },
    })
  })

  test('does not deadlock when input readiness rekeys the session', async () => {
    const { deps } = fake([{ id: 'new-id', title: 'T' }])
    await writeRolesDoc(dir, { version: 1, migrated: true, roles: { 'new-id': 'leader' }, lastDeliveredRole: {} })
    const gated = {
      ...deps,
      waitForInput: async () => {
        await rekeyStoredRole(['new-id'], ['new-id', 'conversation-id'], deps)
        return true
      },
    }
    const result = await Promise.race([
      deliverStoredRole('new-id', undefined, gated),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('role delivery deadlocked')), 250)),
    ])
    expect(result).toBe(true)
  })

  test('delivers the leader rules in the UI language on reopen/takeover', async () => {
    const rows = [{ id: 'm1', conversationId: 'c1', title: 'T' }]
    const { deps, prompts } = fake(rows, { uiLang: async () => 'pt' })
    await writeRolesDoc(dir, { version: 1, migrated: true, roles: { c1: 'leader' }, lastDeliveredRole: {} })
    expect(await deliverStoredRole('m1', 'c1', deps)).toBe(true)
    expect(prompts[0]![1]).toContain('Regras do líder')
    expect(prompts[0]![1]).not.toContain('Leader rules')
  })

  test('waits for input before recording an acknowledged delivery', async () => {
    const rows = [{ id: 'm1', conversationId: 'c1', title: 'T' }]
    const { deps } = fake(rows)
    const events: string[] = []
    const gated = { ...deps, waitForInput: async () => { events.push('ready'); return true }, prompt: async () => { events.push('prompt'); return { ok: true } } }
    await writeRolesDoc(dir, { version: 1, migrated: true, roles: { c1: 'worker' }, lastDeliveredRole: {} })
    expect(await deliverStoredRole('m1', 'c1', gated)).toBe(true)
    expect(events).toEqual(['ready', 'prompt'])
    expect((await loadRoles(deps)).lastDeliveredRole).toEqual({ c1: 'worker' })
  })

  test('delivers once per role value, redelivers after a change, and does not mark failed sends', async () => {
    const rows = [{ id: 'm1', conversationId: 'c1', title: 'T' }]
    const { deps, prompts } = fake(rows)
    await writeRolesDoc(dir, { version: 1, migrated: true, roles: { c1: 'worker' }, lastDeliveredRole: {} })
    expect(await deliverStoredRole('m1', 'c1', deps)).toBe(true)
    expect(await deliverStoredRole('m1', 'c1', deps)).toBe(false)
    expect(prompts).toHaveLength(1)

    await writeRolesDoc(dir, { version: 1, migrated: true, roles: { c1: 'leader' }, lastDeliveredRole: { c1: 'worker' } })
    expect(await deliverStoredRole('m1', 'c1', deps)).toBe(true)
    expect(prompts).toHaveLength(2)

    let fail = true
    const failing = { ...deps, prompt: async () => { if (fail) { fail = false; return { ok: false } }; return { ok: true } } }
    await writeRolesDoc(dir, { version: 1, migrated: true, roles: { c1: 'worker' }, lastDeliveredRole: { c1: 'leader' } })
    expect(await deliverStoredRole('m1', 'c1', failing)).toBe(false)
    expect((await loadRoles(deps)).lastDeliveredRole).toEqual({ c1: 'leader' })
    expect(await deliverStoredRole('m1', 'c1', failing)).toBe(true)
  })
})

describe('roleOp (the agentistics_session_role handler)', () => {
  test('a session still titled with the unregistered placeholder is not renamed into a leader title', async () => {
    const rows = [{ id: 'm9', conversationId: 'c9', title: 'unregistered session 8c8c707d07' }]
    const { deps, renames } = fake(rows)
    const out = await roleOp('m9', { role: 'leader', lang: 'pt' }, deps)
    expect(out).toMatchObject({ ok: true, role: 'leader', renamed: false })
    expect(renames).toEqual([])
    expect(await applyRoleTitle('m9', 'sessão sem registro 8c8c707d07', 'leader', 'pt', deps)).toBe(false)
    expect(renames).toEqual([])
  })

  test('a browser sets leader: stored under the conversation key, renamed, and the session is told', async () => {
    const rows = [{ id: 'm1', conversationId: 'c1', title: 'Fix login' }]
    const { deps, renames, prompts } = fake(rows)
    const out = await roleOp(null, { ref: 'm1', role: 'leader', lang: 'pt' }, deps)
    expect(out).toMatchObject({ ok: true, role: 'leader', changed: true, renamed: true, notified: true })
    expect(renames).toEqual([['m1', '[ LÍDER ] - Fix login']])
    expect(prompts[0]![1]).toStartWith('[from agentistics · role]\n')
    expect(prompts[0]![1]).toContain('your role is now LEADER')
    expect((await loadRoles(deps)).roles).toEqual({ c1: 'leader' })
  })
  test('setting the same role twice is idempotent: no second rename, no second note', async () => {
    const rows = [{ id: 'm1', title: 'T' }]
    const { deps, renames, prompts } = fake(rows)
    await roleOp(null, { ref: 'm1', role: 'leader' }, deps)
    const again = await roleOp(null, { ref: 'm1', role: 'leader' }, deps)
    expect(again).toMatchObject({ ok: true, changed: false, renamed: false, notified: false })
    expect(renames).toHaveLength(1)
    expect(prompts).toHaveLength(1)
    expect(rows[0]!.title).toBe('[ LEADER ] - T')
  })
  test('worker / auto strip the prefix and clear the entry', async () => {
    const rows = [{ id: 'm1', title: 'T' }]
    const { deps, renames } = fake(rows)
    await roleOp(null, { ref: 'm1', role: 'leader' }, deps)
    const out = await roleOp(null, { ref: 'm1', role: 'auto' }, deps)
    expect(out).toMatchObject({ ok: true, role: 'auto', changed: true, renamed: true })
    expect(renames.at(-1)).toEqual(['m1', 'T'])
    expect((await loadRoles(deps)).roles).toEqual({})
    await roleOp(null, { ref: 'm1', role: 'worker' }, deps)
    expect((await loadRoles(deps)).roles).toEqual({ m1: 'worker' })
  })
  test('worker and auto strip a leader prefix from a placeholder title', async () => {
    for (const role of ['worker', 'auto'] as const) {
      const rows = [{ id: 'm1', title: '[ LÍDER ] - sessão sem registro 8c8c707d07' }]
      const { deps, renames } = fake(rows)
      const out = await roleOp(null, { ref: 'm1', role }, deps)
      expect(out).toMatchObject({ ok: true, renamed: true })
      expect(renames).toEqual([['m1', 'sessão sem registro 8c8c707d07']])
    }
  })
  test('a session sets its OWN role without ref and is not typed into', async () => {
    const rows = [{ id: 'm1', title: 'Me' }]
    const { deps, prompts, renames } = fake(rows)
    const out = await roleOp('m1', { role: 'leader' }, deps)
    expect(out).toMatchObject({ ok: true, role: 'leader', notified: false, renamed: true })
    expect(prompts).toHaveLength(0)
    expect(renames).toEqual([['m1', '[ LEADER ] - Me']])
    expect(out.ok && out.line).toContain('LEADER')
  })
  test('reading a role states the brief in the asked language, or the UI language when none is asked', async () => {
    const { deps } = fake([{ id: 'm1', title: 'T' }])
    await roleOp(null, { ref: 'm1', role: 'leader', lang: 'en' }, deps)
    const en = await roleOp(null, { ref: 'm1', lang: 'en' }, deps)
    const pt = await roleOp(null, { ref: 'm1', lang: 'pt' }, deps)
    expect(en.ok && en.line).toContain('Leader rules')
    expect(pt.ok && pt.line).toContain('Regras do líder')
    expect(pt.ok && pt.line).not.toBe(en.ok && en.line)
    const { deps: ptDeps } = fake([{ id: 'm1', title: 'T' }], { uiLang: async () => 'pt' })
    await roleOp(null, { ref: 'm1', role: 'leader', lang: 'pt' }, ptDeps)
    const viaUi = await roleOp(null, { ref: 'm1' }, ptDeps)
    expect(viaUi.ok && viaUi.line).toContain('Regras do líder')
  })
  test('reading reports the role and changes nothing', async () => {
    const { deps, renames } = fake([{ id: 'm1', title: 'T' }])
    await roleOp(null, { ref: 'm1', role: 'worker' }, deps)
    const out = await roleOp('m1', {}, deps)
    expect(out).toMatchObject({ ok: true, role: 'worker', changed: false })
    expect(renames).toHaveLength(0)
  })
  test('another session only for its own children', async () => {
    const rows = [{ id: 'p', title: 'P' }, { id: 'kid', title: 'Kid' }, { id: 'other', title: 'Other' }]
    const { deps } = fake(rows, { parentOf: async id => (id === 'kid' ? 'p' : undefined) })
    expect(await roleOp('p', { ref: 'kid', role: 'worker' }, deps)).toMatchObject({ ok: true })
    const denied = await roleOp('p', { ref: 'other', role: 'leader' }, deps)
    expect(denied).toMatchObject({ ok: false, code: 'not_your_child' })
    expect(roleStatus(denied)).toBe(403)
  })
  test('refusals: no ref and no sender, bad role, unknown session', async () => {
    const { deps } = fake([{ id: 'm1', title: 'T' }])
    expect(await roleOp(null, { role: 'leader' }, deps)).toMatchObject({ ok: false, code: 'missing_argument' })
    expect(await roleOp(null, { ref: 'm1', role: 'boss' }, deps)).toMatchObject({ ok: false, code: 'bad_role' })
    expect(await roleOp(null, { ref: 'zzz', role: 'leader' }, deps)).toMatchObject({ ok: false, code: 'no_such_session' })
  })
  test('the UI language defaults from preferences when the request names none', async () => {
    const { deps, renames } = fake([{ id: 'm1', title: 'T' }], { uiLang: async () => 'pt' })
    await roleOp(null, { ref: 'm1', role: 'leader' }, deps)
    expect(renames[0]![1]).toBe('[ LÍDER ] - T')
  })
})

describe('role origin (who set it)', () => {
  test('the browser / CLI (no verified sender) is manual', async () => {
    const { deps } = fake([{ id: 'm1', conversationId: 'c1', title: 'T' }])
    const out = await roleOp(null, { ref: 'm1', role: 'worker' }, deps)
    expect(out).toMatchObject({ ok: true, origin: 'manual' })
    expect(await listRoleOrigins(deps)).toEqual({ c1: 'manual' })
  })
  test('a session setting its own role is auto', async () => {
    const { deps } = fake([{ id: 'm1', title: 'T' }])
    expect(await roleOp('m1', { role: 'leader' }, deps)).toMatchObject({ ok: true, origin: 'auto' })
    expect(await listRoleOrigins(deps)).toEqual({ m1: 'auto' })
  })
  test('a leader setting a child records itself as the origin', async () => {
    const { deps } = fake([{ id: 'p', title: 'P' }, { id: 'kid', title: 'Kid' }], { parentOf: async id => (id === 'kid' ? 'p' : undefined) })
    expect(await roleOp('p', { ref: 'kid', role: 'worker' }, deps)).toMatchObject({ ok: true, origin: { leader: 'p' } })
    expect(await listRoleOrigins(deps)).toEqual({ kid: { leader: 'p' } })
  })
  test('the owner choosing the same role afterwards takes the origin back (manual)', async () => {
    const { deps } = fake([{ id: 'm1', title: 'T' }])
    await roleOp('m1', { role: 'worker' }, deps)
    const out = await roleOp(null, { ref: 'm1', role: 'worker' }, deps)
    expect(out).toMatchObject({ ok: true, changed: false, origin: 'manual' })
    expect(await listRoleOrigins(deps)).toEqual({ m1: 'manual' })
  })
  test('clearing the role clears the origin', async () => {
    const { deps } = fake([{ id: 'm1', title: 'T' }])
    await roleOp('m1', { role: 'worker' }, deps)
    await roleOp(null, { ref: 'm1', role: 'auto' }, deps)
    expect(await listRoleOrigins(deps)).toEqual({})
  })
  test('an entry stored without an origin reads as manual', async () => {
    await writeFile(join(dir, SESSION_ROLES_FILE), JSON.stringify({ version: 1, migrated: true, roles: { c1: 'leader' } }))
    expect(originOfRow((await loadRoles({ dataDir: dir, legacyPref: async () => undefined })), { id: 'm1', conversationId: 'c1' })).toBe('manual')
  })
  test('rekey moves the origin with the role', async () => {
    const { deps } = fake([{ id: 'm1', title: 'T' }])
    await roleOp('m1', { role: 'leader' }, deps)
    await rekeyStoredRole(['m1'], ['c9'], deps)
    expect(await listRoleOrigins(deps)).toEqual({ c9: 'auto' })
  })
})

describe('ensureSpawnRole origin', () => {
  test('records the spawning leader as the origin', async () => {
    const { deps } = fake([])
    await ensureSpawnRole(['c1', 'm1'], 'worker', deps, { leader: 'p' })
    expect(await listRoleOrigins(deps)).toEqual({ c1: { leader: 'p' }, m1: { leader: 'p' } })
  })
})

describe('spawnRoleOrigin (only a proven live parent is a leader origin)', () => {
  test('verified parent present in the registry -> leader', () => {
    expect(spawnRoleOrigin('p', true, ['p', 'q'])).toEqual({ leader: 'p' })
  })
  test('unverified, unknown or absent parent -> manual', () => {
    expect(spawnRoleOrigin('p', false, ['p'])).toBe('manual')
    expect(spawnRoleOrigin('ghost', true, ['p'])).toBe('manual')
    expect(spawnRoleOrigin(undefined, true, ['p'])).toBe('manual')
  })
})

describe('roleSenderFromBody (who is asking)', () => {
  const verify = async (id: unknown, token: unknown) => (id === 'm1' && token === 'ok' ? 'm1' : null)
  test('no session field at all = the browser/CLI (manual power)', async () => {
    expect(await roleSenderFromBody({} , verify)).toEqual({ ok: true, sender: null })
  })
  test('a valid proof is the sender', async () => {
    expect(await roleSenderFromBody({ session: { id: 'm1', token: 'ok' } }, verify)).toEqual({ ok: true, sender: 'm1' })
  })
  test('a session field that is null, missing or invalid is unverified_sender', async () => {
    expect(await roleSenderFromBody({ session: null }, verify)).toMatchObject({ ok: false, code: 'unverified_sender' })
    expect(await roleSenderFromBody({ session: { id: 'm1', token: 'bad' } }, verify)).toMatchObject({ ok: false, code: 'unverified_sender' })
    expect(roleStatus({ ok: false, code: 'unverified_sender', message: '' })).toBe(403)
  })
})

describe('unverified_sender language', () => {
  const verify = async () => null
  test('PT when asked in PT, EN otherwise', async () => {
    const pt = await roleSenderFromBody({ session: null }, verify, 'pt')
    const en = await roleSenderFromBody({ session: null }, verify, 'en')
    expect(pt).toMatchObject({ ok: false, code: 'unverified_sender' })
    expect((pt as { message: string }).message).toContain('Só uma sessão')
    expect((en as { message: string }).message).toContain('Only a session')
    expect((en as { message: string }).message).not.toContain('without naming')
  })
})

describe('markParentVerified (the wire never states it)', () => {
  const verify = async (id: unknown, token: unknown) => (id === 'p1' && token === 'ok' ? 'p1' : null)
  test('overwrites a forged parentVerified: true when there is no proof', async () => {
    const body = { parent: 'p1', parentVerified: true } as { parent?: unknown; parentVerified?: unknown; session?: unknown }
    expect(await markParentVerified(body, verify)).toBe(false)
    expect(body.parentVerified).toBe(false)
  })
  test('overwrites it when the proof names a different parent', async () => {
    const body = { parent: 'p2', parentVerified: true, session: { id: 'p1', token: 'ok' } }
    await markParentVerified(body, verify)
    expect(body.parentVerified).toBe(false)
  })
  test('true only for a valid proof naming the parent it claims', async () => {
    const body = { parent: ' p1 ', parentVerified: false, session: { id: 'p1', token: 'ok' } }
    await markParentVerified(body, verify)
    expect(body.parentVerified).toBe(true)
  })
})

describe('markCallerVerified (PLAN.ACCOUNTS D3 — the wire never states it either)', () => {
  const verify = async (id: unknown, token: unknown) => (id === 'p1' && token === 'ok' ? 'p1' : null)
  test('a forged callerVerified without a proof is overwritten', async () => {
    const body: { session?: unknown; callerVerified?: unknown } = { callerVerified: true }
    expect(await markCallerVerified(body, verify)).toBe(false)
    expect(body.callerVerified).toBe(false)
  })
  test('a bad token is not an agent identity', async () => {
    const body: { session?: unknown; callerVerified?: unknown } = { session: { id: 'p1', token: 'bad' }, callerVerified: true }
    await markCallerVerified(body, verify)
    expect(body.callerVerified).toBe(false)
  })
  test('any valid proof marks the caller as an agent, whatever parent it names', async () => {
    const body: { session?: unknown; callerVerified?: unknown; parent?: unknown } = { parent: 'other', session: { id: 'p1', token: 'ok' } }
    await markCallerVerified(body, verify)
    expect(body.callerVerified).toBe(true)
  })
})

describe('ORQ.FORA live leader uniqueness warning', () => {
  test('warns with the other leader name and id, without blocking the role change', async () => {
    const rows = [
      { id: 'leader', title: 'Motor', state: 'working' },
      { id: 'child', title: 'Successor', state: 'waiting' },
    ]
    const { deps } = fake(rows, { taskOf: async () => 't-one' })
    await writeRolesDoc(dir, { version: 1, migrated: true, roles: { leader: 'leader' } })
    expect(await roleOp(null, { ref: 'child', role: 'leader' }, deps)).toMatchObject({ ok: true, role: 'leader', warning: 'Another live leader on task t-one: Motor (leader).' })
  })
  test('leaders of other tasks and closed leaders do not warn', async () => {
    const rows = [
      { id: 'other', title: 'Other front', state: 'working' },
      { id: 'old', title: 'Old', state: 'closed' },
      { id: 'child', title: 'New', state: 'waiting' },
    ]
    const { deps } = fake(rows, { taskOf: async id => id === 'other' ? 't-other' : 't-one' })
    await writeRolesDoc(dir, { version: 1, migrated: true, roles: { other: 'leader', old: 'leader' } })
    const result = await roleOp(null, { ref: 'child', role: 'leader' }, deps)
    expect(result.ok && result.warning).toBeUndefined()
  })
})

describe('LIDER.ROTA: a session that becomes a leader leaves its parent\'s team', () => {
  test('setting leader (own or by the person) calls leaveTeam; worker does not', async () => {
    const left: string[] = []
    const { deps } = fake([{ id: 'w', title: 'Side' }, { id: 'x', title: 'X' }], { leaveTeam: async id => { left.push(id); return true } })
    expect((await roleOp('w', { role: 'leader' }, deps)).ok).toBe(true)
    expect((await roleOp(null, { ref: 'x', role: 'worker' }, deps)).ok).toBe(true)
    expect((await roleOp(null, { ref: 'x', role: 'leader' }, deps)).ok).toBe(true)
    expect(left).toEqual(['w', 'x'])
  })
})

describe('LIDER.KILL: a new leader retires its predecessor', () => {
  const live = (id: string, title: string, state = 'waiting') => ({ id, title, state })
  const setup = (rows: Array<{ id: string; title: string; state: string }>, tasks: Record<string, string | undefined>, ok = true) => {
    const retired: Array<[string, string]> = []
    const f = fake(rows, { taskOf: async id => tasks[id], requestRetire: async (p, s) => { retired.push([p, s]); return ok } })
    return { ...f, retired }
  }
  const pred = () => writeRolesDoc(dir, { version: 1, migrated: true, roles: { old: 'leader' } })

  test('honoured: writes ONE retire request with the caller as successor, and says so', async () => {
    await pred()
    const { deps, retired } = setup([live('old', 'Old lead', 'waiting'), live('new', 'New', 'working')], { old: 't1', new: 't1' })
    const out = await roleOp('new', { role: 'leader', retirePredecessor: 'old' }, deps)
    expect(out).toMatchObject({ ok: true, role: 'leader', retire: { ok: true, id: 'old', title: 'Old lead' } })
    expect(retired).toEqual([['old', 'new']])
    expect(out.ok && out.message).toContain('Old lead will be closed once its current turn ends (within 10 minutes at most).')
    expect(out.ok && out.warning).toBeUndefined()
  })
  test('a held predecessor: the reply says the retire waits for the hold', async () => {
    await pred()
    const base = setup([live('old', 'Old lead', 'waiting'), live('new', 'New', 'working')], { old: 't1', new: 't1' })
    const since = Date.parse('2026-11-17T14:00:00.000Z')
    const deps = { ...base.deps, holdOf: async (id: string) => (id === 'old' ? { state: 'held' as const, since, sentence: { en: 'engine words', pt: 'palavras do engine' } } : { state: 'none' as const }) }
    const out = await roleOp('new', { role: 'leader', retirePredecessor: 'old' }, deps)
    expect(out).toMatchObject({ ok: true, retire: { ok: true, id: 'old', held: { since, sentence: { en: 'engine words', pt: 'palavras do engine' } } } })
    expect(out.ok && out.message).toContain('engine words')
    expect(out.ok && out.message).toContain('when that ends')
    expect(base.retired).toEqual([['old', 'new']]) // the request is still written: it just waits
  })
  test('an unreadable hold state is said as held too; a throwing reader never breaks the retire', async () => {
    await pred()
    const base = setup([live('old', 'Old lead', 'waiting'), live('new', 'New', 'working')], { old: 't1', new: 't1' })
    const out = await roleOp('new', { role: 'leader', retirePredecessor: 'old' }, { ...base.deps, holdOf: async () => { throw new Error('boom') } })
    expect(out).toMatchObject({ ok: true, retire: { ok: true, held: 'unknown' } })
  })
  test('a working predecessor is live too', async () => {
    await pred()
    const { deps, retired } = setup([live('old', 'Old', 'working'), live('new', 'New')], { old: 't1', new: 't1' })
    expect((await roleOp('new', { role: 'leader', retirePredecessor: 'old' }, deps) as any).retire.ok).toBe(true)
    expect(retired.length).toBe(1)
  })
  const refused = async (code: string, run: () => Promise<{ out: any; retired: unknown[] }>) => {
    const { out, retired } = await run()
    expect(out).toMatchObject({ ok: true, role: 'leader', retire: { ok: false, code } })
    expect(retired).toEqual([])
  }
  test('refusals never fail the role change', async () => {
    await pred()
    await refused('no_such_session', async () => {
      const s = setup([live('new', 'New')], { new: 't1' })
      return { out: await roleOp('new', { role: 'leader', retirePredecessor: 'ghost' }, s.deps), retired: s.retired }
    })
    await refused('self', async () => {
      const s = setup([live('old', 'Old'), live('new', 'New')], { old: 't1', new: 't1' })
      return { out: await roleOp('new', { role: 'leader', retirePredecessor: 'new' }, s.deps), retired: s.retired }
    })
    await refused('not_leader_target', async () => {
      const s = setup([live('wk', 'Worker'), live('new', 'New')], { wk: 't1', new: 't1' })
      return { out: await roleOp('new', { role: 'leader', retirePredecessor: 'wk' }, s.deps), retired: s.retired }
    })
    await refused('different_task', async () => {
      const s = setup([live('old', 'Old'), live('new', 'New')], { old: 't2', new: 't1' })
      return { out: await roleOp('new', { role: 'leader', retirePredecessor: 'old' }, s.deps), retired: s.retired }
    })
    await refused('no_task', async () => {
      const s = setup([live('old', 'Old'), live('new', 'New')], { old: 't1' })
      return { out: await roleOp('new', { role: 'leader', retirePredecessor: 'old' }, s.deps), retired: s.retired }
    })
    await refused('not_live', async () => {
      const s = setup([live('old', 'Old', 'closed'), live('new', 'New')], { old: 't1', new: 't1' })
      return { out: await roleOp('new', { role: 'leader', retirePredecessor: 'old' }, s.deps), retired: s.retired }
    })
  })
  test('ORQ.H3: dirty worktrees on the task refuse the retire, with the list; a passing gate retires', async () => {
    await pred()
    const retired: Array<[string, string]> = []
    const asked: string[] = []
    const f = fake([live('old', 'Old'), live('new', 'New')], {
      taskOf: async id => ({ old: 't1', new: 't1' } as Record<string, string>)[id],
      requestRetire: async (p, s) => { retired.push([p, s]); return true },
      handoffGate: async taskId => { asked.push(taskId); return { ok: false, reason: 'hand-off refused: uncommitted work', blocking: ['/w/a (feat/a, 40 min)'], runId: 'r-1' } },
    })
    const out = await roleOp('new', { role: 'leader', retirePredecessor: 'old' }, f.deps)
    expect(out).toMatchObject({ ok: true, role: 'leader', retire: { ok: false, code: 'dirty_worktrees', blocking: ['/w/a (feat/a, 40 min)'], runId: 'r-1' } })
    expect(out.ok && out.message).toContain('/w/a (feat/a, 40 min)')
    expect(asked).toEqual(['t1'])
    expect(retired).toEqual([])
    await pred()
    const g = fake([live('old', 'Old'), live('new', 'New')], {
      taskOf: async id => ({ old: 't1', new: 't1' } as Record<string, string>)[id],
      requestRetire: async (p, s) => { retired.push([p, s]); return true },
      handoffGate: async () => ({ ok: true }),
    })
    expect(await roleOp('new', { role: 'leader', retirePredecessor: 'old' }, g.deps)).toMatchObject({ retire: { ok: true } })
    expect(retired).toEqual([['old', 'new']])
  })
  test('QA3: a gate that throws keeps the predecessor (fail closed)', async () => {
    await pred()
    const retired: Array<[string, string]> = []
    const f = fake([live('old', 'Old'), live('new', 'New')], {
      taskOf: async id => ({ old: 't1', new: 't1' } as Record<string, string>)[id],
      requestRetire: async (p, s) => { retired.push([p, s]); return true },
      handoffGate: async () => { throw new Error('store unreadable') },
    })
    expect(await roleOp('new', { role: 'leader', retirePredecessor: 'old' }, f.deps)).toMatchObject({ retire: { ok: false, code: 'dirty_worktrees', reason: expect.stringContaining('store unreadable') } })
    expect(retired).toEqual([])
  })
  test('a refused retire keeps the live-leader warning', async () => {
    await pred()
    const s = setup([live('old', 'Old'), live('new', 'New')], { old: 't2', new: 't1' })
    const out = await roleOp('new', { role: 'leader', retirePredecessor: 'old' }, s.deps)
    expect(out.ok && out.warning).toBeUndefined() // different task: no warning either
    await pred()
    const s2 = setup([live('old', 'Old'), live('new', 'New')], { old: 't1', new: 't1' }, false)
    const out2 = await roleOp('new', { role: 'leader', retirePredecessor: 'old' }, s2.deps)
    expect(out2).toMatchObject({ ok: true, retire: { ok: false }, warning: 'Another live leader on task t1: Old (old).' })
  })
  test('a third live leader is still warned about when only the predecessor is retired', async () => {
    await writeRolesDoc(dir, { version: 1, migrated: true, roles: { old: 'leader', third: 'leader' } })
    const s = setup([live('third', 'Third'), live('old', 'Old'), live('new', 'New')], { old: 't1', third: 't1', new: 't1' })
    const out = await roleOp('new', { role: 'leader', retirePredecessor: 'old' }, s.deps)
    expect(out).toMatchObject({ ok: true, retire: { ok: true, id: 'old' }, warning: 'Another live leader on task t1: Third (third).' })
    expect(s.retired).toEqual([['old', 'new']])
  })
  test('not_own: only the caller\'s own session, and never for the person or someone else\'s session', async () => {
    await pred()
    const s = setup([live('old', 'Old'), live('new', 'New'), live('kid', 'Kid')], { old: 't1', new: 't1', kid: 't1' })
    s.deps.parentOf = async id => id === 'kid' ? 'new' : undefined
    expect(await roleOp('new', { ref: 'kid', role: 'leader', retirePredecessor: 'old' }, s.deps)).toMatchObject({ ok: true, retire: { ok: false, code: 'not_own' } })
    expect(await roleOp(null, { ref: 'new', role: 'leader', retirePredecessor: 'old' }, s.deps)).toMatchObject({ ok: true, retire: { ok: false, code: 'not_own' } })
    expect(s.retired).toEqual([])
  })
  test('no retire is attempted for a worker role (and no retire field)', async () => {
    await pred()
    const s = setup([live('old', 'Old'), live('new', 'New')], { old: 't1', new: 't1' })
    const out = await roleOp('new', { role: 'worker', retirePredecessor: 'old' }, s.deps)
    expect(out.ok && out.retire).toBeUndefined()
    expect(s.retired).toEqual([])
  })
  test('no retire field when none was asked', async () => {
    await pred()
    const s = setup([live('old', 'Old'), live('new', 'New')], { old: 't1', new: 't1' })
    const out = await roleOp('new', { role: 'leader' }, s.deps)
    expect(out.ok && out.retire).toBeUndefined()
  })
})

describe('ORQ.H3 hand-off gate answers', () => {
  test('QA3: only a success passes; failed, interrupted and unreadable answers refuse', () => {
    expect(gateAnswerOf({ status: 'success' })).toEqual({ ok: true })
    expect(gateAnswerOf({ status: 'refused', runId: 'r', refusal: { reason: 'dirty', missing: ['/w (b, 40 min)'] } })).toEqual({ ok: false, reason: 'dirty', blocking: ['/w (b, 40 min)'], runId: 'r' })
    for (const bad of [{ status: 'failed' }, { status: 'interrupted' }, {}, null, 'x']) expect(gateAnswerOf(bad).ok).toBe(false)
  })
  test('QA2: the CLI asks the SERVER — its own AGENTISTICS_FLOWS is never read; an unreachable server refuses', async () => {
    const prev = process.env.AGENTISTICS_FLOWS
    process.env.AGENTISTICS_FLOWS = '0'
    try {
      const answer = (status: number, body: unknown) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch
      const asked: string[] = []
      const spy = (async (url: string, init: RequestInit) => { asked.push(`${url} ${init.body}`); return new Response(JSON.stringify({ status: 'refused', runId: 'r1', refusal: { reason: 'dirty', missing: ['/w'] } }), { status: 200 }) }) as unknown as typeof fetch
      expect(await handoffGateViaServer('t-1', { fetch: spy, port: 1 })).toEqual({ ok: false, reason: 'dirty', blocking: ['/w'], runId: 'r1' })
      expect(asked).toEqual(['http://127.0.0.1:1/api/flows/run {"name":"passagem-sem-sujo","inputs":{"taskId":"t-1"}}'])
      expect(await handoffGateViaServer('t-1', { fetch: answer(200, { status: 'success' }), port: 1 })).toEqual({ ok: true })
      expect(await handoffGateViaServer('t-1', { fetch: answer(403, { error: 'experimental' }), port: 1 })).toEqual({ ok: true })
      expect(await handoffGateViaServer('t-1', { fetch: answer(501, { error: 'official_build' }), port: 1 })).toEqual({ ok: true })
      expect((await handoffGateViaServer('t-1', { fetch: answer(500, { error: 'x' }), port: 1 })).ok).toBe(false)
      expect((await handoffGateViaServer('t-1', { fetch: answer(200, { status: 'failed' }), port: 1 })).ok).toBe(false)
      const down = (async () => { throw new Error('ECONNREFUSED') }) as unknown as typeof fetch
      expect(await handoffGateViaServer('t-1', { fetch: down, port: 1 })).toMatchObject({ ok: false, reason: expect.stringContaining('ECONNREFUSED') })
    } finally { if (prev === undefined) delete process.env.AGENTISTICS_FLOWS; else process.env.AGENTISTICS_FLOWS = prev }
  })
})

describe('clearStoredRole (a confirmed book takeover removes the predecessor\'s role)', () => {
  test('removes the roles, origins and delivery marks under the given keys and leaves every other key alone', async () => {
    const deps = { dataDir: dir, legacyPref: async () => undefined }
    const full = fake([]).deps
    await ensureSpawnRole(['old', 'conv-old'], 'leader', full)
    await ensureSpawnRole(['other', 'conv-other'], 'leader', full)
    await ensureSpawnRole(['bystander'], 'worker', full)
    await clearStoredRole(['old', undefined, 'conv-old'], deps)
    const doc = await loadRoles(deps)
    expect(Object.keys(doc.roles).sort()).toEqual(['bystander', 'conv-other', 'other'])
    for (const k of ['old', 'conv-old']) {
      expect(doc.origins?.[k]).toBeUndefined()
      expect(doc.at?.[k]).toBeUndefined()
    }
    expect(doc.origins?.other).toBeDefined()
  })
  test('no keys (or only undefined ones) change nothing', async () => {
    const deps = { dataDir: dir, legacyPref: async () => undefined }
    await ensureSpawnRole(['keep'], 'leader', fake([]).deps)
    await clearStoredRole([], deps)
    await clearStoredRole([undefined], deps)
    expect((await loadRoles(deps)).roles).toEqual({ keep: 'leader' })
  })
})
