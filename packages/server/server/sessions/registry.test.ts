import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { conversationOwnedElsewhere, createSessionRegistry, killAndRetireSession, linkConversationVerified, newSessionId, retireFallenSessions, retireSession } from './registry'
import { planCrashGroup } from './crash-group'
import type { KillOptions } from './registry'
import { HoldError } from './hold-guard'
import * as sessionsIndex from './index'
import { addSession, readRegistry, removeSession } from './registry'

const noHold: KillOptions = { endReason: 'final', scheduleCleanup: () => {}, observe: async () => ({ state: 'none' }) }

let dir = ''
let file = ''

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'agentistics-registry-'))
  file = join(dir, 'managed-sessions.json')
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

const session = (id: string) => ({
  id, harness: 'claude' as const, cwd: '/tmp', createdAt: '2026-08-12T10:00:00.000Z',
})

describe('createSessionRegistry', () => {
  it('keeps a failed production fallback write visible through readRegistry', async () => {
    const id = `fallback-integration-${process.pid}`
    const fallback = { reason: 'refused' as const, firstRefusal: 'login', at: '2026-12-05T00:00:00Z', en: 'Opened in terminal', pt: 'Aberta no terminal' }
    try {
      const record = (sessionsIndex as unknown as { recordProvisionFallback: (id: string, f: typeof fallback) => Promise<void> }).recordProvisionFallback
      await expect(record(id, fallback)).rejects.toThrow()
      await addSession(session(id))
      expect((await readRegistry()).find(row => row.id === id)?.provisionFallback).toEqual(fallback)
    } finally { await removeSession(id) }
  })
  it('persists provisioning fallback with both localized notices across registry reloads', async () => {
    const reg = createSessionRegistry(file)
    await reg.add(session('a'))
    const fallback = { reason: 'refused' as const, firstRefusal: 'login', secondRefusal: 'offline', at: '2026-12-05T00:00:00Z', en: 'Opened in terminal', pt: 'Aberta no terminal' }
    expect(await reg.patch('a', { provisionFallback: fallback })).toBe(true)
    expect((await createSessionRegistry(file).read())[0]?.provisionFallback).toEqual(fallback)
  })
  it('a caller editing what read() returned never reaches the kept copy (APP.LENTO)', async () => {
    const reg = createSessionRegistry(file)
    await reg.add({ ...session('a'), label: 'kept', repo: { repo: 'r', worktree: false } } as never)
    const first = await reg.read()
    first[0]!.label = 'edited'
    first[0]!.repo!.repo = 'edited'
    const second = await reg.read()
    expect(second[0]!.label).toBe('kept')
    expect(second[0]!.repo!.repo).toBe('r')
    expect(second).toEqual(await createSessionRegistry(file).read())
  })

  it('records kill before the pane disappears, including while the backend is still confirming', async () => {
    const reg = createSessionRegistry(file)
    await reg.add({ ...session('killed'), lastSeenMs: Date.now() })
    expect(await killAndRetireSession('killed', async () => {
      expect(planCrashGroup({ entries: await reg.read(), backendIds: new Set() })).toBeNull()
      return true
    }, reg, noHold)).toBe(true)
    expect(planCrashGroup({ entries: await createSessionRegistry(file).read(), backendIds: new Set() })).toBeNull()
  })

  it('restores the previous state when a kill is refused or throws', async () => {
    const reg = createSessionRegistry(file)
    await reg.add(session('live'))
    expect(await killAndRetireSession('live', async () => false, reg, noHold)).toBe(false)
    expect((await reg.read())[0]!.endedAt).toBeUndefined()
    await expect(killAndRetireSession('live', async () => { throw new Error('unreachable') }, reg, noHold)).rejects.toThrow('unreachable')
    expect((await reg.read())[0]!.endedAt).toBeUndefined()
  })

  describe('one hold guard behind every kill', () => {
    const held: KillOptions = { endReason: 'final', observe: async () => ({ state: 'held', since: Date.now() - 60_000, sentence: { en: 'engine words', pt: 'palavras do engine' } }) }
    it('a held session is NOT killed: nothing is called, nothing is recorded as ended', async () => {
      const reg = createSessionRegistry(file)
      await reg.add(session('busy'))
      let killed = false
      await expect(killAndRetireSession('busy', async () => { killed = true; return true }, reg, held)).rejects.toBeInstanceOf(HoldError)
      expect(killed).toBe(false)
      expect((await reg.read())[0]!.endedAt).toBeUndefined()
    })
    it('a hold that cannot be read is held too (unknown is not free to kill)', async () => {
      const reg = createSessionRegistry(file)
      await reg.add(session('maybe'))
      await expect(killAndRetireSession('maybe', async () => true, reg, { endReason: 'final', observe: async () => ({ state: 'unknown' }) })).rejects.toBeInstanceOf(HoldError)
    })
    it('force cuts it off on purpose', async () => {
      const reg = createSessionRegistry(file)
      await reg.add(session('forced'))
      expect(await killAndRetireSession('forced', async () => true, reg, { ...held, force: true })).toBe(true)
      expect((await reg.read())[0]!.endedAt).toBeDefined()
    })
    it('the hold is asked for the managed id AND the conversation id of the row', async () => {
      const reg = createSessionRegistry(file)
      await reg.add({ ...session('both'), conversationId: 'conv-1' } as never)
      let asked: { id: string; conversationId?: string } | undefined
      await killAndRetireSession('both', async () => true, reg, { endReason: 'final', scheduleCleanup: () => {}, observe: async r => { asked = r; return { state: 'none' } } })
      expect(asked).toMatchObject({ id: 'both', conversationId: 'conv-1' })
    })
  })

  it('starts empty and never throws on a missing file', async () => {
    expect(await createSessionRegistry(file).read()).toEqual([])
  })

  it('starts empty and never throws on a corrupt file', async () => {
    await writeFile(file, '{ this is not json', 'utf-8')
    expect(await createSessionRegistry(file).read()).toEqual([])
  })

  it('round-trips an added session', async () => {
    const r = createSessionRegistry(file)
    await r.add(session('a1'))
    expect(await r.read()).toEqual([session('a1')])
  })

  it('replaces rather than duplicates when the same id is added twice', async () => {
    const r = createSessionRegistry(file)
    await r.add(session('a1'))
    await r.add({ ...session('a1'), cwd: '/srv' })
    const list = await r.read()
    expect(list).toHaveLength(1)
    expect(list[0]!.cwd).toBe('/srv')
  })

  it('patches a label and a note without touching the rest', async () => {
    const r = createSessionRegistry(file)
    await r.add(session('a1'))
    expect(await r.patch('a1', { label: 'refactor auth', note: 'split the god object' })).toBe(true)
    const [s] = await r.read()
    expect(s!.label).toBe('refactor auth')
    expect(s!.note).toBe('split the god object')
    expect(s!.harness).toBe('claude')
  })

  it('keeps the per-session away flag across a read, and a null patch clears it', async () => {
    const r = createSessionRegistry(file)
    await r.add({ ...session('a1'), away: true })
    expect((await r.read())[0]!.away).toBe(true)
    await r.patch('a1', { away: null })
    expect('away' in (await r.read())[0]!).toBe(false)
    await r.patch('a1', { away: true })
    expect((await r.read())[0]!.away).toBe(true)
  })

  it('round-trips a retire request, drops a malformed one, and a null patch clears it', async () => {
    const r = createSessionRegistry(file)
    const retire = {
      requestedAt: '2026-10-16T10:00:00.000Z', by: 'b1', successorId: 'b1', folderId: 'f1',
      quietForMs: 60_000, deadlineAt: '2026-10-16T10:30:00.000Z',
    }
    await r.add({ ...session('a1'), retire })
    expect((await r.read())[0]!.retire).toEqual(retire)
    const expired = { ...retire, expiredAt: '2026-10-16T10:30:05.000Z', expiredReason: 'still working' }
    await r.patch('a1', { retire: expired })
    expect((await r.read())[0]!.retire).toEqual(expired)
    await r.patch('a1', { retire: null })
    expect('retire' in (await r.read())[0]!).toBe(false)
    // Hand-edited garbage: the FIELD is dropped, the session is kept.
    await writeFile(file, JSON.stringify([{ ...session('a2'), retire: { requestedAt: 'x', quietForMs: 'soon' } }]))
    const [s] = await r.read()
    expect(s!.id).toBe('a2')
    expect('retire' in s!).toBe(false)
  })

  it('reports a patch of an unknown id rather than silently succeeding', async () => {
    expect(await createSessionRegistry(file).patch('nope', { label: 'x' })).toBe(false)
  })

  it('removes a session', async () => {
    const r = createSessionRegistry(file)
    await r.add(session('a1'))
    await r.remove('a1')
    expect(await r.read()).toEqual([])
  })

  it('does not rewrite the file when removing an id that was never there', async () => {
    const r = createSessionRegistry(file)
    await r.add(session('a1'))
    const before = await readFile(file, 'utf-8')
    await r.remove('nope')
    expect(await readFile(file, 'utf-8')).toBe(before)
    expect(await r.read()).toEqual([session('a1')])
  })

  it('drops a malformed entry rather than throwing or surfacing it', async () => {
    // A hand-edited file can hold anything. `resolveSessionRef` calls `s.id.startsWith(...)` on
    // every candidate, so an entry missing `id` must never reach a caller.
    await writeFile(file, JSON.stringify([
      { foo: 1 },
      { id: 'a1', harness: 'claude', cwd: '/tmp' }, // missing createdAt — still a valid entry
      { id: 'a2', cwd: '/tmp' }, // missing harness
      { id: 'a3', harness: 'claude' }, // missing cwd
      session('a4'),
    ]), 'utf-8')
    const list = await createSessionRegistry(file).read()
    expect(list.map(s => s.id).sort()).toEqual(['a1', 'a4'])
  })

  it('quarantines corrupt bytes instead of overwriting them on the next write', async () => {
    await writeFile(file, '{ not json', 'utf-8')
    const r = createSessionRegistry(file)
    expect(await r.read()).toEqual([]) // degrades to empty rather than throwing
    await r.add(session('a1'))
    // The bad bytes were moved aside, not erased, and the new file holds only the fresh write.
    const dirEntries = await readdir(dir)
    expect(dirEntries.some(f => f.startsWith('managed-sessions.json.corrupt-'))).toBe(true)
    expect(await r.read()).toEqual([session('a1')])
  })

  it('serializes concurrent adds so a read-modify-write race cannot drop one', async () => {
    const r = createSessionRegistry(file)
    const ids = Array.from({ length: 10 }, (_, i) => `c${i}`)
    await Promise.all(ids.map(id => r.add(session(id))))
    const list = await r.read()
    expect(list.map(s => s.id).sort()).toEqual([...ids].sort())
  })
})

