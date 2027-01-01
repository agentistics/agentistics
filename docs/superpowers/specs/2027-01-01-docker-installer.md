# DOCKER.4 — the installer that installs, and the container a session runs in

Status: design, 2027-01-01. Task `t-e1dea7cd6f`, subtask `s-6ac819acf2`. Phase 1: no production code. The owner picks
option A or B; implementation follows. Everything here stays behind the experimental `docker-env` flag.

Frames (1280 / 390, dark / light) and the prototype source: workspace `leader/artifacts/docker4-instalador/`. The prototype
renders the app's real components with fake data and runs nothing.

Items marked **[verify]** are expectations not yet measured. Each needs a check in phase 2 before code depends on it.

## 1. What changes

Today "Install Docker" opens instructions (`InstallGuide`, `installHint`). The owner asked for a button that installs, with live
logs, a wizard, a progress bar, and the password asked once. After it ends, Docker is already chosen for agents.

The card lives in the existing Hardware surface (`HardwareBody`, shared by `HardwarePanel` and `HardwareModal`). The session-list
offer and Settings → Environment open the same job. The built-in isolation is never named on screen.

## 2. One recipe per system

| System | Recipe | Permission | Used by agents afterwards |
|---|---|---|---|
| Linux | Docker's official apt/dnf repository | password field, `sudo` | yes |
| WSL2 | the same, **inside** WSL; turns systemd on if it is off | password field, `sudo` | yes |
| macOS | Colima + Lima + Docker CLI in the user's own folder | none | not until validated (§8) |
| Windows | Docker Desktop through winget | UAC, or none with a per-user install **[verify]** | not until validated (§8) |

### Linux and WSL2

- **Official repository, not the `get.docker.com` script.** The script is a moving target run as root, and on WSL it stops to
  recommend Docker Desktop and sleeps 20 s (read on 2027-01-01). Our recipe is the documented repository setup, with the signing key checked
  against a fingerprint pinned in the binary: apt `9DC8 5822 9FC7 DD38 854A E2D8 8D81 803C 0EBF CD88`, rpm
  `060A 61C5 1B55 8A7F 742B 77AA C52F EB6B 621E 9F35`. Both were read from download.docker.com; compare them with a second source before shipping.
- Packages: `docker-ce`, `docker-ce-cli`, `containerd.io`. On Ubuntu 26.04 that is 66 MB to download and about 250 MB installed.
- Checked and published there today: Ubuntu 22.04, 24.04, 25.04, 25.10, 26.04; Debian 12, 13; Fedora 42 to 45. A distribution without a
  Docker release gets the current instructions, with a sentence saying why. We never guess a neighbouring release.
- Another Docker (`docker.io`, podman-docker, snap) already present: the check step stops and names it. Nothing is removed for the person.
- Service: `systemctl enable --now docker`.
- **Access without logging out.** Joining the `docker` group does not reach a server that is already running: its user manager keeps
  the old groups, and restarting that would end every session. So the recipe joins the group **and** adds
  `/etc/systemd/system/docker.socket.d/agentistics.conf` with `SocketUser=<user>`, which grants the same access now **[verify]**.
- **WSL without systemd.** `[boot] systemd=true` is merged into `/etc/wsl.conf` after a copy of the file. WSL must restart before it
  applies, and that closes everything in WSL, agentistics and its sessions included. The wizard says so, defaults to "Restart later", and
  the job resumes by itself after the restart. Microsoft requires WSL 0.67.6 or newer for this.

### macOS: Colima

Docker Desktop needs a paid subscription in larger companies (over 250 employees or US$ 10 million a year), and its terms must be accepted by the
person. Colima is MIT-licensed and runs without a window. We download three pinned files (Colima, Lima, Docker CLI), verify each
SHA-256, and keep them under the agentistics data folder. That needs neither Homebrew nor an administrator **[verify]**, so the `osascript`
administrator prompt in the brief is not used. If a later step does need it, that native prompt is the only one allowed; never our own field.
Default machine: 2 CPUs, 2 GB memory, up to 100 GB disk. Older macOS versions that cannot run it get the instructions.

### Windows

`winget install --exact --id Docker.DockerDesktop`, with Windows showing its own prompt. The licence is accepted by the person: a checkbox
with a link, and only then is the accept flag passed. Turning WSL 2 on for the first time needs an administrator and may need a restart.

## 3. The password

Linux and WSL2 only.

