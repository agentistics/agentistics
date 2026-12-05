import { describe, expect, test } from 'bun:test'
import { composeVoiceBundle, moveItem, parseVoiceBundle, sortDrafts } from './voiceBlocks'
import { composeVoiceMessage } from './voiceMessage'
import { IDLE, reduce } from './voiceRecorder'

const A = '/home/me/.agentistics/attachments/voz-1.weba'
const B = '/home/me/.agentistics/attachments/voz-2.weba'
const IMG = '/home/me/.agentistics/attachments/print.png'

describe('"+" is its own effect, apart from Send', () => {
  const rec = reduce(IDLE, { type: 'key', at: 0 }).state
  test('add stops into the draft, send delivers', () => {
    expect(reduce(rec, { type: 'add', at: 5000 }).effect).toBe('add')
    expect(reduce(rec, { type: 'send', at: 5000 }).effect).toBe('send')
    expect(reduce(rec, { type: 'add', at: 5000 }).state.phase).toBe('idle')
  })
  test('too short is dropped, idle ignores it', () => {
    expect(reduce(rec, { type: 'add', at: 200 }).effect).toBe('too-short')
    expect(reduce(IDLE, { type: 'add', at: 5000 }).effect).toBe('none')
  })
})

describe('the wire form of a message with several audios', () => {
  test('one audio alone is byte-identical to the old voice message', () => {
    expect(composeVoiceBundle([{ path: A, durationMs: 7000, transcript: 'oi' }], [], '')).toBe(composeVoiceMessage(A, 7000, 'oi'))
  })
  test('keeps the order of the audios, then the other files, then the typed text', () => {
    const raw = composeVoiceBundle([
      { path: B, durationMs: 9000, transcript: 'segundo' },
      { path: A, durationMs: 3000, transcript: null, missing: 'no-speech' },
    ], [IMG], 'Segue tudo junto.\n\nOutro parágrafo.')
    const v = parseVoiceBundle(raw)!
    expect(v.clips.map(c => [c.audioPath, c.durationSec, c.transcript, c.missing])).toEqual([
      [B, 9, 'segundo', null], [A, 3, null, 'no-speech'],
    ])
    expect(v.others).toEqual([IMG])
    expect(v.text).toBe('Segue tudo junto.\n\nOutro parágrafo.')
  })
  test('typed quotes after one audio stay out of its transcription', () => {
    const v = parseVoiceBundle(composeVoiceBundle([{ path: A, durationMs: 1000, transcript: 'x' }], [], '> citado\n\nresposta'))!
    expect(v.clips[0]!.transcript).toBe('x')
    expect(v.text).toBe('> citado\n\nresposta')
  })
  test('not a voice message: no mark, or a mark with no audio attached', () => {
    expect(parseVoiceBundle(`${A}\n\nolha`)).toBeNull()
    expect(parseVoiceBundle('[voice message · 0:07 · transcribed, may contain mishearings]\noi')).toBeNull()
    expect(parseVoiceBundle(`${IMG}\n\n[voice message · 0:07 · no transcription available]`)).toBeNull()
  })
})

describe('the order of the draft blocks', () => {
  test('moves a block up or down and never off the ends', () => {
    expect(moveItem(['a', 'b', 'c'], 'c', 0)).toEqual(['c', 'a', 'b'])
    expect(moveItem(['a', 'b', 'c'], 'a', 1)).toEqual(['b', 'a', 'c'])
    expect(moveItem(['a', 'b', 'c'], 'a', -1)).toEqual(['a', 'b', 'c'])
    expect(moveItem(['a', 'b', 'c'], 'c', 9)).toEqual(['a', 'b', 'c'])
  })
  test('a chosen order wins; a recording made after it goes last', () => {
    const d = (id: string, startedAt: number, order?: number) => ({ id, startedAt, ...(order === undefined ? {} : { order }) })
    expect(sortDrafts([d('a', 100, 1), d('b', 200, 0), d('c', 300)]).map(x => x.id)).toEqual(['b', 'a', 'c'])
  })
})
