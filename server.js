// Dandori — local development management dashboard for Claude agents.
// Run:  node server.js   then open http://localhost:4317
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');

const PORT = Number(process.env.PORT) || 4317;
process.env.PORT = String(PORT);
const store = require('./lib/store');
const gitlib = require('./lib/git');
const attn = require('./lib/attention');
const review = require('./lib/review');
const commitlog = require('./lib/commits');
const directiveDocs = require('./lib/directives');
const efficiency = require('./lib/efficiency');
const agents = require('./lib/agents');
const runner = require('./lib/runner');
const { nodeRuntime, hookCommand } = require('./lib/node-runtime');
const usage = require('./lib/usage');
const accounts = require('./lib/accounts');
const providers = require('./lib/providers');
const remote = require('./lib/remote');
const connector = require('./lib/connector');
const cpulimit = require('./lib/cpulimit');
const halt = require('./lib/halt');
const updater = require('./lib/update');
const APP_VERSION = require('./package.json').version;
const plugins = {}; // feature modules, loaded near the end of this file

// ---------------- app settings (desktop app behaviour, notifications, usage meter) ----------------
const APP_DEFAULTS = {
  closeToTray: true, launchAtStartup: false, startHidden: true, ideMode: false, updateCheck: true,
  notify: { enabled: true, onlyWhenAway: true, needsYou: true, finished: true, problems: true, usage: true, sound: true },
  usage: { show: true, refreshMin: 5 },
  agentDefaults: { effort: '', ultracode: false },
  cpu: { on: true, limit: 50, cleanup: true }, // agent CPU limit (lib/cpulimit.js): share of the whole PC for all agents together
};
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
function appSettings() {
  const s = G().appSettings || {};
  return { ...APP_DEFAULTS, ...s, notify: { ...APP_DEFAULTS.notify, ...(s.notify || {}) }, usage: { ...APP_DEFAULTS.usage, ...(s.usage || {}) }, agentDefaults: { ...APP_DEFAULTS.agentDefaults, ...(s.agentDefaults || {}) }, cpu: { ...APP_DEFAULTS.cpu, ...(s.cpu || {}) }, suggestions: G().suggestions !== false };
}
function saveAppSettings(b) {
  const cur = appSettings(); const pick = (src, def) => Object.fromEntries(Object.keys(def).filter(k => src && src[k] !== undefined).map(k => [k, typeof def[k] === 'number' ? Math.max(1, Math.min(60, Number(src[k]) || def[k])) : !!src[k]]));
  const next = { ...cur, ...pick(b, { closeToTray: true, launchAtStartup: true, startHidden: true, ideMode: true, updateCheck: true }),
    notify: { ...cur.notify, ...pick(b.notify, APP_DEFAULTS.notify) }, usage: { ...cur.usage, ...pick(b.usage, APP_DEFAULTS.usage) },
    agentDefaults: { ...cur.agentDefaults, ...(b.agentDefaults && b.agentDefaults.effort !== undefined ? { effort: EFFORTS.includes(b.agentDefaults.effort) ? b.agentDefaults.effort : '' } : {}), ...(b.agentDefaults && b.agentDefaults.ultracode !== undefined ? { ultracode: !!b.agentDefaults.ultracode } : {}) } };
  if (b.cpu) next.cpu = { on: b.cpu.on !== undefined ? !!b.cpu.on : cur.cpu.on, limit: b.cpu.limit !== undefined ? cpulimit.clampLimit(b.cpu.limit) : cur.cpu.limit, cleanup: b.cpu.cleanup !== undefined ? !!b.cpu.cleanup : cur.cpu.cleanup !== false };
  delete next.suggestions; G().appSettings = next;
  if (b.suggestions !== undefined) G().suggestions = !!b.suggestions;
  store.saveGlobal(); if (b.cpu) setTimeout(() => cpulimit.sync(), 0); return appSettings();
}
const usageNow = () => appSettings().usage.show ? usage.get(appSettings().usage.refreshMin * 60000) : null;

const PUBLIC = path.join(__dirname, 'public');

// Agent-side scripts live in a stable folder (~/.dandori/bin) so Claude's settings never point
// into wherever this app happens to be unpacked. Refreshed on every start.
const BIN = path.join(store.DATA_DIR, 'bin');
const HOOK_PATH = path.join(BIN, 'inbox-hook.js');
const MCP_PATH = path.join(BIN, 'board-mcp.js');
fs.mkdirSync(BIN, { recursive: true });
fs.copyFileSync(path.join(__dirname, 'hooks', 'inbox-hook.js'), HOOK_PATH);
fs.copyFileSync(path.join(__dirname, 'mcp', 'board-mcp.js'), MCP_PATH);
if (process.platform === 'win32') fs.copyFileSync(path.join(__dirname, 'lib', 'cpu-helper.ps1'), path.join(BIN, 'cpu-helper.ps1'));
const G = () => store.global;
const projMeta = id => G().projects.find(p => p.id === id);

// ---------------- helpers ----------------
function send(res, code, obj) { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(obj)); }
function body(req) {
  return new Promise((resolve, reject) => {
    let d = ''; req.on('data', c => { d += c; if (d.length > 60e6) req.destroy(); });
    req.on('end', () => { try { resolve(d ? JSON.parse(d) : {}); } catch (e) { reject(new Error('Bad JSON')); } });
  });
}
const liveRuns = () => runner.list();
let agentCache = { at: 0, data: [] };
// "Working on": the task the board says this agent holds now (active stages first, most recently updated),
// else the task last recorded for it. Agents move between tasks, so this is derived, never stored in the name.
function withWork(list) {
  const boards = {};
  for (const a of list) {
    const pid = a.projectId; let p = null;
    if (pid) { try { p = boards[pid] || (boards[pid] = store.getProject(pid)); } catch {} }
    let t = null;
    if (p) {
      const mine = p.tasks.filter(x => x.assignee === a.sessionId && (x.stage === 'in_progress' || x.stage === 'implemented')).sort((x, y) => (y.updated || 0) - (x.updated || 0));
      t = mine[0] || (a.taskId ? p.tasks.find(x => x.id === a.taskId) : null) || null;
    }
    a.work = t ? { taskId: t.id, title: t.title, stage: t.stage } : null;
  }
  return list;
}
function liveAgents() {
  if (Date.now() - agentCache.at < 1500) return agentCache.data;
  agentCache = { at: Date.now(), data: withWork(agents.liveAgents(liveRuns())) };
  return agentCache.data;
}

function projectSummary(meta) {
  const p = store.getProject(meta.id); const m = store.metrics(p);
  const snap = gitCache[meta.id];
  return { ...meta, metrics: { completion: m.completion, remaining: m.remaining, etaDays: m.etaDays, counts: m.counts, openBugs: m.openBugs, openDebt: m.openDebt, criticalBugs: m.criticalBugs, velocityPerDay: m.velocityPerDay,
      blocked: p.systems.filter(s => m.systems[s.id].blockedBy.length).map(s => ({ id: s.id, name: s.name, by: m.systems[s.id].blockedBy.map(x => p.systems.find(y => y.id === x)?.name || x) })) },
    counts: { directives: p.directives.length, systems: p.systems.length, tasks: p.tasks.length },
    git: snap && !snap.error ? { at: snap.at, baseConflicts: snap.conflicts.filter(c => c.a === snap.base).length, unchecked: snap.checks.failed.length, conflicts: snap.conflicts.length, overlaps: snap.overlaps.length, worktrees: snap.worktrees.length, base: snap.base } : snap ? { error: snap.error } : null };
}

// git snapshots refreshed in the background so the overview stays fast
const gitCache = {};
async function refreshGit(id, force) { const meta = projMeta(id); if (!meta) return null; gitCache[id] = await gitlib.snapshot(meta, { force }); return gitCache[id]; }
setInterval(() => { for (const p of G().projects) refreshGit(p.id).catch(() => {}); }, 20000).unref();
setTimeout(() => { for (const p of G().projects) refreshGit(p.id).catch(() => {}); }, 100);

// ---------------- attention feed ----------------
// lib/attention.js finds and groups what needs the user; this passes it the current state and keeps, per notice,
// when it was first noticed, and whether the user acknowledged or dismissed it.
const seenLast = new Map(); let attnCache = { at: 0, data: null };
function attentionFull() {
  if (attnCache.data && Date.now() - attnCache.at < 1000) return attnCache.data;
  const now = Date.now(); const seen = (G().attnSeen ||= {}); const acked = (G().attnAcked ||= {});
  const notices = attn.build({ now, live: liveAgents(), isAssistant: isAssistantSession, runs: runList(), labels: Object.fromEntries(Object.entries(G().sessionNotes || {}).filter(([, n]) => n && n.label).map(([sid, n]) => [sid, n.label])),
    projects: G().projects.map(meta => { const board = store.getProject(meta.id); return { meta, board, metrics: store.metrics(board), snap: gitCache[meta.id], tests: testsOf(meta.id) }; }),
    budgetRows: Object.values(budgetNow()).flatMap(a => a.rows.filter(r => r.paused).map(r => ({ rowId: r.rowId, liftAt: r.liftAt, text: budget.refusal({ ...a, rows: [r], liftAt: r.liftAt }) }))),
    usage: usageNow(), setup: { claude: runner.status() } });
  let dirty = false;
  for (const n of notices) { seenLast.set(n.key, now); if (!seen[n.key]) { seen[n.key] = now; dirty = true; } }
  // forget notices gone for an hour (git being unreadable for a moment must not reset their age)
  for (const k of Object.keys(seen)) { if (!seenLast.has(k)) seenLast.set(k, now); if (now - seenLast.get(k) > 3600000) { delete seen[k]; delete acked[k]; seenLast.delete(k); dirty = true; } }
  if (dirty) store.saveGlobal();
  const { items, hidden } = attn.group(notices, { names: Object.fromEntries(G().projects.map(p => [p.id, p.name])), acked, dismissed: G().dismissed, seen });
  return (attnCache = { at: now, data: { items, hidden, counts: attn.counts(items, hidden) } }).data;
}
// the feed other parts use (the desktop app, the Assistant, notifications): open items, without their members
const attention = () => attentionFull().items.filter(i => !i.acked).map(({ members, ...i }) => i);

// ---------------- task brief ----------------
function taskBrief(projectId, taskId) {
  const meta = projMeta(projectId); const p = store.getProject(projectId);
  const t = p.tasks.find(x => x.id === taskId); if (!t) throw new Error('No such task');
  const s = p.systems.find(x => x.id === t.systemId);
  const d = s && p.directives.find(x => x.id === s.directiveId);
  const master = d && d.parentId ? p.directives.find(x => x.id === d.parentId) : null;
  const deps = s ? (s.dependsOn || []).map(id => p.systems.find(x => x.id === id)).filter(Boolean) : [];
  const m = store.metrics(p);
  const issues = p.issues.filter(i => i.status === 'open' && (i.taskId === t.id || (s && i.systemId === s.id)));
  const L = [`# Task ${t.id}: ${t.title}`, '', t.description || '(no description)', ''];
  if (s) L.push(`## System: ${s.name} (${s.id})`, s.description || '', `Completion ${Math.round(m.systems[s.id].completion * 100)}%.`, '');
  if (deps.length) L.push('## Depends on', ...deps.map(x => `- ${x.name} (${x.id}) — ${Math.round(m.systems[x.id].completion * 100)}% complete${m.systems[x.id].completion < 0.6 ? ' ⚠ not finished; build against its intended interface' : ''}`), '');
  if (master) L.push(`## Master directive: ${master.title}`, '');
  if (d) L.push(`## Directive: ${d.title}`, (d.body || '').slice(0, 2500), '');
  if (issues.length) L.push('## Open bugs/debt in this area', ...issues.map(i => `- ${i.id} [${i.kind}/${i.severity}] ${i.title}`), '');
  if (t.notes) L.push('## Notes so far', t.notes, '');
  L.push('## How to work', `- Commit with "${t.id}: ..." in the message.`, '- Use the dandori tools: update_task as you reach implemented / tested; report_issue for anything broken you notice; claim_files before editing shared files.', '- When done, summarise what changed, how it was tested, and anything left for the user to validate.');
  return L.join('\n');
}

