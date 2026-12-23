// Claude connector: lets Claude chats (including voice calls on the phone) use Dandori through claude.ai's
// custom connectors. Off by default.
//
// What is exposed, and how it is kept small:
// - A separate listener on 127.0.0.1 (main port - 1) that answers exactly one path, /mcp/<secret>, with the
//   MCP Streamable HTTP protocol (JSON responses, no sessions). Every other request gets a bare 404.
// - Tailscale Funnel publishes only that listener, on HTTPS port 10000. Dandori's own UI and API are never
//   published by it (phone access stays on `tailscale serve`, visible to your own devices only).
// - Its own short tool list: read the dashboard and conversations, add tasks, directives, bugs and log lines,
//   and message a project's lead. No stopping agents, no permission or model changes, no file access.
// - Every tool call is logged (shown under Settings), requests are rate limited and bodies capped.
// - The secret lives in <data>/connector.json, never in /api/state. Rotating it cuts off the old address.
// - status() never carries the secret: the settings page gets the public host and a masked address, and asks for
//   the full address (reveal) only when the user presses Reveal or Copy. Notes, errors and the call log are redacted.
const http = require('http'); const fs = require('fs'); const path = require('path'); const crypto = require('crypto');
const { execFile } = require('child_process');

const FUNNEL_PORT = 10000;
let deps = null; let file = null; let logFile = null; let srv = null; let cfg = null;
const hits = []; // request timestamps for the rate limit

function load() { if (!cfg) { try { cfg = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { cfg = { enabled: false, secret: null }; } } return cfg; }
function save() { fs.writeFileSync(file, JSON.stringify(cfg, null, 1)); }
const port = () => Number(process.env.DANDORI_CONNECTOR_PORT) || (deps.port - 1);
function readLog() { try { return JSON.parse(fs.readFileSync(logFile, 'utf8')); } catch { return []; } }
// anything that could echo the address back (a tool argument, Tailscale's output) loses the secret part first
const redact = s => { const sec = load().secret; let t = String(s ?? ''); if (sec) t = t.split(sec).join('[hidden]'); return t.replace(/(\/mcp\/)[A-Za-z0-9_-]{16,}/g, '$1[hidden]'); };
function addLog(entry) { const l = readLog(); l.push({ at: Date.now(), ...entry }); fs.writeFileSync(logFile, JSON.stringify(l.slice(-100))); }

const str = d => ({ type: 'string', description: d });
const PROJ = str('Project name or id');
const TOOLS = [
  { name: 'dandori_state', description: 'Everything on the dashboard: projects with progress, every running agent (state, project, task, what it is doing), the needs-attention feed and plan usage. Call this first.', inputSchema: { type: 'object', properties: {} } },
  { name: 'read_agent', description: "Read an agent's recent conversation (what it was asked, what it said, the tools it ran).", inputSchema: { type: 'object', properties: { agent: str('Agent name or session id'), limit: { type: 'number', description: 'How many recent entries (default 30)' } }, required: ['agent'] } },
  { name: 'overview', description: "A project's board: directives, systems with completion, task counts, open bugs and debt.", inputSchema: { type: 'object', properties: { project: PROJ }, required: ['project'] } },
  { name: 'list_tasks', description: "List a project's tasks, optionally by stage.", inputSchema: { type: 'object', properties: { project: PROJ, stage: { type: 'string', enum: ['todo', 'in_progress', 'implemented', 'tested', 'validated'] } }, required: ['project'] } },
  { name: 'get_item', description: 'Full details of a directive (D#), system (S#), task (T#) or bug/debt item (B#).', inputSchema: { type: 'object', properties: { project: PROJ, id: str('Item id') }, required: ['project', 'id'] } },
  { name: 'message_lead', description: "Pass an instruction from the user to a project's lead agent, which acts on it now. Use this for development instructions. Fails if the project has no lead running.", inputSchema: { type: 'object', properties: { project: PROJ, text: str("The user's instruction, complete and in their words") }, required: ['project', 'text'] } },
  { name: 'create_task', description: "Add a task to a project's board (the lead picks it up).", inputSchema: { type: 'object', properties: { project: PROJ, title: str('Short imperative title'), description: str('What done looks like'), estimate: { type: 'number', description: 'Hours' } }, required: ['project', 'title'] } },
  { name: 'add_directive', description: 'Add a directive (a goal) to a project.', inputSchema: { type: 'object', properties: { project: PROJ, title: str('Title'), body: str('Text') }, required: ['project', 'title'] } },
  { name: 'report_issue', description: 'Record a bug or technical debt on a project.', inputSchema: { type: 'object', properties: { project: PROJ, kind: { type: 'string', enum: ['bug', 'debt'] }, severity: { type: 'string', enum: ['low', 'medium', 'high', 'critical'] }, title: str('Title'), body: str('Details') }, required: ['project', 'kind', 'title'] } },
  { name: 'log', description: "Add a line to a project's activity log.", inputSchema: { type: 'object', properties: { project: PROJ, text: str('What happened') }, required: ['project', 'text'] } },
];
const ALLOWED = new Set(TOOLS.map(t => t.name));
const INSTRUCTIONS = 'You are connected to Dandori, the user\'s control room for their coding agents. The user is often speaking in a voice call: keep replies short and spoken, no tables or long lists. ' +
  'Call dandori_state to see projects and agents. To pass on a development instruction, use message_lead for that project (the lead acts on it now); if the project has no lead, offer create_task instead. ' +
  'After acting, say in one sentence what you did.';

async function callTool(name, args) {
  if (!ALLOWED.has(name)) return { error: `Unknown tool ${name}` };
  if (name === 'message_lead') {
    const text = String(args.text || '').trim(); if (!text) return { error: 'Empty message' };
    const pid = deps.findProject(args.project); if (!pid) return { error: `No project matches "${args.project}". Projects: ${deps.projectNames().join(', ')}` };
    const lead = deps.leads(pid)[0]; if (!lead) return { error: `${deps.projectName(pid)} has no lead running. Offer to add a task instead.` };
    const r = await deps.deliver(lead.sessionId, { text: `[From the user, by voice through the Claude connector] ${text}` });
    return `Sent to ${lead.name} (${r.delivered === 'resumed' ? 'resumed it' : 'delivered'}).`;
  }
  return deps.agentTool({ tool: name, args, agent: 'Claude', cwd: '' });
}

async function rpc(msg) {
  const { id, method, params = {} } = msg || {};
  if (method === 'initialize') return { jsonrpc: '2.0', id, result: { protocolVersion: params.protocolVersion || '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'dandori', version: deps.version }, instructions: INSTRUCTIONS } };
  if (method === 'ping') return { jsonrpc: '2.0', id, result: {} };
  if (method === 'tools/list') return { jsonrpc: '2.0', id, result: { tools: TOOLS } };
  if (method === 'tools/call') {
    const name = params.name; const args = params.arguments || {};
    let r, ok = true;
    try { r = await callTool(name, args); if (r && r.error) ok = false; } catch (e) { r = { error: e.message }; ok = false; }
    addLog({ tool: String(name).slice(0, 40), project: args.project ? redact(args.project).slice(0, 60) : null, text: redact(args.text || args.title || args.agent || '').slice(0, 240), ok, error: ok ? null : redact(r.error).slice(0, 200) });
    const text = typeof r === 'string' ? r : JSON.stringify(r, null, 1);
    return { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: ok ? text : String(r.error) }], isError: !ok } };
  }
  if (id === undefined || id === null) return null; // notification
  return { jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } };
}