1. The field posts raw bytes to `POST /api/env/install/password`, accepted only while that job waits for it. Not JSON, so the server never
   makes a string of it. The buffer is overwritten once written. The browser field is cleared on send; its memory cannot be wiped.
2. **One** process: `sudo -S -k -p '' -- /bin/sh -c '<constant script from the binary>'`. The password is the first line of stdin.
   `-k` with a command ignores any cached permission; `sudo -k` runs again at the end.
3. The same stdin then stays open as the control channel. Children get `/dev/null`, so none can read it.
4. Never in argv, environment, a file, the job record, the audit log or the journal. `sudo` does log the command line, which is a
   constant. Output still passes an exact-match redaction before it is stored or sent.
5. The root script is never read from a path the user can write: an agent running as the same user could replace it. Downloads go to a
   directory created by root.

**Wrong password:** each attempt is a new process, three in total, and the screen says how many remain. After three the job ends and nothing was
changed. "Not an administrator" is a different answer and is never counted as a wrong password. If no password is needed, the step passes by itself.
Ubuntu 26.04 ships `sudo-rs`; its exact `-S`/`-k` behaviour, byte-by-byte stdin reading and messages are **[verify]** beside classic `sudo`.

**Limit, stated:** an agent runs as the same user. With Docker on, any program of that user can become administrator. The first screen
says this before the button.

## 4. Who may start it

Stricter than `/api/env/use`, where a verified leader may write:

- the **person** proven by the socket (`identifyCaller`), by process or by the WSL relay. A session, leader included, is refused;
- **never remote**, even with the owner's grant: a phone or Tailscale sees the state and "Install on this computer";
- Host and Origin name this machine, and the exposure profile allows `localShell`.

`identifyCaller` needs `/proc`, so on macOS and Windows it answers `unknown` and every install would be refused. A caller reader for each is a
prerequisite of those slices. We do not loosen the rule.

## 5. The job

One per machine, owned by the server, not by the tab. Closing the page or the dialog does not stop it.

`check → allow → download → install → service → test`

| Step | Real progress source |
|---|---|
| check | its own items: system, free space, network, other Docker |
| allow | none; waits for the person |
| download, install | apt's status descriptor; dnf gives package counts **[verify]** |
| service | its own items |
| test | `docker run --rm hello-world` by pinned digest, image removed, then `envBackend.all = docker` |

The bar shows the current step only. There is no overall percentage and no invented time: the step list already says how far it is. Where a
source gives no number, the bar moves by completed items.

"Enable" uses `applyEnvChoice`, as the person who pressed the button. A narrower choice already made for a project or session is kept.

**Stop.** Our user cannot signal a root process, so stop is a word on stdin; closing stdin means the same, which covers a server that dies.
The script obeys between actions: a download stops at once, a package being configured finishes first. The screen says "Stopping" meanwhile.
The root part runs in its own systemd scope where possible, so restarting agentistics cannot cut `dpkg` in half **[verify]**.

**Resume.** `env-install.json` (0600) keeps the step, outcome and time, never output or password. "Try again" re-runs the check and skips what is already
true. An interrupted package setup is repaired with `dpkg --configure -a` first.

**Left behind when stopped:**

| Stopped in | Stays |
|---|---|
| check, allow | nothing |
| download | repository file, key, package cache (reused by the next try) |
| install or later | Docker itself, installed but not chosen for agents; the card offers to finish |

**Live log.** `GET /api/env/install/stream`, an SSE route with event ids, added to the tab's existing stream socket (`MUX_EXACT`). A reconnect gets a
snapshot and continues. The last 500 lines stay in memory, and the redacted log goes to `env-install.log` (0600) for "Copy log".

## 6. New doors

| Route | Who |
|---|---|
| `GET /api/env/install`, `GET /api/env/install/stream` | any local caller with the capability |
| `POST /api/env/install` (start, retry), `/password`, `/stop` | the person, on this computer |

- All under the existing `/api/env` → `localShell` prefix.
- Two new modules: a pure planner (recipe, steps, parser) and one runner holding the only spawn and file writes.
- `doors.lint`: that runner's spawn and writes are added to the pinned inventory with the reason, as one class. No existing site changes.
- `guard-security-mutants`: one mutant per rule, each of which must turn a test red: accepting a session, accepting a remote peer, password in
  argv, password in the log, script from a file, a fourth attempt.
- MCP and CLI: both can **read** the job. An agent cannot start it. `agentop env install` is already taken (project dependencies), so the
  terminal verb would be `agentop env setup`, where `sudo` asks in the terminal itself.

## 7. The container a session runs in

