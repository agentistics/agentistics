/**
 * remote-runner/transcript-tail.ts — the end of a transcript file. Apart from `main.ts` because that one talks to the Cloud and
 * `cloud-bodies.lint.test.ts` refuses any bare body read there; this reads a local file.
 */

/** The end of a transcript read for the request of the turn: its first call follows the request closely. */
export const TRANSCRIPT_TAIL_BYTES = 4 * 1024 * 1024

/** The last `max` bytes of a file (the first, partial line is skipped by the reader); `null` when it cannot be read. */
export async function readTail(path: string, max = TRANSCRIPT_TAIL_BYTES): Promise<string | null> {
  try {
    const file = Bun.file(path)
    if (!await file.exists()) return null
    return await file.slice(Math.max(0, file.size - max)).text()
  } catch { return null }
}
