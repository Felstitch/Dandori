// D49 phase 0 (T70): how runs ended, keep busy off by default, the lead's own fresh session, a shorter team_status,
// and the ultracode / swarm line in the briefs. Run: node --test test/phase0.test.js
// No server, no real agent host: lib/lead.js gets a fake context; the host test uses its own data folder and port.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
process.env.DANDORI_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'dandori-phase0-'));

const ends = require('../lib/end-reason');
const LA = require('../lib/lead-accounts');
const guard = require('../host/provider-guard');

// ---------- (1) stop reasons ----------
test('end reason: a stop someone asked for is never a failure, even with exit 1', () => {
  const t = 1000000;
  assert.strictEqual(ends.describe({ alive: true }), null);
  assert.strictEqual(ends.describe({ alive: false, exitCode: 1, endedAt: t }, { at: t - 500, by: 'user' }).label, 'Stopped by the user');
  assert.strictEqual(ends.describe({ alive: false, exitCode: 1, endedAt: t }, { at: t - 500, by: 'lead' }).label, 'Stopped by the lead');
  assert.strictEqual(ends.describe({ alive: false, exitCode: 1, endedAt: t }, t - 500).label, 'Stopped'); // older record: a bare time
  assert.strictEqual(ends.describe({ alive: false, exitCode: 1, endedAt: t, stopLogged: true }).failed, false); // its log says Stopping…
  assert.strictEqual(ends.describe({ alive: false, exitCode: 1, endedAt: t, end: { kind: 'stopped', by: 'kill switch' } }).label, 'Stopped by the kill switch');
  assert.strictEqual(ends.describe({ alive: false, endedAt: t, lastLog: { kind: 'info', text: 'The agent host restarted, which ended this agent.' } }).label, 'Stopped by a host restart');
});
test('end reason: finished, usage limit, failed and unknown', () => {
  assert.strictEqual(ends.describe({ alive: false, exitCode: 0 }).label, 'Finished');
  assert.strictEqual(ends.describe({ alive: false, exitCode: 1, lastLog: { kind: 'error', text: 'Claude AI usage limit reached' } }).label, 'Usage limit');
  const f = ends.describe({ alive: false, exitCode: 3 });
  assert.strictEqual(f.label, 'Failed (exit 3)'); assert.strictEqual(f.failed, true);
  assert.strictEqual(ends.describe({ alive: false, exitCode: 1, endedAt: 1000000 }, { at: 1, by: 'user' }).failed, true, 'a stop long before the end is not this end');
  assert.strictEqual(ends.describe({ alive: false }).label, 'Disconnected');
});

const HOST_PORT = 4521;
function hostCall(token, method, p, body) {
  return new Promise((res, rej) => {
    const data = body ? JSON.stringify(body) : '';
    const req = http.request({ host: '127.0.0.1', port: HOST_PORT, path: p, method, headers: { 'x-devboard-token': token, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } }, r => {
      let s = ''; r.on('data', c => s += c); r.on('end', () => { try { res(JSON.parse(s)); } catch (e) { rej(e); } });
    });
    req.on('error', rej); req.end(data);
  });
}
test('host v14 reports how a run ended, and a run alive at a host restart reads as stopped by it', async t => {
  const dir = path.join(process.env.DANDORI_DIR, 'host');
  const launch = () => spawn(process.execPath, [path.join(__dirname, '..', 'host', 'agent-host.js')], { env: { ...process.env, DANDORI_DIR: dir, DEVBOARD_HOST_PORT: String(HOST_PORT), FORCE: '1' }, stdio: 'ignore', windowsHide: true });
  let host = launch(); t.after(() => host.kill());
  let token = ''; for (let i = 0; i < 50 && !token; i++) { await new Promise(r => setTimeout(r, 100)); try { token = fs.readFileSync(path.join(dir, 'host.token'), 'utf8').trim(); } catch {} }
  let health; for (let i = 0; i < 50 && !health; i++) { try { health = await hostCall(token, 'GET', '/health'); } catch { await new Promise(r => setTimeout(r, 100)); } }
  assert.strictEqual(health.version, 14);
  // node.exe stands in for the Claude CLI: it rejects Claude's flags and exits non-zero at once, with nobody asking
  const run = await hostCall(token, 'POST', '/start', { bin: process.execPath, cwd: os.tmpdir(), name: 'T', permissionMode: 'default' });
  let r; for (let i = 0; i < 50; i++) { r = await hostCall(token, 'GET', `/runs/${run.id}`); if (!r.alive) break; await new Promise(x => setTimeout(x, 100)); }
  assert.strictEqual(r.alive, false); assert.deepStrictEqual(r.end, { kind: 'failed', code: r.exitCode });
  // a run still marked alive in the saved state when the host starts again was ended by the restart
  host.kill(); await new Promise(x => setTimeout(x, 300));
  const file = path.join(dir, 'host-runs.json'); const saved = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : { runs: [] };
  saved.runs.push({ id: 'run-old', name: 'Old', sessionId: 'sess-old', alive: true, startedAt: Date.now(), log: [] }); fs.writeFileSync(file, JSON.stringify(saved));
  host = launch(); let old; for (let i = 0; i < 50 && !old; i++) { try { old = await hostCall(token, 'GET', '/runs/run-old'); } catch { await new Promise(x => setTimeout(x, 100)); } }
  assert.strictEqual(old.end.kind, 'stopped'); assert.strictEqual(old.end.by, 'host restart');
});