// ---------------- tests ----------------
const testPids = new Set(); // test runs started from the Pipeline page; under the agent CPU limit too
const testRuns = {}; // key projectId|path -> {running, code, output, at}
const testsOf = id => Object.fromEntries(Object.entries(testRuns).filter(([k]) => k.startsWith(id + '|')).map(([k, v]) => [k.slice(id.length + 1), v]));
function runTests(projectId, cwd) {
  const meta = projMeta(projectId); if (!meta.testCommand) throw new Error('Set a test command for this project first.');
  const key = projectId + '|' + cwd; if (testRuns[key]?.running) return testRuns[key];
  const tr = testRuns[key] = { running: true, at: Date.now(), output: '', code: null, cwd };
  // what was tested: the commit and whether there were unsaved changes, so an old pass is not shown as a current one
  tr.command = meta.testCommand; const wt = gitCache[projectId] && !gitCache[projectId].error && gitCache[projectId].worktrees.find(w => path.resolve(w.path) === path.resolve(cwd));
  gitlib.git(cwd, ['rev-parse', 'HEAD'], { allowFail: true }).then(x => { if (x.code === 0) tr.head = x.out.trim(); }).catch(() => {}); tr.dirty = !!(wt && wt.dirty.length);
  const proc = spawn(meta.testCommand, { cwd, shell: true, windowsHide: true });
  testPids.add(proc.pid); proc.on('exit', () => testPids.delete(proc.pid));
  const cap = d => { tr.output = (tr.output + d.toString()).slice(-20000); };
  proc.stdout.on('data', cap); proc.stderr.on('data', cap);
  proc.on('exit', code => {
    tr.running = false; tr.code = code; tr.ended = Date.now();
    const p = store.getProject(projectId);
    store.logEvent(p, 'tests', `Tests ${code === 0 ? 'passed' : 'FAILED'} in ${path.basename(cwd)} (${Math.round((tr.ended - tr.at) / 1000)}s)`, 'dandori'); store.saveProject(p);
  });
  proc.on('error', e => { tr.running = false; tr.code = -1; tr.output += '\n' + e.message; });
  return tr;
}

// ---------------- agent tool calls (from the MCP server) ----------------
function resolveProject(projectHint, cwd, agent) {
  if (projectHint && projMeta(projectHint)) return projectHint;
  if (agent && G().sessionProject[agent]) return G().sessionProject[agent];
  return agents.projectFor(agent || '', cwd);
}
// ---------------- assistant: cross-project read tools ----------------
const findProjectId = hint => { const h = String(hint).toLowerCase(); const p = G().projects.find(x => x.id.toLowerCase() === h || x.name.toLowerCase() === h) || G().projects.find(x => x.name.toLowerCase().includes(h)); return p ? p.id : null; };
const findSession = hint => { const h = String(hint).toLowerCase(); const all = liveAgents(); return all.find(a => a.sessionId === hint || a.runId === hint) || all.find(a => a.name.toLowerCase() === h) || all.find(a => a.name.toLowerCase().includes(h)) || null; };
const ASSISTANT_TOOLS = {
  dandori_state: () => ({
    projects: G().projects.map(meta => { const s = projectSummary(meta); return { id: s.id, name: s.name, root: s.root, completion: pct0(s.metrics.completion), remainingHours: Math.round(s.metrics.remaining), etaDays: s.metrics.etaDays, tasks: s.metrics.counts, openBugs: s.metrics.openBugs, openDebt: s.metrics.openDebt, criticalBugs: s.metrics.criticalBugs, git: s.git }; }),
    agents: liveAgents().filter(a => !isAssistantSession(a.sessionId)).map(a => ({ sessionId: a.sessionId, name: a.name, state: a.state, project: (projMeta(a.projectId) || {}).name || null, folder: a.cwd, branch: a.branch, worktree: a.worktree, task: a.taskId, model: a.model, lastActivity: a.lastActivity ? new Date(a.lastActivity).toISOString() : null, current: a.current || a.lastTool || null, waitingOnUser: (a.permRequests || []).length > 0 || a.state === 'waiting', costUsd: a.cost })),
    stoppedDashboardAgents: liveRuns().filter(r => !r.alive && r.sessionId).slice(-10).map(r => ({ name: r.name, sessionId: r.sessionId, endedAt: r.endedAt ? new Date(r.endedAt).toISOString() : null })),
    needsAttention: attention().slice(0, 40).map(a => ({ level: a.level, text: a.text })),
    claudeUsage: (() => { const u = usage.get(5 * 60000); return u ? (u.error ? { error: u.error } : u.limits.map(l => ({ limit: l.label, percentUsed: Math.round(l.percent), resetsAt: l.resetsAt ? new Date(l.resetsAt).toISOString() : null }))) : 'loading'; })(),
    now: new Date().toISOString(),
  }),
  read_agent: ({ agent, limit }) => {
    const a = findSession(agent || ''); const sid = a ? a.sessionId : agent;
    let feed; try { feed = agents.chatItems(sid); } catch (e) { return { error: `No conversation found for "${agent}". Use dandori_state to see agent names.` }; }
    const n = Math.min(Number(limit) || 30, 120);
    const lines = feed.items.filter(i => ['user', 'assistant', 'tool', 'divider'].includes(i.kind)).slice(-n).map(i =>
      i.kind === 'tool' ? `  [tool] ${i.name} ${i.detail || ''}` : i.kind === 'divider' ? `--- ${i.text} ---` : `${i.kind === 'user' ? 'USER' : 'AGENT'}: ${(i.text || '').slice(0, 2500)}`);
    return `Agent: ${a ? a.name + ' (' + a.state + ')' : sid}\n\n` + lines.join('\n');
  },
};
// The Assistant is its own page, not an agent: keep it out of agent lists.
const isAssistantRun = r => !!(G().assistant && ((G().assistant.runs || {})[r.id] || (r.sessionId && isAssistantSession(r.sessionId)) || (r.cwd && path.resolve(r.cwd).toLowerCase() === ASSIST_DIR.toLowerCase())));
const agentList = () => liveAgents().filter(a => !isAssistantSession(a.sessionId) && !(a.runId && isAssistantRun({ id: a.runId, sessionId: a.sessionId })));
const runList = () => liveRuns().filter(r => !isAssistantRun(r));
const pct0 = x => Math.round((x || 0) * 100) + '%';
const isAssistantSession = sid => !!(G().assistant && G().assistant.sessions && G().assistant.sessions[sid]);
async function agentTool({ tool, args = {}, agent, project, cwd }) {
  { const held = halt.blocked(G, tool); if (held) return { error: held }; } // the kill switch holds every agent
  // map run ids to their session ids
  const run = liveRuns().find(r => r.id === agent);
  const me = (run && run.sessionId) || agent || ('agent@' + path.basename(cwd || '?'));
  // lead tools first (project-scoped); a caller that isn't a lead gets PASS and falls through, e.g. the Assistant's read_agent
  if (plugins.lead && plugins.lead.TOOLS && plugins.lead.TOOLS[tool]) { const r = await plugins.lead.tool(tool, args, { me, run, agent, project, cwd }); if (!plugins.lead.PASS || r !== plugins.lead.PASS) return r; }
  if (ASSISTANT_TOOLS[tool]) return ASSISTANT_TOOLS[tool](args);
  const pid = args.project ? findProjectId(args.project) : resolveProject(project, cwd, me);
  if (args.project && !pid) return { error: `No project matches "${args.project}". Projects: ${G().projects.map(p => `${p.name} (${p.id})`).join(', ')}` };
  if (tool === 'inbox') { const msgs = store.takeInbox(me).concat(run ? store.takeInbox(run.id) : []); return msgs.length ? msgs.map(m => `- ${m.text}`).join('\n') : 'No messages.'; }
  if (!pid) return { error: `This folder (${cwd}) isn't part of any Dandori project. Ask the user to add it on the dashboard.` };
  const p = store.getProject(pid); const meta = projMeta(pid); const by = run ? run.name : me.slice(0, 8);
  const m = store.metrics(p);
  switch (tool) {
    case 'overview': {
      const snap = gitCache[pid];
      return {
        project: meta.name, root: meta.root, completion: Math.round(m.completion * 100) + '%', remainingHours: Math.round(m.remaining), tasks: m.counts,
        directives: p.directives.map(d => ({ id: d.id, title: d.title, parent: d.parentId, status: d.status })),
        systems: p.systems.map(s => ({ id: s.id, name: s.name, completion: Math.round(m.systems[s.id].completion * 100) + '%', dependsOn: s.dependsOn, blockedBy: m.systems[s.id].blockedBy })),
        openIssues: p.issues.filter(i => i.status === 'open').map(i => `${i.id} [${i.kind}/${i.severity}] ${i.title}`),
        mergeConflicts: snap && !snap.error ? snap.conflicts : 'unknown',
        fileClaims: G().fileClaims[pid] || {},
      };
    }
    case 'list_tasks': return p.tasks.filter(t => (!args.stage || t.stage === args.stage) && (!args.systemId || t.systemId === args.systemId) && (!args.mine || t.assignee === me))
      .map(t => ({ id: t.id, title: t.title, stage: t.stage, system: t.systemId, assignee: t.assignee, estimate: t.estimate }));
    case 'get_item': { const f = store.findItem(p, args.id); if (!f) return { error: 'No such item' }; return f.kind === 'task' ? taskBrief(pid, args.id) + '\n\n' + JSON.stringify(f.item, null, 1) : f.item; }
    case 'claim_task': {
      const t = p.tasks.find(x => x.id === args.id); if (!t) return { error: 'No such task' };
      if (t.assignee && t.assignee !== me && liveAgents().some(a => a.sessionId === t.assignee)) return { error: `${t.id} is already assigned to a running agent (${t.assignee}). Pick another task.` };
      G().sessionNotes[me] = { ...(G().sessionNotes[me] || {}), taskId: t.id }; store.saveGlobal();
      return store.updateItem(pid, t.id, { assignee: me, stage: t.stage === 'todo' ? 'in_progress' : t.stage }, by);
    }
    case 'update_task': {
      if (args.stage === 'validated') return { error: 'Only the user can mark a task validated.' };
      return store.updateItem(pid, args.id, { stage: args.stage, appendNote: args.note, addCommits: args.commits, estimate: args.estimate }, by);
    }
    case 'create_task': return store.createItem(pid, 'task', { title: args.title, description: args.description, systemId: args.systemId, estimate: args.estimate ?? 2 }, by);
    case 'report_issue': return store.createItem(pid, 'issue', { kind: args.kind, severity: args.severity || 'medium', title: args.title, body: args.body, systemId: args.systemId, files: args.files || [] }, by);
    case 'resolve_issue': return store.updateItem(pid, args.id, { status: args.status || 'fixed', appendNote: args.note }, by);
    case 'add_system': return store.createItem(pid, 'system', { name: args.name, description: args.description, directiveId: args.directiveId, dependsOn: args.dependsOn || [] }, by);
    case 'add_directive': return store.createItem(pid, 'directive', { title: args.title, body: args.body, parentId: args.parentId || null }, by);
    case 'claim_files': {
      const claims = (G().fileClaims[pid] ||= {}); const live = new Set(liveAgents().map(a => a.sessionId)); const taken = [];
      for (const f of args.files || []) {
        const key = f.replace(/\\/g, '/'); const c = claims[key];
        if (c && c.by !== me && live.has(c.by)) taken.push(`${key} (claimed by ${c.name}: ${c.note || 'no note'})`);
        else claims[key] = { by: me, name: by, at: Date.now(), note: args.note || '' };
      }
      store.saveGlobal();
      return taken.length ? { claimed: (args.files || []).length - taken.length, alreadyClaimed: taken } : 'All files claimed.';
    }
    case 'release_files': {
      const claims = G().fileClaims[pid] || {};
      for (const [k, c] of Object.entries(claims)) if (c.by === me && (!args.files || args.files.map(f => f.replace(/\\/g, '/')).includes(k))) delete claims[k];
      store.saveGlobal(); return 'Released.';
    }
    case 'log': { const text = String(args.text == null ? '' : args.text).trim(); if (!text) return { error: 'Give the log line some text.' }; store.logEvent(p, 'agent.log', text, by); store.saveProject(p); return 'Logged.'; }
  }
  return { error: 'Unknown tool ' + tool };
}

// ---------------- setup status ----------------
function setupStatus() {
  // this computer's own Claude config: ~/.claude and ~/.claude.json, or both inside CLAUDE_CONFIG_DIR
  const dir = providers.defaultClaudeDir();
  let settings = ''; try { settings = fs.readFileSync(path.join(dir, 'settings.json'), 'utf8'); } catch {}
  let cj = ''; try { cj = fs.readFileSync(process.env.CLAUDE_CONFIG_DIR ? path.join(dir, '.claude.json') : path.join(os.homedir(), '.claude.json'), 'utf8'); } catch {}
  return {
    claude: runner.status(), hostRestart: hostRestartView(), hookInstalled: settings.includes('inbox-hook.js'), mcpInstalled: /"(dandori|devboard)"\s*:/.test(cj),
    hookPath: HOOK_PATH, mcpPath: MCP_PATH, node: nodeRuntime().command, nodeEnv: nodeRuntime().env, hookCommand: hookCommand(BIN, HOOK_PATH), dataDir: store.DATA_DIR,
    app: process.versions.electron ? 'electron' : 'node',
  };
}

