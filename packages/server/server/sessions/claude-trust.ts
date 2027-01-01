import { chmod, link, lstat, mkdir, open, readFile, realpath, rename, stat, unlink } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { folderIdentity, unreviewedAt, type BroughtFolder, type Seen } from '../cloud/handoff/rules'
import { SessionNotice } from './action-error'

type JsonObject = Record<string, unknown>

function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

const LOCK_STALE_MS = 30_000
const LOCK_RETRY_MS = 25
const inProcessLocks = new Map<string, Promise<void>>()
type LockFs = Pick<typeof import('node:fs/promises'), 'link' | 'open' | 'readFile' | 'stat' | 'rename' | 'unlink'>
let lockFs: LockFs = { link, open, readFile, stat, rename, unlink }

export function __setClaudeTrustFsForTest(overrides: Partial<LockFs> | null): void {
  lockFs = overrides ? { link, open, readFile, stat, rename, unlink, ...overrides } : { link, open, readFile, stat, rename, unlink }
}

async function realConfigFile(file: string): Promise<string> {
  try {
    return await realpath(file)
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return file
    throw error
  }
}

function errorCode(error: unknown): unknown {
  return error && typeof error === 'object' && 'code' in error ? error.code : undefined
}

/** Exported for tests only: lets them drive the lock with their own operation. */
export async function __withConfigLockForTest<T>(file: string, operation: () => Promise<T>): Promise<T> {
  return withConfigLock(file, operation)
}

async function withConfigLock<T>(file: string, operation: () => Promise<T>): Promise<T> {
  const previous = inProcessLocks.get(file) ?? Promise.resolve()
  let release!: () => void
  const current = new Promise<void>(resolve => { release = resolve })
  const queued = previous.then(() => current)
  inProcessLocks.set(file, queued)
  await previous
  const lock = `${file}.lock`
  const ownerToken = `${process.pid}:${crypto.randomUUID()}`
  let handle: Awaited<ReturnType<typeof open>> | undefined
  let acquired = false
  try {
    for (;;) {
      // True once our own `open(..., 'wx')` succeeded: from then on the file at `lock` is ours.
      let created = false
      try {
        handle = await lockFs.open(lock, 'wx', 0o600)
        created = true
        await handle.write(ownerToken)
        await handle.sync()
        acquired = true
        break
      } catch (error) {
        await handle?.close().catch(() => {})
        handle = undefined
        if (created) {
          // We made the file but could not finish writing our token: it must not block everyone for the stale window.
          await lockFs.unlink(lock).catch(() => {})
          throw error
        }
        if (errorCode(error) !== 'EEXIST') throw error
        try {
          const observed = await lockFs.stat(lock)
          const observedToken = await lockFs.readFile(lock, 'utf8').catch(readError => {
            if (errorCode(readError) === 'ENOENT') return null
            throw readError
          })
          if (Date.now() - observed.mtimeMs > LOCK_STALE_MS) {
            const reclaimed = `${lock}.${process.pid}.${crypto.randomUUID()}.stale`
            try {
              await lockFs.rename(lock, reclaimed)
              // The rename moved whatever sat at `lock` at that instant. Judge THAT file, not the one we stat'd earlier.
              let sameLock = false
              try {
                const [reclaimedStat, reclaimedToken] = await Promise.all([
                  lockFs.stat(reclaimed),
                  lockFs.readFile(reclaimed, 'utf8'),
                ])
                sameLock = reclaimedStat.mtimeMs === observed.mtimeMs && reclaimedToken === observedToken
              } catch (reclaimError) {
                if (errorCode(reclaimError) !== 'ENOENT') throw reclaimError
              }
              if (!sameLock) {
                // We displaced a live holder's lock: put it back if `lock` is still free. EEXIST/ENOENT mean someone
                // else took the name or the file is gone. Any other error (EPERM/EXDEV/ENOSYS: no hard links here)
                // cannot be repaired: log and carry on without restoring. The displaced holder's own release only
                // removes `lock` when it still holds its token, so it tolerates the loss.
                try {
                  await lockFs.link(reclaimed, lock)
                } catch (restoreError) {
                  const code = errorCode(restoreError)
                  if (code !== 'ENOENT' && code !== 'EEXIST') {
                    console.warn(`[sessions] could not restore Claude trust lock after reclaim: ${restoreError instanceof Error ? restoreError.message : String(restoreError)}`)
                  }
                }
              }
              // Whatever happened above, the reclaimed name must never be left behind.
              await lockFs.unlink(reclaimed).catch(() => {})
            } catch (reclaimError) {
              if (errorCode(reclaimError) !== 'ENOENT') throw reclaimError
            }
          }
        } catch (statError) {
          if (errorCode(statError) !== 'ENOENT') throw statError
        }
        await new Promise(resolve => setTimeout(resolve, LOCK_RETRY_MS))
      }
    }
    return await operation()
  } finally {
    await handle?.close().catch(() => {})
    if (acquired) {
      try {
        if (await lockFs.readFile(lock, 'utf8') === ownerToken) await lockFs.unlink(lock)
      } catch {
      }
    }
    release()
    if (inProcessLocks.get(file) === queued) inProcessLocks.delete(file)
  }
}