describe('newSessionId', () => {
  it('mints ids that are unique and safe as a tmux session name', () => {
    const ids = new Set(Array.from({ length: 200 }, () => newSessionId()))
    expect(ids.size).toBe(200)
    // tmux treats `.` and `:` as target separators, so the id must contain neither.
    for (const id of ids) expect(id).toMatch(/^[a-z0-9]{10}$/)
  })
})

describe('the heartbeat', () => {
  it('stamps every id given with ONE timestamp, in one write', async () => {
    // One shared timestamp is what makes `crash-group.ts` exact rather than fuzzy: sessions that
    // later fall together do not merely have nearby `lastSeenMs`, they have the same one.
    const reg = createSessionRegistry(file)
    await reg.add(session('a'))
    await reg.add(session('b'))
    expect(await reg.touch(['a', 'b'], 1_786_700_000_000)).toBe(2)
    const rows = await reg.read()
    expect(rows.map(r => r.lastSeenMs)).toEqual([1_786_700_000_000, 1_786_700_000_000])
  })

  it('leaves alone the ids it was not given', async () => {
    const reg = createSessionRegistry(file)
    await reg.add(session('a'))
    await reg.add(session('b'))
    await reg.touch(['a'], 42)
    const rows = await reg.read()
    expect(rows.find(r => r.id === 'a')?.lastSeenMs).toBe(42)
    expect(rows.find(r => r.id === 'b')?.lastSeenMs).toBeUndefined()
  })

  it('does not write at all when no id matches', async () => {
    // A heartbeat runs every minute forever. Touching the file to change nothing would be a write a
    // minute for the life of the process, on a fleet this registry does not hold.
    const reg = createSessionRegistry(file)
    await reg.add(session('a'))
    const before = await readFile(file, 'utf-8')
    expect(await reg.touch(['nope'], 42)).toBe(0)
    expect(await readFile(file, 'utf-8')).toBe(before)
  })

  it('survives an empty registry', async () => {
    expect(await createSessionRegistry(file).touch(['a'], 42)).toBe(0)
  })
})

