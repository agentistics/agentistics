import { describe, expect, test } from 'bun:test';
import { msiConfigOverride, msiVersion } from './msi-version';

const key = (v: string) => msiVersion(v).split('.').map(Number) as [number, number, number];
const cmp = (a: number[], b: number[]) => a[0]! - b[0]! || a[1]! - b[1]! || a[2]! - b[2]!;

describe('msiVersion', () => {
  test('maps 2.262.2', () => {
    expect(msiVersion('2.262.2')).toBe('102.1.1538');
    expect(msiVersion('v2.262.2')).toBe('102.1.1538');
  });

  test('is strictly monotonic and within MSI limits', () => {
    const seq = ['2.255.9', '2.256.0', '2.256.1', '2.262.2', '2.300.0', '2.511.255', '3.0.0'];
    for (let i = 1; i < seq.length; i++) {
      expect(cmp(key(seq[i]!), key(seq[i - 1]!))).toBeGreaterThan(0);
    }
    for (const v of seq) {
      const [a, b, c] = key(v);
      expect(a).toBeLessThanOrEqual(255);
      expect(b).toBeLessThanOrEqual(255);
      expect(c).toBeLessThanOrEqual(65535);
    }
  });

  test('is above every legacy MSI shipped as 2.x.y (x <= 255)', () => {
    expect(cmp(key('2.256.0'), [2, 255, 65535])).toBeGreaterThan(0);
  });

  test('refuses what cannot fit', () => {
    expect(() => msiVersion('2.1.256')).toThrow();
    expect(() => msiVersion('156.0.0')).toThrow();
    expect(() => msiVersion('nope')).toThrow();
  });

  test('config override carries only the wix version', () => {
    expect(JSON.parse(msiConfigOverride('2.262.2'))).toEqual({ bundle: { windows: { wix: { version: '102.1.1538' } } } });
  });
});
