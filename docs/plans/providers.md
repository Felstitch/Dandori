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
