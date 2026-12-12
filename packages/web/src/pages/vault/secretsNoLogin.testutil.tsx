// COFRE.M3 test helper: render the secrets tab with NO Cloud login, from a fixed personal vault, to static markup.
// The same helper rendered the pre-M3 `SecretsArea` (commit 452d706ae) into `__fixtures__/`; the DOM test holds
// today's markup to those bytes, so "no Cloud login = exactly today" is a comparison, not a claim.
import { renderToStaticMarkup } from 'react-dom/server'
import type { ComponentType } from 'react'
import type { PersonalMeta } from '../../lib/vaultPersonal'
import type { VaultItem } from '../../lib/vaultApi'

const meta = (id: string, name: string, kind: PersonalMeta['kind'], extra: Partial<PersonalMeta> = {}): PersonalMeta => ({
  id, kind, name, groupId: null, tags: [], notes: '', url: '', fields: ['value'], createdAt: '2026-12-01T10:00:00.000Z',
  updatedAt: '2026-12-01T10:00:00.000Z', version: 1, deletedAt: null, ...extra,
})

export const NO_LOGIN_ITEMS: PersonalMeta[] = [
  meta('p1', 'OpenAI', 'api-key', { useOnly: true }),
  meta('p2', 'Banco', 'login', { fields: ['login', 'password'], groupId: 'g1' }),
  meta('p3', 'DB_URL', 'env'),
]
const system: VaultItem[] = [{ kind: 'github-backup', file: '/home/x/vault/gh.sealed', state: 'sealed' } as unknown as VaultItem]

export function renderSecretsNoLogin(SecretsArea: ComponentType<any>, lang: 'en' | 'pt', isMobile: boolean, pending = 0): string {
  const personal = {
    items: NO_LOGIN_ITEMS, setItems: () => {}, groups: [{ id: 'g1', name: 'Bancos', version: 1, createdAt: '', updatedAt: '' }], setGroups: () => {},
    systemItems: system, gated: async () => ({ ok: false }), load: async () => {},
  }
  return renderToStaticMarkup(<SecretsArea lang={lang} isMobile={isMobile} personal={personal} pending={pending} onFlash={() => {}} />)
}
