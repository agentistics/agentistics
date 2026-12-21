import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execGit, forgetClassifyCache } from './classify-host'
import { makeWorld, shot } from './evidence-world.testing'
import { findMergedPr, type GateFacts } from './gates'
import { gitSync, originWithClone, put } from './git-fixture.testing'

let root: string
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'evidence-worktree-')); forgetClassifyCache() })
afterEach(() => rmSync(root, { recursive: true, force: true }))

describe('delivery evidence uses the session checkout and origin', () => {
  test.each([
    ['linked worktree in another repository', true, 'git@github.com:agentistics/agentistics-pages.git', 'agentistics/agentistics-pages'],
    ['root checkout', false, 'https://github.com/agentistics/agentistics.git', 'agentistics/agentistics'],
  ] as const)('%s', async (_label, linked, remote, slug) => {
    const { svc, repo: serverRepo, sessions } = makeWorld(root)
    gitSync(serverRepo, 'remote', 'set-url', 'origin', 'https://github.com/agentistics/agentistics.git')
    const mainCheckout = linked ? originWithClone(root, 'pages').repo : serverRepo
    const checkout = linked ? join(mainCheckout, '.worktrees', 'piece') : mainCheckout
    if (linked) {
      gitSync(mainCheckout, 'worktree', 'add', '-b', 'feat/piece', checkout)
      put(checkout, 'packages/server/server/a.ts', 'export const piece = true')
      gitSync(checkout, 'add', 'packages/server/server/a.ts')
      gitSync(checkout, 'commit', '-m', 'piece')
      // Both the main checkout and the server checkout are dirty; neither describes the piece.
      put(mainCheckout, 'packages/server/server/dirty.ts', 'dirty main checkout')
      put(serverRepo, 'packages/server/server/dirty.ts', 'dirty server checkout')
      expect(gitSync(mainCheckout, 'rev-parse', 'HEAD')).not.toBe(gitSync(checkout, 'rev-parse', 'HEAD'))
    }
    gitSync(checkout, 'remote', 'set-url', 'origin', remote)
    // Resolve from a directory inside the checkout, as a session can start below its top level.
    Object.assign(sessions.find(s => s.id === 'worker')!, {
      cwd: join(checkout, 'packages/server/server'), rootPath: mainCheckout, worktree: linked,
    })
    const head = gitSync(checkout, 'rev-parse', 'HEAD')
    const added = await svc.evidenceAdd('p1', shot(1280, 91), 'worker')
    expect(added).toMatchObject({ ok: true, evidence: { headSha: head, treeClean: true } })
    expect(await svc.evidenceList('p1')).toMatchObject({ ok: true, binding: { headSha: head, treeClean: true } })

    const calls: Array<{ cwd: string; args: string[] }> = []
    const facts = {
      sessions: async () => sessions,
      git: execGit,
      repoCwd: async () => serverRepo,
      gh: async (cwd: string, args: string[]) => {
        calls.push({ cwd, args })
        const pr = { number: 42, state: 'MERGED', headRefOid: head, headRefName: 'feat/piece', baseRefName: 'main', mergeCommit: { oid: 'merge-sha' } }
        if (args[0] === 'api') return JSON.stringify([{ number: 42, merged_at: '2026-12-01T00:00:00Z', merge_commit_sha: 'merge-sha', head: { sha: head, ref: 'feat/piece' } }])
        return JSON.stringify(args[1] === 'list' ? [pr] : pr)
      },
    } as GateFacts
    const record = { ...(await svc.get('p1'))!, authorSessionId: 'worker', headSha: head }
    // The tick's PR-number, branch and commit routes all stay in the piece's repository.
    for (const hint of [{ pr: 42 }, { branch: 'feat/piece' }, {}]) {
      calls.length = 0
      expect(await findMergedPr({ ...record, ...hint }, facts)).toMatchObject({ ok: true, pr: 42, headSha: head })
      expect(calls).toHaveLength(1)
      expect(calls[0]!.cwd).toBe(checkout)
      const args = calls[0]!.args
      if (args[0] === 'api') expect(args[1]).toBe(`repos/${slug}/commits/${head}/pulls`)
      else expect(args.slice(args.indexOf('--repo'), args.indexOf('--repo') + 2)).toEqual(['--repo', slug])
    }
    // Fresh reads must also notice a dirty file in the worktree itself.
    put(checkout, 'packages/server/server/local.ts', 'uncommitted')
    expect(await svc.evidenceList('p1')).toMatchObject({ ok: true, binding: { headSha: head, treeClean: false } })
  })
})
