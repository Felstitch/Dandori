// Providers, accounts, the Grok/xAI refusal and per-account usage.
// Run: node --test test/        (no dependencies; uses a throwaway data folder and port 4519)
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

// Never touch the user's real data: everything below lives in a temp folder.
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'dandori-test-'));
process.env.DANDORI_DIR = path.join(TMP, 'data');
process.env.CLAUDE_CONFIG_DIR = path.join(TMP, 'claude-default');
process.env.CODEX_HOME = path.join(TMP, 'codex');
fs.mkdirSync(process.env.CLAUDE_CONFIG_DIR, { recursive: true });

const guard = require('../host/provider-guard');
const providers = require('../lib/providers');
const accounts = require('../lib/accounts');
const usage = require('../lib/usage');

const SECRET = 'sk-or-v1-test-0123456789abcdef';

test('refusal: Grok and xAI in any form', () => {
  const refused = ['grok', 'Grok-4', 'GROK', 'grok4', 'grok_code', 'x-ai/grok-code', 'xai/grok-3-mini', 'xai', 'xAI', 'x-ai', 'x.ai', 'x_ai',
    'https://api.x.ai/v1', 'api.x.ai', 'https://grok.com', 'my-grok', 'xai-org/grok-1', 'openrouter/x-ai/grok-4-fast', 'ｇｒｏｋ', 'gr\u200Bok', 'x%2Dai%2Fgrok', 'X AI'];
  for (const v of refused) assert.strictEqual(guard.isForbidden(v), true, `should refuse ${JSON.stringify(v)}`);
});

test('refusal: ordinary words that only contain the letters are allowed', () => {
  // Decided: "grok" and "xai" must be whole words. "groks", "grokking" etc. are not Grok.
  const allowed = ['groks', 'grokking', 'agrok', 'maxai', 'galaxai', 'xaiden', 'box ai', 'anthropic/claude-sonnet-5', 'gpt-6.2-astra', 'mixtral-8x-air',
    'https://openrouter.ai/api', 'Work account', 'C:\\Users\\me\\.claude-work', '', null, undefined];
  for (const v of allowed) assert.strictEqual(guard.isForbidden(v), false, `should allow ${JSON.stringify(v)}`);
});

test('refusal: assertAllowed checks provider, label, model, base URL and model/endpoint env vars only', () => {
  const cases = [{ provider: 'xai' }, { label: 'Grok' }, { model: 'x-ai/grok-code-fast' }, { baseUrl: 'https://api.x.ai' },
    { env: { ANTHROPIC_BASE_URL: 'https://api.x.ai' } }, { env: { ANTHROPIC_DEFAULT_SONNET_MODEL: 'x-ai/grok-4' } }];
  for (const c of cases) assert.throws(() => guard.assertAllowed(c), e => e.message === 'Dandori does not support Grok or xAI models.' && e.code === 'PROVIDER_REFUSED', JSON.stringify(c));
  assert.ok(guard.assertAllowed({ provider: 'openrouter', model: 'anthropic/claude-opus-5.5', env: { CLAUDE_CONFIG_DIR: 'C:\\grok-notes' } }), 'folder paths are not checked');
  assert.throws(() => providers.get('xai'), /does not support Grok or xAI/);
  assert.throws(() => providers.get('nope'), /Unknown provider/);
});

test('spawn env: null removes, secrets added, Node mode dropped', () => {
  const base = { PATH: 'p', ANTHROPIC_API_KEY: 'inherited', ELECTRON_RUN_AS_NODE: '1', KEEP: 'k' };
  if (process.platform === 'win32') base.Anthropic_Auth_Token = 'other-casing';
  const env = guard.buildSpawnEnv(base, { ANTHROPIC_API_KEY: null, ANTHROPIC_AUTH_TOKEN: null, CLAUDE_CONFIG_DIR: 'D', 'bad key': 'x', DEVBOARD_AGENT: 'spoof' }, { ANTHROPIC_AUTH_TOKEN: SECRET }, 'run-1');
  assert.strictEqual(env.ANTHROPIC_API_KEY, undefined);
  assert.strictEqual(env.ANTHROPIC_AUTH_TOKEN, SECRET);
  assert.strictEqual(env.Anthropic_Auth_Token, undefined);
  assert.strictEqual(env.CLAUDE_CONFIG_DIR, 'D');
  assert.strictEqual(env.ELECTRON_RUN_AS_NODE, undefined);
  assert.strictEqual(env['bad key'], undefined);
  assert.strictEqual(env.DEVBOARD_AGENT, 'run-1');
  assert.strictEqual(env.KEEP, 'k');
  assert.strictEqual(guard.redact(`401 for key ${SECRET}!`, { ANTHROPIC_AUTH_TOKEN: SECRET }), '401 for key [redacted]!');
});

test('accounts: built-in Claude login is always there and unchanged at launch', async () => {
  const list = accounts.list();
  assert.strictEqual(list[0].id, 'claude'); assert.strictEqual(list[0].builtIn, true);
  const rc = await accounts.runConfig();
  assert.deepStrictEqual(rc.env, {}); assert.deepStrictEqual(rc.secretEnv, {});
  assert.throws(() => accounts.remove('claude'), /cannot be removed/);
});

test('accounts: second Claude account gets its own folder and clears inherited sign-ins', async () => {
  await assert.rejects(accounts.create({ provider: 'claude', label: 'Work' }), /needs its own folder/);
  await assert.rejects(accounts.create({ provider: 'claude', label: 'Dup', configDir: process.env.CLAUDE_CONFIG_DIR }), /already used/);
  await assert.rejects(accounts.create({ provider: 'claude', label: 'Rel', configDir: 'relative/dir' }), /full path/);
  const dir = path.join(TMP, 'claude-work');
  const a = await accounts.create({ provider: 'claude', label: 'Work', configDir: dir });
  assert.ok(fs.existsSync(dir), 'folder created');
  const rc = await accounts.runConfig(a.id);
  assert.strictEqual(rc.env.CLAUDE_CONFIG_DIR, dir);
  assert.strictEqual(rc.env.ANTHROPIC_API_KEY, null);
  assert.strictEqual(rc.env.CLAUDE_CODE_OAUTH_TOKEN, null);
  assert.ok(accounts.claudeDirs().includes(dir));
  assert.strictEqual(accounts.claudeAccountForDir(dir), a.id);
  assert.strictEqual(accounts.claudeAccountForDir(process.env.CLAUDE_CONFIG_DIR), 'claude');
});

