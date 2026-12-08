/**
 * `redactSecrets` is used across the whole app (push, away mode, sessions, upgrade log), so a rewrite
 * is held against the version it replaces, kept in `__fixtures__/redact-base.ts`: every secret the
 * previous one removed is still removed, and ordinary text comes out exactly as before.
 *
 * Inputs are small on purpose: the previous rules are quadratic.
 */
import { describe, expect, test } from 'bun:test'
import { redactSecrets } from './redact'
import { redactSecrets as previous } from './__fixtures__/redact-base'

function rng(seed: number): (n: number) => number {
  let s = seed
  return n => {
    s = (Math.imul(s, 1103515245) + 12345) & 0x7fffffff
    return Math.floor((s / 0x80000000) * n)
  }
}

// secret-shaped values are assembled at run time, never written down
const SHAPES = ['Zx9qW7vT3mK8pL2r', 'a1!b2@c3#d4$e5%f', 'AbCdEfGhIjKlMnOp', 'abc123def456ghi789', 'Pa55-w0rd_.value+x/y']
const PREFIXED = [
  ['gh', 'p_A1b2C3d4E5f6G7h8I9j0K1l2'], ['github_', 'pat_A1b2C3d4E5f6G7h8I9j0K1'], ['sk-', 'ant-api03-AbCdEfGh12345678'],
  ['sk-', 'proj-AbCdEfGh1234567890xy'], ['xo', 'xb-1234567890-abcdef'], ['AI', 'za' + 'B7'.repeat(18)], ['AKI', 'AIOSFODNN7EXAMPLE'],
  ['ey', 'JhbGciOiJIUzI1.eyJzdWIiOiIxMjM0.SflKxwRJSMeKKF2QT4'],
].map(p => p.join(''))
const NAMES = [
  'password', 'PASSWORD', 'passwd', 'pwd', 'secret', 'token', 'auth', 'credential', 'credentials', 'api_key', 'apikey', 'api-key',
  'access_key', 'private_key', 'AWS_SECRET_ACCESS_KEY', 'DB_PASSWORD', 'x-auth-token', 'my.token', 'tokens', 'authorize', 'bypass',
  'oauth', '_token', '__secret', 'A__token', 'a-_pwd', '1token', 'X-Api-Key', 'client_secret', 'tokenValue_2',
]
const SEPARATORS = ['=', ':', ': ', ' = ', ' :', '="', "='", '=\n', '":', '=:', '\t=\t']
const NOISE = [
  ' ', ' ', '\n', '"', "'", ',', ';', '.', '/', '\\', '{', '}', 'word', '123', '://', '@', ':', '=', '-', '_', 'eyJ', 'Bearer ',
  '-----BEGIN PRIVATE KEY-----', '-----END PRIVATE KEY-----', '[REDACTED]', '<', '>', 'https', 'u:', 'sk-', 'ghp_', 'AKIA', 'x',
  // what the newer rules anchor on: next to an older secret they must not eat it
  '\r\n', '\\"', '": ', '"password":', '{"token": ', 'cookie: ', '--token ', 'AccountKey=', 'authorization: ', 'bearer ', 'npm_', 'hf_',
  'sk_live_', 'ya29.', '-----BEGIN RSA PRIVATE KEY-----\n', '\nAAAAAAAAAAAA\n',
]

function planted(pick: (n: number) => number, i: number): { text: string; secret: string } {
  const one = <T>(list: readonly T[]): T => list[pick(list.length)]!
  const value = `${one(SHAPES)}${i}`
  switch (pick(5)) {
    case 0: return { text: `${one(NAMES)}${one(SEPARATORS)}${value}`, secret: value }
    case 1: return { text: `${one(['postgres', 'https', 'mongodb+srv', 'redis'])}://${one(['u', 'admin', 'x.y'])}:${value.replace(/[@\s]/g, '')}@db.example.com/x`, secret: value.replace(/[@\s]/g, '') }
    case 2: return { text: `${one(['Bearer ', 'Authorization: Bearer ', 'Bearer\n'])}${value}`, secret: value }
    case 3: { const token = one(PREFIXED); return { text: token, secret: token } }
    default: return { text: `-----BEGIN RSA PRIVATE KEY-----\n${value}\n-----END RSA PRIVATE KEY-----`, secret: value }
  }
}

