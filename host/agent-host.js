#!/usr/bin/env node
// Dandori agent host — owns the Claude agent processes so they keep running when the dashboard
// restarts. The dashboard starts this detached and talks to it over localhost with a secret token.
// Standalone on purpose (no requires from the app) so it can run from ~/.dandori/bin.
const http = require('http');
const { spawn, execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
// The Grok/xAI refusal and env building, shared with the dashboard (copied next to this file).
const guard = require(path.join(__dirname, 'provider-guard.js'));
// Codex agents (codex app-server); also copied next to this file.
const codexDriver = require(path.join(__dirname, 'codex-driver.js'));
// Antigravity agents (agy acp); also copied next to this file.
const agyDriver = require(path.join(__dirname, 'agy-driver.js'));

const VERSION = 14;
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
// ~/.dandori, or the older ~/.dandori if that's where an existing install keeps its data
const DATA_DIR = (process.env.DANDORI_DIR || process.env.DEVBOARD_DIR || (fs.existsSync(path.join(os.homedir(), '.devboard')) && !fs.existsSync(path.join(os.homedir(), '.dandori')) ? path.join(os.homedir(), '.devboard') : path.join(os.homedir(), '.dandori')));
const PORT = Number(process.env.DEVBOARD_HOST_PORT) || 4319;
const STATE_FILE = path.join(DATA_DIR, 'host-runs.json');
const TOKEN_FILE = path.join(DATA_DIR, 'host.token');
fs.mkdirSync(path.join(DATA_DIR, 'runs'), { recursive: true });

let TOKEN; try { TOKEN = fs.readFileSync(TOKEN_FILE, 'utf8').trim(); } catch {}
if (!TOKEN) { TOKEN = crypto.randomBytes(24).toString('hex'); fs.writeFileSync(TOKEN_FILE, TOKEN, { mode: 0o600 }); }

const runs = new Map();
// Account secrets (API keys) per run: memory only, never written to host-runs.json or returned.
const secrets = new Map();
let auth = { checked: 0, ok: null, message: '' };
let fresh = true;

// ---------- persistence ----------
let saveTimer = null;
function persist() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    const out = { auth, runs: [...runs.values()].map(r => ({ ...strip(r), log: r.log.slice(-120) })) };
    const tmp = STATE_FILE + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(out)); fs.renameSync(tmp, STATE_FILE);
  }, 300);
}
function strip(r) {
  const { proc, exited, pending, log, waiters, cx, ...rest } = r;
  return rest;
}
try {
  const saved = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  auth = saved.auth || auth; fresh = false;
  for (const r of saved.runs || []) {
    if (!r.sessionId && !r.alive) continue;
    if (Date.now() - (r.startedAt || 0) > 7 * 86400000) continue;
    runs.set(r.id, { ...r, alive: false, busy: false, pending: [], proc: null, endedAt: r.endedAt || Date.now(), ...(r.alive && !r.stopReq ? { stopReq: { by: 'host restart', at: Date.now() } } : {}),
      log: [...(r.log || []), ...(r.alive ? [{ at: Date.now(), kind: 'info', text: 'The agent host restarted, which ended this agent. Send a message to resume the same conversation.' }] : [])] });
  }
} catch {}

const push = (run, e) => { if (e.text && secrets.has(run.id)) e = { ...e, text: guard.redact(e.text, secrets.get(run.id)) }; run.log.push({ at: Date.now(), ...e }); if (run.log.length > 400) run.log.splice(0, run.log.length - 400); };
const newId = () => 'run-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 4);
const codex = codexDriver.create({ DATA_DIR, push: (run, e) => push(run, e), persist: () => persist() });
const agy = agyDriver.create({ DATA_DIR, push: (run, e) => push(run, e), persist: () => persist(), guard });
// Non-Claude agents go through their driver; Claude agents through the code below.
const driverFor = run => run.provider === 'codex' ? codex : run.provider === 'antigravity' ? agy : null;

const mcpKey = run => (run.mcp && /^[a-z]+$/.test(run.mcp.name || '') ? run.mcp.name : 'devboard');
function mcpConfigFile(run) {
  if (!run.mcp) return null;
  const file = path.join(DATA_DIR, 'runs', run.id + '.mcp.json');
  fs.writeFileSync(file, JSON.stringify({ mcpServers: { [mcpKey(run)]: { type: 'stdio', command: run.mcp.command, args: run.mcp.args,
    env: { ...(run.mcp.env || {}), ...(run.env && run.env.CLAUDE_CONFIG_DIR ? { CLAUDE_CONFIG_DIR: run.env.CLAUDE_CONFIG_DIR } : {}), DEVBOARD_AGENT: run.id } } } }, null, 2));
  return file;
}