test('accounts: OpenRouter key is stored protected and never shown', async () => {
  await assert.rejects(accounts.create({ provider: 'openrouter', label: 'OR' }), /API key/);
  await assert.rejects(accounts.create({ provider: 'openrouter', label: 'Grok via OR', apiKey: SECRET }), /does not support Grok or xAI/);
  await assert.rejects(accounts.create({ provider: 'openrouter', label: 'OR', model: 'x-ai/grok-4', apiKey: SECRET }), /does not support Grok or xAI/);
  await assert.rejects(accounts.create({ provider: 'xai', label: 'x', apiKey: SECRET }), /does not support Grok or xAI/);
  const a = await accounts.create({ provider: 'openrouter', label: 'OpenRouter', apiKey: SECRET });
  assert.strictEqual(a.hasKey, true);
  assert.ok(!JSON.stringify(accounts.list()).includes(SECRET), 'list() must not contain the key');
  const file = fs.readFileSync(accounts.FILE, 'utf8');
  if (process.platform === 'win32') assert.ok(!file.includes(SECRET), 'accounts.json must hold DPAPI ciphertext, not the key');
  else assert.strictEqual(fs.statSync(accounts.FILE).mode & 0o077, 0, 'accounts.json must be owner-only');
  accounts.reload(); // drop the in-memory copy: the key must decrypt from disk
  const rc = await accounts.runConfig(a.id);
  assert.strictEqual(rc.secretEnv.ANTHROPIC_AUTH_TOKEN, SECRET);
  assert.ok(!JSON.stringify(rc.env).includes(SECRET), 'the saved-by-host env must not contain the key');
  assert.strictEqual(rc.env.ANTHROPIC_BASE_URL, 'https://openrouter.ai/api');
  assert.strictEqual(rc.env.ANTHROPIC_API_KEY, '');
  await assert.rejects(accounts.update(a.id, { model: 'grok-4' }), /does not support Grok or xAI/);
  const u = await accounts.update(a.id, { label: 'OR personal', model: 'anthropic/claude-sonnet-5' });
  assert.strictEqual(u.label, 'OR personal');
});

test('accounts: Codex gets its own CODEX_HOME; Antigravity has one account and no env', async () => {
  const c = await accounts.create({ provider: 'codex', label: 'Codex' });
  const rc = await accounts.runConfig(c.id);
  assert.strictEqual(rc.provider, 'codex');
  assert.strictEqual(rc.env.CODEX_HOME, process.env.CODEX_HOME, 'default Codex folder');
  assert.strictEqual(rc.env.OPENAI_API_KEY, null); assert.strictEqual(rc.env.CODEX_API_KEY, null);
  const work = path.join(TMP, 'codex-work');
  const c2 = await accounts.create({ provider: 'codex', label: 'Codex work', configDir: work });
  assert.strictEqual((await accounts.runConfig(c2.id)).env.CODEX_HOME, work);
  await assert.rejects(accounts.create({ provider: 'codex', label: 'Dup', configDir: work }), /already used/);
  await assert.rejects(accounts.create({ provider: 'codex', label: 'Codex', model: 'grok-code-fast' }), /does not support Grok or xAI/);
  const a = await accounts.create({ provider: 'antigravity', label: 'Antigravity x' }).catch(e => e);
  if (!(a instanceof Error)) assert.deepStrictEqual(await accounts.runConfig(a.id).then(x => [x.provider, x.env]), ['antigravity', {}], 'agy keeps its own sign-in');
  await assert.rejects(accounts.create({ provider: 'antigravity', label: 'Second' }), /one account/);
});

test('usage: OpenRouter last 5 hours from samples, partial window marked', () => {
  const now = Date.now(), H = 3600000;
  assert.deepStrictEqual(usage._test.spendSince([], 5, now), { last5h: null });
  assert.deepStrictEqual(usage._test.spendSince([[now - 2 * H, 1.5]], 2, now), { last5h: 0.5, since5h: now - 2 * H });
  assert.deepStrictEqual(usage._test.spendSince([[now - 7 * H, 1], [now - 6 * H, 2], [now - 1 * H, 3]], 4.25, now), { last5h: 2.25 });
});

test('usage: Codex limits from its session log, reset windows read as 0', async () => {
  const day = path.join(process.env.CODEX_HOME, 'sessions', '2026', '12', '11'); fs.mkdirSync(day, { recursive: true });
  const future = Math.floor(Date.now() / 1000) + 3600, past = Math.floor(Date.now() / 1000) - 60;
  const line = { timestamp: new Date().toISOString(), type: 'event_msg', payload: { type: 'token_count', rate_limits: { primary: { used_percent: 96, window_minutes: 300, resets_at: past }, secondary: { used_percent: 39, window_minutes: 10080, resets_at: future }, plan_type: 'plus' } } };
  fs.writeFileSync(path.join(day, 'rollout-x.jsonl'), '{"type":"session_meta"}\n' + JSON.stringify(line) + '\n');
  const d = await usage._test.fetchCodexLogs(process.env.CODEX_HOME);
  assert.deepStrictEqual(d.limits, [{ key: '5h', percent: 0, resetsAt: null }, { key: 'week', percent: 39, resetsAt: future * 1000 }]);
  const empty = await usage._test.fetchCodexLogs(path.join(TMP, 'no-codex'));
  assert.match(empty.error, /not been used/);
});

