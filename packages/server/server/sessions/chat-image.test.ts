import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import * as fs from 'node:fs/promises'
import { appendFile, link, lstat, mkdtemp, mkdir, rename, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { attachChatImage, deniedImagePath, MAX_CHAT_IMAGE_BYTES, resetDarwinSelfTest, sniffImage, type ChatImageDeps } from './chat-image'

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])
const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46])
const GIF = Uint8Array.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 1, 0])
const WEBP = Uint8Array.from([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50])

let root = ''
let home = ''
let dataDir = ''
let stored: { name: string; bytes: Uint8Array; session: string }[] = []

const SCRATCH = { makeDir: (p: string) => fs.mkdtemp(p), makeSub: (p: string, o: { recursive: boolean }) => fs.mkdir(p, o), makeLink: (t: string, p: string) => fs.symlink(t, p), dispose: (p: string, o: { recursive: boolean; force: boolean }) => fs.rm(p, o) }
function deps(over: Partial<ChatImageDeps['fs']> = {}, extra: string[] = [], platform?: string): ChatImageDeps {
  return {
    platform,
    fs: { realpath: fs.realpath, stat: fs.stat, openReadOnly: fs.open, constants: fs.constants, scratch: SCRATCH, tmpdir, ...over } as ChatImageDeps['fs'], home, dataDir, extraDirs: extra,
    store: async (_lang, file, session = '') => {
      stored.push({ name: file.name, bytes: file.bytes, session })
      return { ok: true, path: join(dataDir, 'attachments', `ab12-${file.name}`), name: file.name }
    },
  }
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'chat-image-'))
  home = join(root, 'home')
  dataDir = join(home, '.agentistics')
  await mkdir(join(home, '.ssh'), { recursive: true })
  await mkdir(join(home, '.aws'), { recursive: true })
  await mkdir(join(dataDir, 'attachments'), { recursive: true }).catch(() => {})
  await mkdir(join(dataDir, 'attachments'), { recursive: true })
  await mkdir(join(root, 'work'), { recursive: true })
})
afterAll(async () => { await rm(root, { recursive: true, force: true }) })

