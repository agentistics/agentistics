import { describe, expect, test } from 'bun:test'
import { deriveSignature, normalizeSignatureLine } from './signature'
import vectors from './__fixtures__/vectors.json'

describe('deriveSignature', () => {
  test('picks the first error-looking line, not the first line', () => {
    const r = deriveSignature('starting server\nloading config\nError: ENOENT no such file or directory, open "/home/ana/x.json"\nat main')
    expect(r).toEqual({ signature: 'error: enoent no such file or directory, open S', generic: false })
  })
  test('the same error worded with different machine detail gives the same signature', () => {
    const a = deriveSignature('TypeError: cannot read properties of undefined (reading "id") at /home/ana/app/a.ts:12:5')
    const b = deriveSignature('TypeError: cannot read properties of undefined (reading "name") at C:\\Users\\Bob\\app\\a.ts:99:1')
    expect(a.signature).toBe(b.signature)
    expect(a.generic).toBe(false)
  })
  test('route ids and numbers collapse', () => {
    const a = deriveSignature('POST /api/tasks/12345/comments failed: status 500 internal server error')
    const b = deriveSignature('POST /api/tasks/99/comments failed: status 502 internal server error')
    expect(a.signature).toBe('post /api/tasks/:id/comments failed: status N internal server error')
    expect(a.signature).toBe(b.signature)
  })
  test('uuid, hex and quoted text become markers; numbers become N', () => {
    expect(normalizeSignatureLine('Error 3f2a9c1e-1111-4222-8333-444455556666 in "foo bar" at deadbeef12 after 42ms'))
      .toBe('error H in S at H after Nms')
  })
  test('a bare Traceback header is passed over for a more specific line', () => {
    const r = deriveSignature('Traceback (most recent call last):\n  File "a.py", line 3, in <module>\nValueError: invalid literal for int()')
    expect(r.signature).toBe('valueerror: invalid literal for int()')
  })
  test('no error-looking line: generic, with the first non-empty line', () => {
    expect(deriveSignature('\n\n  I typed the command and nothing happened\nsecond')).toEqual({ signature: 'i typed the command and nothing happened', generic: true })
  })
  test('too little to tell failures apart is generic: bare "error", "status 500"', () => {
    expect(deriveSignature('error').generic).toBe(true)
    expect(deriveSignature('GET /x → 500').generic).toBe(true)
    expect(deriveSignature('status 500').generic).toBe(true)
  })
  test('empty evidence is generic with an empty signature', () => {
    expect(deriveSignature('')).toEqual({ signature: '', generic: true })
    expect(deriveSignature('   \n \r\n')).toEqual({ signature: '', generic: true })
  })
  test('cut at 120 characters, by code point', () => {
    const r = deriveSignature('Error: ' + 'palavra '.repeat(40) + '😀'.repeat(200))
    expect(Array.from(r.signature).length).toBeLessThanOrEqual(120)
  })
  test('independent of line-ending style and of unicode form', () => {
    expect(deriveSignature('x\r\nError: boom bang\r\n')).toEqual(deriveSignature('x\nError: boom bang\n'))
    expect(deriveSignature('Error: caf\u00e9 falhou ao abrir').signature).toBe(deriveSignature('Error: cafe\u0301 falhou ao abrir').signature)
  })
  test('100 KB of hostile input is fast', () => {
    for (const s of ['a'.repeat(100_000), '/'.repeat(100_000), ('a/' ).repeat(50_000), 'E'.repeat(100_000), '"'.repeat(100_000), '1.'.repeat(50_000)]) {
      const t = performance.now()
      deriveSignature('Error ' + s)
      expect(performance.now() - t).toBeLessThan(1500)
    }
  })
  test.each(vectors.signature)('vector: $name', ({ evidence, signature, generic }) => {
    expect(deriveSignature(evidence)).toEqual({ signature, generic })
  })
})

describe('the same failure, the same signature', () => {
  const sig = (s: string): string => deriveSignature(s).signature

  test('an apostrophe is not a quote', () => {
    const open = sig("Error: can't open the vault, it isn't ready")
    expect(open).toBe("error: can't open the vault, it isn't ready")
    expect(sig("Error: can't send the message, it isn't ready")).not.toBe(open)
  })
  test('a tally does not stand for the error under it', () => {
    expect(sig('0 errors found\nTypeError: boom happened here')).toBe('typeerror: boom happened here')
    expect(deriveSignature('0 errors found')).toEqual({ signature: 'N errors found', generic: true })
  })
  test.each([
    '2026-12-07T10:11:12.123Z ERROR stream closed early', '2026-12-07 10:11:12 ERROR stream closed early',
    '[10:11:12] ERROR stream closed early', 'Dec  7 10:11:12 ERROR stream closed early',
    '\u001B[31mERROR stream closed early\u001B[0m', 'ERROR stream closed early',
  ])('timestamps and colour drop out of %j', line => {
    expect(sig(line)).toBe('error stream closed early')
  })
  test('hex of letters only is an id too', () => {
    expect(sig('Error: session abcdefab gone away')).toBe(sig('Error: session 5c8a4d6d30 gone away'))
  })
  test('a path is P with or without an extension, and no personal data stays', () => {
    const a = sig('Error: ENOENT: open /home/ana/a.json')
    expect(a).toBe('error: enoent: open P')
    expect(sig('Error: ENOENT: open /Users/Ana Maria/b')).toBe(a)
    expect(sig('Error for ana@example.com login failed')).toBe('error for N login failed')
  })
})