describe('against the previous rules', () => {
  test('whatever was removed before is still removed (seeded inputs)', () => {
    const pick = rng(20261207)
    const leaks: string[] = []
    let removed = 0
    for (let i = 0; i < 40_000; i++) {
      let text = ''
      const secrets: string[] = []
      for (let part = 1 + pick(7); part > 0; part--) {
        if (pick(3) === 0) {
          const p = planted(pick, i * 10 + part)
          text += p.text
          secrets.push(p.secret)
        } else text += NOISE[pick(NOISE.length)]
      }
      const before = previous(text)
      const after = redactSecrets(text)
      for (const secret of secrets) {
        if (before.includes(secret)) continue
        removed++
        if (after.includes(secret)) leaks.push(JSON.stringify(text))
      }
    }
    expect(removed).toBeGreaterThan(5_000) // the generator really produces secrets the old rules caught
    expect(leaks.slice(0, 5)).toEqual([])
  })

  test('ordinary text comes out exactly as before (seeded inputs)', () => {
    const ORDINARY = [
      'the token count was 1500', 'input_tokens=123', 'max_tokens: 4096', 'api_key: <your-key-here>', 'password: ****',
      'MONGO_URL=mongodb://localhost:27017', 'fix(auth): rotate the token on logout', 'https://example.com/a/b?q=1',
      'src/auth/session.ts:42', 'git@github.com:org/repo.git', '"tokens": 42', 'Basic Authentication is supported',
      'bearer tokens-based auth', '--token-limit 100000', '--password-file ./pw', 'hf_hub_download', 'npm_config_registry',
      'Cookie: theme=dark', '"token_type": "bearer"', 'the secret: keep it simple', 'std::string', 'commit 74938daa8',
      '{ "a": 1 }', 'sk-learn', 'AccountKey=getAccountKey()', 'Authorization header is missing', 'set-cookie: Path=/; HttpOnly',
      'o token expirou', 'ENOENT: no such file or directory', 'a.eyJ.b', '-----BEGIN PRIVATE KEY----- is the header',
      'passed 12 of 12', 'authentication=oauth2', '2026-12-07T10:11:12Z', 'id=t-0123456789',
    ]
    // no `;` here: after a cookie header, `; name=value` IS a cookie pair and is masked on purpose
    const GLUE = [' ', ' ', '\n', '. ', ', ', ' and ']
    const pick = rng(74938)
    const changed: string[] = []
    for (let i = 0; i < 6_000; i++) {
      let text = ORDINARY[pick(ORDINARY.length)]!
      for (let part = pick(6); part > 0; part--) text += GLUE[pick(GLUE.length)]! + ORDINARY[pick(ORDINARY.length)]!
      if (redactSecrets(text) !== previous(text)) changed.push(JSON.stringify(text))
    }
    expect(changed.slice(0, 5)).toEqual([])
  })
})

describe('no cap on a count or a length', () => {
  const S = 'Zx9qW7vT3mK8pL2r'
  test.each([1, 16, 17, 18, 30, 200])('%d name segments before the secret word', n => {
    for (const sep of ['_', '-']) {
      const text = `A${sep}`.repeat(n) + `TOKEN=${S}`
      expect(previous(text)).not.toContain(S)
      expect(redactSecrets(text)).not.toContain(S)
    }
  })
  test.each([512, 513, 616, 1516, 5016])('a URI password of %d characters', n => {
    const password = 'aB3'.repeat(Math.ceil(n / 3)).slice(0, n - S.length) + S
    expect(redactSecrets(`postgres://u:${password}@db.example.com/x`)).toBe('postgres://u:[REDACTED]@db.example.com/x')
  })
  test.each([256, 257, 1000])('a URI user of %d characters', n => {
    expect(redactSecrets(`postgres://${'u'.repeat(n)}:${S}@db.example.com/x`)).not.toContain(S)
  })
  test.each([31, 32, 60])('a URI scheme of %d characters', n => {
    expect(redactSecrets(`${'a'.repeat(n)}://u:${S}@db.example.com/x`)).not.toContain(S)
  })
  test('a registry password of two thousand characters', () => {
    const password = 'ey' + 'J' + 'aB3'.repeat(700)
    expect(redactSecrets(`https://AWS:${password}@1.dkr.ecr.us-east-1.amazonaws.com`))
      .toBe('https://AWS:[REDACTED]@1.dkr.ecr.us-east-1.amazonaws.com')
  })
})

describe('an added rule never eats what an older rule anchors on', () => {
  const S = 'Pa55-w0rd_.value+x/y7'
  const join = (...parts: string[]): string => parts.join('')
  test.each([
    ['a name reaching into the previous match', `credentials = ${S}x-auth-token :Zx9qW7vT3mK8pL2r{Bearer\n${S}`],
    ['a quoted key glued before Bearer', `{my.token":abc123def456ghi789\\Bearer ${S}`],
    ['a cut key before a URI', join('-----BEGIN PRIVATE ', 'KEY-----\npostgres://admin:', S.replace('@', ''), '@db.example.com/x')],
    ['a newer prefix glued to a name', `ya29.AWS_SECRET_ACCESS_KEY = ${S}`],
    ['a wrapped token followed by Bearer', join('ya', '29.A1A1A1A1A1A1Bearer\nAbCdEfGhIjKlMnOp420375sk-', 'Bearer ', S)],
  ])('%s', (_label, text) => {
    expect(previous(text)).not.toContain(S)
    expect(redactSecrets(text)).not.toContain(S)
  })
})