describe('sniffImage', () => {
  test('recognises the four types by signature', () => {
    expect(sniffImage(PNG)).toBe('png')
    expect(sniffImage(JPEG)).toBe('jpeg')
    expect(sniffImage(GIF)).toBe('gif')
    expect(sniffImage(WEBP)).toBe('webp')
  })
  test('text, svg and truncated headers are not images', () => {
    expect(sniffImage(new TextEncoder().encode('hello world, not an image'))).toBeNull()
    expect(sniffImage(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBeNull()
    expect(sniffImage(PNG.subarray(0, 4))).toBeNull()
    expect(sniffImage(Uint8Array.from([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x41, 0x56, 0x45]))).toBeNull()
  })
})

describe('deniedImagePath', () => {
  const o = () => ({ home: '/home/u', dataDir: '/home/u/.agentistics' })
  test('protected places are denied', () => {
    for (const p of ['/home/u/.agentistics/x.png', '/home/u/.agentistics/vault/a.png', '/home/u/.ssh/a.png', '/home/u/.gnupg/a.png',
      '/home/u/.codex/a.png', '/home/u/.claude/a.png', '/home/u/.aws/a.png', '/home/u/.config/gcloud/a.png']) {
      expect(deniedImagePath(p, o())).toBe(true)
    }
  })
  test('an ordinary folder is allowed, and a sibling with the same prefix is not confused', () => {
    expect(deniedImagePath('/home/u/pics/a.png', o())).toBe(false)
    expect(deniedImagePath('/home/u/.sshfake/a.png', o())).toBe(false)
  })
})

describe('deniedImagePath — case-insensitive platforms (R1)', () => {
  const base = { home: '/Users/u', dataDir: '/Users/u/.agentistics' }
  const mac = { ...base, platform: 'darwin' }
  test('darwin: the same folders in another letter case are denied', () => {
    for (const p of ['/Users/u/.AWS/credentials', '/Users/u/.Agentistics/attachments/x.png', '/Users/u/.SSH/id_rsa', '/Users/u/.Claude/a.png',
      '/Users/u/.Agentistics/VAULT/a.png', '/Users/u/.CONFIG/GCloud/a.png', '/Users/u/Pics/ID_RSA', '/Users/u/Pics/Server.PEM']) {
      expect(deniedImagePath(p, mac)).toBe(true)
    }
  })
  test('darwin: extraDirs are folded too', () => {
    expect(deniedImagePath('/Mnt/Moved/Claude/a.png', { ...mac, extraDirs: ['/mnt/moved/claude'] })).toBe(true)
  })
  test('darwin: an ordinary image with capitals in its name or folder is still allowed', () => {
    for (const p of ['/Users/u/Pictures/Holiday Photo.PNG', '/Users/u/My Pics/IMG_0001.JPG', '/Users/u/.sshfake/A.png', '/Users/u/.AWSome/a.png']) {
      expect(deniedImagePath(p, mac)).toBe(false)
    }
  })
  test('darwin: NFC and NFD spellings of the same accented name compare equal on every side (N1)', () => {
    const nfc = '/Users/joão'.normalize('NFC')
    const nfd = '/Users/joão'.normalize('NFD')
    expect(nfc).not.toBe(nfd)
    // home NFC, path NFD
    expect(deniedImagePath(`${nfd}/.aws/x.png`, { home: nfc, dataDir: `${nfc}/.agentistics`, platform: 'darwin' })).toBe(true)
    // home NFD, path NFC
    expect(deniedImagePath(`${nfc}/.aws/x.png`, { home: nfd, dataDir: `${nfd}/.agentistics`, platform: 'darwin' })).toBe(true)
    // dataDir NFC, path inside it NFD
    expect(deniedImagePath(`${nfd}/.agentistics/attachments/o.png`, { home: '', dataDir: `${nfc}/.agentistics`, platform: 'darwin' })).toBe(true)
    // extraDirs NFC, path NFD
    expect(deniedImagePath(`${nfd}/moved/a.png`, { home: '', dataDir: '', extraDirs: [`${nfc}/moved`], platform: 'darwin' })).toBe(true)
    // a normal accented photo outside every forbidden place stays allowed
    expect(deniedImagePath('/Users/u/Pictures/Férias.PNG', { ...base, platform: 'darwin' })).toBe(false)
    expect(deniedImagePath('/Users/u/Pictures/Férias.PNG'.normalize('NFD'), { ...base, platform: 'darwin' })).toBe(false)
  })
  test('linux stays exact for accents: an NFD path is not the NFC home', () => {
    const nfc = '/home/joão'.normalize('NFC')
    const nfd = '/home/joão'.normalize('NFD')
    expect(deniedImagePath(`${nfd}/.aws/x.png`, { home: nfc, dataDir: `${nfc}/.agentistics`, platform: 'linux' })).toBe(false)
  })
  test('win32 folds the same way', () => {
    expect(deniedImagePath('C:\\x', { home: '', dataDir: '', platform: 'win32' })).toBe(false)
    expect(deniedImagePath('/Users/u/.AWS/a.png', { ...base, platform: 'win32' })).toBe(true)
  })
  test('linux stays case-sensitive: ~/.AWS is a different folder from ~/.aws', () => {
    expect(deniedImagePath('/Users/u/.AWS/a.png', { ...base, platform: 'linux' })).toBe(false)
    expect(deniedImagePath('/Users/u/.aws/a.png', { ...base, platform: 'linux' })).toBe(true)
  })
  test('end to end on darwin: a real file under a differently-cased protected folder name is refused', async () => {
    resetDarwinSelfTest()
    stored = []
    await writeFile(join(home, '.aws', 'case.png'), PNG)
    // a realpath that keeps the CASE THE CALLER TYPED (a case-insensitive volume): ".AWS" resolves to the folder as typed
    const typed = join(home, '.AWS', 'case.png')
    const r = await attachChatImage('s1', { path: typed }, deps({ realpath: (async (x: string) => x) as any, stat: (async () => ({ dev: 1, ino: 1, isFile: () => true })) as any, openReadOnly: honouringOpen as any }, [], 'darwin'))
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.status).toBe(403)
    expect(stored).toHaveLength(0)
  })
})

describe('attachChatImage', () => {
  test('a valid png and jpeg are stored once and answered as Markdown', async () => {
    stored = []
    await writeFile(join(root, 'work', 'a.png'), PNG)
    await writeFile(join(root, 'work', 'b.jpg'), JPEG)
    const a = await attachChatImage('sess1', { path: join(root, 'work', 'a.png'), alt: 'shot [1]' }, deps())
    expect(a.ok).toBe(true)
    if (a.ok) {
      expect(a.markdown).toBe(`![shot 1](${a.path})`)
      expect(a.path).toContain('attachments')
    }
    const b = await attachChatImage('sess1', { path: join(root, 'work', 'b.jpg') }, deps())
    expect(b.ok).toBe(true)
    expect(stored.map(s => s.name)).toEqual(['a.png', 'b.jpg'])
    expect(stored.every(s => s.session === 'sess1')).toBe(true)
  })
  test('the stored extension follows the bytes, not the name', async () => {
    stored = []
    await writeFile(join(root, 'work', 'real-png.txt'), PNG)
    const r = await attachChatImage('s', { path: join(root, 'work', 'real-png.txt') }, deps())
    expect(r.ok).toBe(true)
    expect(stored[0]!.name).toBe('real-png.png')
  })
  test('a text file renamed .png is refused', async () => {
    stored = []
    await writeFile(join(root, 'work', 'fake.png'), 'just some text, definitely not an image')
    const r = await attachChatImage('s', { path: join(root, 'work', 'fake.png') }, deps())
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.message).toContain('not a png')
    expect(stored).toHaveLength(0)
  })
  test('a symlink into the data dir is refused', async () => {
    stored = []
    await writeFile(join(dataDir, 'secret.png'), PNG)
    await symlink(join(dataDir, 'secret.png'), join(root, 'work', 'link.png'))
    const r = await attachChatImage('s', { path: join(root, 'work', 'link.png') }, deps())
    expect(r.ok).toBe(false)
    if (!r.ok) { expect(r.status).toBe(403); expect(r.message).toContain('protected') }
    expect(stored).toHaveLength(0)
  })
  test('an image under ~/.ssh is refused', async () => {
    await writeFile(join(home, '.ssh', 'pic.png'), PNG)
    const r = await attachChatImage('s', { path: join(home, '.ssh', 'pic.png') }, deps())
    expect(r.ok).toBe(false)
  })
  test('over the cap is refused', async () => {
    stored = []
    const big = new Uint8Array(MAX_CHAT_IMAGE_BYTES + 1)
    big.set(PNG)
    await writeFile(join(root, 'work', 'big.png'), big)
    const r = await attachChatImage('s', { path: join(root, 'work', 'big.png') }, deps())
    expect(r.ok).toBe(false)
    if (!r.ok) { expect(r.status).toBe(413); expect(r.message).toContain('8 MB') }
    expect(stored).toHaveLength(0)
  })
  test('another session\'s chat, an unverified caller, a missing or relative path are refused', async () => {
    await writeFile(join(root, 'work', 'ok.png'), PNG)
    const p = join(root, 'work', 'ok.png')
    const other = await attachChatImage('mine', { path: p, sessionId: 'theirs' }, deps())
    expect(other.ok).toBe(false)
    if (!other.ok) expect(other.status).toBe(403)
    const anon = await attachChatImage(null, { path: p }, deps())
    expect(anon.ok).toBe(false)
    if (!anon.ok) expect(anon.status).toBe(403)
    expect((await attachChatImage('s', { path: join(root, 'work', 'nope.png') }, deps())).ok).toBe(false)
    expect((await attachChatImage('s', { path: 'a.png' }, deps())).ok).toBe(false)
    expect((await attachChatImage('s', {}, deps())).ok).toBe(false)
    expect((await attachChatImage('mine', { path: p, sessionId: 'mine' }, deps())).ok).toBe(true)
  })
})

