/**
 * claude-auth-override.ts — settings that beat an account's own OAuth login.
 *
 * Claude Code takes `apiKeyHelper` and a few `env` entries from `settings.json` BEFORE the OAuth
 * login of the config folder. A per-account root that inherits them (it shares the user's settings)
 * answers "logged in" with somebody else's key and every message fails. Seen on a real Mac: the
 * user's main settings point at another company's gateway, on purpose, for the MAIN Claude only.
 *
 * Rules:
 * - The user's own settings are never written. A root file is replaced by `rename`, which swaps a
 *   shared link for a private copy instead of writing through it.
 * - Only names are ever reported; no value leaves a file, a log or a request.
 */
import { randomBytes } from 'node:crypto'
import { readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/** `env` entries of a settings file (and of the server's own environment) that beat the login. */
export const OVERRIDE_ENV = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_BASE_URL'] as const

/** The settings files a config folder can hold. */
export const SETTINGS_FILES = ['settings.json', 'settings.local.json'] as const

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/** PURE. The document without the overriding keys, and the names that were removed. */
export function stripAuthOverrides(doc: Record<string, unknown>): { doc: Record<string, unknown>; removed: string[] } {
  const out: Record<string, unknown> = { ...doc }
  const removed: string[] = []
  if ('apiKeyHelper' in out) { delete out.apiKeyHelper; removed.push('apiKeyHelper') }
  if (isRecord(out.env)) {
    const env = { ...out.env }
    let touched = false
    for (const name of OVERRIDE_ENV) {
      if (!(name in env)) continue
      delete env[name]
      removed.push(`env.${name}`)
      touched = true
    }
    if (touched) {
      if (Object.keys(env).length) out.env = env
      else delete out.env
    }
  }
  return { doc: out, removed }
}

function parseSettings(text: string): Record<string, unknown> | null {
  try {
    const doc: unknown = JSON.parse(text.replace(/^﻿/, ''))
    return isRecord(doc) ? doc : null
  } catch { return null }
}

/** The overriding names a config folder's settings hold (a shared link is followed). Names only. */
export function overridesInDir(dir: string): string[] {
  const found = new Set<string>()
  for (const file of SETTINGS_FILES) {
    let text: string
    try { text = readFileSync(join(dir, file), 'utf8') } catch { continue }
    const doc = parseSettings(text)
    if (doc) for (const name of stripAuthOverrides(doc).removed) found.add(name)
  }
  return [...found]
}

/** PURE. The overriding variables set in the environment this server hands to its sessions. */
export const serverAuthOverrides = (env: Record<string, string | undefined> = process.env): string[] =>
  OVERRIDE_ENV.filter(name => !!env[name]?.trim())

/** `<file>.bak`, or a new name beside it: an earlier backup is never overwritten. */
async function writeBackup(path: string, text: string): Promise<void> {
  const taken = await stat(`${path}.bak`).then(() => true, () => false)
  const target = taken ? `${path}.bak.${Date.now()}.${randomBytes(2).toString('hex')}` : `${path}.bak`
  await writeFile(target, text, { mode: 0o600, flag: 'wx' })
}

/**
 * Remove the overriding keys from ONE account root's settings. The previous content is kept beside it
 * as `<file>.bak` (unless `backup: false`, used while the root is being created). A file that is a
 * link to the user's own settings becomes a private copy; the link's target is not touched. A file
 * that is not a JSON object is left exactly as it is. Running it again changes nothing.
 */
export async function sanitizeAccountRoot(dir: string, opts: { backup?: boolean } = {}): Promise<string[]> {
  const removed = new Set<string>()
  for (const file of SETTINGS_FILES) {
    const path = join(dir, file)
    let text: string
    try { text = await readFile(path, 'utf8') } catch { continue }
    const doc = parseSettings(text)
    if (!doc) continue
    const clean = stripAuthOverrides(doc)
    if (!clean.removed.length) continue
    if (opts.backup !== false) await writeBackup(path, text)
    const temp = `${path}.${randomBytes(4).toString('hex')}.tmp`
    try {
      await writeFile(temp, `${JSON.stringify(clean.doc, null, 2)}\n`, { mode: 0o600, flag: 'wx' })
      await rename(temp, path)
    } finally { await rm(temp, { force: true }).catch(() => {}) }
    for (const name of clean.removed) removed.add(name)
  }
  return [...removed]
}
