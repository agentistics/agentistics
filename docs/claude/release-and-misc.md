# Release version bump, What's new checklist, built-in browser, adapter-seam clients, remote initiation

> Moved verbatim from the former monolithic `CLAUDE.md` (index: `CLAUDE.md`). Read when: Releasing, editing `releases.ts`, workflows, the built-in browser, fleet clients or `--on` sessions.

## The release's version bump — `versionBump.ts`, and the read that feeds it

**The published version is decided by `bumpFromCommits` / `nextVersion` in `@agentistics/core`, and
`.github/workflows/release.yml` only READS the commits and delegates.** The calculation was inline
bash and nothing exercised it, so a defect was observable only in production, one release at a time
— v1.23.1 shipped a `feat` as a patch. Two rules, both enforced by
`packages/core/src/releaseWorkflow.lint.test.ts` (a grep over the workflows, the shape
`tokens.lint.test.ts` uses over the product source):

- **`git log --pretty=tformat:`, never `format:`.** `format:` omits the terminal newline on the LAST
  record and `while IFS= read -r` silently drops a line without one, so the OLDEST commit of every
  range went unclassified — and when that was the only `feat`, zero subjects were read. It is
  harmless inside `$(…)`, which strips trailing newlines, and that is precisely why the wrong form
  survives long enough to be copied into a loop. The lint bans the form outright in every workflow
  and root shell script; `@git-format-intentional` plus a reason is the escape hatch.
- **No bash bump default.** `bumpFromCommits` THROWS on an empty commit list, because a range that
  has commits (`COMMIT_COUNT > 0`) yet yields none to classify is a reading defect, not a patch. A
  `BUMP="patch"` floor in the shell converts that loud failure back into a quietly wrong release,
  so the lint refuses one. A NON-empty list of only non-conventional subjects is a different thing
  — the read worked, there is nothing to bump — and is a legitimate patch.

## Release checklist — the "What's new" entry

**Every release adds its entry to `packages/web/src/whatsNew/releases.ts` in the same commit.** After
an update the first load announces "Updated to vX — see what's new" and opens a modal built from that
file (`whatsNew/select.ts` picks every version between the one last seen and the running one). Only
changes a person can notice belong there — `features` and `fixes`, 3–8 short plain-language lines each,
PT and EN, no refactors/tests/internal items. A version with no entry announces nothing.
Agentistics Cloud pieces never add a What's New line until the Cloud launches; a Cloud-only release
ships an `internal: true` entry (no lines), which `releases.test.ts` enforces.


## The built-in browser — see docs/browser.md

A Chromium the server starts on demand (`packages/server/server/browser/`): a session's browser the model
drives through the `agentistics_browser_*` MCP tools (locked by default; only the person unlocks, with a
vault proof) and the person's own browser in the right bar. Limits, PSS watcher, profiles and per-harness
support are in `docs/browser.md`; every number is a constant in `browser-spec.ts`, and Settings → Browser
(`BrowserSettings.tsx`) reads them from `GET /api/browser/status` rather than restating them. The switch
`browserEnabled` is enforced in `index.ts` before `/api/browser/*`, never only in the UI.

## Clients on the adapter seam (F1.3)

See `docs/f1-3-clients.md`. Browser, VS Code and cockpit consume fleet snapshots/deltas through
core's `fleetStream`; unhealthy SSE restores their poll fallback. Do not add an independent
fleet poll to a surface. History is read from `/api/fleet/closed` when requested.
`source: 'adapter'` chat consumes structured `live`/`state`; it never opens a terminal stream.
Local dashboard patches are versioned and flag-gated.

## Remote session initiation

See `docs/run-on.md` for `agentop session <harness> --on <machine>` and the local Run on picker.
They create a Cloud browser-confirmation intent. Never fall back to starting a local session.