// ---------- process management ----------
function start(opts) {
  if (!opts.bin || !fs.existsSync(opts.bin)) throw new Error(opts.provider === 'codex' ? 'Codex CLI not found.' : opts.provider === 'antigravity' ? 'Antigravity CLI (agy) not found.' : 'Claude Code CLI not found.');
  const runEnv = guard.cleanEnv(opts.env), secretEnv = guard.cleanEnv(opts.secretEnv);
  guard.assertAllowed({ provider: opts.provider, model: opts.model, env: { ...runEnv, ...secretEnv } });
  if (opts.secretKeys && opts.secretKeys.some(k => !secretEnv[k])) throw new Error('This agent\'s account key is not available to the agent host. Send the message from the Dandori dashboard.');
  const id = newId();
  const run = {
    id, name: opts.name || 'Agent', projectId: opts.projectId || null, taskId: opts.taskId || null, cwd: opts.cwd, branch: opts.branch || null,
    accountId: opts.accountId || null, provider: opts.provider || 'claude', env: runEnv, secretKeys: Object.keys(secretEnv),
    model: opts.model || '', effort: validEffort(opts.provider, opts.effort), ultracode: !!opts.ultracode, applied: null, permissionMode: opts.permissionMode || 'auto', readOnly: !!opts.readOnly, handoffFrom: opts.handoffFrom || null,
    addDirs: (opts.addDirs || []).filter(Boolean), bin: opts.bin, systemPrompt: opts.systemPrompt || '', mcp: opts.mcp || null,
    sessionId: opts.resumeSessionId || null, startedAt: Date.now(), statusSince: Date.now(), alive: true, busy: true,
    pending: [], log: opts.log || [], cost: null, proc: null,
  };
  runs.set(id, run);
  if (run.secretKeys.length) secrets.set(id, secretEnv);
  if (driverFor(run)) {
    const env = guard.buildSpawnEnv(process.env, run.env, secretEnv, id);
    driverFor(run).start(run, opts, args => spawn(run.bin, args, { cwd: run.cwd, windowsHide: true, env }));
    if (opts.prompt || (opts.promptImages && opts.promptImages.length)) send(id, opts.prompt || '', opts.promptImages);
    persist();
    return run;
  }
  const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--permission-mode', run.permissionMode, '-n', run.name];
  const mcpFile = mcpConfigFile(run); if (mcpFile) args.push('--mcp-config', mcpFile);
  if (run.systemPrompt) args.push('--append-system-prompt', run.systemPrompt);
  args.push('--allowedTools', 'mcp__' + mcpKey(run));   // board tools never need approval
  args.push('--permission-prompt-tool', 'stdio');        // everything else is relayed to the dashboard
  for (const d of run.addDirs) args.push('--add-dir', d);
  if (run.readOnly) args.push('--disallowedTools', 'Edit Write NotebookEdit MultiEdit');
  if (run.model) args.push('--model', run.model);
  if (run.effort) args.push('--effort', run.effort);
  if (run.ultracode) args.push('--settings', JSON.stringify({ ultracode: true }));
  if (opts.resumeSessionId) args.push('--resume', opts.resumeSessionId);
  const env = guard.buildSpawnEnv(process.env, run.env, secretEnv, id); // also keeps Node mode out of agents' tools
  const proc = spawn(run.bin, args, { cwd: run.cwd, windowsHide: true, env });
  run.proc = proc; run.pid = proc.pid;
  run.exited = new Promise(res => proc.on('exit', res));
  push(run, { kind: 'info', text: `Started in ${run.cwd}${run.branch ? ' on ' + run.branch : ''} (${run.permissionMode}${run.readOnly ? ', read-only' : ''})` });
  let buf = '';
  proc.stdout.on('data', d => {
    buf += d.toString('utf8'); const lines = buf.split('\n'); buf = lines.pop();
    for (const l of lines) { if (!l.trim()) continue; try { onEvent(run, JSON.parse(l)); } catch { push(run, { kind: 'raw', text: l.slice(0, 500) }); } }
  });
  proc.stderr.on('data', d => push(run, { kind: 'stderr', text: d.toString('utf8').slice(0, 800) }));
  proc.stdin.on('error', () => {});
  proc.on('error', e => { push(run, { kind: 'error', text: e.message }); run.alive = false; run.busy = false; persist(); });
  proc.on('exit', code => { run.pending = []; run.alive = false; run.busy = false; run.exitCode = code; run.endedAt = Date.now(); push(run, { kind: 'info', text: `Exited (${code})` }); persist(); });
  if (opts.prompt || (opts.promptImages && opts.promptImages.length)) send(id, opts.prompt || '', opts.promptImages);
  persist();
  return run;
}