describe('what survives a round trip', () => {
  it('keeps conversationId, which the sanitiser used to drop', async () => {
    // It was written by `resumeSession` and then read back as absent, so the exact conversation a
    // reopened session drives was recorded and never used — and the next reopen fell back to the
    // harness+directory guess that cannot tell two sessions of one repository apart.
    const reg = createSessionRegistry(file)
    await reg.add(session('a'))
    await reg.patch('a', { conversationId: 'conv-1' })
    expect((await reg.read())[0]!.conversationId).toBe('conv-1')
  })

  it('refuses a lastSeenMs that is not a finite number', async () => {
    // Hand-editable file. A NaN reaching `crash-group.ts` would put an always-false comparison in
    // charge of which sessions get reopened.
    await writeFile(file, JSON.stringify([
      { ...session('a'), lastSeenMs: 'yesterday' },
      { ...session('b'), lastSeenMs: 7 },
    ]), 'utf-8')
    const rows = await createSessionRegistry(file).read()
    expect(rows[0]!.lastSeenMs).toBeUndefined()
    expect(rows[1]!.lastSeenMs).toBe(7)
  })

  it('keeps the repository recorded at spawn, which is all a removed worktree leaves behind', async () => {
    const reg = createSessionRegistry(file)
    await reg.add({
      ...session('a'),
      repo: { repo: 'blpsoares/agentistics', root: 'agentistics', worktree: true },
    })
    expect((await reg.read())[0]!.repo)
      .toEqual({ repo: 'blpsoares/agentistics', root: 'agentistics', worktree: true })
  })

  it('keeps the main checkout PATH too, which is what the cascade measures branches from', async () => {
    // Recorded at spawn for the same reason `root` is: it is the one moment the directory is
    // provably there. Dropping it here would leave a removed worktree keeping its project and
    // losing its place inside it.
    const reg = createSessionRegistry(file)
    const repo = {
      repo: 'blpsoares/agentistics',
      root: 'agentistics',
      rootPath: '/home/d/agentistics',
      worktree: true,
    }
    await reg.add({ ...session('a'), repo })
    expect((await reg.read())[0]!.repo).toEqual(repo)
  })

  it('drops a recorded repo that is not SHAPED like one, keeping the session', async () => {
    // The one nested object in this file, so it is the one place "the load-bearing fields checked
    // out, trust the rest" does not hold. A hand-edited string would reach `resolveRepoFacts` with
    // no `repo` on it and the row would behave as though nothing had been recorded — the failure
    // this field exists to prevent, arriving silently.
    await writeFile(file, JSON.stringify([
      { ...session('a'), repo: 'agentistics' },
      { ...session('b'), repo: { root: 'agentistics', worktree: true } },
      { ...session('c'), repo: { repo: 'x/y', worktree: 'yes' } },
    ]), 'utf-8')
    const rows = await createSessionRegistry(file).read()
    expect(rows.map(r => r.id)).toEqual(['a', 'b', 'c'])
    expect(rows[0]!.repo).toBeUndefined()
    // No `repo` key means nothing every reader can key on — kept out rather than half-kept.
    expect(rows[1]!.repo).toBeUndefined()
    // `worktree` is a claim about the directory, so anything that is not literally true is false.
    expect(rows[2]!.repo).toEqual({ repo: 'x/y', worktree: false })
  })
})

