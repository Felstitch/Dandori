# Other model providers and multiple accounts

Directive from the user, 2026-12-19. Starts after, or alongside, the mobile overhaul.

## Providers

- Add OpenAI (Codex), Google Antigravity and OpenRouter alongside Claude.
- **Grok / xAI: hard-coded refusal.** Dandori must refuse to add or run any
  Grok or xAI provider, model or endpoint, with a clear message. This is a
  deliberate product decision by the user, not a missing feature.
- Several accounts per provider. The user has today:
  - Claude: a personal Ultra account (the current one) and a business account in an org.
  - Codex (OpenAI).
  - Antigravity.
  - OpenRouter (pay per use).

## Usage meter

The meter must compress to fit all accounts:

- One row per account, provider and account name on the left.
- The 5-hour and weekly bars sit side by side in two columns on that row.
- OpenRouter has no usage limit: instead of bars, show running cost for the
  last 5 hours, the last week, and total spent.
- Where a provider does not expose its limits, show "unknown"; never invent values.

## Open questions to verify before building

- How each provider's agent runs (Claude Code CLI, Codex CLI, Antigravity's
  agent interface, OpenRouter through an OpenAI-compatible or Claude-compatible
  client) and what Dandori's agent host must do differently for each.
- Whether Codex and Antigravity expose 5-hour and weekly limits in a readable form.
- Running several Claude accounts side by side, likely one config folder
  (`CLAUDE_CONFIG_DIR`) per account.
- Credentials stay on the user's machine, never in the repo or logs.

## Findings (T43, 2026-12-19)

Research only; no product code changed. Sources are official docs unless marked
"third-party" or "local check" (run on the user's machine, without reading or
printing any secret). Anything not confirmed is marked **unknown**.

### Summary

| Provider | Headless runner | Permission relay to Dandori | 5-hour / weekly limits readable | Several accounts |
|---|---|---|---|---|
| Claude | `claude -p` stream-json (today) | Yes (`--permission-prompt-tool stdio`) | Yes, per config folder (undocumented endpoint, used today) | Yes: one `CLAUDE_CONFIG_DIR` per account |
| Codex | `codex app-server` (JSON-RPC over stdio) or `codex exec --json` | Yes with app-server (approval requests); no with `exec` | Yes: `account/rateLimits/read` (ChatGPT sign-in), also in local session logs | Likely: one `CODEX_HOME` per account (implied by docs, not stated) |
| Antigravity | `agy -p` with stream-json input and output | **No**: headless soft-denies anything needing approval | Yes: `agy usage --json` | **Unknown**: no documented config folder override |
| OpenRouter | No own agent; drive Claude Code or Codex with an OpenRouter key | Same as the client used | No limits; spend from `/api/v1/key` (UTC day / week / month, total) | Yes: one API key per account |

### Claude (several accounts)

- `CLAUDE_CONFIG_DIR` moves settings, session history, plugins and `.claude.json`
  into the given folder, and `.credentials.json` too; on macOS it keys the
  Keychain entry to that folder. `child-logs/` stays in `~/.claude`.
  Sources: <https://code.claude.com/docs/en/claude-directory>,
  <https://code.claude.com/docs/en/iam>, <https://code.claude.com/docs/en/settings>.
- Local check (Claude Code 2.1.352, Windows): `claude auth status` (JSON) reports
  `configDirectory` and `projectsDirectory`; with an empty temporary
  `CLAUDE_CONFIG_DIR` it reports `loggedIn: false` and creates `.claude.json`
  inside that folder. So each folder is its own login. Source for the command:
  <https://code.claude.com/docs/en/cli-reference>.
- Credentials: Windows and Linux in `<config dir>/.credentials.json`; macOS in the
  Keychain (file only as a fallback). Source: <https://code.claude.com/docs/en/iam>.
- Other auth routes, in precedence order: cloud provider vars,
  `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_API_KEY`, `apiKeyHelper`,
  `CLAUDE_CODE_OAUTH_TOKEN` (one-year token from `claude setup-token`, needs a
  Pro, Max, Ultra, Team or Enterprise plan), then the `/login` subscription.
  Source: <https://code.claude.com/docs/en/iam>.