// Runs on another account (own config folder or provider) say nothing about this computer's own login.
// Claude's effort levels are fixed; Codex and agy list their own (checked by the dashboard).
function validEffort(provider, e) { return EFFORTS.includes(e) || ((provider === 'codex' || provider === 'antigravity') && /^[a-z]{2,20}$/.test(e || '')) ? e : ''; }

const ownLogin = run => !run.env || !Object.keys(run.env).length;

function onEvent(run, ev) {
  if (ev.type === 'control_request' && ev.request && ev.request.subtype === 'can_use_tool') {
    const q = ev.request;
    run.pending.push({ requestId: ev.request_id, tool: q.display_name || q.tool_name, toolName: q.tool_name, input: q.input || {}, description: q.description || '',
      reason: q.decision_reason || q.reason || '', blockedPath: q.blocked_path || null, suggestions: q.permission_suggestions || [], at: Date.now() });
    push(run, { kind: 'perm', text: `Asks permission: ${q.display_name || q.tool_name} ${q.description || ''}` });
    return;
  }
  if (ev.type === 'control_request') {
    try { run.proc.stdin.write(JSON.stringify({ type: 'control_response', response: { subtype: 'error', request_id: ev.request_id, error: 'Not supported by Dandori' } }) + '\n'); } catch {}
    return;
  }
  if (ev.type === 'control_response') { const w = ev.response && run.waiters && run.waiters[ev.response.request_id]; if (w) { delete run.waiters[ev.response.request_id]; w(ev.response); } return; }
  if (ev.type === 'system' && ev.subtype === 'init') {
    run.sessionId = ev.session_id; run.model = ev.model || run.model;
    push(run, { kind: 'info', text: `Session ${ev.session_id}` }); persist();
    // learn the effort/ultracode the session actually runs with (ultracode needs a model that supports it)
    if (!run.applied) control(run, { subtype: 'get_settings' }).then(s => { if (s.applied) { run.applied = { effort: s.applied.effort || null, ultracode: !!s.applied.ultracode, ultracodeAvailable: s.applied.ultracodeAvailable !== false, model: s.applied.model || null }; persist(); } }).catch(() => {});
  } else if (ev.type === 'assistant') {
    if (!run.busy) { run.busy = true; run.statusSince = Date.now(); } // a turn the dashboard didn't start (resume, queued message, background task)
    for (const b of ev.message?.content || []) {
      if (b.type === 'text' && b.text.trim()) push(run, { kind: 'text', text: b.text });
      if (b.type === 'tool_use') push(run, { kind: 'tool', text: `${b.name} ${JSON.stringify(b.input).slice(0, 300)}` });
    }
  } else if (ev.type === 'user') {
    if (!run.busy && (ev.message?.content || []).some(b => b.type === 'tool_result')) { run.busy = true; run.statusSince = Date.now(); }
    for (const b of ev.message?.content || []) if (b.type === 'tool_result' && b.is_error) push(run, { kind: 'tool-error', text: String(typeof b.content === 'string' ? b.content : JSON.stringify(b.content)).slice(0, 400) });
  } else if (ev.type === 'result') {
    run.pending = []; run.busy = false; run.statusSince = Date.now(); run.cost = ev.total_cost_usd ?? run.cost;
    if (ev.is_error || /not logged in/i.test(ev.result || '')) {
      push(run, { kind: 'error', text: ev.result || ev.subtype });
      if (USAGE_LIMIT.test(ev.result || '')) run.usageHit = Date.now();
      if (ownLogin(run) && /not logged in|login/i.test(ev.result || '')) auth = { checked: Date.now(), ok: false, message: ev.result };
    } else { run.usageHit = null; push(run, { kind: 'done', text: `Turn finished${ev.total_cost_usd != null ? ` · $${ev.total_cost_usd.toFixed(2)}` : ''}` }); if (ownLogin(run)) auth = { checked: Date.now(), ok: true, message: '' }; }
    persist();
  }
}