describe('sniffImage — every byte of the signature counts (M1, M3)', () => {
  test('a PNG with any of its 8 signature bytes wrong is not a PNG', () => {
    const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
    for (let i = 0; i < sig.length; i++) {
      const b = Uint8Array.from([...sig, 0, 0, 0, 0]); b[i] = 0x00
      expect(sniffImage(b)).toBeNull()
    }
    expect(sniffImage(Uint8Array.from([0x89, 0, 0, 0, 0, 0, 0, 0, 0, 0]))).toBeNull()
    expect(sniffImage(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a]))).toBeNull()
  })
  test('GIF needs 87a or 89a', () => {
    const g = (v: string) => Uint8Array.from([0x47, 0x49, 0x46, ...new TextEncoder().encode(v), 0, 0])
    expect(sniffImage(g('87a'))).toBe('gif')
    expect(sniffImage(g('89a'))).toBe('gif')
    for (const bad of ['88a', '86a', '90a', '89b', '87b', 'x9a', '8xa', '89x']) expect(sniffImage(g(bad))).toBeNull()
  })
})

describe('deniedImagePath — the guards are each load-bearing (M8, M10)', () => {
  test('extraDirs (a moved CLAUDE_DIR) are denied', () => {
    const o = { home: '/home/u', dataDir: '/home/u/.agentistics', extraDirs: ['/mnt/moved/claude'] }
    expect(deniedImagePath('/mnt/moved/claude/a.png', o)).toBe(true)
    expect(deniedImagePath('/mnt/moved/claude', o)).toBe(true)
    expect(deniedImagePath('/mnt/moved/claude-other/a.png', o)).toBe(false)
    expect(deniedImagePath('/mnt/moved/claude/a.png', { ...o, extraDirs: [] })).toBe(false)
  })
  test('key and credential names are denied wherever they are', () => {
    const o = { home: '/home/u', dataDir: '/home/u/.agentistics' }
    for (const p of ['/srv/x/server.pem', '/srv/x/a.key', '/srv/x/id_rsa', '/srv/x/id_ed25519', '/srv/x/.env', '/srv/x/.env.local',
      '/srv/x/.npmrc', '/srv/x/credentials', '/srv/x/credentials.json', '/srv/x/.ssh/pic.png', '/srv/x/.gnupg/pic.png', '/srv/x/a.sealed']) {
      expect(deniedImagePath(p, o)).toBe(true)
    }
    expect(deniedImagePath('/srv/x/photo.png', o)).toBe(false)
  })
  test('an image under a moved CLAUDE_DIR is refused end to end', async () => {
    const d = join(root, 'moved-claude'); await mkdir(d, { recursive: true })
    await writeFile(join(d, 'a.png'), PNG)
    stored = []
    const r = await attachChatImage('s', { path: join(d, 'a.png') }, deps({}, [d]))
    expect(r.ok).toBe(false)
    expect(stored).toHaveLength(0)
    expect((await attachChatImage('s', { path: join(d, 'a.png') }, deps())).ok).toBe(true)
  })
})

