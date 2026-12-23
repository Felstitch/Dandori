# Dandori (段取り)

*Dandori* is Japanese for arranging the steps of a job in advance so the work itself goes smoothly. This app does that for development with Claude Code agents: a local control room for running many agents across several projects at once.

It shows what every agent is doing and how healthy each session is. It holds a project board that both you and your agents read and update: directives, systems, tasks, bugs and debt. From git it reads worktrees, conflicts and commits, and it shows the whole flow of work from idea to merged code. You can launch, message, reassign and shut down agents from the same place, ask a built-in Assistant about all of it, and use it from your phone.

Everything runs on your own machine. Nothing is sent anywhere except to Anthropic by Claude Code itself (and the usage meter, which asks Anthropic for your plan usage).

---

## Requirements

- **Windows 10 or 11** for the installer. The code is cross-platform Node.js and Electron, but only Windows has been tested.
- **[Claude Code](https://docs.claude.com/claude-code)** installed and logged in. Dandori launches and watches Claude Code agents; without it there is nothing to manage.
- **Git** for the branch, worktree, conflict and commit features (everything else works without it).
- Optional: **[Tailscale](https://tailscale.com/download)** to use Dandori from your phone.

## Install

1. Download **`Dandori-Setup-x.y.z.exe`** from the [latest release](../../releases/latest) and run it.
2. Windows may show "Windows protected your PC", because the installer isn't code-signed. Click **More info → Run anyway**.
3. Open Dandori. The **Integrations** page walks you through connecting it to your Claude sessions (two optional, one-time steps).

## Run from source

```
git clone https://github.com/Felstitch/Dandori.git
cd Dandori
npm install
npm run app      # desktop app
npm run serve    # or: browser version at http://localhost:4317
npm run dist     # build the Windows installer into dist/
```

Node.js 20 or newer is needed to run from source. `PORT` changes the port (default 4317); `DANDORI_DIR` changes the data folder (default `~/.dandori`). On Windows, `Start Dandori App.cmd` and `Start Dandori in Browser.cmd` do the same as `npm run app` and `npm run serve`.

---

## Highlights

### Design

Dandori's interface follows a written design system: dark iron surfaces, a restrained vermilion accent, IBM Plex type and outlined Lucide icons, built to stay readable during long sessions. All colours, type, spacing, corners and motion come from `public/tokens.css`; components live in `public/style.css`; the rules (including measured contrast ratios) are in [DESIGN_SYSTEM.md](DESIGN_SYSTEM.md). Contributors and coding agents: read that before changing the interface.

### Project Lead agents

A project can have one **Lead**: an agent that runs the project's work through a team of agents. Appoint one on the project's **Overview** tab (start a new lead, or promote an agent Dandori already runs). You choose:

- **How many agents it may run at once.** The limit is enforced; the lead stops finished agents to free slots.
- **Manage only** or **Manage + develop.** Manage only turns off the lead's file-editing tools so it coordinates and delegates; Manage + develop lets it also write code. (Manage only is a strong instruction plus disabled edit tools, not a sandbox: the shell could still change files.)
- Model, effort, and whether Dandori nudges it to look for work when it has been idle (keep busy). Keep busy is off by default; when on, the nudge comes after at least an hour idle.

The lead reads the board, picks well-scoped work, starts agents (each in its own git worktree by default), assigns tasks, reads their conversations and keeps the board accurate. It never marks tasks validated; that stays with you. Pause it to stop new agents starting; dismiss it to remove the role (optionally stopping its team).

**Names.** The lead's agents get stable call-signs from the project's initials and a number (`GIS-03`, `TG-01`), optionally with a short role (`GIS-03 · Frontend`). They are never named after a task, because agents move between tasks; what each one is **working on** is shown separately on its panel, in the sidebar and in its chat, and always follows the board. Any agent can be renamed with the pencil button (display name only; *Use original name* undoes it).

**Heavy agents refresh themselves.** When a team agent's session grows heavy (the same signal as the *Handover* flag on its panel), Dandori swaps it for a fresh session as soon as it is idle: same call-sign, folder, branch, task, model and permissions, continuing from a handover brief built from the old conversation. The task's assignee moves to the new session, and the heavy session is shut down and removed from Dandori (its transcript stays on disk and in History). This happens without spending a lead turn. Toggle it with **Refresh heavy agents automatically** on the Lead panel (on by default).

**So does the lead.** When the lead itself is idle and its context has passed about 250k tokens, Dandori starts a fresh lead session from a handover brief and moves the lead role to it. Its settings, team limit, accounts, team and pause stay as they were. Turn this off with the same auto-fresh setting.

**How runs end.** Every Dandori-launched run records how it ended: *Stopped* (by the user, the lead, the kill switch, a host restart or Dandori), *Usage limit*, *Finished*, or *Failed (exit N)*. On Windows a forced stop ends the process with exit 1; that reads as Stopped, not as a failure. The attention feed lists only runs that failed with nobody asking them to stop. Older runs are read from their logs (a "Stopping…" line means stopped). Agent host v14 records this; an older host still running works, with stops known only from the dashboard's own record.

**Completion phrase (saves usage).** Team agents are told to end their final message with `Task T12 Complete` (their task id) on a line of its own once the work is done and verified. Dandori watches for that line without using any model: it reads only the new part of each team agent's conversation file every few seconds. Only that line wakes the lead, with the message "An agent has completed it's task." and the agent's name. Several completions while the lead is busy arrive as one message; each task fires once. Nothing else (an agent going idle, stopping or asking something) wakes the lead, so when it is active it checks team status itself.

### IDE mode

**Settings → Agent behaviour → IDE mode** (off by default) adds a **Workspace** page: a file explorer with git status, agent presence and file claims; the Monaco editor with tabs, split view, minimap and diff against HEAD; terminals in the project folder; Ctrl+P to open files and Ctrl+Shift+F to search; an agents panel; and **Send selection to agent** (Ctrl+Alt+A) to hand code to an agent with instructions. Unsaved edits are protected when files change on disk. Terminals are refused to phone (remote) clients.

### Command palette

Press **Ctrl+Shift+P** (or **Ctrl+K**, or click the search bar at the top) to reach anything by typing: go to any page, switch project, open an agent's conversation, message an agent, create an agent, start a handover, open a project's board, pipeline or conflicts, report a bug, ask the Assistant, run an agent-assisted branch audit, toggle IDE mode or the sidebar. Recently used commands come first.

### Appearance

**Settings → General and appearance** (per device): interface scale, density (Compact, Standard or Comfortable), theme (Iron or Graphite), accent intensity, reduced motion, agent-grid density, board card density, and an icons-only sidebar (also the button beside the logo). Sidebar groups (Projects, Agents) collapse by clicking their heading. Drag the sidebar's right edge to resize it, filter its lists, pin projects, put projects in a named group (project settings), and show agents under their projects.

### Assistant

**Assistant** in the sidebar is one central place for general questions: a regular Claude chat that isn't tied to any project and can see all of Dandori. It has tools for the whole dashboard (every project's progress, every running agent and what it's doing, the needs-attention feed and your plan usage), can read any agent's recent conversation and any project's board, and can read the project folders. It asks before running commands or editing anything.

The conversation lives on the Assistant page itself. **＋ New chat** starts a fresh one; **History…** reopens an earlier one. Assistant conversations never appear among your agents, in History or in agent notifications. Effort and ultracode can be set per conversation from its header.

### Moving Claude app sessions into Dandori

Dandori can't type into a session the Claude app is running, so messages to an idle app session wait until it next runs. Click **Move to Dandori** on that session's chat page: Dandori ends the app's idle process (the conversation is saved), continues the same conversation in the agent host, and delivers the waiting messages immediately. After that, use it from Dandori rather than the Claude app.

### Using Dandori from your phone

**Full step-by-step guide with troubleshooting: [docs/TAILSCALE.md](docs/TAILSCALE.md).** The short version:

Dandori can be used from your phone, also away from home, through **Tailscale**: a free private network between your own devices. Dandori is never put on the open internet.

1. Install Tailscale on the PC and on the phone (tailscale.com/download) and sign in to the same account on both.
2. On the PC: **Settings → Phone and remote access → Allow access from my phone**. Dandori asks Tailscale to publish it at `https://<your-pc>.<tailnet>.ts.net/`, visible only to your Tailscale devices. The first time, Tailscale may ask you to turn on HTTPS for your network (one click on a link Dandori shows).
3. Press **Pair a phone** and scan the QR code with the phone. Tap **Pair this device**. The code works once and expires after 10 minutes.
4. Add it to the home screen (Safari: Share → Add to Home Screen; Chrome: ⋮ → Add to Home screen / Install app). It opens full screen like an app.

Every request that comes through Tailscale must carry a paired device's key; everything else is refused. Paired devices are listed in Settings with **Revoke**. Remote access and pairing can only be changed on the PC. The PC has to be on with Dandori running (tray mode is fine). On a phone the layout adapts: a menu button opens the sidebar, and chats, boards and item windows use the full screen.

### Agent processes: containment, clean-up, kill switch and CPU limit (Windows)

**Settings → Hardware and performance → Agent processes.**

- **Containment.** Dandori records every process an agent starts, with the agent that owns it. A background loop, wrapper or soak script keeps its owner after the shell that started it has ended, and so does everything it launches later. Process ids are matched with their start time, so a reused id is never mistaken for an agent's process.
- **Stopping an agent kills everything it started**, not only the processes still under it.
- **Clean up after agents** (on by default): when an agent ends any other way (crash, host restart, closed in the Claude app), whatever it left running is killed 10 seconds later.
- **Stop everything** (top bar, phone bar and the command palette): stops every agent and kills every process they started, repeating for 10 seconds so respawning loops die too. Dandori then holds: no auto-prod, no resume after a usage limit, no host-restart resume, no reply suggestions, and leads and the Claude connector cannot start or message agents. You can still launch and message agents yourself. **Resume** (in the red strip) ends the hold and, if you choose, tells each stopped agent what happened so it checks where it was cut off and carries on.
- **CPU limit** (on by default, 50%): agents get at most that share of the PC's CPU (agents Windows can group into one job share the cap; an agent tree it can't group gets its own cap of the same size) and runs below normal priority, so a runaway test slows down instead of freezing the PC. Windows enforces it with job objects. Overview shows current use against the limit.

Only the main Dandori (port 4317) touches agent processes; a sandbox never moves or kills your agents.

### Talking to Dandori through Claude (voice calls too)

**Settings → Integrations and connectors → Let Claude use Dandori** (off by default) lets Claude chats, including voice calls on the phone, use Dandori: read what agents are doing, read their conversations and boards, add tasks, directives and bugs, and pass an instruction to a project's lead, which acts on it at once.

Claude reaches it over the internet, so this is the one feature that publishes something publicly, and it is kept narrow:

- It publishes a **separate listener** that answers only one secret address (`https://<your-pc>.<tailnet>.ts.net:10000/mcp/<secret>`) through Tailscale Funnel. Dandori's own pages and API are not published by it; phone access stays private to your Tailscale devices.
- Its tools cannot stop or start agents, change permissions or models, or read files. Messages to leads are marked as coming from you through the connector.
- Every call is listed under **Recent calls**; requests are rate limited. The address is masked in Settings until you press **Reveal**, and hides again after a minute. **New address** replaces the secret at once; use it if the address was ever visible to someone else.

To add it: turn it on, press **Copy address**, then in Claude open **Settings → Connectors → Add custom connector**, name it Dandori and paste the address. The first time, Tailscale may ask you to allow Funnel for this PC (Dandori shows the link). The PC has to be on with Dandori running.

### Updates

Dandori checks GitHub for a newer release at start-up and every 6 hours (Settings → Updates; can be switched off). When one exists, a banner at the top says **A newer version is available** with **Update**, **What's new** and a dismiss button. Nothing installs unless you press Update. In the desktop app, Update downloads the installer, verifies its size and published checksum, installs it silently and reopens Dandori; agents keep running in the background throughout. In a browser, or from a phone, the banner links to the release page instead. The check sends no personal data and needs the GitHub repository to be public.

### Settings

The gear at the bottom of the sidebar opens **Settings** (also File → Settings, Ctrl+,): tray behaviour, launch at startup, which notifications you get, the usage meter, and reply suggestions. Settings are saved in `~/.dandori/global.json`. The desktop-only options can be changed from a browser too, and take effect in the app.

### Claude usage meter

The sidebar shows your Claude plan's **5-hour** and **weekly** usage, with when each resets. The Settings page also lists model-specific weekly caps. Dandori reads the login Claude Code saved in `~/.claude/.credentials.json` and asks Anthropic for the same numbers Claude Code's `/usage` shows. The token is sent only to api.anthropic.com and is never refreshed by Dandori. This uses the endpoint Claude Code itself uses, which isn't a documented public API, so it could change.

### The desktop app

The app (`electron/main.js`) runs the same server inside its own window. Both versions share `~/.dandori`, so they show the same projects and agents.

- If a Dandori server is already running on port 4317 (for example from `npm run serve`), the app connects to it instead of starting a second one.
- Closing the window hides Dandori to the **tray** (turn this off in Settings to make closing quit). Click the tray icon to reopen it; right-click it to see usage, toggle notifications or launch-at-startup, or quit. Agents keep running in the background agent host either way.
- **Desktop notifications** when an agent needs you (permission prompt, question, waiting), when an agent finishes, for problems (merge conflicts, stuck agents, critical bugs) and when plan usage passes the warning marks. Clicking a notification opens the agent or item it is about.
- **Launch when Windows starts**, optionally straight to the tray.
- Only one copy of the app runs at a time. Opening it again brings the existing window to the front.
- Links to other sites open in your normal browser. **File → Open in Browser** opens the dashboard in a browser tab.
- Helper scripts (agent host, MCP server, message hook) run on your installed Node if there is one. Otherwise they run on the app's own executable in Node mode, and the Integrations page shows the matching commands.

Board data is kept in **`~/.dandori`**, so it survives restarts and isn't tied to where the app's files are.

---

## Contents

1. [Views](#views)
2. [Agent statuses and session health](#agent-statuses-and-session-health)
3. [Controlling agents](#controlling-agents)
4. [The project board](#the-project-board)
5. [Progress, effort and ETA](#progress-effort-and-eta)
6. [Git integration](#git-integration)
7. [The pipeline visualizer](#the-pipeline-visualizer)
8. [The "Needs attention" feed](#the-needs-attention-feed)
9. [Tools for agents (MCP server)](#tools-for-agents-mcp-server)
10. [The message hook](#the-message-hook)
11. [How it works](#how-it-works)
12. [Data and files](#data-and-files)
13. [Security and privacy](#security-and-privacy)
14. [Current setup on this machine](#current-setup-on-this-machine)
15. [Known limitations](#known-limitations)
16. [Uninstalling the integrations](#uninstalling-the-integrations)

---

## Views

The left sidebar holds the main views, a list of your projects (with % complete), a **＋ New agent** button and a live/offline indicator. Badges on the sidebar show the number of urgent attention items, the number of agents working, and whether any setup step needs you.

### Overview
The home screen.
- **Headline figures:** agents by status (working, waiting, idle, asleep), estimated work left across all projects, open bugs and debt, and merge conflicts.
- **Two columns:**
  - **Projects (left):** compact cards with a completion ring, a stage bar (to do → validated), task count, hours left, ETA, bugs, debt, conflicts and which agents are on the project.
  - **Agents (right):** a grid of small tiles, one per running agent. Each tile shows:
    - the status colour, with the project colour on its left edge
    - what the agent is doing right now
    - a context-size bar (green → amber → red as it fills)
    - a progress bar for the agent's own step list
    - a ⟳ mark when the session is getting heavy

    Click a tile to message that agent.
- **Needs attention:** a ranked list of things that need you (see [below](#the-needs-attention-feed)), each with action buttons and a dismiss button.
- **Folders your agents have worked in:** folders found in your Claude history that aren't projects yet, each with an **Add as project** button.

### Agents
Detailed cards for every running agent, **grouped by project**, with a filter (All / Working / Waiting / Idle / Asleep) and a Compact/Detailed toggle. Each card shows:
- name, folder and model, with a status badge
- **what it's doing now**: the current tool and its target (e.g. `Bash · Run the test suite`) and how long it has been on it
- its **step list** as a segmented bar, with the current step named
- its latest message, and your latest prompt to it
- **health chips**: context size, number of compactions, recent tool failures, running subagents, branch or worktree, assigned board task, unread inbox messages, and "Dandori" if the dashboard launched it
- a **"Getting heavy" banner** with a **Fresh session** button when the session is bloated
- a footer with cost, lines added/removed, prompt count and uptime
- action buttons: ✉ message · ⇄ assign to a project · ☰ open conversation (dashboard-launched agents) · ⟳ fresh session from a handoff · ⏻ shut down

### Chat
A full conversation page for **any** agent: open it from an agent's name, its ☰ button or its overview tile. It reads the agent's own transcript, so it works for dashboard-launched agents and Claude app sessions alike.
- **Your messages** appear as bubbles on the right. **Claude's replies** are formatted: headings, lists, tables, code blocks and links.
- **Tool steps** sit in compact groups. Long runs collapse to "N earlier steps", and clicking a step shows its input and result. A dot shows whether each step is running, succeeded or failed.
- **Images** display inline: pictures you attached and screenshots returned by tools. Click one to enlarge it.
- The agent's **step list** is pinned above the composer, with a **live status line** showing the step it's on and for how long.
- **Composer:** Enter sends, Shift+Enter adds a new line. **Attach images** with 📎, by pasting, or by dropping them onto the page (up to 8 MB each).
- **Header:** project, folder, model, context size and cost. For dashboard-launched agents it also has the permissions and read-only controls, plus **Interrupt** and **Stop**. Every agent gets **Auto-prod**, **⟳ Fresh session** (when the session is heavy) and **⏻ Shut down**.
- "Load earlier messages" pages back through long histories. New activity streams in every 1.5 seconds; only new transcript lines are fetched.
- **Dashboard-launched agents** get your messages, with images, immediately. A stopped one resumes. **Claude app sessions** get them through the message hook; images are saved to `~/.dandori/uploads` and the agent is told where they are.
- A just-launched agent opens on a "Starting the agent…" screen that switches to its chat as soon as it's running.

### Pipeline
The flow of work, from idea to merged code, for one project at a time (project picker at the top). See [The pipeline visualizer](#the-pipeline-visualizer).

### History
Development history across **all** projects, built from every Claude transcript on the machine plus each project's git log:
- per-project totals: sessions, prompts, commits, recorded spend
- an **activity heatmap** for the last 20 weeks (prompts, tool calls and commits per day)
- **session timelines** for the last 30 days, one bar per session in its project's colour
- a **table of all sessions**: title, first prompt, project, when, prompts, compactions, cost
- a project filter, including "Not in a project"

### Integrations
Status of the three optional integrations, each with a ✓ or ! and the exact command or settings snippet:
1. the Claude CLI that launches agents (and whether it is logged in)
2. the board tools for Claude sessions (MCP server)
3. the message hook for running Claude sessions

It also shows where data is stored.

### Project pages
Each project has its own page: a header with its completion ring, repo folder and base branch, and buttons for **＋ Task**, **＋ Bug / debt** and **＋ Agent**. Its tabs:

| Tab | What's there |
|---|---|
| **Overview** | Headline figures (complete %, hours left, ETA, bugs, conflicts), a stage bar, systems with their progress, master directives, the agents in the project, recent activity |
| **Directives** | The directive tree, plus importing from markdown (see [the project board](#the-project-board)) |
| **Systems** | A **dependency graph** and a full systems table |
| **Tasks** | A five-column **task board** with drag-and-drop |
| **Pipeline** | The pipeline visualizer for this project |
| **Bugs & debt** | Separate tables for known bugs and technical debt |
| **Worktrees & conflicts** | Merge conflicts, overlapping work, worktrees with their agents, test runs, file claims |
| **Commits** | Recent commits on all branches, and commits grouped by task |
| **Activity** | The project's full event log |
| **Settings** | Name, repo folder, extra folders, base branch, colour, test command, import docs, remove project |

---

## Agent statuses and session health

### Statuses
| Status | Colour | Meaning |
|---|---|---|
| **Working** | restrained amber, blinking indicator | The agent is running a turn |
| **Awaiting input** | gold, labelled | It needs your answer: a question or plan-approval prompt is open, or it stopped on a message ending in "?" |
| **Awaiting approval** | gold, labelled | A permission prompt is waiting for you |
| **Idle** | muted grey | Finished its turn and is waiting for a new prompt |
| **Asleep** | muted grey, dimmed | Idle for more than 24 hours |
| **Stopped** | dark grey | A Dandori agent whose process has ended (message it to resume) |

Every state is written out as a label, never shown by colour alone. On the Agents page and in the sidebar, agents that need you are listed first, then working ones, then the rest.

Agents are otherwise listed in a **stable order** (oldest session first) so cards don't jump around. The looping animations follow one shared clock, so they keep running smoothly while the page refreshes its timers.

### Health signals
Dandori reads each session's transcript and scores how bogged down the session is:

| Signal | Threshold | Score |
|---|---|---|
| Context size | > 250k tokens | +2 ("Heavy") |
| | > 500k tokens | +3 ("Very heavy") |
| Compactions | ≥ 1 | +1 |
| | ≥ 3 | +2 (early decisions now survive only as summaries) |
| Tool failures | ≥ 6 of the last 20 calls | +2 (may be going in circles) |
| Length | > 60 prompts | +1 |
| Stuck | one step running > 20 min | flagged as stuck |

A score of **3 or more** triggers a **"suggest a fresh session"** recommendation on the agent's card, its overview tile and the attention feed. Every turn re-reads the whole context, so a fresh session with a short handoff brief costs much less usage than one dragging hundreds of thousands of tokens.

---

## Controlling agents

| Action | Where | What it does |
|---|---|---|
| **＋ New agent** | Sidebar, Overview, project pages | Launches a new Claude Code agent (needs the [CLI login](#current-setup-on-this-machine)) |
| **▶ Dispatch agent** | A task on the board | Launches an agent with that task's brief as its prompt |
| **Have an agent map the project** | An empty project board | Launches a **read-only** agent (it can't change files) that surveys the repo and fills in directives, systems, tasks and issues |
| **✉ Message** | Agent cards, tiles, attention feed | Sends instructions to a running agent |
| **⇄ Assign to project** | Agent cards | Moves the agent to another project, optionally with a note to the agent |
| **⟳ Fresh session** | Agent cards, "Getting heavy" banners | Writes a handoff brief from the old session and launches a new one with it |
| **☰ Conversation** | Dashboard-launched agents | A side panel with the live conversation, a reply box (Ctrl+Enter), Interrupt, Stop, and **permission controls**: changing the mode or read-only setting restarts the agent with the same conversation |
| **⏻ Shut down** | Every agent card | Ends the agent's process after a confirmation; the conversation is kept on disk |
| **Auto-prod** | Every agent card and chat header | Off by default. When on, nudges the agent after it has been idle for the interval you set (in minutes) |

### Launching agents
The launch dialog sets:
- **Project** and **name**
- **Where it works:**
  - a **new worktree with its own branch** off the base branch (the default, so parallel agents don't collide)
  - an existing worktree
  - the repo itself
  - any other folder
- **Task from the board:** the task's brief becomes the prompt (with a preview)
- **Instructions**
- **Model:** default, Opus, Sonnet, Haiku or Fable
- **Permissions:**
  - edit files (other tools that need approval are denied)
  - auto (a classifier approves safe actions)
  - plan only (no edits, and **no board tools**: plan mode refuses every tool call that isn't read-only, including the board's)
  - bypass all checks (risky)
- **Read-only:** the agent can read the repo and use the board tools, but file-editing tools are removed

The board tools are always pre-approved for launched agents, because a headless agent has nobody to answer a permission prompt.

Launched agents automatically get the [board tools](#tools-for-agents-mcp-server) and a short system prompt that tells them their task id, to keep the board updated, to put the task id in commit messages, to claim files before editing them, and to check their inbox. When a launched agent picks up its task, the task moves to *In progress* and is assigned to it. If its process has ended, a follow-up message resumes the same conversation in a new process. Launched agents run in a separate **agent host** process (see [How it works](#how-it-works)), so **restarting the dashboard doesn't interrupt them**. Stopped agents appear under **Stopped dashboard agents** on the Agents page and in the sidebar for 7 days. Messaging one resumes its conversation; **✕ Forget** removes it from the lists (the conversation stays on disk).

### Auto-prod
Tick **Auto-prod** on an agent and set an interval in minutes (1 to 1,440; the default is 30). When the agent has been idle for that long, the dashboard sends it a nudge to:
1. check the board: its own in-progress tasks first, then tasks still to do, then open bugs
2. claim and do any suitable work, keeping the board updated
3. otherwise, reply `NO_WORK: <reason>` and stop

Rules:
- It **never prods an agent that is working or waiting on your answer**.
- After a `NO_WORK` reply it **pauses until the project board changes** (new tasks, stage changes, issues), so it doesn't spend usage asking the same question. The control shows "paused" with the agent's reason.
- Each delivered prod is logged in the project's activity feed, and the control shows how many prods have been sent. The prods' own log entries do not count as a board change. A prod that cannot be delivered is retried after twice the interval, then four times, and so on (at most a day apart).
- **Only dashboard-launched agents** can be prodded, including stopped ones, which are resumed. An idle Claude app session can only be started from the app, so the control is disabled on those.

### Task briefs
**Dispatch agent** turns a task into a brief that includes:
- the task's description and notes
- its system and that system's completion
- the systems it depends on, with a warning for any that aren't finished
- the directive and master directive it serves
- open bugs and debt in that area
- working rules: commit with `T#:`, keep the board updated, claim shared files, and finish with a summary of what's left to validate

### Handoff briefs
**Fresh session** builds a brief from the old session's transcript:
- why it is being handed off (its context size and compactions)
- folder and branch
- the original request and your three most recent instructions
- its step list, marking which steps are done
- its last message
- the files it edited most recently
- the path to the full old transcript, for searching when a detail is needed

The new session is told to check `git status` and `git log` and then continue.

When you launch a fresh session:
- **The old session is retired automatically** as soon as the new one is running. If the launch fails, the old one is left alone. Its conversation stays on disk, and auto-prod is switched off for it.
- The old agent's card switches to **"→ replaced by …"**, linking to the new one, and stops suggesting a fresh session.
- The dashboard opens the **new agent's chat page**, so you can see it working straight away.

### Messaging
- **Dashboard-launched agents** get messages immediately.
- **Claude app sessions** get them through the [message hook](#the-message-hook): after their next tool call while working, or when they try to finish (the hook makes them carry on and read it).
- **Idle app sessions** only see messages once they next run.
- Messages also wait in an inbox that agents can read with the `inbox` tool.

### Projects and reassignment
Sessions are grouped into projects **automatically by folder**: the repo root, any worktree under it, and any "other folders" you list in project settings. You can override this per session with ⇄. A session's folder is fixed, so to move work into a different repo, use **Fresh session elsewhere** and launch a new agent there with the handoff.

---

## The project board

Each project has its own board. You and your agents both edit it, and every change is logged with who made it.

### Directives
- **Master directives** are top-level goals; **subdirectives** break them down.
- Each has a title, text and a status (active, paused or done).
- **Import from docs** lists the markdown files in the repo, flagging likely ones (names containing directive, roadmap, plan, tasks, agents or design). On import, the file's title becomes a master directive and each `##` section becomes a subdirective.
- Each directive shows the completion of the systems linked to it.

### Systems
- Each system has a name and description, the directive it serves, and the systems it **depends on**.
- **Dependency graph:** systems are laid out left to right by dependency depth. Nodes show completion, task count and bugs. Arrows point from a system to what it depends on, and turn **amber when the dependency is unfinished** (the system is "blocked").
- The **systems table** shows directive, stage bar, hours left, dependencies (blocking ones in amber), open bugs/debt, and the agents working on the system's tasks.

### Tasks
Each task has a title, description, system, estimate in hours, assigned agent, linked commits, notes from agents, and a full stage history.

The **task board** has five columns, and you drag cards between them:

| Stage | Meaning | Set by |
|---|---|---|
| **To do** | Not started | anyone |
| **In progress** | Being worked on | anyone (set automatically when an agent claims the task) |
| **Implemented** | Code is in | agents or you |
| **Tested** | Tests cover it and pass | agents or you |
| **Validated** | You've checked it yourself | **only you**: agents are refused |

Cards show system, estimate, commit count, the assigned agent and whether it is still running, and open bugs. Shortcut buttons: **▶ Dispatch agent** (to-do tasks, and in-progress tasks whose agent has gone) and **✓ Validate** (tested tasks). Tasks can be filtered by system.

### Bugs and technical debt
Each issue has a kind (bug or debt), severity (low, medium, high or critical), title, details, system, affected files, status (open, fixed or won't fix), who reported it and when. You can filter by open, closed or all. Agents report what they come across through the `report_issue` tool, even outside their own task.

---

## Progress, effort and ETA

- **Stage weights:** to do 0 · in progress 0.25 · implemented 0.6 · tested 0.85 · validated 1.0.
- **Completion** of a system or project = the estimate-weighted average of its tasks' stage weights.
- **Remaining effort** = Σ estimate × (1 − stage weight).
- **Velocity** = estimate-hours of stage progress made in the last 14 days (from each task's history), per day.
- **ETA** = remaining effort ÷ velocity. It shows "—" until there is recent progress.
- **Blocked:** a system is blocked when a system it depends on is below 60% complete (not yet implemented).

---

## Git integration

Dandori only *reads* your repos. The one exception is creating a new worktree when you launch an agent into one. Project data is refreshed in the background every 20 seconds. On Windows and macOS Dandori watches the repository folders and only runs git for what changed (nothing changed: no git process); everything is rechecked every 5 minutes. Its reads never take git's index lock, so they can't get in the way of an agent's own git commands; **↻ Re-check** forces an immediate refresh.

- **Worktrees:**
  - every worktree with its branch
  - **which agents are in it**
  - commits ahead of and behind the base branch
  - files changed against the base
  - uncommitted files
  - the last commit
  - test results
- **Merge conflicts:** detected for real with `git merge-tree`, which test-merges in memory and never touches your files. Every branch is checked against the base branch, and every pair of active branches against each other. Each conflict lists the files involved.
- **Overlapping work:** files changed in more than one worktree, whether committed or not. These are likely future conflicts, flagged before they happen.
- **Commits ↔ tasks:** a commit whose message contains a task id (e.g. `T12: add pathfinding`) is linked to that task automatically. Agents can also link commit hashes explicitly. The Commits tab shows recent commits on all branches (with task chips) and commits grouped by task.
- **Tests:** set a test command per project (e.g. `cargo test`, `dotnet test`), then run it in any worktree from the dashboard. Results show pass/fail with the output, are logged to the activity feed, and feed the delivery pipeline.
- **File claims:** agents reserve files before editing them. Claims are listed per project with a Release button, and claims held by agents that are no longer running are ignored.
- **New worktrees** for launched agents are created at `<repo>/.claude/worktrees/<name>` on a branch named `dandori/<name>`. When that path would be longer than 100 characters (Windows tools break on long paths), they go to `<data folder>/worktrees/<repo>-<id>/<name>` instead (`DANDORI_WORKTREES` moves it). Existing worktrees are never moved.

---

## The pipeline visualizer

### Work pipeline
- **Five stations**, from To do to Validated, joined by pipes. While agents in the project are working, the pipes are drawn in the working colour.
- Each station shows:
  - its task count and hours of work
  - **⏱ average time tasks spend there**
  - the agents working at that stage
  - the tasks themselves (colour-coded by system; click one to open it)
- The middle stage holding the most work is tagged **Bottleneck** and outlined in amber.
- **Funnel band:** how many tasks have ever reached each stage.
- **Figures:** tasks implemented in the last 14 days (with a daily bar chart), average cycle time, tasks waiting for your validation, and blocked systems.

### Delivery pipeline
One row per branch, with a light at each step on the way to merging:

**Agent → Changes saved → Commits → Tests → Merges cleanly → Up to date → Ready**

- Lights are sage (OK), gold (warning: unsaved changes, far behind base), red (failed tests, conflicts), blinking amber (running) or hollow grey (not applicable).
- **Ready to merge** lights up only when the branch has commits, no unsaved changes, no conflicts with the base, and passing tests. Otherwise the last light names the first thing blocking it (e.g. "tests not run").
- Hovering a light shows details, such as the conflicting files or the uncommitted file list. Each row has its own **▶ tests** button.

---

## The "Needs attention" feed

It's ranked by urgency, and anything can be dismissed. It flags:

| Urgency | Item |
|---|---|
| 🔴 high | An agent **waiting on your answer** |
| 🔴 high | An agent **stuck** on one step, or going in circles with failures |
| 🔴 high | A **merge conflict** between branches |
| 🔴 high | A **critical bug** |
| 🟡 medium | A session **getting heavy**, with a **Fresh session** button |
| 🟡 medium | **Overlapping work**: the same files being changed in several worktrees |
| 🟡 medium | A **blocked system** with work in progress (it depends on something unfinished) |
| 🔵 low | A task **in progress whose agent is no longer running** |
| 🔵 low | A task **implemented over 3 days ago and still not tested** |
| 🔵 low | A task **tested and awaiting your validation** |
| 🔵 low | Running sessions **not assigned to any project** |

---

## Tools for agents (MCP server)

`mcp/board-mcp.js` gives Claude agents tools for working with the board. Every call goes to the running dashboard. It works out which project the caller belongs to from the session's folder, and which session is calling from the Claude process that started it.

| Tool | What it does |
|---|---|
| `overview` | Board summary: directives, systems with completion and blockers, task counts, open issues, merge conflicts, file claims |
| `list_tasks` | Lists tasks, filtered by stage, by system, or to the caller's own |
| `get_item` | Full details of any directive, system, task (including its brief) or issue |
| `claim_task` | Assigns a task to the caller and moves it to In progress. Refused if another *running* agent has it |
| `update_task` | Moves the stage (up to Tested; **Validated is refused**), adds a progress note, links commits, revises the estimate |
| `create_task` | Adds a task |
| `report_issue` | Records a bug or technical debt, with severity, system and files |
| `resolve_issue` | Marks an issue fixed or won't fix, with a note |
| `add_system` | Adds a system with its dependencies |
| `add_directive` | Adds a master directive or subdirective |
| `claim_files` | Reserves files before editing them; reports any already held by another running agent |
| `release_files` | Releases the caller's claims |
| `inbox` | Reads (and clears) messages you left for the agent |
| `log` | Adds a line to the project's activity log |

If the dashboard isn't running, the tools say so and the agent carries on without them.

---

## The message hook

`hooks/inbox-hook.js` is a Claude Code hook registered for three events:
- **PostToolUse:** after each tool call, any waiting messages are added to the agent's context.
- **UserPromptSubmit:** messages are attached when you prompt the agent yourself.
- **Stop:** when an agent tries to finish with messages waiting, the hook makes it carry on and read them.

It does nothing when there are no messages or the dashboard isn't running, and it gives up within 1.5 seconds, so it can't hang a session.

---

## How it works

- **Live agents** come from the Claude app's session registry (`~/.claude/sessions/*.json`): name, folder, process and busy/idle status. Entries whose process has died are skipped.
- **Transcripts** (`~/.claude/projects/**/*.jsonl`) supply everything else:
  - **What an agent is doing right now** (current tool, step list, latest messages and prompts) comes from reading the last part of each transcript.
  - **Totals** (prompts, tool calls, compactions, cost, context size, files edited, activity per day) come from an index that reads each transcript once and then only the new lines. It is saved to disk, so restarts are fast: the first full index of about 580 MB of transcripts took about 1 second.
- **The agent host** (`host/agent-host.js`, run from `~/.dandori/bin`) is a small background process that owns the dashboard's agent processes. The dashboard starts it detached the first time it's needed, so it **keeps running when the dashboard restarts**. The two talk over `127.0.0.1:4319` using a secret token stored in `~/.dandori/host.token`; requests from web pages are refused. The host keeps each agent's log and pending permission requests, and saves its state to `~/.dandori/host-runs.json`. Board updates stay in the dashboard, so only one process writes the board files. Updating the host means restarting it, which ends running agents, so Setup only offers that when none are running.
- **Dashboard-launched agents** run the Claude Code CLI in streaming JSON mode (`claude -p --input-format stream-json --output-format stream-json`), so the dashboard can send follow-up messages, interrupt the agent and read its output live. Dandori uses `claude` from your PATH, falling back to the CLI bundled with the Claude desktop app (newest version); set `CLAUDE_BIN` to override.
- **The front end** is a single page in plain JavaScript. It refreshes its data every 2.5 seconds and its timers every second. It avoids redrawing while you're typing, selecting text or dragging, and keeps the scroll position.

---

## Data and files

### Where data is stored (`~/.dandori`)

Installs that started under the app's earlier name keep using `~/.devboard`. Set `DANDORI_DIR` to use a different folder.

| Path | Contents |
|---|---|
| `global.json` | Project list; session→project assignments; agent notes; inboxes; launched agents; dismissed attention items; file claims; CLI login status |
| `projects/<id>.json` | Each project's board: directives, systems, tasks, issues, activity log (last 2,000 events), each directive's last 20 wordings |
| `projects/<id>.archive.jsonl` | Older activity-log events and directive wordings, moved here from the board file instead of being deleted |
| `usage-history.jsonl`, `usage-history.archive.jsonl` | Usage-limit samples for the budget and history charts (last 180 days; older samples in the archive) |
| `transcript-index.json` | Cached transcript totals |
| `runs/` | Per-launch tool configuration for dashboard-launched agents |
| `host-runs.json`, `host.token` | The agent host's saved state and its access token |
| `suggest/`, `uploads/` | Reply suggestions (working folder, and `cache.json` with the last 300 so a turn is never asked about twice); images you sent to Claude app sessions |
| `bin/` | The copies of the hook and tool scripts that Claude actually runs (refreshed each time the dashboard starts) |

Removing a project archives its board file instead of deleting it. Board and global files are written atomically (a temporary file, flushed, then renamed). If a file exists but cannot be read, Dandori never treats it as empty: an unreadable `global.json` stops the start, and an unreadable board is shown empty and refuses changes; a copy of the damaged file is kept next to it (`.corrupt-<time>`).

### Code
| File | Role |
|---|---|
| `server.js` | The API routes, access policy, attention feed, test runner, timers for the automations, project discovery |
| `lib/http.js` | Router, JSON bodies and replies, the page's files and bundled libraries |
| `lib/persist.js` | Atomic JSON writes, reads that refuse damaged files, append-only archives |
| `lib/settings.js` | App settings: defaults and validation |
| `lib/board-tools.js` | The agents' board tools and task briefs |
| `lib/prods.js`, `lib/refill.js`, `lib/host-restart.js` | Auto-prod, resume after a usage limit, restart the agent host when idle (fixed notes, bounded retries) |
| `lib/suggest.js` | Reply suggestions (one Haiku call per agent turn, cached, held by the kill switch) |
| `lib/budget.js`, `lib/usage-history.js` | Usage budget decisions; the usage history file |
| `lib/store.js` | Board storage, IDs, change history, completion/effort/ETA calculations, markdown import, inboxes |
| `lib/agents.js` | Session registry, transcript index, live detail, health scoring, statuses, project mapping, history, handoff briefs |
| `lib/git.js` | Worktrees, ahead/behind, changes, merge-conflict detection, overlaps, commits, worktree creation |
| `lib/runner.js` | The dashboard's side of agent control: starts and talks to the agent host, applies board updates |
| `host/agent-host.js` | The background agent host: runs the CLI agents, relays permissions, resumes conversations |
| `mcp/board-mcp.js` | Board tools for agents (MCP server) |
| `hooks/inbox-hook.js` | Message delivery hook |
| `public/` | The dashboard page (`index.html`, `app.js`, `style.css`) |
| `Start Dandori in Browser.cmd`, `Start Dandori App.cmd` | One-click launchers when running from source |

About 2,400 lines in total; no packages to install.

---

## Security and privacy

- The server listens on **127.0.0.1 only**. It rejects requests that come from other websites (origin check) and requests addressed to any host name other than localhost (protection against DNS rebinding).
- Nothing is sent anywhere except through the Claude CLI when you launch an agent.
- Git commands pass `safe.directory` **per command** (so repos on drives that don't record ownership, like a repo on a second drive, can be read) and never change your git config.
- Agents can't mark work Validated, and file claims expire when the agent that made them stops.
- Shutting down an agent asks for confirmation first, and only targets processes listed in Claude's session registry.

---

## Known limitations

- **Idle Claude app sessions can't be woken from the dashboard.** Messages reach them the next time they run; the hook only delivers while a session is active.
- **"Working" and "Idle" come from the Claude app itself.** A session waiting on a *permission* prompt may still show as Working. Waiting is detected from question prompts and from messages ending in "?".
- **Costs** appear only for sessions that have recorded them in their transcript.
- **ETA** needs some recent progress on tasks with estimates before it shows a number.
- **Agent shutdown** ends the process; the Claude app will show that session as stopped.
- **Moving an agent to another project** changes how it is grouped and can send it a note. It doesn't change the agent's working folder; use a fresh session for that.

---

## Uninstalling the integrations

- **Board tools:** `claude mcp remove dandori -s user` (or `devboard`, if you registered them under the older name)
- **Message hook:** delete the three entries that point to `inbox-hook.js` from the `"hooks"` section of `~/.claude/settings.json`.
- **Data:** delete `~/.dandori`.

---

## License

Dandori is free software under the [GNU Affero General Public License v3.0](LICENSE).