function send(id, text, images, secretEnv) {
  const run = runs.get(id); if (!run) throw new Error('No such agent');
  if (!run.alive) {
    const live = [...runs.values()].find(r => r.alive && r.sessionId && r.sessionId === run.sessionId);
    if (live) return send(live.id, text, images);
    if (!run.sessionId) throw new Error('This agent never started a session; launch a new one.');
    const next = start({ ...run, resumeSessionId: run.sessionId, prompt: text, promptImages: images, log: run.log.slice(-200), secretEnv: (secretEnv && Object.keys(secretEnv).length ? secretEnv : secrets.get(id)) || {} });
    runs.delete(id); secrets.delete(id); persist();
    return next;
  }
  if (driverFor(run)) return driverFor(run).send(run, text, images);
  const content = images && images.length
    ? [...(text ? [{ type: 'text', text }] : []), ...images.map(im => ({ type: 'image', source: { type: 'base64', media_type: im.type || 'image/png', data: im.data } }))]
    : text;
  run.proc.stdin.write(JSON.stringify({ type: 'user', message: { role: 'user', content } }) + '\n');
  run.busy = true; run.statusSince = Date.now();
  push(run, { kind: 'you', text: text + (images && images.length ? ` [${images.length} image${images.length > 1 ? 's' : ''}]` : '') });
  return run;
}

// Who asked for a stop is recorded, so a forced stop (on Windows taskkill ends the process with exit 1) never reads as a failure.
function stop(id, o = {}) {
  const run = runs.get(id); if (!run || !run.alive) return;
  run.stopReq = { by: String(o.by || 'dandori').slice(0, 60), ...(o.reason ? { reason: String(o.reason).slice(0, 120) } : {}), at: Date.now() };
  push(run, { kind: 'info', text: 'Stopping…' });
  if (process.platform === 'win32') execFile('taskkill', ['/pid', String(run.pid), '/T', '/F'], { windowsHide: true }, () => {});
  else run.proc.kill('SIGTERM');
}

// The standard board prompt opens every agent's system prompt; a project move swaps just that block.
const BOARD_BLOCK = /^You are an agent managed from the user's Dandori dashboard[\s\S]*?instructions there\./;
async function reconfigure(id, { permissionMode, readOnly, addDirs, systemPrompt, projectId, boardPrompt }) {
  const run = runs.get(id); if (!run) throw new Error('No such agent');
  if (run.alive) { stop(id, { by: 'dandori', reason: 'restarted with new settings' }); await Promise.race([run.exited, new Promise(r => setTimeout(r, 8000))]); }
  if (permissionMode) run.permissionMode = permissionMode;
  if (readOnly !== undefined) run.readOnly = !!readOnly;
  if (Array.isArray(addDirs)) run.addDirs = addDirs.filter(Boolean);
  if (systemPrompt) run.systemPrompt = systemPrompt;
  if (projectId !== undefined) {
    // moving projects: the board tools and the board prompt follow the agent to its new project
    run.projectId = projectId || null; run.taskId = null;
    if (run.mcp) run.mcp.env = { ...(run.mcp.env || {}), DEVBOARD_PROJECT: projectId || '' };
    if (boardPrompt && !systemPrompt) run.systemPrompt = BOARD_BLOCK.test(run.systemPrompt || '') ? run.systemPrompt.replace(BOARD_BLOCK, () => boardPrompt) : [boardPrompt, run.systemPrompt].filter(Boolean).join('\n\n');
    push(run, { kind: 'info', text: projectId ? `Moved to project ${projectId}; the next message resumes the conversation there.` : 'Removed from its project; the next message resumes the conversation.' });
    persist(); return run;
  }
  push(run, { kind: 'info', text: `Permissions set to ${run.permissionMode}${run.readOnly ? ', read-only' : ''}; the next message resumes the conversation with them.` });
  persist(); return run;
}