describe('retireFallenSessions', () => {
  it('retires old fallen sessions in the same directory or conversation, leaving live backend sessions alone', async () => {
    const reg = createSessionRegistry(file)
    await reg.add({ id: 's1', harness: 'claude', cwd: '/tmp/proj', conversationId: 'c1', createdAt: '2026-08-12T10:00:00.000Z' })
    await reg.add({ id: 's2', harness: 'claude', cwd: '/tmp/other', conversationId: 'c2', createdAt: '2026-08-12T10:00:00.000Z' })
    await reg.add({ id: 's3', harness: 'claude', cwd: '/tmp/proj', conversationId: 'c3', createdAt: '2026-08-12T10:00:00.000Z' })

    // s3 is active in backend; s1 and s2 are not.
    const backendIds = new Set(['s3'])

    // Calling retireFallenSessions when spawning new session s4 in /tmp/proj
    const retired = await retireFallenSessions({
      newSessionId: 's4',
      conversationId: 'c1',
      cwd: '/tmp/proj',
      harness: 'claude',
      backendIds,
    }, reg)

    expect(retired).toBe(1) // s1 was retired
    const current = await reg.read()
    expect(current.find(s => s.id === 's1')?.endedAt).toBeDefined()
    expect(current.find(s => s.id === 's2')?.endedAt).toBeUndefined()
    expect(current.find(s => s.id === 's3')?.endedAt).toBeUndefined()
  })

  it('retires NOTHING when the backend could not be listed (2026-10-03)', async () => {
    // Every caller used to pass `backend.list().catch(() => [])`: a tmux that could not be reached
    // became "nothing is running", and reopening one session retired every LIVE sibling in the
    // same directory. An unknown backend proves nothing has fallen.
    const reg = createSessionRegistry(file)
    await reg.add({ id: 'live1', harness: 'claude', cwd: '/tmp/proj', conversationId: 'c1', createdAt: '2026-08-12T10:00:00.000Z' })
    await reg.add({ id: 'live2', harness: 'claude', cwd: '/tmp/proj', conversationId: 'c2', createdAt: '2026-08-12T10:00:00.000Z' })
    const retired = await retireFallenSessions({
      newSessionId: 'new', conversationId: 'c1', cwd: '/tmp/proj', harness: 'claude', backendIds: null,
    }, reg)
    expect(retired).toBe(0)
    const current = await reg.read()
    expect(current.every(s => s.endedAt === undefined)).toBe(true)
  })
})

describe('retireSession', () => {
  // `task-source.ts`'s `loadTaskWorld` reads task/subtask links ONLY from registry rows — see
  // `retireSession`'s own docstring. `removeSession` on a filed session silently erased it (and its
  // cost) from its task; a kill must keep the row and mark it ended instead, exactly like reopen
  // already retires a predecessor rather than removing it.
  it('marks the row ended rather than deleting it, keeping its task attribution', async () => {
    const r = createSessionRegistry(file)
    await r.add({ ...session('a1'), taskId: 't-1', subtaskId: 'st-1' })
    await retireSession('a1', r)
    const rows = await r.read()
    expect(rows).toHaveLength(1)
    expect(rows[0]!.id).toBe('a1')
    expect(rows[0]!.endedAt).toBeDefined()
    expect(rows[0]!.taskId).toBe('t-1')
    expect(rows[0]!.subtaskId).toBe('st-1')
  })

  // Planting the old defect (calling `remove` unconditionally instead of patching) makes this
  // fail: the row disappears instead of surviving with `endedAt` set.
  it('would fail this way if it removed instead of patched', async () => {
    const r = createSessionRegistry(file)
    await r.add({ ...session('a1'), taskId: 't-1' })
    await retireSession('a1', r)
    const rows = await r.read()
    expect(rows.length).toBeGreaterThan(0) // a plain `remove(id)` would leave this empty
  })

  it('falls back to removing when the row cannot be patched at all', async () => {
    // An id the registry never held: `patch` reports false and there is nothing left to keep, so
    // the fallback runs — and, correctly, changes nothing observable either.
    const r = createSessionRegistry(file)
    await retireSession('ghost', r)
    expect(await r.read()).toEqual([])
  })
})

