/** CLOUD.COFRE §4 (motor M.1): reserved prefixes, the personal `me.` form and the variable rule. Pure. */
import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { envNameFor } from './scrub'
import { isReservedName, parseVaultNames, personalRefs, refKey, remoteEnvName, remoteEnvOf, reservedPlaceOf } from './refs'

describe('reserved prefixes', () => {
  test('checked on the NORMALISED key, not the text', () => {
    for (const n of ['org.stripe', 'ORG.Stripe', 'ws.db', 'Ws.DB', 'me.x', 'ME.x', 'Org.Banco Itaú']) expect(isReservedName(n)).toBe(true)
    // `org-x`, `org x`, `organization`, `orgx`, a bare `org` are ordinary personal names.
    for (const n of ['org-x', 'Org x', 'organization.key', 'orgx', 'org', 'stripe.org.prod', 'wsx.db', 'me', 'meta.key']) expect(isReservedName(n)).toBe(false)
    expect(reservedPlaceOf('org.x')).toBe('org')
    expect(reservedPlaceOf('ws.x')).toBe('ws')
    expect(reservedPlaceOf('me.x')).toBe('me')
    expect(reservedPlaceOf('x')).toBeNull()
  })
  test('refKey is unchanged for every name that worked before', () => {
    expect(refKey('Banco Itaú')).toBe('banco-itau')
    expect(refKey('OpenAI')).toBe('openai')
    expect(refKey('stripe.prod')).toBe('stripe.prod')
    expect(refKey('!!!')).toBe('secret')
  })
})

describe('personal references', () => {
  test('an ordinary key keeps its short form and gains the explicit `me.` alias', () => {
    expect(personalRefs('openai')).toEqual({ ref: 'vault://openai', alias: 'vault://me.openai' })
  })
  test('a key that is itself reserved (from before M.1) is only `vault://me.<key>` — `vault://org.x` stays the org', () => {
    expect(personalRefs('org.x')).toEqual({ ref: 'vault://me.org.x', alias: null })
    expect(personalRefs('me.x')).toEqual({ ref: 'vault://me.me.x', alias: null })
  })
})

describe('the variable rule', () => {
  test('remote: the place, a DOUBLE underscore, the rest normalised', () => {
    expect(remoteEnvName('org', 'stripe-prod')).toBe('VAULT_ORG__STRIPE_PROD')
    expect(remoteEnvName('ws', 'db')).toBe('VAULT_WS__DB')
    expect(remoteEnvName('org', 'a..b__c')).toBe('VAULT_ORG__A_B_C')
  })
  test('a personal variable never holds `__`, a remote one always does — the two can never meet', () => {
    const keys = ['org-x', 'org.x', 'org__x', 'ws-db', 'x', 'a_b', '_x_', 'stripe.prod', 'me.org.x', 'org.-.x', '__']
    for (const k of keys) {
      for (const f of [null, 'login', 'password']) expect(envNameFor(k, f)).not.toContain('__')
      expect(remoteEnvName('org', k)).toContain('__')
      expect(remoteEnvName('ws', k)).toContain('__')
    }
    // The collision the plan names: personal `org-x` and the org's `org.x`.
    expect(envNameFor('org-x', null)).toBe('VAULT_ORG_X')
    expect(remoteEnvOf({ place: 'org', ref: 'vault://org.x' })).toBe('VAULT_ORG__X')
  })
  test('matches the Cloud contract fixture (1.18.0) for every key it lists', () => {
    const fixture = JSON.parse(readFileSync(join(import.meta.dir, '__fixtures__', 'vault-names-1.18.0.json'), 'utf8')) as { response: { keys: { id: string; envKey: string }[] } }
    const parsed = parseVaultNames(fixture.response)
    expect(parsed.map(k => k.id)).toEqual(fixture.response.keys.map(k => k.id))
    for (const k of parsed) expect(remoteEnvOf(k)).toBe(fixture.response.keys.find(x => x.id === k.id)!.envKey)
  })
})

describe('parseVaultNames', () => {
  test('drops what is not the contract, never repairs it', () => {
    const ok = { id: 'vk_a', place: 'org', name: 'A', ref: 'vault://org.a', envKey: 'VAULT_ORG__A', kind: 'api-key' }
    const out = parseVaultNames({ keys: [
      ok,
      { ...ok }, // repeated id: first wins
      { ...ok, id: 'vk_b', place: 'ws' }, // ref names another place than `place`
      { ...ok, id: 'bad id' },
      { ...ok, id: 'vk_c', ref: 'vault://a' }, // a short (personal) ref
      { ...ok, id: 'vk_d', ref: 'vault://org.A' }, // not normalised
      { ...ok, id: 'vk_e', place: 'me', ref: 'vault://me.e' },
      null, 'x', 3,
      { id: 'vk_f', place: 'ws', ref: 'vault://ws.f' }, // no name: the key is shown
    ] })
    expect(out).toEqual([
      { id: 'vk_a', place: 'org', name: 'A', ref: 'vault://org.a', kind: 'api-key' },
      { id: 'vk_f', place: 'ws', name: 'f', ref: 'vault://ws.f', kind: 'env' },
    ])
    for (const junk of [null, undefined, 'x', [], {}, { keys: 'no' }]) expect(parseVaultNames(junk)).toEqual([])
  })
  test('never carries a value field through, even if the Cloud sent one', () => {
    const out = parseVaultNames({ keys: [{ id: 'vk_a', place: 'org', name: 'A', ref: 'vault://org.a', kind: 'env', value: 'MARKER-should-not-pass', sealed: 'x' }] })
    expect(JSON.stringify(out)).not.toContain('MARKER')
    expect(JSON.stringify(out)).not.toContain('sealed')
  })
})
