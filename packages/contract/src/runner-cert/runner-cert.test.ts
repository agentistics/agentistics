// (1.26, RN.5) The viewer refuses the Nuvem certificate of another person, an expired one and one with a wrong signature — the same
// vectors the Cloud runs (fixtures/v1/runner-cert.json), with the isomorphic WebCrypto verifier.
import { describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import { certFingerprint, kidOf, verifyRunnerCert, type CloudKey } from './index'

const f = (await Bun.file(join(import.meta.dir, '../../fixtures/v1/runner-cert.json')).json()) as {
  cloudKey: CloudKey; otherKey: CloudKey; personId: string; machineId: string; now: string
  valid: { body: Record<string, string>; certFingerprint: string }
  cases: { name: string; cert: { body: string; sig: string }; machineId?: string; expect: string }[]
}
const check = (cert: unknown, extra: { machineId?: string; personId?: string; now?: string; pinned?: CloudKey } = {}) =>
  verifyRunnerCert(cert, { pinned: extra.pinned ?? f.cloudKey, personId: extra.personId ?? f.personId, now: new Date(extra.now ?? f.now), ...(extra.machineId && { machineId: extra.machineId }) })

describe('runner-cert (visor)', () => {
  test('every shared vector gives the expected answer', async () => {
    for (const c of f.cases) {
      const r = await check(c.cert, c.machineId ? { machineId: c.machineId } : {})
      expect([c.name, r.ok ? 'ok' : r.refuse]).toEqual([c.name, c.expect])
    }
  })

  test('the three refusals of the criterion: another person, expired, wrong signature', async () => {
    const valid = f.cases.find((c) => c.name === 'valid')!.cert
    expect(await check(valid, { personId: '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d' })).toEqual({ ok: false, refuse: 'wrong_person' })
    expect(await check(valid, { now: '2026-12-24T08:00:01.000Z' })).toEqual({ ok: false, refuse: 'expired' })
    const sig = valid.sig.slice(0, 20) + (valid.sig[20] === 'A' ? 'B' : 'A') + valid.sig.slice(21)
    expect(await check({ ...valid, sig })).toEqual({ ok: false, refuse: 'bad_signature' })
    // Pinning another person's key: the certificate names a key the viewer did not pin.
    expect(await check(valid, { pinned: f.otherKey })).toEqual({ ok: false, refuse: 'unpinned' })
    // The valid one, exactly at its end, still passes; its decoded body is what the Cloud signed.
    const ok = await check(valid, { now: '2026-12-24T08:00:00.000Z', machineId: f.machineId })
    expect(ok).toEqual({ ok: true, body: f.valid.body as never })
  })

  test('kid and fingerprint agree with the Cloud', async () => {
    expect(await kidOf(f.cloudKey.publicKey)).toBe(f.cloudKey.kid)
    expect(await certFingerprint(f.cases[0]!.cert)).toBe(f.valid.certFingerprint)
  })
})
