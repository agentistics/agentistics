# Disabled native harness and historical totals

The native harness is disabled by `NATIVE_HARNESS_ENABLED`. Runtime availability and provider flags
cannot make it selectable. Sessions, fleet history, project session indexes, harness filters and MCP
tool schemas omit it. Historical store records remain on disk.

Removing a session row must not remove its billed usage. `withoutHiddenNative` carries an explicit
allowlist of anonymous usage facts in `AppData.historicalUsage`, without harness, session ID, title
or prompt. Applying the scrub twice is idempotent. Consumers add these facts to token/cost totals,
respecting date/project/model scope, without adding session rows or harness breakdown entries.
A selected visible harness or live-only scope excludes anonymous history.

Per-project, per-repository and per-tag totals include it too (the cost happened in that project), as
an amount and never as a session: MCP `agentistics_projects` / `agentistics_repos`, the `/api/tags`
aggregates and detail distributions, repository cards, the Top Usage project/repository rankings, the
terminal project rows and a dashboard tag filter. A harness source or filter of a tag never matches it
(`anonymousUsageSession` gives it the harness `''`).

The Agentask activity log is stored untouched and scrubbed on read (`scrubHiddenNativeEvents`): the
native filing event is not served, and any other event a native session signed names an anonymous
`assistant`; the check-in agenda reads the same scrubbed log. `/api/memory` and `/settings/memory`
follow the central native gate, not the provider flag, and a build without the engine answers
`agentop code` / `agentop provider` with only "not available in this version".

Projection queries retain measured historical cost/token facts in aggregate cells. Grouping by
harness, run or agent omits hidden facts, and capability exclusions never label the hidden harness.
Session and run counts describe visible identities. Dashboard, MCP, terminal and extension totals
must read aggregate usage rather than reconstructing a total by summing visible harness rows.

Regression coverage includes the priced MCP fixture (4,000 tokens / USD 0.02 rounded), projected
metrics, web totals, terminal totals, extension daily totals, server history and the actual MCP
`tools/list` exchange. `native-tools-list.test.ts` also accepts `AGENTISTICS_MCP_ENTRY` to test a
bundled MCP entry instead of the source entry.
