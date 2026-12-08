import { describe, expect, test } from 'bun:test'
import { redactSecrets } from '../redact'
import { countCodeLines, isGenericTitle, similarity, validateBugReport } from './criteria'
import { normalizeText } from './normalize'
import { containsPersonal, redactPersonal } from './redactPersonal'
import { redactReport, redactReportSecrets } from './redactReport'
import { deriveSignature, normalizeSignatureLine } from './signature'

const S = 'Zx9qW7vT3mK8pL2r'

describe('a folder with spaces survives the whole pipeline', () => {
  test.each([
    ['ENOENT: open /Users/Ana Maria Souza/Clientes/Acme Ltda/contrato.pdf', 'ENOENT: open [CAMINHO]/contrato.pdf'],
    ['/mnt/c/Users/Ana Maria/Desktop/x.pdf', '[CAMINHO]/x.pdf'],
    ['/home/joão silva/x.ts', '[CAMINHO]/x.ts'],
    ['/home/ana maria/secreto/x.ts', '[CAMINHO]/x.ts'],
    ['/Users/Ana Maria/Library/Logs/app.log', '[CAMINHO]/app.log'],
    ['C:\\Users\\Ana Maria', '[CAMINHO]'],
    ['/Users/Ana Maria', '[CAMINHO]'],
    ['https://example.com/home/ana/x', 'https://example.com/home/ana/x'],
  ])('%s', (input, output) => {
    expect(redactReport(input)).toBe(output)
  })

  test.each([
    'path=/home/ana/x.ts', 'cwd:/home/ana/x', '[/home/ana/x.ts]', '(/home/ana/x.ts:1:2)', '-I/home/ana/inc',
    '--dir=/home/ana/p', '@/home/ana/x.ts', '\\home\\ana\\x', 'file:///C:/Users/ana/a.ts', 'vscode://file/home/ana/x.ts',
    'webpack:///home/ana/x.ts', 'http://localhost:3000/@fs/home/ana/x.ts', 'a:/home/ana/x.ts', 'error:/home/ana/x.ts',
    '~ana/x.ts', '//wsl.localhost/Ubuntu/home/ana/x.ts',
  ])('no user name left in %s', input => {
    expect(redactReport(input).toLowerCase()).not.toContain('ana')
  })

  test('a home folder outside /home and /Users, when the caller names it', () => {
    expect(redactReport('open /data/people/ana/x', { home: '/data/people/ana' })).toBe('open [CAMINHO]')
  })
})

