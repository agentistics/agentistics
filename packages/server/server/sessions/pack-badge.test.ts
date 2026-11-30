import { afterEach, expect, test } from 'bun:test'
import { packBadgeOf, setPackActiveReader } from './pack-badge'

afterEach(() => setPackActiveReader(null))

test('no engine reader: no badge, never a guess', () => {
  expect(packBadgeOf('m1')).toBeUndefined()
})

test('a row running a pack gets its public id/title only; the conversation id also finds it', () => {
  setPackActiveReader(() => ({ m1: [{ packId: 'site-builder', title: 'Sites 3D', by: 'user', stage: 'B', index: 2, of: 5, done: false, text: 'SKILL BODY' }], c9: [{ packId: 'video-local', title: 'Vídeo', done: true }] }))
  expect(packBadgeOf('m1')).toEqual([{ packId: 'site-builder', title: 'Sites 3D', done: false }])
  expect(packBadgeOf('other', 'c9', Date.now() + 5000)).toEqual([{ packId: 'video-local', title: 'Vídeo', done: true }])
  expect(JSON.stringify(packBadgeOf('m1', undefined, Date.now() + 10000))).not.toContain('SKILL')
})

test('a broken engine or junk entries: no badge', () => {
  setPackActiveReader(() => { throw new Error('x') })
  expect(packBadgeOf('m1')).toBeUndefined()
  setPackActiveReader(() => ({ m1: [{ packId: 'Bad Id' }, null] as never }))
  expect(packBadgeOf('m1')).toBeUndefined()
})
