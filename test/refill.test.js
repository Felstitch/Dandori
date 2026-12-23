const test = require('node:test'); const assert = require('node:assert');
const { decide } = require('../lib/refill');
const T = 1_800_000_000_000, H = 3600000;
const st = (o = {}) => ({ on: true, since: T - H, limitedAt: null, resumedAt: null, ...o });
const rows = (p, resetsAt = T + H, id = 'claude') => [{ accountId: id, limits: [{ key: '5h', percent: p, resetsAt }, { key: 'week', percent: 40, resetsAt: T + 50 * H }] }];
const idle = { accountId: 'claude', alive: true, busy: false, lastLog: { kind: 'done', text: 'Turn finished', at: T - 60000 } };

test('waits while usage is fine and nothing hit a limit', () => assert.deepStrictEqual(decide(st(), idle, rows(40), T), { limitedAt: null, resume: false }));
test('marks the limit when the account reaches 100%', () => assert.deepStrictEqual(decide(st(), idle, rows(100), T), { limitedAt: T, resume: false }));
test('marks the limit from a usage-limit error', () => {
  const run = { ...idle, lastLog: { kind: 'error', text: 'Claude AI usage limit reached|1800003600', at: T - 1000 } };
  assert.strictEqual(decide(st(), run, rows(80), T).limitedAt, T);
});
test('ignores a limit error from before the setting (or the last resume)', () => {
  const run = { ...idle, lastLog: { kind: 'error', text: 'usage limit reached', at: T - 2 * H } };
  assert.strictEqual(decide(st(), run, rows(80), T).limitedAt, null);
});
test('resumes once the limit has reset', () => assert.deepStrictEqual(decide(st({ limitedAt: T - H }), idle, rows(3), T), { limitedAt: T - H, resume: true }));
test('a window whose reset time has passed counts as reset even if the figure is stale', () => assert.strictEqual(decide(st({ limitedAt: T - H }), idle, rows(100, T - 1000), T).resume, true));
test('does not resume while still full', () => assert.strictEqual(decide(st({ limitedAt: T - H }), idle, rows(100), T).resume, false));
test('does not interrupt an agent that is working', () => assert.strictEqual(decide(st({ limitedAt: T - H }), { ...idle, busy: true }, rows(3), T).resume, false));
test('without usage figures, waits 15 minutes after the limit before retrying', () => {
  assert.strictEqual(decide(st({ limitedAt: T - 5 * 60000 }), idle, [], T).resume, false);
  assert.strictEqual(decide(st({ limitedAt: T - 20 * 60000 }), idle, [], T).resume, true);
});
test('uses the agent\'s own account (and per-group rows like antigravity-x:gemini)', () => {
  const run = { ...idle, accountId: 'antigravity-x' };
  const r = [...rows(100), { accountId: 'antigravity-x:gemini', limits: [{ percent: 10, resetsAt: T + H }] }];
  assert.strictEqual(decide(st({ limitedAt: T - H }), run, r, T).resume, true);
});
test('a note that could not be delivered is retried with growing gaps, then not at all', () => {
  const { failed, resumed, MAX_TRIES } = require('../lib/refill');
  const s = st({ limitedAt: T - H }); let now = T; const tries = [];
  for (let m = 0; m < 120; m++, now += 60000) if (decide(s, idle, rows(3), now).resume) { tries.push((now - T) / 60000); failed(s, new Error('This account is paused by the usage budget'), now); }
  assert.deepStrictEqual(tries, [0, 2, 6, 14, 30]); assert.strictEqual(tries.length, MAX_TRIES); assert.match(s.error, /gave up after 5 tries/);
  resumed(s, now); assert.strictEqual(s.failures, 0); assert.strictEqual(s.limitedAt, null);
});
