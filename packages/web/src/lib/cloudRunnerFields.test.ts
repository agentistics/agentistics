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

test('a model is printable ASCII with no space', () => {
  for (const v of ['acme/app', 'claude-sonnet-5']) kept('model', v)
  for (const c of [...UNSEEN, 'é', 'а' /* Cyrillic */]) refused('model', `ac${c}me/app`)
})

test('a repository is owner/name and nothing else', () => {
  for (const v of ['acme/app', 'Acme-1/my.app_2', 'acme/.github']) kept('repo', v)
  for (const c of [...UNSEEN, 'é', 'а' /* Cyrillic */]) refused('repo', `acme/a${c}pp`)
  for (const v of ['acme', 'github.com/acme/app', 'https://github.com/acme/app', 'git@github.com:acme/app.git', 'acme/app.git', 'acme/app.Git', 'acme/..', '-acme/app', 'acme-/app', `${'a'.repeat(40)}/app`, `acme/${'n'.repeat(101)}`]) refused('repo', v)
})