describe('a person or customer name does not survive in a common path', () => {
  const TAIL = ' and then it failed'
  // [input, output, options]: every row is also tried with a sentence after it, which must stay
  const ROWS: [string, string, { home?: string }?][] = [
    ['cd /home/ana maria', 'cd [CAMINHO]', { home: '/home/ana maria' }],
    ['open C:\\Users\\Ana Maria\\x.txt', 'open [CAMINHO]/x.txt', { home: 'C:\\Users\\Ana Maria' }],
    ['ls /data/ana maria/clients/x.ts', 'ls [CAMINHO]/x.ts', { home: '/data/ana maria' }],
    ['ls: /Users/Ana Maria: No such file', 'ls: [CAMINHO]: No such file'],
    ['C:\\Users\\Ana de Souza', '[CAMINHO]'],
    ['/Volumes/HD da Ana', '[CAMINHO]'],
    ['/Users/Ana\\ Maria/My\\ Docs/x.ts', '[CAMINHO]/x.ts'],
    ['/Users/Ana\\ Maria/My\\ Docs/My\\ Plan.pdf', '[CAMINHO]/My\\ Plan.pdf'],
    ['file:///Users/Ana Maria/x.ts', '[CAMINHO]/x.ts'],
    ['file:///C:/Users/Ana Maria/x.ts', '[CAMINHO]/x.ts'],
    ['C:\\Users\\ana\\Contrato com Maria\\x.pdf', '[CAMINHO]/x.pdf'],
    ['/home/ana/Projeto para Acme/x.ts', '[CAMINHO]/x.ts'],
    ['-home-ana-clients-acme', '[CAMINHO]'],
    ['projects/-home-ana-clients-acme/x.jsonl', 'projects/[CAMINHO]/x.jsonl'],
    ['C--Users-ana-clients-acme', '[CAMINHO]'],
    ['../../home/ana/x', '../../[CAMINHO]'],
    ['../../../Users/Ana Maria/x', '../../../[CAMINHO]'],
  ]
  const CASES = ROWS.map(([input, output, opts]) => ({ input, output, opts: opts ?? {} }))
  test.each(CASES)('$input', ({ input, output, opts: o }) => {
    expect(redactReport(input, o)).toBe(output)
    expect(redactReport(output, o)).toBe(output)
    expect(redactReport(input + TAIL, o)).toBe(output + TAIL)
  })

  test.each(['ana', 'maria', 'souza', 'clients', 'acme', 'contrato'])('%s is gone from every row', name => {
    for (const [input, , opts] of ROWS) expect(redactReport(input, opts ?? {}).toLowerCase()).not.toContain(name)
  })

  test('a sentence after a folder with a link word is not taken for part of its name', () => {
    expect(redactReport('/home/ana/proj and then /tmp/x.log')).toBe('[CAMINHO] and then [CAMINHO]/x.log')
    expect(redactReport('see /Users/Ana and /Users/Maria/x.ts')).toBe('see [CAMINHO] and [CAMINHO]/x.ts')
    expect(redactReport('/Volumes/HD failed with code 1')).toBe('[CAMINHO] failed with code 1')
    expect(redactReport('/Users/Ana Error: x')).toBe('[CAMINHO] Error: x')
  })

  test('commands and product routes are not paths', () => {
    for (const t of ['/run the tests', '/code review', '/git status', 'page /repo/abc', 'use /work now', 'open /app please'])
      expect(redactReport(t)).toBe(t)
  })

  test('...and they open no leak: a real folder under those roots is still masked', () => {
    expect(redactReport('/repo/acme/src/x.ts')).toBe('[CAMINHO]/x.ts')
    expect(redactReport('open /code/ana/projeto/x')).toBe('open [CAMINHO]')
    expect(redactReport('/work/Acme Corp/contrato.pdf')).toBe('[CAMINHO]/contrato.pdf')
    expect(redactReport('/projects/acme')).toBe('[CAMINHO]')
  })
})

