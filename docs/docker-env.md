# Docker as the worker environment

Unless a section says otherwise, everything here is behind the experimental `docker-env` flag (`AGENTISTICS_DOCKER_ENV=1`, or `agentop experimental
enable`). With the flag off nothing is offered and nothing runs in a container. S1 decides the backend, records the
person's choice and says how to install Docker; S2 runs a command in a container; the cleanup below ends both kinds of
environment. With the flag off a throwaway run starts and ends exactly as it did before this feature, and nothing sweeps.

## The decision (`decideEnvBackend`, `@agentistics/core` `dockerEnv.ts`)

Pure. Inputs: the flag, what `docker-detectar` reports (present / running / version / **Engine API version**), whether the
platform's Docker is validated, the stored choice for the asking session, and whether the project's profile resolves to a
catalogue image carrying the tools it needs. Output: `docker` or `namespace` (today's `agentop run --rm`), a reason code,
one plain-language line and an optional suggestion (`use-docker` / `install-docker`). It never answers `docker` unless the
flag is on, the Engine is running, the platform is validated, API >= 1.45, a catalogue image fits and the choice is `docker`.
A suggestion never blocks, and a refusal (`namespace`) holds until Docker's state changes (`envOfferKey`).

## The choice has a scope

`only this session` > `this project` > `all sessions` — the most specific wins. Stored in `preferences.json`
(`envBackend: { all?, projects?, sessions? }`). Only the **proven** person (the connection's own identity read from the socket, never the absence of a `session` field; no proof = `person_unproven`, 403) or a **verified leader** may write it; a worker is refused
(`leader_only`). `agentop env use docker|namespace|inherit [--session [id] | --project [key] | --all]`; `inherit` forgets the choice at that scope.

## Installing Docker (hint only)

`agentop env install-hint [--os …]` (HTTP `GET /api/env/install-hint`, MCP `agentistics_env_install_hint`) prints, per system, what to
install, the cost, numbered steps and the official page. Linux: Docker Engine of the distribution. WSL2: Engine inside WSL.
macOS / Windows: Docker Desktop, cost marked as an estimate, and "stays off until validated" (not measured yet). agentop
never installs anything and never runs `sudo`; the later UI button only calls this and opens the page.
(Installing the *project's dependencies* in a container is a later slice and will not reuse this verb.)

## Surfaces

| | |
|---|---|
| CLI | `agentop env status [--json]`, `use`, `install-hint`, `cleanups`, `clean` |
| HTTP | `GET /api/env/status`, `GET /api/env/install-hint`, `POST /api/env/use`, `POST /api/env/grant` (role gate only), `GET /api/env/cleanups`, `POST /api/env/clean` |
| MCP | `agentistics_env_status`, `agentistics_env_use`, `agentistics_env_install_hint`, `agentistics_env_cleanups`, `agentistics_env_clean` |

`/api/env` is a `localShell` prefix in `capability-guard.ts`.

## Every environment ends clean (`packages/server/server/env-lifecycle/`)

Only with `docker-env` on: no sweep, no record and no removal exists without it. Whatever agentop creates to run something leaves ONE cleanup record
(`<data dir>/cleanups/<id>.json`): the steps (gates, snapshot, processes, containers, volumes, network, cache, worktree,
verify), what each removed or why it was skipped, and the refusals that kept it. The CLI, the API, the MCP and the screen
all read that record; a `running` one whose cleaner died reads `interrupted`.

- **A throwaway run** registers itself before anything else exists, naming its launcher (pid, start time, boot, pid
  namespace). It cleans up when it ends. If the launcher was killed, the server's sweep does it (60 s after boot, then
  every 30 min): the launcher must be *provably* dead, processes are found by the run's own `HOME`, never by a recorded
  pid or a name.
- **Proof of who made it.** The launcher signs each directory it creates (home, temp, control) with
  `.agentop-run`: the run, the kind, the directory's own name and inode, and the launcher. A name, an age or an owner
  is never proof. **Leftovers nobody registered** (homes in the run registry, `/tmp/agr-*`, `agr-ctl-*`) go only when
  signed, their launcher is dead, they are older than 24 h, and no process mentions them. Without proof they stay, and the
  reason is in the history.
- **A process that could not be read is using the folder** (`unread.ts`), whenever it began and on whatever boot, for a
  run's directories and for a session's folder alike. Any Linux with systemd always has some (`systemd --user`, `(sd-pam)`,
  `ssh-agent`, the agentop service itself), so three positive proofs, and only those, clear one: it is the user manager
  (the kernel's cgroup says `user@<uid>.service/init.scope`); it is the main process of a user service (systemd's `MainPID`,
  confirmed by the kernel's cgroup, with the unit's working directory outside the folder); or, for a run's directories
  only, it is in the scope of another **isolated** run of ours, which cannot see them. A run without the network/mount
  isolation (no `slirp4netns`) proves nothing: while its server is up, other runs' homes wait. The ordinary end of a run asks
  the same, after ending its own processes: what stays is registered and goes on a later sweep.
- **No path comes from a registration or a record.** Each is worked out again from our own roots with the id validated,
  and refused when any piece of it is a symbolic link (`confined` / `ourPath`), before anything is written or removed.
- `agentop env clean leftovers` shows what would go; `--apply` removes it (the person or a verified leader).
- **An ended session** (`session.ts`): its containers and volumes (`docker-env/session-clean.ts`), then its worktree. The
  same sweep does it, only with `docker-env` on, for sessions another session started and for any Docker environment
  whose session ended. All of these must hold, asked again right before the worktree goes:
  - it ended at least 10 minutes ago, and no other open session or process uses the folder;
  - its piece was handed back and is past the worker, or is done/published;
  - nothing is uncommitted, and its commit is on the remote (`git ls-remote`, not a local tracking ref).
  Docker goes at that point; the worktree waits until the piece is done or published, and goes only through
  `applyClean` (`git worktree remove` without `--force`; the branch stays). **Only a worktree agentistics made goes**: when it
  runs `git worktree add` (the control center's new worktree, the `ambiente` flow) with `docker-env` on, it leaves a mark in the
  worktree's private git folder (`agentop-worktree.json`: path and inode). One made by hand, or by an assistant, has no mark
  and always stays, wherever it sits. A session kept by a gate is asked about
  again after 6 h. Before a volume goes, `scratch` is copied to `<data dir>/docker/snapshots` and the copy is verified
  from disk; no verified copy, no removal.
- `agentop env clean <session>` answers what would go and what keeps it; `--apply` may come before the handback, never
  before the work is committed and on the remote. `agentop env status --session <id>` says where it stands.
- **The main checkout** is never cleaned: the Docker of a session that worked there goes only after the same questions are
  asked of that folder (saved, pushed, nobody and nothing working in it). When the folder is GONE nothing proves the work
  was saved: what Docker still holds stays (`pasta_ausente`), and with nothing left only the ledger row is closed.
- **A container is removed by the id Docker reports for exactly our attempt's labels**, never by name; a name already taken
  by somebody else's container is left alone. An install's reservation belongs to its process and ends with it; one that
  names nobody (an older version wrote it) is held whatever its age, as `reserva_sem_dono`, until the next
  `agentop env install` of that session takes it over.
- **What stayed is history too**: a refusal of the sweep or of a request is a record like any other, once per reason, so
  the CLI, the API and the screen show why.
- Inside a throwaway the sweep only looks.

## The image catalogue

`ENV_IMAGES`: a fixed list, pulled **only by digest**, each entry with `source` and `verifiedAt` (an entry without them
fails `catalogProblems`, the `MODEL_PRICING` rule). No build ever runs on a user's machine. A repo's `env.yml` may only
choose a **key**; a digest or `FROM` of its own is refused.

## S2: one disposable container per command (`packages/server/server/docker-env/`)

Still behind `docker-env`, and only when `decideEnvBackend` answers `docker` (a person or leader ran
`agentop env use docker`). `agentop run --rm -- <cmd>` then runs `<cmd>` in a container created for it alone:

- **create → inspect → start.** `docker create` (never started) with `--network none`,
  `--entrypoint /opt/agentistics/exec-wrap` (the image's ENTRYPOINT never runs), `--user <uid>:<gid>`, `--read-only`,
  `--cap-drop ALL`, `no-new-privileges`, `--memory M --memory-swap M`, no port, no Docker socket, env from a positive
  list via `--env-file` (deleted after create). `docker inspect` is then checked against the plan
  (`inspect-check.ts`); any difference ⇒ removed by id, refused. `argvRefusal` (`docker-argv.ts`) guards EVERY docker
  call: no `build`/`buildx`, no prune, no `network`, no published port, no socket.
- **Images** only from `ENV_IMAGES`, by digest; `image inspect` must carry the catalogue digest and an empty ONBUILD.
  `.agentistics/env.yml` may only pick a key (`env-profile.ts`); a digest, tag, `FROM`, `build:` ⇒ namespace + sentence.
- **State outside the worktree** lives in two volumes mounted by sub-path only: `scratch` (HOME, `/tmp`,
  `node_modules/.cache`, `.vite`) and `nm-g<gen>` (each `node_modules`, read-only except in `agentop env install`).
  `/tmp` therefore survives `--rm`, a killed launcher and an OOM.
- **Identity** (`session-proof.ts`): a session's volumes are used only when the launcher DESCENDS from the session's
  root pid (tmux pane, or `structured/<id>/relay.pid`); otherwise the run gets throwaway volumes, removed after.
- **Volumes** are proven ours (`volume-identity.ts`): no such name before, our labels + fresh `CreatedAt` after, a
  marker at the root read back. A pre-existing name ⇒ `volume_preexistente`; foreign labels ⇒ `volume_nao_nosso`.
- **Credential files of the worktree** (`masks.ts`): untracked and ignored ones are hidden (a file reads as empty,
  `.ssh/` and `.aws/` as empty folders). A committed key stays visible inside the container: it is repo content, the
  same anyone who clones the repo gets.
- **Kill**: `docker kill --signal TERM`, 8 s, `docker kill`, then `docker rm -f`. SIGTERM, SIGINT and SIGHUP are
  caught before the first container exists (`signal-latch.ts`), so one created and never started is removed too, and
  `agentop heavy --term-grace` lets the launcher finish that cleanup. The TTL is also applied inside (`timeout`), so
  a launcher killed with SIGKILL still ends the command. A disk watchdog (15 s) stops a command over its ceiling and
  says the overshoot.
- **`agentop env install`** (`env-install.ts`): download with `--ignore-scripts` through the egress proxy
  (`egress-proxy.ts`, CONNECT :443 to allowed registries, every resolved address public and not the host's), worktree
  read-only, then the lifecycle scripts offline. Ledger: `<dataDir>/docker/ledger.json`.
- **Options the container does not honour** (`--ro-bind`, `--pass-fd`, `--memory-max`, `--keep-env`, `--no-netns`,
  `--port-offset`) keep the run in the namespace, with a line naming the option. `--serve` and `--artifact` runs never
  go to the container.
- Not in this slice: `--serve` in a container (stays on the namespace), install grants, the git view (needs an image
  with git, S1b).
