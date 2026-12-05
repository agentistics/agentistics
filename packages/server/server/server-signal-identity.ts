/** Signal authorization is deliberately stricter than the conservative lock-wait probe. */

export interface DarwinIdentityFacts {
  pid: number; binary: string; comm: string; args: string; uid: string; start: string
  lockText: string; lockUid: number; ownUid: number; dataDir: string
  binaryOpen: boolean; lockOpen: boolean; lockDev: number; lockInode: number
}

export interface LsofFile {
  fd: string
  device: string
  inode: string
  name: string
}

/** Parse lsof's field output without splitting file names, which may contain spaces. */
export function parseLsofFiles(output: string): LsofFile[] {
  const files: LsofFile[] = []
  let current: Partial<LsofFile> | null = null
  const flush = () => {
    if (current?.fd && current.device && current.inode && current.name !== undefined) {
      files.push({ fd: current.fd, device: current.device, inode: current.inode, name: current.name })
    }
  }
  for (const line of output.split(/\r?\n/)) {
    if (line.startsWith('f')) {
      flush()
      current = { fd: line.slice(1) }
    } else if (current && line.length > 1) {
      if (line[0] === 'D') current.device = line.slice(1)
      else if (line[0] === 'i') current.inode = line.slice(1)
      else if (line[0] === 'n') current.name = line.slice(1)
    }
  }
  flush()
  return files
}

function numericField(value: string): bigint | null {
  try {
    if (/^0x[0-9a-f]+$/i.test(value)) return BigInt(value)
    if (/^\d+$/.test(value)) return BigInt(value)
  } catch { /* malformed lsof field */ }
  return null
}

export function lsofHasExactFile(
  output: string,
  expected: { path: string; dev: number; ino: number },
  fd?: string,
): boolean {
  const dev = BigInt(expected.dev)
  const ino = BigInt(expected.ino)
  return parseLsofFiles(output).some(file =>
    file.name === expected.path && (fd === undefined || file.fd === fd) &&
    numericField(file.device) === dev && numericField(file.inode) === ino)
}

/** No argv splitting: signal only a proven executable holding this exact lock file open. */
export function provenDarwinIdentity(f: DarwinIdentityFacts): string | null {
  const shortName = f.binary.slice(f.binary.lastIndexOf('/') + 1)
  if (!f.binary.startsWith('/') || shortName !== 'agentop' ||
      (f.comm !== f.binary && f.comm !== shortName) ||
      (f.args !== `${f.binary} server` && f.args !== `${shortName} server`) ||
      !f.binaryOpen || !f.lockOpen || !f.start ||
      f.uid !== String(f.ownUid) || f.lockUid !== f.ownUid) return null
  const [pid, token] = f.lockText.trim().split(/\s+/)
  if (pid !== String(f.pid) || !token?.startsWith('mac:')) return null
  try {
    const saved = JSON.parse(Buffer.from(token.slice(4), 'base64url').toString())
    return saved.start === f.start && saved.uid === f.ownUid && saved.dir === f.dataDir
      ? `${f.pid}:${f.start}:${f.uid}:${f.dataDir}:${f.lockDev}:${f.lockInode}` : null
  } catch { return null }
}
