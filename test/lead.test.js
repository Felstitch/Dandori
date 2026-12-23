// Project leads across providers (T50): which accounts a lead may use, start_agent's account / model /
// effort arguments, and the accounts section of team_status. Run: node --test test/
// No server, agent host or real accounts: lib/lead.js gets a fake context (runner, accounts, usage).
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

// lib/lead.js requires nothing from the data folder when ctx supplies accounts/usage/providers, but keep any
// accidental require away from the user's real data anyway.
process.env.DANDORI_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'dandori-lead-test-'));

const guard = require('../host/provider-guard');
const LA = require('../lib/lead-accounts');

const ACCOUNTS = [
  { id: 'claude', provider: 'claude', providerLabel: 'Claude', label: 'Claude (this computer)', model: '', canRun: true, hasKey: false, builtIn: true },
  { id: 'claude-work', provider: 'claude', providerLabel: 'Claude', label: 'Work', model: '', canRun: true, hasKey: false },
  { id: 'codex-1', provider: 'codex', providerLabel: 'OpenAI Codex', label: 'Codex personal', model: 'gpt-5-codex', canRun: true, hasKey: false },
  { id: 'openrouter-1', provider: 'openrouter', providerLabel: 'OpenRouter', label: 'OR', model: 'anthropic/claude-sonnet-5', canRun: true, hasKey: true },
  { id: 'openrouter-nokey', provider: 'openrouter', providerLabel: 'OpenRouter', label: 'OR empty', model: '', canRun: true, hasKey: false },
  { id: 'antigravity-1', provider: 'antigravity', providerLabel: 'Antigravity', label: 'Agy', model: '', canRun: false, hasKey: false },
];
const F = guard.isForbidden;
const any = { accounts: null, defaultAccount: '' };

test('resolveAccount: no account means the default, then this computer\'s Claude, then the first usable', () => {
  assert.strictEqual(LA.resolveAccount('', any, ACCOUNTS, F).account.id, 'claude');
  assert.strictEqual(LA.resolveAccount(undefined, { accounts: null, defaultAccount: 'codex-1' }, ACCOUNTS, F).account.id, 'codex-1');
  assert.strictEqual(LA.resolveAccount('', { accounts: ['codex-1', 'openrouter-1'], defaultAccount: '' }, ACCOUNTS, F).account.id, 'codex-1');
  // a default that became unusable falls back instead of failing
  assert.strictEqual(LA.resolveAccount('', { accounts: null, defaultAccount: 'openrouter-nokey' }, ACCOUNTS, F).account.id, 'claude');
});

test('resolveAccount: by id, label or provider name', () => {
  assert.strictEqual(LA.resolveAccount('claude-work', any, ACCOUNTS, F).account.id, 'claude-work');
  assert.strictEqual(LA.resolveAccount('CODEX-1', any, ACCOUNTS, F).account.id, 'codex-1');
  assert.strictEqual(LA.resolveAccount('Codex personal', any, ACCOUNTS, F).account.id, 'codex-1');
  assert.strictEqual(LA.resolveAccount('codex', any, ACCOUNTS, F).account.id, 'codex-1');
  assert.strictEqual(LA.resolveAccount('openai', any, ACCOUNTS, F).account.id, 'codex-1');
  assert.strictEqual(LA.resolveAccount('OpenRouter', any, ACCOUNTS, F).account.id, 'openrouter-1'); // skips the one without a key
  // the provider's default account wins over its first one
  assert.strictEqual(LA.resolveAccount('anthropic', { accounts: null, defaultAccount: 'claude-work' }, ACCOUNTS, F).account.id, 'claude-work');
  // an account id wins over a provider name
  assert.strictEqual(LA.resolveAccount('claude', { accounts: null, defaultAccount: 'claude-work' }, ACCOUNTS, F).account.id, 'claude');
});

test('resolveAccount: the user\'s choice is strict', () => {
  const L = { accounts: ['claude-work'], defaultAccount: '' };
  assert.strictEqual(LA.resolveAccount('', L, ACCOUNTS, F).account.id, 'claude-work');
  assert.match(LA.resolveAccount('codex-1', L, ACCOUNTS, F).error, /not allowed you to use the account "Codex personal".*claude-work/);
  assert.match(LA.resolveAccount('codex', L, ACCOUNTS, F).error, /No usable codex account: the user has not allowed/);
  assert.strictEqual(LA.resolveAccount('claude', L, ACCOUNTS, F).account.id, 'claude-work'); // the built-in id isn't allowed: read as the provider
  assert.match(LA.resolveAccount('', { accounts: ['openrouter-nokey'], defaultAccount: '' }, ACCOUNTS, F).error, /None of the accounts you may use can run agents.*no OpenRouter key/);
});

