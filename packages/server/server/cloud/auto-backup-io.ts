/**
 * cloud/auto-backup-io.ts — the host half of `autoBackupAfterLogin` (kept out of the rule so that the rule is a test).
 * It holds no file or process access of its own: `bin/cli.ts` hands it the preference reader and writer, the GitHub
 * config reader and the process runner (the same one the browser sign-in uses).
 */
import type { AutoBackupDeps } from './auto-backup'
import type { CloudReply } from './ops'

export interface AutoBackupHost<P extends { backup?: object }> {
  readPreferences: () => Promise<P>
  writePreferences: (next: P) => Promise<unknown>
  readGithubConfig: () => Promise<{ owner: string; repo: string } | null>
  /** Runs one command to completion; used only to hand the backup over to a detached process. */
  run: (argv: string[]) => Promise<unknown>
  /** This executable, and the script it was started with (absent or virtual in the compiled binary). */
  execPath: string
  script: string | undefined
}

export async function githubRepoName(read: AutoBackupHost<{ backup?: object }>['readGithubConfig']): Promise<string | null> {
  const c = await read().catch(() => null)
  return c ? `${c.owner}/${c.repo}` : null
}

/**
 * One `agentop backup` in the background: `sh` detaches it (`nohup … &`) and returns at once, so it outlives this
 * command and its terminal. The program and its arguments travel as `$0`/`$@`, never inside the script text.
 */
export function startBackgroundBackup(host: Pick<AutoBackupHost<{ backup?: object }>, 'run' | 'execPath' | 'script'>): void {
  const { script } = host
  const fromSource = !!script && !script.startsWith('/$bunfs') && /\.[cm]?[tj]s$/.test(script)
  const argv = ['sh', '-c', 'nohup "$0" "$@" </dev/null >/dev/null 2>&1 &', host.execPath, ...(fromSource ? [script, 'backup'] : ['backup'])]
  void host.run(argv).catch(() => { /* the schedule is on; the next run takes it */ })
}

export function autoBackupIo<P extends { backup?: object }>(
  host: AutoBackupHost<P>, ask: (req: { op: string } & Record<string, unknown>) => Promise<unknown>, over: Partial<AutoBackupDeps> = {},
): Omit<AutoBackupDeps, 'out' | 'interactive'> {
  return {
    ask: async req => (await ask(req)) as CloudReply | null,
    readBackup: async () => ((await host.readPreferences()).backup ?? {}) as Awaited<ReturnType<AutoBackupDeps['readBackup']>>,
    writeBackup: async patch => {
      const p = await host.readPreferences()
      await host.writePreferences({ ...p, backup: { ...(p.backup ?? {}), ...patch } })
    },
    startBackup: () => startBackgroundBackup(host),
    githubRepo: () => githubRepoName(host.readGithubConfig),
    ...over,
  }
}
