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
  /**
   * How many more transactions the connection will open before it is closing (the page being torn
   * down, the browser shutting): `db.transaction` then throws `InvalidStateError`, as a real one does.
   */
  let txLeft = Infinity
  const db = {
    objectStoreNames: { contains: (n: string) => stores.has(n) },
    createObjectStore: (name: string, o: { keyPath: string }) => { stores.set(name, { keyPath: o.keyPath, rows: new Map() }) },
    transaction: () => {
      if (txLeft <= 0) throw Object.assign(new Error('The database connection is closing.'), { name: 'InvalidStateError' })
      txLeft--
      const tx: any = { oncomplete: null, onerror: null, onabort: null, error: null }
      // A transaction completes once EVERY request in it has run (one per store, or several).
      let pending = 0
      let failed = false
      const settle = () => later(() => { if (pending === 0 && !failed) tx.oncomplete?.() })
      tx.objectStore = (name: string) => {
        const s = stores.get(name)!
        const request = (run: () => unknown) => {
          const req: any = { onsuccess: null, onerror: null, result: undefined }
          pending++
          later(() => {
            try { req.result = run() } catch (e) { failed = true; tx.error = e; req.error = e; req.onerror?.(); tx.onabort?.(); return }
            req.onsuccess?.()
            pending--
            settle()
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
    /** The connection opens `n` more transactions, then refuses every one after them. */
    closeAfter: (n: number) => { txLeft = n },
    /** Write a row directly, as a browser that already holds it would. */
    seed: (name: string, row: any) => { const s = stores.get(name)!; s.rows.set(row[s.keyPath], row) },
  }
}