describe('task attribution on the record', () => {
  it('round-trips taskId, attemptId and conversationLink', async () => {
    const r = createSessionRegistry(file)
    await r.add({
      ...session('a1'),
      taskId: 't-1',
      attemptId: 'a-1',
      conversationId: 'c-1',
      conversationLink: 'assigned',
    })
    const [row] = await r.read()
    expect(row!.taskId).toBe('t-1')
    expect(row!.attemptId).toBe('a-1')
    expect(row!.conversationLink).toBe('assigned')
  })

  it('drops a non-string attribution rather than carrying it into the grouping', async () => {
    // The file is hand-editable. A number reaching the fleet's task grouping would key a band on
    // something that is not an id, and the row would file itself under a task nobody can name.
    await writeFile(file, JSON.stringify([{
      ...session('a1'), taskId: 7, attemptId: null,
    }]), 'utf-8')
    const [row] = await createSessionRegistry(file).read()
    expect(row!.id).toBe('a1')
    expect(row!.taskId).toBeUndefined()
    expect(row!.attemptId).toBeUndefined()
  })

  it('drops a conversationLink that is not one of the two words', async () => {
    // A rollup reads this to say whether a cost came from an assigned id or a claimed one. An
    // unknown word would flow into that sentence as though it meant something.
    await writeFile(file, JSON.stringify([{
      ...session('a1'), conversationId: 'c-1', conversationLink: 'guessed',
    }]), 'utf-8')
    const [row] = await createSessionRegistry(file).read()
    expect(row!.conversationId).toBe('c-1')
    expect(row!.conversationLink).toBeUndefined()
  })

  it('patches the attribution onto an existing row', async () => {
    const r = createSessionRegistry(file)
    await r.add(session('a1'))
    expect(await r.patch('a1', { taskId: 't-9', attemptId: 'a-9' })).toBe(true)
    const [row] = await r.read()
    expect([row!.taskId, row!.attemptId]).toEqual(['t-9', 'a-9'])
  })
})

// The write's temp path is unique per writer — see `registry.ts`.
//
// THE RACE ITSELF IS NOT UNIT-TESTED, and saying so is more useful than a test that passes either
// way. It needs both writers on the UNLOCKED path (`file-lock.ts` lets a blocked acquirer proceed
// after WAIT_MS), and holding the lock to force that makes every write pay 5 s, so a run long
// enough to show the loss takes minutes. An in-process test WITHOUT holding the lock passes with
// the old shared path too: the lock does its job, and the test discriminates nothing.
//
// It was measured instead, with two real processes doing 60 adds each against one file while the
// lock was held from outside — the records that survived, of 120:
//
//     shared `<file>.tmp`   68 · 120 · 62
//     unique per writer    119 · 120 · 118
//
// With one path they overwrite each other INSIDE the temp file: A writes its list, B replaces the
// bytes with its own, A renames and publishes B's — a third of the registry gone in one step,
// which is what "the sessions stopped by themselves" looks like from outside. What IS asserted
// here is the property that makes it impossible: nothing shared is left behind to collide on.
describe('the registry write', () => {
  let dir = ''
  let file = ''
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'agentistics-reg-tmp-'))
    file = join(dir, 'managed-sessions.json')
  })
  afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

  const session = (id: string) => ({
    id, harness: 'claude' as const, cwd: '/x', createdAt: new Date().toISOString(),
    label: `s-${id}`, lastSeenMs: Date.now(),
  })

  it('leaves no scratch file behind for another writer to collide on', async () => {
    const reg = createSessionRegistry(file)
    await reg.add(session('one') as never)
    await reg.add(session('two') as never)
    const left = await readdir(dir)
    expect(left.filter(f => f.includes('.tmp'))).toEqual([])
    expect(left).toContain('managed-sessions.json')
  })

  it('publishes a complete list, never a partial one', async () => {
    const reg = createSessionRegistry(file)
    await Promise.all(Array.from({ length: 12 }, (_, i) => reg.add(session(`id${i}`) as never)))
    const list = JSON.parse(await readFile(file, 'utf-8')) as unknown[]
    expect(list.length).toBe(12)
  })
})

describe('the renamed-session title survives a round trip through the file', () => {
  it('harnessName and harnessNameSince are read back (they were dropped, so the poller rewrote them every poll)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'registry-name-'))
    try {
      const reg = createSessionRegistry(join(dir, 'managed-sessions.json'))
      await reg.add({ id: 'a1', harness: 'claude', cwd: '/w', createdAt: '2026-10-05T00:00:00Z' } as never)
      expect(await reg.patch('a1', { harnessName: 'Líder — sessão 2', harnessNameSince: 1791165758480 })).toBe(true)
      const [row] = await reg.read()
      expect(row!.harnessName).toBe('Líder — sessão 2')
      expect(row!.harnessNameSince).toBe(1791165758480)
    } finally { await rm(dir, { recursive: true, force: true }) }
  })
})

