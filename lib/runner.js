// Agent control for the dashboard. The agent processes themselves live in a separate background
// "agent host" (host/agent-host.js), so restarting the dashboard never interrupts them.
// This module starts the host if needed, talks to it, and applies board side effects.
const { spawn, execFileSync } = require('child_process');
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const store = require('./store');
const ends = require('./end-reason');
const { nodeRuntime } = require('./node-runtime');
const accounts = require('./accounts');
const providers = require('./providers');

const HOST_PORT = Number(process.env.DEVBOARD_HOST_PORT) || 4319;
const HOST_SRC = path.join(__dirname, '..', 'host', 'agent-host.js');
const HOST_BIN = path.join(store.DATA_DIR, 'bin', 'agent-host.js');
const GUARD_SRC = path.join(__dirname, '..', 'host', 'provider-guard.js');
const GUARD_BIN = path.join(store.DATA_DIR, 'bin', 'provider-guard.js');
const TOKEN_FILE = path.join(store.DATA_DIR, 'host.token');
const MCP_SCRIPT = path.join(store.DATA_DIR, 'bin', 'board-mcp.js');
const HOST_VERSION = Number((fs.readFileSync(HOST_SRC, 'utf8').match(/const VERSION = (\d+)/) || [])[1] || 0);

// Finding the CLI runs `where` (a blocking process start) and scans folders, so remember the answer for a few
// minutes; a path that disappears (an update moved it) is looked up again at once.
let claudeCache = { at: 0, bin: null };
function findClaude() {
  if (claudeCache.bin && Date.now() - claudeCache.at < 5 * 60000 && fs.existsSync(claudeCache.bin)) return claudeCache.bin;
  claudeCache = { at: Date.now(), bin: findClaudeNow() }; return claudeCache.bin;
}
function findClaudeNow() {
  if (process.env.CLAUDE_BIN && fs.existsSync(process.env.CLAUDE_BIN)) return process.env.CLAUDE_BIN;
  try {
    const p = execFileSync(process.platform === 'win32' ? 'where' : 'which', ['claude'], { encoding: 'utf8', windowsHide: true }).split(/\r?\n/)[0].trim();
    if (p) return p;
  } catch {}
  const found = [];
  const root = path.join(os.homedir(), 'AppData', 'Local', 'Claude-Data');
  try {
    for (const acct of fs.readdirSync(root)) {
      const cc = path.join(root, acct, 'claude-code');
      try { for (const ver of fs.readdirSync(cc)) for (const h of fs.readdirSync(path.join(cc, ver))) {
        const exe = path.join(cc, ver, h, process.platform === 'win32' ? 'claude.exe' : 'claude');
        if (fs.existsSync(exe)) found.push({ exe, ver });
      } } catch {}
    }
  } catch {}
  const cmp = (a, b) => a.ver.split('.').map(Number).reduce((acc, n, i) => acc || n - (Number(b.ver.split('.')[i]) || 0), 0);
  found.sort((a, b) => cmp(b, a));
  return found[0] ? found[0].exe : null;
}

// ---------- talking to the host ----------
const token = () => { try { return fs.readFileSync(TOKEN_FILE, 'utf8').trim(); } catch { return ''; } };
function call(method, p, body) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : '';
    const req = http.request({ host: '127.0.0.1', port: HOST_PORT, path: p, method, timeout: 20000,
      headers: { 'x-devboard-token': token(), 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } }, res => {
      let d = ''; res.on('data', c => d += c);
      res.on('end', () => { let j; try { j = JSON.parse(d); } catch { return reject(new Error('Bad reply from agent host')); } res.statusCode === 200 ? resolve(j) : reject(new Error(j.error || 'Agent host error')); });
    });
    req.on('error', reject); req.on('timeout', () => { req.destroy(); reject(new Error('Agent host timed out')); });
    req.end(data);
  });
}

