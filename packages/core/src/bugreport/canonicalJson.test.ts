import { describe, expect, test } from 'bun:test'
import { canonicalJson, CanonicalJsonError, utf8Length } from './canonicalJson'
import vectors from './__fixtures__/vectors.json'

describe('canonicalJson', () => {
  test('sorts keys recursively and writes no whitespace', () => {
    expect(canonicalJson({ b: 1, a: { d: [3, { z: 1, y: 2 }], c: 'x' } })).toBe('{"a":{"c":"x","d":[3,{"y":2,"z":1}]},"b":1}')
  })
  test('sorts by UTF-16 code unit, not by locale', () => {
    expect(canonicalJson({ é: 1, z: 2, Z: 3, '10': 4, '2': 5 })).toBe('{"10":4,"2":5,"Z":3,"z":2,"é":1}')
    // U+1F600 is two code units starting 0xD83D: it sorts BEFORE U+FF21 (one unit, 0xFF21)
    expect(canonicalJson({ '\uFF21': 1, '😀': 2 })).toBe('{"😀":2,"Ａ":1}')
  })
  test('numbers: shortest ES form, -0 is 0, exponent forms', () => {
    expect(canonicalJson([1, 1.5, -0, 1e21, 1e-7, 0.1 + 0.2, 100, 1e2])).toBe('[1,1.5,0,1e+21,1e-7,0.30000000000000004,100,100]')
  })
  test('refuses non-finite numbers, bigint, functions, symbols', () => {
    for (const v of [NaN, Infinity, -Infinity, 1n, () => 1, Symbol('x')]) expect(() => canonicalJson(v)).toThrow(CanonicalJsonError)
    expect(() => canonicalJson(undefined)).toThrow(CanonicalJsonError)
  })
  test('undefined members vanish, undefined array items become null', () => {
    expect(canonicalJson({ a: undefined, b: [undefined, 1] })).toBe('{"b":[null,1]}')
  })
  test('refuses a cycle', () => {
    const a: Record<string, unknown> = {}
    a.self = a
    expect(() => canonicalJson(a)).toThrow(CanonicalJsonError)
  })
  test('strings are escaped like JSON.stringify (quotes, controls, line separators kept literal)', () => {
    expect(canonicalJson('a"b\\c\n\u0001\u2028')).toBe(JSON.stringify('a"b\\c\n\u0001\u2028'))
  })
  test('round trip: parse(canonical(x)) deep-equals x, and canonical is a fixed point', () => {
    const x = { n: [1, 2.5, null, true], s: 'é\n"', o: { k: { z: 1, a: 2 } }, e: [] as unknown[], f: {} }
    const c = canonicalJson(x)
    expect(JSON.parse(c)).toEqual(x)
    expect(canonicalJson(JSON.parse(c))).toBe(c)
  })
  test('toJSON is honoured (Date)', () => {
    expect(canonicalJson({ d: new Date(0) })).toBe('{"d":"1970-01-01T00:00:00.000Z"}')
  })
  test('utf8Length counts bytes', () => {
    expect(utf8Length('aé😀')).toBe(1 + 2 + 4)
  })
  test.each(vectors.canonicalJson)('vector: $name', ({ input, output }) => {
    expect(canonicalJson(input)).toBe(output)
  })
})