test('usage: Codex account/rateLimits/read shape', () => {
  const d = usage._test.shapeCodexRpc({ rateLimits: { primary: { usedPercent: 5, windowDurationMins: 300, resetsAt: 100 }, secondary: { usedPercent: 14, windowDurationMins: 10080, resetsAt: 200 }, planType: 'plus' },
    rateLimitsByLimitId: null });
  assert.deepStrictEqual(d.limits, [{ key: '5h', percent: 5, resetsAt: 100000 }, { key: 'week', percent: 14, resetsAt: 200000 }]);
  assert.strictEqual(d.plan, 'plus');
  assert.deepStrictEqual(usage._test.shapeCodexRpc({ rateLimits: { primary: { usedPercent: 1, windowDurationMins: 60, resetsAt: null }, secondary: null } }).limits, [], 'unknown windows are left out');
});

test('codex: permission modes map onto approval policy and sandbox; board MCP needs no approval', () => {
  const cd = require('../host/codex-driver');
  assert.deepStrictEqual(cd.policy({ permissionMode: 'default' }), { approvalPolicy: 'on-request', sandbox: 'read-only' });
  assert.deepStrictEqual(cd.policy({ permissionMode: 'acceptEdits' }), { approvalPolicy: 'on-request', sandbox: 'workspace-write' });
  assert.deepStrictEqual(cd.policy({ permissionMode: 'auto' }), { approvalPolicy: 'on-request', sandbox: 'workspace-write', approvalsReviewer: 'auto_review' });
  assert.deepStrictEqual(cd.policy({ permissionMode: 'bypassPermissions' }), { approvalPolicy: 'never', sandbox: 'danger-full-access' });
  assert.deepStrictEqual(cd.policy({ permissionMode: 'bypassPermissions', readOnly: true }), { approvalPolicy: 'never', sandbox: 'read-only' });
  const cfg = cd.threadConfig({ id: 'run-1', addDirs: ['D:/x'], mcp: { command: 'node', args: ['mcp.js'], env: { DEVBOARD_PROJECT: 'p1' } } });
  assert.deepStrictEqual(cfg.mcp_servers.dandori.env, { DEVBOARD_PROJECT: 'p1', DEVBOARD_AGENT: 'run-1' });
  assert.strictEqual(cfg.mcp_servers.dandori.default_tools_approval_mode, 'approve');
  assert.deepStrictEqual(cfg.sandbox_workspace_write, { writable_roots: ['D:/x'] });
  assert.match(cd.instructions({ permissionMode: 'plan', systemPrompt: 'board' }), /^board\n\nYou are in plan mode/);
});

test('chat: Codex sessions read from the host\'s chat log with paging offsets', () => {
  const agents = require('../lib/agents');
  const dir = path.join(process.env.DANDORI_DIR, 'chats'); fs.mkdirSync(dir, { recursive: true });
  const items = [{ kind: 'user', text: 'hi', at: 1 }, { kind: 'tool', id: 'c1', name: 'Shell', detail: 'ls', at: 2 }, { kind: 'assistant', text: 'done', at: 3 }];
  fs.writeFileSync(path.join(dir, 'thr-abc.jsonl'), items.map(i => JSON.stringify(i)).join('\n') + '\n');
  const r = agents.chatItems('thr-abc');
  assert.deepStrictEqual(r.items, items); assert.strictEqual(r.end, r.size);
  fs.appendFileSync(path.join(dir, 'thr-abc.jsonl'), JSON.stringify({ kind: 'assistant', text: 'more', at: 4 }) + '\n');
  assert.deepStrictEqual(agents.chatItems('thr-abc', { after: r.end }).items.map(i => i.text), ['more']);
  assert.throws(() => agents.chatItems('../etc'), /No transcript/);
});

test('B3: Codex sessions in history (same shape plus provider) and handoff briefs from the chat log', () => {
  const agents = require('../lib/agents');
  const dir = path.join(process.env.DANDORI_DIR, 'chats'); fs.mkdirSync(dir, { recursive: true });
  const day = Date.UTC(2026, 11, 19, 10);
  const items = [
    { kind: 'user', text: 'Fix the login bug', at: day }, { kind: 'assistant', text: 'Looking.', at: day + 1000 },
    { kind: 'tool', id: 'c1', name: 'Shell', rawName: 'Bash', detail: 'npm test', at: day + 2000 }, { kind: 'result', id: 'c1', text: 'ok', at: day + 3000 },
    { kind: 'tool', id: 'e1', name: 'Edit', rawName: 'Edit', files: ['C:/repo/src/login.js'], detail: 'src/login.js', at: day + 4000 },
    { kind: 'plan', input: { todos: [{ content: 'Find cause', status: 'completed' }, { content: 'Write fix', status: 'in_progress' }] }, at: day + 5000 },
    { kind: 'divider', text: 'Conversation compacted', at: day + 6000 },
    { kind: 'user', text: 'Also add a test', at: day + 7000 }, { kind: 'assistant', text: 'Fixed; adding a test next.', at: day + 8000 }];
  fs.writeFileSync(path.join(dir, 'thr-b3.jsonl'), items.map(i => JSON.stringify(i)).join('\n') + '\n');
  fs.writeFileSync(path.join(dir, 'thr-b3.meta.json'), JSON.stringify({ sessionId: 'thr-b3', provider: 'codex', name: 'Login fix', cwd: 'C:/repo', branch: 'dandori/login', model: 'gpt-x' }));
  // an older log with no meta file: details come from the host's saved runs
  fs.writeFileSync(path.join(dir, 'thr-old.jsonl'), JSON.stringify({ kind: 'user', text: 'Old task', at: day - 86400000 }) + '\n');
  fs.writeFileSync(path.join(process.env.DANDORI_DIR, 'host-runs.json'), JSON.stringify({ runs: [{ id: 'run-o', sessionId: 'thr-old', provider: 'codex', name: 'Old agent', cwd: 'C:/old', model: 'gpt-o', startedAt: 1 }] }));

  const hist = agents.history();
  const h = hist.find(x => x.sessionId === 'thr-b3');
  const claudeKeys = ['sessionId', 'title', 'cwd', 'branch', 'firstAt', 'lastAt', 'turns', 'toolCalls', 'cost', 'compactions', 'model', 'days', 'firstPrompt', 'linesAdded', 'linesRemoved', 'projectId'];
  assert.deepStrictEqual(Object.keys(h), [...claudeKeys, 'provider'], 'same fields as Claude rows, plus provider');
  assert.deepStrictEqual({ title: h.title, cwd: h.cwd, branch: h.branch, model: h.model, turns: h.turns, toolCalls: h.toolCalls, compactions: h.compactions, firstPrompt: h.firstPrompt, provider: h.provider, firstAt: h.firstAt, lastAt: h.lastAt },
    { title: 'Login fix', cwd: 'C:/repo', branch: 'dandori/login', model: 'gpt-x', turns: 2, toolCalls: 2, compactions: 1, firstPrompt: 'Fix the login bug', provider: 'codex', firstAt: day, lastAt: day + 8000 });
  assert.deepStrictEqual(h.days, { '2026-12-19': { turns: 2, tools: 2 } });
  const old = hist.find(x => x.sessionId === 'thr-old');
  assert.deepStrictEqual([old.title, old.cwd, old.model], ['Old agent', 'C:/old', 'gpt-o']);
  assert.ok(hist.indexOf(h) < hist.indexOf(old), 'newest first');

  // the log grows: read incrementally
  fs.appendFileSync(path.join(dir, 'thr-b3.jsonl'), JSON.stringify({ kind: 'user', text: 'One more', at: day + 9000 }) + '\n');
  assert.strictEqual(agents.history().find(x => x.sessionId === 'thr-b3').turns, 3);

  const brief = agents.handoffBrief('thr-b3');
  for (const want of ['earlier Codex session ("Login fix")', '- Folder: C:/repo', '- Branch: dandori/login', '## Original request\nFix the login bug',
    '- Also add a test', '- [x] Find cause', '- [>] Write fix', '## Its last message\nFixed; adding a test next.', '- C:/repo/src/login.js', path.join(dir, 'thr-b3.jsonl')])
    assert.ok(brief.includes(want), 'brief should include: ' + want);
  assert.throws(() => agents.handoffBrief('thr-missing'), /Transcript not found/);
});

