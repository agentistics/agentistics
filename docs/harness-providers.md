# Custom providers in Usage → Accounts

OpenCode and Hermes accept an OpenAI-compatible service from the custom-provider window. The Address step collects its name, base URL and optional key. LiteLLM and OmniRoute presets fill the name and local address; change the address for a remote proxy. A key is required only when the service requires one and is sealed in the vault when saved.

After discovery, step 2 (Models) keeps the address fields visible above the discovered models. Select the models and default, or use “Add a model by name” for an alias the service does not list. “Test and save” proceeds to the connection result; “Back” returns to Address. Editing the address or key requires discovery again before saving. The window uses the shared fields, model picker and dialog actions; on phones the primary action appears above Back.

## Sign-in, logos and keys (engine-api 1.33)

Missing provider logos have a bounded six-hour negative cache. Both positive hits and unexpired negative hits answer from memory without spending the API rate budget; first-time and expired misses remain limited. Missing-logo responses carry a browser cache lifetime capped at the remaining negative-cache TTL. The global response policy preserves bounded public cache headers only for valid logo GET 200/404 responses; other API responses retain `no-store`. The shared provider logo component falls back immediately on an image error (including 404/429) and remembers failed URLs until the page reloads, so reopening a provider window does not retry them.

A provider that signs in with an account (OAuth) opens its sign-in page from a link the person clicks after "Sign in with …" starts the flow; the screen never opens a window by script. Provider logos come from models.dev, fetched by the local server and kept in a bounded in-memory cache (a restart fetches them again). The keys of an OpenCode/Hermes session reach only that child's environment: a terminal pane exports them from its private self-deleting launcher, a structured child's relay receives them in its own environment (`relayEnv`), never in `launch.json`. The route and the env helper write no file of their own (the delivery guard, `doors.lint`).

The structured relay redacts every stdout line of an OpenCode/Hermes child before recording or forwarding it: the exact key values (also `\uXXXX`/`\/`-escaped, inside JSON encoded twice, and their base64/base64url forms) and known credential shapes. A key split across streaming deltas is caught by holding a line while the end of a field is the start of a key (bounded, flushed when idle). Known limits: the terminal (TUI) pane in tmux and the harness's own files do not pass through this redactor, and a base64 key split across deltas is only held by its prefix. A plain-text copy for the terminal is written only when a person turns "Use outside agentistics" on, sees the unencrypted warning and types the key in that same window.

## OpenCode providers as account rows

Usage → Accounts lists each provider configured in OpenCode (its own auth file plus the connections made here) with the balance the provider reports; `agentistics_harness_providers` with `what: "opencode"` answers the same from the same two routes (ids, labels, amounts, status codes; never a key). Provider rows are informative: they have no **Agents** switch of their own until routing exists per provider — the switch on the OpenCode account row is the one that is real.

## Assistants that are not installed

An assistant whose CLI is not on this computer has no account row, no plan or limit row for agents, no sign-in button, and a spawn naming one of its accounts is refused. Saved accounts and plans are kept and return on reinstall. When the check itself cannot run (no directory of the search path exists), rows stay, marked "install not checked", and agents are routed to none of them.

The catalog preserves that third state as “install not verified” (“instalação não verificada”): it offers no install, sign-in or uninstall action until detection succeeds. Creating an account requires a positively verified installation, just like the sign-in offer; an unknown installation returns 409 before any account directory or login process is created.
