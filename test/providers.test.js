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

test('accounts: providers Dandori cannot launch yet, and one Antigravity account', async () => {
  const c = await accounts.create({ provider: 'codex', label: 'Codex' });
  await assert.rejects(accounts.runConfig(c.id), /cannot launch OpenAI Codex agents yet/);
  await accounts.create({ provider: 'antigravity', label: 'Antigravity' });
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
  const d = await usage._test.fetchCodex(process.env.CODEX_HOME);
  assert.deepStrictEqual(d.limits, [{ key: '5h', percent: 0, resetsAt: null }, { key: 'week', percent: 39, resetsAt: future * 1000 }]);
  const empty = await usage._test.fetchCodex(path.join(TMP, 'no-codex'));
  assert.match(empty.error, /not been used/);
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
test('host v8: secrets never reach host-runs.json, run files or replies; Grok refused', async t => {
  const dir = path.join(TMP, 'hostdata');
  const host = spawn(process.execPath, [path.join(__dirname, '..', 'host', 'agent-host.js')], { env: { ...process.env, DANDORI_DIR: dir, DEVBOARD_HOST_PORT: String(HOST_PORT), FORCE: '1' }, stdio: 'ignore', windowsHide: true });
  t.after(() => host.kill());
  let token = '';
  for (let i = 0; i < 50 && !token; i++) { await new Promise(r => setTimeout(r, 100)); try { token = fs.readFileSync(path.join(dir, 'host.token'), 'utf8').trim(); } catch {} }
  let health; for (let i = 0; i < 50; i++) { try { health = await hostCall(token, 'GET', '/health'); break; } catch { await new Promise(r => setTimeout(r, 100)); } }
  assert.strictEqual(health.json.version, 8);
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

test.after(() => { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {} });
