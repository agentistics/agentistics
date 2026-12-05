/**
 * rare-artifact-events.test.ts — group D S1 (spec 2026-11-30-local-artifacts §2.3, "additions all rare"): every new
 * artefact/companion event is a RARE type, round-trips through a real journal and comes back through `readTypes`;
 * and an ART.2 journal written before S1 reads back byte for byte as it did.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isEventType, type AgentisticsEvent } from '@agentistics/core'
import { openJournal, RARE_EVENT_TYPES } from './journal'
import type { PathProbe } from './schema'

const ART2 = ['artifact.created', 'artifact.versioned', 'artifact.blocked', 'artifact.pinned', 'artifact.unpinned', 'artifact.expired']
const S1 = [
  'artifact.played', 'artifact.stopped', 'artifact.secret_granted', 'artifact.secret_revoked', 'artifact.promoted',
  'companion.choice', 'companion.answer',
]

let root = ''
let seq = 0
beforeAll(() => { root = mkdtempSync(join(tmpdir(), 'agentistics-rare-art-')) })
afterAll(() => { rmSync(root, { recursive: true, force: true }) })

const probe: PathProbe = {
  platform: 'linux',
  realpath: p => p,
  readMountinfo: () => '58 42 8:32 / / rw,relatime - ext4 /dev/sdc rw',
  readDarwinMounts: () => null,
}
const open = () => openJournal({ path: join(root, `j-${++seq}`, 'journal.db'), probe })

function ev(id: string, i: number, type: string, data: unknown): AgentisticsEvent {
  const t = new Date(Date.UTC(2026, 10, 30, 10, 0, 0) + i * 1000).toISOString()
  return {
    eventId: id, schema: 1, type: type as AgentisticsEvent['type'], occurredAt: t, recordedAt: t,
    source: { kind: 'runtime', id: 'agentistics-engine', version: '1.0.0' },
    provenance: { mode: 'native', confidence: 'exact', adapterVersion: 'artifacts@1', sourceRef: `art:${i}` },
    data: data as AgentisticsEvent['data'],
    // Last: the journal decodes a row with `sessionId` after `data`, so a byte comparison of the JSON is meaningful.
    sessionId: 'sess-1',
  }
}

/** An ART.2 journal as written before S1: the six old shapes, an old-style id, no task filing. */
const art2Fixture = (): AgentisticsEvent[] => [
  ev('o0', 0, 'artifact.created', { artifactId: 'a-legacy-1', kind: 'markdown', title: 'Notes', slug: 'notes', createdBy: 'agent' }),
  ev('o1', 1, 'artifact.versioned', { artifactId: 'a-legacy-1', n: 1, sha256: 'f'.repeat(64), size: 120, mime: 'text/markdown', sourceEventId: 'tool-1' }),
  ev('o2', 2, 'artifact.versioned', { artifactId: 'a-legacy-1', n: 2, sha256: 'e'.repeat(64), size: 140, mime: 'text/markdown', basedOn: 1, sourceEventId: 'tool-2', note: 'v2' }),
  ev('o3', 3, 'artifact.blocked', { artifactId: 'a-legacy-1', n: 2, count: 1, kinds: ['img'] }),
  ev('o4', 4, 'artifact.pinned', { artifactId: 'a-legacy-1', n: 1, reason: 'person' }),
  ev('o5', 5, 'artifact.unpinned', { artifactId: 'a-legacy-1', n: 1 }),
  ev('o6', 6, 'artifact.expired', { artifactId: 'a-legacy-1', n: 1, reason: 'budget' }),
]

const s1Fixture = (): AgentisticsEvent[] => [
  ev('n0', 10, 'artifact.created', { artifactId: 'art_abcdefgh23', kind: 'app', title: 'Demo', slug: 'demo', createdBy: 'agent', taskId: 't-1', subtaskId: 's-1' }),
  ev('n1', 11, 'artifact.played', { artifactId: 'art_abcdefgh23', n: 1, runId: 'run-1', by: 'panel' }),
  ev('n2', 12, 'artifact.stopped', { artifactId: 'art_abcdefgh23', n: 1, runId: 'run-1', reason: 'idle', ranMs: 900000 }),
  ev('n3', 13, 'artifact.secret_granted', { artifactId: 'art_abcdefgh23', n: 1, commit: 'a'.repeat(40), refs: ['vault://k'], network: false, proofId: 'p'.repeat(64) }),
  ev('n4', 14, 'artifact.secret_revoked', { artifactId: 'art_abcdefgh23', n: 1, by: 'person' }),
  ev('n5', 15, 'artifact.promoted', { artifactId: 'art_zzzzzzzz77', path: 'out/a.html', proofId: 'q'.repeat(64) }),
  ev('n6', 16, 'companion.choice', { artifactId: 'art_cccccccc22', n: 2, optionIds: ['a'], by: 'owner', proofId: 'r'.repeat(64) }),
  ev('n7', 17, 'companion.answer', { artifactId: 'art_cccccccc22', n: 2, optionIds: ['b'], by: 'agent-reported' }),
]

describe('S1 rare list', () => {
  test('every new artefact/companion type is rare, and the ART.2 six still are (pinned)', () => {
    for (const t of [...ART2, ...S1]) expect(RARE_EVENT_TYPES).toContain(t)
    expect(RARE_EVENT_TYPES.filter(t => t.startsWith('artifact.') || t.startsWith('companion.'))).toEqual([...ART2, ...S1])
    for (const t of RARE_EVENT_TYPES) expect(isEventType(t)).toBe(true)
    expect(new Set(RARE_EVENT_TYPES).size).toBe(RARE_EVENT_TYPES.length)
  })
})

describe('S1 journal round trip', () => {
  test('each new event round-trips through append + readTypes, in order, beside ART.2 ones', async () => {
    const j = await open()
    const noise = ev('x0', 9, 'session.started', { origin: 'native', title: 't' })
    const written = s1Fixture()
    await j.append([noise, ...written])
    for (const e of written) {
      const back = await j.readTypes!([e.type], 0, 50)
      expect(back.events).toHaveLength(1)
      expect(back.events[0]).toEqual(e)
    }
    const all = await j.readTypes!([...ART2, ...S1], 0, 50)
    expect(all.events.map(e => e.eventId)).toEqual(written.map(e => e.eventId))
    expect(JSON.stringify(all.events)).toBe(JSON.stringify(written))
    j.close()
  })

  test('an ART.2 journal written before S1 reads back byte for byte (rare side table and full read)', async () => {
    const j = await open()
    const fixture = art2Fixture()
    await j.append(fixture)
    const rare = await j.readTypes!(ART2, 0, 50)
    expect(JSON.stringify(rare.events)).toBe(JSON.stringify(fixture))
    const page = await j.readFrom(0, 50)
    expect(JSON.stringify(page.events)).toBe(JSON.stringify(fixture))
    // Asking with the S1 types too changes nothing for a journal that has none of them.
    const widened = await j.readTypes!([...ART2, ...S1], 0, 50)
    expect(JSON.stringify(widened.events)).toBe(JSON.stringify(fixture))
    j.close()
  })
})
