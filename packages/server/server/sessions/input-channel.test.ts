import { describe, expect, test } from 'bun:test'
import { createInputChannel, type InputChannelDeps } from './input-channel'
import type { InputAck } from './input-protocol'

/** A recording harness: what the channel sent, in what order, and every ack it emitted. */
function harness(over: Partial<InputChannelDeps> = {}) {
  const sent: string[] = []
  const keys: string[] = []
  const pasted: string[] = []
  const acks: InputAck[] = []
  const deps: InputChannelDeps = {
    async sendText(text) { sent.push(text); return true },
    async sendKey(key) { keys.push(key); return true },
    async sendPaste(text) { pasted.push(text); return true },
    emit(ack) { acks.push(ack) },
    ...over,
  }
  return { deps, sent, keys, pasted, acks }
}

const textMsg = (seq: number, data: string) => JSON.stringify({ seq, kind: 'text', data })
const keyMsg = (seq: number, name: string) => JSON.stringify({ seq, kind: 'key', name })
const pasteMsg = (seq: number, data: string) => JSON.stringify({ seq, kind: 'paste', data })

/** One real-timer tick. */
const tick = () => new Promise<void>(r => setTimeout(r, 1))

/**
 * Wait until `done()` holds or the deadline passes. The bound is a wall-clock deadline and never a
 * loop count: a tick can resolve in well under a millisecond, so "N ticks" says nothing about how
 * long the channel's serial sends (each with a real timer delay) were given to finish.
 */
async function waitFor(done: () => boolean, what: string, timeoutMs = 2000): Promise<void> {
  // Well under Bun's 5 s test timeout, so a miss fails here with its own message instead of a bare timeout.
  const deadline = performance.now() + timeoutMs
  while (!done()) {
    if (performance.now() >= deadline) throw new Error(`timed out after ${timeoutMs} ms waiting for ${what}`)
    await tick()
  }
}

describe('createInputChannel — ordering', () => {
  test('a burst of 40 one-char text messages is sent in exact order despite random send delays', async () => {
    const chars = 'abcdefghijklmnopqrstuvwxyz0123456789!@#$'.split('') // 40 distinct chars
    expect(chars.length).toBe(40)
    const sent: string[] = []
    const acks: InputAck[] = []
    const deps: InputChannelDeps = {
      // A random delay per send is the whole point: if the channel did not await the previous send,
      // a slow one would land after a fast follower and the order would scramble.
      async sendText(text) {
        await new Promise(r => setTimeout(r, Math.random() * 5))
        sent.push(text)
        return true
      },
      async sendKey() { return true },
      async sendPaste() { return true },
      emit(a) { acks.push(a) },
    }
    const ch = createInputChannel(deps)
    chars.forEach((c, i) => ch.submit(textMsg(i, c)))

    // Wait for all 40 acks.
    await waitFor(() => acks.length >= 40, 'acks.length >= 40')

    expect(sent).toEqual(chars)
    expect(acks.map(a => a.seq)).toEqual(chars.map((_, i) => i))
    expect(acks.every(a => a.ok)).toBe(true)
  })
})

describe('createInputChannel — confirmations', () => {
  test('every submit gets exactly one ack, mapped by seq', async () => {
    const { deps, acks } = harness()
    const ch = createInputChannel(deps)
    ch.submit(textMsg(10, 'a'))
    ch.submit(keyMsg(11, 'C-c'))
    ch.submit(textMsg(12, 'b'))
    await waitFor(() => acks.length >= 3, 'acks.length >= 3')
    expect(acks).toEqual([
      { seq: 10, ok: true },
      { seq: 11, ok: true },
      { seq: 12, ok: true },
    ])
  })

  test('a text message routes to sendText, a key message routes to sendKey', async () => {
    const { deps, sent, keys } = harness()
    const ch = createInputChannel(deps)
    ch.submit(textMsg(1, 'x'))
    ch.submit(keyMsg(2, 'C-c'))
    await waitFor(() => sent.length >= 1 && keys.length >= 1, 'sent.length >= 1 && keys.length >= 1')
    expect(sent).toEqual(['x'])
    expect(keys).toEqual(['C-c'])
  })

  test('a paste message routes to sendPaste, never to sendText', async () => {
    const { deps, sent, pasted, acks } = harness()
    const ch = createInputChannel(deps)
    ch.submit(pasteMsg(1, 'line one\nline two\nline three'))
    await waitFor(() => acks.length >= 1, 'acks.length >= 1')
    expect(pasted).toEqual(['line one\nline two\nline three'])
    expect(sent).toEqual([])
    expect(acks).toEqual([{ seq: 1, ok: true }])
  })
})

describe('createInputChannel — honest failure', () => {
  test('a backend send that returns false acks as failure, never silent success', async () => {
    const { deps, acks } = harness({ async sendText() { return false } })
    const ch = createInputChannel(deps)
    ch.submit(textMsg(1, 'a'))
    await waitFor(() => acks.length >= 1, 'acks.length >= 1')
    expect(acks).toEqual([{ seq: 1, ok: false, reason: 'send_failed' }])
  })

  test('a backend send that THROWS acks as failure and the chain keeps going', async () => {
    let calls = 0
    const acks: InputAck[] = []
    const deps: InputChannelDeps = {
      async sendText() { calls++; if (calls === 1) throw new Error('backend down'); return true },
      async sendKey() { return true },
      async sendPaste() { return true },
      emit(a) { acks.push(a) },
    }
    const ch = createInputChannel(deps)
    ch.submit(textMsg(1, 'a')) // throws
    ch.submit(textMsg(2, 'b')) // must still be processed
    await waitFor(() => acks.length >= 2, 'acks.length >= 2')
    expect(acks).toEqual([
      { seq: 1, ok: false, reason: 'send_failed' },
      { seq: 2, ok: true },
    ])
  })

  test('a malformed message is acked with its parse reason and no send happens', async () => {
    const { deps, sent, keys, acks } = harness()
    const ch = createInputChannel(deps)
    ch.submit('{not json')
    ch.submit(JSON.stringify({ seq: 4, kind: 'key', name: 'C-x' })) // outside the allowlist
    await waitFor(() => acks.length >= 2, 'acks.length >= 2')
    expect(acks).toEqual([
      { seq: null, ok: false, reason: 'bad_json' },
      { seq: 4, ok: false, reason: 'bad_key' },
    ])
    expect(sent).toEqual([])
    expect(keys).toEqual([])
  })
})