/** The folders brought from another machine, as the preferences keep them. Read only. */
const broughtFolders = async (): Promise<Record<string, BroughtFolder> | undefined> => (await (await import('../preferences')).readPreferences()).cloud?.broughtFolders

const seen = (path: string): Promise<Seen> => lstat(path).catch(e => (errorCode(e) === 'ENOENT' ? null : undefined))

/**
 * Refuses to open ANY assistant in a folder brought to this computer whose files the person has not confirmed. Withholding
 * the trust flag alone is not enough: Claude takes the trust of a folder above it and then asks nothing, a session without
 * a terminal never asks, and the other assistants have files of their own that run on opening.
 */
export async function assertFolderReviewed(cwd: string, folders = broughtFolders): Promise<void> {
  const all = await folders()
  if (!all || Object.keys(all).length === 0) return
  // Another folder made later at the same path is not the one that was brought.
  const known: Record<string, BroughtFolder> = {}
  for (const [path, f] of Object.entries(all)) if (folderIdentity(f, await seen(path), await seen(dirname(path))) === 'same') known[path] = f
  const real = await realpath(cwd).catch(() => cwd)
  const folder = unreviewedAt(known, real) ?? unreviewedAt(known, cwd)
  if (folder !== null) throw new SessionNotice(
    `The folder ${folder} came from another machine and its files were not confirmed yet. Check them on the page where you brought the session, then open it.`,
    `A pasta ${folder} veio de outra máquina e os arquivos dela ainda não foram conferidos. Confira na tela em que você trouxe a sessão e depois abra.`,
  )
}

/**
 * Claude stores folder trust beside the account's config directory. Managed account roots do not
 * share the default `~/.claude.json`, so seed the same per-project flag before starting the child.
 */
export async function ensureClaudeProjectTrusted(configRoot: string, cwd: string, folders = broughtFolders): Promise<void> {
  try {
    // A brought folder not confirmed yet is written down as NOT trusted, even over an older answer for the same path.
    const trusted = await assertFolderReviewed(cwd, folders).then(() => true, e => { if (e instanceof SessionNotice) return false; throw e })
    const file = await realConfigFile(join(configRoot, '.claude.json'))
    await mkdir(configRoot, { recursive: true, mode: 0o700 })
    await withConfigLock(file, async () => {
      const readConfig = async (): Promise<JsonObject> => {
        try {
          const parsed: unknown = JSON.parse(await readFile(file, 'utf8'))
          if (!isObject(parsed)) throw new Error('Claude config must contain a JSON object')
          return parsed
        } catch (error) {
          if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return {}
          throw error
        }
      }

      const config = await readConfig()
      const projects = config.projects
      if (projects !== undefined && !isObject(projects)) throw new Error('Claude config projects must contain a JSON object')
      const projectMap = isObject(projects) ? projects : {}
      const currentProject = projectMap[cwd]
      if (isObject(currentProject) && currentProject.hasTrustDialogAccepted === trusted) return
      projectMap[cwd] = { ...(isObject(currentProject) ? currentProject : {}), hasTrustDialogAccepted: trusted }
      config.projects = projectMap

      let mode = 0o600
      try { mode = (await stat(file)).mode & 0o777 } catch (error) {
        if (!(error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT')) throw error
      }
      const temporary = `${file}.${process.pid}.${crypto.randomUUID()}.tmp`
      const handle = await open(temporary, 'w', mode)
      try {
        await handle.write(`${JSON.stringify(config, null, 2)}\n`)
        await handle.sync()
      } finally {
        await handle.close()
      }
      await chmod(temporary, mode)
      await rename(temporary, file)
    })
  } catch (error) {
    console.warn(`[sessions] could not pre-trust Claude folder ${cwd}: ${error instanceof Error ? error.message : String(error)}`)
  }
}