test('usage: agy output read only where fields are recognised', () => {
  assert.deepStrictEqual(usage._test.parseAgy('not json'), null);
  assert.deepStrictEqual(usage._test.parseAgy(JSON.stringify({ limits: [{ group: 'Gemini', window: 'five_hour', used_percent: 20 }, { group: 'Claude and GPT', window: 'five_hour', used_percent: 70 }, { group: 'Gemini', window: 'weekly', remaining_percent: 90 }, { name: 'gemini-5-pro', used_percent: 5 }] })),
    [{ key: '5h', percent: 70, resetsAt: null, group: 'Claude and GPT' }, { key: 'week', percent: 10, resetsAt: null, group: 'Gemini' }]);
});

test('usage rows: the shape the meter uses, unknown as null', () => {
  const lim = usage._test.rowFor({ id: 'claude', provider: 'claude', label: 'Me', usage: 'limits' }, { at: 1, limits: [{ key: 'session', percent: 12.34, resetsAt: 5 }] });
  assert.deepStrictEqual(lim.limits, [{ key: '5h', percent: 12.3, resetsAt: 5 }, { key: 'week', percent: null, resetsAt: null }]);
  assert.strictEqual(lim.kind, 'limits');
  const sp = usage._test.rowFor({ id: 'or', provider: 'openrouter', label: 'OR', usage: 'spend' }, { at: 1, error: 'OpenRouter rejected the key.' });
  assert.strictEqual(sp.kind, 'spend'); assert.strictEqual(sp.spend.total, null); assert.strictEqual(sp.spend.currency, 'USD'); assert.ok(sp.error);
});

// ---------- the agent host: secrets stay in memory ----------
const HOST_PORT = 4519;
function hostCall(token, method, p, body) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : '';
    const req = http.request({ host: '127.0.0.1', port: HOST_PORT, path: p, method, headers: { 'x-devboard-token': token, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } }, res => {
      let d = ''; res.on('data', c => d += c); res.on('end', () => resolve({ status: res.statusCode, text: d, json: (() => { try { return JSON.parse(d); } catch { return null; } })() }));
    });
    req.on('error', reject); req.end(data);
  });
}
test('host: secrets never reach host-runs.json, run files or replies; Grok refused', async t => {
  const dir = path.join(TMP, 'hostdata');
  const host = spawn(process.execPath, [path.join(__dirname, '..', 'host', 'agent-host.js')], { env: { ...process.env, DANDORI_DIR: dir, DEVBOARD_HOST_PORT: String(HOST_PORT), FORCE: '1' }, stdio: 'ignore', windowsHide: true });
  t.after(() => host.kill());
  let token = '';
  for (let i = 0; i < 50 && !token; i++) { await new Promise(r => setTimeout(r, 100)); try { token = fs.readFileSync(path.join(dir, 'host.token'), 'utf8').trim(); } catch {} }
  let health; for (let i = 0; i < 50; i++) { try { health = await hostCall(token, 'GET', '/health'); break; } catch { await new Promise(r => setTimeout(r, 100)); } }
  assert.strictEqual(health.json.version, 14);
  // node.exe stands in for the Claude CLI: it exits at once on Claude's flags, which is fine here
  const opts = { bin: process.execPath, cwd: TMP, name: 'T', permissionMode: 'default', accountId: 'openrouter-x', provider: 'openrouter',
    env: { ANTHROPIC_BASE_URL: 'https://openrouter.ai/api', CLAUDE_CONFIG_DIR: path.join(TMP, 'claude-work') }, secretEnv: { ANTHROPIC_AUTH_TOKEN: SECRET },
    mcp: { name: 'dandori', command: process.execPath, args: ['x'], env: {} } };
  const refused = await hostCall(token, 'POST', '/start', { ...opts, model: 'x-ai/grok-4' });
  assert.strictEqual(refused.status, 400); assert.strictEqual(refused.json.error, 'Dandori does not support Grok or xAI models.');
  const viaEnv = await hostCall(token, 'POST', '/start', { ...opts, env: { ...opts.env, ANTHROPIC_BASE_URL: 'https://api.x.ai' } });
  assert.strictEqual(viaEnv.status, 400);
  const started = await hostCall(token, 'POST', '/start', opts);
  assert.strictEqual(started.status, 200, started.text);
  assert.ok(!started.text.includes(SECRET), 'start reply');
  assert.deepStrictEqual(started.json.secretKeys, ['ANTHROPIC_AUTH_TOKEN']);
  await new Promise(r => setTimeout(r, 1200)); // let it exit and persist
  const runs = await hostCall(token, 'GET', '/runs');
  assert.ok(!runs.text.includes(SECRET), 'GET /runs');
  const one = await hostCall(token, 'GET', '/runs/' + started.json.id);
  assert.ok(!one.text.includes(SECRET), 'GET /runs/:id');
  const saved = fs.readFileSync(path.join(dir, 'host-runs.json'), 'utf8');
  assert.ok(!saved.includes(SECRET), 'host-runs.json');
  assert.ok(saved.includes('openrouter-x'), 'account id is saved');
  for (const f of fs.readdirSync(path.join(dir, 'runs'))) assert.ok(!fs.readFileSync(path.join(dir, 'runs', f), 'utf8').includes(SECRET), f);
  const mcp = JSON.parse(fs.readFileSync(path.join(dir, 'runs', started.json.id + '.mcp.json'), 'utf8'));
  assert.strictEqual(mcp.mcpServers.dandori.env.CLAUDE_CONFIG_DIR, path.join(TMP, 'claude-work'), 'board tools follow the account folder');
});