describe('the notice mark survives a round trip through the file (SESSAO.AVISO-NA-THREAD)', () => {
  it('lastMessage is read back, a malformed one is dropped, and null clears it', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'registry-lastmsg-'))
    try {
      const reg = createSessionRegistry(join(dir, 'managed-sessions.json'))
      await reg.add({ id: 'a1', harness: 'claude', cwd: '/w', createdAt: '2026-10-05T00:00:00Z' } as never)
      expect(await reg.patch('a1', { lastMessage: { at: '2026-11-27T19:45:00.000Z', from: 'w1', kind: 'notice' } })).toBe(true)
      expect((await reg.read())[0]!.lastMessage).toEqual({ at: '2026-11-27T19:45:00.000Z', from: 'w1', kind: 'notice' })
      await reg.patch('a1', { lastMessage: { at: 'yesterday' } })
      expect((await reg.read())[0]!.lastMessage).toBeUndefined()
      await reg.patch('a1', { lastMessage: { at: '2026-11-27T19:46:00.000Z' } })
      await reg.patch('a1', { lastMessage: null })
      expect((await reg.read())[0]!.lastMessage).toBeUndefined()
    } finally { await rm(dir, { recursive: true, force: true }) }
  })
})

describe('F2.0 — the structured driver and the protocol-stated link survive a round trip', () => {
  it('structuredDriver and conversationLinkVia protocol-stated are read back', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'registry-structured-'))
    try {
      const reg = createSessionRegistry(join(dir, 'managed-sessions.json'))
      await reg.add({ id: 's1', harness: 'gemini', cwd: '/w', createdAt: '2026-10-09T00:00:00Z' } as never)
      expect(await reg.patch('s1', { structuredDriver: 'acp', conversationId: 'c1', conversationLink: 'assigned', conversationLinkVia: 'protocol-stated' })).toBe(true)
      const [row] = await reg.read()
      expect(row!.structuredDriver).toBe('acp')
      expect(row!.conversationLinkVia).toBe('protocol-stated')
    } finally { await rm(dir, { recursive: true, force: true }) }
  })
})

describe('the parent link survives the heartbeat rewrite (SESSION.LINK)', () => {
  it('parentSessionId and parentConversationId are read back after touch()', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'registry-parent-'))
    try {
      const reg = createSessionRegistry(join(dir, 'managed-sessions.json'))
      await reg.add({ id: 'c1', harness: 'claude', cwd: '/w', createdAt: '2026-10-08T00:00:00Z', parentSessionId: 'p1', parentConversationId: 'conv-p1' } as never)
      expect(await reg.touch(['c1'], 1791500000000)).toBe(1)
      const [row] = await reg.read()
      expect(row!.lastSeenMs).toBe(1791500000000)
      expect(row!.parentSessionId).toBe('p1')
      expect(row!.parentConversationId).toBe('conv-p1')
    } finally { await rm(dir, { recursive: true, force: true }) }
  })
})

describe('adopt (never replaces a row it did not create)', () => {
  it('appends a record whose id is absent', async () => {
    const r = createSessionRegistry(file)
    await r.adopt([session('a1')])
    expect(await r.read()).toEqual([session('a1')])
  })

  it('keeps label, task, createdAt and role of an existing row when the adoption is a stale snapshot', async () => {
    const r = createSessionRegistry(file)
    await r.add({ ...session('a1'), label: 'X', labelSince: 5, task: 't-1', taskId: 'id-1', createdAt: '2026-08-12T09:00:00.000Z' })
    await r.adopt([{ ...session('a1'), createdAt: '2026-08-12T11:00:00.000Z', conversationId: 'c1', conversationLink: 'assigned', conversationLinkVia: 'harness-session-file' }])
    const [row] = await r.read()
    expect(row).toMatchObject({ id: 'a1', label: 'X', labelSince: 5, task: 't-1', taskId: 'id-1', createdAt: '2026-08-12T09:00:00.000Z', conversationId: 'c1' })
  })

  it('does not clobber a field the existing row already has', async () => {
    const r = createSessionRegistry(file)
    await r.add({ ...session('a1'), conversationId: 'own', conversationLink: 'assigned', conversationLinkVia: 'assigned-id' })
    await r.adopt([{ ...session('a1'), conversationId: 'other', conversationLink: 'assigned', conversationLinkVia: 'harness-session-file' }])
    expect((await r.read())[0]).toMatchObject({ conversationId: 'own', conversationLinkVia: 'assigned-id' })
  })
})

describe('retireFallenSessions — a row being born', () => {
  const fresh = (id: string, ageMs: number) => ({ ...session(id), createdAt: new Date(Date.now() - ageMs).toISOString() })
  it('does not retire a row with no heartbeat created seconds ago (its pane is still being spawned)', async () => {
    const r = createSessionRegistry(file)
    await r.add(fresh('A', 2_000))
    const n = await retireFallenSessions({ newSessionId: 'B', cwd: '/tmp', harness: 'claude', backendIds: new Set(['B']) }, r)
    expect(n).toBe(0)
    expect((await r.read())[0]!.endedAt).toBeUndefined()
  })
  it('still retires a paneless row that is old, or one that has been seen', async () => {
    const r = createSessionRegistry(file)
    await r.add(fresh('old', 120_000))
    await r.add({ ...fresh('seen', 2_000), lastSeenMs: Date.now() })
    const n = await retireFallenSessions({ newSessionId: 'B', cwd: '/tmp', harness: 'claude', backendIds: new Set(['B']) }, r)
    expect(n).toBe(2)
  })
})