describe('a JSON-escaped log: an escaped line break is not a letter glued to what follows', () => {
  const TAIL = ' and then it failed'
  const key = (...parts: string[]): string => parts.join('')
  const KEYS = [
    key('gh', 'p_', 'Zx9qW7vT3mK8pL2rZx9qW7vT3mK8pL2rAbCd'), key('sk-', 'ant-', 'Zx9qW7vT3mK8pL2rZx9qW7vT3mK8'),
    key('AK', 'IA', 'IOSFODNN7EXAMPLE'), key('xo', 'xb-', '1234567890-abcdefghijklmnop'), key('glp', 'at-', 'Zx9qW7vT3mK8pL2rZx9q'),
    key('whs', 'ec_', 'Zx9qW7vT3mK8pL2rZx9q'), key('eyJ', 'hbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkw.Zx9qW7vT3mK8pL2r'),
  ]
  // 1. a secret right after the escape
  test.each(KEYS)('a secret after \\n stays out of the report: %s', k => {
    for (const sep of ['\\n', '\\r\\n', '\\t']) {
      const input = `{"msg":"x${sep}${k}"}`
      const output = `{"msg":"x${sep}[REDACTED]"}`
      expect(redactReport(input)).toBe(output)
      expect(redactReport(output)).toBe(output)
      expect(redactReportSecrets(input)).toBe(output)
      expect(redactReport(`x${sep}${k}${TAIL}`)).toBe(`x${sep}[REDACTED]${TAIL}`)
    }
  })

  // 2. a path right after the escape, and 3. a file: URL right after it
  test.each([
    ['{"e":"boom\\n/home/ana/acme/x.js"}', '{"e":"boom\\n[CAMINHO]/x.js"}'],
    ['{"e":"boom\\r\\n/home/ana/acme/x.js"}', '{"e":"boom\\r\\n[CAMINHO]/x.js"}'],
    ['{"e":"boom\\tC:\\\\Users\\\\ana\\\\x.js"}', '{"e":"boom\\t[CAMINHO]/x.js"}'],
    ['{"e":"a\\nC:\\Users\\ana\\x.js"}', '{"e":"a\\n[CAMINHO]/x.js"}'],
    ['{"e":"a\\r~/x/y.js"}', '{"e":"a\\r[CAMINHO]/y.js"}'],
    ['{"e":"a\\n-home-ana-x"}', '{"e":"a\\n[CAMINHO]"}'],
    ['{"e":"a\\n\\n/Users/Ana Maria/x.ts"}', '{"e":"a\\n\\n[CAMINHO]/x.ts"}'],
    // 3. file: after the escape, and a file: URL with no slash before the folder
    ['"\\nfile:///home/ana/acme/x.js"', '"\\n[CAMINHO]/x.js"'],
    ['x\\r\\nfile:///C:/Users/ana/x.ts', 'x\\r\\n[CAMINHO]/x.ts'],
    ['file://home/ana/x.ts', '[CAMINHO]/x.ts'],
    ['see file:///home/ana/x.ts', 'see [CAMINHO]/x.ts'],
  ])('%s', (input, output) => {
    expect(redactReport(input)).toBe(output)
    expect(redactReport(output)).toBe(output)
    expect(redactReport(input + TAIL)).toBe(output + TAIL)
  })

  test('...and a letter that really is part of a word is not taken for an escape', () => {
    expect(redactReport('C:\\temp\\new\\notes\\readme.md')).toBe('[CAMINHO]/readme.md')
    expect(redactReport('src/home/page.tsx')).toBe('src/home/page.tsx')
  })

  // 4. a command in front of a home-relative path
  test.each([
    ['/run ~/acme', '/run [CAMINHO]'],
    ['/code ~/clients/acme', '/code [CAMINHO]'],
    ['/run ~/acme and then /code ~/x/y', '/run [CAMINHO] and then /code [CAMINHO]'],
    ['/git /home/ana/x', '/git [CAMINHO]'],
  ])('a command word does not hide the path after it: %s', (input, output) => {
    expect(redactReport(input)).toBe(output)
    expect(redactReport(output)).toBe(output)
    expect(redactReport(input + TAIL)).toBe(output + TAIL)
  })

  // 5. the machine's own home closes at a prompt sign, a dot or a dollar, not only at a separator
  test.each([
    ['PS C:\\Users\\ana maria> dir', 'PS [CAMINHO]> dir', { home: 'C:\\Users\\ana maria' }],
    ['PS C:\\Users\\ana maria> dir', 'PS [CAMINHO]> dir', {}],
    ['cd /home/ana maria. then ls', 'cd [CAMINHO]. then ls', { home: '/home/ana maria' }],
    ['/home/ana maria$ ls', '[CAMINHO] ls', {}],
    ['/home/ana maria$ ls', '[CAMINHO] ls', { home: '/home/ana maria' }],
  ] as [string, string, { home?: string }][])('a prompt closes the folder name: %s', (input, output, opts) => {
    expect(redactReport(input, opts)).toBe(output)
    expect(redactReport(output, opts)).toBe(output)
  })

  test('a folder name that is not the machine home still ends where the sentence starts', () => {
    expect(redactReport('/home/ana failed$ x')).toBe('[CAMINHO] failed$ x')
    expect(redactReport('C:\\Users\\Ana> dir')).toBe('[CAMINHO]> dir')
  })

  // 6. a folder whose name has four or more words
  test.each([
    ['C:\\Users\\ana\\Reunião com o João em Recife\\ata.docx', '[CAMINHO]/ata.docx'],
    ['/home/ana/Proposta para Acme e Beta/x.pdf', '[CAMINHO]/x.pdf'],
    ['/home/ana/Reunião com o João em Recife/ata.docx', '[CAMINHO]/ata.docx'],
    ['/home/ana/Contrato com os Clientes de Recife/x.pdf', '[CAMINHO]/x.pdf'],
  ])('a long folder name goes whole: %s', (input, output) => {
    expect(redactReport(input)).toBe(output)
    expect(redactReport(output)).toBe(output)
    expect(redactReport(input + TAIL)).toBe(output + TAIL)
  })

  test('...and the sentence after such a path is not part of it', () => {
    expect(redactReport('/home/ana/proj and then /tmp/x.log')).toBe('[CAMINHO] and then [CAMINHO]/x.log')
    expect(redactReport('/home/ana/Reunião com o João/x.ts failed with code 1')).toBe('[CAMINHO]/x.ts failed with code 1')
  })

  test('a command-like root repeated after escaped line breaks is linear (no walk to the end from every one)', () => {
    const N = 100_000
    const rep = (s: string): string => s.repeat(Math.ceil(N / s.length)).slice(0, N)
    for (const unit of ['\\n/run x', '\\n/code x y', '\\r\\n/repo x/y', '\\n/work/a b', '\\t/app  x']) {
      for (const run of [redactReport, redactPersonal]) {
        const started = performance.now()
        run(rep(unit))
        expect(performance.now() - started).toBeLessThan(500)
      }
    }
  })
})