// ---------- lead harness ----------
const ACCOUNTS = [
  { id: 'claude', provider: 'claude', providerLabel: 'Claude', label: 'Claude (this computer)', model: '', canRun: true, hasKey: false, builtIn: true },
  { id: 'openrouter-1', provider: 'openrouter', providerLabel: 'OpenRouter', label: 'OR', model: '', canRun: true, hasKey: true },
];
function fakeCtx() {
  const g = { leads: {}, sessionNotes: {}, prods: {} };
  const project = { id: 'p1', name: 'Demo', tasks: [{ id: 'T1', title: 'x', assignee: 'sess-lead' }], events: [] };
  const runs = [{ id: 'run-lead', sessionId: 'sess-lead', projectId: 'p1', alive: true, busy: false, name: 'Lead · Demo', startedAt: 1, cwd: os.tmpdir() }];
  const starts = [], stops = [], updates = [];
  const many = Array.from({ length: 40 }, (_, i) => ({ id: 'vendor/model-' + i, default: i === 0 }));
  const ctx = {
    G: () => g, route() {}, invalidateAgents() {}, liveAgents: () => [], gitCache: {}, refreshGit: async () => ({ error: 'no' }),
    projMeta: id => id === 'p1' ? { id: 'p1', name: 'Demo', root: os.tmpdir() } : null, taskBrief: () => 'brief',
    store: { getProject: () => project, saveProject() {}, logEvent() {}, saveGlobal() {}, updateItem: (pid, id, patch) => updates.push([id, patch]), pushInbox() {} },
    agents: { chatItems: () => ({ items: [], end: 0 }), handoffBrief: () => 'HANDOFF' }, gitlib: {},
    runner: {
      list: () => runs, refresh: async () => {}, send: async () => ({}), reconfigure: async () => {}, forget: async () => {},
      stop: async (id, o) => { stops.push([id, o]); const r = runs.find(x => x.id === id); if (r) r.alive = false; },
      async start(o) { starts.push(o); const r = { id: 'run-' + (starts.length + 1), sessionId: null, projectId: o.projectId, alive: true, busy: true, name: o.name, startedAt: Date.now() }; runs.push(r); return r; },
    },
    accounts: { DEFAULT_ID: 'claude', list: () => ACCOUNTS, get: id => ACCOUNTS.find(a => a.id === id) || null },
    usage: { accountRows: async () => [] },
    providers: { isForbidden: guard.isForbidden, REFUSAL: guard.REFUSAL, PROVIDERS: { claude: { label: 'Claude' } }, models: async p => p === 'openrouter' ? { models: many, source: 'provider' } : { models: [{ id: 'opus', default: true }, { id: 'sonnet' }], source: 'provider' } },
  };
  g.leads.p1 = { sessionId: 'sess-lead', runId: 'run-lead', name: 'Lead · Demo', maxAgents: 4, mode: 'manage+dev', paused: true, keepBusy: false, autoFresh: true, prodMinutes: 15, team: [], accounts: ['claude', 'openrouter-1'], defaultAccount: '', createdAt: 1 };
  return { ctx, g, starts, stops, runs, updates };
}
const lead = require('../lib/lead');
const me = { agent: 'run-lead' };
const wait = ms => new Promise(r => setTimeout(r, ms));

// ---------- (2) keep busy ----------
test('keep busy: off unless asked for; an interval the user sets is at least 60 minutes; a stored shorter one is kept', async () => {
  assert.strictEqual(lead._test.prodMins(5), 60); assert.strictEqual(lead._test.prodMins(undefined), 60); assert.strictEqual(lead._test.prodMins(90), 90); assert.strictEqual(lead._test.prodMins(999), 240);
  const f = fakeCtx(); delete f.g.leads.p1; lead.attach(f.ctx);
  await lead._test.appoint('p1', { maxAgents: 2 });
  assert.strictEqual(f.g.leads.p1.keepBusy, false); assert.strictEqual(f.g.leads.p1.prodMinutes, 60);
  const f2 = fakeCtx(); lead.attach(f2.ctx);
  await lead._test.change('p1', { autoFresh: true }); // an unrelated change leaves the stored 15 minutes alone
  assert.strictEqual(f2.g.leads.p1.prodMinutes, 15);
  await lead._test.change('p1', { prodMinutes: 15 });
  assert.strictEqual(f2.g.leads.p1.prodMinutes, 60);
});

