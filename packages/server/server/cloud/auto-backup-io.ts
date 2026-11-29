/**
 * cloud/auto-backup-io.ts — the real files, process and prompts behind `autoBackupAfterLogin` (kept out of the rule so
 * that the rule is a test). Used by `agentop cloud login` (bin/cli.ts).
 */
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { readPreferences, writePreferences } from '../preferences'
import { readGithubConfig } from '../backup/github-store'
import type { AutoBackupDeps } from './auto-backup'
import type { CloudReply } from './ops'

export async function githubRepoName(): Promise<string | null> {
  const c = await readGithubConfig().catch(() => null)
  return c ? `${c.owner}/${c.repo}` : null
}

/** One `agentop backup` in the background: detached, no terminal, never awaited. */
export function startBackgroundBackup(): void {
  const script = process.argv[1]
  const args = script && !script.startsWith('/$bunfs') && existsSync(script) ? [script, 'backup'] : ['backup']
  try {
    spawn(process.execPath, args, { detached: true, stdio: 'ignore' }).unref()
  } catch { /* the schedule is on; the next run takes it */ }
}

export function autoBackupIo(ask: (req: { op: string } & Record<string, unknown>) => Promise<unknown>, over: Partial<AutoBackupDeps> = {}): Omit<AutoBackupDeps, 'out' | 'interactive'> {
  return {
    ask: async req => (await ask(req)) as CloudReply | null,
    readBackup: async () => (await readPreferences()).backup ?? {},
    writeBackup: async patch => {
      const p = await readPreferences()
      await writePreferences({ ...p, backup: { ...(p.backup ?? {}), ...patch } })
    },
    startBackup: startBackgroundBackup,
    githubRepo: githubRepoName,
    ...over,
  }
}
