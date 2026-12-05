/**
 * local-artifact-events.test.ts — group D S1 (spec 2026-11-30-local-artifacts §2.1–§2.3): the four playable kinds,
 * the `art_` id, and the seven new canonical events. Additive: the ART.2 kinds and events are untouched, the new
 * types are appended, and every shape carries ids, counts, ref NAMES and proof hashes only — never a secret value.
 */
import { describe, expect, test } from 'bun:test'
import type {
  AgentisticsEvent, ArtifactCreatedData, ArtifactPlayedData, ArtifactSecretGrantedData, ArtifactStoppedData,
  CompanionAnswerData, CompanionChoiceData,
} from './event'
import { ARTIFACT_PLAY_ORIGINS, ARTIFACT_STOP_REASONS, CANONICAL_EVENT_SCHEMA, EVENT_TYPES, isEventType } from './event'
import {
  ARTIFACT_STORE_KINDS, LOCAL_ARTIFACT_KINDS, WORK_ARTIFACT_KINDS,
  isArtifactId, isArtifactStoreKind, isLocalArtifactKind, newArtifactId,
} from './entities'

const ADDED = [
  'artifact.played', 'artifact.stopped', 'artifact.secret_granted', 'artifact.secret_revoked', 'artifact.promoted',
  'companion.choice', 'companion.answer',
] as const

const envelope = {
  schema: CANONICAL_EVENT_SCHEMA, occurredAt: '2026-11-30T12:00:00.000Z', recordedAt: '2026-11-30T12:00:01.000Z',
  source: { kind: 'runtime' as const, id: 'agentistics-engine' }, provenance: { mode: 'native' as const, confidence: 'exact' as const, adapterVersion: 'artifacts/1' },
}

describe('S1 kinds', () => {
  test('the ten ART.2 work kinds are unchanged', () => {
    expect([...WORK_ARTIFACT_KINDS]).toEqual(['html', 'svg', 'mermaid', 'markdown', 'chart', 'slides', 'table', 'findings', 'image', 'diff'])
  })
  test('four local kinds, and the store holds exactly the fourteen', () => {
    expect([...LOCAL_ARTIFACT_KINDS]).toEqual(['site', 'video', 'app', 'companion'])
    expect([...ARTIFACT_STORE_KINDS]).toEqual([...WORK_ARTIFACT_KINDS, ...LOCAL_ARTIFACT_KINDS])
    expect(new Set(ARTIFACT_STORE_KINDS).size).toBe(14)
  })
  test('kind validation is a closed set', () => {
    for (const k of ARTIFACT_STORE_KINDS) expect(isArtifactStoreKind(k)).toBe(true)
    for (const k of LOCAL_ARTIFACT_KINDS) expect(isLocalArtifactKind(k)).toBe(true)
    for (const k of WORK_ARTIFACT_KINDS) expect(isLocalArtifactKind(k)).toBe(false)
    for (const k of ['', 'Site', 'APP', 'repo', 'file', 'screenshot', 'site ', 'companions']) expect(isArtifactStoreKind(k)).toBe(false)
  })
})

describe('S1 artefact id', () => {
  test('format: art_ + 10 lowercase base32 characters', () => {
    expect(isArtifactId('art_abcdefgh23')).toBe(true)
    expect(isArtifactId('art_a234567zzz')).toBe(true)
    for (const bad of ['', 'art_', 'art_abcdefgh2', 'art_abcdefgh234', 'art_ABCDEFGH23', 'art_abcdefgh01', 'art_abcdefgh8z',
      'ART_abcdefgh23', 'art-abcdefgh23', ' art_abcdefgh23', 'art_abcdefgh23\n', 'xart_abcdefgh23']) {
      expect(isArtifactId(bad)).toBe(false)
    }
  })
  test('minted ids are valid and (with a real CSPRNG) distinct', () => {
    const seen = new Set<string>()
    for (let i = 0; i < 2000; i++) {
      const id = newArtifactId()
      expect(isArtifactId(id)).toBe(true)
      seen.add(id)
    }
    expect(seen.size).toBe(2000)
  })
  test('deterministic with injected bytes: each character is the low 5 bits of one byte', () => {
    const bytes = Uint8Array.from([0, 1, 25, 26, 31, 32, 255, 224, 57, 100])
    expect(newArtifactId(() => bytes)).toBe('art_abz27a7aze')
    expect(() => newArtifactId(() => new Uint8Array(3))).toThrow()
  })
})