- How `lib/usage.js` reads limits today: it reads `claudeAiOauth.accessToken`
  from `<CLAUDE_CONFIG_DIR or ~/.claude>/.credentials.json` and calls
  `https://api.anthropic.com/api/oauth/usage` (the endpoint Claude Code itself
  uses; not a documented public API). The path is fixed once at module load from
  the dashboard's own environment and there is one cache, so it serves exactly one
  account. It works per config folder if the folder becomes a parameter with one
  cache per folder. It does not work on macOS, where the token is in the Keychain.
- Documented alternatives for limits: the status line JSON has
  `rate_limits.five_hour` / `seven_day` (`used_percentage`, `resets_at`), but only
  for Pro, Max and Ultra and only after the first reply in a session. Team and
  Enterprise are not listed. `/usage` is interactive only. Source:
  <https://code.claude.com/docs/en/statusline>.
- **Unknown**: whether the usage endpoint returns 5-hour and weekly limits for an
  organisation business account (Team or Enterprise). Show "unknown" until seen.
- Other places in Dandori that assume one config folder (must take a list for
  multi-account): `lib/agents.js` (transcripts and `sessions/` from one
  `CLAUDE_DIR`), `server.js` `setupStatus()` (reads `~/.claude/settings.json` and
  `~/.claude.json` directly), the inbox hook (installed into one
  `settings.json`). `mcp/board-mcp.js` already follows `CLAUDE_CONFIG_DIR` from its
  own environment.

### OpenAI Codex

- Local check: Codex CLI `0.178.0-alpha.5` ships inside the Codex desktop app
  package, `C:\Program Files\WindowsApps\OpenAI.Codex_<version>_x64__2p2nqsd0c76g0\app\resources\codex.exe`.
  Two versions are present side by side, so the path changes with updates and is
  not on `PATH`. `codex login status` reports "Logged in using ChatGPT".
- `codex exec` runs non-interactively; `--json` prints JSONL events
  (`thread.started`, `turn.started`, `turn.completed`, `turn.failed`, `item.*`,
  `error`). Follow-ups need a new process: `codex exec resume <id> "<prompt>"`.
  Default sandbox is read-only; `--sandbox workspace-write` allows edits. No
  permission relay in this mode. Source:
  <https://learn.chatgpt.com/docs/non-interactive-mode.md>.
- `codex app-server` (stdio, newline-delimited JSON-RPC) is the long-lived
  interface used by rich clients: `initialize` then `initialized`,
  `thread/start`, `turn/start`, `turn/interrupt`, and server-to-client approval
  requests (`item/commandExecution/requestApproval`,
  `item/fileChange/requestApproval`, decisions `accept`, `acceptForSession`,
  `decline`, `cancel`). Some methods need `capabilities.experimentalApi`; the CLI
  labels the whole command "[experimental]". Source:
  <https://learn.chatgpt.com/docs/app-server.md>. Local check:
  `codex app-server generate-json-schema` lists `thread/start`, `turn/start`,
  `turn/interrupt`, `account/rateLimits/read` and `account/rateLimits/updated`.
- Limits: `account/rateLimits/read` returns `primary` and `secondary` windows with
  `usedPercent`, `windowDurationMins`, `resetsAt` (Unix seconds), plus credits;
  `account/rateLimits/updated` pushes changes. These are ChatGPT plan limits.
  Source: <https://learn.chatgpt.com/docs/app-server.md>. Local check: session logs
  `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl` contain `token_count` events with
  `rate_limits.primary` (`window_minutes: 300`) and `rate_limits.secondary`
  (`window_minutes: 10080`), each with `used_percent` and `resets_at`; so the
  5-hour and weekly bars can also be read passively. The log format is not
  documented.
- API-key sign-in uses API pricing instead of plan credits; whether it has 5-hour
  or weekly windows is **unknown** (not stated). Source:
  <https://learn.chatgpt.com/docs/auth.md>.
- Accounts: state lives under `CODEX_HOME` (default `~/.codex`): `config.toml`,
  `auth.json` (or the OS keyring, per `cli_auth_credentials_store`), sessions.
  Separate `CODEX_HOME` folders per account are implied, not stated; verify with
  `codex login status` in T44. Source: <https://learn.chatgpt.com/docs/auth.md>.
