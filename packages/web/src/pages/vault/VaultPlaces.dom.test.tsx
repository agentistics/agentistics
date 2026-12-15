// COFRE.M3 — the places on the existing /vault page, as markup.
//  1. NO Cloud login = exactly today: the secrets tab renders byte-for-byte what the pre-M3 page rendered
//     (fixtures written from commit 452d706ae by the same helper).
//  2. With places: the place filter is first, remote rows are use only (no view/copy), roles come from the source.
//  3. The personal lock does not hide the organization list.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { renderToStaticMarkup } from 'react-dom/server'
import { installWindowStub, type WindowStub } from '../../lib/windowStub.testutil'
import { SecretsArea } from '../VaultPage'
import { LockedPlaces, OrgGroupsLink, OrgGroupsSheet, RemoteRows, type VaultPlaces } from './VaultPlaces'
import { NO_PLACES, type PlacesView, type RemoteKey, type VaultPlacesSource } from '../../lib/vaultPlaces'
import { renderSecretsNoLogin } from './secretsNoLogin.testutil'

let stub: WindowStub
beforeAll(() => { stub = installWindowStub({ innerWidth: 1280 }) })
afterAll(() => stub.restore())

const fixture = (name: string) => readFileSync(join(import.meta.dir, '__fixtures__', name), 'utf8')

describe('no Cloud login = exactly today', () => {
  for (const lang of ['en', 'pt'] as const) for (const mobile of [false, true]) for (const pending of [0, 2]) {
    test(`${lang} ${mobile ? 'mobile' : 'desktop'} pending=${pending}`, () => {
      // [data-agx-write] (V1V.8) only marks write controls for the Cloud read-only viewer; the page is otherwise byte-for-byte today's.
      expect(renderSecretsNoLogin(SecretsArea, lang, mobile, pending).replaceAll(' data-agx-write="true"', '')).toBe(fixture(`secrets-nologin-${lang}-${mobile ? 'mobile' : 'desktop'}-${pending}.html`))
    })
  }
  test('LockedPlaces renders nothing without places', () => {
    const places = { view: NO_PLACES, reload: async () => {}, source: {} as VaultPlacesSource } as VaultPlaces
    expect(renderToStaticMarkup(<LockedPlaces lang="en" isMobile={false} places={places} onFlash={() => {}} />)).toBe('')
  })
})

const key = (id: string, place: 'ws' | 'org', canChange: boolean | null = null): RemoteKey =>
  ({ id, place, name: `KEY_${id}`, ref: `vault://${place}.k${id}`, kind: 'api-key', version: 1, groupId: null, via: [], expiresAt: null, canChange })
const placesOf = (view: Partial<PlacesView>): VaultPlaces => ({
  view: { ...NO_PLACES, state: 'ready', source: 'cloud', ...view }, reload: async () => {}, source: { kind: 'cloud' } as VaultPlacesSource,
})

describe('with places', () => {
  const places = placesOf({
    keys: [key('1', 'ws', true), key('2', 'org')],
    can: { wsCreate: true, use: true, orgManage: false, orgRelease: false },
    rotate: [{ id: 'rt', keyId: '1', place: 'ws', name: 'KEY_1', ref: 'vault://ws.k1', version: 1, deleted: false, openedAt: 't', deliveredTo: [], canDismiss: false }],
  })
  const personal = { items: [], setItems: () => {}, groups: [], setGroups: () => {}, systemItems: [], gated: async () => ({ ok: false }), load: async () => {} } as any
  const render = () => renderToStaticMarkup(<SecretsArea lang="en" isMobile={false} personal={personal} pending={0} onFlash={() => {}} places={places} />)

  test('place filter, rotate notice and both remote rows appear', () => {
    const html = render()
    expect(html).toContain('data-vault-row="rotate"')
    expect(html).toContain('KEY_1')
    expect(html).toContain('KEY_2')
    expect(html).toContain('data-vault-row="remote-ws"')
    expect(html).toContain('data-vault-row="remote-org"')
  })
  test('a remote row offers no view / copy (always use only)', () => {
    const rows = renderToStaticMarkup(<RemoteRows lang="en" isMobile={false} places={places} filter={{ place: 'all', q: '', kind: 'all' }} onFlash={() => {}} />)
    for (const banned of ['Reveal', 'Copy', 'Versions', 'data-vault-copy', 'data-vault-reveal']) expect(rows).not.toContain(banned)
    expect(rows).toContain('Use only')
  })
})

