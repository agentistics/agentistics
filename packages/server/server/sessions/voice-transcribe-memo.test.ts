import { test, expect } from 'bun:test'
import { mkdtempSync, writeFileSync, rmSync, statSync, utimesSync, renameSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { verifyWhisperModel } from './voice-transcribe-web'

// A minimal checkpoint the structural check accepts: ZIP local header at the start, end record near the end.
const checkpoint = (): Buffer => { const b = Buffer.alloc(200, 9); b.set([80, 75, 3, 4]); b.set([80, 75, 5, 6], 178); return b }
const digest = (b: Buffer) => createHash('sha256').update(b).digest('hex')
const date = new Date(1700000000000)

test('a model rewritten in place with the same inode, size and mtime is checked again and refused', async () => {
  const root = mkdtempSync(join(tmpdir(), 'voice-memo-'))
  try {
    const file = join(root, 'model.pt'), good = checkpoint()
    writeFileSync(file, good); utimesSync(file, date, date)
    const before = statSync(file)
    expect(await verifyWhisperModel({ file, sha256: digest(good) })).toBe(true)
    await Bun.sleep(30)
    writeFileSync(file, Buffer.alloc(good.length, 8)); utimesSync(file, date, date)
    const after = statSync(file)
    expect([after.ino, after.size, after.mtimeMs]).toEqual([before.ino, before.size, before.mtimeMs])
    expect(await verifyWhisperModel({ file, sha256: digest(good) })).toBe(false)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('a model replaced by rename with the same size and mtime is checked again and refused', async () => {
  const root = mkdtempSync(join(tmpdir(), 'voice-memo-'))
  try {
    const file = join(root, 'model.pt'), good = checkpoint()
    writeFileSync(file, good); utimesSync(file, date, date)
    expect(await verifyWhisperModel({ file, sha256: digest(good) })).toBe(true)
    const swap = join(root, 'swap.pt')
    writeFileSync(swap, Buffer.alloc(good.length, 8)); utimesSync(swap, date, date); renameSync(swap, file)
    expect(await verifyWhisperModel({ file, sha256: digest(good) })).toBe(false)
  } finally { rmSync(root, { recursive: true, force: true }) }
})
