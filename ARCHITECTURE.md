# Dandori architecture

This map is drawn from the code as it is (D48). It covers the processes, the modules and what each one owns, which modules may depend on which, how data flows, where each kind of truth is kept, and how every long-lived resource starts and ends. Update it in the same change when you move any of these.

## Processes

| Process | Started by | Lives for | Code |
|---|---|---|---|
| Dashboard server | `node server.js`, or in-process by the desktop app | until quit | `server.js`, `lib/` |
| Desktop shell | `electron .` / `Dandori.exe` | until quit (or in the tray) | `electron/main.js`, `electron/feed.js`, `electron/preload.js` |
| Agent host | the server (`lib/runner.js`), detached | survives server restarts; restarted only to update it | `host/agent-host.js` (+ `codex-driver.js`, `agy-driver.js`, `provider-guard.js`), copied to `<data>/bin` |
| Agents | the agent host (dashboard-launched), or the user's own terminal | per session | Claude Code, Codex, Antigravity |
| MCP board server | each agent, from its MCP config | per agent | `mcp/board-mcp.js` (copied to `<data>/bin`) |
| Inbox hook | Claude Code hooks | one call | `hooks/inbox-hook.js` |
| CPU helper | `lib/cpulimit.js`, live port only | with the server | `lib/cpu-helper.ps1` |
| Short-lived children | various | one call | `git`, `powershell` (secrets, conhost listing), `tailscale`, `whisper-cli`, `taskkill`, test commands |
| Terminals | `lib/ide.js` over node-pty | until the terminal, page or server closes | `powershell.exe` / `$SHELL` in a ConPTY |

Ports: dashboard `PORT` (4317 live), agent host `DEVBOARD_HOST_PORT` (4319 live), Claude connector `DANDORI_CONNECTOR_PORT`. The server talks to the host over localhost with the secret in `<data>/host.token`. Agents reach the board only through the server's HTTP API (via the MCP server and the hook); only the server writes board files.

## Modules and what they own

Layers, top to bottom. A module may require modules in its own layer or below, never above.

