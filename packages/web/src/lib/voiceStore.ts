/**
 * voiceStore.ts — where a voice recording lives until it is sent or thrown away.
 *
 * Audio is written to IndexedDB chunk by chunk WHILE it is recorded, so a reload, a crash or the
 * session being closed cannot take it. It never leaves the browser from here: the only upload is the
 * composer's own, on Send.
 *
 * A write that fails (quota, storage blocked) keeps the data in MEMORY and says `'memory'`, so the
 * recording survives the page and the caller can warn that it will not survive a reload.
 */

import type { VoiceDraft } from './voiceTypes'
export type { VoiceDraft } from './voiceTypes'

export interface VoiceStore {
  put(draft: VoiceDraft): Promise<'stored' | 'memory'>
  addChunk(id: string, seq: number, data: Blob): Promise<'stored' | 'memory'>
  list(): Promise<VoiceDraft[]>
  blob(id: string, mime: string): Promise<Blob>
  remove(id: string): Promise<void>
}

interface ChunkRow { key: string; data: Blob }

const DB = 'agentistics-voice'
const chunkKey = (id: string, seq: number): string => `${id}:${String(seq).padStart(7, '0')}`
const rangeOf = (id: string) => IDBKeyRange.bound(`${id}:`, `${id}:~`)

export function createVoiceStore(factory: IDBFactory | null = typeof indexedDB === 'undefined' ? null : indexedDB): VoiceStore {
  const memDrafts = new Map<string, VoiceDraft>()
  const memChunks = new Map<string, Blob>()
  let opened: Promise<IDBDatabase> | null = null

  const open = (): Promise<IDBDatabase> => {
    if (!factory) return Promise.reject(new Error('no IndexedDB'))
    opened ??= new Promise<IDBDatabase>((resolve, reject) => {
      const req = factory.open(DB, 1)
      req.onupgradeneeded = () => {
        const db = req.result
        if (!db.objectStoreNames.contains('recordings')) db.createObjectStore('recordings', { keyPath: 'id' })
        if (!db.objectStoreNames.contains('chunks')) db.createObjectStore('chunks', { keyPath: 'key' })
      }
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
    }).catch(err => { opened = null; throw err })
    return opened
  }

  /** One request in its own transaction, resolved only once the transaction COMMITTED. */
  const run = async <T,>(name: 'recordings' | 'chunks', mode: IDBTransactionMode, op: (s: IDBObjectStore) => IDBRequest): Promise<T> => {
    const db = await open()
    return new Promise<T>((resolve, reject) => {
      const tx = db.transaction(name, mode)
      const req = op(tx.objectStore(name))
      tx.oncomplete = () => resolve(req.result as T)
      tx.onabort = () => reject(tx.error ?? req.error)
      tx.onerror = () => reject(tx.error ?? req.error)
    })
  }

  return {
    async put(draft) {
      try {
        await run('recordings', 'readwrite', s => s.put({ ...draft }))
        memDrafts.delete(draft.id)
        return 'stored'
      } catch {
        memDrafts.set(draft.id, { ...draft })
        return 'memory'
      }
    },
    async addChunk(id, seq, data) {
      try {
        await run('chunks', 'readwrite', s => s.put({ key: chunkKey(id, seq), data }))
        return 'stored'
      } catch {
        memChunks.set(chunkKey(id, seq), data)
        return 'memory'
      }
    },
    async list() {
      let disk: VoiceDraft[] = []
      try { disk = await run<VoiceDraft[]>('recordings', 'readonly', s => s.getAll()) } catch { /* memory only */ }
      const all = new Map(disk.map(d => [d.id, d]))
      for (const [id, d] of memDrafts) all.set(id, d)
      return [...all.values()].sort((a, b) => a.startedAt - b.startedAt)
    },
    async blob(id, mime) {
      let disk: ChunkRow[] = []
      try { disk = await run<ChunkRow[]>('chunks', 'readonly', s => s.getAll(rangeOf(id))) } catch { /* memory only */ }
      const all = new Map(disk.map(c => [c.key, c.data]))
      for (const [key, data] of memChunks) if (key.startsWith(`${id}:`)) all.set(key, data)
      return new Blob([...all.keys()].sort().map(k => all.get(k)!), { type: mime })
    },
    /**
     * ONE transaction over both stores, so the audio and its record go together or not at all.
     *
     * It was two (chunks, then the record), and in the owner's own browser the second never
     * committed after a clip was delivered (17/12): its 24 chunks were deleted and the record was
     * not, which left a 0:24 draft card with no sound behind it that Send could not send.
     */
    async remove(id) {
      memDrafts.delete(id)
      for (const key of [...memChunks.keys()]) if (key.startsWith(`${id}:`)) memChunks.delete(key)
      try {
        const db = await open()
        await new Promise<void>((resolve, reject) => {
          const tx = db.transaction(['chunks', 'recordings'], 'readwrite')
          tx.objectStore('chunks').delete(rangeOf(id))
          tx.objectStore('recordings').delete(id)
          tx.oncomplete = () => resolve()
          tx.onabort = () => reject(tx.error)
          tx.onerror = () => reject(tx.error)
        })
      } catch { /* storage unavailable or closing: nothing was removed there, the draft stays whole */ }
    },
  }
}
