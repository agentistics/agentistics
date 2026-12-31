/** RODAR-SEG: the Cloud's rule for repository, branch and model, checked before anything is sent. */
import { expect, test } from 'bun:test'
import { cleanCloudFields, type CloudField } from './cloudRunner'

const none = { repo: null, branch: null, model: null }
const refused = (field: CloudField, value: string) => expect({ value, result: cleanCloudFields({ ...none, [field]: value }) }).toEqual({ value, result: { ok: false, field } })
const kept = (field: CloudField, value: string) => expect(cleanCloudFields({ ...none, [field]: value })).toEqual({ ok: true, value: { ...none, [field]: value } })

/** Zero width, bidi marks, embeddings and isolates, BOM, C0/C1, spaces (NBSP too) and blank braille. */
const UNSEEN = [0x200b, 0x200c, 0x200d, 0x200e, 0x200f, 0x202a, 0x202e, 0x2066, 0x2069, 0xfeff, 0x00, 0x09, 0x0a, 0x1f, 0x7f, 0x85, 0x9f, 0x20, 0xa0, 0x3000, 0x2800]
  .map(c => String.fromCharCode(c))

test('a branch takes accents, "/" and "-", and nothing unseen', () => {
  for (const b of ['main', 'feat/nova-tela', 'correção/ação', 'release/2026-12-31-22760']) kept('branch', b)
  for (const c of UNSEEN) refused('branch', `ma${c}in`)
  refused('branch', 'main ')
  refused('branch', '')
})

test('a repository and a model are printable ASCII with no space', () => {
  for (const f of ['repo', 'model'] as const) {
    for (const v of ['acme/app', 'xn--bcher-kva.example/acme/app', 'claude-sonnet-5']) kept(f, v)
    for (const c of [...UNSEEN, 'é', 'а' /* Cyrillic */]) refused(f, `ac${c}me/app`)
  }
  refused('repo', 'x'.repeat(513))
})

test('a non-ASCII host of a repository URL goes as punycode; a hidden character in it is refused, never dropped', () => {
  expect(cleanCloudFields({ ...none, repo: 'https://bücher.example/acme/app' })).toEqual({ ok: true, value: { ...none, repo: 'https://xn--bcher-kva.example/acme/app' } })
  expect(cleanCloudFields({ ...none, repo: 'git@bücher.example:acme/app.git' })).toEqual({ ok: true, value: { ...none, repo: 'git@xn--bcher-kva.example:acme/app.git' } })
  refused('repo', `https://büch${String.fromCharCode(0x200b)}er.example/acme/app`)
  refused('repo', 'https://bücher.example/acme/ação')
})
