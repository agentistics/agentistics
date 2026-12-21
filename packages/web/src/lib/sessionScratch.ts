/**
 * sessionScratch.ts — what survives leaving a conversation and coming back.
 *
 * Two things did not, and both were reported:
 *
 *   1. "as conversas que eu ja abri, se eu saio e volto elas sao recarregadas novamente" — the chat
 *      view holds its payload in component state, so navigating away destroys it and returning
 *      paints an empty column until a fetch completes. The data is on this machine; the wait is
 *      pure ceremony.
 *   2. "se eu comeco a digitar aqui e vou pra outra pagina, eu perco todo o prompt que eu escrevi" —
 *      the composer's draft is component state too. Losing typed words to a click is the worst
 *      thing a text field can do, and it is the one thing here that CANNOT be recovered from the
 *      server: a conversation re-fetches, a paragraph the person wrote does not exist anywhere
 *      else.
 *
 * They get DIFFERENT storage, because they are different kinds of thing:
 *
 * - A DRAFT is the person's own words. The app mirrors it to durable localStorage through
 *   `composerPersistence`, with per-tab editing and sessionStorage migration. Submitted prompts
 *   have their own durable outbox before this slot can be cleared (docs/composer-delivery.md).
 * - A CONVERSATION is a CACHE of something the server will hand back on request, so it stays in
 *   memory. Writing hundreds of turns per session into `sessionStorage` would spend a real quota
 *   on bytes that are one fetch away, and quota errors are silent in exactly the browsers where
 *   they happen.
 *
 * THE CACHED CONVERSATION IS NEVER THE ANSWER, only the first paint. The poll fires on mount as it
 * always did and replaces it; the cache removes the blank column in front of it, and nothing more.
 * That is why there is no staleness rule here — a cache whose maximum age is one request does not
 * need one.
 *
 * Every read and write is wrapped: `sessionStorage` THROWS on access in a browser set to block
 * site data, not merely returns null, and a composer that cannot be typed into because storage is
 * off would be a far worse bug than the one this fixes.
 */

import { parseReplies, type ReplyTarget } from './replyQuote'
import { browserStorage, lazyPersistentScratch } from './composerPersistence'

/** The shape this module keeps for a conversation. Structural, so it never imports the chat view. */
export interface CachedChat {
  source?: 'adapter'
  liveText?: string
  liveReasoning?: string
  working?: boolean
  commands?: import('@agentistics/engine-api').HarnessCommand[]
  /** ADAPTER.ESSENTIALS-B: what the assistant is formulating right now (a question card on its way). */
  composing?: 'question' | null
  turns: unknown[]
  live?: boolean
  unavailable?: string
  /** The server's real attachments directory — see `attachmentUrl.ts`'s `setAttachmentsDir`, which
   *  `chatFeed.ts` calls with this the moment a read carries it. */
  attachmentsDir?: string
}

/** A `Storage`-shaped dependency, so the behaviour is testable without a browser. */
export interface ScratchStore {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
  /** A durable adapter can carry one composition atomically when its row gains a conversation. */
  migrateComposition?(from: string, to: string): void
}

/**
 * How many conversations stay in memory.
 *
 * A fleet here routinely holds forty rows and a long conversation is hundreds of turns, so an
 * unbounded map is a leak that grows with how much of the product you use. Ten is what a person
 * moves between in one sitting; the eleventh costs exactly what it cost before this file existed.
 */
export const MAX_CACHED_CHATS = 10

/**
 * WHAT A PIECE OF SCRATCH BELONGS TO — the conversation, never the row.
 *
 * The reported symptom was "mal fechei uma conversa e ao voltar pra ela literalmente ela volta a
 * carregar", with an empty column and "Carregando a conversa…". The cache was working; it was
 * filed under the wrong name.
 *
 * ONE CONVERSATION IS REACHABLE THROUGH SEVERAL ROWS, by design. `session-view.ts` deliberately
 * lets an `exited` managed row NOT cover its conversation, so the conversation appears a second
 * time as a `closed:<conversationId>` row you can reopen — measured on this machine: 9 of the 12
 * exited rows had exactly that twin. And every attach / reopen / restart mints a NEW managedId for
 * the SAME conversation. So the row id is not an identity that survives a session's life, and
 * keying scratch on it means closing a session throws away its cached turns AND the paragraph
 * somebody had typed into it — which is the one thing here that exists nowhere else.
 *
 * The key is therefore the conversation where there is one (`closed:` rows carry it in their id and
 * nowhere else), and the row id only where there is not — a harness that cannot report a
 * conversation has nothing better, and `conversationBlind` is the row's own sentence for that.
 * The two are PREFIXED apart so a conversation key and a row id can never collide.
 */