describe('what leaves the machine', () => {
  test.each([
    `{"password":"${S}"}`, `GET /cb?code=${S}&state=1`, `jdbc:postgresql://h.example.com/db?user=a&password=${S}`,
    `{\\"token\\":\\"${S}\\"}`, `Cookie: session=${S}`,
  ])('no secret in %s', input => {
    expect(redactReport(input)).not.toContain(S)
  })

  test.each([
    'ana\n@example.com', 'ana@exam\nple.com', 'ana@example\n.com', 'ana%40example.com', 'ana\\u0040example.com',
    'ana&#64;example.com', 'ana@example。com', "o'brien@example.com",
  ])('e-mail %j', input => {
    expect(redactReport(input)).toBe('[EMAIL]')
  })

  test.each([
    ['ip:2001:db8::1', 'ip:[IP]'], ['[fe80::1%25eth0]:80', '[[IP]]:80'], ['dead:beef::', '[IP]'],
    ['GET /cb?code=abc&state=1.', 'GET /cb.'], ['jdbc:postgresql://h.example.com/db?user=a', 'jdbc:postgresql://h.example.com/db'],
  ])('%s', (input, output) => {
    expect(redactReport(input)).toBe(output)
  })

  test.each(['react@18.2.0', '@types/node', 'user @ home', 'std::string', 'c++ A::B', 'Add::add', '12:30:45', 'why? a=b'])(
    'keeps %s', input => { expect(redactReport(input)).toBe(input) })
})