// ---------------- discovery ----------------
async function discover() {
  const roots = new Map();
  for (const h of agents.history()) {
    if (!h.cwd || /scratch-workspaces/.test(h.cwd) || path.resolve(h.cwd).toLowerCase().startsWith(os.tmpdir().toLowerCase())) continue;
    if (!fs.existsSync(h.cwd)) continue;
    const info = await gitlib.repoInfo(h.cwd).catch(() => null);
    const root = info ? info.mainRoot : h.cwd;
    const r = roots.get(root) || { root, git: !!info, sessions: 0, lastAt: 0 };
    r.sessions++; r.lastAt = Math.max(r.lastAt, h.lastAt); roots.set(root, r);
  }
  const norm = s => path.resolve(s).toLowerCase();
  const known = new Set(G().projects.flatMap(p => [p.root, ...(p.extraRoots || [])]).filter(Boolean).map(norm));
  return [...roots.values()].filter(r => !known.has(norm(r.root))).sort((a, b) => b.lastAt - a.lastAt);
}

// ---------------- router ----------------
const routes = [];
const route = (method, pattern, fn) => routes.push({ method, re: new RegExp('^' + pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'), fn });

// /api/state is polled every 2.5 s by every open page (phones included), so it carries what the pages use rather
// than everything: the open attention items (groups without their members; #/attention loads those) with their
// counts, and live runs plus the 30 most recently ended (pinned agents' runs always). Full lists stay available
// from their own endpoints.
function stateAttention() {
  const { counts } = attentionFull();
  return { attention: attention(), attentionTotal: counts.items, attentionCounts: counts };
}
function stateRuns() {
  const pins = Object.entries(G().sessionNotes || {}).filter(([, n]) => n && n.pinned).map(([sid]) => sid);
  const all = runList(); const ended = all.filter(r => !r.alive).sort((a, b) => (b.endedAt || b.startedAt || 0) - (a.endedAt || a.startedAt || 0));
  const keep = new Set([...all.filter(r => r.alive), ...ended.slice(0, 30), ...ended.filter(r => pins.includes(r.sessionId))]);
  return all.filter(r => keep.has(r)).map(r => r.lastLog && r.lastLog.text && r.lastLog.text.length > 300 ? { ...r, lastLog: { ...r.lastLog, text: r.lastLog.text.slice(0, 300) } } : r);
}
route('GET', '/api/state', (q, b, u, req) => ({ version: APP_VERSION, update: updater.status(APP_VERSION, appSettings().updateCheck !== false), labels: Object.fromEntries(Object.entries(G().sessionNotes || {}).filter(([, n]) => n && n.label).map(([sid, n]) => [sid, n.label])), pins: Object.fromEntries(Object.entries(G().sessionNotes || {}).filter(([, n]) => n && n.pinned).map(([sid, n]) => [sid, n.pinned])), client: { remote: !!req.remote, device: req.device ? req.device.name : null }, assistant: Object.keys(assistantList()), settings: { suggestions: G().suggestions !== false }, app: appSettings(), usage: usageNow(), prods: G().prods || {}, stopAsked: G().stopAsked || {}, refill: G().refill || {}, budget: budgetView(), cpu: cpulimit.status(), halt: halt.view(G), projects: G().projects.map(projectSummary), agents: agentList(), runs: stateRuns(), assistantCurrent: assistantStore().current || null, ...stateAttention(), setup: setupStatus(), now: Date.now() }));
route('GET', '/api/agents', () => ({ agents: agentList(), now: Date.now() }));
route('GET', '/api/discover', () => discover());
const FOLDER_OK = ['ok', 'none', 'notgit'];
route('POST', '/api/check-folder', (q, b) => gitlib.checkFolder(b.root, b.baseBranch));
// find items by id or title across every board (command palette)
route('GET', '/api/search', (q, b, url) => {
  return { items: store.searchItems(url.searchParams.get('q')) };
});
route('POST', '/api/projects', async (q, b) => {
  if (!b.name) throw new Error('Name required');
  if (b.root && !fs.existsSync(b.root)) throw new Error('Folder not found: ' + b.root);
  const meta = store.addProject(b); refreshGit(meta.id).catch(() => {}); return meta;
});
route('GET', '/api/projects/:id', async ({ id }, b, url) => {
  const meta = projMeta(id); if (!meta) throw new Error('No such project');
  const p = store.getProject(id);
  const snap = url.searchParams.get('git') === 'force' ? await refreshGit(id, true) : (gitCache[id] || await refreshGit(id));
  const byTask = commitsByTask(p, snap);
  const tests = Object.fromEntries(Object.entries(testRuns).filter(([k]) => k.startsWith(id + '|')).map(([k, v]) => [k.split('|')[1], { ...v, output: v.output.slice(-6000) }]));
  return { meta, board: { ...p, directiveRevs: undefined }, metrics: store.metrics(p), git: snap, commitsByTask: byTask, agents: liveAgents().filter(a => a.projectId === id), fileClaims: G().fileClaims[id] || {}, tests };
});
// Commits tab: the log with merges and branches marked, one commit in full, and one file's diff in it
const rootFor = id => { const meta = projMeta(id); if (!meta) throw new Error('No such project'); return meta.root; };
route('GET', '/api/projects/:id/commits', ({ id }) => commitlog.log(rootFor(id)));
route('GET', '/api/projects/:id/commits/:hash', ({ id, hash }, b, url) => url.searchParams.has('file') ? commitlog.patch(rootFor(id), hash, url.searchParams.get('file')) : commitlog.detail(rootFor(id), hash));
// Directives tab: earlier wordings and imported copies of a directive
route('GET', '/api/projects/:id/directives/:did/versions', ({ id, did }, b, url) => {
  if (!projMeta(id)) throw new Error('No such project');
  const f = url.searchParams.get('file'); if (f) return { text: directiveDocs.readCopy(store.DATA_DIR, id, f) };
  return directiveDocs.versions(store.DATA_DIR, store.getProject(id), id, did);
});
// Agents page, organisation view: every project's lead with its recorded team
route('GET', '/api/org', () => ({ teams: plugins.lead && plugins.lead.view ? G().projects.filter(p => (G().leads || {})[p.id]).map(p => { try { const v = plugins.lead.view(p.id); return v.lead ? { projectId: p.id, lead: v.lead } : null; } catch (e) { return { projectId: p.id, error: e.message }; } }).filter(Boolean) : [] }));
route('PATCH', '/api/projects/:id', async ({ id }, b) => {
  const cur = projMeta(id); if (!cur) throw new Error('No such project');
  if (b.name !== undefined && !String(b.name).trim()) throw new Error('The project needs a name.');
  // checked only when they change, so a disconnected drive never blocks saving something else
  const root = b.root !== undefined ? String(b.root || '').trim() : cur.root || '', base = b.baseBranch !== undefined ? String(b.baseBranch || '').trim() : cur.baseBranch || '';
  const moved = root !== (cur.root || '') || base !== (cur.baseBranch || '');
  if (moved) { const c = await gitlib.checkFolder(root, base); if (!FOLDER_OK.includes(c.status)) throw new Error(c.message); }
  const patch = { ...b }; if (b.name !== undefined) patch.name = String(b.name).trim(); if (b.root !== undefined) patch.root = root || null; if (b.baseBranch !== undefined) patch.baseBranch = base;
  if (b.group !== undefined) patch.group = String(b.group || '').trim().slice(0, 40); if (b.pinned !== undefined) patch.pinned = b.pinned ? Date.now() : 0;
  const meta = store.updateProjectMeta(id, patch); if (moved) { delete gitCache[id]; refreshGit(id, true).catch(() => {}); }
  return meta;
});
route('DELETE', '/api/projects/:id', ({ id }) => { store.removeProject(id); return { ok: true }; });
route('POST', '/api/projects/:id/items', ({ id }, b) => store.createItem(id, b.itemType || (b.kind === 'bug' || b.kind === 'debt' ? 'issue' : b.kind), b, 'you'));
route('PATCH', '/api/projects/:id/items/:item', ({ id, item }, b) => {
  const p = store.getProject(id); const f = p && store.findItem(p, item); const isTask = f && f.kind === 'task';
  // validating something that was never tested needs a written reason, whichever way the change was made
  if (isTask && b.stage) { const why = review.stageProblem(f.item, b.stage, b.exemption); if (why) { const e = new Error(why); e.status = 409; throw e; } }
  const exempt = isTask && b.stage === 'validated' && !['tested', 'validated'].includes(f.item.stage) ? String(b.exemption).trim().slice(0, 1000) : null;
  const it = store.updateItem(id, item, exempt ? { ...b, appendNote: `Validated without reaching Tested. Reason: ${exempt}` } : b, 'you');
  if (exempt) { it.history[it.history.length - 1].exemption = exempt; store.logEvent(p, 'task.exemption', `${it.id} validated without reaching Tested: ${exempt}`, 'you', it.id); store.saveProject(p); }
  attnCache.at = 0; return it;
});

// ---------- validation queue (lib/review.js) ----------
// commits linked to tasks: explicit hashes, or "T12" in the subject
function commitsByTask(p, snap) {
  const byTask = {};
  if (snap && !snap.error) for (const c of snap.commits) for (const t of c.tasks) (byTask[t] ||= []).push(c);
  for (const t of p.tasks) for (const h of t.commits || []) { const c = snap?.commits?.find(x => x.hash.startsWith(h) || x.short === h); if (c && !(byTask[t.id] || []).includes(c)) (byTask[t.id] ||= []).push(c); }
  return byTask;
}
function reviewCtx(id) {
  const meta = projMeta(id); if (!meta) throw new Error('No such project');
  const board = store.getProject(id); const snap = gitCache[id];
  return { meta, board, snap, metrics: store.metrics(board), tests: testsOf(id), live: liveAgents(), by: commitsByTask(board, snap) };
}
route('GET', '/api/validation', () => ({ at: Date.now(), tasks: G().projects.flatMap(meta => { const c = reviewCtx(meta.id); return c.board.tasks.filter(t => t.stage === 'tested').map(task => review.summary({ ...c, task, commits: c.by[task.id] || [] })); }) }));
route('GET', '/api/projects/:id/review/:task', async ({ id, task: tid }) => {
  const c = reviewCtx(id); const b = c.board; const task = b.tasks.find(t => t.id === tid); if (!task) throw new Error('No such task');
  const commits = c.by[tid] || []; const s = review.summary({ ...c, task, commits });
  const sys = b.systems.find(x => x.id === task.systemId); const dir = sys && b.directives.find(x => x.id === sys.directiveId); const master = dir && dir.parentId ? b.directives.find(x => x.id === dir.parentId) : null;
  // the files of a commit never change, so they are read once
  const files = new Map(); let filesError = null;
  for (const x of commits.slice(0, 40)) {
    try { const r = await gitlib.remember(`files|${c.snap.root}|${x.hash}`, null, () => gitlib.show(c.snap.root, x.hash, { patch: false })); for (const f of r.files) { const o = files.get(f.file) || { file: f.file, add: 0, del: 0 }; o.add += f.add || 0; o.del += f.del || 0; files.set(f.file, o); } }
    catch (e) { filesError = e.message; }
  }
  const run = s.worktree ? c.tests[s.worktree] : null;
  return { summary: s, task, commits, files: [...files.values()], filesError, gitError: c.snap ? c.snap.error || null : 'Git has not been read yet.', commitsRead: Math.min(40, commits.length),
    directive: dir ? { id: dir.id, title: dir.title } : null, master: master ? { id: master.id, title: master.title } : null,
    dependsOn: sys ? (sys.dependsOn || []).map(x => b.systems.find(y => y.id === x)).filter(Boolean).map(x => ({ id: x.id, name: x.name, completion: c.metrics.systems[x.id].completion, blocking: c.metrics.systems[sys.id].blockedBy.includes(x.id) })) : [],
    issues: b.issues.filter(i => i.taskId === tid || (i.status === 'open' && task.systemId && i.systemId === task.systemId)).map(i => ({ id: i.id, kind: i.kind, severity: i.severity, title: i.title, status: i.status, linked: i.taskId === tid })),
    related: b.tasks.filter(t => t.id !== tid && t.stage === 'tested' && (c.by[t.id] || []).some(x => s.commits.includes(x.hash))).map(t => ({ id: t.id, title: t.title })),
    testOutput: run && !run.running ? run.output.slice(-6000) : '' };
});
// The user's decision on one task. `updated` is the version they were shown: if the task changed since, they are
// asked to look again. There is no way to decide on several tasks in one call.
route('POST', '/api/projects/:id/review/:task', async ({ id, task: tid }, b) => {
  const p = store.getProject(id); const t = p && p.tasks.find(x => x.id === tid); if (!t) throw new Error('No such task');
  const d = Object.hasOwn(review.DECISIONS, b.decision) ? review.DECISIONS[b.decision] : null; if (!d) throw new Error('Choose validate, revise or reject.');
  const stop = m => { const e = new Error(m); e.status = 409; throw e; };
  if (t.stage !== 'tested') stop(`${tid} is no longer awaiting validation (it is ${t.stage.replace('_', ' ')}).`);
  if (Number(b.updated) !== t.updated) stop(`${tid} changed while you were reviewing it. Check the latest version, then decide.`);
  const note = String(b.note || '').trim().slice(0, 4000); if (!note && b.decision !== 'validate') throw new Error('Say what needs to change, so the agent and the record have it.');
  const it = store.updateItem(id, tid, { stage: d.stage, ...(note ? { appendNote: `${d.word[0].toUpperCase() + d.word.slice(1)}: ${note}` } : {}) }, 'you');
  Object.assign(it.history[it.history.length - 1], { decision: b.decision, ...(note ? { note } : {}) }); store.saveProject(p); attnCache.at = 0;
  let sent = null;
  if (b.decision === 'revise' && b.tell && t.assignee && liveAgents().some(a => a.sessionId === t.assignee)) {
    try { sent = (await deliverMessage(t.assignee, { text: `[Dandori] The user reviewed ${tid} "${t.title}" and asks for revisions:\n${note}\nThe task is back in progress. Update its stage again when the changes are implemented and tested.` })).delivered || 'queued'; } catch (e) { sent = 'failed: ' + e.message; }
  }
  return { task: it, sent };
});
// a commit, or a worktree's branch against the base, as a read-only diff
route('GET', '/api/projects/:id/diff', async ({ id }, b, url) => {
  const snap = gitCache[id] || await refreshGit(id); if (!snap || snap.error) throw new Error(snap ? snap.error : 'No git data');
  const commit = url.searchParams.get('commit'), branch = url.searchParams.get('branch');
  if (commit) { if (!/^[0-9a-f]{4,64}$/i.test(commit)) throw new Error('Not a commit hash'); return gitlib.show(snap.root, commit); }
  if (!snap.worktrees.some(w => w.branch && w.branch === branch)) throw new Error('No such branch');
  return gitlib.show(snap.root, `refs/heads/${snap.base}...refs/heads/${branch}`);
});
// ---------- attention centre ----------
route('GET', '/api/attention', () => ({ ...attentionFull(), categories: attn.CATEGORIES, at: Date.now() }));
route('POST', '/api/attention/ack', (q, b) => {
  const A = (G().attnAcked ||= {}); const known = G().attnSeen || {};
  for (const k of [].concat(b.keys || [])) if (b.on === false) delete A[k]; else if (known[k]) A[k] = Date.now();
  store.saveGlobal(); attnCache.at = 0; return { ok: true };
});
route('DELETE', '/api/projects/:id/items/:item', ({ id, item }) => { store.deleteItem(id, item, 'you'); return { ok: true }; });
route('GET', '/api/projects/:id/docs', ({ id }) => {
  const meta = projMeta(id); if (!meta?.root) return [];
  const out = []; const walk = (dir, depth) => {
    let ents = []; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (e.name.startsWith('.') || e.name === 'node_modules' || e.name === 'target') continue;
      const f = path.join(dir, e.name);
      if (e.isDirectory() && depth < 2) walk(f, depth + 1);
      else if (e.isFile() && /\.md$/i.test(e.name)) out.push({ path: f, rel: path.relative(meta.root, f), size: fs.statSync(f).size, directive: /directive|roadmap|plan|tasks|agents|design/i.test(e.name) });
    }
  };
  walk(meta.root, 0); return out.sort((a, b) => b.directive - a.directive || a.rel.localeCompare(b.rel));
});
route('POST', '/api/projects/:id/import', ({ id }, b) => store.importMarkdown(id, b.file, 'you'));
// Import a directive file chosen in the browser (desktop or phone): its text is uploaded, kept in Dandori's
// directives folder, and parsed like a project doc.
route('POST', '/api/projects/:id/import-upload', ({ id }, b) => {
  if (!projMeta(id)) throw new Error('No such project');
  const name = String(b.name || 'directive.md'); const text = String(b.text || '');
  if (!/\.(md|markdown|txt)$/i.test(name)) throw new Error('Choose a Markdown (.md) or text (.txt) file.');
  if (!text.trim()) throw new Error('That file is empty.');
  if (Buffer.byteLength(text) > 2 * 1024 * 1024) throw new Error('That file is over 2 MB.');
  return store.importMarkdown(id, null, 'you', { name, text });
});
route('GET', '/api/projects/:id/brief/:task', ({ id, task }) => ({ brief: taskBrief(id, task) }));
route('POST', '/api/projects/:id/tests', ({ id }, b) => { const tr = runTests(id, b.cwd || projMeta(id).root); return { ...tr, output: '' }; });
route('POST', '/api/projects/:id/claims/clear', ({ id }, b) => { const c = G().fileClaims[id] || {}; if (b.file) delete c[b.file]; else G().fileClaims[id] = {}; store.saveGlobal(); return { ok: true }; });

route('GET', '/api/history', async () => {
  const hist = agents.history().filter(h => !isAssistantSession(h.sessionId) && !(h.cwd && path.resolve(h.cwd).toLowerCase() === ASSIST_DIR.toLowerCase()));
  // commits per project, only where git has been read (a missing project means unknown, not zero);
  // lib/git.js reads the last 120 days, so the page labels longer ranges as partial
  const commits = {};
  for (const meta of G().projects) { const s = gitCache[meta.id]; if (s && !s.error) commits[meta.id] = s.commits.map(c => ({ at: Date.parse(c.at) || 0, subject: c.subject, short: c.short, tasks: c.tasks, day: agents.localDay(Date.parse(c.at) || 0) })).filter(c => c.at); }
  return { sessions: hist, commits, commitDays: 120, today: agents.localDay(Date.now()), tz: Intl.DateTimeFormat().resolvedOptions().timeZone, redating: agents.pendingDays(), projects: G().projects.map(p => ({ id: p.id, name: p.name, color: p.color })) };
});

// Output against effort for a range of this computer's calendar days (from, to: YYYY-MM-DD, inclusive)
const dayStart = k => { const [y, m, d] = String(k).split('-').map(Number); return new Date(y, m - 1, d).getTime(); };
route('GET', '/api/efficiency', (q, b, url) => {
  const sp = url.searchParams; const pid = sp.get('project') || ''; const ok = k => /^\d{4}-\d\d-\d\d$/.test(k || '');
  if (!ok(sp.get('from')) || !ok(sp.get('to'))) throw new Error('from and to must be dates.');
  const end = new Date(dayStart(sp.get('to'))); end.setDate(end.getDate() + 1);
  let from = dayStart(sp.get('from')); const to = end.getTime();
  const metas = G().projects.filter(p => !pid || p.id === pid); if (!metas.length) throw new Error('No such project');
  const projects = metas.map(p => {
    const s = gitCache[p.id]; const L = (G().leads || {})[p.id]; const known = s && !s.error;
    const branches = known ? s.worktrees.filter(w => w.branch && w.branch !== s.base && !w.prunable).map(w => w.branch) : [];
    const hit = new Set(known ? s.conflicts.flatMap(c => [c.a, c.b]) : []);
    return { id: p.id, name: p.name, board: store.getProject(p.id), git: known ? { branches: branches.length, conflicted: branches.filter(x => hit.has(x)).length } : null,
      lead: L ? { lead: L.sessionId, team: (L.team || []).map(m => m.sessionId).filter(Boolean) } : null };
  });
  // all time starts at the first board record, which can be older than the first recorded session
  if (sp.get('all') === '1') for (const p of projects) for (const t of p.board.tasks) for (const h of t.history || []) if (h.at && h.at < from) from = dayStart(agents.localDay(h.at));
  let samples = []; try { samples = fs.readFileSync(HIST_FILE, 'utf8').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean); } catch {}
  const inRange = d => dayStart(d.day) >= from && dayStart(d.day) < to;
  const allowance = budget.history(samples, { days: Math.ceil((Date.now() - from) / 86400000) + 1 }).map(r => ({ row: r.row, label: r.label, used: r.days.filter(inRange).reduce((a, d) => a + d.used, 0) }));
  return efficiency.compute({ projects, sessions: agents.history().filter(h => !isAssistantSession(h.sessionId)), from, to, dayStart, allowance, allProjects: !pid });
});
route('POST', '/api/sessions/:sid/project', async ({ sid }, b) => {
  if (b.projectId && !G().projects.some(p => p.id === b.projectId)) throw new Error('No such project');
  // An agent Dandori runs carries its project in its run (board tools, board prompt): move the run too.
  const run = liveRuns().filter(r => r.sessionId === sid).sort((x, y) => (y.startedAt || 0) - (x.startedAt || 0))[0];
  if (run && (run.projectId || null) !== (b.projectId || null)) {
    if (run.alive && run.busy) throw new Error('This agent is working. Wait for it to finish its step, or interrupt it, then move it.');
    const lead = Object.entries(G().leads || {}).find(([, L]) => L && (L.sessionId === sid || (L.team || []).some(m => m.sessionId === sid)));
    if (lead) throw new Error(`This agent is ${lead[1].sessionId === sid ? 'the lead' : 'on the lead\'s team'} of another project. Dismiss or stop it there first.`);
    const st = runner.status().host;
    if ((st.version || 0) >= 7) await runner.reconfigure(run.id, { projectId: b.projectId || null, boardPrompt: runner.boardSystemPrompt({ projectId: b.projectId }) });
    else {
      if (run.alive) { await runner.stop(run.id); for (let i = 0; i < 40 && (await runner.get(run.id).catch(() => ({}))).alive; i++) await new Promise(r => setTimeout(r, 250)); }
      await runner.forget(run.id);
    } // older host: the next message resumes it as a new run under the new project
  }
  if (b.projectId) G().sessionProject[sid] = b.projectId; else delete G().sessionProject[sid];
  if (b.note) store.pushInbox(sid, b.note, 'dashboard');
  store.saveGlobal(); agentCache.at = 0; await runner.refresh().catch(() => {}); return { ok: true };
});
route('POST', '/api/sessions/:sid/meta', ({ sid }, b) => {
  const note = { ...(G().sessionNotes[sid] || {}) };
  for (const [k, v] of Object.entries(b || {})) {
    if (k === 'label') { const l = String(v || '').replace(/\s+/g, ' ').trim().slice(0, 48); if (l) note.label = l; else delete note.label; }
    else note[k] = v;
  }
  G().sessionNotes[sid] = note; store.saveGlobal(); agentCache.at = 0; return { ok: true, label: note.label || null };
});
// A phone on a poor connection may send the same message twice; the client id makes the repeat a no-op.
const recentMsgs = new Map(); // sid:clientId -> { at, result }
route('POST', '/api/sessions/:sid/message', async ({ sid }, b) => {
  const key = b.clientId ? sid + ':' + String(b.clientId).slice(0, 40) : null;
  for (const [k, v] of recentMsgs) if (Date.now() - v.at > 10 * 60000) recentMsgs.delete(k);
  if (key && recentMsgs.has(key)) return { ...(await recentMsgs.get(key).result), repeated: true };
  const p = deliverMessage(sid, b);
  if (key) { recentMsgs.set(key, { at: Date.now(), result: p }); p.catch(() => recentMsgs.delete(key)); }
  return p;
});
async function deliverMessage(sid, b) {
  const images = (b.images || []).filter(i => i && i.data).slice(0, 8);
  if (!b.text && !images.length) throw new Error('Empty message');
  // Dashboard-launched agent: send directly, or resume it if its process has ended.
  const runsFor = liveRuns().filter(r => r.sessionId === sid);
  const run = runsFor.find(r => r.alive) || runsFor.sort((x, y) => (y.startedAt || 0) - (x.startedAt || 0))[0];
  if (run) { const r = await runner.send(run.id, b.text || '', images, { bypass: !!b.overBudget }); agentCache.at = 0; return { delivered: run.alive ? 'now' : 'resumed', runId: r.id }; }
  // A conversation that isn't running anywhere (e.g. a Claude app session after the app closed):
  // continue it here, in the agent host, from where it left off.
  if (!liveAgents().some(a => a.sessionId === sid)) {
    const info = agents.sessionInfo(sid); if (!info) throw new Error('No transcript for this conversation.');
    if (!info.cwd || !fs.existsSync(info.cwd)) throw new Error(`Its folder no longer exists: ${info.cwd || 'unknown'}`);
    const mode = ['auto', 'acceptEdits', 'bypassPermissions', 'plan'].includes(info.permissionMode) ? info.permissionMode : 'auto';
    const r = await runner.start({ budgetBypass: !!b.overBudget, name: info.title, projectId: info.projectId, cwd: info.cwd, resumeSessionId: sid, accountId: accounts.claudeAccountForDir(info.claudeDir), permissionMode: mode, prompt: b.text || '', promptImages: images, ...(isAssistantSession(sid) ? assistantRunOpts() : {}), ...((plugins.lead && plugins.lead.resumeOpts && plugins.lead.resumeOpts(sid)) || {}) });
    agentCache.at = 0; return { delivered: 'continued', runId: r.id };
  }
  // Claude app sessions only take text through the hook: save images and point the agent at the files.
  let text = b.text || '';
  if (images.length) {
    const dir = path.join(store.DATA_DIR, 'uploads'); fs.mkdirSync(dir, { recursive: true });
    for (const im of images) {
      const ext = (im.type || 'image/png').split('/')[1].replace(/[^a-z0-9]/g, '') || 'png';
      const file = path.join(dir, `${Date.now()}-${Math.random().toString(36).slice(2, 7)}.${ext}`);
      fs.writeFileSync(file, Buffer.from(im.data, 'base64'));
      text += `${text ? '\n' : ''}[The user attached an image: ${file} — open it with the Read tool to see it]`;
    }
  }
  store.pushInbox(sid, text, 'dashboard'); agentCache.at = 0;
  return { delivered: setupStatus().hookInstalled ? 'queued' : 'queued-no-hook' };
}
// Move an idle Claude app session into Dandori: end the app's idle process (its conversation is
// saved on disk), then resume the same conversation in the agent host with any queued messages.
route('POST', '/api/sessions/:sid/takeover', async ({ sid }) => {
  agentCache.at = 0;
  const a = liveAgents().find(x => x.sessionId === sid);
  if (!a) throw new Error('That session is not running anywhere; just send it a message to continue it here.');
  if (a.managed) throw new Error('Dandori already runs this agent.');
  if (a.state === 'working') throw new Error('It is working right now. Wait until it is idle, so its current step is not cut off.');
  if (!a.pid || a.pid === process.pid) throw new Error('Could not find its process.');
  const info = agents.sessionInfo(sid); if (!info || !info.cwd || !fs.existsSync(info.cwd)) throw new Error('Its folder or conversation could not be found.');
  await new Promise(res => process.platform === 'win32' ? require('child_process').execFile('taskkill', ['/pid', String(a.pid), '/T', '/F'], { windowsHide: true }, () => res()) : (() => { try { process.kill(a.pid, 'SIGTERM'); } catch {} res(); })());
  for (let i = 0; i < 40; i++) { try { process.kill(a.pid, 0); } catch (e) { if (e.code !== 'EPERM') break; } await new Promise(r => setTimeout(r, 150)); }
  const queued = store.takeInbox(sid); store.saveGlobal();
  const prompt = queued.length ? (queued.length === 1 ? queued[0].text : 'Messages from the user, sent while you were idle:\n' + queued.map(m => '- ' + m.text).join('\n')) : '';
  const mode = ['auto', 'acceptEdits', 'bypassPermissions', 'plan', 'default'].includes(info.permissionMode) ? info.permissionMode : 'auto';
  const r = await runner.start({ name: a.name || info.title, projectId: info.projectId, cwd: info.cwd, resumeSessionId: sid, accountId: accounts.claudeAccountForDir(info.claudeDir), permissionMode: mode, prompt, ...(isAssistantSession(sid) ? assistantRunOpts() : {}), ...((plugins.lead && plugins.lead.resumeOpts && plugins.lead.resumeOpts(sid)) || {}) });
  agentCache.at = 0; return { runId: r.id, delivered: queued.length };
});
function retireSession(oldSid, newSid) {
  G().sessionNotes[oldSid] = { ...(G().sessionNotes[oldSid] || {}), replacedBy: newSid, retired: Date.now() }; store.saveGlobal();
  if (G().prods && G().prods[oldSid]) G().prods[oldSid].enabled = false; // don't keep prodding a retired agent
  const oldRun = liveRuns().find(r => r.sessionId === oldSid && r.alive);
  if (oldRun) return runner.stop(oldRun.id);
  const old = liveAgents().find(a => a.sessionId === oldSid);
  if (old && old.pid && old.pid !== process.pid) {
    if (process.platform === 'win32') require('child_process').execFile('taskkill', ['/pid', String(old.pid), '/T', '/F'], { windowsHide: true }, () => {});
    else try { process.kill(old.pid, 'SIGTERM'); } catch {}
  }
  agentCache.at = 0;
}
route('POST', '/api/sessions/:sid/shutdown', ({ sid }) => {
  // Ends the agent's process. Its conversation stays on disk and can be resumed later.
  const run = liveRuns().find(r => r.sessionId === sid && r.alive);
  if (run) { runner.stop(run.id); agentCache.at = 0; return { ok: true }; } // runner.stop also kills what it started
  const a = liveAgents().find(x => x.sessionId === sid);
  if (!a || !a.pid) throw new Error('That agent is not running.');
  if (a.pid === process.pid) throw new Error('Refusing to stop the dashboard itself.');
  cpulimit.killOwned(a.pid); // its background jobs too, not only the process tree taskkill sees
  const { execFile } = require('child_process');
  return new Promise((resolve, reject) => {
    const done = err => { agentCache.at = 0; err ? reject(new Error('Could not stop it: ' + err.message)) : resolve({ ok: true }); };
    if (process.platform === 'win32') execFile('taskkill', ['/pid', String(a.pid), '/T', '/F'], { windowsHide: true }, done);
    else { try { process.kill(a.pid, 'SIGTERM'); done(); } catch (e) { done(e); } }
  });
});
route('GET', '/api/sessions/:sid/chat', ({ sid }, b, url) => {
  const q = url.searchParams;
  const feed = agents.chatItems(sid, { after: q.get('after'), before: q.get('before') });
  const runsFor = liveRuns().filter(r => r.sessionId === sid).sort((x, y) => (y.startedAt || 0) - (x.startedAt || 0));
  return { ...feed, file: undefined, agent: liveAgents().find(a => a.sessionId === sid) || null, run: runsFor.find(r => r.alive) || runsFor[0] || null,
    inbox: (G().inbox[sid] || []).length, hookInstalled: setupStatus().hookInstalled };
});
// ---------- auto-prod: nudge idle agents to look for work on the board ----------
const PROD_TEXT = mins => `[Dandori auto-prod] You've been idle for about ${mins} minutes. Check the project board with the dandori tools: your own in-progress tasks first, then tasks in "todo" (list_tasks), and open bugs. If there is work in this project you can do now, claim it and do it, keeping the board updated as you go. If there is nothing suitable for you, reply with one line that starts with NO_WORK: and the reason, then stop.`;
function prodState(sid) { return (G().prods ||= {})[sid] || null; }
function boardVersion(pid) { const p = pid && store.getProject(pid); return p ? p.events.length + ':' + (p.events.slice(-1)[0]?.at || 0) : '0'; }
function prodTick() {
  if (halt.held(G)) return; // the kill switch is on: nothing wakes agents until the user resumes
  const prods = G().prods || {}; let dirty = false;
  for (const [sid, pr] of Object.entries(prods)) {
    if (!pr.enabled) continue;
    const run = liveRuns().filter(r => r.sessionId === sid).sort((x, y) => (y.startedAt || 0) - (x.startedAt || 0))[0];
    if (!run) continue; // only dashboard-launched agents can be woken
    if (plugins.lead && plugins.lead.prodAllowed && plugins.lead.prodAllowed(sid) === false) continue; // a stopped, paused or retired lead
    const a = liveAgents().find(x => x.sessionId === sid);
    if (run.alive && run.busy) continue;
    if (a && a.state === 'waiting') continue; // it asked you something; don't talk over it
    if (a && a.state === 'background') continue; // its own background task is still running; its notification wakes it
    // paused after "NO_WORK" until the board changes
    if (pr.pausedAt && pr.pausedAt === boardVersion(run.projectId)) continue;
    if (pr.pausedAt) { pr.pausedAt = null; dirty = true; }
    const idleSince = Math.max(run.statusSince || 0, a?.lastActivity || 0, pr.lastAt || 0);
    const mins = Math.max(1, Number(pr.minutes) || 30);
    if (Date.now() - idleSince < mins * 60000) continue;
    try { runner.send(run.id, (plugins.lead && plugins.lead.prodText && plugins.lead.prodText(sid, mins)) || PROD_TEXT(mins)).catch(() => {}); pr.lastAt = Date.now(); pr.count = (pr.count || 0) + 1; dirty = true;
      if (run.projectId) { const p = store.getProject(run.projectId); store.logEvent(p, 'agent.prod', `Auto-prodded ${run.name}`, 'dandori'); store.saveProject(p); }
    } catch {}
  }
  // after a prod, look for the agent's NO_WORK reply and pause until the board changes
  for (const [sid, pr] of Object.entries(prods)) {
    if (!pr.enabled || !pr.lastAt || pr.pausedAt) continue;
    const a = liveAgents().find(x => x.sessionId === sid);
    const run = liveRuns().find(r => r.sessionId === sid);
    if (a && a.state !== 'working' && a.lastText && /NO_WORK:/i.test(a.lastText) && (a.lastActivity || 0) >= pr.lastAt) {
      pr.pausedAt = boardVersion(run?.projectId); pr.pausedReason = a.lastText.replace(/^.*NO_WORK:\s*/is, '').slice(0, 200); dirty = true;
    }
  }
  if (dirty) store.saveGlobal();
}
setInterval(prodTick, 30000).unref();
route('POST', '/api/sessions/:sid/prod', ({ sid }, b) => {
  const prods = (G().prods ||= {});
  const pr = prods[sid] || (prods[sid] = { enabled: false, minutes: 30 });
  if (b.enabled !== undefined) { pr.enabled = !!b.enabled; if (pr.enabled) { pr.pausedAt = null; pr.lastAt = Date.now(); } }
  if (b.minutes !== undefined) { const m = Number(b.minutes); pr.minutes = Math.min(24 * 60, Math.max(1, Math.round(Number.isFinite(m) ? m : 30))); }
  store.saveGlobal(); agentCache.at = 0; return pr;
});
// ---------- reply suggestions (clickable answers + Tab autofill), made by a quick Haiku call ----------
const SUGGEST_DIR = path.join(store.DATA_DIR, 'suggest'); fs.mkdirSync(SUGGEST_DIR, { recursive: true });
const sugCache = new Map(); const sugRunning = new Map();
function makeSuggestions(userText, agentText) {
  const bin = runner.findClaude(); if (!bin) return Promise.resolve({ options: [], next: '' });
  const prompt = `You suggest replies for a person chatting with an AI coding agent. Reply with ONLY a JSON object: {"options": [...], "next": "..."}.
- options: if the agent's last message ends by asking the person something (a question or a choice), give 2-3 short replies they would likely click, each under 45 characters, most likely first. Otherwise [].
- next: the single most likely next message the person would type, under 100 characters, in their voice; "" if unclear.

THE PERSON'S LAST MESSAGE:
${String(userText).slice(-1500)}

THE AGENT'S LAST MESSAGE:
${String(agentText).slice(-3500)}`;
  return new Promise(resolve => {
    const p = spawn(bin, ['-p', '--model', 'haiku', '--output-format', 'json', '--no-session-persistence', '--tools', '', '--strict-mcp-config'], { cwd: SUGGEST_DIR, windowsHide: true });
    let out = ''; const timer = setTimeout(() => { try { p.kill(); } catch {} }, 30000);
    p.stdout.on('data', d => out += d); p.stdin.end(prompt);
    p.on('close', () => {
      clearTimeout(timer);
      try {
        const r = JSON.parse(out); const m = String(r.result || '').match(/\{[\s\S]*\}/); const j = m ? JSON.parse(m[0]) : {};
        resolve({ options: (Array.isArray(j.options) ? j.options : []).filter(x => typeof x === 'string' && x.trim()).slice(0, 3).map(x => x.trim().slice(0, 60)),
          next: typeof j.next === 'string' ? j.next.trim().slice(0, 140) : '', cost: r.total_cost_usd });
      } catch { resolve({ options: [], next: '' }); }
    });
    p.on('error', () => { clearTimeout(timer); resolve({ options: [], next: '' }); });
  });
}
route('GET', '/api/sessions/:sid/suggest', ({ sid }) => {
  if (G().suggestions === false) return { off: true, options: [], next: '' };
  const items = agents.chatItems(sid, {}).items.filter(i => (i.kind === 'user' && i.text) || i.kind === 'assistant');
  const lastA = [...items].reverse().find(i => i.kind === 'assistant'); if (!lastA) return { options: [], next: '' };
  const idx = items.lastIndexOf(lastA); const lastU = items.slice(0, idx).reverse().find(i => i.kind === 'user');
  const key = sid + ':' + lastA.at + ':' + lastA.text.length;
  if (sugCache.has(key)) return { key, ...sugCache.get(key) };
  if (!sugRunning.has(key)) sugRunning.set(key, makeSuggestions(lastU ? lastU.text : '', lastA.text).then(r => { sugCache.set(key, r); sugRunning.delete(key); if (sugCache.size > 300) sugCache.delete(sugCache.keys().next().value); return r; }));
  return sugRunning.get(key).then(r => ({ key, ...r }));
});
route('GET', '/api/app-settings', () => appSettings());
// ---------- updates (check GitHub releases; install only when the user asks, only from the PC) ----------
route('GET', '/api/update', () => updater.status(APP_VERSION, appSettings().updateCheck !== false));
route('POST', '/api/update/check', async () => { await updater.check(APP_VERSION); return updater.status(APP_VERSION, appSettings().updateCheck !== false); });
route('POST', '/api/update/install', async (q, b, u, req) => {
  if (req.remote) throw Object.assign(new Error('Updates can only be installed from the PC.'), { status: 403 });
  return updater.install(APP_VERSION);
});
setTimeout(() => { if (appSettings().updateCheck !== false) updater.check(APP_VERSION).catch(() => {}); }, 20000).unref();
route('POST', '/api/app-settings', (q, b) => saveAppSettings(b));
route('GET', '/api/usage', () => usage.refreshNow());

// ---------------- providers and accounts ----------------
// Keys go in, never out: responses only say whether an account has one (hasKey).
const keyFromPhone = (req, b) => { if (req.remote && b && b.apiKey !== undefined) { const e = new Error('API keys can only be entered on the PC.'); e.status = 403; throw e; } };
route('GET', '/api/accounts', () => ({ providers: providers.list(), accounts: accounts.list(), refusal: providers.REFUSAL }));
route('POST', '/api/accounts', (q, b, u, req) => { keyFromPhone(req, b); return accounts.create(b); });
route('PATCH', '/api/accounts/:id', ({ id }, b, u, req) => { keyFromPhone(req, b); return accounts.update(id, b); });
route('DELETE', '/api/accounts/:id', ({ id }) => {
  const busy = liveRuns().filter(r => r.alive && r.accountId === id).length;
  if (busy) throw new Error(`${busy} running agent${busy > 1 ? 's use' : ' uses'} this account; stop ${busy > 1 ? 'them' : 'it'} first.`);
  return accounts.remove(id);
});
// Signed in? Asks the provider's own CLI (claude auth status / codex login status) with the account's folder.
route('GET', '/api/accounts/:id/status', ({ id }) => accounts.status(id, { claudeBin: runner.findClaude() }));
// Sign in: open the provider's sign-in in a terminal window on this PC (never from a phone: it runs a program here).
route('POST', '/api/accounts/:id/signin', async ({ id }, b, u, req) => {
  if (req.remote) { const e = new Error('Sign-in opens a window on the PC; start it from the PC.'); e.status = 403; throw e; }
  const cmd = await accounts.signInCommand(id, { claudeBin: runner.findClaude() });
  const a = accounts.list().find(x => x.id === id);
  const r = accounts.openTerminal(`Dandori: sign in to ${a ? a.label : id}`, cmd.lines);
  return { ...r, command: cmd.script };
});
// Install the Antigravity CLI the way Google documents it (opens a window that runs Google's installer).
route('POST', '/api/providers/antigravity/install', (q, b, u, req) => {
  if (req.remote) { const e = new Error('Installing opens a window on the PC; start it from the PC.'); e.status = 403; throw e; }
  const line = 'irm https://antigravity.google/cli/install.ps1 | iex';
  return { ...accounts.openTerminal('Dandori: install the Antigravity CLI (agy)', [line, "Write-Host 'Next: open a new window and sign in with agy login, or use Sign in in Dandori.'"]), command: line };
});
// Where the Codex CLI is (it moves with every Codex app update), and an optional fixed path.
route('GET', '/api/providers/codex', async () => { const f = await providers.findCodex(true); return { ...f, version: await providers.codexVersion(f.bin) }; });
route('POST', '/api/providers/codex', async (q, b, u, req) => {
  if (req.remote) { const e = new Error('The Codex path can only be set on the PC.'); e.status = 403; throw e; }
  const f = await providers.setCodexPath(b.bin || ''); return { ...f, version: await providers.codexVersion(f.bin) };
});
// One row per account for the compact usage meter: 5-hour and weekly limits, or spend.
route('GET', '/api/usage/accounts', async (q, b, url) => ({ accounts: await usage.accountRows(url.searchParams.get('fresh') ? 0 : appSettings().usage.refreshMin * 60000), now: Date.now() }));
// Light feed for the desktop app's tray and notifications.
route('GET', '/api/notify-feed', () => ({ settings: appSettings(), usage: usageNow(), attention: attention().filter(a => a.level === 'high'),
  agents: agentList().map(a => ({ sessionId: a.sessionId, name: a.name, state: a.state, runId: a.runId || null })),
  runs: runList().map(r => ({ id: r.id, name: r.name, alive: r.alive, sessionId: r.sessionId, exitCode: r.exitCode ?? null })) }));
route('POST', '/api/settings', (q, b) => { if (b.suggestions !== undefined) G().suggestions = !!b.suggestions; store.saveGlobal(); return { suggestions: G().suggestions !== false }; });
route('DELETE', '/api/sessions/:sid/inbox', ({ sid }) => { store.takeInbox(sid); agentCache.at = 0; return { ok: true }; });
route('GET', '/api/sessions/:sid/handoff', ({ sid }) => ({ brief: agents.handoffBrief(sid) }));
route('GET', '/api/inbox/:sid', ({ sid }, b, url) => ({ messages: url.searchParams.get('take') ? store.takeInbox(sid) : (G().inbox[sid] || []) }));
// hide notices, or show them again with on: false
route('POST', '/api/dismiss', (q, b) => { for (const k of [].concat(b.keys || b.key || [])) if (b.on === false) delete G().dismissed[k]; else G().dismissed[k] = Date.now(); store.saveGlobal(); attnCache.at = 0; return { ok: true }; });

route('POST', '/api/runs', async (q, b) => {
  const meta = b.projectId ? projMeta(b.projectId) : null;
  let cwd = b.cwd || meta?.root; let branch = null;
  if (!cwd) throw new Error('Pick a project or folder');
  if (b.worktree === 'new') {
    if (!meta?.root) throw new Error('New worktrees need a project with a git folder');
    const snap = gitCache[meta.id] || await refreshGit(meta.id);
    const wt = await gitlib.addWorktree(snap.root || meta.root, b.name || 'agent', b.baseRef || snap.base || 'HEAD');
    cwd = wt.path; branch = wt.branch; refreshGit(meta.id, true).catch(() => {});
  }
  let prompt = b.prompt || '';
  if (b.taskId && meta) prompt = taskBrief(meta.id, b.taskId) + (prompt ? '\n\n## Extra instructions\n' + prompt : '');
  if (b.handoffFrom) prompt = agents.handoffBrief(b.handoffFrom) + (prompt ? '\n\n## Extra instructions\n' + prompt : '');
  if (!prompt) throw new Error('Give the agent something to do');
  const run = await runner.start({ budgetBypass: !!b.overBudget, name: b.name || (b.taskId ? b.taskId : 'Agent'), projectId: b.projectId, taskId: b.taskId, cwd, branch, prompt, accountId: b.accountId || undefined, model: b.model, effort: b.effort, ultracode: !!b.ultracode, permissionMode: b.permissionMode, readOnly: !!b.readOnly, handoffFrom: b.handoffFrom || null, addDirs: (b.addDirs || []).filter(d => d && fs.existsSync(d)) });
  if (b.handoffFrom) {
    G().sessionNotes[b.handoffFrom] = { ...(G().sessionNotes[b.handoffFrom] || {}), replacedByName: run.name }; store.saveGlobal();
    // A fresh session replaces the old one: retire the old agent as soon as the new one is
    // actually running (has a session), so a failed launch never leaves you with neither.
    const oldSid = b.handoffFrom; const t0 = Date.now();
    const waitAndRetire = setInterval(() => {
      const now = liveRuns().find(r => r.id === run.id) || liveRuns().find(r => r.name === run.name && r.startedAt >= run.startedAt);
      if (Date.now() - t0 > 120000 || (now && !now.alive && !now.sessionId)) return clearInterval(waitAndRetire); // launch failed: keep the old one
      if (!now || !now.sessionId) return;
      clearInterval(waitAndRetire);
      retireSession(oldSid, now.sessionId);
    }, 1000);
  }
  agentCache.at = 0;
  return { id: run.id, cwd, branch };
});
route('GET', '/api/runs/:id', ({ id }) => runner.get(id));
route('POST', '/api/runs/:id/message', async ({ id }, b) => ({ id: (await runner.send(id, b.text)).id }));
route('POST', '/api/runs/:id/reconfigure', async ({ id }, b) => {
  for (const d of b.addDirs || []) if (!fs.existsSync(d)) throw new Error('Folder not found: ' + d);
  await runner.reconfigure(id, { permissionMode: b.permissionMode, readOnly: b.readOnly, addDirs: b.addDirs });
  agentCache.at = 0;
  return b.text ? { id: (await runner.send(id, b.text)).id } : { id };
});
route('POST', '/api/runs/:id/permission', async ({ id }, b) => { const r = await runner.respond(id, b.requestId, b); agentCache.at = 0; return r; });
route('DELETE', '/api/runs/:id', async ({ id }) => { const r = await runner.forget(id); agentCache.at = 0; return r; });
route('POST', '/api/runs/:id/stop', async ({ id }) => { await runner.stop(id); return { ok: true }; });
// ---------- voice input transcribed on this PC (lib/voice.js, whisper.cpp) ----------
const voice = require('./lib/voice'); voice.init(store.DATA_DIR);
route('GET', '/api/voice', () => voice.status());
route('POST', '/api/voice/install', (q, b) => voice.install(b && b.model));
route('POST', '/api/voice/model', (q, b) => voice.setModel(b && b.model));
// audio: base64 16 kHz mono 16-bit WAV recorded by the page (up to 10 minutes)
route('POST', '/api/transcribe', async (q, b) => {
  const wav = Buffer.from(String(b.audio || ''), 'base64');
  if (wav.length < 44 || wav.toString('ascii', 0, 4) !== 'RIFF' || wav.toString('ascii', 8, 12) !== 'WAVE') throw new Error('Send the recording as WAV.');
  if (wav.length > 25 * 1024 * 1024) throw new Error('That recording is too long (over about 10 minutes).');
  return voice.transcribe(wav, { language: b.language });
});

// ---------- usage budget (lib/budget.js): pace weekly usage, pause accounts that run ahead ----------
const budget = require('./lib/budget');
const HIST_FILE = path.join(store.DATA_DIR, 'usage-history.jsonl');
const budgetCfg = () => budget.settings(G().budget);
let budgetRows = [], budgetLast = {}, budgetPaused = new Set();
const budgetNow = () => budget.evaluate(budgetRows, budgetCfg());
function budgetView() { const e = budgetNow(); return { settings: budgetCfg(), accounts: e, paused: Object.values(e).filter(a => a.paused).map(a => a.accountId), pausedRows: Object.values(e).flatMap(a => a.rows.filter(r => r.paused).map(r => ({ rowId: r.rowId, label: r.label, liftAt: r.liftAt }))) }; }
// every launch and message on a paused account is refused (the user can send anyway from the dashboard)
runner.setGuard(({ accountId, model, bypass }) => {
  if (bypass) return; const why = budget.pausedFor(budgetNow(), accountId || 'claude', model);
  if (why) { const e = new Error(why); e.code = 'BUDGET'; e.status = 409; throw e; }
});
async function budgetTick() {
  try { budgetRows = await usage.accountRows(5 * 60000); } catch { return; }
  const fresh = budget.sampleRows(budgetRows, budgetLast);
  if (fresh.length) try { fs.appendFileSync(HIST_FILE, fresh.map(x => JSON.stringify(x)).join('\n') + '\n'); } catch {}
  // paused limit groups (row ids: an account, or an account's group such as <id>:gemini)
  const e = budgetNow(); const cfg = budgetCfg(); const now = new Set();
  for (const a of Object.values(e)) for (const r of a.rows) if (r.paused) now.add(r.rowId);
  const groupOf = run => { const a = e[run.accountId || 'claude']; const r = budget.rowFor(a, run.model); return r ? r.rowId : null; };
  for (const id of now) if (!budgetPaused.has(id) && cfg.interrupt)
    for (const r of liveRuns().filter(r => r.alive && r.busy && groupOf(r) === id)) { try { runner.interrupt(r.id); (G().budgetInterrupted ||= {})[r.sessionId] = id; } catch {} }
  for (const id of budgetPaused) if (!now.has(id)) {
    // lifted: agents interrupted by the budget carry on (others resume through prods, leads and the user)
    const I = G().budgetInterrupted || {};
    for (const [sid, grp] of Object.entries(I)) if (grp === id) { try { await deliverMessage(sid, { text: '[Dandori] The usage budget pause has lifted. Continue where you left off.' }); } catch {} delete I[sid]; }
    store.saveGlobal();
  }
  budgetPaused = now; agentCache.at = 0;
}
// load the last recorded value of each limit so a restart doesn't write duplicates, and keep 180 days
try { const lines = fs.readFileSync(HIST_FILE, 'utf8').trim().split('\n'); const cut = Date.now() - 180 * 86400000; const keep = [];
  for (const l of lines) { try { const x = JSON.parse(l); if (x.at >= cut) { keep.push(l); budgetLast[x.row + '|' + x.key] = x; } } catch {} }
  if (keep.length < lines.length) fs.writeFileSync(HIST_FILE, keep.join('\n') + (keep.length ? '\n' : ''));
} catch {}
setInterval(() => budgetTick().catch(() => {}), 5 * 60000).unref(); setTimeout(() => budgetTick().catch(() => {}), 3000).unref();
route('GET', '/api/budget', async () => { await budgetTick(); return budgetView(); });
route('POST', '/api/budget', (q, b) => {
  const cur = budgetCfg(); const next = { ...cur };
  for (const k of ['enabled', 'interrupt']) if (b[k] !== undefined) next[k] = !!b[k];
  for (const k of ['daily', 'buffer']) if (b[k] !== undefined) next[k] = Number(b[k]);
  G().budget = budget.settings(next); store.saveGlobal(); agentCache.at = 0; return budgetView();
});
// bypass one account until its next weekly reset (or a given time), or end the bypass
route('POST', '/api/budget/bypass', (q, b) => {
  const cfg = budgetCfg(); const id = String(b.accountId || ''); if (!id) throw new Error('Which account?');
  if (b.on === false) delete cfg.bypass[id];
  else { const a = budgetNow()[id]; const until = Number(b.until) || (a && Math.max(...a.rows.map(r => r.resetsAt || 0))) || Date.now() + 7 * 86400000; cfg.bypass[id] = until; }
  G().budget = cfg; store.saveGlobal(); agentCache.at = 0; return budgetView();
});
route('GET', '/api/usage/history', (q, b, url) => {
  let samples = []; try { samples = fs.readFileSync(HIST_FILE, 'utf8').trim().split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean); } catch {}
  const days = Math.max(1, Math.min(180, Number(url.searchParams.get('days')) || 30));
  return { rows: budget.history(samples, { days, tzOffsetMin: Number(url.searchParams.get('tz')) || 0 }), since: samples.length ? samples[0].at : null, settings: budgetCfg() };
});