let hostInfo = null; // { version, pid }
function startHost() {
  fs.mkdirSync(path.dirname(HOST_BIN), { recursive: true });
  fs.copyFileSync(GUARD_SRC, GUARD_BIN); // the host requires these from its own folder
  for (const f of ['codex-driver.js', 'agy-driver.js']) fs.copyFileSync(path.join(__dirname, '..', 'host', f), path.join(store.DATA_DIR, 'bin', f));
  fs.copyFileSync(HOST_SRC, HOST_BIN);
  // detached + ignored stdio: the host outlives this dashboard process
  const rt = nodeRuntime();
  const env = { ...process.env, ...rt.env, DEVBOARD_DIR: store.DATA_DIR };
  if (!rt.viaElectron) delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(rt.command, [HOST_BIN], { detached: true, stdio: 'ignore', windowsHide: true, env });
  child.unref();
}
let ensuring = null; let hostUp = false; // hostUp: the host answered the last call (health is asked again after a failure)
function ensureHost() {
  if (hostUp && hostInfo) return Promise.resolve(hostInfo);
  if (ensuring) return ensuring;
  ensuring = (async () => {
    try { hostInfo = await call('GET', '/health'); }
    catch {
      startHost();
      for (let i = 0; i < 40; i++) { await new Promise(r => setTimeout(r, 150)); try { hostInfo = await call('GET', '/health'); break; } catch {} }
      if (!hostInfo) throw new Error('Could not start the agent host.');
    }
    // first run with a host: bring over agents the dashboard used to track itself
    if (hostInfo.fresh && (store.global.runs || []).length) { try { await call('POST', '/import', { runs: store.global.runs }); } catch {} }
    hostUp = true; return hostInfo;
  })().finally(() => { ensuring = null; });
  return ensuring;
}

// ---------- cached list (synchronous for the rest of the dashboard) ----------
let cache = { runs: [], auth: store.global.claudeAuth || { checked: 0, ok: null, message: '' }, at: 0, up: false };
async function refresh() {
  try {
    await ensureHost();
    const r = await call('GET', '/runs');
    cache = { runs: r.runs, auth: r.auth.checked ? r.auth : cache.auth, at: Date.now(), up: true };
    markEnds(r.runs);
    applySideEffects(r.runs);
    if (r.auth.checked && r.auth.checked !== (store.global.claudeAuth || {}).checked) { store.global.claudeAuth = r.auth; store.saveGlobal(); }
  } catch { cache.up = false; hostUp = false; }
  return cache;
}
// Each ended run carries ended = { kind, label, detail, failed } (lib/end-reason.js). Older hosts don't record stops, so
// a run that ended with a non-zero exit and no known stop has its log read once for a "Stopping…" line.
const stopLogged = new Map(); // run id + endedAt -> true/false, or a pending promise
function markEnds(list) {
  const asked = store.global.stopAsked || {};
  for (const r of list) {
    if (r.alive) continue;
    const k = r.id + ':' + (r.endedAt || 0); const known = stopLogged.get(k);
    if (known === true) r.stopLogged = true;
    if (!r.end && known === undefined && r.exitCode != null && r.exitCode !== 0 && ends.endOf(r, asked[r.id]).kind === 'failed') {
      stopLogged.set(k, null);
      get(r.id).then(full => stopLogged.set(k, (full.log || []).some(l => l.kind === 'info' && /^Stopping/.test(l.text || '')))).catch(() => stopLogged.delete(k));
    }
    r.ended = ends.describe(r, asked[r.id]);
  }
  if (stopLogged.size > 500) for (const k of [...stopLogged.keys()].slice(0, stopLogged.size - 500)) stopLogged.delete(k);
}
// The run list is read every second while an agent runs, every 5 s when none does (nothing changes on the host then
// except through start, send and stop, which refresh at once).
const IDLE_POLL = 5000;
setInterval(() => { if (cache.runs.some(r => r.alive) || !cache.up || Date.now() - cache.at >= IDLE_POLL - 500) refresh(); }, 1000).unref();
refresh();

// Board updates that depend on an agent's session id (known once its process has started).
const applied = new Set();
function applySideEffects(list) {
  let dirty = false;
  for (const r of list) {
    if (!r.sessionId || applied.has(r.id + r.sessionId)) continue;
    applied.add(r.id + r.sessionId);
    const g = store.global;
    if (r.projectId && g.sessionProject[r.sessionId] !== r.projectId) { g.sessionProject[r.sessionId] = r.projectId; dirty = true; }
    if (r.taskId && (g.sessionNotes[r.sessionId] || {}).taskId !== r.taskId) {
      g.sessionNotes[r.sessionId] = { ...(g.sessionNotes[r.sessionId] || {}), taskId: r.taskId }; dirty = true;
      try { const p = store.getProject(r.projectId); const t = p && p.tasks.find(x => x.id === r.taskId);
        if (t && t.assignee !== r.sessionId) store.updateItem(r.projectId, r.taskId, { assignee: r.sessionId, stage: t.stage === 'todo' ? 'in_progress' : t.stage, branch: r.branch || undefined }, r.name); } catch {}
    }
    if (r.handoffFrom && (g.sessionNotes[r.handoffFrom] || {}).replacedBy !== r.sessionId) {
      g.sessionNotes[r.handoffFrom] = { ...(g.sessionNotes[r.handoffFrom] || {}), replacedBy: r.sessionId, replacedByName: r.name }; dirty = true;
    }
  }
  if (dirty) store.saveGlobal();
}