describe('short and unusual secrets leave nothing behind (both modes use the same rules)', () => {
  const V = 'Ab12cd34'
  const CASES: [string, string][] = [
    [`password=${V}`, 'password=[REDACTED]'], [`{"password":"${V}"}`, '{"password":"[REDACTED]"}'],
    ['senha: minhasenha', 'senha: [REDACTED]'], ['Password=hunter2!;', 'Password=[REDACTED];'],
    [`--password ${V}`, '--password [REDACTED]'], [`curl -u ana:${V} https://x.example.com`, 'curl -u ana:[REDACTED] https://x.example.com'],
    ['Authorization: Basic YTpi', 'Authorization: Basic [REDACTED]'], ['password=correcthorsebattery', 'password=[REDACTED]'],
    ['{"token":"abcdefghijklmnop"}', '{"token":"[REDACTED]"}'], ['{"password":"two words here 1"}', '{"password":"[REDACTED]"}'],
    [`{\\"password\\":\\"${V}\\"}`, `{\\"password\\":\\"[REDACTED]\\"}`], ['dbPassword=Ab12cd34', 'dbPassword=[REDACTED]'],
    ['PIN: 4821', 'PIN: [REDACTED]'], ['{"password": 12345678}', '{"password": [REDACTED]}'],
    ['https://hooks.slack.com/services/T0/B0/Zx9qW7vT3mK8', 'https://hooks.slack.com/services/[REDACTED]'],
    ['https://discord.com/api/webhooks/123456789012345678/Zx9qW7vT3mK8', 'https://discord.com/api/webhooks/[REDACTED]'],
    ['https://api.telegram.org/bot123456789:AAZx9qW7vT3mK8pL2rZx9qW7vT3mK8pL2r/getMe', 'https://api.telegram.org/bot[REDACTED]/getMe'],
    ['ASIA' + 'IOSFODNN7EXAMPLE', '[REDACTED]'], ['whsec_Zx9qW7vT3mK8pL2rZx9q', '[REDACTED]'],
    ['dckr_pat_Zx9qW7vT3mK8pL2rZx9', '[REDACTED]'], ['xapp-1-A0-1-abcdef', '[REDACTED]'],
  ]
  test.each(CASES)('redactReport: %s', (input, output) => {
    expect(redactReport(input)).toBe(output)
    expect(redactReport(output)).toBe(output)
  })
  test.each(CASES)('redactReportSecrets (the receiver): %s', (input, output) => {
    expect(redactReportSecrets(input)).toBe(output)
  })
  test.each([
    'password: required', 'token: expired', 'auth: failed', 'invalid token: not found', '{"token_type":"bearer"}', 'input_tokens=123',
    'max_tokens: 4096', 'token: 1500', 'password: ****', 'bypass: true', 'the secret: keep it simple', 'pass: 12', 'tests pass: 895',
    'ping: 30ms', 'Error: wrong password: try again', 'TypeError: token: undefined', 'passed 12 of 12',
  ])('words about a secret stay: %s', input => {
    expect(redactReport(input)).toBe(input)
  })
})

describe('fixed point', () => {
  const ATOMS = [
    'ana@example.com', '[at]', '(dot)', 'at', '@', '.com', '/home/ana/x.ts', '/', '\\', 'C:\\Users\\a b\\c.txt', '~/', ' ', '\n',
    '"', "'", ':', '=', 'password=', 'token: ', S, 'https://', 'u:p@', 'example.com', '?q=1', '#x', '203.0.113.7', '::1',
    '2001:db8::1', 'nas.local', '.', '[.]', 'file://', 'localhost', ':80', ')', '(', '[', ']', 'Bearer ', 'sk-abcdefgh', 'é', '＠',
    '-', 'a', '1', '//', '\\\\', '/Users/Ana Maria/', '[EMAIL]', '[IP]', '[CAMINHO]', ',', ';', 'e', '\u200B', '\u0301', '%40',
    '\u001B[31m', '\u001B', '?', '%', 'curl -u a:', '--password ', 'Basic ', '{"password":"', 'hooks.slack.com/services/', '/bot123456789:',
  ]
  test('redacting a redacted text changes nothing (seeded inputs)', () => {
    let s = 7
    const pick = (n: number): number => { s = (Math.imul(s, 1103515245) + 12345) & 0x7fffffff; return Math.floor((s / 0x80000000) * n) }
    const unstable: string[] = []
    for (let i = 0; i < 20_000; i++) {
      let text = ''
      for (let k = 1 + pick(7); k > 0; k--) text += ATOMS[pick(ATOMS.length)]
      const once = redactReport(text)
      if (redactReport(once) !== once) unstable.push(JSON.stringify(text))
    }
    expect(unstable.slice(0, 5)).toEqual([])
  })
})

