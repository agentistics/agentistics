/**
 * fake-clis.testing.ts — TEST SUPPORT. A spawn that names an account is refused when the assistant's CLI is not
 * installed, and a CI runner has none: a spawn-door test that needs one puts a fake of it on PATH.
 */
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resetHostWhich } from '../host-which'
import { resetHarnessAvailability } from './harness-available'

const forget = (): void => { resetHostWhich(); resetHarnessAvailability() }

/** Puts fake `bins` first on PATH; returns the function that puts PATH back. */
export function fakeClis(...bins: string[]): () => void {
  const before = process.env.PATH
  const dir = mkdtempSync(join(tmpdir(), 'fake-clis-'))
  for (const bin of bins) { writeFileSync(join(dir, bin), '#!/bin/sh\nexit 0\n'); chmodSync(join(dir, bin), 0o755) }
  process.env.PATH = `${dir}:${before ?? ''}`
  forget()
  return () => {
    if (before === undefined) delete process.env.PATH; else process.env.PATH = before
    rmSync(dir, { recursive: true, force: true })
    forget()
  }
}
