/**
 * VM-EDGE 3.2 r4 — `PUT /api/preferences`, over the REAL locked writer on a temp file:
 * the host-field comparison runs under the write lock, and a host effect (rebuild, forgotten project
 * index) runs only when the STORED value changed in this write, never because the echoed document carries the field.
 */
import { afterAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { writePreferencesTo, type Preferences } from './preferences'
import { handlePreferencesPut, ARCHIVE_MODE_FIXED_EN, ARCHIVE_MODE_FIXED_PT, type PreferencesPutDeps } from './preferences-put-route'

const roots: string[] = []
afterAll(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }) })

function world(seed: Record<string, unknown>, opts: { localShell: boolean; beforeWrite?: Record<string, unknown> }) {
  const root = mkdtempSync(join(tmpdir(), 'prefs-put-'))
  roots.push(root)
  const file = join(root, 'preferences.json')
  writeFileSync(file, JSON.stringify(seed))
  const stored = () => JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>
  const calls = { build: 0, invalidate: 0, forget: 0, denied: [] as string[][] }
  const deps: PreferencesPutDeps = {
    localShell: opts.localShell,
    write: async (body, guard) => {
      // The host's own writer lands after the request arrived and before this one takes the lock.
      if (opts.beforeWrite) writeFileSync(file, JSON.stringify({ ...stored(), ...opts.beforeWrite }))
      return writePreferencesTo(file, null, body as Preferences, guard)
    },
    read: async () => stored(),
    denied: fields => { calls.denied.push(fields); return new Response('{}', { status: 403 }) },
    rebuild: async () => { calls.build++ },
    invalidateCache: () => { calls.invalidate++ },
    forgetProjects: () => { calls.forget++ },
  }
  const put = (body: Record<string, unknown>) => handlePreferencesPut({ ...body }, {}, deps)
  return { put, stored, calls }
}

describe('the comparison is made under the write lock', () => {
  test('a public echo cannot undo a host change made after the request arrived', async () => {
    const w = world({ mutedSessions: ['target'], theme: 'dark' }, { localShell: false, beforeWrite: { mutedSessions: [] } })
    const res = await w.put({ mutedSessions: ['target'], theme: 'light' })
    expect(res.status).toBe(403)
    expect(w.calls.denied).toEqual([['mutedSessions']])
    expect(w.stored()).toMatchObject({ mutedSessions: [], theme: 'dark' })
  })

  test('a refused write runs no host effect', async () => {
    const w = world({ archiveMode: 'off', scanRoots: ['/a'] }, { localShell: false })
    expect((await w.put({ archiveMode: 'consolidate', scanRoots: ['/b'] })).status).toBe(403)
    expect(w.calls).toMatchObject({ build: 0, invalidate: 0, forget: 0 })
    expect(w.stored()).toMatchObject({ archiveMode: 'off', scanRoots: ['/a'] })
  })
})

describe('an echo with no change triggers no host effect', () => {
  for (const localShell of [false, true]) {
    test(`echoing the stored document (localShell=${localShell})`, async () => {
      const w = world({ archiveMode: 'consolidate', scanRoots: ['/a'], theme: 'dark' }, { localShell })
      expect((await w.put({ archiveMode: 'consolidate', scanRoots: ['/a'], theme: 'light' })).status).toBe(200)
      expect(w.calls).toMatchObject({ build: 0, invalidate: 0, forget: 0 })
      expect(w.stored().theme).toBe('light')
    })
  }
  test('an old stored value moving onto consolidate rebuilds exactly once, and the echo after it does not', async () => {
    const w = world({ archiveMode: 'full' }, { localShell: true })
    await w.put({ archiveMode: 'consolidate' })
    await w.put({ archiveMode: 'consolidate' })
    expect(w.calls).toMatchObject({ build: 1, invalidate: 1 })
  })

  test('the stored value under the lock decides, not the one read earlier', async () => {
    const w = world({ archiveMode: 'off' }, { localShell: true, beforeWrite: { archiveMode: 'consolidate' } })
    await w.put({ archiveMode: 'consolidate' })
    expect(w.calls.build).toBe(0)
  })

  for (const mode of ['off', 'full', 'bogus']) {
    test(`archiveMode "${mode}" is refused with a sentence in both languages, and nothing is written`, async () => {
      const w = world({ archiveMode: 'consolidate', theme: 'dark' }, { localShell: true })
      const res = await w.put({ archiveMode: mode, theme: 'light' })
      expect(res.status).toBe(422)
      const j = await res.json() as Record<string, string>
      expect(j.error).toBe('archive_mode_fixed')
      expect(j.message).toBe(ARCHIVE_MODE_FIXED_EN)
      expect(j.message_pt).toBe(ARCHIVE_MODE_FIXED_PT)
      expect(w.stored()).toMatchObject({ archiveMode: 'consolidate', theme: 'dark' })
      expect(w.calls).toMatchObject({ build: 0, invalidate: 0 })
    })
  }


  test('changed scan roots forget the project index once', async () => {
    const w = world({ scanRoots: ['/a'] }, { localShell: true })
    await w.put({ scanRoots: ['/b'] })
    await w.put({ scanRoots: ['/b'] })
    expect(w.calls.forget).toBe(1)
  })

  test('the response is the document as stored', async () => {
    const w = world({ theme: 'dark' }, { localShell: true })
    const res = await w.put({ theme: 'light' })
    expect(await res.json()).toMatchObject({ theme: 'light' })
  })
})

describe('the Cloud switches of this computer are not writable here', () => {
  for (const localShell of [false, true]) {
    test(`PUT cannot turn remoteSessions / remoteAccess on (localShell=${localShell})`, async () => {
      const w = world({ cloud: { url: 'https://c.example' } }, { localShell })
      await w.put({ cloud: { url: 'https://c.example', remoteSessions: true, remoteAccess: true } })
      const cloud = w.stored().cloud as Record<string, unknown>
      expect(cloud.remoteSessions).toBeUndefined()
      expect(cloud.remoteAccess).toBeUndefined()
    })
    test(`PUT cannot turn them off, and an echo keeps them (localShell=${localShell})`, async () => {
      const w = world({ cloud: { url: 'https://c.example', remoteSessions: true, remoteAccess: true } }, { localShell })
      await w.put({ cloud: { url: 'https://d.example', remoteSessions: false } })
      const cloud = w.stored().cloud as Record<string, unknown>
      if (localShell) expect(cloud).toMatchObject({ url: 'https://d.example', remoteSessions: true, remoteAccess: true })
      else expect(cloud).toMatchObject({ remoteSessions: true, remoteAccess: true })
    })
  }
})