describe('S1 events', () => {
  test('the seven types are in the closed vocabulary, once, appended at the tail after pack.*', () => {
    expect(EVENT_TYPES.slice(-ADDED.length)).toEqual([...ADDED] as never)
    expect(EVENT_TYPES[EVENT_TYPES.length - ADDED.length - 1]).toBe('pack.declined')
    for (const t of ADDED) expect(isEventType(t)).toBe(true)
    expect(new Set(EVENT_TYPES).size).toBe(EVENT_TYPES.length)
  })
  test('the ART.2 six are still there, side by side', () => {
    const at = EVENT_TYPES.indexOf('artifact.created')
    expect(EVENT_TYPES.slice(at, at + 6)).toEqual(['artifact.created', 'artifact.versioned', 'artifact.blocked', 'artifact.pinned', 'artifact.unpinned', 'artifact.expired'] as never)
  })
  test('closed reason / origin vocabularies', () => {
    expect([...ARTIFACT_PLAY_ORIGINS]).toEqual(['panel', 'agent'])
    expect([...ARTIFACT_STOP_REASONS]).toEqual(['panel', 'agent', 'idle', 'memory', 'crash', 'ttl', 'ceiling', 'socket'])
  })
  test('shapes: ids, counts, ref names and proof hashes — never a value', () => {
    const created: AgentisticsEvent<'artifact.created'> = { ...envelope, eventId: 'a0', type: 'artifact.created', data: { artifactId: 'art_abcdefgh23', kind: 'site', title: 'Landing', slug: 'landing', createdBy: 'agent', taskId: 't-1', subtaskId: 's-1' } }
    const legacy: ArtifactCreatedData = { artifactId: 'old-id', kind: 'markdown', title: 'x', slug: 'x', createdBy: 'person' }
    const promotedCreate: ArtifactCreatedData = { artifactId: 'art_abcdefgh23', kind: 'html', title: 'x', slug: 'x', createdBy: 'owner' }
    const played: AgentisticsEvent<'artifact.played'> = { ...envelope, eventId: 'a1', type: 'artifact.played', data: { artifactId: 'art_abcdefgh23', n: 1, runId: 'r1', by: 'panel' } }
    const stopped: AgentisticsEvent<'artifact.stopped'> = { ...envelope, eventId: 'a2', type: 'artifact.stopped', data: { artifactId: 'art_abcdefgh23', n: 1, runId: 'r1', reason: 'idle', ranMs: 900_000 } }
    const granted: AgentisticsEvent<'artifact.secret_granted'> = { ...envelope, eventId: 'a3', type: 'artifact.secret_granted', data: { artifactId: 'art_abcdefgh23', n: 2, commit: 'a'.repeat(40), refs: ['vault://stripe-test'], network: false, proofId: 'p'.repeat(64) } }
    const revoked: AgentisticsEvent<'artifact.secret_revoked'> = { ...envelope, eventId: 'a4', type: 'artifact.secret_revoked', data: { artifactId: 'art_abcdefgh23', n: 2, by: 'agent' } }
    const promoted: AgentisticsEvent<'artifact.promoted'> = { ...envelope, eventId: 'a5', type: 'artifact.promoted', data: { artifactId: 'art_abcdefgh23', path: 'out/report.html', proofId: 'p'.repeat(64) } }
    const choice: AgentisticsEvent<'companion.choice'> = { ...envelope, eventId: 'c1', type: 'companion.choice', data: { artifactId: 'art_abcdefgh23', n: 3, optionIds: ['a'], by: 'owner', proofId: 'p'.repeat(64) } }
    const answer: AgentisticsEvent<'companion.answer'> = { ...envelope, eventId: 'c2', type: 'companion.answer', data: { artifactId: 'art_abcdefgh23', n: 3, optionIds: ['a', 'b'], by: 'agent-reported' } }

    // @ts-expect-error — the point: kinds are a closed set
    const badKind: ArtifactCreatedData = { artifactId: 'x', kind: 'repo', title: 'x', slug: 'x', createdBy: 'agent' }
    // @ts-expect-error — the point: play origin is panel | agent
    const badPlay: ArtifactPlayedData = { artifactId: 'x', n: 1, runId: 'r', by: 'owner' }
    // @ts-expect-error — the point: a stop reason is one of eight
    const badStop: ArtifactStoppedData = { artifactId: 'x', n: 1, runId: 'r', reason: 'bored', ranMs: 1 }
    // @ts-expect-error — the point: a grant carries ref NAMES, never a value field
    const badGrant: ArtifactSecretGrantedData = { artifactId: 'x', n: 1, commit: 'c', refs: [], network: false, proofId: 'p', values: { k: 'v' } }
    // @ts-expect-error — the point: the owner's choice always carries a proof
    const badChoice: CompanionChoiceData = { artifactId: 'x', n: 1, optionIds: [], by: 'owner' }
    // @ts-expect-error — the point: a relayed answer can never claim to be the owner's
    const badAnswer: CompanionAnswerData = { artifactId: 'x', n: 1, optionIds: [], by: 'owner' }

    const all = [created, legacy, promotedCreate, played, stopped, granted, revoked, promoted, choice, answer, badKind, badPlay, badStop, badGrant, badChoice, badAnswer]
    expect(all.length).toBe(16)
    // No secret-shaped value anywhere in the well-formed events: the grant's refs are vault:// names.
    expect(JSON.stringify(granted.data)).not.toMatch(/"value|"secret"/)
    for (const r of granted.data.refs) expect(r.startsWith('vault://')).toBe(true)
  })
})
