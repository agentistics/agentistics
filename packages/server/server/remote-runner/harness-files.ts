/**
 * remote-runner/harness-files.ts — where each harness keeps the transcript its own `--resume` needs.
 * Only what the harness itself wrote, relative to a root, and only the files of this workspace's conversation.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve, sep } from 'node:path'
import type { HarnessFile, HarnessFiles } from './checkpoint-io'
import { encodeProjectDir } from './guard'

function walk(root: string, dir = ''): string[] {
  const out: string[] = []
  let names: string[] = []
  try { names = readdirSync(join(root, dir)) } catch { return out }
  for (const n of names) {
    const rel = dir ? `${dir}/${n}` : n
    try { statSync(join(root, rel)).isDirectory() ? out.push(...walk(root, rel)) : out.push(rel) } catch { /* vanished */ }
  }
  return out
}

/** A directory of files, listed and restored with path containment (a restored name never leaves `root`). */
export function directoryFiles(root: string, include: (rel: string) => boolean): HarnessFiles {
  const base = resolve(root)
  return {
    async list() { return walk(base).filter(include).sort().map((path): HarnessFile => ({ path, data: new Uint8Array(readFileSync(join(base, path))) })) },
    async restore(files) {
      for (const f of files) {
        const dest = resolve(base, f.path)
        if (!dest.startsWith(base + sep)) throw new Error('unsafe harness path')
        mkdirSync(dirname(dest), { recursive: true })
        writeFileSync(dest, f.data)
      }
    },
  }
}

/** Claude Code: `~/.claude/projects/<workDir encoded>/*.jsonl` (the conversation and its subagent transcripts). Gemini: its chats of this project. */
export function harnessFilesFor(harness: string, home: string, workDir: string): HarnessFiles | null {
  if (harness === 'claude') return directoryFiles(join(home, '.claude', 'projects', encodeProjectDir(workDir)), rel => rel.endsWith('.jsonl') || rel.includes('/subagents/'))
  // Gemini keys its project directory by a hash it computes itself: this root is the whole tmp tree of the sandbox (one project only).
  if (harness === 'gemini') return directoryFiles(join(home, '.gemini', 'tmp'), rel => /\/chats\/[^/]+\.jsonl$/.test(rel))
  return null
}

export const exists = existsSync
