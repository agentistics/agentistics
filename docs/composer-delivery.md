# Composer recovery and delivery

The composer keeps drafts, attachment references and quote fields in a durable localStorage mirror.
Each tab keeps its editing slot; an existing sessionStorage draft migrates on read. A fresh browser
can recover the last saved draft for a conversation. Conversation caches remain in memory.
The mirror saves words, quotes and attachment references as one composition snapshot; a second tab
cannot supply unrelated metadata halfway through recovery.
If storage is blocked or full, the composer says so. It refuses to clear a submitted prompt unless
the complete outgoing request has been saved. Browser data must remain enabled for this guarantee.

Before the optimistic clear, the composer saves the full serialized prompt, destination, stable
messageId, selected task options and pack IDs in a separate localStorage outbox entry. Entries do
not truncate text, expire, or evict another unconfirmed message. Separate keys avoid lost updates
between tabs. Quoted replies and attachments are already serialized into the exact outgoing text.
Approvals do not enter this queue: their editable draft stays until the answer succeeds.

The existing composer notice style shows three states:

- **Queued**: retained locally or on the server, retried with the same ID after reconnection.
- **Awaiting confirmation**: a pane may already have received it; inspect the conversation before
  explicitly choosing Resend.
- **Not sent yet — resend**: a refusal is retained, with its original payload available to resend.

The message stays recoverable even if the tab closes between Enter and the HTTP response.
Retrying a never-attempted item into an ended session does not reopen it or answer its approval.
After the person reopens a conversation, Resend explicitly copies the retained prompt to that new
row with a new ID. A fresh row is never chosen automatically. Native sends keep their clientRef;
an interrupted native request remains visible for explicit resend through its separate runtime API.

## Server acknowledgement

For composer prompts carrying messageId, POST /api/fleet/act writes a versioned record under
the data directory's prompt-outbox/ before invoking any delivery or task registration. File and
directory fsync bracket an atomic rename. A disk error refuses acceptance. Valid IDs are 1–120
letters, digits, underscores or hyphens, so the record cannot escape its directory.

The ID binds the accepted payload. An ID reused with other words, metadata or destination is
refused. Concurrent requests share one delivery; deliveries into the same row serialize. A receipt
is returned only after the host confirms delivery and the receipt is saved. The old four-second
optimistic acknowledgement remains for legacy callers without messageId; it is not used by this
composer. The browser never uses an old equal-text transcript turn to settle an ID-bearing send.

Confirmed receipts retain the fingerprint, outcome and full recovery request: a pane ACK may still
precede its transcript. Chat reads can rebuild a missing pending/stranded projection from these
records after a restart. Unconfirmed payloads also remain on disk. The store refuses new acceptance
at 10,000 records instead of silently
evicting pending work. A 15-second server pass retries only never-attempted messages, under the
current chat/capability policy, and only into the same live, unblocked row. External-session
continuations still require their explicit Continue gesture and cannot replay after a restart.
The existing pending-prompts projection continues to show confirmed pane deliveries while the
transcript catches up; it is not the acceptance queue.

There is no atomic transaction between a tmux pane and the server's filesystem. If the server
stops between the pane write and the saved acknowledgement, a loaded sending record becomes
unconfirmed and is never automatically dispatched again. Equal words alone cannot reconcile an
old turn with a new message. Explicit Resend authorizes another attempt; this is not an
exactly-once guarantee. Approval actions and agent-to-agent messages keep their existing paths.

## Pressure and diagnostics

The watched/unwatched background rebuild schedulers retain pending changes while RAM available
is below 4 GiB, memory PSI some avg10 is at least 20%, full avg10 is at least 5%, or the Normal/DMA32
buddy lists have no free blocks of order 7 or higher (the observed 512 KiB Hyper-V allocation failure).
They recheck
after 30 seconds and coalesce changes until pressure clears. Existing stale data remains readable;
foreground reads and prompt delivery keep their existing priority. Unknown probes are unmeasured,
not zero available memory. This reduces nonessential allocation churn; it does not establish the
fatal cause of a WSL restart.

The server samples available/free RAM, contiguous-block availability, swap free, PSI, its own RSS/heap,
aggregate throwaway cgroup memory, its cgroup's anonymous/file memory and disk headroom once a minute
to diagnostics/resources.jsonl, rotating into one predecessor at 256 KiB. It records no prompts,
environment values or command arguments. WSL also records C: headroom when /mnt/c is available.
No WSL/host settings or service-wide MemoryMax change.

Context: [design discussion #1701](https://github.com/agentistics/agentistics/discussions/1701)
and [bug #1702](https://github.com/agentistics/agentistics/issues/1702).