// ---------- resume after a usage limit ----------
// Per agent, opt-in (G().refill[sid] = { on, since, limitedAt, resumedAt }): when the agent's account runs out
// (a 5-hour or weekly limit at 100%, or the agent stopped with a usage-limit error), wait until the limit has
// reset, then send it one note to carry on. It stays on for the next time.
const refill = require('./lib/refill');
const REFILL_NOTE = '[Dandori] Your usage limit has reset. Continue where you left off; if there is nothing left to do, reply with one line and stop.';
async function refillTick() {
  if (halt.held(G)) return;
  const R = G().refill || {}; const sids = Object.keys(R).filter(k => R[k] && R[k].on); if (!sids.length) return;
  let rows = []; try { rows = await usage.accountRows(2 * 60000); } catch { return; }
  const runs = liveRuns(); let dirty = false;
  for (const sid of sids) {
    const st = R[sid]; const run = runs.filter(r => r.sessionId === sid).sort((x, y) => (y.startedAt || 0) - (x.startedAt || 0))[0] || null;
    const d = refill.decide(st, run, rows);
    if (d.limitedAt !== (st.limitedAt || null)) { st.limitedAt = d.limitedAt; dirty = true; }
    if (!d.resume) continue;
    try { await deliverMessage(sid, { text: REFILL_NOTE }); st.resumedAt = Date.now(); st.limitedAt = null; st.error = null; }
    catch (e) { st.error = e.message; }
    dirty = true;
  }
  if (dirty) { store.saveGlobal(); agentCache.at = 0; }
}
setInterval(() => refillTick().catch(() => {}), 60000).unref();
route('POST', '/api/sessions/:sid/refill', ({ sid }, b) => {
  const R = (G().refill ||= {});
  if (b && b.on) R[sid] = { on: true, since: Date.now(), limitedAt: null, resumedAt: null }; else delete R[sid];
  store.saveGlobal(); refillTick().catch(() => {}); return R[sid] || { on: false };
});
route('POST', '/api/host/restart', async () => runner.restartHost());
// Restart when idle: wait until no Dandori agent is mid-step or waiting on an approval (two checks in a row),
// then stop them, restart the agent host, and send each a short note so it carries on where it left off.
var hostRestart = { armed: false, since: null, timer: null, calm: 0, waiting: [], phase: null, error: null, last: null };
const HR_NOTE = '[Dandori] The agent host was restarted to update it. Continue where you left off; if you have nothing to do, reply with one line and stop.';
async function hostRestartTick() {
  if (!hostRestart.armed || hostRestart.phase || halt.held(G)) return;
  if (Date.now() - hostRestart.since > 2 * 3600000) { Object.assign(hostRestart, { armed: false, error: 'Gave up after 2 hours: agents never were all idle at once.' }); clearInterval(hostRestart.timer); return; }
  await runner.refresh().catch(() => {});
  const alive = liveRuns().filter(r => r.alive);
  agentCache.at = 0; const working = new Set(liveAgents().filter(a => a.state === 'working' || a.state === 'waiting' && (a.permRequests || []).length).map(a => a.sessionId));
  const busy = alive.filter(r => r.busy || (r.pending || []).length || working.has(r.sessionId));
  hostRestart.waiting = busy.map(r => (G().sessionNotes[r.sessionId] || {}).label || r.name);
  if (busy.length) { hostRestart.calm = 0; return; }
  if (++hostRestart.calm < 2) return;
  hostRestart.phase = 'restarting';
  try {
    const resume = alive.map(r => r.id);
    for (const id of resume) await runner.stop(id);
    for (let i = 0; i < 80 && liveRuns().some(r => r.alive); i++) { await new Promise(r => setTimeout(r, 250)); await runner.refresh().catch(() => {}); }
    const host = await runner.restartHost();
    let resumed = 0; for (const id of resume) { try { await runner.send(id, HR_NOTE); resumed++; } catch {} }
    Object.assign(hostRestart, { armed: false, phase: null, waiting: [], last: { at: Date.now(), version: host && host.version, resumed, of: resume.length } });
  } catch (e) { Object.assign(hostRestart, { armed: false, phase: null, error: e.message }); }
  clearInterval(hostRestart.timer); agentCache.at = 0;
}
function hostRestartView() { if (!hostRestart) return null; return { armed: hostRestart.armed, since: hostRestart.since, waiting: hostRestart.waiting, phase: hostRestart.phase, error: hostRestart.error, last: hostRestart.last }; }
// ---------- kill switch (lib/halt.js): stop every agent and everything they started; hold until the user resumes ----------
route('POST', '/api/kill-switch', async () => {
  const at = Date.now(); const { execFile } = require('child_process');
  Object.assign(hostRestart, { armed: false, waiting: [], calm: 0 }); clearInterval(hostRestart.timer);
  const prev = G().halt || { runs: [], sessions: [] };
  const runs = liveRuns().filter(r => r.alive); const runSids = new Set(runs.map(r => r.sessionId).filter(Boolean));
  // Agents this Dandori didn't launch (e.g. Claude app sessions) are ended directly, but only by the main Dandori: a sandbox
  // sees the same Claude sessions and must never stop the user's real agents (DANDORI_KILL_OTHERS=1: the mock harness).
  const mainDandori = PORT === 4317 || process.env.DANDORI_KILL_OTHERS === '1';
  const others = mainDandori ? liveAgents().filter(a => a.pid && a.pid !== process.pid && !runSids.has(a.sessionId)) : [];
  // hold first, so nothing restarts an agent while they are being stopped
  G().halt = { at, runs: [...new Set([...(prev.runs || []), ...runs.map(r => r.id)])], sessions: [...new Set([...(prev.sessions || []), ...others.map(a => a.sessionId)])] }; store.saveGlobal();
  cpulimit.killAll(); // every tracked process and agent root, for 10 s, so respawning loops die too
  await Promise.all(runs.map(r => runner.stop(r.id).catch(() => {})));
  for (const a of others) { if (process.platform === 'win32') execFile('taskkill', ['/pid', String(a.pid), '/T', '/F'], { windowsHide: true }, () => {}); else try { process.kill(a.pid, 'SIGTERM'); } catch {} }
  agentCache.at = 0;
  return { stopped: runs.length + others.length, runs: runs.length, others: others.length, contained: cpulimit.status().running, halt: halt.view(G) };
});
route('POST', '/api/kill-switch/resume', async (q, b) => {
  const h = G().halt; if (!h) return { resumed: 0, halt: null };
  delete G().halt; store.saveGlobal();
  let resumed = 0; const failed = [];
  if (b && b.resumeAgents) for (const id of h.runs || []) { try { await runner.send(id, halt.resumeNote(h.at)); resumed++; } catch (e) { failed.push(id); } }
  agentCache.at = 0;
  return { resumed, failed: failed.length, notResumed: (h.sessions || []).length, halt: null };
});
route('GET', '/api/host/restart-when-idle', () => hostRestartView());
route('POST', '/api/host/restart-when-idle', async (q, b) => {
  clearInterval(hostRestart.timer);
  if (b && b.on === false) { Object.assign(hostRestart, { armed: false, waiting: [], calm: 0 }); return hostRestartView(); }
  Object.assign(hostRestart, { armed: true, since: Date.now(), calm: 0, error: null, phase: null });
  hostRestart.timer = setInterval(() => hostRestartTick().catch(() => {}), 5000); hostRestartTick().catch(() => {});
  return hostRestartView();
});
// Model and effort for a running (or stopped) agent, for every provider. Checked against the
// provider's catalog and the Grok guard; the reply echoes what was applied ({ model, effort, applied, appliesOn }).
route('POST', '/api/runs/:id/flags', async ({ id }, b) => {
  const run = liveRuns().find(r => r.id === id); if (!run) throw new Error('No such agent');
  const flags = { effort: b.effort, ultracode: b.ultracode };
  if (b.model !== undefined || b.effort) {
    // the run's account picks the catalog; if that account was removed, fall back to the run's provider
    const { provider, opts } = accounts.raw(run.accountId || accounts.DEFAULT_ID) ? accounts.catalogFor(run.accountId || accounts.DEFAULT_ID) : { provider: run.provider || 'claude', opts: {} };
    if (b.model !== undefined) { providers.assertAllowed({ model: b.model }); await providers.checkModel(provider, b.model, opts); flags.model = b.model; }
    if (b.effort) {
      const cat = await providers.models(provider, opts); const base = (b.model !== undefined ? b.model : run.model) || '';
      const m = cat.models.find(x => x.id === base || x.id === base.replace(/-(low|medium|high|xhigh)$/, '') || (provider === 'claude' && base.includes(x.id)));
      const ok = m && m.efforts.length ? m.efforts : cat.efforts;
      if (ok.length && !ok.includes(b.effort)) { const e = new Error(`${m ? m.label : 'This model'} does not support effort "${b.effort}". Choose ${ok.join(', ')}.`); e.status = 400; throw e; }
    }
  }
  const r = await runner.setFlags(id, flags); agentCache.at = 0; return r;
});
// Model and effort catalogs: { models: [{ id, label, efforts, default }], efforts, source, error? }
route('GET', '/api/providers/:id/models', ({ id }, b, url) => providers.models(id, { force: !!url.searchParams.get('fresh') }));
route('GET', '/api/accounts/:id/models', ({ id }, b, url) => { const c = accounts.catalogFor(id); return providers.models(c.provider, { ...c.opts, force: !!url.searchParams.get('fresh') }); });
route('POST', '/api/runs/:id/interrupt', ({ id }) => { runner.interrupt(id); return { ok: true }; });
// ---------------- assistant conversations ----------------
const ASSIST_DIR = path.join(store.DATA_DIR, 'assistant');
function assistantPrompt() {
  return [
    'You are the Dandori Assistant: a general-purpose Claude chat inside Dandori, the user\'s local dashboard for managing their Claude Code agents and projects.',
    'Talk with the user like a normal Claude conversation. Questions can be about their projects and agents or about anything else at all.',
    'You can see everything in Dandori through the dandori tools:',
    '- dandori_state: all projects with progress, every running agent and what it is doing, the "needs attention" feed, and Claude plan usage. Call it whenever the question touches their work.',
    '- read_agent: the recent conversation of any agent, by name or session id.',
    '- overview, list_tasks, get_item: a project\'s board (directives, systems, tasks, bugs); pass project (name or id).',
    'You can also read the project folders directly: ' + G().projects.filter(p => p.root).map(p => `${p.name} at ${p.root}`).join('; ') + '.',
    'Only change the board or files when the user asks you to; when you do, say what you changed. You are not one of the project agents, so don\'t claim tasks or files.',
    'Keep answers concise and conversational.',
  ].join('\n');
}
function assistantRunOpts() {
  const roots = [...new Set(G().projects.flatMap(p => [p.root, ...(p.extraRoots || [])]).filter(r => r && fs.existsSync(r)))];
  return { projectId: null, addDirs: [...roots, store.DATA_DIR], systemPrompt: assistantPrompt(), role: 'assistant' };
}
function assistantList() {
  const a = assistantStore(); let changed = false;
  // learn each conversation's session id once the CLI has reported it
  for (const r of liveRuns()) if (a.runs[r.id] && r.sessionId && !a.sessions[r.sessionId]) { a.sessions[r.sessionId] = { title: a.runs[r.id].title, startedAt: a.runs[r.id].startedAt }; changed = true; }
  if (changed) store.saveGlobal();
  return a.sessions;
}
function assistantStore() { const a = (G().assistant ||= { sessions: {}, runs: {} }); a.sessions ||= {}; a.runs ||= {}; return a; }
route('POST', '/api/assistant', async (q, b) => {
  const images = (b.images || []).filter(im => im && im.data);
  if (!(b.text || '').trim() && !images.length) throw new Error('Type a message');
  fs.mkdirSync(ASSIST_DIR, { recursive: true });
  const title = (b.text || 'Image').replace(/\s+/g, ' ').trim().slice(0, 40);
  const run = await runner.start({ name: 'Assistant: ' + title, cwd: ASSIST_DIR, prompt: b.text || '', promptImages: images, permissionMode: 'default', accountId: b.accountId || undefined, model: b.model || '', effort: b.effort || '', ultracode: !!b.ultracode, ...assistantRunOpts() });
  const a = assistantStore(); a.runs[run.id] = { title, startedAt: Date.now() }; store.saveGlobal();
  // wait for the conversation's session id so the page can show it right away
  for (let i = 0; i < 60; i++) {
    const r = liveRuns().find(x => x.id === run.id);
    if (r && r.sessionId) { assistantList(); a.current = r.sessionId; store.saveGlobal(); return { id: run.id, sessionId: r.sessionId }; }
    if (r && !r.alive) break;
    await new Promise(res => setTimeout(res, 500));
  }
  return { id: run.id, sessionId: null };
});
route('GET', '/api/assistant', () => {
  const a = { sessions: assistantList() };
  const live = new Map(liveAgents().map(x => [x.sessionId, x]));
  return { conversations: Object.entries(a.sessions).map(([sid, s]) => { const ag = live.get(sid); return { sessionId: sid, title: s.title, startedAt: s.startedAt, state: ag ? ag.state : 'stopped', lastActivity: ag ? ag.lastActivity : s.startedAt }; })
    .sort((x, y) => (y.lastActivity || 0) - (x.lastActivity || 0)) };
});
route('POST', '/api/assistant/current', (q, b) => { const a = assistantStore(); a.current = b.sessionId && a.sessions[b.sessionId] ? b.sessionId : null; store.saveGlobal(); return { current: a.current }; });
route('DELETE', '/api/assistant/:sid', ({ sid }) => { const a = assistantStore(); if (a.current === sid) a.current = null; delete a.sessions[sid]; store.saveGlobal(); return { ok: true }; });
route('POST', '/api/tool', async (q, b) => { const r = await agentTool(b); return r && r.error ? Promise.reject(new Error(r.error)) : { result: r }; });
route('GET', '/api/setup', () => setupStatus());

