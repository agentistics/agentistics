/**
 * QUADRO.ESTADO-REAL — the release gate finds the FIRST release that shipped a merge.
 *
 * Measured 29/11 on the real board: 9 pieces sat in "CI · publicando" although their merge commits were in released tags
 * (PR #1579 → v2.238.0). gh's `repos/…/tags` page is sorted by NAME — `vscode-v1.1.0`, `v2.99.0`, `v2.98.0`… — so the walk
 * compared the merge against v2.99.0 first, got `behind`, stopped, and answered "the release tag does not exist yet".
 */
import { describe, expect, test } from 'bun:test'
import { earliestReleaseTag, releaseTagsNewestFirst, runGate, type GateFacts } from './gates'
import type { DeliveryRecord } from './machine'

const MERGE = '0c4c6eea1b3ba898c0a8ff2b487c4a5d2935189c'
const TAG_SHA = '2b98e27c3aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'.slice(0, 40)

describe('release tag order', () => {
  test('releaseTagsNewestFirst sorts by version, not by name, and drops non-release tags', () => {
    const named = ['vscode-v1.1.0', 'vscode-v1.0.0', 'v2.99.0', 'v2.98.0', 'v2.239.0', 'v2.238.0', 'latest', 'mit-final', 'v2.9.0']
    expect(releaseTagsNewestFirst(named.map(name => ({ name }))).map(t => t.name)).toEqual(['v2.239.0', 'v2.238.0', 'v2.99.0', 'v2.98.0', 'v2.9.0'])
  })

  test('earliestReleaseTag reads git tag --contains output and keeps the first release', () => {
    expect(earliestReleaseTag('v2.239.0\nv2.238.0\nvscode-v1.1.0\nv2.240.0\n')).toBe('v2.238.0')
    expect(earliestReleaseTag('')).toBeNull()
    expect(earliestReleaseTag('vscode-v1.1.0\nlatest')).toBeNull()
  })
})

const record = (over: Partial<DeliveryRecord> = {}): DeliveryRecord => ({
  subtaskId: 's1', taskId: 't1', phase: 'ci', revision: 2, gates: {}, humanGates: [], approvals: {}, skips: [], history: [],
  createdAt: '2026-11-29T07:42:12.551Z', updatedAt: '2026-11-29T11:33:09.670Z', mergeSha: MERGE, pr: 1579, mergeDetected: true, ...over,
} as unknown as DeliveryRecord)

function facts(o: { localTags: string; ghTags: Array<{ name: string; commit: { sha: string } }> }): GateFacts & { gh: GateFacts['gh'] } {
  return {
    subtask: async () => null, sessions: async () => [], budgets: async () => [], memoryBytes: async () => null, topCap: async () => 1,
    repoCwd: async () => '/repo',
    git: async (_cwd, args) => {
      if (args[0] === 'tag' && args[1] === '--contains') return o.localTags
      if (args[0] === 'rev-list' && args[1] === '-n') return `${TAG_SHA}\n`
      if (args[0] === 'rev-list' && args[1] === '--count') return '0' // the tag contains the run's commit
      return ''
    },
    gh: async (_cwd, args) => {
      const a = args.join(' ')
      if (a.startsWith('run list')) return JSON.stringify([{ databaseId: 1, status: 'completed', conclusion: 'success', headSha: TAG_SHA, updatedAt: '2026-11-29T12:00:00Z' }])
      if (a.includes('/git/matching-refs/tags/v')) {
        // two pages, back to back, as `gh api --paginate` prints them
        const refs = o.ghTags.map(t => ({ ref: `refs/tags/${t.name}`, object: { sha: t.commit.sha, type: 'commit' } }))
        return `${JSON.stringify(refs.slice(0, 1))}\n${JSON.stringify(refs.slice(1))}`
      }
      if (a.includes('/git/ref/tags/')) { const name = a.split('/git/ref/tags/')[1]!; const t = o.ghTags.find(x => x.name === name); return JSON.stringify(t ? { object: { sha: t.commit.sha, type: 'commit' } } : {}) }
      if (a.includes('/compare/')) return JSON.stringify({ status: 'behind' })
      return '{}'
    },
  }
}

describe('the release gate of a piece merged by the flow', () => {
  test('a merge inside a released tag publishes from the local checkout (no name-sorted page decides)', async () => {
    const f = facts({ localTags: 'v2.239.0\nv2.238.0\n', ghTags: [{ name: 'vscode-v1.1.0', commit: { sha: 'f'.repeat(40) } }, { name: 'v2.99.0', commit: { sha: 'e'.repeat(40) } }] })
    const v = await runGate('release', record(), f)
    expect(v.ok).toBe(true)
    expect(v.patch?.tag).toBe('v2.238.0')
  })

  test('no local answer: the remote list is walked newest VERSION first', async () => {
    const f = facts({ localTags: '', ghTags: [{ name: 'vscode-v1.1.0', commit: { sha: 'f'.repeat(40) } }, { name: 'v2.99.0', commit: { sha: 'e'.repeat(40) } }, { name: 'v2.238.0', commit: { sha: TAG_SHA } }] })
    const gh = f.gh
    f.gh = async (cwd, args) => {
      const a = args.join(' ')
      if (a.includes(`/compare/${MERGE}...v2.238.0`)) return JSON.stringify({ status: 'ahead' })
      return gh(cwd, args)
    }
    const v = await runGate('release', record(), f)
    expect(v.patch?.tag).toBe('v2.238.0')
    expect(v.ok).toBe(true)
  })

  test('a merge no release contains yet still waits (nothing is published on a guess)', async () => {
    const v = await runGate('release', record(), facts({ localTags: '', ghTags: [{ name: 'v2.239.0', commit: { sha: 'e'.repeat(40) } }] }))
    expect(v.ok).toBe(false)
    expect(v.reason).toContain('does not exist yet')
  })
})