describe('the kept parse (PERF.IDLE)', () => {
  const rec = (id: string, label: string) => ({ id, harness: 'claude', cwd: '/w', createdAt: '2026-10-11T00:00:00.000Z', label })
  it('hands out fresh objects every read, so an edit by one caller never reaches the next', async () => {
    await writeFile(file, JSON.stringify([rec('aaaa1111bb', 'one')]))
    const reg = createSessionRegistry(file)
    const first = await reg.read()
    first[0]!.label = 'edited in memory'
    expect((await reg.read())[0]!.label).toBe('one')
  })
  it('a rewrite IN PLACE with the same size is still seen (mtime), and so is one through the registry', async () => {
    await writeFile(file, JSON.stringify([rec('aaaa1111bb', 'one')]))
    const reg = createSessionRegistry(file)
    expect((await reg.read())[0]!.label).toBe('one')
    // Past the kernel's timestamp granularity (a jiffy, ~4 ms): an in-place rewrite of the same size
    // inside one jiffy is the one change the key cannot see — agentop itself only ever renames.
    await Bun.sleep(30)
    await writeFile(file, JSON.stringify([rec('aaaa1111bb', 'two')]))
    expect((await reg.read())[0]!.label).toBe('two')
    await reg.patch('aaaa1111bb', { label: 'three' })
    expect((await reg.read())[0]!.label).toBe('three')
  })
  it('patchMany patches every matching row in one write and clears on null', async () => {
    await writeFile(file, JSON.stringify([{ ...rec('aaaa1111bb', 'one'), away: true }, { ...rec('cccc2222dd', 'two'), away: true }, rec('eeee3333ff', 'three')]))
    const reg = createSessionRegistry(file)
    expect(await reg.patchMany(['aaaa1111bb', 'cccc2222dd', 'nope'], { away: null })).toBe(2)
    const rows = await reg.read()
    expect(rows.some(r => (r as { away?: boolean }).away)).toBe(false)
    expect(await reg.patchMany(['nope'], { away: null })).toBe(0)
  })
})

/**
 * CROSSBIND — a conversation is owned by at most one row. Two sessions started in one folder (one
 * queued by the memory guard, one forced) are each born linked to the id agentop handed their CLI; a
 * later link that would put the second row on the first one's conversation is refused and logged.
 */
