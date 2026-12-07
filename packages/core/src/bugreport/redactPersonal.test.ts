import { describe, expect, test } from 'bun:test'
import { containsPersonal, redactPersonal } from './redactPersonal'
import { normalizeText } from './normalize'
import { redactReport } from './redactReport'
import vectors from './__fixtures__/vectors.json'

const R = redactPersonal

describe('e-mail', () => {
  test.each([
    ['plain', 'write to ana.silva+bug@example.com now', 'write to [EMAIL] now'],
    ['unicode local and domain', 'josé@exemplo.com.br e 张伟@例子.中国', '[EMAIL] e [EMAIL]'],
    ['at the very start and end', 'a@b.io', '[EMAIL]'],
    ['two on a line', 'a@b.io,c@d.org', '[EMAIL],[EMAIL]'],
    ['trailing dot is punctuation', 'mail me at x@y.com.', 'mail me at [EMAIL].'],
    ['spelled out', 'ana [at] example [dot] com', '[EMAIL]'],
    ['line break after the @', 'ana@\nexample.com', '[EMAIL]'],
  ])('%s', (_n, input, out) => { expect(R(input)).toBe(out) })

  test('full-width and invisible characters cannot dodge it (pipeline)', () => {
    expect(redactReport('ana＠example．com')).toBe('[EMAIL]')
    expect(redactReport('an\u200Ba@exa\u2060mple.com')).toBe('[EMAIL]')
  })
  test('does not eat things that are not e-mail', () => {
    for (const s of ['react@18.2.0', '@types/node', 'user @ home', 'a@b', 'foo@localhost']) expect(R(s)).toBe(s)
  })
})

describe('IP addresses', () => {
  test.each([
    ['v4', 'connect to 203.0.113.7:8080 failed', 'connect to [IP]:8080 failed'],
    ['v4 private', 'host 192.168.0.10', 'host [IP]'],
    ['v4 defanged', '10[.]0[.]0[.]1', '[IP]'],
    ['v6 full', '2001:0db8:85a3:0000:0000:8a2e:0370:7334', '[IP]'],
    ['v6 compressed', 'peer 2001:db8::1 gone', 'peer [IP] gone'],
    ['v6 loopback bracketed with port', 'http://[::1]:3000/x', 'http://[IP]/x'],
    ['v6 link-local', 'fe80::1ff:fe23:4567:890a', '[IP]'],
    ['v6 mapped v4', '::ffff:192.0.2.128', '[IP]'],
    ['v6 followed by period', 'addr is ::1.', 'addr is [IP].'],
  ])('%s', (_n, input, out) => { expect(R(input)).toBe(out) })

  test('keeps things that only look like addresses', () => {
    for (const s of ['256.1.1.1', '1.2.3', 'aa:bb:cc:dd:ee:ff', '12:30:45', 'std::string', 'version 2.253.3', 'c++ A::B']) expect(R(s)).toBe(s)
  })
})

describe('hosts and URLs', () => {
  test.each([
    ['credential and query dropped', 'https://ana:pw@example.com/a/b?token=1#x', 'https://example.com/a/b'],
    ['user without password', 'git+https://ana@github.com/org/repo.git', 'git+https://github.com/org/repo.git'],
    ['public url untouched', 'see https://github.com/org/repo/issues/12 please', 'see https://github.com/org/repo/issues/12 please'],
    ['query only', 'GET https://api.example.com/v1/x?key=abc', 'GET https://api.example.com/v1/x'],
    ['trailing paren kept', '(https://example.com/a?b=1).', '(https://example.com/a).'],
    ['port dropped', 'https://example.com:8443/x', 'https://example.com/x'],
    ['dotless host', 'http://db/admin', 'http://[HOST]/admin'],
    ['localhost', 'http://localhost:3000/', 'http://[HOST]/'],
    ['.internal', 'https://api.corp.internal/health', 'https://[HOST]/health'],
    ['private ip host', 'http://10.1.2.3:9000/m', 'http://[HOST]/m'],
    ['public ip host', 'http://203.0.113.9/m', 'http://[IP]/m'],
    ['bare .local host', 'ssh nas.local now', 'ssh [HOST] now'],
    ['bare .lan host', 'ping printer.lan', 'ping [HOST]'],
    ['file url', 'file:///home/ana/p/readme.md', '[CAMINHO]/readme.md'],
  ])('%s', (_n, input, out) => { expect(R(input)).toBe(out) })

  test('a file named like a host is not a host', () => {
    expect(R('open settings.local.json and .env.local')).toBe('open settings.local.json and .env.local')
  })
})