describe('personal vault locked', () => {
  test('organization and workspace keys still list', () => {
    const places = placesOf({ keys: [key('9', 'org')] })
    const html = renderToStaticMarkup(<LockedPlaces lang="en" isMobile={false} places={places} onFlash={() => {}} />)
    expect(html).toContain('data-vault-locked-places')
    expect(html).toContain('KEY_9')
  })
  // r3 (13/12): ON THIS COMPUTER the Cloud login is sealed by the personal vault — locked, one line + the unlock.
  test('machine source, locked: ONE honest line and the unlock; nothing listed, no contradiction', () => {
    const places = placesOf({ source: 'machine', state: 'locked' })
    for (const [lang, line] of [['en', 'need your vault unlocked to reach Agentistics Cloud'], ['pt', 'precisam do cofre destrancado para falar com a Agentistics Cloud']] as const) {
      const html = renderToStaticMarkup(<LockedPlaces lang={lang} isMobile={false} places={places} onFlash={() => {}} onUnlock={() => {}} />)
      expect(html).toContain(line)
      expect(html).toContain('data-vault-places-unlock')
      expect(html).not.toMatch(/do not need it|não precisam dele|still available|continuam disponíveis/)
    }
  })
  test('machine source never lists on a locked page, even with a stale ready view or an unavailable one', () => {
    for (const view of [{ source: 'machine' as const, keys: [key('9', 'org')] }, { source: 'machine' as const, state: 'unavailable' as const, sentence: 'x. As suas continuam disponíveis.' }]) {
      const html = renderToStaticMarkup(<LockedPlaces lang="pt" isMobile={false} places={placesOf(view)} onFlash={() => {}} onUnlock={() => {}} />)
      expect(html).toContain('data-vault-locked-places="locked"')
      expect(html).not.toContain('KEY_9')
      expect(html).not.toContain('continuam disponíveis')
    }
  })
})

describe('organization groups', () => {
  const org = { groups: [{ id: 'g1', name: 'Payments' }], releases: [], workspaces: [{ id: 'w1', name: 'Core', people: 3 }] }
  const keys = [{ ...key('5', 'org'), groupId: 'g1' }, key('6', 'org')]
  const sheet = (can: PlacesView['can'], source: 'cloud' | 'machine' = 'cloud') =>
    renderToStaticMarkup(<OrgGroupsSheet lang="en" isMobile={false} places={placesOf({ keys, org, can, source })} onClose={() => {}} onFlash={() => {}} />)
  const btn = (html: string, attr: string) => html.match(new RegExp('<button[^>]*' + attr + '[^>]*>'))?.[0] ?? ''

  test('an Owner gets create, rename, release and delete enabled, and the key count', () => {
    const html = sheet({ wsCreate: true, use: true, orgManage: true, orgRelease: true })
    expect(html).toContain('Payments')
    expect(html).toContain('1 key(s)')
    for (const a of ['data-vault-org-group-rename', 'data-vault-org-group-release', 'data-vault-org-group-delete']) expect(btn(html, a)).not.toContain('disabled')
  })
  test('an org Admin sees the groups, every write disabled with the Owners-only reason', () => {
    const html = sheet({ wsCreate: true, use: true, orgManage: false, orgRelease: false })
    expect(html).toContain('Payments')
    for (const a of ['data-vault-org-group-create', 'data-vault-org-group-rename', 'data-vault-org-group-release', 'data-vault-org-group-delete']) {
      expect(btn(html, a)).toContain('disabled')
      expect(btn(html, a)).toContain('Only the organization’s Owners do this')
    }
  })
  test('manage without release: rename/delete on, release off', () => {
    const html = sheet({ wsCreate: true, use: true, orgManage: true, orgRelease: false })
    expect(btn(html, 'data-vault-org-group-rename')).not.toContain('disabled')
    expect(btn(html, 'data-vault-org-group-release')).toContain('disabled')
  })
  test('an unanswered role offers nothing (no client-side guess)', () => {
    const html = sheet({ wsCreate: null, use: null, orgManage: null, orgRelease: null })
    for (const a of ['data-vault-org-group-create', 'data-vault-org-group-rename', 'data-vault-org-group-release', 'data-vault-org-group-delete']) expect(btn(html, a)).toContain('disabled')
  })
  test('the link is absent without places and present in the list foot with them', () => {
    expect(renderToStaticMarkup(<OrgGroupsLink lang="en" isMobile={false} places={{ view: NO_PLACES, reload: async () => {}, source: {} as VaultPlacesSource }} onFlash={() => {}} />)).toBe('')
    const personal = { items: [], setItems: () => {}, groups: [], setGroups: () => {}, systemItems: [], gated: async () => ({ ok: false }), load: async () => {} } as any
    const html = renderToStaticMarkup(<SecretsArea lang="pt" isMobile={false} personal={personal} pending={0} onFlash={() => {}} places={placesOf({ keys, org })} />)
    expect(html).toContain('data-vault-org-groups-link')
    expect(html).toContain('Grupos da organização')
  })
})
