import { describe, expect, test } from 'bun:test'
import { classifyCredentialFile, claudeCredentialState, credentialBroken } from './account-credentials'

const oauth = (o: object) => JSON.stringify({ claudeAiOauth: o })

describe('classifyCredentialFile', () => {
  test('no file, an empty file and junk are broken; a credential is ok', () => {
    expect(classifyCredentialFile(null)).toBe('missing')
    expect(classifyCredentialFile('  \n')).toBe('empty')
    expect(classifyCredentialFile('{nope')).toBe('invalid')
    expect(classifyCredentialFile('[]')).toBe('invalid')
    expect(classifyCredentialFile('{}')).toBe('invalid')
    expect(classifyCredentialFile(oauth({ accessToken: '', refreshToken: ' ' }))).toBe('empty')
    expect(classifyCredentialFile(oauth({ accessToken: 'x' }))).toBe('ok')
    expect(classifyCredentialFile(oauth({ refreshToken: 'r' }))).toBe('ok')
  })
  test('only missing / empty / invalid are broken', () => {
    expect(['ok', 'unknown'].some(s => credentialBroken(s as never))).toBe(false)
    expect(['missing', 'empty', 'invalid'].every(s => credentialBroken(s as never))).toBe(true)
  })
})

describe('claudeCredentialState', () => {
  test('reads <root>/.credentials.json off macOS', () => {
    const seen: string[] = []
    const read = (p: string) => { seen.push(p); return null }
    expect(claudeCredentialState('/r/acc', { platform: 'linux', env: {}, read })).toBe('missing')
    expect(seen).toEqual(['/r/acc/.credentials.json'])
  })
  test('macOS keychain and an env token prove nothing', () => {
    expect(claudeCredentialState('/r', { platform: 'darwin', env: {}, read: () => null })).toBe('unknown')
    expect(claudeCredentialState('/r', { platform: 'linux', env: { CLAUDE_CODE_OAUTH_TOKEN: 't' }, read: () => null })).toBe('unknown')
  })
  test('an unreadable file is unknown, not signed out', () => {
    expect(claudeCredentialState('/r', { platform: 'linux', env: {}, read: () => { throw new Error('EACCES') } })).toBe('unknown')
  })
})

import { claudeCredentialWrittenSince } from './account-credentials'
describe('claudeCredentialWrittenSince', () => {
  const ok = () => JSON.stringify({ claudeAiOauth: { accessToken: 'x' } })
  const base = { platform: 'linux' as const, env: {}, read: ok }
  test('a credential newer than the pasted code is the new login; an older one is the old token', () => {
    expect(claudeCredentialWrittenSince('/r', 10_000, { ...base, mtime: () => 12_000 })).toBe(true)
    expect(claudeCredentialWrittenSince('/r', 10_000, { ...base, mtime: () => 9_000 })).toBe(true) // inside the 2 s clock slack
    expect(claudeCredentialWrittenSince('/r', 10_000, { ...base, mtime: () => 5_000 })).toBe(false)
    expect(claudeCredentialWrittenSince('/r', 10_000, { ...base, mtime: () => null })).toBe(false)
  })
  test('newer but empty / invalid is not a login, and macOS / env tokens prove nothing', () => {
    expect(claudeCredentialWrittenSince('/r', 1, { ...base, read: () => '{}', mtime: () => 5 })).toBe(false)
    expect(claudeCredentialWrittenSince('/r', 1, { ...base, platform: 'darwin', mtime: () => 5 })).toBe(false)
    expect(claudeCredentialWrittenSince('/r', 1, { ...base, env: { CLAUDE_CODE_OAUTH_TOKEN: 't' }, mtime: () => 5 })).toBe(false)
  })
  test('macOS reads only the date attribute of the root-specific item', () => {
    const since = Date.parse('2026-12-04T17:51:00Z')
    const args: string[][] = []
    const security = (argv: string[]) => { args.push(argv); return '    "mdat"<timedate>=0x32303236313230343137353130315A00  "20261204175101Z\\000"\npassword: FAKE_SECRET' }
    expect(claudeCredentialWrittenSince('/r/acc', since, { platform: 'darwin', env: {}, security })).toBe(true)
    expect(args).toEqual([['find-generic-password', '-s', 'Claude Code-credentials-c879987b']])
    expect(claudeCredentialWrittenSince('/r/acc', since + 2000, { platform: 'darwin', env: {}, security })).toBe(false)
    // Same second as the code (the keychain drops milliseconds): still a fresh login.
    expect(claudeCredentialWrittenSince('/r/acc', since + 1400, { platform: 'darwin', env: {}, security })).toBe(true)
    expect(claudeCredentialWrittenSince('/r/acc', since, { platform: 'darwin', env: {}, security: () => { throw Error('missing') } })).toBe(false)
    expect(claudeCredentialWrittenSince('/r/acc', since, { platform: 'darwin', env: { CLAUDE_CODE_OAUTH_TOKEN: 'x' }, security: () => { throw Error('must not run') } })).toBe(false)
  })
})