test('resolveAccount: unusable, unknown and Grok', () => {
  assert.match(LA.resolveAccount('antigravity-1', any, ACCOUNTS, F).error, /can't run agents: Dandori cannot launch Antigravity agents yet/);
  assert.match(LA.resolveAccount('antigravity', any, ACCOUNTS, F).error, /No usable antigravity account/);
  assert.match(LA.resolveAccount('openrouter-nokey', any, ACCOUNTS, F).error, /no OpenRouter key/);
  assert.match(LA.resolveAccount('mistral', any, ACCOUNTS, F).error, /No account matches "mistral"/);
  assert.strictEqual(LA.resolveAccount('xai', any, ACCOUNTS, F, guard.REFUSAL).error, guard.REFUSAL);
  assert.strictEqual(LA.resolveAccount('grok', any, ACCOUNTS, F, guard.REFUSAL).error, guard.REFUSAL);
});

test('cleanSettings: validates the user\'s choice', () => {
  assert.deepStrictEqual(LA.cleanSettings({}, ACCOUNTS), { accounts: null, defaultAccount: '' });
  assert.deepStrictEqual(LA.cleanSettings({ accounts: 'any', defaultAccount: 'codex-1' }, ACCOUNTS), { accounts: null, defaultAccount: 'codex-1' });
  assert.deepStrictEqual(LA.cleanSettings({ accounts: ['codex-1', 'codex-1', 'claude'] }, ACCOUNTS), { accounts: ['codex-1', 'claude'], defaultAccount: '' });
  assert.throws(() => LA.cleanSettings({ accounts: [] }, ACCOUNTS), /at least one/);
  assert.throws(() => LA.cleanSettings({ accounts: ['nope'] }, ACCOUNTS), /No account nope/);
  assert.throws(() => LA.cleanSettings({ accounts: ['claude'], defaultAccount: 'codex-1' }, ACCOUNTS), /must be one of/);
  assert.throws(() => LA.cleanSettings({ defaultAccount: 'gone' }, ACCOUNTS), /no longer exists/);
  // narrowing the set drops a default that is no longer in it
  assert.deepStrictEqual(LA.cleanSettings({ accounts: ['claude'] }, ACCOUNTS, { accounts: null, defaultAccount: 'codex-1' }), { accounts: ['claude'], defaultAccount: '' });
  // a change that only sends the default keeps the set
  assert.deepStrictEqual(LA.cleanSettings({ defaultAccount: 'claude' }, ACCOUNTS, { accounts: ['claude', 'codex-1'], defaultAccount: '' }), { accounts: ['claude', 'codex-1'], defaultAccount: 'claude' });
});

test('checkModel and checkEffort with the fallback model lists', () => {
  const [claude, , codex, or] = ACCOUNTS;
  const ci = LA.fallbackModels(claude), xi = LA.fallbackModels(codex), oi = LA.fallbackModels(or);
  assert.deepStrictEqual(ci.models.map(m => m.id), ['opus', 'sonnet', 'haiku', 'fable']);
  assert.deepStrictEqual(xi.models.map(m => m.id), ['gpt-5-codex']);
  assert.strictEqual(LA.checkModel('', claude, ci, F).model, '');
  assert.strictEqual(LA.checkModel('Haiku', claude, ci, F).model, 'haiku');
  assert.strictEqual(LA.checkModel('claude-opus-5-5', claude, ci, F).model, 'claude-opus-5-5');
  assert.match(LA.checkModel('gpt-5', claude, ci, F).error, /not a Claude model/);
  assert.match(LA.checkModel('opus', codex, xi, F).error, /is a Claude model; Codex personal runs OpenAI models/);
  assert.strictEqual(LA.checkModel('gpt-5-mini', codex, xi, F).model, 'gpt-5-mini'); // unknown list: the provider decides
  assert.strictEqual(LA.checkModel('google/gemini-3-pro', or, oi, F).model, 'google/gemini-3-pro');
  assert.strictEqual(LA.checkModel('x-ai/grok-4', or, oi, F, guard.REFUSAL).error, guard.REFUSAL);
  assert.strictEqual(LA.checkEffort('', claude, ci, null).effort, '');
  assert.strictEqual(LA.checkEffort('XHigh', claude, ci, null).effort, 'xhigh');
  assert.match(LA.checkEffort('turbo', claude, ci, null).error, /Effort "turbo" is not available/);
});

test('modelsFor uses providers.models when it exists, and checkModel then requires a listed model', async () => {
  const codex = ACCOUNTS[2];
  const prov = { models: async (p, o) => { assert.strictEqual(p, 'codex'); assert.strictEqual(o.accountId, 'codex-1');
    return { models: [{ id: 'gpt-5-codex', label: 'GPT-5 Codex', efforts: ['low', 'medium', 'high'], default: true }, { id: 'gpt-5-mini', label: 'GPT-5 mini' }], efforts: ['low', 'medium', 'high'], source: 'codex' }; } };
  const info = await LA.modelsFor(codex, prov);
  assert.strictEqual(info.source, 'codex');
  const m = LA.checkModel('GPT-5 Codex', codex, info, F); assert.strictEqual(m.model, 'gpt-5-codex');
  assert.match(LA.checkModel('gpt-4', codex, info, F).error, /not a model of the account Codex personal.*gpt-5-codex, gpt-5-mini/);
  assert.match(LA.checkEffort('max', codex, info, m.entry).error, /for gpt-5-codex.*low, medium, high/);
  assert.strictEqual(LA.checkModel('', codex, info, F).entry.id, 'gpt-5-codex');
  // a failing or slow models() falls back
  assert.strictEqual((await LA.modelsFor(codex, { models: () => { throw new Error('x'); } })).source, 'fallback');
  assert.strictEqual((await LA.modelsFor(codex, { models: () => new Promise(() => {}) }, 50)).source, 'fallback');
});

test('usage text: limits, spend, unknown stays unknown', () => {
  const now = Date.parse('2026-12-19T12:00:00Z');
  const lim = { accountId: 'claude', kind: 'limits', limits: [{ key: '5h', percent: 40, resetsAt: now + 2 * 3600000 }, { key: 'week', percent: 88, resetsAt: null }] };
  assert.strictEqual(LA.headroom(lim), 12);
  assert.strictEqual(LA.usageText(lim, now), '5-hour 40% used (resets in 2h), week 88% used; nearly exhausted, 12% headroom');
  const full = { kind: 'limits', limits: [{ key: '5h', percent: 100 }, { key: 'week', percent: 50 }] };
  assert.match(LA.usageText(full, now), /EXHAUSTED/);
  assert.match(LA.headroomWarning({ label: 'Work' }, full), /Work has used its plan limit/);
  assert.strictEqual(LA.headroomWarning({ label: 'Work' }, lim).startsWith(' Note: Work is nearly out'), true);
  const unk = { kind: 'limits', limits: [{ key: '5h', percent: null }, { key: 'week', percent: null }], error: 'Not logged in to Claude Code with this folder.' };
  assert.strictEqual(LA.headroom(unk), null);
  assert.strictEqual(LA.usageText(unk, now), '5-hour unknown, week unknown; headroom unknown (Not logged in to Claude Code with this folder.)');
  assert.strictEqual(LA.headroomWarning({ label: 'x' }, unk), '');
  assert.strictEqual(LA.usageText(null), 'usage unknown');
  const spend = { kind: 'spend', spend: { last5h: 0.5, week: 12.345, limit: 50, limitRemaining: 37.6 } };
  assert.strictEqual(LA.usageText(spend), 'pay per use, no plan limits; spent $0.50 in the last 5 hours, $12 this week, $38 left of a $50 key limit');
  assert.strictEqual(LA.usageText({ kind: 'spend', spend: { last5h: null, week: null } }), 'pay per use, no plan limits; spend unknown');
});

// ---------- lib/lead.js tools with a fake dashboard ----------
function fakeCtx({ accounts = ACCOUNTS, startError = null, rows = [], models } = {}) {
  const g = { leads: {}, sessionNotes: {}, prods: {} };
  const project = { id: 'p1', name: 'Demo', tasks: [], events: [] };
  const runs = [{ id: 'run-lead', sessionId: 'sess-lead', projectId: 'p1', alive: true, name: 'Lead · Demo', startedAt: 1 }];
  const starts = [];
  const ctx = {
    G: () => g, route() {}, invalidateAgents() {}, liveAgents: () => [], gitCache: { p1: { error: 'not a git repo' } }, refreshGit: async () => ({ error: 'no' }),
    projMeta: id => id === 'p1' ? { id: 'p1', name: 'Demo', root: os.tmpdir() } : null, taskBrief: () => 'brief',
    store: { getProject: () => project, saveProject() {}, logEvent() {}, saveGlobal() {}, updateItem() {}, pushInbox() {} },
    agents: { chatItems: () => ({ items: [], end: 0 }) }, gitlib: {},
    runner: {
      list: () => runs, refresh: async () => {}, send: async () => ({}), stop: async () => {}, reconfigure: async () => {},
      async start(o) { starts.push(o); if (startError) throw new Error(startError); const r = { id: 'run-' + starts.length, sessionId: null, projectId: o.projectId, alive: true, name: o.name, accountId: o.accountId === 'claude' ? null : o.accountId, provider: (accounts.find(a => a.id === o.accountId) || {}).provider, model: o.model, startedAt: Date.now() }; runs.push(r); return r; },
    },
    accounts: { DEFAULT_ID: 'claude', list: () => accounts, get: id => accounts.find(a => a.id === id) || null },
    usage: { accountRows: async () => rows },
    providers: { isForbidden: guard.isForbidden, REFUSAL: guard.REFUSAL, PROVIDERS: { claude: { label: 'Claude' }, codex: { label: 'OpenAI Codex' } }, ...(models ? { models } : {}) },
  };
  g.leads.p1 = { sessionId: 'sess-lead', runId: 'run-lead', name: 'Lead · Demo', maxAgents: 3, mode: 'manage', paused: false, keepBusy: false, team: [], accounts: null, defaultAccount: '', createdAt: 1 };
  return { ctx, g, starts, runs };
}
const lead = require('../lib/lead');
const me = { agent: 'run-lead' };

test('start_agent passes the account, model and effort to the runner and records them', async () => {
  const f = fakeCtx(); lead.attach(f.ctx);
  const out = await lead.tool('start_agent', { instructions: 'Fix the docs', account: 'codex', model: 'gpt-5-mini', effort: 'high', worktree: 'same' }, me);
  assert.strictEqual(typeof out, 'string', JSON.stringify(out));
  assert.match(out, /on Codex personal \(OpenAI Codex\), model gpt-5-mini, effort high/);
  const o = f.starts[0];
  assert.strictEqual(o.accountId, 'codex-1'); assert.strictEqual(o.model, 'gpt-5-mini'); assert.strictEqual(o.effort, 'high');
  const m = f.g.leads.p1.team[0];
  assert.deepStrictEqual([m.accountId, m.provider, m.model, m.effort], ['codex-1', 'codex', 'gpt-5-mini', 'high']);
  // no account: the default (this computer's Claude), and the model as given
  await lead.tool('start_agent', { instructions: 'Tests', model: 'haiku', worktree: 'same' }, me);
  assert.strictEqual(f.starts[1].accountId, 'claude'); assert.strictEqual(f.starts[1].model, 'haiku');
});

test('start_agent refuses accounts and models outside the user\'s choice before starting anything', async () => {
  const f = fakeCtx(); f.g.leads.p1.accounts = ['claude-work']; lead.attach(f.ctx);
  let r = await lead.tool('start_agent', { instructions: 'x', account: 'codex-1', worktree: 'same' }, me);
  assert.match(r.error, /not allowed you to use the account "Codex personal"/);
  r = await lead.tool('start_agent', { instructions: 'x', model: 'x-ai/grok-4', worktree: 'same' }, me);
  assert.strictEqual(r.error, guard.REFUSAL);
  r = await lead.tool('start_agent', { instructions: 'x', model: 'gpt-5', worktree: 'same' }, me);
  assert.match(r.error, /not a Claude model/);
  r = await lead.tool('start_agent', { instructions: 'x', effort: 'turbo', worktree: 'same' }, me);
  assert.match(r.error, /Effort "turbo"/);
  assert.strictEqual(f.starts.length, 0);
  r = await lead.tool('start_agent', { instructions: 'x', worktree: 'same' }, me);
  assert.strictEqual(f.starts[0].accountId, 'claude-work');
});

test('start_agent: an old agent host and an exhausted account give the lead clear text', async () => {
  let f = fakeCtx({ startError: 'Other accounts need the newer agent host. Restart it on the Setup page (when no Dandori agents are running), or launch on this computer\'s own Claude login.' });
  lead.attach(f.ctx);
  const r = await lead.tool('start_agent', { instructions: 'x', account: 'claude-work', worktree: 'same' }, me);
  assert.match(r.error, /^Could not start the agent on Work: Other accounts need the newer agent host.*Only the user can restart the agent host.*instead: claude, codex-1, openrouter-1/);
  assert.strictEqual(f.g.leads.p1.team.length, 0);
  f = fakeCtx({ rows: [{ accountId: 'claude', kind: 'limits', limits: [{ key: '5h', percent: 100 }, { key: 'week', percent: 90 }] }] });
  lead.attach(f.ctx);
  const ok = await lead.tool('start_agent', { instructions: 'x', worktree: 'same' }, me);
  assert.match(ok, /Warning: Claude \(this computer\) has used its plan limit/);
});

test('team_status lists each member\'s account and model, and the accounts the lead may use with usage', async () => {
  const rows = [
    { accountId: 'claude', kind: 'limits', limits: [{ key: '5h', percent: 20 }, { key: 'week', percent: 88 }] },
    { accountId: 'codex-1', kind: 'limits', limits: [{ key: '5h', percent: null }, { key: 'week', percent: null }] },
    { accountId: 'openrouter-1', kind: 'spend', spend: { last5h: 1, week: 3 } },
  ];
  const f = fakeCtx({ rows }); f.g.leads.p1.accounts = ['claude', 'codex-1', 'openrouter-1', 'antigravity-1']; f.g.leads.p1.defaultAccount = 'codex-1';
  lead.attach(f.ctx);
  await lead.tool('start_agent', { instructions: 'x', account: 'openrouter', worktree: 'same' }, me);
  const s = await lead.tool('team_status', {}, me);
  assert.match(s, /on openrouter-1 \(OpenRouter\), model default/);
  assert.match(s, /## Accounts you may use \(chosen by the user/);
  assert.match(s, /- codex-1: Codex personal \(OpenAI Codex\) \[default\]\. Models: gpt-5-codex \(default\)\. Effort: provider default\. Usage: 5-hour unknown, week unknown; headroom unknown\./);
  assert.match(s, /- claude: Claude \(this computer\) \(Claude\)\. Models: opus, sonnet, haiku, fable\. Effort: low\/medium\/high\/xhigh\/max\. Usage: 5-hour 20% used, week 88% used; nearly exhausted, 12% headroom\./);
  assert.match(s, /- openrouter-1: OR \(OpenRouter\)\. Models: anthropic\/claude-sonnet-5 \(default\), opus, sonnet, haiku, fable, or any OpenRouter model id\..*spent \$1\.00 in the last 5 hours/);
  assert.doesNotMatch(s, /claude-work/); // not allowed: not listed
  assert.match(s, /## Accounts you cannot use right now\n- antigravity-1: Agy: Dandori cannot launch Antigravity agents yet/);
  // the default account is listed first
  assert.ok(s.indexOf('- codex-1:') < s.indexOf('- claude:'));
});

test('a stopped member is resumed on its own account and effort', async () => {
  const f = fakeCtx(); lead.attach(f.ctx);
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'dandori-lead-cwd-'));
  f.g.leads.p1.team.push({ runId: 'run-gone', sessionId: 'sess-m', name: 'DEMO-01', cwd, accountId: 'codex-1', provider: 'codex', model: 'gpt-5-codex', effort: 'low', permissionMode: 'auto', startedAt: 1, endedAt: 2 });
  const r = await lead.tool('message_agent', { agent: 'DEMO-01', text: 'carry on' }, me);
  assert.match(r, /resumed it/);
  const o = f.starts[0];
  assert.deepStrictEqual([o.resumeSessionId, o.accountId, o.model, o.effort], ['sess-m', 'codex-1', 'gpt-5-codex', 'low']);
  assert.strictEqual(lead.resumeOpts('sess-m').accountId, 'codex-1');
});

test('rename_agent: a lead renames its own team agent, keeping the call-sign; others are refused', async () => {
  const f = fakeCtx(); lead.attach(f.ctx);
  await lead.tool('start_agent', { instructions: 'Docs', name: 'Docs', worktree: 'same' }, me);
  const m = f.g.leads.p1.team[0]; m.sessionId = 'sess-a';
  const sign = (/^([A-Z][A-Z0-9]*-\d+)/.exec(m.name) || [])[1]; assert.ok(sign, 'team agents get a call-sign: ' + m.name);
  const out = await lead.tool('rename_agent', { agent: m.name, name: 'Settings' }, me);
  assert.match(String(out), /Renamed .* to .*Settings/);
  assert.strictEqual(f.g.sessionNotes['sess-a'].label, sign + ' · Settings');
  assert.strictEqual(m.name, sign + ' · Settings');
  // the old name still finds it
  assert.match(String(await lead.tool('rename_agent', { agent: m.formerName, name: 'Settings UI' }, me)), /Settings UI/);
  // an agent the user started in the same project is not the lead's to rename
  f.ctx.liveAgents = () => [{ sessionId: 'sess-user', name: 'User agent', projectId: 'p1' }];
  const r = await lead.tool('rename_agent', { agent: 'User agent', name: 'x' }, me);
  assert.match(r.error, /not on your team/);
  assert.match((await lead.tool('rename_agent', { agent: m.name, name: '' }, me)).error, /new name/);
});

// ---------- T67: the kill switch holds the lead's automation; undelivered notices are kept ----------
test('while the kill switch is held, the lead tick starts no fresh session and sends the lead nothing', async () => {
  const f = fakeCtx(); const sent = [];
  f.ctx.runner.send = async (id, text) => { sent.push([id, text]); return {}; };
  // a heavy, idle team agent that would be swapped for a fresh session
  f.runs.push({ id: 'run-m', sessionId: 'sess-m', projectId: 'p1', alive: true, busy: false, name: 'DEMO-01', startedAt: 1, cwd: os.tmpdir() });
  f.g.leads.p1.team = [{ runId: 'run-m', sessionId: 'sess-m', name: 'DEMO-01', renamed: true, taskId: null, cwd: os.tmpdir(), startedAt: 1, lastState: 'idle' }];
  f.ctx.liveAgents = () => [{ sessionId: 'sess-m', state: 'idle', health: { suggestFresh: true } }];
  f.ctx.agents.handoffBrief = () => 'brief';
  f.g.halt = { at: Date.now(), runs: [], sessions: [] };
  lead.attach(f.ctx);
  lead._test.tell('p1', 'An agent has completed it\'s task. (DEMO-01)', true);
  lead._test.tick(); await new Promise(r => setTimeout(r, 20));
  assert.strictEqual(f.starts.length, 0, 'no fresh session while held');
  assert.deepStrictEqual(sent, [], 'nothing sent to the lead while held');
  // released: the queued notice is delivered and the heavy agent gets its fresh session
  delete f.g.halt;
  lead._test.tick(); await new Promise(r => setTimeout(r, 20));
  assert.deepStrictEqual(sent.map(x => x[1]), ['An agent has completed it\'s task. (DEMO-01)']);
  assert.strictEqual(f.starts.length, 1);
});

test('a notice the lead could not be sent is queued again, not lost', async () => {
  const f = fakeCtx(); let fail = true; const sent = [];
  f.ctx.runner.send = async (id, text) => { if (fail) throw new Error('host down'); sent.push(text); return {}; };
  lead.attach(f.ctx);
  const err = console.error; console.error = () => {};
  try { lead._test.tell('p1', 'An agent has completed it\'s task. (DEMO-02)', true); await new Promise(r => setTimeout(r, 20)); }
  finally { console.error = err; }
  assert.deepStrictEqual(lead._test.queue.p1.lines, ['An agent has completed it\'s task. (DEMO-02)']);
  fail = false; lead._test.tell('p1', 'An agent has completed it\'s task. (DEMO-03)', true); await new Promise(r => setTimeout(r, 20));
  assert.deepStrictEqual(sent, ['An agent has completed it\'s task. (DEMO-02)\nAn agent has completed it\'s task. (DEMO-03)']);
});