- Other providers: `[model_providers.<id>]` with `base_url` and `env_key` (or an
  `auth` command); `wire_api` supports only `"responses"`; project-level
  `.codex/config.toml` cannot set providers. Source:
  <https://learn.chatgpt.com/docs/config-file/config-advanced.md>.
- **Unknown**: the cleanest way to give a Codex run Dandori's board MCP server
  without editing the user's `config.toml` (a `-c mcp_servers...` override, which
  the CLI marks deprecated, or a `thread/start` config field). To verify in T44.

### Google Antigravity

- There is an official CLI, `agy`. Install on Windows:
  `irm https://antigravity.google/cli/install.ps1 | iex` (to
  `%LOCALAPPDATA%\agy\bin`). Sources:
  <https://antigravity.google/docs/features/>,
  <https://antigravity.google/docs/getting-started/?tab=cli>.
- Local check: `agy` is **not installed** on this machine. Only the Antigravity
  IDE is (`%LOCALAPPDATA%\Programs\Antigravity`). The IDE ships an internal
  `agentapi` (`language_server.exe agentapi`: `new-conversation`, `send-message`,
  `get-conversation-metadata`) that fails with "ANTIGRAVITY_LS_ADDRESS is not set"
  outside the IDE. It is undocumented; Dandori should not use it.
- Headless: `agy -p "<prompt>"` with `--output-format text|json|stream-json`;
  multi-turn in one process with `--input-format stream-json` (stdin lines
  `{"event":"user","message":{"content":...}}`); resume with `--continue` or
  `--conversation <id>`; also `--model`, `--effort`, `--sandbox`, `--settings`,
  `--print-timeout`. Source: <https://antigravity.google/docs/cli/headless/>.
- Permissions: "There is no interactive prompt in headless mode." Actions that
  need approval are soft-denied (the run continues and exits 0). The options are
  `permissions.allow` rules in `~/.gemini/antigravity-cli/settings.json` or
  `--dangerously-skip-permissions`. So Dandori **cannot** relay Antigravity
  permission requests to the user; it must choose a rule set up front. Same source.
- Limits: plans have a five-hour and a weekly limit per model group.
  `agy usage --json` (CLI 1.5.22+) prints one row per limit with what is left and
  when it resets; not available with a Gemini API key. Sources:
  <https://antigravity.google/docs/plans/>,
  <https://antigravity.google/docs/cli/commands/usage/>. The JSON field names are
  **unknown** until run locally.