// ---------- remote access: pairing page and PC-only management ----------
function htmlPage(res, code, title, body, extra = '') {
  res.writeHead(code, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><meta name="theme-color" content="#0d0f14">
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0d0f14;color:#e6e8ee;font:16px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}main{width:min(420px,90vw);text-align:center}
h1{font-size:22px;margin:14px 0 6px}p{color:#9aa3b5}input{width:100%;box-sizing:border-box;font:600 22px/1 ui-monospace,monospace;letter-spacing:4px;text-align:center;text-transform:uppercase;padding:14px;border-radius:12px;border:1px solid #333a4b;background:#151821;color:#fff;margin:14px 0}
button{width:100%;padding:14px;border:0;border-radius:12px;background:#d97757;color:#1a0f0a;font:650 16px system-ui}.err{color:#e5736b}.logo{width:56px;height:56px;border-radius:14px}</style></head>
<body><main><img class="logo" src="/icons/icon-192.png" alt=""><h1>${title}</h1>${body}${extra}</main></body></html>`);
}
async function pairPage(req, res) {
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const form = (code = '', err = '') => `<p>Enter the code shown on your PC under <b>Settings → Phone and remote access</b>.</p>${err ? `<p class="err">${esc(err)}</p>` : ''}
    <form method="post" action="/pair"><input name="code" value="${esc(code)}" autocomplete="one-time-code" autocapitalize="characters" maxlength="12" required autofocus><button>Pair this device</button></form>`;
  if (req.method === 'POST') {
    let raw = ''; for await (const c of req) { raw += c; if (raw.length > 2000) break; }
    const code = new URLSearchParams(raw).get('code') || '';
    try { const token = remote.redeem(code, req); res.writeHead(303, { 'Set-Cookie': remote.cookieHeader(token), Location: '/' }); return res.end(); }
    catch (e) { return htmlPage(res, 400, 'Pair with Dandori', form(code, e.message)); }
  }
  if (remote.deviceFor(req)) { res.writeHead(302, { Location: '/' }); return res.end(); }
  const code = new URL(req.url, 'http://x').searchParams.get('code') || '';
  return htmlPage(res, 200, 'Pair with Dandori', form(code));
}
route('GET', '/api/remote/status', async () => ({ enabled: !!remote.settings().enabled, devices: remote.devices(), pairing: remote.settings().pair ? { expires: remote.settings().pair.expires } : null, tailscale: await remote.tailscaleStatus(PORT) }));
route('POST', '/api/remote/enable', async (q, b) => {
  const on = !!b.on; remote.settings().enabled = on; store.saveGlobal();
  const r = await remote.setServe(on, PORT);
  return { enabled: on, serve: r, tailscale: await remote.tailscaleStatus(PORT) };
});
route('POST', '/api/remote/pair', async () => {
  const t = await remote.tailscaleStatus(PORT);
  if (!t.url) throw new Error('Tailscale is not running on this PC yet.');
  const { code, expires } = remote.startPairing(); const url = `${t.url}pair?code=${code}`;
  return { code, expires, url, qr: await require('qrcode').toString(url, { type: 'svg', margin: 1, color: { dark: '#0d0f14', light: '#ffffff' } }) };
});
route('DELETE', '/api/remote/devices/:id', ({ id }) => { remote.revoke(id); return { ok: true }; });
// Claude connector (lib/connector.js): managed from the PC only, like the rest of /api/remote
route('GET', '/api/remote/connector', () => connector.status());
route('POST', '/api/remote/connector/enable', (q, b) => connector.enable(!!b.on));
route('POST', '/api/remote/connector/rotate', () => connector.rotate());
route('POST', '/api/remote/connector/reveal', () => connector.reveal()); // the only response that carries the secret address

const MIME = { '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.json': 'application/json', '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };
const server = http.createServer((req, res) => handleRequest(req, res).catch(e => { console.error('request failed:', e && e.message); try { if (!res.headersSent) res.writeHead(500); res.end(); } catch {} }));
async function handleRequest(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const cls = remote.classify(req);
  if (cls.local) {
    // From this PC: only accept this machine's own pages (blocks other websites from driving your agents).
    const origin = req.headers.origin;
    if (origin && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) { res.writeHead(403); return res.end(); }
  } else {
    // Through Tailscale: a Tailscale address, remote access on, and a paired device (or the pairing page).
    req.remote = true;
    const ok = remote.remoteAllowed(req, cls);
    if (!ok.ok) return htmlPage(res, ok.code, 'Dandori', ok.why);
    if (url.pathname === '/pair') return pairPage(req, res);
    if (/^\/(manifest\.webmanifest|icons\/[\w.-]+\.png)$/.test(url.pathname)) { /* harmless app metadata, served below */ }
    else {
      req.device = remote.deviceFor(req);
      if (!req.device) return url.pathname.startsWith('/api/') ? send(res, 401, { error: 'This device is not paired.' }) : res.writeHead(302, { Location: '/pair' }).end();
      if (url.pathname.startsWith('/api/remote')) return send(res, 403, { error: 'Remote access can only be managed from the PC.' });
    }
  }
  if (url.pathname.startsWith('/api/')) {
    for (const r of routes) {
      if (r.method !== req.method) continue;
      const m = r.re.exec(url.pathname); if (!m) continue;
      try {
        const b = ['POST', 'PATCH', 'PUT'].includes(req.method) ? await body(req) : {};
        const params = Object.fromEntries(Object.entries(m.groups || {}).map(([k, v]) => [k, decodeURIComponent(v)]));
        const out = await r.fn(params, b, url, req);
        return send(res, 200, out ?? { ok: true });
      } catch (e) { return send(res, e.status || 400, { error: e.message }); }
    }
    return send(res, 404, { error: 'Not found' });
  }
  // bundled third-party front-end libraries (fonts, editor, terminal), served read-only from node_modules
  const vend = /^\/vendor\/(fontsource|monaco|xterm|xterm-fit)\/(.+)$/.exec(url.pathname);
  if (vend) {
    const base = { fontsource: '@fontsource', monaco: 'monaco-editor/min', xterm: '@xterm/xterm', 'xterm-fit': '@xterm/addon-fit' }[vend[1]];
    const root = path.join(path.dirname(require.resolve('qrcode/package.json')), '..', ...base.split('/'));
    let rel; try { rel = decodeURIComponent(vend[2]); } catch { res.writeHead(400); return res.end(); }
    const vf = path.normalize(path.join(root, rel));
    if (!vf.startsWith(root + path.sep) || !fs.existsSync(vf) || fs.statSync(vf).isDirectory()) { res.writeHead(404); return res.end(); }
    // file names aren't versioned, so revalidate (cheap: 304 when unchanged after an update)
    const mtime = fs.statSync(vf).mtime.toUTCString();
    if (req.headers['if-modified-since'] === mtime) { res.writeHead(304); return res.end(); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(vf)] || 'application/octet-stream', 'Cache-Control': 'no-cache', 'Last-Modified': mtime });
    return fs.createReadStream(vf).pipe(res);
  }
  let f = path.normalize(path.join(PUBLIC, url.pathname === '/' ? 'index.html' : url.pathname));
  if (!f.startsWith(PUBLIC) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) {
    if (path.extname(url.pathname)) { res.writeHead(404); return res.end(); } // a missing asset is a 404, not the app page
    f = path.join(PUBLIC, 'index.html');
  }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
  fs.createReadStream(f).pipe(res);
}
// Started directly (node server.js) or loaded by the desktop app (electron/main.js), which waits on `ready`.
// ---------- feature modules (lib/ide.js: IDE workspace; lib/lead.js: project Lead agents) ----------
// Each exports attach(ctx). They register routes with ctx.route and may handle WebSocket upgrades on ctx.server
// (call ctx.authorizeUpgrade(req) first). A module that fails to load is reported and skipped.
function authorizeUpgrade(req) {
  const cls = remote.classify(req);
  if (cls.local) { const o = req.headers.origin; return !o || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(o) ? { ok: true, remote: false } : { ok: false }; }
  const ok = remote.remoteAllowed(req, cls); if (!ok.ok) return { ok: false };
  const device = remote.deviceFor(req); return device ? { ok: true, remote: true, device } : { ok: false };
}
const pluginCtx = { route, server, store, G, projMeta, PORT, DATA_DIR: store.DATA_DIR, runner, agents, gitlib, remote, appSettings,
  liveAgents, liveRuns, agentList, runList, refreshGit, gitCache, taskBrief, isAssistantSession, authorizeUpgrade, invalidateAgents: () => { agentCache.at = 0; } };
for (const name of ['ide', 'lead']) {
  try { plugins[name] = require('./lib/' + name); if (plugins[name].attach) plugins[name].attach(pluginCtx); }
  catch (e) { if (e.code !== 'MODULE_NOT_FOUND' || !String(e.message).includes('lib' + path.sep + name) && !String(e.message).includes('lib/' + name)) console.error(`Module ${name} failed to load:`, e.message); plugins[name] = null; }
}

// OpenRouter has no rolling 5-hour figure; sample each key's total so the meter can show one.
usage.startSampling(5 * 60000);

connector.init({ dataDir: store.DATA_DIR, port: PORT, version: APP_VERSION, tsBin: remote.tsBin, agentTool: a => ASSISTANT_TOOLS[a.tool] ? ASSISTANT_TOOLS[a.tool](a.args) : agentTool(a), deliver: (sid, b) => halt.held(G) ? Promise.reject(new Error(halt.HELD)) : deliverMessage(sid, b), findProject: findProjectId,
  projectNames: () => G().projects.map(p => p.name), projectName: pid => (projMeta(pid) || {}).name || pid,
  leads: pid => liveAgents().filter(a => a.role === 'lead' && a.projectId === pid && !a.replacedBy) });

cpulimit.init({ port: PORT, binDir: BIN, dataDir: store.DATA_DIR, settings: () => appSettings().cpu, protectPids: () => { const h = runner.status().host; return h && h.pid ? [h.pid] : []; },
  rootPids: () => [...liveRuns().filter(r => r.alive && r.pid).map(r => r.pid), ...agentList().map(a => a.pid), ...testPids] });

const ready = new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(PORT, '127.0.0.1', () => { server.off('error', reject); console.log(`Dandori running at http://localhost:${PORT}  (data in ${store.DATA_DIR})`); resolve(PORT); });
});
if (require.main === module) ready.catch(e => { console.error(e.code === 'EADDRINUSE' ? `Port ${PORT} is in use: Dandori is probably already running.` : e.message); process.exit(1); });
module.exports = { server, ready, PORT };