export function scratchKey(row: { id: string; conversationId?: string }): string {
  if (row.conversationId) return `conv:${row.conversationId}`
  // A closed row's id IS `closed:<conversationId>` (session-view.ts) and it carries no
  // `conversationId` field of its own, so this is the same conversation said the other way.
  if (row.id.startsWith('closed:')) return `conv:${row.id.slice('closed:'.length)}`
  return `row:${row.id}`
}

/** `sessionStorage` key for one session's draft. Namespaced so nothing else can collide with it. */
export function draftKey(id: string): string {
  return `agentistics:draft:${id}`
}

/** …and for the files attached to that unsent message. */
export function attachKey(id: string): string {
  return `agentistics:attached:${id}`
}

/** …and for the message that unsent one is a REPLY to. */
export function replyKey(id: string): string {
  return `agentistics:reply:${id}`
}

/** …and for messages SENT but not yet visible in the transcript. */
export function echoKey(id: string): string {
  return `agentistics:echo:${id}`
}

/**
 * One attached file, as the composer holds it: a NAME to show and a PATH the assistant can read.
 *
 * The bytes are already on this machine — the upload happened when the file was dropped — so what
 * is kept here is a reference, not a payload. That is what makes attachments cheap to persist
 * beside the draft they belong to: two short strings, not an image.
 */
export interface ScratchAttachment { name: string; path: string }

/** Parse a stored echo list, keeping only non-empty strings. Same reasoning as `parseAttachments`. */
export function parseEchoes(raw: string | null): string[] {
  if (!raw) return []
  try {
    const v: unknown = JSON.parse(raw)
    if (!Array.isArray(v)) return []
    return v.filter((x): x is string => typeof x === 'string' && x !== '')
  } catch { return [] }
}

/**
 * Parse a stored attachment list, keeping only entries that are actually usable.
 *
 * Storage is a string somebody else's code can also write, and a half-read entry here becomes a
 * chip pointing at a path that resolves to nothing — the assistant is then told to read a file
 * that is not there. Anything that is not a `{name, path}` pair of non-empty strings is dropped.
 */
export function parseAttachments(raw: string | null): ScratchAttachment[] {
  if (!raw) return []
  try {
    const v: unknown = JSON.parse(raw)
    if (!Array.isArray(v)) return []
    return v.flatMap(x => {
      if (typeof x !== 'object' || x === null) return []
      const { name, path } = x as Record<string, unknown>
      return typeof name === 'string' && name !== '' && typeof path === 'string' && path !== ''
        ? [{ name, path }]
        : []
    })
  } catch { return [] }
}

/**
 * Insert into a bounded, least-recently-USED-first map.
 *
 * Pure, and it re-inserts on every write so touching a conversation keeps it: a plain size check
 * would evict by insertion order and drop the very conversation somebody is switching back and
 * forth with. Returns a NEW map — the caller holds the only reference and mutation would make the
 * eviction order depend on read paths.
 */
export function capChats(
  map: ReadonlyMap<string, CachedChat>,
  id: string,
  chat: CachedChat,
  max: number = MAX_CACHED_CHATS,
): Map<string, CachedChat> {
  const next = new Map(map)
  next.delete(id)
  next.set(id, chat)
  while (next.size > max) {
    const oldest = next.keys().next()
    if (oldest.done) break
    next.delete(oldest.value)
  }
  return next
}