function secretOk(pathname) {
  const s = load().secret; if (!s) return false;
  const want = Buffer.from('/mcp/' + s); const got = Buffer.from(pathname);
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}
function handle(req, res) {
  const nf = () => { res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('Not found'); };
  let u; try { u = new URL(req.url, 'http://x'); } catch { return nf(); }
  if (!load().enabled || !secretOk(u.pathname)) return nf();
  // rate limit: 120 requests a minute
  const now = Date.now(); while (hits.length && now - hits[0] > 60000) hits.shift();
  if (hits.length >= 120) { res.writeHead(429, { 'Retry-After': '30' }); return res.end(); }
  hits.push(now);
  if (req.method !== 'POST') { res.writeHead(405, { Allow: 'POST' }); return res.end(); }
  let raw = ''; let size = 0; let dead = false;
  req.on('data', c => { size += c.length; if (size > 256 * 1024) { dead = true; res.writeHead(413); res.end(); req.destroy(); } else raw += c; });
  req.on('end', async () => {
    if (dead) return;
    let body; try { body = JSON.parse(raw); } catch { res.writeHead(400, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })); }
    const out = Array.isArray(body) ? (await Promise.all(body.map(rpc))).filter(Boolean) : await rpc(body);
    if (!out || (Array.isArray(out) && !out.length)) { res.writeHead(202); return res.end(); }
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(out));
  });
}