// Hosts before v6 always name the board tools' MCP server "devboard"; newer ones use "dandori".
const toolNs = () => ((hostInfo && hostInfo.version) || 0) >= 6 ? 'dandori' : 'devboard';
function boardSystemPrompt(o) {
  const p = store.global.projects.find(x => x.id === o.projectId); const ns = toolNs();
  return [
    `You are an agent managed from the user's Dandori dashboard${p ? ` for the project "${p.name}"` : ''}.`,
    o.taskId ? `Your assigned task is ${o.taskId}. Keep it current with the ${ns} tools: move its stage to implemented when the code is in, to tested once tests cover it and pass; never mark it validated (only the user validates).` : '',
    `Use the ${ns} MCP tools to read the project board (directives, systems, tasks), report bugs and technical debt you find, and link commits to tasks.`,
    `Put the task id in commit messages (e.g. "T12: ...") so the dashboard links the commit to the task.`,
    `Before editing a file another agent is likely to touch, call ${ns} claim_files; if a file is claimed by someone else, coordinate instead of editing it.`,
    `Check ${ns} inbox when you start and between major steps: the user may have left you instructions there.`,
    `You may start ultracode or /swarm when you judge a task warrants it (large, parallel or high-stakes work); use it sparingly, as it costs far more usage. In-session sub-agents are fine for read-only work or single-file changes in your own area; other code changes go to separate Dandori agents.`,
    `Dandori tracks every process you start. When you are stopped, everything you started is killed, background jobs included. Keep long jobs in the foreground or tracked as background tasks, keep test runs to the CPU they need, and never start loops that keep launching processes on their own.`,
  ].filter(Boolean).join('\n');
}

// ---------- actions ----------
// A guard the dashboard installs (the usage budget): called before every launch and message with
// { kind, accountId, runId, bypass }; it throws to refuse. opts.budgetBypass / send(..., { bypass }) skip it.
let guard = null;
const setGuard = fn => { guard = fn; };
async function start(opts) {
  // the account decides the agent's sign-in (config folder, or provider key); none = this computer's own login
  const acct = await accounts.runConfig(opts.accountId || accounts.DEFAULT_ID);
  const budgetBypass = !!opts.budgetBypass; delete opts.budgetBypass;
  let bin;
  if (acct.provider === 'codex') { const f = await providers.findCodex(); if (!f.bin) throw new Error(f.error); bin = f.bin; }
  else if (acct.provider === 'antigravity') { bin = providers.findAgy(true); if (!bin) throw new Error('Antigravity CLI (agy) not found. Install it from antigravity.google, sign in with agy login, or set AGY_BIN.'); }
  else { bin = findClaude(); if (!bin) throw new Error('Claude Code CLI not found. Install it (https://docs.claude.com/claude-code) or set CLAUDE_BIN.'); }
  await ensureHost();
  if ((opts.effort || opts.ultracode) && (hostInfo.version || 0) < 5) throw new Error('Effort and ultracode need the newer agent host. Restart it on the Integrations page (when no Dandori agents are running), or launch without them.');
  const model = opts.model || acct.model || '';
  if (guard) guard({ kind: 'start', accountId: acct.account.id, model, bypass: budgetBypass });
  providers.assertAllowed({ provider: acct.provider, model, env: acct.env });
  const onAccount = acct.account.id !== accounts.DEFAULT_ID;
  if (acct.provider === 'antigravity' && (hostInfo.version || 0) < 11) throw new Error('Antigravity agents need the newer agent host. Restart it on the Integrations page (when no Dandori agents are running).');
  if (acct.provider === 'codex' && (hostInfo.version || 0) < 9) throw new Error('Codex agents need the newer agent host. Restart it on the Integrations page (when no Dandori agents are running).');
  if (onAccount && (hostInfo.version || 0) < 8) throw new Error('Other accounts need the newer agent host. Restart it on the Integrations page (when no Dandori agents are running), or launch on this computer\'s own Claude login.');
  delete opts.env; delete opts.secretEnv; delete opts.secretKeys; // only the account sets these
  const run = await call('POST', '/start', { ...opts, model, ...(onAccount ? { accountId: acct.account.id, provider: acct.provider, env: acct.env, secretEnv: acct.secretEnv } : {}), bin, systemPrompt: [boardSystemPrompt(opts), opts.systemPrompt].filter(Boolean).join("\n\n"),
    mcp: { name: 'dandori', command: nodeRuntime().command, args: [MCP_SCRIPT], env: { ...nodeRuntime().env, ...(opts.role ? { DEVBOARD_ROLE: opts.role } : {}), DEVBOARD_PROJECT: opts.projectId || '', DEVBOARD_URL: `http://127.0.0.1:${process.env.PORT || 4317}` } } });
  if (opts.projectId) { const p = store.getProject(opts.projectId); if (p) { store.logEvent(p, 'agent.started', `${run.name} started${opts.taskId ? ' on ' + opts.taskId : ''}`, 'dandori', opts.taskId); store.saveProject(p); } }
  await refresh(); return run;
}
// A stopped agent on a keyed account (OpenRouter) needs its key again to resume; the host never stores it.
async function secretEnvFor(id) {
  const r = cache.runs.find(x => x.id === id);
  if (!r || !r.accountId || !(r.secretKeys || []).length) return undefined; // the host ignores it for running agents
  return (await accounts.runConfig(r.accountId)).secretEnv;
}
const send = async (id, text, images, o = {}) => {
  if (guard) { const r = cache.runs.find(x => x.id === id); guard({ kind: 'send', runId: id, accountId: (r && r.accountId) || accounts.DEFAULT_ID, model: (r && r.model) || '', bypass: !!o.bypass }); }
  await ensureHost(); const r = await call('POST', `/runs/${encodeURIComponent(id)}/send`, { text, images, secretEnv: await secretEnvFor(id) }); refresh(); return r; };