export interface SessionScratch {
  /**
   * Messages that were DELIVERED and have not appeared in the transcript yet.
   *
   * The chat draws them faded, and retires each one the moment the transcript carries the same
   * text. They were component state, so leaving the page threw them away — and a long message sent
   * to a busy session can sit unretired for minutes, which made it look like the message had
   * vanished. It had not; the only record of it had.
   *
   * This is the one piece of scratch that is neither a draft nor a cache: the text is no longer
   * the person's to edit, and it is not something the server will hand back on request — until the
   * harness writes it down, this is the ONLY copy. So it is kept like a draft, in storage, and
   * dropped only by the transcript catching up.
   */
  readEchoes(id: string): string[]
  writeEchoes(id: string, texts: readonly string[]): void
  readDraft(id: string): string
  writeDraft(id: string, text: string): void
  clearDraft(id: string): void
  readAttachments(id: string): ScratchAttachment[]
  writeAttachments(id: string, files: readonly ScratchAttachment[]): void
  /**
   * The turn the unsent message is a REPLY to.
   *
   * Kept beside the draft, and for the draft's own reason: the reply target CHANGES WHAT IS SENT —
   * `quoteLines` prepends it — so restoring the words without it sends a different message from
   * the one that was composed. That is the same half-restore the attachments above exist to
   * prevent, reported as exactly that.
   *
   * It is safe to keep because it is TEXT, not a pointer: the quote is a copy of what the turn
   * said, so it does not have to resolve against a transcript that has since been re-fetched. And
   * it is per session id, so it can never surface over another conversation.
   */
  readReply(id: string): ReplyTarget[]
  /** An empty list clears it. Several quotes are one reply — see `replyQuote.ts`. */
  writeReply(id: string, targets: readonly ReplyTarget[]): void
  readChat(id: string): CachedChat | null
  writeChat(id: string, chat: CachedChat): void
  /**
   * Carry one session's scratch to a NEW key, because the key changed under it.
   *
   * `scratchKey` answers `row:<id>` while a row has no `conversationId` and `conv:<id>` once it
   * learns one — and a live session learns it MID-USE, the moment the poller can prove the link.
   * The key then flips while somebody is typing: every read moves to a slot that holds nothing, so
   * the draft comes back empty and the cached conversation comes back `null`, which puts the
   * "loading" paragraph where the composer was and takes the focused field out of the DOM with it.
   * Reported as "eu to digitando e do nada o foco sai do campo de input".
   *
   * Migrating rather than re-reading is what makes the change invisible, which is what it should
   * always have been: the same person, the same session, the same half-typed message.
   *
   * It never OVERWRITES: a destination that already has something is the case where the two keys
   * are genuinely different conversations, and the newer slot is the truthful one.
   */
  migrate(from: string, to: string): void
}