- Auth: `agy login` (browser) or `--no-browser`; `agy login --status`; tokens in
  the OS keyring (Windows Credential Manager). Several accounts side by side:
  **unknown**. Official docs only describe switching with `/logout`, and document
  no config folder override. (Third-party, unverified: multiple sign-ins need
  agy 1.5.16+, <https://agentgrid.sh/stories/antigravity-harness>.) Source:
  <https://antigravity.google/docs/install/>.
- MCP: `~/.gemini/config/mcp_config.json` (global, shared with the IDE) or
  `<workspace>/.agents/mcp_config.json`. Whether `--settings` can add an MCP
  server for one run is **unknown**. Source:
  <https://antigravity.google/docs/settings?tab=cli>.
- Terms: running the unmodified CLI headless, including "calling it as a tool or
  subagent from another harness", is permitted; using its OAuth tokens directly in
  other software is not. Sources: <https://antigravity.google/terms/> (section 6),
  <https://antigravity.google/docs/faq/>.

### OpenRouter

- No agent of its own. Two documented clients:
  - Claude Code: `ANTHROPIC_BASE_URL=https://openrouter.ai/api` (not `/api/v1`),
    `ANTHROPIC_AUTH_TOKEN=<key>`, `ANTHROPIC_API_KEY=""` (must be empty); model
    overrides through `ANTHROPIC_DEFAULT_OPUS_MODEL` etc. Only guaranteed with the
    Anthropic first-party provider. Source:
    <https://openrouter.ai/docs/guides/coding-agents/claude-code-integration.md>.
  - Codex: `[model_providers.openrouter]` with
    `base_url = "https://openrouter.ai/api/v1"` and an `auth` command or
    `env_key = "OPENROUTER_API_KEY"`, in `~/.codex/config.toml`. Source:
    <https://openrouter.ai/docs/cookbook/coding-agents/codex-cli.md>.
- Spend, all with a normal API key:
  - `GET /api/v1/key`: `usage` (total for the key), `usage_daily` (current UTC
    day), `usage_weekly` (current UTC week, Monday to Sunday), `usage_monthly`,
    `limit`, `limit_remaining`. These are calendar windows, not rolling. Source:
    <https://openrouter.ai/docs/api/api-reference/api-keys/get-current-api-key.md>.
  - `GET /api/v1/credits`: `total_credits`, `total_usage` for the account
    (organisation accounts need a management key). Source:
    <https://openrouter.ai/docs/api/api-reference/credits/get-credits.md>.
  - `GET /api/v1/activity`: per UTC day for the last 30 completed days; needs a
    management key. Source:
    <https://openrouter.ai/docs/api/api-reference/analytics/get-user-activity.md>.
- A rolling last-5-hours figure is **not** offered by any endpoint. Options:
  sample the key's total `usage` every few minutes and take the difference from
  the sample 5 hours ago (covers all spend on that key, but needs 5 hours of
  samples; show "unknown" before that), or sum per-generation `total_cost` from
  `GET /api/v1/generation?id=` for generations Dandori's own agents made. Sources:
  <https://openrouter.ai/docs/api/api-reference/generations/get-generation.md>,
  <https://openrouter.ai/docs/guides/guides/usage-accounting.md>.
- "Last week" in the meter: `usage_weekly` is the UTC calendar week; a rolling
  7 days needs the same sampling (or the activity endpoint with a management key).
  Label whichever is used.

### Grok / xAI refusal

Nothing above requires xAI. OpenRouter serves xAI models (ids beginning `x-ai/`),
so the refusal must also check model ids sent through OpenRouter, not only base
URLs such as `api.x.ai`.

## Implementation (T44)

Back end only; the meter and account settings UI are T45.

### Files

| File | Role |
|---|---|
| `host/provider-guard.js` | The Grok / xAI refusal and agent env building. Standalone; the runner copies it next to the host in `<DANDORI_DIR>/bin`. |
| `lib/providers.js` | Provider registry (claude, openrouter, codex, antigravity) and `agy` detection. |
| `lib/accounts.js` | Accounts in `<DANDORI_DIR>/accounts.json` (owner-only). Builds each run's env. |
| `lib/secret.js` | Key storage: DPAPI (current user) through PowerShell on Windows, plain text in the owner-only file elsewhere. The plain key only goes over stdin/stdout, never on a command line. |
| `lib/usage.js` | Per-account usage rows. The old `get` / `refreshNow` (this computer's Claude login) still work. |
| `test/providers.test.js` | Unit tests and a host test on port 4519. Run with `npm test` or `node --test test/providers.test.js`. |

### Refusal

`assertAllowed({ provider, label, model, baseUrl, env })` throws
"Dandori does not support Grok or xAI models." It runs on account create and
update, in the runner before every start, and again in the host on every start and
resume. It matches whole words only: `grok`, `Grok-4`, `grok4`, `x-ai/grok-code`,
`xai`, `x.ai`, `api.x.ai`, `grok.com` are refused; `groks`, `grokking`, `maxai`,
`galaxai` are allowed. For env vars it checks only names that end in MODEL,
BASE_URL, ENDPOINT, PROVIDER, API_URL or HOST, so a folder path that contains
"grok" is not refused.

### Accounts and agent launch

- The built-in account `claude` is this computer's own login (`~/.claude` or
  `CLAUDE_CONFIG_DIR`). Launching without `accountId`, or with `claude`, runs
  agents exactly as before.
- Extra Claude account: its own folder. Agents get `CLAUDE_CONFIG_DIR=<folder>`,
  and any `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_BASE_URL` or
  `CLAUDE_CODE_OAUTH_TOKEN` inherited from Dandori is removed. To sign the folder in,
  run `claude` once in a terminal with `CLAUDE_CONFIG_DIR` set to that folder and
  use `/login`.
- OpenRouter account: agents run Claude Code with
  `ANTHROPIC_BASE_URL=https://openrouter.ai/api`, `ANTHROPIC_API_KEY=""`, and the key in
  `ANTHROPIC_AUTH_TOKEN`. An optional folder keeps its transcripts apart from the
  normal login. An optional model applies when the launch does not name one.
- Codex and Antigravity accounts can be added (for usage), but launching their
  agents is refused for now ("Dandori cannot launch ... agents yet"). Only one
  Antigravity account is allowed.
- Session tracking (`lib/agents.js`) reads `sessions/` and `projects/` from every
  Claude folder in use. Resuming a conversation Dandori did not start uses the
  account whose folder holds its transcript.

### Agent host v8

- `POST /start` takes `accountId`, `provider`, `env` (non-secret; `null` removes a
  variable) and `secretEnv`. `env` is saved with the run. `secretEnv` is kept only in
  the host's memory: it is not in `host-runs.json`, the run's MCP file, or any reply.
  Only its key names are saved (`secretKeys`), and secret values are replaced with
  `[redacted]` in the run log.
- To resume a stopped run, the runner sends `secretEnv` with `POST /runs/:id/send`,
  so a resume works after a host restart too.
- The run's `CLAUDE_CONFIG_DIR` is passed to the board MCP server, so the board tools
  find the session.
- Login problems on other accounts don't change the dashboard's "Claude login"
  status.
- The runner refuses `accountId` on a host older than v8 and asks for a host restart.

### Routes

| Route | Body / reply |
|---|---|
| `GET /api/accounts` | `{ providers: [...], accounts: [{ id, provider, providerLabel, label, configDir, folder, model, hasKey, builtIn, canRun, usage, createdAt }], refusal }` |
| `POST /api/accounts` | `{ provider, label, configDir?, model?, apiKey? }`, returns the account. `apiKey` is refused from a paired phone (403). |
| `PATCH /api/accounts/:id` | `{ label?, configDir?, model?, apiKey? }`. The built-in account can only change its label. |
| `DELETE /api/accounts/:id` | Refused while an agent on the account is running. |
| `GET /api/usage/accounts[?fresh=1]` | `{ accounts: [{ accountId, provider, label, kind: 'limits', limits: [{ key: '5h' \| 'week', percent, resetsAt, group? }], error?, stale?, asOf?, at }` or `{ ..., kind: 'spend', spend: { last5h, since5h?, week, weekBasis: 'utc-week', today, total, currency: 'USD', limit, limitRemaining }, error?, stale?, at }], now }` |
| `POST /api/runs`, `POST /api/assistant` | Take `accountId`. |

Unknown values are `null`. `percent` is 0 to 100. `resetsAt` and `since5h` are
epoch milliseconds. When `since5h` is present, `last5h` covers only the time since
then (the samples are younger than 5 hours). A Codex row's `asOf` is the time of the
Codex session the numbers come from.

### Known limits

- An OpenRouter agent's own tools (Bash) can read `ANTHROPIC_AUTH_TOKEN` from the
  agent's environment. OpenRouter's documented Claude Code setup has the same
  exposure.
- Claude plan usage on macOS is not read (the login is in the Keychain).
- The `agy usage --json` reader recognises a set of likely field names. Its real
  output is unknown until agy is installed; anything it does not recognise shows as
  unknown.

## Implementation (T46): Codex agents

### How a Codex agent runs

- `host/codex-driver.js` (copied next to the host, like `provider-guard.js`) runs one
  `codex app-server` process per agent. `CODEX_HOME` is set to the account's folder,
  and `OPENAI_API_KEY` / `CODEX_API_KEY` are removed so the folder's login is used.
  The agent host is now version 9; the runner refuses Codex launches on an older host.
- On start it sends `initialize` then `initialized`, then `thread/start` (new) or
  `thread/resume` (continue). The thread id becomes the run's `sessionId`. Each
  message is a `turn/start`. Messages sent while a turn runs are queued, because
  Codex runs one turn at a time.
- Instructions: Dandori's board prompt goes in `developerInstructions`.
- Board tools: `config.mcp_servers.dandori` on `thread/start` / `thread/resume`
  (`command`, `args`, `env` with `DEVBOARD_AGENT`), with
  `default_tools_approval_mode: "approve"` so they never ask. Nothing is written to
  the user's `config.toml`. Checked against the real CLI: the nested form and dotted
  keys both work; the nested form is used.
- Permission modes:

| Dandori | approvalPolicy | sandbox | Notes |
|---|---|---|---|
| default | on-request | read-only | edits and riskier commands ask |
| acceptEdits | on-request | workspace-write | |
| auto | on-request | workspace-write | `approvalsReviewer: auto_review` (Codex's own reviewer) |
| bypassPermissions | never | danger-full-access | |
| plan | never | read-only | plus a "do not change files" instruction |
| read-only flag | never | read-only | |

  `addDirs` become `sandbox_workspace_write.writable_roots`. Codex's docs list
  `untrusted` as unsupported, so it is not used. Effort is sent on each `turn/start`
  (`max` becomes `xhigh`). Ultracode does not apply.
- Approvals: `item/commandExecution/requestApproval`, `item/fileChange/requestApproval`,
  `item/permissions/requestApproval` and `mcpServer/elicitation/request` become
  entries in the run's `pending` list, in the shape Claude permission requests use:
  `requestId` (`cx-<rpc id>`), `tool`, `description`, `reason`, `input`, `inputText`,
  `suggestions`. So the existing approval cards work. "Allow once" sends `accept`,
  the session button sends `acceptForSession`, and "Deny" sends `decline`. A deny
  reason is sent to the agent as the next message, because Codex has no field for it.
  Requests Dandori does not handle get a JSON-RPC error.
- Interrupt is `turn/interrupt`. Stop kills the process tree. Resume starts a new
  process with `thread/resume`.
- Grok guard: the runner and the host check the model, the provider and any
  model/endpoint env var on every start and resume.

### Finding the CLI

`lib/providers.js findCodex()`, in order: a path set in Dandori
(`POST /api/providers/codex { bin }`), `CODEX_BIN`, `PATH` (a native `codex.exe`, or the
binary inside an npm `@openai/codex` install behind `codex.cmd`), then the newest
`OpenAI.Codex` Windows app package (`Get-AppxPackage`, then
`<InstallLocation>\app\resources\codex.exe`). The result is cached for 5 minutes.
If nothing is found, the error is "Codex CLI not found. Install the Codex app or the
Codex CLI (npm i -g @openai/codex), or set the path to codex.exe in Dandori."
(The `WindowsApps` folder cannot be listed, so a glob would not work.)

### Usage and sign-in

- Codex rows in `GET /api/usage/accounts` come from `account/rateLimits/read` on a
  short-lived `codex app-server` with the account's `CODEX_HOME` (windows of 300 and
  10080 minutes become `5h` and `week`). Reading limits uses no quota. If the CLI is
  missing, the session-log reader from T44 is the fallback. A folder that is not
  signed in reports "Not logged in to Codex with this folder."
- `GET /api/accounts/:id/status` returns `{ loggedIn, method, message, folder }`
  from `codex login status` or `claude auth status` (Claude: also `plan`). E-mail and
  organisation are never returned.

### Chat view

Codex sessions have no Claude transcript, so the host writes the chat as ready-made
items to `<DANDORI_DIR>/chats/<thread id>.jsonl`: `user`, `assistant`, `tool` and
`result` (commands, file changes, MCP calls, web search), `plan`, and `divider`
(compaction, failed turns). `lib/agents.js chatItems()` reads that file when no
transcript exists, with the same `start` / `end` / `after` / `before` paging. So
`GET /api/sessions/:sid/chat` works unchanged.

Limits: only turns run through Dandori are in that log. A thread started in the Codex
app shows nothing before Dandori took it over. Codex sessions are not in the history
list, and "hand off to a fresh agent" does not work for them yet: both read Claude
transcripts.

### Routes added

| Route | Reply |
|---|---|
| `GET /api/providers/codex` | `{ bin, source, version }` or `{ bin: null, error }` |
| `POST /api/providers/codex` | `{ bin }` sets a fixed path (empty clears it). Refused from a paired phone. |
| `GET /api/accounts/:id/status` | `{ loggedIn, method, plan?, message, folder }` |

Runs and agents now carry `provider` (`claude`, `openrouter`, `codex`), so the UI can
hide Claude-only controls (ultracode) for Codex agents.

### B3: Codex sessions in history and handoff

- The host (v10) writes `<DANDORI_DIR>/chats/<thread>.meta.json` next to each chat log,
  with `provider`, `name`, `cwd`, `branch`, `model`, `projectId` and `accountId`.
  File-change chat items now also carry the full `files` paths.
- `lib/agents.js history()` adds one row per Codex chat log, in the same shape as
  Claude rows plus `provider: 'codex'`. `cost` is `null`, because Codex reports no
  cost; `linesAdded` and `linesRemoved` are 0. Logs are read incrementally. Logs from
  hosts older than v10 have no meta file, so their folder, name and model come from
  `host-runs.json`. `GET /api/history` is unchanged.
- `handoffBrief()` falls back to a brief built from the chat log: original request,
  recent instructions, plan, last message, edited files, and the path to the log.

## Implementation (T48): Antigravity agents

### Why `agy acp` instead of `agy -p` stream-json

Print mode (`agy -p --input-format stream-json`) has no per-run way to add an MCP
server: only the global `~/.gemini/config/mcp_config.json` (via `agy mcp add`) or a
file inside the project (`.agents/mcp_config.json`). `agy acp` (Agent Client Protocol,
JSON-RPC 2.0 over stdio, agy 1.6.1) takes `mcpServers` in `session/new` and
`session/load`. It also has per-session model, mode and thinking level
(`session/set_config_option`), a system-prompt append (`_meta.antigravity.systemPrompt.append`),
resume (`session/load`), interrupt (`session/cancel`) and multi-turn
(`session/prompt`). Nothing is written to the user's `~/.gemini` files. Checked
against the real CLI: the MCP server started per session, the agent read the
board prompt and called the board tool, and resume continued the same session.

### Permissions (fixed at launch, the user's decision)

agy asks the client before risky actions (`session/request_permission`). Dandori
answers from a fixed rule set and never asks the user (`host/agy-driver.js decide()`):

| Dandori | agy mode | Rule |
|---|---|---|
| default, acceptEdits, auto (high, the default) | auto | file edits, moves and deletes only inside the agent's folder and extra folders; commands and reads allowed |
| plan, read-only flag | default | edits and commands refused; reads allowed; a read-only note in the instructions |
| bypassPermissions | auto | `--dangerously-skip-permissions` |

A refusal is a chat `divider` item: "Refused write_file: <path>: outside the agent's
folders. Permissions are fixed at launch; restart the agent with other permissions
to allow it." The same text goes in the run log as `tool-error`. Answering an
approval on an Antigravity run returns an error, because there are no approvals to
answer.

### Run details

- Host v11 dispatches `provider: 'antigravity'` to `host/agy-driver.js` (copied next
  to the host). The runner refuses Antigravity launches on an older host. The CLI is
  found by `findAgy()`: `AGY_BIN`, `PATH`, `%LOCALAPPDATA%\agy\bin\agy.exe`, `~/.local/bin/agy`.
- Model: `gemini-4-neon-low` style ids are split into model `gemini-4-neon` and
  thinking `low`. Otherwise effort maps to thinking level (`max` becomes `xhigh`). A
  model agy does not offer is reported in the log and the default is kept. The Grok
  guard checks every model value in the runner, the host and the driver.
- Chat items go to `chats/<session>.jsonl` with `<session>.meta.json`
  (`provider: 'antigravity'`), like Codex. History and handoff use them. Updates
  replayed by `session/load` are not logged twice.
- Sign-in: `GET /api/accounts/:id/status` runs `agy login --status`. The e-mail is
  not returned.

### Usage rows per group

`agy usage --json` reports `command.data.groups[]`, each with `buckets[]`
(`window` "5h" or "weekly", `remaining_fraction`, optional `reset_time`). There is
one meter row per group: `accountId` `<id>:gemini` and `<id>:claude-and-gpt`, label
`<account label> · Gemini` and `<account label> · Claude & GPT`, and the same
`limits` shape as other rows (used = 1 - remaining_fraction). A bucket without a
`reset_time` has `resetsAt: null`.

## Implementation (T49): model catalogs and switching on running agents

### Catalog

`lib/providers.js models(providerId, { accountId, home })` returns
`{ models: [{ id, label, efforts, default }], efforts, source: 'cli'|'api'|'fallback', error? }`,
cached for 10 minutes (errors are not cached). Routes:
`GET /api/providers/:id/models` and `GET /api/accounts/:id/models` (the account picks
the catalog: OpenRouter accounts list OpenRouter's models, and Codex lists per
`CODEX_HOME`). `?fresh=1` skips the cache.

| Provider | Source | How |
|---|---|---|
| Claude | fallback | maintained list: aliases opus, sonnet, haiku, fable, and the full ids; efforts low to max. Claude Code has no list command. |
| Codex | cli | `model/list` on a short-lived `codex app-server` (no quota); hidden models dropped; `isDefault`; each model's own efforts (for example `ultra`, `persistent`) |
| Antigravity | cli | `agy models`: the `-low/-medium/-high/-xhigh` variants collapse into one model with those thinking levels |
| OpenRouter | api | `GET /api/v1/models` (no key needed); efforts only for `anthropic/*` (Claude Code's effort) |

Anything the Grok guard refuses is dropped from every list. If a CLI is missing or
does not answer, the reply is an empty list with `source: 'fallback'` and an
`error`. Nothing is made up.

### Switching

`POST /api/runs/:id/flags { model?, effort?, ultracode? }` works for every provider.
The dashboard checks the model against the run's catalog (`checkModel`: unknown ids
get a 400, "X does not offer the model ..."; Claude also accepts full `claude-*` ids,
which Claude Code checks itself) and checks the effort against that model's efforts.
The Grok guard runs in the dashboard and again in the host. The reply echoes what
was applied:
`{ model, effort, ultracode, saved, applied, appliesOn: 'now'|'next-turn'|'next-message' }`.
A reply without `model` comes from a host older than v12.

| Provider | How it applies |
|---|---|
| Claude | live, through the `set_model` and `apply_flag_settings` control requests; Claude Code's own "not found" error comes back as a 400 |
| Codex | from the next turn: `turn/start` carries `model` and `effort` |
| Antigravity | live, through `session/set_config_option` (model, thought_level); `gemini-4-carbon-medium` sets both |
| any stopped agent | saved; used when the next message resumes it |

Agent host v12; the runner refuses a model change on an older host.

## Implementation (T50): leads across providers

- Lead record: `accounts` is `null` (any available account) or the account ids the user chose; `defaultAccount` is `''` or one of them. Set in the Appoint dialog or with the lead panel's Accounts row (`PATCH /api/projects/:id/lead { accounts: 'any' | [ids], defaultAccount }`). The choice is strict; the lead is told when it changes.
- `lib/lead-accounts.js` (pure, tested in `test/lead.test.js`): which accounts are usable (can run, allowed, OpenRouter has a key, not Grok/xAI), how start_agent's `account` resolves (id, label, or provider name such as `claude`/`codex`/`openrouter`, giving that provider's default or first usable account), model and effort checks, and the usage text.
- Models come from `providers.models(providerId, { accountId })` when it exists (T49); otherwise Claude's aliases (opus, sonnet, haiku, fable) and the account's own model. With a real model list, a model outside it is refused (OpenRouter accepts any model id).
- `team_status` lists each member's account, provider, model and effort, and an "Accounts you may use" section with models, effort levels and usage from `usage.accountRows` (5-hour and weekly percent with headroom, or spend for OpenRouter; unknown stays unknown). start_agent warns when the account is nearly or fully out.
- Members keep their account: resume, fresh-session handover and `resumeOpts` pass `accountId` (and effort). runner.start errors (old agent host, missing CLI, removed account) reach the lead with the account name and the other accounts it could use.
