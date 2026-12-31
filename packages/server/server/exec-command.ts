// Runs a shell command for /api/exec, streaming its output through the callbacks.
import { SERVICES } from './runtime-profile'

/** The refusal the edge runtime gives for anything that would start a host process for a person. */
const EDGE_NO_HOST_PROCESS = 'This is not available in the edge runtime: it starts no host processes for chat or commands.'

export async function execCommand(
  command: string,
  onChunk: (text: string, isStderr: boolean) => void,
  onDone: (exitCode: number) => void,
  onError: (err: string) => void,
  /** Test seam; defaults to the process's runtime profile. */
  opts?: { terminals?: boolean },
): Promise<void> {
  if (!(opts?.terminals ?? SERVICES.terminals)) { onError(EDGE_NO_HOST_PROCESS); return }
  try {
    const proc = Bun.spawn(['bash', '-c', command], {
      stdout: 'pipe',
      stderr: 'pipe',
      stdin: 'inherit',
    })

    const decoder = new TextDecoder()

    void (async () => {
      for await (const chunk of proc.stdout as unknown as AsyncIterable<Uint8Array>) {
        onChunk(decoder.decode(chunk, { stream: true }), false)
      }
    })()

    void (async () => {
      for await (const chunk of proc.stderr as unknown as AsyncIterable<Uint8Array>) {
        onChunk(decoder.decode(chunk, { stream: true }), true)
      }
    })()

    const code = await proc.exited
    onDone(code)
  } catch (err) {
    onError(err instanceof Error ? err.message : String(err))
  }
}