function startListener() {
  if (srv) return Promise.resolve();
  return new Promise(resolve => {
    srv = http.createServer(handle);
    srv.on('error', e => { console.error('Claude connector listener:', e.message); srv = null; resolve(); });
    srv.listen(port(), '127.0.0.1', resolve);
  });
}
function stopListener() { if (srv) { srv.close(); srv = null; } }

// ---------- Tailscale Funnel (port 10000 only) ----------
function ts(args, timeout = 20000) {
  if (process.env.DEVBOARD_FAKE_TAILSCALE) return Promise.resolve({ ok: true, out: '{}', err: '' });
  return new Promise(resolve => execFile(deps.tsBin(), args, { windowsHide: true, timeout }, (err, stdout, stderr) =>
    resolve({ ok: !err, out: String(stdout || ''), err: String(stderr || '') + (err && !stderr ? err.message : '') })));
}
async function funnelStatus() {
  if (process.env.DEVBOARD_FAKE_TAILSCALE) return { dnsName: process.env.DEVBOARD_FAKE_TAILSCALE, on: !!load().enabled };
  const st = await ts(['status', '--json']); let j = null; try { j = JSON.parse(st.out); } catch {}
  const dnsName = j && j.Self && j.Self.DNSName ? j.Self.DNSName.replace(/\.$/, '') : null;
  const fs_ = await ts(['funnel', 'status', '--json']); let s = null; try { s = JSON.parse(fs_.out || '{}'); } catch {}
  const key = `${dnsName}:${FUNNEL_PORT}`;
  const target = `127.0.0.1:${port()}`;
  const on = !!(s && s.AllowFunnel && s.AllowFunnel[key] && s.Web && s.Web[key] && Object.values(s.Web[key].Handlers || {}).some(h => String(h.Proxy || '').includes(target)));
  return { dnsName, on, running: !!(j && j.BackendState === 'Running') };
}
async function setFunnel(on) {
  const r = on ? await ts(['funnel', '--bg', `--https=${FUNNEL_PORT}`, `http://127.0.0.1:${port()}`], 30000) : await ts(['funnel', `--https=${FUNNEL_PORT}`, 'off'], 20000);
  const text = (r.out + '\n' + r.err).trim();
  return { ok: r.ok, message: redact(text).slice(0, 600), enableUrl: (text.match(/https:\/\/login\.tailscale\.com\/\S+/) || [])[0] || null };
}

// ---------- API for the settings page (PC only: lives under /api/remote) ----------
const fullUrl = f => { const c = load(); return c.enabled && c.secret && f.dnsName ? `https://${f.dnsName}:${FUNNEL_PORT}/mcp/${c.secret}` : null; };
async function status() {
  const c = load(); const f = await funnelStatus(); const has = !!fullUrl(f);
  return { enabled: !!c.enabled, listening: !!srv, funnel: f.on, tailscaleRunning: f.running !== false, funnelPort: FUNNEL_PORT,
    host: has ? `${f.dnsName}:${FUNNEL_PORT}` : null, maskedUrl: has ? `https://${f.dnsName}:${FUNNEL_PORT}/mcp/••••••••••••` : null, rotatedAt: c.rotatedAt || null,
    tools: TOOLS.map(t => t.name), log: readLog().slice(-30).reverse() };
}
async function enable(on) {
  const c = load();
  if (on && !c.secret) c.secret = crypto.randomBytes(24).toString('base64url');
  c.enabled = !!on; save();
  if (on) await startListener(); else stopListener();
  const f = await setFunnel(!!on);
  return { ...(await status()), note: f.ok ? null : f.message, enableUrl: f.enableUrl };
}
// the full address, for the Reveal and Copy buttons only
async function reveal() { const url = fullUrl(await funnelStatus()); if (!url) throw new Error('There is no connector address right now. Turn the connector on, and check that Tailscale is running.'); return { url }; }
// The new secret replaces the old one only once it is on disk; from then on the old address answers 404.
async function rotate() {
  const c = load(); if (!c.enabled) throw new Error('Turn the connector on first.');
  const next = { ...c, secret: crypto.randomBytes(24).toString('base64url'), rotatedAt: Date.now() };
  fs.writeFileSync(file, JSON.stringify(next, null, 1)); cfg = next;
  return { ...(await status()), rotated: true };
}

function init(d) {
  deps = d; file = path.join(d.dataDir, 'connector.json'); logFile = path.join(d.dataDir, 'connector-log.json');
  if (load().enabled) startListener();
}

module.exports = { init, status, enable, reveal, rotate, FUNNEL_PORT, _test: { rpc, handle, TOOLS } };