describe('linear time at 100 KB', () => {
  const N = 100_000
  const rep = (s: string): string => s.repeat(Math.ceil(N / s.length)).slice(0, N)
  const HOSTILE: Record<string, string> = {
    'token-': rep('token-'), 'pass-': rep('pass-'), 'token_': rep('token_'), 'ipv6 .:': '1::1' + rep('.:'), 'ipv6 dots': '1::1' + rep('.'),
    'url parens': 'http://a.com/' + rep(')') + 'a', 'url query dots': 'http://a.com/?' + rep('.') + 'a', 'jwt': rep('eyJ-'),
    'path dots': '/home/' + rep('.') + 'a', 'path colons': '/home/a' + rep(':') + 'a', 'tilde': '~/' + rep('!') + 'a',
    'users spaces': '/Users/' + rep(' '), 'drive spaces': 'C:\\' + rep(' ') + '\\a', 'unc spaces': '\\\\a\\' + rep(' ') + 'a',
    'pem headers': rep('-----BEGIN PRIVATE KEY-----'), 'escaped spaces': rep('/Users/a\\ b/'), 'connectors': rep('/Users/Ana de '), 'volumes': rep('/Volumes/A da '),
    'dashed': rep('-home-a'), 'dashed users': rep('C--Users-'), 'parents': rep('../'), 'file urls': rep('file:///Users/a b '), 'own home': '/home/a b' + rep(' /home/a b'),
    'colon words': '/Users/Ana' + rep(' Maria:'), 'link words': rep('/home/a para b com c/'), 'uri': rep('a://a:'), 'users repeated': rep(' /Users/a/b"'),
    'drives': rep('C:\\a '), 'emails': rep('a@b.'), 'split prefixes': rep('ghp_\n'), 'cookie': rep('cookie: '), 'flags': rep('--a-'),
    'data uri': rep('data:a/'), 'pem body': '-----BEGIN PRIVATE KEY-----' + rep('\nA: '), 'indented': rep('    a\n'), 'json': rep('{"a":\n'),
  }
  test.each(Object.entries(HOSTILE))('%s', (_label, text) => {
    for (const run of [redactSecrets, redactReport, deriveSignature, countCodeLines]) {
      const started = performance.now()
      run(text)
      expect(performance.now() - started).toBeLessThan(500)
    }
  })
})

describe('runs of combining marks are linear too (Unicode reordering is quadratic by itself)', () => {
  const N = 100_000
  const rep = (s: string): string => s.repeat(Math.ceil(N / s.length)).slice(0, N)
  const MARKS: Record<string, string> = {
    'two marks': 'e' + rep('\u0301\u0323'), 'three marks': 'e' + rep('\u0323\u0301\u0316'), 'one mark': 'e' + rep('\u0301'),
    'hangul jamo': rep('\u1100\u1161\u11a8'), 'marks split by zero width': 'e' + rep('\u0301\u200B\u0323'),
    'marks in a path': '/home/ana/' + 'e' + rep('\u0301\u0323'), 'marks after an error': 'Error: ' + 'e' + rep('\u0301\u0323'),
  }
  const FUNCTIONS: Record<string, (t: string) => unknown> = {
    normalizeText, redactSecrets, redactReportSecrets, redactPersonal, containsPersonal, redactReport, deriveSignature,
    normalizeSignatureLine, countCodeLines, isGenericTitle, similarity: t => similarity(t, t + 'b'),
    validateBugReport: t => validateBugReport({ feature: 'geral.outro', title: t, steps: [t], expected: t, actual: t, evidence: t }, { now: 1e12, releases: [], mode: 'server' }),
  }
  for (const [label, text] of Object.entries(MARKS)) {
    for (const [name, run] of Object.entries(FUNCTIONS)) {
      test(`${name}: ${label}`, () => {
        const started = performance.now()
        run(text)
        expect(performance.now() - started).toBeLessThan(500)
      })
    }
  }

  test('a run of marks is cut at 8, and ordinary accents are untouched', () => {
    expect(normalizeText('e' + '\u0301'.repeat(20)).length).toBeLessThanOrEqual(9)
    expect(normalizeText('cafe\u0301 ação')).toBe('café ação')
  })

  test('no .normalize( stands in this folder without squeezeMarks in front of it', () => {
    const { readdirSync, readFileSync } = require('node:fs') as typeof import('node:fs')
    const dir = import.meta.dir
    for (const file of readdirSync(dir).filter((f: string) => f.endsWith('.ts') && !f.endsWith('.test.ts'))) {
      const lines = readFileSync(`${dir}/${file}`, 'utf8').split('\n')
      lines.forEach((line, i) => {
        if (/\.normalize\(/.test(line) && !/squeezeMarks/.test(lines.slice(Math.max(0, i - 6), i + 1).join('\n'))) {
          throw new Error(`${file}:${i + 1} calls .normalize( without squeezeMarks`)
        }
      })
    }
  })
})