describe('absolute paths', () => {
  test.each([
    ['linux home', 'at /home/ana/work/app/src/main.ts:12:5', 'at [CAMINHO]/main.ts:12:5'],
    ['tilde', 'edit ~/projects/secret-client/notes.md', 'edit [CAMINHO]/notes.md'],
    ['macOS', '/Users/Ana Maria/Library/Logs/app.log', '[CAMINHO]/app.log'],
    ['WSL mount', '/mnt/c/Users/ana/Desktop/report.pdf', '[CAMINHO]/report.pdf'],
    ['windows backslash', 'C:\\Users\\Ana\\proj\\a.txt', '[CAMINHO]/a.txt'],
    ['windows slash', 'c:/Users/ana/a.txt', '[CAMINHO]/a.txt'],
    ['windows spaces in folder', 'C:\\Users\\John Smith\\Documents\\x.docx', '[CAMINHO]/x.docx'],
    ['windows json-escaped', '"C:\\\\Users\\\\ana\\\\a.txt"', '"[CAMINHO]/a.txt"'],
    ['UNC', '\\\\fileserver\\share\\team\\plan.xlsx', '[CAMINHO]/plan.xlsx'],
    ['wsl share', '\\\\wsl$\\Ubuntu\\home\\ana\\a.sh', '[CAMINHO]/a.sh'],
    ['directory, no file', 'cd /home/ana/clients/acme', 'cd [CAMINHO]'],
    ['outside home, unknown root, has file', 'ran /work-acme/build/out.log', 'ran [CAMINHO]/out.log'],
    ['trailing punctuation', 'see /tmp/x/y.log.', 'see [CAMINHO]/y.log.'],
  ])('%s', (_n, input, out) => { expect(R(input)).toBe(out) })

  test('routes and slash commands are not paths', () => {
    for (const s of ['POST /api/tasks/12/comments', 'GET /v1/me', '/rename my session', 'and/or 12/05/2026', 'a/b/c', '/_next/static/app.js', 'https://example.com/home/x.txt?']) {
      expect(R(s)).toBe(s === 'https://example.com/home/x.txt?' ? 'https://example.com/home/x.txt' : s)
    }
  })
})

describe('idempotence and linear time', () => {
  const sample = 'ana@example.com 10.0.0.1 ::1 https://u:p@db.internal/a?b=1 /home/ana/a.ts C:\\Users\\x\\y.txt nas.local'
  test('redacting twice changes nothing', () => {
    const once = redactReport(sample)
    expect(redactReport(once)).toBe(once)
    expect(containsPersonal(once)).toBe(false)
    expect(containsPersonal(sample)).toBe(true)
  })
  const HOSTILE: [string, string][] = [
    ['letters', 'a'.repeat(100_000)],
    ['at signs', 'a@'.repeat(50_000)],
    ['local then at', 'a'.repeat(99_990) + '@'],
    ['dots', '.'.repeat(100_000)],
    ['dotted labels', 'a.'.repeat(50_000)],
    ['digits and dots', '1.'.repeat(50_000)],
    ['colons', ':'.repeat(100_000)],
    ['hex colon', 'a:'.repeat(50_000)],
    ['slashes', '/'.repeat(100_000)],
    ['segments', '/a'.repeat(50_000)],
    ['backslashes', '\\'.repeat(100_000)],
    ['drive then spaces', 'C:\\' + ' '.repeat(100_000)],
    ['drive then segments', 'C:\\' + 'a b\\'.repeat(25_000)],
    ['spaces', ' '.repeat(100_000)],
    ['brackets', '[at]'.repeat(25_000)],
    ['scheme', 'http://' + 'a'.repeat(100_000)],
    ['schemes', 'a://'.repeat(25_000)],
    ['equals', 'password='.repeat(10_000)],
    ['dashes', 'a-'.repeat(50_000)],
    ['key dashes', 'x-'.repeat(50_000) + 'token=abc'],
    ['pem', '-----BEGIN PRIVATE KEY-----'.repeat(3_000)],
    ['bearer', 'Bearer '.repeat(14_000)],
    ['zero width', 'a\u200B'.repeat(50_000)],
  ]
  test.each(HOSTILE)('100 KB hostile input: %s', (_n, input) => {
    const t = performance.now()
    redactReport(input)
    expect(performance.now() - t).toBeLessThan(3000)
  })
})

describe('normalizeText', () => {
  test('one line-break style, no invisible characters, NFKC', () => {
    expect(normalizeText('a\r\nb\rc\u2028d\u200Be\u00AD\uFEFFf\u0000g\th')).toBe('a\nb\nc\ndefg\th')
    expect(normalizeText('ＡＢＣ１２３')).toBe('ABC123')
  })
})

describe('shared vectors', () => {
  test.each(vectors.redactPersonal)('vector: $name', ({ input, output }) => { expect(R(input)).toBe(output) })
  test.each(vectors.redactReport)('pipeline vector: $name', ({ input, output }) => { expect(redactReport(input)).toBe(output) })
})