describe('regressions from the security QA (A1–A6, R1–R3)', () => {
  const PNG_SECRET = (t: string) => Buffer.concat([Buffer.from(PNG), Buffer.from(t)])
  test('A1 TOCTOU: a link swapped in after realpath is not followed', async () => {
    stored = []
    const target = join(dataDir, 'attachments', 'other-session.png')
    await writeFile(target, PNG_SECRET('SECRET-OTHER-SESSION'))
    const p = join(root, 'work', 'race.png'); await writeFile(p, PNG)
    const r = await attachChatImage('s1', { path: p }, deps({
      realpath: (async (x: string) => { const real = await fs.realpath(x); await unlink(p); await symlink(target, p); return real }) as any,
    }))
    expect(r.ok).toBe(false)
    expect(stored).toHaveLength(0)
  })
  test('A1b TOCTOU: a different file put under the name after the open is refused (dev/ino)', async () => {
    stored = []
    const p = join(root, 'work', 'race2.png'); await writeFile(p, PNG)
    const r = await attachChatImage('s1', { path: p }, deps({
      openReadOnly: (async (x: string, f: number) => { const h = await fs.open(x, f); await unlink(p); await writeFile(p, PNG_SECRET('SWAPPED')); return h }) as any,
    }))
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.message).toContain('changed')
    expect(stored).toHaveLength(0)
  })
  test('B1 TOCTOU: a PARENT directory swapped for a link to a protected dir after realpath is refused', async () => {
    stored = []
    const pdir = join(root, 'work', 'pdir'); await mkdir(pdir, { recursive: true })
    await writeFile(join(pdir, 'x.png'), PNG)
    await writeFile(join(home, '.aws', 'x.png'), PNG_SECRET('AWS-DIR-SECRET'))
    let swapped = false
    const r = await attachChatImage('s1', { path: join(pdir, 'x.png') }, deps({
      realpath: (async (x: string) => {
        const real = await fs.realpath(x)
        if (!swapped && x.endsWith('x.png')) { swapped = true; await rename(pdir, pdir + '-old'); await symlink(join(home, '.aws'), pdir) }
        return real
      }) as any,
    }))
    expect(r.ok).toBe(false)
    expect(stored).toHaveLength(0)
  })
  test('B2 a FIFO is refused at once, with no hang', async () => {
    stored = []
    const p = join(root, 'work', 'pipe.png')
    expect(spawnSync('mkfifo', [p]).status).toBe(0)
    const t0 = Date.now()
    const r = await Promise.race([
      attachChatImage('s1', { path: p }, deps()),
      new Promise<'hang'>(res => setTimeout(() => res('hang'), 3000)),
    ])
    expect(r).not.toBe('hang')
    expect(Date.now() - t0).toBeLessThan(1000)
    expect((r as any).ok).toBe(false)
    expect(stored).toHaveLength(0)
  })
  test('B2b a FIFO that slips past the pre-open stat (a lying stat) is refused by O_NONBLOCK + isFile', async () => {
    stored = []
    const p = join(root, 'work', 'pipe2.png')
    expect(spawnSync('mkfifo', [p]).status).toBe(0)
    const r = await Promise.race([
      attachChatImage('s1', { path: p }, deps({ stat: (async (x: string) => { const st = await fs.stat(x); return { dev: st.dev, ino: st.ino, isFile: () => true } }) as any })),
      new Promise<'hang'>(res => setTimeout(() => res('hang'), 3000)),
    ])
    expect(r).not.toBe('hang')
    expect((r as any).ok).toBe(false)
  })
  test('A2 hard link to a protected file is refused (nlink > 1)', async () => {
    stored = []
    const cred = join(home, '.aws', 'credentials-img')
    await writeFile(cred, PNG_SECRET('AKIA-SECRET'))
    const p = join(root, 'work', 'hl.png')
    await link(cred, p)
    const r = await attachChatImage('s1', { path: p }, deps())
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.message).toContain('hard link')
    expect(stored).toHaveLength(0)
  })
  test('A3 a polyglot is stored as a png, and a hostile alt cannot leave its Markdown', async () => {
    stored = []
    const p = join(root, 'work', 'poly.png'); await writeFile(p, PNG_SECRET('\nexport TOKEN=abc'))
    const r = await attachChatImage('s1', { path: p, alt: 'x](javascript:alert(1)) ![y' }, deps())
    expect(r.ok).toBe(true)
    if (r.ok) { expect(r.markdown).not.toContain('](javascript'); expect(r.markdown.match(/\]\(/g)).toHaveLength(1) }
  })
  test('A4 path tricks are all refused', async () => {
    const real = join(dataDir, 'attachments', 'other-session.png')
    await writeFile(real, PNG_SECRET('S'))
    await symlink(join(home, '.aws'), join(root, 'work', 'awslink')).catch(() => {})
    stored = []
    for (const c of [join(root, 'work', '..', 'home', '.ssh') + '/', join(root, 'work', '..', 'home', '.agentistics', 'attachments', 'other-session.png'),
      real + '/', '/proc/self/environ', '/proc/self/fd/0', '/dev/zero', '/dev/stdin', '/etc/passwd', 'relative.png', '~/.ssh/id_rsa', '/tmp',
      join(root, 'work', 'awslink', 'credentials-img'), join(root, 'work', 'x.png') + '\u0000x']) {
      expect((await attachChatImage('s1', { path: c }, deps())).ok).toBe(false)
    }
    expect(stored).toHaveLength(0)
  })
  test('A5/R3 a file that grew after the stat is refused and never read past the ceiling', async () => {
    stored = []
    const p = join(root, 'work', 'grow.png'); await writeFile(p, PNG)
    let read = 0
    const r = await attachChatImage('s1', { path: p }, deps({
      openReadOnly: (async (x: string, f: number) => {
        const h = await fs.open(x, f)
        return {
          stat: async () => { const s = await h.stat(); await appendFile(p, Buffer.alloc(MAX_CHAT_IMAGE_BYTES + 5 * 1024 * 1024)); return s },
          read: async (b: Uint8Array, o: number, l: number, pos: number) => { const out = await h.read(b, o, l, pos); read += out.bytesRead; return out },
          close: () => h.close(),
        }
      }) as any,
    }))
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.status).toBe(413)
    expect(read).toBeLessThanOrEqual(MAX_CHAT_IMAGE_BYTES + 1)
    expect(stored).toHaveLength(0)
  })
  test('M14 the read never exceeds the ceiling even when the announced size lies', async () => {
    stored = []
    const big = new Uint8Array(MAX_CHAT_IMAGE_BYTES + 4096); big.set(PNG)
    const p = join(root, 'work', 'lie.png'); await writeFile(p, big)
    let read = 0
    const r = await attachChatImage('s1', { path: p }, deps({
      openReadOnly: (async (x: string, f: number) => {
        const h = await fs.open(x, f)
        return {
          stat: async () => { const s = await h.stat(); return { size: 10, dev: s.dev, ino: s.ino, nlink: s.nlink, isFile: () => true } },
          read: async (b: Uint8Array, o: number, l: number, pos: number) => { const out = await h.read(b, o, l, pos); read += out.bytesRead; return out },
          close: () => h.close(),
        }
      }) as any,
    }))
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.status).toBe(413)
    expect(read).toBeLessThanOrEqual(MAX_CHAT_IMAGE_BYTES + 1)
    expect(stored).toHaveLength(0)
  })
  test('M14 an announced-too-big file is refused from its size alone, before any byte is read', async () => {
    stored = []
    const big = new Uint8Array(MAX_CHAT_IMAGE_BYTES + 4096); big.set(PNG)
    const p = join(root, 'work', 'big-nr.png'); await writeFile(p, big)
    let read = 0
    const r = await attachChatImage('s1', { path: p }, deps({
      openReadOnly: (async (x: string, f: number) => {
        const h = await fs.open(x, f)
        return { stat: () => h.stat(), read: async (...a: any[]) => { read++; return (h.read as any)(...a) }, close: () => h.close() }
      }) as any,
    }))
    expect(r.ok).toBe(false)
    expect(read).toBe(0)
  })
  test('A6 caller checks', async () => {
    const p = join(root, 'work', 'ok6.png'); await writeFile(p, PNG)
    expect((await attachChatImage(null, { path: p }, deps())).ok).toBe(false)
    expect((await attachChatImage('s1', { path: p, sessionId: 's2' }, deps())).ok).toBe(false)
    expect((await attachChatImage('s1', { path: p, sessionId: 's1' }, deps())).ok).toBe(true)
    expect((await attachChatImage('s1', { path: p, sessionId: 123 }, deps())).ok).toBe(true)
  })
})

