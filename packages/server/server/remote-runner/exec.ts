/**
 * remote-runner/exec.ts — the one way this mode runs a program: a port, so the git steps are tested with a real or fake runner,
 * and so what a child process may SEE of the environment is decided in one place.
 */
export interface ExecResult { code: number; stdout: Uint8Array; stderr: string }
export type Exec = (argv: readonly string[], opts?: { cwd?: string; stdin?: Uint8Array; env?: Record<string, string> }) => Promise<ExecResult>

/** The environment a child gets: what the caller names, nothing inherited. The runner holds no secret, but "inherit all" is how one gets in. */
export const bunExec: Exec = async (argv, opts) => {
  const p = Bun.spawn([...argv], {
    cwd: opts?.cwd, env: opts?.env ?? {}, stdin: opts?.stdin ? new Blob([opts.stdin as BlobPart]) : 'ignore', stdout: 'pipe', stderr: 'pipe',
  })
  const [out, err] = await Promise.all([new Response(p.stdout).arrayBuffer(), new Response(p.stderr).text()])
  return { code: await p.exited, stdout: new Uint8Array(out), stderr: err }
}

export const text = (b: Uint8Array) => new TextDecoder().decode(b)