// Remember that a stop was asked for: the host only reports an exit code, which cannot tell a stop from a crash.
// Stopping an agent also kills everything it started, including background jobs whose own shell has ended (lib/cpulimit.js).
// The process helper is told first, while the agent's own process still runs, so it can tell that agent's processes apart.
// o.by: who asked (user, lead, owner, kill switch, host restart, dandori); recorded here and by the host (v14).
const stop = async (id, o = {}) => { const by = String(o.by || 'dandori'); const asked = (store.global.stopAsked ||= {}); asked[id] = { at: Date.now(), by, ...(o.reason ? { reason: String(o.reason) } : {}) }; for (const k of Object.keys(asked).slice(0, -200)) delete asked[k]; store.saveGlobal();
  const pid = (cache.runs.find(x => x.id === id) || {}).pid;
  if (pid) require('./cpulimit').killOwned(pid);
  await call('POST', `/runs/${encodeURIComponent(id)}/stop`, { by, ...(o.reason ? { reason: String(o.reason) } : {}) }).catch(() => {}); refresh(); };
const setFlags = async (id, b) => {
  await ensureHost();
  if ((hostInfo.version || 0) < 5) throw new Error('Restart the agent host on the Integrations page to change effort and ultracode (it needs the newer version).');
  if (b.model !== undefined && (hostInfo.version || 0) < 12) throw new Error('Changing the model of a running agent needs the newer agent host. Restart it on the Integrations page (when no Dandori agents are running).');
  const r = await call('POST', `/runs/${encodeURIComponent(id)}/flags`, b); refresh(); return r;
};
const interrupt = async id => { await call('POST', `/runs/${encodeURIComponent(id)}/interrupt`).catch(() => {}); };
const reconfigure = async (id, o) => { const r = await call('POST', `/runs/${encodeURIComponent(id)}/reconfigure`, o); refresh(); return r; };
const respond = async (id, requestId, o) => { const r = await call('POST', `/runs/${encodeURIComponent(id)}/respond`, { requestId, ...o }); refresh(); return r; };
const forget = async id => { const r = await call('DELETE', `/runs/${encodeURIComponent(id)}`); await refresh(); return r; };
const get = async id => call('GET', `/runs/${encodeURIComponent(id)}`);
const list = () => cache.runs;
const status = () => ({ bin: findClaude(), auth: cache.auth, host: { up: cache.up, pid: hostInfo && hostInfo.pid, version: hostInfo && hostInfo.version, latest: HOST_VERSION } });

// Updating the host means restarting it, which ends running agents; only allowed when none are running.
async function restartHost() {
  const alive = cache.runs.filter(r => r.alive).length;
  if (alive) throw new Error(`${alive} agent${alive > 1 ? 's are' : ' is'} running; stop them first.`);
  await call('POST', '/shutdown-host').catch(() => {});
  await new Promise(r => setTimeout(r, 500)); hostInfo = null; hostUp = false;
  await ensureHost(); await refresh(); return status().host;
}

module.exports = { setGuard, start, send, stop, interrupt, reconfigure, respond, forget, list, get, status, findClaude, refresh, restartHost, setFlags, boardSystemPrompt };