// ---------------------------------------------------------------------------------------------------------
// r4: the macOS path (no /proc) — TOCTOU cases with a handle that has NO `fd`, the O_NOFOLLOW_ANY flag with
// its one-time self-test, the platform refusal and the pre-open stat.
// ---------------------------------------------------------------------------------------------------------
const noFd = (open: (x: string, f: number) => Promise<any>) => async (x: string, f: number) => {
  const h = await open(x, f)
  return { stat: () => h.stat(), read: (...a: any[]) => h.read(...a), close: () => h.close() }
}
/** Stands in for a kernel that HONOURS O_NOFOLLOW_ANY: a symlink in any component of the path is ELOOP. */
const honouringOpen = async (x: string, f: number) => {
  if (f & 0x20000000) {
    let cur = '/'
    for (const part of x.split('/').filter(Boolean)) {
      cur = join(cur, part)
      if ((await lstat(cur)).isSymbolicLink()) throw Object.assign(new Error('ELOOP'), { code: 'ELOOP' })
    }
  }
  return fs.open(x, f & ~0x20000000)
}
/** Stands in for a kernel that silently IGNORES the flag. */
const ignoringOpen = (x: string, f: number) => fs.open(x, f & ~0x20000000)

describe('r4 — the TOCTOU cases on the path with no /proc (a handle without `fd`)', () => {
  const PNG_S = (t: string) => Buffer.concat([Buffer.from(PNG), Buffer.from(t)])
  test('N3 a different file under the name after the open is refused by dev/ino alone', async () => {
    stored = []
    const p = join(root, 'work', 'nofd-race2.png'); await writeFile(p, PNG)
    const r = await attachChatImage('s1', { path: p }, deps({
      openReadOnly: noFd(async (x: string, f: number) => { const h = await fs.open(x, f); await unlink(p); await writeFile(p, PNG_S('SWAPPED')); return h }) as any,
    }))
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.message).toContain('changed')
    expect(stored).toHaveLength(0)
  })
  test('P3 a parent swapped for a link and LEFT swapped is refused by the fresh realpath alone', async () => {
    stored = []
    const pdir = join(root, 'work', 'nofd-pdir'); await mkdir(pdir, { recursive: true })
    await writeFile(join(pdir, 'x.png'), PNG)
    await writeFile(join(home, '.aws', 'x.png'), PNG_S('AWS-DIR-SECRET'))
    let swapped = false
    const r = await attachChatImage('s1', { path: join(pdir, 'x.png') }, deps({
      realpath: (async (x: string) => {
        const real = await fs.realpath(x)
        if (!swapped && x.endsWith('x.png')) { swapped = true; await rename(pdir, pdir + '-old'); await symlink(join(home, '.aws'), pdir) }
        return real
      }) as any,
      openReadOnly: noFd(fs.open) as any,
    }))
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.message).toContain('changed')
    expect(stored).toHaveLength(0)
  })
  test('the open carries O_NOFOLLOW and O_NONBLOCK (and O_NOFOLLOW_ANY only on macOS)', async () => {
    const p = join(root, 'work', 'flags.png'); await writeFile(p, PNG)
    const seen: number[] = []
    const spy = (async (x: string, f: number) => { seen.push(f); return fs.open(x, f & ~0x20000000) }) as any
    expect((await attachChatImage('s1', { path: p }, deps({ openReadOnly: spy }, [], 'linux'))).ok).toBe(true)
    const linuxFlags = seen.pop()!
    expect(linuxFlags & fs.constants.O_NOFOLLOW).toBe(fs.constants.O_NOFOLLOW)
    expect(linuxFlags & fs.constants.O_NONBLOCK).toBe(fs.constants.O_NONBLOCK)
    expect(linuxFlags & 0x20000000).toBe(0)
    resetDarwinSelfTest()
    seen.length = 0
    expect((await attachChatImage('s1', { path: p }, deps({ openReadOnly: honouringOpenSpy(seen) }, [], 'darwin'))).ok).toBe(true)
    const darwinFlags = seen[seen.length - 1]!
    expect(darwinFlags & 0x20000000).toBe(0x20000000)
    expect(darwinFlags & fs.constants.O_NOFOLLOW).toBe(fs.constants.O_NOFOLLOW)
    expect(darwinFlags & fs.constants.O_NONBLOCK).toBe(fs.constants.O_NONBLOCK)
  })
})
const honouringOpenSpy = (seen: number[]) => (async (x: string, f: number) => { seen.push(f); return honouringOpen(x, f) }) as any

