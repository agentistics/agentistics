/**
 * A tiny in-memory IndexedDB for tests: only what `voiceStore.ts` uses (open/upgrade, one transaction
 * per call, put/getAll/delete, a bound key range). The data lives in the factory, so a second store
 * built on the same factory is a "reload" of the page.
 */
export function fakeIdb(opts: { quota?: () => boolean } = {}) {
  const stores = new Map<string, { keyPath: string; rows: Map<string, any> }>()
  const later = (fn: () => void) => { queueMicrotask(fn) }
  ;(globalThis as any).IDBKeyRange = { bound: (lower: string, upper: string) => ({ lower, upper }) }
  const within = (k: string, range?: { lower: string; upper: string }) => !range || (k >= range.lower && k <= range.upper)
  const db = {
    objectStoreNames: { contains: (n: string) => stores.has(n) },
    createObjectStore: (name: string, o: { keyPath: string }) => { stores.set(name, { keyPath: o.keyPath, rows: new Map() }) },
    transaction: () => {
      const tx: any = { oncomplete: null, onerror: null, onabort: null, error: null }
      tx.objectStore = (name: string) => {
        const s = stores.get(name)!
        const request = (run: () => unknown) => {
          const req: any = { onsuccess: null, onerror: null, result: undefined }
          later(() => {
            try { req.result = run() } catch (e) { tx.error = e; req.error = e; req.onerror?.(); tx.onabort?.(); return }
            req.onsuccess?.()
            tx.oncomplete?.()
          })
          return req
        }
        return {
          put: (v: any) => request(() => {
            if (name === 'chunks' && opts.quota?.()) throw Object.assign(new Error('full'), { name: 'QuotaExceededError' })
            s.rows.set(v[s.keyPath], v)
          }),
          getAll: (range?: { lower: string; upper: string }) => request(() => [...s.rows.keys()].sort().filter(k => within(k, range)).map(k => s.rows.get(k))),
          delete: (key: any) => request(() => {
            if (typeof key === 'string') { s.rows.delete(key); return }
            for (const k of [...s.rows.keys()]) if (within(k, key)) s.rows.delete(k)
          }),
        }
      }
      return tx
    },
  }
  return {
    factory: {
      open: () => {
        const req: any = { result: db, onupgradeneeded: null, onsuccess: null, onerror: null }
        later(() => { req.onupgradeneeded?.(); req.onsuccess?.() })
        return req
      },
    } as unknown as IDBFactory,
    count: (name: string) => stores.get(name)?.rows.size ?? 0,
  }
}