// ---------- (3) the lead's own fresh session ----------
test('an idle lead past 250k tokens continues in a fresh session, keeping its role, settings, team and pause', async () => {
  const f = fakeCtx(); const L = f.g.leads.p1;
  L.team = [{ runId: 'run-x', sessionId: 'sess-x', name: 'DEMO-01', renamed: true, startedAt: 1, endedAt: Date.now(), lastState: 'stopped' }];
  f.g.prods['sess-lead'] = { enabled: false, minutes: 15 };
  let ctxTokens = 200000;
  f.ctx.liveAgents = () => [{ sessionId: 'sess-lead', state: 'idle', context: ctxTokens, health: {} }];
  lead.attach(f.ctx);
  lead._test.tick(); await wait(20);
  assert.strictEqual(f.starts.length, 0, 'under the threshold: nothing');
  ctxTokens = 260000; f.runs[0].busy = true;
  lead._test.tick(); await wait(20);
  assert.strictEqual(f.starts.length, 0, 'busy: never mid-turn');
  f.runs[0].busy = false;
  lead._test.tick(); await wait(20);
  assert.strictEqual(f.starts.length, 1);
  const s = f.starts[0];
  assert.strictEqual(s.role, 'lead'); assert.strictEqual(s.name, 'Lead · Demo'); assert.strictEqual(s.readOnly, false);
  assert.match(s.prompt, /^HANDOFF/); assert.match(s.prompt, /still the project lead/); assert.match(s.prompt, /still PAUSED/);
  assert.match(s.systemPrompt, /You are the project Lead/);
  assert.strictEqual(L.runId, 'run-2'); assert.strictEqual(L.sessionId, null); assert.ok(L.pendingRetire);
  // the fresh session gets its id: the old one is retired and stopped, the record keeps everything else
  f.runs[1].sessionId = 'sess-new'; f.runs[1].busy = false;
  lead._test.tick(); await wait(50);
  assert.strictEqual(L.sessionId, 'sess-new'); assert.strictEqual(L.pendingRetire, null);
  assert.strictEqual(L.paused, true); assert.strictEqual(L.maxAgents, 4); assert.strictEqual(L.mode, 'manage+dev'); assert.strictEqual(L.team.length, 1);
  assert.deepStrictEqual(L.accounts, ['claude', 'openrouter-1']);
  assert.strictEqual(f.g.sessionNotes['sess-new'].role, 'lead'); assert.strictEqual(f.g.sessionNotes['sess-lead'].replacedBy, 'sess-new');
  assert.deepStrictEqual(f.stops[0], ['run-lead', { by: 'dandori', reason: 'fresh session' }]);
  assert.deepStrictEqual(f.updates[0], ['T1', { assignee: 'sess-new' }]);
  // the fresh session is the lead now: its tools work, the old run's don't
  assert.match(await lead.tool('team_status', {}, { agent: 'run-2' }), /PAUSED by the user/);
  assert.match((await lead.tool('team_status', {}, me)).error, /Only a project lead/);
});
test('the lead fresh session respects auto fresh off', async () => {
  const f = fakeCtx(); f.g.leads.p1.autoFresh = false;
  f.ctx.liveAgents = () => [{ sessionId: 'sess-lead', state: 'idle', context: 900000, health: {} }];
  lead.attach(f.ctx); lead._test.tick(); await wait(20);
  assert.strictEqual(f.starts.length, 0);
});

// ---------- (4) smaller team_status ----------
test('team_status gives long model lists as a count, and lists them on request', async () => {
  const f = fakeCtx(); lead.attach(f.ctx);
  const s = await lead.tool('team_status', {}, me);
  assert.match(s, /- claude: .*Models: opus \(default\), sonnet\./);
  assert.match(s, /- openrouter-1: .*Models: 40 models \(default vendor\/model-0\); team_status models="openrouter-1" lists them, or any OpenRouter model id\./);
  assert.doesNotMatch(s, /vendor\/model-39/);
  const full = await lead.tool('team_status', { models: 'openrouter-1' }, me);
  assert.match(full, /vendor\/model-39/);
  assert.match(await lead.tool('team_status', { models: 'all' }, me), /vendor\/model-39/);
});

// ---------- (5) briefs ----------
test('briefs tell agents they may start ultracode or /swarm, and when sub-agents are fine', () => {
  const lp = lead._test.leadPrompt({ name: 'Demo' }, { maxAgents: 2, mode: 'manage' });
  assert.match(lp, /ultracode or \/swarm/); assert.match(lp, /sub-agents for read-only or single-file work/);
  // lib/runner.js starts polling the agent host when loaded, so its board prompt is checked in the source
  const src = fs.readFileSync(path.join(__dirname, '..', 'lib', 'runner.js'), 'utf8');
  const block = src.slice(src.indexOf('function boardSystemPrompt'), src.indexOf('// ---------- actions'));
  assert.match(block, /You may start ultracode or \/swarm when you judge a task warrants it/);
  assert.match(block, /In-session sub-agents are fine for read-only work or single-file changes/);
});
