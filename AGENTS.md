# Instructions for coding agents

See [`CLAUDE.md`](CLAUDE.md) for project orientation, how to run and test, and conventions, and [`DESIGN_SYSTEM.md`](DESIGN_SYSTEM.md) for the interface rules. They apply to every agent, not only Claude Code.

The essentials:

- Read `DESIGN_SYSTEM.md` before touching any interface code. Use tokens from `public/tokens.css` and components from `public/style.css`. No new raw colours, no emoji, icons only through `ic()` (Lucide).
- Update `DESIGN_SYSTEM.md` in the same change when the system grows.
- Never test against the user's live instance (port 4317, agent host 4319, `~/.dandori`). Use a sandbox with `DANDORI_DIR`, `PORT` and `DEVBOARD_HOST_PORT`.
- Reference board task ids in commit messages. Licence: AGPL-3.0-only.