### What exists

With Docker on, the assistant itself does not run in a container. Each test or build gets its **own** container, created and removed with that
command; the session keeps two volumes and a ledger entry between commands. So the icon means "this session has a Docker environment":

| Icon | Meaning |
|---|---|
| blue, filled | a command is running in a container now |
| blue, outline | the environment exists, nothing is running |
| blue during cleanup | being removed |
| orange | kept: the cleanup was refused or did not finish |
| no icon | default isolation, or already removed (the header keeps it, to open the report) |

It replaces `DockerChip`'s text in the header and appears on sidebar rows and Home cards. Warnings that chip carries today without an
environment (Docker stopped, no image) move to the Docker card.

### Lifecycle percentage

Nobody knows when a session will end, so a percentage cannot advance while it works. The rule:

`created 25 → running 50 (holds) → cleanup 50 + cleanupProgress / 2 → removed 100`

Cleanup reuses `cleanupProgress` and the `STEP_TEXT` steps already on screen. The dialog explains why it holds at 50%. The current command has a real
limit (its TTL), shown as time.

### Where each fact comes from

| Fact | Source today | Missing |
|---|---|---|
| created at | ledger `SessionEntry.createdAt` | expose it |
| current command, its start and limit | ledger `execs`: `startedAt`, `ttlSec` | expose it |
| memory and its limit | `docker stats` in `hardware-probe.ts`; limit in `ExecRecord.memoryBytes` | join to the session by label |
| CPU | same `docker stats` | **no CPU limit exists**: `docker create` passes no `--cpus`. Until it does, the cap shown is the machine's cores |
| processes | nothing | `docker top`; `top` and `stats` are not in `docker-argv.ts`'s allowed list |
| volumes and size | ledger `volumes`; `volumeSizes` (`docker system df -v`) | slow command: read when the dialog opens, cached |
| disk limit | `SESSION_DISK_MAX_BYTES`, 4 GB | expose it |
| network | always `--network none` | nothing |
| image | catalogue key | expose it |
| phase | `environmentNow` + last cleanup record | expose it per fleet row |

`readStates` describes the default isolation's runs, not containers, so it feeds nothing here. It is the source for the separate "how many
environments are up" item.

- The icon reads the ledger through the fleet row: no Docker call per row.
- `GET /api/env/container?session=<id>` serves the dialog, every 3 s while it is open only. MCP: the same fact in `agentistics_env_status`.
- A figure Docker does not return is shown as N/A, never zero. Command lines are redacted like every other log.

## 8. The two options

| | A | B |
|---|---|---|
| Installer | a dialog; steps on the left, current step on the right; "Continue in background" | inside the Docker card in Hardware; the current step opens in place |
| Icon | icon only | icon plus live memory (or cleanup %) |
| Details | one column; "What it is using" is folded | two columns, everything visible |
| Strong point | hard to miss, same from every entrance | no overlay; the person keeps working |
| Weak point | covers the screen until sent to the background | long inside a narrow panel; other entrances must open Hardware first |

**Recommendation: A for the installer, A for the icon, B for the details.** Installing is rare and needs attention at the password. The
list stays quiet. Somebody who clicks the icon wants the numbers without a second click. The parts are independent, so mixing costs nothing.

Real components used: `ConfirmModal`, `DialogActions`, `Button`, `FieldInput`, `ScopeNote`, `SettingsCard`, `Pill`, `ProgressBar`,
`HarnessJobLog`, `.env-steps`, `CleanupSteps`, `Disclosure`, `IconButton`, `RoleChip`, `SessionRow`, `SessionFacts`, `HardwarePanel`,
`HardwareModal`. New: the container icon. `HarnessJobLog` must follow its last line, which it clips today when lines wrap.

## 9. Slices

1. Job, Linux and WSL2 recipes, doors, tests with fake `sudo`/`apt`/`docker`; security QA by another model.
2. Installer screen (chosen option), frame-by-frame comparison with the prototype.
3. Container facts, icon and dialog.
4. macOS, after its caller reader and a real Mac validation.
5. Windows, the same.

No test installs Docker on a real machine. The **[verify]** items of §2, §3 and §5 need one disposable virtual machine per distribution family before slice 1 is released.

## 10. Open decisions

1. A or B, for each of the three parts.
2. macOS and Windows: keep showing instructions until validated (recommended), or install and leave Docker unused meanwhile?
3. Add a CPU limit per container? Recommended, together with the machine-wide limit item.
4. Is a disposable VM available for the **[verify]** items?
