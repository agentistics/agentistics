// A reply bigger than the kernel buffer (a proxied Cloud answer) must arrive whole: Bun's `write` takes
// only what fits, and the rest goes out on `drain`.
import { expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { flushThenEnd, writeThenEnd } from './socket'

test('a large frame arrives whole over a unix socket', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sock-'))
  const path = join(dir, 's.sock')
  const big = new Uint8Array(12 * 1024 * 1024).map((_, i) => i % 251)
  type Data = { pending?: Uint8Array }
  const server = Bun.listen<Data>({
    unix: path,
    socket: {
      open(s) { s.data = {} },
      data(s) { writeThenEnd(s, big) },
      drain(s) { flushThenEnd(s) },
    },
  })
  const got: Uint8Array[] = []
  await new Promise<void>((resolve) => {
    void Bun.connect({ unix: path, socket: { open(s) { s.write('x') }, data(_s, c) { got.push(new Uint8Array(c)) }, close() { resolve() } } })
  })
  server.stop()
  await rm(dir, { recursive: true, force: true })
  const all = Buffer.concat(got)
  expect(all.length).toBe(big.length)
  expect(all.equals(Buffer.from(big))).toBe(true)
}, 20_000)
