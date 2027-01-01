/**
 * remote-runner/exec.ts — the one way this mode runs a program: a port, so the git steps are tested with a real or fake runner,
 * and so what a child process may SEE of the environment is decided in one place.
 */
export interface ExecResult { code: number; stdout: Uint8Array; stderr: string }
export type Exec = (argv: readonly string[], opts?: { cwd?: string; stdin?: Uint8Array; env?: Record<string, string>; /** Ends the program after this long (code 124). */ timeoutMs?: number; /** Ends it once it has printed more than this (code 125). */ maxOutput?: number }) => Promise<ExecResult>

interface Child { stdout: ReadableStream<Uint8Array>; stderr: ReadableStream<Uint8Array>; exited: Promise<number>; kill(signal?: NodeJS.Signals): void }
/** A grandchild can keep the pipes open after the program is gone, so a program that is ended is not waited for through them. */
async function bounded(p: Child, timeoutMs: number | undefined, max: number): Promise<ExecResult> {
  let end!: (code: number) => void
  const ended = new Promise<number>(r => { end = r })
  const timer = timeoutMs === undefined ? undefined : setTimeout(() => end(124), timeoutMs)
  const read = async (s: ReadableStream<Uint8Array>) => {
    const parts: Uint8Array[] = []; let n = 0
    for await (const c of s as unknown as AsyncIterable<Uint8Array>) { n += c.length; if (n > max) { end(125); break } parts.push(c) }
    return new Uint8Array(Buffer.concat(parts))
  }
  const whole = Promise.all([read(p.stdout), read(p.stderr), p.exited])
  whole.catch(() => {})
  const r = await Promise.race([whole, ended])
  clearTimeout(timer)
  if (typeof r !== 'number') return { code: r[2], stdout: r[0], stderr: text(r[1]) }
  p.kill('SIGTERM')
  const hard = setTimeout(() => p.kill('SIGKILL'), 5_000)
  await p.exited
  clearTimeout(hard)
  return { code: r, stdout: new Uint8Array(), stderr: r === 124 ? 'timed out' : 'too much output' }
}

/** The environment a child gets: what the caller names, nothing inherited. The runner holds no secret, but "inherit all" is how one gets in. */
export const bunExec: Exec = async (argv, opts) => {
  const p = Bun.spawn([...argv], {
    cwd: opts?.cwd, env: opts?.env ?? {}, stdin: opts?.stdin ? new Blob([opts.stdin as BlobPart]) : 'ignore', stdout: 'pipe', stderr: 'pipe',
  })
  if (opts?.timeoutMs !== undefined || opts?.maxOutput !== undefined) return bounded(p, opts.timeoutMs, opts.maxOutput ?? Infinity)
  const [out, err] = await Promise.all([new Response(p.stdout).arrayBuffer(), new Response(p.stderr).text()])
  return { code: await p.exited, stdout: new Uint8Array(out), stderr: err }
}

export const text = (b: Uint8Array) => new TextDecoder().decode(b)