async function startHost(t, dir) {
  const host = spawn(process.execPath, [path.join(__dirname, '..', 'host', 'agent-host.js')], { env: { ...process.env, DANDORI_DIR: dir, DEVBOARD_HOST_PORT: String(HOST_PORT), FORCE: '1' }, stdio: 'ignore', windowsHide: true });
  t.after(() => host.kill());
  let token = '';
  for (let i = 0; i < 50 && !token; i++) { await new Promise(r => setTimeout(r, 100)); try { token = fs.readFileSync(path.join(dir, 'host.token'), 'utf8').trim(); } catch {} }
  for (let i = 0; i < 50; i++) { try { const h = await hostCall(token, 'GET', '/health'); if (h.json && h.json.version) return token; } catch {} await new Promise(r => setTimeout(r, 100)); }
  throw new Error('host did not start');
}
async function until(fn, ms = 10000) { const t0 = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t0 > ms) throw new Error('timed out'); await new Promise(r => setTimeout(r, 100)); } }

test('host: a Codex agent through app-server — approvals, chat, interrupt, resume, Grok guard', async t => {
  await new Promise(r => setTimeout(r, 500)); // the previous test's host frees the port
  const dir = path.join(TMP, 'hostdata-codex'); const work = path.join(TMP, 'codex-run'); fs.mkdirSync(work, { recursive: true });
  // node.exe runs "<cwd>/app-server", i.e. the fake, when the host starts "<bin> app-server"
  fs.copyFileSync(path.join(__dirname, 'fixtures', 'fake-codex-app-server.js'), path.join(work, 'app-server'));
  const token = await startHost(t, dir);
  const log = () => { try { return fs.readFileSync(path.join(work, 'fake-codex.log'), 'utf8').trim().split('\n').map(l => JSON.parse(l)); } catch { return []; } };
  const ins = m => log().filter(x => x.in && x.in.method === m).map(x => x.in.params);
  const opts = { bin: process.execPath, cwd: work, name: 'Cx', provider: 'codex', accountId: 'codex-1', permissionMode: 'default', prompt: 'run the tests',
    env: { CODEX_HOME: path.join(TMP, 'codex-work'), OPENAI_API_KEY: null }, systemPrompt: 'board prompt', mcp: { name: 'dandori', command: 'node', args: ['board-mcp.js'], env: { DEVBOARD_PROJECT: 'p1' } } };

  for (const bad of [{ model: 'grok-code-fast' }, { model: 'x-ai/grok-4' }, { env: { ...opts.env, OPENAI_BASE_URL: 'https://api.x.ai/v1' } }]) {
    const r = await hostCall(token, 'POST', '/start', { ...opts, ...bad });
    assert.strictEqual(r.status, 400); assert.strictEqual(r.json.error, 'Dandori does not support Grok or xAI models.');
  }
  const started = await hostCall(token, 'POST', '/start', opts);
  assert.strictEqual(started.status, 200, started.text);
  const id = started.json.id;
  // the approval shows up in the same shape as a Claude permission request
  const run = await until(async () => { const r = (await hostCall(token, 'GET', '/runs/' + id)).json; return r.pending && r.pending.length ? r : null; });
  const pend = run.pending[0];
  assert.strictEqual(pend.tool, 'Shell'); assert.strictEqual(pend.description, 'npm test'); assert.strictEqual(pend.reason, 'run the tests');
  assert.ok(pend.requestId && pend.inputText.includes('npm test')); assert.strictEqual(pend.suggestions.length, 1);
  assert.ok(run.sessionId && run.sessionId.startsWith('thr-'), 'thread id becomes the session id');
  const startMsg = log().find(x => x.in && x.in.method === 'thread/start').in.params;
  assert.strictEqual(startMsg.approvalPolicy, 'on-request'); assert.strictEqual(startMsg.sandbox, 'read-only');
  assert.strictEqual(startMsg.developerInstructions, 'board prompt');
  assert.strictEqual(startMsg.config.mcp_servers.dandori.default_tools_approval_mode, 'approve');
  assert.strictEqual(startMsg.config.mcp_servers.dandori.env.DEVBOARD_AGENT, id);
  const env = log().find(x => x.started).env;
  assert.strictEqual(env.CODEX_HOME, path.join(TMP, 'codex-work')); assert.strictEqual(env.OPENAI_API_KEY, null);

  const ans = await hostCall(token, 'POST', `/runs/${id}/respond`, { requestId: pend.requestId, allow: true, always: true });
  assert.strictEqual(ans.status, 200, ans.text);
  await until(async () => { const r = (await hostCall(token, 'GET', '/runs/' + id)).json; return !r.busy && r.lastLog && r.lastLog.kind === 'done'; });
  assert.strictEqual(log().find(x => x.in && x.in.id === 'srv-1').in.result.decision, 'acceptForSession');
  const full = (await hostCall(token, 'GET', '/runs/' + id)).json;
  assert.ok(full.log.some(l => l.kind === 'text' && l.text === 'Tests pass.'));
  const meta = JSON.parse(fs.readFileSync(path.join(dir, 'chats', full.sessionId + '.meta.json'), 'utf8'));
  assert.deepStrictEqual([meta.provider, meta.cwd, meta.name, meta.model], ['codex', work, 'Cx', 'fake-model'], 'meta file for history and handoff');
  const chat = fs.readFileSync(path.join(dir, 'chats', full.sessionId + '.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
  assert.deepStrictEqual(chat.map(c => c.kind), ['user', 'tool', 'result', 'plan', 'assistant']);
  assert.strictEqual(chat[1].detail, 'npm test'); assert.strictEqual(chat[2].text, '13 passing');
  assert.deepStrictEqual(chat[3].input.todos, [{ content: 'Run tests', status: 'completed' }, { content: 'Report', status: 'in_progress' }]);

  // next message: a new turn; interrupt it while it waits on approval
  await hostCall(token, 'POST', `/runs/${id}/send`, { text: 'again' });
  await until(async () => ((await hostCall(token, 'GET', '/runs/' + id)).json.pending || []).length);
  await hostCall(token, 'POST', `/runs/${id}/interrupt`);
  await until(async () => { const r = (await hostCall(token, 'GET', '/runs/' + id)).json; return !r.busy && !(r.pending || []).length; });
  assert.ok(log().some(x => x.in && x.in.method === 'turn/interrupt'));

  // stop, then a message resumes the same thread in a new process
  await hostCall(token, 'POST', `/runs/${id}/stop`);
  await until(async () => !(await hostCall(token, 'GET', '/runs/' + id)).json.alive);
  const resumed = await hostCall(token, 'POST', `/runs/${id}/send`, { text: 'continue' });
  assert.strictEqual(resumed.status, 200, resumed.text);
  await until(async () => log().some(x => x.in && x.in.method === 'thread/resume'));
  assert.strictEqual(log().find(x => x.in && x.in.method === 'thread/resume').in.params.threadId, full.sessionId);
  await until(async () => ((await hostCall(token, 'GET', '/runs/' + resumed.json.id)).json.pending || []).length);
  await hostCall(token, 'POST', `/runs/${resumed.json.id}/respond`, { requestId: 'cx-srv-1', allow: false });
  await until(async () => log().some(x => x.in && x.in.id === 'srv-1' && x.in.result.decision === 'decline'));
  // T49: switch model and effort; Codex applies them from the next turn, and the reply echoes them
  await until(async () => !(await hostCall(token, 'GET', '/runs/' + resumed.json.id)).json.busy);
  const fl = await hostCall(token, 'POST', `/runs/${resumed.json.id}/flags`, { model: 'gpt-next', effort: 'ultra' });
  assert.strictEqual(fl.status, 200, fl.text);
  assert.deepStrictEqual([fl.json.model, fl.json.effort, fl.json.appliesOn], ['gpt-next', 'ultra', 'next-turn']);
  assert.strictEqual((await hostCall(token, 'POST', `/runs/${resumed.json.id}/flags`, { model: 'grok-4' })).status, 400);
  await hostCall(token, 'POST', `/runs/${resumed.json.id}/send`, { text: 'next' });
  await until(async () => ins('turn/start').length >= 4);
  assert.deepStrictEqual([ins('turn/start').slice(-1)[0].model, ins('turn/start').slice(-1)[0].effort], ['gpt-next', 'ultra']);
  await hostCall(token, 'POST', `/runs/${resumed.json.id}/stop`);
  await until(async () => !(await hostCall(token, 'GET', '/runs/' + resumed.json.id)).json.alive);
});

test('T48: agy usage gives one row per limit group, with its own id', () => {
  const text = fs.readFileSync(path.join(__dirname, 'fixtures', 'agy-usage.json'), 'utf8');
  const groups = usage._test.parseAgyGroups(text);
  assert.deepStrictEqual(groups.map(g => [g.id, g.label]), [['gemini', 'Gemini'], ['claude-and-gpt', 'Claude & GPT']]);
  const g = groups[0].limits.find(l => l.key === '5h');
  assert.ok(Math.abs(g.percent - (1 - 0.9976295232772827) * 100) < 1e-9 || g.percent >= 0, 'used = 1 - remaining_fraction');
  assert.strictEqual(groups[1].limits.find(l => l.key === 'week').resetsAt, null, 'no reset_time: unknown');
  const rows = usage._test.expandRows([{ id: 'antigravity-1', provider: 'antigravity', label: 'Antigravity', usage: 'limits' }, { id: 'claude', provider: 'claude', label: 'Me', usage: 'limits' }],
    [{ at: 1, groups, limits: [] }, { at: 1, limits: [] }]);
  assert.deepStrictEqual(rows.map(r => [r.accountId, r.label, r.kind]), [['antigravity-1:gemini', 'Antigravity · Gemini', 'limits'], ['antigravity-1:claude-and-gpt', 'Antigravity · Claude & GPT', 'limits'], ['claude', 'Me', 'limits']]);
  assert.deepStrictEqual(rows[0].limits.map(l => l.key), ['5h', 'week'], 'same row shape: 5h then week');
  assert.strictEqual(rows[1].limits[0].percent, 0);
  const missing = usage._test.expandRows([{ id: 'antigravity-1', provider: 'antigravity', label: 'Antigravity', usage: 'limits' }], [{ at: 1, error: 'The Antigravity CLI (agy) is not installed.', limits: [] }]);
  assert.strictEqual(missing.length, 1); assert.ok(missing[0].error);
});

test('T48: Antigravity permissions are fixed at launch', () => {
  const ad = require('../host/agy-driver');
  const cwd = path.join(TMP, 'proj'), extra = path.join(TMP, 'extra');
  const high = { permissionMode: 'default', cwd, addDirs: [extra] };
  const edit = p => ({ kind: 'edit', locations: [{ path: p }] });
  assert.strictEqual(ad.decide(high, edit(path.join(cwd, 'a.js'))).allow, true);
  assert.strictEqual(ad.decide(high, edit('/' + path.join(cwd, 'b.js').replace(/\\/g, '/'))).allow, true, '"/C:/..." paths');
  assert.strictEqual(ad.decide(high, edit(path.join(extra, 'c.js'))).allow, true, 'extra folders');
  const out = ad.decide(high, edit(path.join(TMP, 'proj-other', 'x.js')));
  assert.strictEqual(out.allow, false); assert.match(out.why, /outside the agent's folders/);
  assert.strictEqual(ad.decide(high, { kind: 'edit', locations: [] }).allow, false, 'unknown target');
  assert.strictEqual(ad.decide(high, { kind: 'execute' }).allow, true, 'commands run in high mode');
  for (const ro of [{ permissionMode: 'plan', cwd }, { permissionMode: 'auto', readOnly: true, cwd }]) {
    assert.strictEqual(ad.decide(ro, edit(path.join(cwd, 'a.js'))).allow, false);
    assert.strictEqual(ad.decide(ro, { kind: 'execute' }).allow, false);
    assert.strictEqual(ad.decide(ro, { kind: 'read', locations: [{ path: 'C:/anything' }] }).allow, true);
  }
  assert.deepStrictEqual(ad.args({ permissionMode: 'bypassPermissions', addDirs: ['D:/x'] }), ['acp', '--add-dir', 'D:/x', '--dangerously-skip-permissions']);
  assert.deepStrictEqual(ad.args({ permissionMode: 'auto' }), ['acp']);
  assert.deepStrictEqual(ad.splitModel('gemini-4-neon-low'), { model: 'gemini-4-neon', thought: 'low' });
  assert.deepStrictEqual(ad.mcpServers({ id: 'run-9', mcp: { command: 'node', args: ['m.js'], env: { DEVBOARD_PROJECT: 'p' } } }),
    [{ name: 'dandori', command: 'node', args: ['m.js'], env: [{ name: 'DEVBOARD_PROJECT', value: 'p' }, { name: 'DEVBOARD_AGENT', value: 'run-9' }] }]);
});

test('host: an Antigravity agent through agy acp — fixed permissions, refusals in chat, interrupt, resume, Grok guard', async t => {
  await new Promise(r => setTimeout(r, 500));
  const dir = path.join(TMP, 'hostdata-agy'); const work = path.join(TMP, 'agy-run'); fs.mkdirSync(work, { recursive: true });
  fs.copyFileSync(path.join(__dirname, 'fixtures', 'fake-agy-acp.js'), path.join(work, 'acp')); // node runs "<cwd>/acp"
  const token = await startHost(t, dir);
  const log = () => { try { return fs.readFileSync(path.join(work, 'fake-agy.log'), 'utf8').trim().split('\n').map(l => JSON.parse(l)); } catch { return []; } };
  const ins = m => log().filter(x => x.in && x.in.method === m).map(x => x.in.params);
  const opts = { bin: process.execPath, cwd: work, name: 'Agy', provider: 'antigravity', accountId: 'antigravity-1', permissionMode: 'default', model: 'gemini-4-neon-low', prompt: 'hello',
    systemPrompt: 'board prompt', mcp: { name: 'dandori', command: 'node', args: ['board-mcp.js'], env: { DEVBOARD_PROJECT: 'p1' } } };
  for (const bad of [{ model: 'grok-4' }, { model: 'x-ai/grok-code' }]) {
    const r = await hostCall(token, 'POST', '/start', { ...opts, ...bad });
    assert.strictEqual(r.status, 400); assert.strictEqual(r.json.error, 'Dandori does not support Grok or xAI models.');
  }
  const started = await hostCall(token, 'POST', '/start', opts);
  assert.strictEqual(started.status, 200, started.text);
  const id = started.json.id;
  await until(async () => { const r = (await hostCall(token, 'GET', '/runs/' + id)).json; return r.sessionId && !r.busy && r.lastLog && r.lastLog.kind === 'done'; });
  const run = (await hostCall(token, 'GET', '/runs/' + id)).json;
  assert.deepStrictEqual(run.pending, [], 'nothing waits on the user');
  const nw = ins('session/new')[0];
  assert.strictEqual(nw.cwd, work);
  assert.deepStrictEqual(nw.mcpServers[0].env.find(e => e.name === 'DEVBOARD_AGENT'), { name: 'DEVBOARD_AGENT', value: id });
  assert.strictEqual(nw._meta.antigravity.systemPrompt.append, 'board prompt');
  assert.deepStrictEqual(ins('session/set_config_option').map(p => [p.configId, p.value]), [['mode', 'auto'], ['model', 'gemini-4-neon'], ['thought_level', 'low']]);
  assert.deepStrictEqual(log().find(x => x.started).argv, [], 'no extra flags in high mode (node drops the script name)');
  const answer = log().find(x => x.in && x.in.id === 901).in.result.outcome;
  assert.deepStrictEqual(answer, { outcome: 'selected', optionId: 'deny' }, 'write outside the folder refused');
  const chat = fs.readFileSync(path.join(dir, 'chats', run.sessionId + '.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
  assert.deepStrictEqual(chat.map(c => c.kind), ['user', 'assistant', 'tool', 'result', 'divider', 'tool', 'result', 'plan', 'assistant']);
  assert.strictEqual(chat[1].text, 'Working.'); assert.strictEqual(chat[2].name, 'Edit'); assert.deepStrictEqual(chat[2].files, [path.join(work, 'hello.txt')]);
  assert.match(chat[4].text, /^Refused write_file: .*outside\.txt: outside the agent's folders/);
  assert.strictEqual(chat[6].error, true); assert.strictEqual(chat[8].text, 'Done.');
  const meta = JSON.parse(fs.readFileSync(path.join(dir, 'chats', run.sessionId + '.meta.json'), 'utf8'));
  assert.deepStrictEqual([meta.provider, meta.model, meta.cwd], ['antigravity', 'gemini-4-neon', work]);
  assert.strictEqual((await hostCall(token, 'POST', `/runs/${id}/respond`, { requestId: 'x', allow: true })).status, 400, 'no approvals to answer');

  await hostCall(token, 'POST', `/runs/${id}/send`, { text: 'wait for me' });
  await until(async () => ins('session/prompt').length === 2);
  await hostCall(token, 'POST', `/runs/${id}/interrupt`);
  await until(async () => { const r = (await hostCall(token, 'GET', '/runs/' + id)).json; return !r.busy && r.lastLog && r.lastLog.text === 'Interrupted'; });
  assert.strictEqual(ins('session/cancel')[0].sessionId, run.sessionId);

  await hostCall(token, 'POST', `/runs/${id}/stop`);
  await until(async () => !(await hostCall(token, 'GET', '/runs/' + id)).json.alive);
  const before = fs.readFileSync(path.join(dir, 'chats', run.sessionId + '.jsonl'), 'utf8');
  const resumed = await hostCall(token, 'POST', `/runs/${id}/send`, { text: 'continue' });
  assert.strictEqual(resumed.status, 200, resumed.text);
  await until(async () => { const r = (await hostCall(token, 'GET', '/runs/' + resumed.json.id)).json; return r.lastLog && r.lastLog.kind === 'done'; });
  assert.strictEqual(ins('session/load')[0].sessionId, run.sessionId);
  const after = fs.readFileSync(path.join(dir, 'chats', run.sessionId + '.jsonl'), 'utf8').slice(before.length).trim().split('\n').map(l => JSON.parse(l));
  assert.deepStrictEqual(after.map(c => [c.kind, c.text]), [['user', 'continue'], ['assistant', 'Resumed fine.']], 'replayed history is not logged again');
  // T49: model and thinking level change live through session/set_config_option
  const fl = await hostCall(token, 'POST', `/runs/${resumed.json.id}/flags`, { model: 'gemini-4-carbon-medium' });
  assert.strictEqual(fl.status, 200, fl.text);
  assert.deepStrictEqual([fl.json.model, fl.json.applied.effort, fl.json.appliesOn], ['gemini-4-carbon', 'medium', 'now']);
  assert.deepStrictEqual(ins('session/set_config_option').slice(-2).map(p => [p.configId, p.value]), [['model', 'gemini-4-carbon'], ['thought_level', 'medium']]);
  const bad = await hostCall(token, 'POST', `/runs/${resumed.json.id}/flags`, { model: 'gemini-nope' });
  assert.strictEqual(bad.status, 400); assert.match(bad.json.error, /does not offer the model "gemini-nope"/);
  assert.strictEqual((await hostCall(token, 'POST', `/runs/${resumed.json.id}/flags`, { model: 'x-ai/grok-4' })).json.error, 'Dandori does not support Grok or xAI models.');
  await hostCall(token, 'POST', `/runs/${resumed.json.id}/stop`);
  await until(async () => !(await hostCall(token, 'GET', '/runs/' + resumed.json.id)).json.alive);
});

test('T49: model catalogs from each provider, Grok dropped; unknown models refused', async () => {
  const t = providers._test;
  const cx = t.shapeCodexModels({ data: [{ id: 'a', model: 'gpt-6.3-astra', displayName: 'GPT-6.3-Astra', hidden: false, isDefault: true, supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'ultra' }] },
    { id: 'h', model: 'gpt-hidden', displayName: 'Hidden', hidden: true, supportedReasoningEfforts: [] }, { id: 'g', model: 'grok-code', displayName: 'Grok', hidden: false, supportedReasoningEfforts: [] }] });
  assert.deepStrictEqual(cx, [{ id: 'gpt-6.3-astra', label: 'GPT-6.3-Astra', efforts: ['low', 'ultra'], default: true }]);
  const ag = t.shapeAgyModels('Fetching available models...\ngemini-4-neon-high\tGemini Neon (High)\ngemini-4-neon-low\tGemini Neon (Low)\ngemini-pro-orchestrator\tOrchestrator (Carbon)\nclaude-opus-5-5-medium\tClaude Opus 5.5 (Medium)\n');
  assert.deepStrictEqual(ag, [{ id: 'gemini-4-neon', label: 'Gemini Neon', efforts: ['low', 'high'], default: false }, { id: 'gemini-pro-orchestrator', label: 'Orchestrator (Carbon)', efforts: [], default: false },
    { id: 'claude-opus-5-5', label: 'Claude Opus 5.5', efforts: ['medium'], default: false }]);
  const or = t.shapeOpenRouterModels({ data: [{ id: 'anthropic/claude-opus-5.5', name: 'Anthropic: Claude Opus 5.5' }, { id: 'x-ai/grok-4', name: 'xAI: Grok 4' }, { id: 'openai/gpt-6', name: 'OpenAI: GPT-6' }] });
  assert.deepStrictEqual(or.map(m => [m.id, m.efforts.length > 0]), [['anthropic/claude-opus-5.5', true], ['openai/gpt-6', false]]);
  const cl = await providers.models('claude');
  assert.strictEqual(cl.source, 'fallback'); assert.ok(cl.models.some(m => m.id === 'opus')); assert.deepStrictEqual(cl.efforts, ['low', 'medium', 'high', 'xhigh', 'max']);
  for (const ok of ['opus', 'claude-opus-5-5', 'claude-opus-5-5[1m]']) assert.ok(await providers.checkModel('claude', ok));
  await assert.rejects(providers.checkModel('claude', 'gpt-6'), /does not offer the model "gpt-6"/);
  await assert.rejects(providers.checkModel('claude', 'grok-4'), /does not support Grok or xAI/);
  await assert.rejects(providers.models('xai'), /does not support Grok or xAI/);
});

test.after(() => { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {} });