describe('one conversation, one row (CROSSBIND)', () => {
  const A = '733fde78-b310-4e23-8794-69e4243890ff'
  const B = '606e75fb-d5e6-40ef-bb47-52f9f98364e8'
  const born = (id: string, conversationId: string, extra: Record<string, unknown> = {}) => ({
    ...session(id), conversationId, conversationLink: 'assigned' as const, conversationLinkVia: 'assigned-id' as const, ...extra,
  })

  it('a link onto a conversation another live row was born owning is refused, and nothing is written', async () => {
    const r = createSessionRegistry(file)
    await r.add(born('forced', A))
    await r.add(born('queued', B))
    expect(await r.link('queued', { conversationId: A, conversationLink: 'assigned', conversationLinkVia: 'harness-session-file' }))
      .toEqual({ ok: false, heldBy: 'forced' })
    const rows = await r.read()
    expect(rows.find(x => x.id === 'queued')?.conversationId).toBe(B)
    expect(rows.find(x => x.id === 'forced')?.conversationId).toBe(A)
  })

  it('a free conversation links as before', async () => {
    const r = createSessionRegistry(file)
    await r.add(born('forced', A))
    await r.add(session('loose'))
    expect(await r.link('loose', { conversationId: B, conversationLink: 'assigned', conversationLinkVia: 'process-log' })).toEqual({ ok: true })
    expect((await r.read()).find(x => x.id === 'loose')?.conversationId).toBe(B)
  })

  it('an unknown row is not linked and not blamed on anybody', async () => {
    expect(await createSessionRegistry(file).link('ghost', { conversationId: A })).toEqual({ ok: false })
  })

  it('the rule: an ENDED holder (a reopen\'s retired predecessor) and an inferred link never own it', () => {
    expect(conversationOwnedElsewhere([born('old', A, { endedAt: '2026-10-17T00:00:00Z' })], 'new', A)).toBeNull()
    expect(conversationOwnedElsewhere([born('x', A, { conversationLinkVia: 'first-sighting' })], 'y', A)).toBeNull()
    expect(conversationOwnedElsewhere([born('x', A, { conversationLinkVia: 'protocol-stated' })], 'y', A)?.id).toBe('x')
    expect(conversationOwnedElsewhere([born('x', A)], 'x', A)).toBeNull() // its own
  })

  it('HIGH-3: a live owner with an OLD heartbeat still owns it — heartbeat age never frees a conversation', async () => {
    const now = 1_000_000_000
    expect(conversationOwnedElsewhere([born('old', A, { lastSeenMs: now - 60 * 60_000 })], 'new', A)?.id).toBe('old')
    const r = createSessionRegistry(file)
    await r.add(born('slowpoll', A, { lastSeenMs: Date.now() - 60 * 60_000 }))
    await r.add(session('other'))
    expect(await r.link('other', { conversationId: A, conversationLinkVia: 'protocol-stated' })).toEqual({ ok: false, heldBy: 'slowpoll' })
  })

  it('HIGH-3: only a VERIFIED not-running holder (or endedAt) frees it', async () => {
    expect(conversationOwnedElsewhere([born('lost', A)], 'new', A, { notRunning: new Set(['lost']) })).toBeNull()
    const r = createSessionRegistry(file)
    await r.add(born('lost', A))
    await r.add(session('taker'))
    // The backend lists the holder alive: refused.
    expect(await linkConversationVerified('taker', { conversationId: A }, async () => [{ id: 'lost', alive: true }], r))
      .toEqual({ ok: false, heldBy: 'lost' })
    // The listing fails: still refused.
    expect(await linkConversationVerified('taker', { conversationId: A }, async () => { throw new Error('tmux down') }, r))
      .toEqual({ ok: false, heldBy: 'lost' })
    // The backend no longer has it: the takeover links.
    expect(await linkConversationVerified('taker', { conversationId: A }, async () => [], r)).toEqual({ ok: true })
  })

  it('MED-2: every exact provenance owns it (process-log, harness-session-file, resumed-id, legacy assigned)', () => {
    for (const via of ['process-log', 'harness-session-file', 'resumed-id', 'assigned-id', 'protocol-stated'] as const) {
      expect(conversationOwnedElsewhere([born('x', A, { conversationLinkVia: via })], 'y', A)?.id).toBe('x')
    }
    const legacy = { ...session('x'), conversationId: A }
    expect(conversationOwnedElsewhere([legacy], 'y', A)?.id).toBe('x')
    expect(conversationOwnedElsewhere([{ ...legacy, conversationLink: 'observed' as const }], 'y', A)).toBeNull()
  })

  it('MED-2: a process-log owner refuses a second row through the registry', async () => {
    const r = createSessionRegistry(file)
    await r.add(born('codex', A, { conversationLinkVia: 'process-log' }))
    await r.add(session('second'))
    expect(await r.link('second', { conversationId: A, conversationLinkVia: 'process-log' })).toEqual({ ok: false, heldBy: 'codex' })
  })

  it('MED-4: a link whose file lock was not really acquired is refused and writes nothing', async () => {
    const r = createSessionRegistry(file, { lock: (_f, fn) => fn({ contended: true }) })
    const ok = createSessionRegistry(file)
    await ok.add(session('free'))
    expect(await r.link('free', { conversationId: A })).toEqual({ ok: false, contended: true })
    expect((await ok.read()).find(x => x.id === 'free')?.conversationId).toBeUndefined()
  })

  it('keeps refusals quiet in CLI readers and remembers over 512 pairs after removal', async () => {
    const r = createSessionRegistry(file)
    const own = `queued-${dir}`
    const owners = Array.from({ length: 520 }, (_, i) => born(`owner-${i}`, `conversation-${i}`))
    await writeFile(file, JSON.stringify([...owners, born(own, B)]))
    const saved = process.env.SERVE_STATIC
    const warns: string[] = []
    const orig = console.warn
    console.warn = (m: string) => { warns.push(String(m)) }
    try {
      delete process.env.SERVE_STATIC
      expect(await r.link(own, { conversationId: owners[0]!.conversationId })).toEqual({ ok: false, heldBy: 'owner-0' })
      expect(warns).toHaveLength(0)
      process.env.SERVE_STATIC = '1'
      for (const owner of owners) await r.link(own, { conversationId: owner.conversationId })
      await r.remove(own)
      await r.add(born(own, B))
      for (const owner of owners) await r.link(own, { conversationId: owner.conversationId })
      expect(warns).toHaveLength(520)
      expect((await r.read()).find(row => row.id === own)?.conversationId).toBe(B)
    } finally {
      console.warn = orig
      if (saved === undefined) delete process.env.SERVE_STATIC
      else process.env.SERVE_STATIC = saved
    }
  })

  it('LOW-1: the same refusal is logged once, not on every poll', async () => {
    const r = createSessionRegistry(file)
    await r.add(born('forced', A))
    await r.add(born('queued2', B))
    const warns: string[] = []
    const orig = console.warn
    console.warn = (m: string) => { warns.push(String(m)) }
    const saved = process.env.SERVE_STATIC
    process.env.SERVE_STATIC = '1'
    try {
      for (let i = 0; i < 3; i++) await r.link('queued2', { conversationId: A })
    } finally {
      console.warn = orig
      if (saved === undefined) delete process.env.SERVE_STATIC
      else process.env.SERVE_STATIC = saved
    }
    expect(warns.length).toBe(1)
  })
})

describe('PLAN.ACCOUNTS D3 — the account survives a round trip and the heartbeat rewrite', () => {
  it('accountId is read back, and a patch of other fields keeps it', async () => {
    const reg = createSessionRegistry(file)
    await reg.add({ ...session('acct1'), accountId: 'acc_two' })
    await reg.patch('acct1', { label: 'x' })
    const [row] = await reg.read()
    expect(row!.accountId).toBe('acc_two')
  })
  it('an empty or non-string accountId reads as absent', async () => {
    await writeFile(file, JSON.stringify([{ ...session('a'), accountId: '' }, { ...session('b'), accountId: 7 }]))
    const rows = await createSessionRegistry(file).read()
    expect(rows.map(r => r.accountId)).toEqual([undefined, undefined])
  })
})