describe('r4 — Linux /proc check, seen ALONE (the FLIP: only the descriptor knows)', () => {
  /** link in after the first realpath, dir back after the open, link in again after the fresh realpath. */
  async function flip(name: string, target: string, deps0: (h: { realpath: any; openReadOnly: any }) => ChatImageDeps) {
    const dir = join(root, 'work', name); await mkdir(dir, { recursive: true }); const p = join(dir, 'x.png'); await writeFile(p, PNG)
    await mkdir(target, { recursive: true }); await writeFile(join(target, 'x.png'), Buffer.concat([Buffer.from(PNG), Buffer.from('FLIP-SECRET')]))
    const toLink = async () => { await rename(dir, dir + '-real'); await symlink(target, dir) }
    const toDir = async () => { await unlink(dir); await rename(dir + '-real', dir) }
    let phase = 0
    const realpath = async (x: string) => {
      const r = await fs.realpath(x)
      if (x === p && phase === 0) { phase = 1; await toLink() }
      else if (x === r && x === p && phase === 2) { phase = 3; await toLink() }
      return r
    }
    const mkOpen = (inner: (x: string, f: number) => Promise<any>) => async (x: string, f: number) => { const h = await inner(x, f); phase = 2; await toDir(); return h }
    const out = await attachChatImage('s1', { path: p }, deps0({ realpath, openReadOnly: mkOpen as any }))
    // restore the rig whatever happened
    if ((await lstat(dir).catch(() => null))?.isSymbolicLink()) { await unlink(dir); await rename(dir + '-real', dir).catch(() => {}) }
    return out
  }
  const hasSecret = () => stored.some(s => Buffer.from(s.bytes).toString('latin1').includes('SECRET'))
  test('P1/P4/P6 a link to a PROTECTED dir, undone before the fresh checks, is refused through /proc', async () => {
    stored = []
    const r = await flip('flip-deny', join(home, '.aws', 'flipdir'), h => deps({ realpath: h.realpath, openReadOnly: (h.openReadOnly as any)(fs.open) }, [], 'linux'))
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.message).toContain('changed')
    expect(hasSecret()).toBe(false)
    expect(stored).toHaveLength(0)
  })
  test('P4 a link to an UNPROTECTED other dir is refused by the equality with the real path (not the deny list)', async () => {
    stored = []
    const r = await flip('flip-benign', join(root, 'work', 'elsewhere'), h => deps({ realpath: h.realpath, openReadOnly: (h.openReadOnly as any)(fs.open) }, [], 'linux'))
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.message).toContain('changed')
    expect(stored).toHaveLength(0)
  })
})

