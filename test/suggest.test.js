// Reply suggestions (lib/suggest.js): one call per agent turn, bounded, held by the kill switch, cached across restarts
const test = require('node:test'); const assert = require('node:assert');
const fs = require('fs'); const path = require('path'); const os = require('os');
const S = require('../lib/suggest');
const reply = j => JSON.stringify({ result: 'Sure: ' + JSON.stringify(j), total_cost_usd: 0.001 });
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'dandori-sug-'));

test('parses the CLI reply and trims what it returns', () => {
  const r = S.parseReply(reply({ options: ['Yes', ' No ', 3, '', 'x'.repeat(80), 'extra'], next: ' ok ' }));
  assert.deepStrictEqual(r.options, ['Yes', 'No', 'x'.repeat(60)]); assert.strictEqual(r.next, 'ok');
});

test('one call per turn, at most two at once, nothing while held, and the cache survives a restart', async () => {
  const dir = tmp(); let calls = 0, live = 0, peak = 0, held = false;
  const run = async () => { calls++; live++; peak = Math.max(peak, live); await new Promise(r => setTimeout(r, 20)); live--; return reply({ options: ['Yes'], next: 'go on' }); };
  const s = S.create({ dataDir: dir, findClaude: () => 'claude', held: () => held, run, saveDelay: 10 });
  const rs = await Promise.all(['a', 'a', 'b', 'c', 'd', 'e'].map(k => s.get(k, 'u', 't')));
  assert.strictEqual(calls, 5, 'the same turn asked twice is one call'); assert.strictEqual(peak, S.MAX_RUNNING); assert.deepStrictEqual(rs[0].options, ['Yes']);
  await s.get('a', 'u', 't'); assert.strictEqual(calls, 5, 'cached');
  held = true; const h = await s.get('z', 'u', 't'); assert.strictEqual(h.held, true); assert.strictEqual(calls, 5, 'the kill switch holds it');
  await new Promise(r => setTimeout(r, 60)); // the cache is written shortly after the last change
  const again = S.create({ dataDir: dir, findClaude: () => 'claude', held: () => false, run });
  await again.get('b', 'u', 't'); assert.strictEqual(calls, 5, 'read from the saved cache after a restart');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a failed call is reported, not cached, and not retried at once', async () => {
  const dir = tmp(); let calls = 0;
  const s = S.create({ dataDir: dir, findClaude: () => 'claude', held: () => false, run: async () => { calls++; throw new Error('claude exited 1: not logged in'); } });
  const orig = console.error; console.error = () => {};
  try { const r = await s.get('k', 'u', 't'); assert.match(r.error, /not logged in/); assert.deepStrictEqual(r.options, []); await s.get('k', 'u', 't'); assert.strictEqual(calls, 1); assert.strictEqual(s.size(), 0); }
  finally { console.error = orig; fs.rmSync(dir, { recursive: true, force: true }); }
});
