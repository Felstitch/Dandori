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