describe('r4 — macOS: O_NOFOLLOW_ANY and its one-time self-test (platform injected)', () => {
  beforeEach(() => resetDarwinSelfTest())
  const hasSecret = () => stored.some(s => Buffer.from(s.bytes).toString('latin1').includes('SECRET'))
  async function darwinFlip(name: string, open: (x: string, f: number) => Promise<any>, counters?: { mkdtemp: number; opens: string[] }) {
    const dir = join(root, 'work', name); await mkdir(dir, { recursive: true }); const p = join(dir, 'x.png'); await writeFile(p, PNG)
    const target = join(home, '.aws', name); await mkdir(target, { recursive: true }); await writeFile(join(target, 'x.png'), Buffer.concat([Buffer.from(PNG), Buffer.from('AWS-DIR-SECRET')]))
    const toLink = async () => { await rename(dir, dir + '-real'); await symlink(target, dir) }
    const toDir = async () => { await unlink(dir); await rename(dir + '-real', dir) }
    let phase = 0
    const out = await attachChatImage('s1', { path: p }, deps({
      realpath: (async (x: string) => {
        const r = await fs.realpath(x)
        if (x === p && phase === 0) { phase = 1; await toLink() }
        else if (x === r && x === p && phase === 2) { phase = 3; await toLink() }
        return r
      }) as any,
      openReadOnly: (async (x: string, f: number) => {
        counters?.opens.push(x)
        const h = await open(x, f)
        if (x === p) { phase = 2; await toDir() }
        return h
      }) as any,
      ...(counters ? { scratch: { ...SCRATCH, makeDir: (async (a: string) => { counters.mkdtemp++; return fs.mkdtemp(a) }) as any } } : {}),
    }, [], 'darwin'))
    if ((await lstat(dir).catch(() => null))?.isSymbolicLink()) { await unlink(dir); await rename(dir + '-real', dir).catch(() => {}) }
    return { out, p }
  }
  test('a kernel that honours the flag: the FLIP is refused at the open (ELOOP), nothing stored', async () => {
    stored = []
    const { out } = await darwinFlip('d-flip', honouringOpen)
    expect(out.ok).toBe(false)
    if (!out.ok) { expect(out.status).toBe(403); expect(out.message).toContain('could not be read') }
    expect(hasSecret()).toBe(false)
    expect(stored).toHaveLength(0)
  })
  test('a kernel that honours the flag still shows an ordinary image', async () => {
    stored = []
    const p = join(root, 'work', 'd-ok.png'); await writeFile(p, PNG)
    const r = await attachChatImage('s1', { path: p }, deps({ openReadOnly: honouringOpen as any }, [], 'darwin'))
    expect(r.ok).toBe(true)
    expect(stored).toHaveLength(1)
  })
  test('R5-VARLINK: a tmpdir behind a symlink (/var -> /private/var) still passes the self-test with an honouring kernel', async () => {
    resetDarwinSelfTest()
    stored = []
    const priv = join(root, 'private-var'); await mkdir(priv)
    const varl = join(root, 'var'); await symlink(priv, varl)
    const p = join(root, 'work', 'vl.png'); await writeFile(p, PNG)
    const r = await attachChatImage('s1', { path: p }, deps({ openReadOnly: honouringOpen as any, tmpdir: () => varl }, [], 'darwin'))
    expect(r.ok).toBe(true)
    expect((await fs.readdir(priv)).length).toBe(0)
  })
  test('a kernel that IGNORES the flag: the self-test disables the tool, no byte of the image is opened, verdict cached', async () => {
    stored = []
    const warn = console.warn; const warned: string[] = []; console.warn = (...a: any[]) => { warned.push(a.join(' ')) }
    try {
      const c = { mkdtemp: 0, opens: [] as string[] }
      const { out, p } = await darwinFlip('d-ignored', ignoringOpen, c)
      expect(out.ok).toBe(false)
      if (!out.ok) { expect(out.status).toBe(501); expect(out.message).toBe('Showing images from outside the workspace is not available on this system yet.') }
      expect(c.opens.includes(p)).toBe(false)           // the image itself was never opened
      expect(c.opens.length).toBe(1)                     // only the self-test's own probe open
      expect(stored).toHaveLength(0)
      expect(warned).toHaveLength(1)
      // the second call does not repeat the self-test nor warn again
      const r2 = await attachChatImage('s1', { path: p }, deps({ openReadOnly: ignoringOpen as any, scratch: { ...SCRATCH, makeDir: (async () => { c.mkdtemp++; return '' }) as any } }, [], 'darwin'))
      expect(r2.ok).toBe(false)
      expect(c.mkdtemp).toBe(1)
      expect(warned).toHaveLength(1)
    } finally { console.warn = warn }
  })
  test('the self-test leaves no scratch directory behind', async () => {
    const p = join(root, 'work', 'd-clean.png'); await writeFile(p, PNG)
    const made: string[] = []
    await attachChatImage('s1', { path: p }, deps({ openReadOnly: honouringOpen as any, scratch: { ...SCRATCH, makeDir: (async (x: string) => { const d = await fs.mkdtemp(x); made.push(d); return d }) as any } }, [], 'darwin'))
    expect(made).toHaveLength(1)
    expect(await lstat(made[0]!).catch(() => null)).toBeNull()
    expect(dirname(made[0]!)).toBe(tmpdir())
  })
  const pngPath = async (name: string) => { const p = join(root, 'work', name); await writeFile(p, PNG); return p }
  const errOf = (code: string) => Object.assign(new Error(code), { code })
  /** An opener that answers the self-test's probe (through `link`) and control (`real/sub`) as told, else normally. */
  const selfTestOpen = (probe: 'eloop' | 'enoent' | 'eacces' | 'ok', control: 'ok' | 'fail') => (async (x: string, f: number) => {
    if (x.includes('/agentistics-nofollow-') && x.includes('/link/')) {
      if (probe === 'eloop') throw errOf('ELOOP')
      if (probe === 'enoent') throw errOf('ENOENT')
      if (probe === 'eacces') throw errOf('EACCES')
      return fs.open(x, f & ~0x20000000)
    }
    if (x.includes('/agentistics-nofollow-') && control === 'fail') throw errOf('EINVAL')
    return fs.open(x, f & ~0x20000000)
  }) as any
  test('R2 a probe that fails for any reason but ELOOP disables the tool (fail closed)', async () => {
    for (const probe of ['enoent', 'eacces'] as const) {
      resetDarwinSelfTest()
      stored = []
      const warn = console.warn; console.warn = () => {}
      try {
        const r = await attachChatImage('s1', { path: await pngPath(`r2-${probe}.png`) }, deps({ openReadOnly: selfTestOpen(probe, 'ok') }, [], 'darwin'))
        expect(r.ok).toBe(false)
        if (!r.ok) expect(r.status).toBe(501)
        expect(stored).toHaveLength(0)
      } finally { console.warn = warn }
    }
  })
  test('R2 a failing positive control (the real, link-free path will not open) disables the tool', async () => {
    resetDarwinSelfTest()
    const warn = console.warn; console.warn = () => {}
    try {
      const r = await attachChatImage('s1', { path: await pngPath('r2-ctl.png') }, deps({ openReadOnly: selfTestOpen('eloop', 'fail') }, [], 'darwin'))
      expect(r.ok).toBe(false)
      if (!r.ok) expect(r.status).toBe(501)
    } finally { console.warn = warn }
  })
  test('R2 ELOOP on the probe plus a control that opens: the tool is on', async () => {
    resetDarwinSelfTest()
    const r = await attachChatImage('s1', { path: await pngPath('r2-on.png') }, deps({ openReadOnly: selfTestOpen('eloop', 'ok') }, [], 'darwin'))
    expect(r.ok).toBe(true)
  })
  test('R2 the control opens the same flags on the real path, and runs only after an ELOOP probe', async () => {
    resetDarwinSelfTest()
    const seen: { x: string; f: number }[] = []
    const open = (async (x: string, f: number) => { seen.push({ x, f }); return selfTestOpen('eloop', 'ok')(x, f) }) as any
    await attachChatImage('s1', { path: await pngPath('r2-flags.png') }, deps({ openReadOnly: open }, [], 'darwin'))
    const probe = seen.find(s => s.x.includes('/link/'))!
    const ctl = seen.find(s => s.x.includes('/real/sub'))!
    expect(probe).toBeDefined(); expect(ctl).toBeDefined()
    expect(ctl.f).toBe(probe.f)
    expect(ctl.f & 0x20000000).toBe(0x20000000)
  })
  test('Q3 a scratch setup that throws disables the tool (501), it does not fail open', async () => {
    for (const which of ['makeDir', 'makeSub', 'makeLink'] as const) {
      resetDarwinSelfTest()
      const warn = console.warn; console.warn = () => {}
      try {
        const sc = { ...SCRATCH, [which]: async () => { throw new Error('boom') } }
        const r = await attachChatImage('s1', { path: await pngPath(`q3-${which}.png`) }, deps({ openReadOnly: honouringOpen as any, scratch: sc as any }, [], 'darwin'))
        expect(r.ok).toBe(false)
        if (!r.ok) expect(r.status).toBe(501)
      } finally { console.warn = warn }
    }
  })
  test('without a scratch directory to test in, the tool stays off on macOS (fail-closed)', async () => {
    const p = join(root, 'work', 'd-nosc.png'); await writeFile(p, PNG)
    const r = await attachChatImage('s1', { path: p }, deps({ openReadOnly: honouringOpen as any, scratch: undefined }, [], 'darwin'))
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.status).toBe(501)
  })
})

