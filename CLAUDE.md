# Working on Dandori

Dandori (段取り) is a local control room for supervising many Claude Code agents across several projects: live agent monitoring, a shared project board (directives, systems, tasks, bugs, debt), git worktree and conflict tracking, agent launch and messaging, and a phone view. It is a Node.js server with a plain-JavaScript single-page front end, packaged as an Electron desktop app. See `README.md` for the full feature description.

## Interface changes: read this first

**Before adding or modifying any interface component, read [`DESIGN_SYSTEM.md`](DESIGN_SYSTEM.md).**

- Use the tokens in `public/tokens.css` and the components in `public/style.css`. Reuse existing classes (`.btn`, `.panel`, `.state`, `.tag`, `.kpis`, `.apanel`, `table.t`, ...) before writing new CSS.
- **No new raw colours** in CSS, HTML or JS. Use `var(--token)`; pass dynamic colours as `style="--c:var(--status-working)"`; colour SVG with `style="fill:var(--x)"` or `currentColor`. Use the full token names, not the legacy aliases (`--busy`, `--warn`, `--err`, `--idle`, `--faint`).
- **No emoji**, and no Unicode symbols used as icons. Icons are Lucide via `ic(name, size)` from `public/icons.js`. To add one, add its name to `scripts/build-icons.js` and run `node scripts/build-icons.js`. Do not edit `icons.js` or `brand.js` by hand.
- Every status has a text label, not only a colour. Show unknown data as `—` or "unknown"; never invent values.
- Icon-only buttons need `title` and `aria-label`. Animations use the `--dur-*` tokens so reduced motion works.
- Optional features (IDE mode / Workspace, project Lead agents) must stay switchable and leave no trace in the UI when off.
- **Update `DESIGN_SYSTEM.md` in the same change** when you add a token, component, state or rule.

## Layout

| Path | Role |
|---|---|
| `server.js` | HTTP server and API, attention feed, task briefs, test runner, agent tool calls |
| `lib/` | `store.js` board storage and metrics; `agents.js` session registry, transcripts, health; `git.js`; `runner.js` talks to the agent host; `usage.js`; `remote.js` phone access; `node-runtime.js` |
| `host/agent-host.js` | Background agent host that owns dashboard-launched agents (port 4319 by default); survives dashboard restarts |
| `mcp/board-mcp.js` | MCP server giving agents board tools |
| `hooks/inbox-hook.js` | Message delivery hook for Claude Code sessions |
| `public/` | Front end: `index.html`, `app.js`, `tokens.css`, `style.css`, `icons.js`, `brand.js`, PWA manifest and icons |
| `electron/` | Desktop app (`main.js`), `icon.png`, `tray.png` |
| `scripts/` | Generators (`build-icons.js`, `build-brand.js`, `make-icon.js`, `make-pwa-icons.js`) and `_qa/` screenshot tooling |

## Running

```
npm install
npm run serve    # server + browser UI at http://localhost:4317
npm run app      # Electron desktop app (connects to an existing server on the port if one is running)
npm run dist     # Windows installer into dist/ (electron-builder, NSIS)
```

Node 20 or newer. Long Windows paths can break `electron-builder` and native modules; if a build fails on path length, map the repo to a short drive and build from there, for example `subst X: "<repo path>"`, then `X:` and `npm run dist`, then `subst X: /d`.

## Testing

The user runs their own Dandori on port **4317** with real data in `~/.dandori`, and a real agent host on **4319**. **Never test against these.** Restarting or writing to them can kill the user's running agents or corrupt their board.

Always run a sandbox:

```
DANDORI_DIR=<temp dir> PORT=4417 DEVBOARD_HOST_PORT=4419 node server.js
```

- `DANDORI_DIR` points to a throwaway data folder.
- `PORT` and `DEVBOARD_HOST_PORT` must both differ from the live ones, or the sandbox will talk to the user's agent host.
- Screenshots of a running sandbox: `npx electron scripts/_qa/shots.js <outdir> <port>` (pages listed in `scripts/_qa/shots.json`).
- For interface changes, check the screen at desktop and phone width (839px and below; run `scripts/_qa/mobile.js`), with `density-compact`, `nav-collapsed` and `reduce-motion`, and with empty, loading and error states.
- The agent CPU limit (`lib/cpulimit.js`) only runs on port 4317, because a sandbox sees the same Claude sessions. Use `DANDORI_FAKE_CPU=1` for screenshots; `DANDORI_CPU_LIMIT=force` only with your own test processes as roots.
- Stop any sandbox processes you started when you are done.

## Conventions

- Plain JavaScript, no build step for the front end, no framework. Keep dependencies minimal.
- Writing in the UI and docs: plain English, sentence case, no marketing tone.
- Commit messages reference board task ids when applicable (ids look like `T12`, `B3`, `S4`, `D2`), for example `T12: retry failed hook deliveries`.
- Licence: AGPL-3.0-only. Third-party assets keep their licences (Lucide ISC, IBM Plex and Noto Sans JP SIL OFL 1.1).