function respond(id, requestId, { allow, always, message, answers }) {
  const run = runs.get(id); if (!run || !run.alive) throw new Error('This agent is not running.');
  if (driverFor(run)) return driverFor(run).respond(run, requestId, { allow, always, message });
  const p = run.pending.find(x => x.requestId === requestId); if (!p) throw new Error('That request was already answered.');
  const response = allow
    ? { behavior: 'allow', updatedInput: answers ? { ...p.input, answers } : p.input,
        ...(always && p.suggestions.length ? { updatedPermissions: p.suggestions.map(s => ({ ...s, destination: 'session' })) } : {}) }
    : { behavior: 'deny', message: message || 'The user denied this from the Dandori dashboard.' };
  run.proc.stdin.write(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: requestId, response } }) + '\n');
  run.pending = run.pending.filter(x => x !== p);
  push(run, { kind: 'info', text: `${allow ? (always ? 'Allowed for this session' : 'Allowed once') : 'Denied'}: ${p.tool} ${p.description}` });
  return { ok: true };
}

// Ask the running CLI something over its control channel and wait for the answer.
function control(run, request, timeoutMs = 10000) {
  return new Promise((resolve, reject) => {
    const rid = 'ctl-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    run.waiters = run.waiters || {};
    const t = setTimeout(() => { delete run.waiters[rid]; reject(new Error('The agent did not answer.')); }, timeoutMs);
    run.waiters[rid] = r => { clearTimeout(t); r.subtype === 'error' ? reject(new Error(r.error || 'Refused')) : resolve(r.response || {}); };
    try { run.proc.stdin.write(JSON.stringify({ type: 'control_request', request_id: rid, request }) + '\n'); } catch (e) { clearTimeout(t); delete run.waiters[rid]; reject(e); }
  });
}
// Effort and ultracode: saved for later resumes, and applied live if the agent is running.
async function setFlags(id, b) {
  const run = runs.get(id); if (!run) throw new Error('No such agent');
  if (b.model !== undefined) guard.assertAllowed({ provider: run.provider, model: b.model });
  const patch = {}; const prev = { model: run.model, effort: run.effort };
  if (b.effort !== undefined) { run.effort = validEffort(run.provider, b.effort); patch.effortLevel = run.effort || null; }
  if (b.ultracode !== undefined && !driverFor(run)) { run.ultracode = !!b.ultracode; patch.ultracode = run.ultracode; }
  if (b.model !== undefined) run.model = String(b.model || '');
  persist();
  // what was applied is echoed back; a reply without "model" means an older host that ignores it
  const echo = extra => ({ model: run.model || null, effort: run.effort || null, ultracode: !!run.ultracode, saved: true, ...extra });
  if (!run.alive) return echo({ applied: null, appliesOn: 'next-message' });
  if (driverFor(run)) {
    try { const r = await driverFor(run).setFlags(run, { model: b.model !== undefined, effort: b.effort !== undefined }); persist(); return echo(r); }
    catch (e) { Object.assign(run, prev); persist(); throw e; }
  }
  if (b.model) {
    try { const r = await control(run, { subtype: 'set_model', model: b.model }); run.model = r.model || b.model; push(run, { kind: 'info', text: `Model ${run.model}` }); }
    catch (e) { run.model = prev.model; persist(); throw e; }
  }
  if (Object.keys(patch).length) await control(run, { subtype: 'apply_flag_settings', settings: patch });
  const s = await control(run, { subtype: 'get_settings' });
  run.applied = s.applied ? { effort: s.applied.effort || null, ultracode: !!s.applied.ultracode, ultracodeAvailable: s.applied.ultracodeAvailable !== false, model: s.applied.model || null } : null;
  push(run, { kind: 'info', text: `Effort ${run.applied && run.applied.effort || run.effort || 'default'}, ultracode ${run.applied ? (run.applied.ultracode ? 'on' : 'off') : (run.ultracode ? 'on' : 'off')}` });
  persist(); return echo({ applied: run.applied, appliesOn: 'now' });
}
function interrupt(id) {
  const run = runs.get(id); if (!run || !run.alive) return;
  if (driverFor(run)) return driverFor(run).interrupt(run);
  run.proc.stdin.write(JSON.stringify({ type: 'control_request', request_id: 'int-' + Date.now(), request: { subtype: 'interrupt' } }) + '\n');
  push(run, { kind: 'info', text: 'Interrupt sent' });
}

function forget(id) {
  const run = runs.get(id); if (!run) throw new Error('No such agent');
  if (run.alive) throw new Error('Shut it down first.');
  const sid = run.sessionId;
  for (const [k, r] of runs) if (k === id || (sid && r.sessionId === sid && !r.alive)) { runs.delete(k); secrets.delete(k); }
  persist(); return { ok: true };
}