describe('r4 — other platforms and the pre-open stat', () => {
  test('win32 and freebsd are refused with the plain sentence, before any file system call', async () => {
    const p = join(root, 'work', 'plat.png'); await writeFile(p, PNG)
    for (const platform of ['win32', 'freebsd', 'sunos']) {
      let calls = 0
      const count = (f: any) => (async (...a: any[]) => { calls++; return f(...a) }) as any
      const r = await attachChatImage('s1', { path: p }, deps({ realpath: count(fs.realpath), stat: count(fs.stat), openReadOnly: count(fs.open) }, [], platform))
      expect(r.ok).toBe(false)
      if (!r.ok) { expect(r.status).toBe(501); expect(r.message).toBe('Showing images from outside the workspace is not available on this system yet.') }
      expect(calls).toBe(0)
    }
  })
  test('a FIFO and a character device are refused as not regular files with ZERO opens', async () => {
    const fifo = join(root, 'work', 'pre-pipe.png')
    expect(spawnSync('mkfifo', [fifo]).status).toBe(0)
    for (const path of [fifo, '/dev/null']) {
      let opens = 0
      const r = await attachChatImage('s1', { path }, deps({ openReadOnly: (async (x: string, f: number) => { opens++; return fs.open(x, f) }) as any }))
      expect(r.ok).toBe(false)
      if (!r.ok) { expect(r.status).toBe(400); expect(r.message).toContain('not a regular file') }
      expect(opens).toBe(0)
    }
  })
  test('Q6 a stat that THROWS refuses (403) with zero opens', async () => {
    const p = join(root, 'work', 'pre-throw.png'); await writeFile(p, PNG)
    let opens = 0
    const r = await attachChatImage('s1', { path: p }, deps({ stat: (async () => { throw new Error('EIO') }) as any, openReadOnly: (async (x: string, f: number) => { opens++; return fs.open(x, f) }) as any }))
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.status).toBe(403)
    expect(opens).toBe(0)
  })
  test('a stat that cannot say what the file is fails closed, without an open', async () => {
    const p = join(root, 'work', 'pre-lie.png'); await writeFile(p, PNG)
    let opens = 0
    const r = await attachChatImage('s1', { path: p }, deps({ stat: (async () => ({ dev: 1, ino: 1 })) as any, openReadOnly: (async (x: string, f: number) => { opens++; return fs.open(x, f) }) as any }))
    expect(r.ok).toBe(false)
    expect(opens).toBe(0)
  })
})