/** Build a scratch over any storage. `null` storage yields drafts that work only in memory. */
export function createSessionScratch(store: ScratchStore | null): SessionScratch {
  let chats: ReadonlyMap<string, CachedChat> = new Map()
  // The in-memory fallback for a browser that refuses storage: a draft still survives NAVIGATION
  // (this module outlives the component), it simply does not survive a reload. Degrading to "less
  // durable" is right; degrading to "the field eats your words" is not.
  const memoryDrafts = new Map<string, string>()
  const memoryAttached = new Map<string, ScratchAttachment[]>()
  const memoryEchoes = new Map<string, string[]>()
  const memoryReply = new Map<string, ReplyTarget[]>()

  return {
    readDraft(id) {
      if (store) {
        try {
          const v = store.getItem(draftKey(id))
          if (v !== null) return v
        } catch { /* storage blocked — fall through to memory */ }
      }
      return memoryDrafts.get(id) ?? ''
    },
    writeDraft(id, text) {
      // An empty draft is a REMOVAL, not a stored empty string: leaving one behind means the next
      // read cannot tell "they cleared it" from "they never typed", and it spends quota forever.
      if (text === '') { this.clearDraft(id); return }
      memoryDrafts.set(id, text)
      if (store) {
        try { store.setItem(draftKey(id), text) } catch { /* quota or blocked — memory still has it */ }
      }
    },
    clearDraft(id) {
      memoryDrafts.delete(id)
      if (store) {
        try { store.removeItem(draftKey(id)) } catch { /* nothing to do about it */ }
      }
    },
    /**
     * The files attached to the unsent message. Kept with the draft and for the same reason: an
     * attachment IS part of what somebody composed, and restoring the words while dropping the
     * image is a half-restore that reads as a bug — reported exactly that way.
     */
    readAttachments(id) {
      if (store) {
        try {
          // Only a PRESENT value wins. Returning `parseAttachments(null)` here would answer "no
          // attachments" out of a store that simply never accepted the write — shadowing the memory
          // copy that does have them, which is the failure mode a throwing `setItem` produces.
          const raw = store.getItem(attachKey(id))
          if (raw !== null) return parseAttachments(raw)
        } catch { /* storage blocked — fall through to memory */ }
      }
      return memoryAttached.get(id) ?? []
    },
    writeAttachments(id, files) {
      if (files.length === 0) {
        memoryAttached.delete(id)
        if (store) { try { store.removeItem(attachKey(id)) } catch { /* nothing to do */ } }
        return
      }
      const list = files.map(f => ({ name: f.name, path: f.path }))
      memoryAttached.set(id, list)
      if (store) {
        try { store.setItem(attachKey(id), JSON.stringify(list)) } catch { /* memory still has it */ }
      }
    },
    readReply(id) {
      if (store) {
        try {
          const raw = store.getItem(replyKey(id))
          if (raw !== null) return parseReplies(raw)
        } catch { /* storage blocked — fall through to memory */ }
      }
      return [...(memoryReply.get(id) ?? [])]
    },
    writeReply(id, targets) {
      if (targets.length === 0) {
        memoryReply.delete(id)
        if (store) { try { store.removeItem(replyKey(id)) } catch { /* nothing to do */ } }
        return
      }
      // The whole target travels, `excerpt` included — dropping it here uncapped nothing but lost
      // the "an excerpt of" wording on reload, and `key` is what keeps the order.
      const value = targets.map(t => ({ ...t }))
      memoryReply.set(id, value)
      if (store) {
        try { store.setItem(replyKey(id), JSON.stringify(value)) } catch { /* memory still has it */ }
      }
    },
    readEchoes(id) {
      if (store) {
        try {
          const raw = store.getItem(echoKey(id))
          if (raw !== null) return parseEchoes(raw)
        } catch { /* storage blocked — fall through to memory */ }
      }
      return memoryEchoes.get(id) ?? []
    },
    writeEchoes(id, texts) {
      if (texts.length === 0) {
        memoryEchoes.delete(id)
        if (store) { try { store.removeItem(echoKey(id)) } catch { /* nothing to do */ } }
        return
      }
      const list = [...texts]
      memoryEchoes.set(id, list)
      if (store) {
        try { store.setItem(echoKey(id), JSON.stringify(list)) } catch { /* memory still has it */ }
      }
    },
    readChat(id) {
      const chat = chats.get(id) ?? null
      return chat && cacheableChat(chat) ? chat : null
    },
    writeChat(id, chat) {
      // A REFUSAL IS NOT A CONVERSATION — see `cacheableChat`. The last real one is kept.
      if (!cacheableChat(chat)) return
      chats = capChats(chats, id, chat)
    },
    migrate(from, to) {
      if (from === to) return
      try { store?.migrateComposition?.(from, to) } catch { /* adapter reports storage health; keep the old slot */ }
      // Every piece moves through this object's OWN accessors, so the migration inherits whatever
      // each of them already handles — the storage that may throw, the cap on cached chats, the
      // JSON that may not parse. A hand-rolled key copy would be a second implementation of all of
      // that, and the first one to drift would lose a draft silently.
      const draft = this.readDraft(from)
      if (draft !== '' && this.readDraft(to) === '') this.writeDraft(to, draft)
      const reply = this.readReply(from)
      if (reply.length > 0 && this.readReply(to).length === 0) this.writeReply(to, reply)
      const echoes = this.readEchoes(from)
      if (echoes.length > 0 && this.readEchoes(to).length === 0) this.writeEchoes(to, echoes)
      const files = this.readAttachments(from)
      if (files.length > 0 && this.readAttachments(to).length === 0) this.writeAttachments(to, files)
      const chat = this.readChat(from)
      if (chat && this.readChat(to) === null) this.writeChat(to, chat)
      // The old slot is left as it was. It is keyed by a row id that nothing will ask for again,
      // and clearing it is one more thing that can go wrong for no benefit.
    },
  }
}

/**
 * PURE: may this answer be kept as the conversation's FIRST FRAME?
 *
 * Never an `unavailable` one. Those answers are statements about a MOMENT — "this session has no
 * linked conversation yet", "the transcript was not found" — and caching one turned it into the
 * first thing drawn the next time the conversation was opened. The path was real: the first read
 * of a just-reopened row can land before its link, it was cached under `row:<id>`, `migrate` then
 * copied it to `conv:<id>` when the row learned its conversation, and every later open of that
 * conversation painted "sem conversa vinculada" for the seconds until the fresh read replaced it
 * (owner, 2026-09-29, with a screenshot, after the server itself had stopped answering that way).
 * A refusal still reaches the screen — the live read delivers it — it is only never REMEMBERED.
 */
export function cacheableChat(chat: { unavailable?: string }): boolean {
  return !chat.unavailable
}

/** Durable local mirror, per-tab editing and sessionStorage migration. Chat caches remain in memory. */
export const sessionScratch: SessionScratch = createSessionScratch(
  lazyPersistentScratch(() => ({ tab: browserStorage('sessionStorage'), disk: browserStorage('localStorage') })),
)