// Older dashboards kept their run list themselves; bring those in once so they stay resumable.
function importRuns(list) {
  let n = 0;
  for (const r of list || []) {
    if (!r.sessionId || runs.has(r.id) || [...runs.values()].some(x => x.sessionId === r.sessionId)) continue;
    runs.set(r.id, { ...r, alive: false, busy: false, pending: [], proc: null, endedAt: r.endedAt || Date.now(), log: [{ at: Date.now(), kind: 'info', text: 'Send a message to resume this conversation.' }] });
    n++;
  }
  fresh = false; persist(); return { imported: n };
}

// How a run ended: stopped (by whom), usage limit, finished (exit 0) or failed (exit N). null while it runs.
const USAGE_LIMIT = /usage limit|rate limit|limit reached|out of (extra )?usage|credit balance|quota/i;
function endOf(r) {
  if (r.alive) return null;
  if (r.stopReq) return { kind: 'stopped', by: r.stopReq.by, ...(r.stopReq.reason ? { reason: r.stopReq.reason } : {}) };
  if (r.usageHit) return { kind: 'usage' };
  if (r.exitCode === 0) return { kind: 'finished' };
  if (r.exitCode != null) return { kind: 'failed', code: r.exitCode };
  return null;
}
function summary(r) {
  return { ...strip(r), end: endOf(r), bin: undefined, systemPrompt: undefined, mcp: undefined, waiters: undefined, env: undefined,
    pending: (r.pending || []).map(p => ({ ...p, input: p.toolName === 'AskUserQuestion' ? p.input : undefined, inputText: JSON.stringify(p.input, null, 1).slice(0, 4000) })),
    lastLog: r.log.slice(-1)[0] || null };
}

// ---------- HTTP ----------
const routes = {
  'GET /health': () => ({ ok: true, version: VERSION, pid: process.pid, fresh, runs: runs.size }),
  'GET /runs': () => ({ auth, runs: [...runs.values()].map(summary) }),
  'POST /start': b => summary(start(b)),
  'POST /import': b => importRuns(b.runs),
  'POST /shutdown-host': () => { const alive = [...runs.values()].filter(r => r.alive).length; if (alive && !process.env.FORCE) throw new Error(`${alive} agents are running`); setTimeout(() => process.exit(0), 100); return { ok: true }; },
};
const runRoutes = {
  'GET': (r) => ({ ...summary(r), log: r.log }),
  'POST send': (r, b) => summary(send(r.id, b.text || '', b.images, b.secretEnv)),
  'POST stop': (r, b) => { stop(r.id, b); return { ok: true }; },
  'POST interrupt': (r) => { interrupt(r.id); return { ok: true }; },
  'POST flags': (r, b) => setFlags(r.id, b),
  'POST reconfigure': async (r, b) => summary(await reconfigure(r.id, b)),
  'POST respond': (r, b) => respond(r.id, b.requestId, b),
  'DELETE': (r) => forget(r.id),
};

const server = http.createServer(async (req, res) => {
  const reply = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
  if (req.headers['x-devboard-token'] !== TOKEN || !/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(req.headers.host || '') || req.headers.origin) return reply(403, { error: 'forbidden' });
  let body = '';
  req.on('data', c => { body += c; if (body.length > 80e6) req.destroy(); });
  req.on('end', async () => {
    try {
      const b = body ? JSON.parse(body) : {};
      const url = new URL(req.url, 'http://x');
      const key = `${req.method} ${url.pathname}`;
      if (routes[key]) return reply(200, await routes[key](b));
      const m = url.pathname.match(/^\/runs\/([^/]+)(?:\/([a-z]+))?$/);
      if (m) {
        const run = runs.get(decodeURIComponent(m[1])); if (!run) return reply(404, { error: 'No such agent' });
        const fn = runRoutes[m[2] ? `${req.method} ${m[2]}` : req.method];
        if (fn) return reply(200, await fn(run, b));
      }
      reply(404, { error: 'not found' });
    } catch (e) { reply(400, { error: e.message }); }
  });
});
server.on('error', e => { if (e.code === 'EADDRINUSE') process.exit(0); throw e; }); // another host is already running
server.listen(PORT, '127.0.0.1', () => console.log(`Dandori agent host v${VERSION} on 127.0.0.1:${PORT} (pid ${process.pid})`));