1. **Shells**: `electron/main.js` (window, tray, startup, notifications; owns no data except `<data>/window.json`), `public/` (single-page UI; owns only view state and per-device preferences in `localStorage`).
2. **HTTP and orchestration**: `server.js` decides who may call what, routes every API, builds `/api/state`, and runs the periodic work (git refresh, prod, budget, refill, update check). `lib/http.js` holds its plumbing (JSON replies and bodies, the `/api` router, static files and bundled front-end libraries) with no access policy of its own. Feature modules attach through `attach(ctx)`: `lib/ide.js` (IDE mode) and `lib/lead.js` (project Leads). They get a context object (`route`, `server`, `G`, `liveAgents`, `authorizeUpgrade`, ...) and never require `server.js`.
3. **Domain modules** (they own a subsystem's rules and state):

| Module | Owns |
|---|---|
| `lib/store.js` | board files and the global file: projects, directives, systems, tasks, issues, events, inbox, file claims. Writes through `lib/persist.js`. |
| `lib/settings.js` | app settings (`appSettings` in the global file): defaults on read, only known keys and valid values on save |
| `lib/board-tools.js` | the board tools agents call through the MCP server, and the task brief an agent starts with (`server.js` decides who is calling and which project) |
| `lib/prods.js` | auto-prod decisions (pure; `server.js` sends the note and saves the state) |
| `lib/host-restart.js` | restarting the agent host when idle, then sending each agent its carry-on note |
| `lib/suggest.js` | reply suggestions (one quick model call per finished turn, cached by turn in `<data>/suggest`) |
| `lib/usage-history.js` | `<data>/usage-history.jsonl`, the only reader and writer; samples past `KEEP_DAYS` move to the archive file at start |
| `lib/agents.js` | the live session registry (from `~/.claude/sessions`), transcript index, health, history |
| `lib/runner.js` | the agent host's lifecycle and the client for it; board side effects of runs |
| `lib/accounts.js`, `lib/lead-accounts.js`, `lib/providers.js`, `lib/usage.js`, `lib/budget.js`, `lib/refill.js` | accounts and keys, providers, plan usage, budget pacing, resume after limits |
| `lib/cpulimit.js`, `lib/halt.js` | agent process containment, the CPU limit, the kill switch |
| `lib/git.js` | read-only git inspection and its caches (snapshot, worktrees, conflicts) |
| `lib/connector.js` | the Claude connector (off by default) |
| `lib/remote.js` | phone access: request classification, pairing, device keys, Tailscale serve |
| `lib/voice.js` | whisper.cpp set-up and transcription (`<data>/whisper`) |
| `lib/update.js` | release check and installer download (desktop app) |
| `lib/ide.js` | IDE routes: files, search (worker thread), read-only git, presence, terminals |

4. **Pure view logic** (no I/O; the caller passes data in, so the rules are tested): `lib/attention.js` (attention feed, grouping, counts), `lib/review.js` (validation queue, stage rules), `lib/efficiency.js` (output against effort), `lib/directives.js` (directive versions; reads copies from disk), `lib/commits.js` (commit log and diffs through `lib/git.js`), `electron/feed.js` (which desktop notifications a feed calls for).
5. **Utilities**: `lib/persist.js` (atomic JSON writes with fsync; reads where only a missing file means empty and an unreadable one is kept and reported; append-only JSONL archives), `lib/secret.js` (DPAPI), `lib/node-runtime.js` (which Node runs helper scripts), `lib/download.js` (download with hash, back-pressure, stall timeout).

Dependency edges between modules, checked: `store, suggest, usage-history, voice → persist`; `settings, board-tools, remote, accounts, agents, runner, usage → store`; `review → attention` (stageSince), `commits → git`, `voice → download`, `accounts → secret`, `runner → node-runtime`, `providers → host/provider-guard` (shared file, standalone by design). `electron/main.js → server.js` (loads it in-process) and `→ lib/persist.js` (window placement). There are no circular requires among these modules.

## Data flows

- **Board change**: an agent's MCP tool call → `mcp/board-mcp.js` → HTTP `/api/...` → `server.js` (caller and project) → `lib/board-tools.js` → `lib/store.js` → `lib/persist.js` (atomic write, fsync) → next `/api/state` poll → UI.
- **UI state**: `public/app.js` polls `/api/state` every 2.5 s (plus `/api/projects/<id>` for an open project). `/api/state` is assembled per request from in-memory state: store, agents, runner, git cache, usage, attention.
- **Agents**: `lib/agents.js` reads `~/.claude/sessions` and transcripts incrementally. Dashboard-launched agents run in the host, and the server polls it (`lib/runner.js`, every 1 s).
- **Git**: `server.js` refreshes each project's snapshot every 20 s (`lib/git.js`, cached by sha). The mock measures about 115 git processes a minute idle and about 233 a minute with a page open (scripts/_qa/perf.js).
- **Messages to agents**: the dashboard queues them in the global inbox (store), and `hooks/inbox-hook.js` delivers them on the agent's next hook event. Host-run agents get them through the host.
- **Desktop notifications**: `electron/main.js` polls `/api/notify-feed` (one request at a time, 5 s apart) → `electron/feed.js` decides → native notification and tray.
- **Phone**: Tailscale serve → server. `lib/remote.js` classifies each request as local or remote, and remote requests need a paired device cookie. Terminals are refused remotely.

## Sources of truth

| Fact | Authoritative source | Copies (derived, may lag) |
|---|---|---|
| Board (tasks, issues, directives, systems) | `<data>/projects/<id>.json` via `lib/store.js` | `/api/state`, `/api/projects/<id>` |
| Projects, settings, inbox, file claims, remote devices | `<data>/global.json` via `lib/store.js` | |
| Live Claude sessions | `~/.claude/sessions/*.json` + process liveness | `lib/agents.js` registry |
| Dashboard-launched runs | the agent host (`<data>/host-runs.json` is its own record) | `lib/runner.js` cache |
| Accounts and keys | `<data>/accounts.json` (keys encrypted with DPAPI on Windows) | |
| Git state | the repositories | `gitCache` in `server.js` (20 s), `lib/commits.js` log cache (15 s), `lib/ide.js` repo-top cache (30 s) |
| App settings | `appSettings` in `<data>/global.json` via `lib/settings.js` | `/api/state.app`, the desktop app's copy from `/api/notify-feed` |
| Usage history | `<data>/usage-history.jsonl` (+ `.archive.jsonl`) via `lib/usage-history.js` | |
| Reply suggestions | `<data>/suggest` via `lib/suggest.js` (a cache; safe to lose) | |
| Voice set-up | `<data>/whisper/` and its `settings.json` (via `lib/persist.js`) | |
| Window placement | `<data>/window.json` | |

## Lifecycles

| Resource | Created | Released |
|---|---|---|
| Agent host | `lib/runner.js` when it is missing or outdated (detached) | stays up across server restarts by design; replaced on update when idle (`lib/host-restart.js`, one timer, disarmed by the kill switch) |
| Periodic work in the server | module load (`setInterval(...).unref()`) | process exit. One set per process: `server.js` is loaded once (`require` cache), and the desktop app does not load it when another server already answers on the port. |
| Desktop feed poll | `app.whenReady` | chained `setTimeout`, ends with the process |
| Terminal (pty) | WebSocket `open` message (max 12 per socket) | `kill` message, socket close or error (`pty.kill()` closes the pseudoconsole and every process attached to it), or the shell's own exit. On Windows, the conhost ConPTY leaves after a self-exit is matched at spawn (batched by creation time) and ended. On server exit the OS closes the pseudoconsoles, which ends what runs in them (`test/ide-term.test.js`). |
| Search worker | each `/api/ide/:pid/search` | finishes, 10 s timeout, or the oldest is stopped when more than 2 run |
| Transcription (`whisper-cli`) | `/api/voice/transcribe`, one at a time (queue) | exit, or killed after 180 s |
| Downloads (voice, update) | user action | done, error, or 60 s without data (`lib/download.js`); partial files removed |
| Short children (`git`, `powershell`, `tailscale`) | per call | `execFile` timeouts (8 to 30 s) |
| Agent processes | the host, or the user | stop/shutdown (`taskkill /T`), kill switch (`lib/halt.js`, `lib/cpulimit.js` containment) |

## Telemetry

`scripts/_qa/perf.js` measures a checkout on the D25 mock: start-up, `/api/state` latency and size, server and host CPU and memory idle and with a page polling, the server's process tree, child processes started per minute by command, and `npm test` time. Results are measured, not estimated. Compare branches with `--app <checkout>`.
