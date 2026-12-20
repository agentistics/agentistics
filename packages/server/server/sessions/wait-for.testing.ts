/** Wait for readiness using elapsed time, so fast timer ticks cannot exhaust an attempt count. */
export async function waitFor(
  done: () => boolean | Promise<boolean>,
  what: string,
  timeoutMs = 2000,
  pollMs = 1,
): Promise<void> {
  const deadline = performance.now() + timeoutMs
  while (!(await done())) {
    if (performance.now() >= deadline) throw new Error(`timed out after ${timeoutMs} ms waiting for ${what}`)
    await new Promise<void>(resolve => setTimeout(resolve, pollMs))
  }
}
