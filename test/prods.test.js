// Auto-prod decisions (lib/prods.js)
const test = require('node:test'); const assert = require('node:assert');
const P = require('../lib/prods');
const T = 1_800_000_000_000, M = 60000;
const run = (o = {}) => ({ id: 'r', alive: true, busy: false, statusSince: T - 60 * M, projectId: 'p', ...o });
const pr = (o = {}) => ({ enabled: true, minutes: 30, lastAt: T - 60 * M, ...o });

test('prods an agent idle past its interval, not before, and not one that is busy, waiting or running a job', () => {
  const v = '1';
  assert.strictEqual(P.due(pr(), { run: run(), version: v, now: T }).send, true);
  assert.strictEqual(P.due(pr({ lastAt: T - 10 * M }), { run: run(), version: v, now: T }).send, false);
  assert.strictEqual(P.due(pr(), { run: run({ busy: true }), version: v, now: T }).send, false);
  for (const state of ['waiting', 'background']) assert.strictEqual(P.due(pr(), { run: run(), agent: { state }, version: v, now: T }).send, false);
  assert.strictEqual(P.due(pr(), { run: null, version: v, now: T }).send, false);
  assert.strictEqual(P.due(pr(), { run: run(), version: v, inFlight: true, now: T }).send, false);
  assert.strictEqual(P.due(pr(), { run: run(), version: v, leadAllows: false, now: T }).send, false);
});

test('the board version ignores the server\'s own prod events', () => {
  const b = { events: [{ at: 5, kind: 'task.stage', ref: 'T1' }] }; const v = P.boardVersion(b);
  b.events.push({ at: 9, kind: 'agent.prod', ref: null }); assert.strictEqual(P.boardVersion(b), v);
  b.events.push({ at: 10, kind: 'task.created', ref: 'T2' }); assert.notStrictEqual(P.boardVersion(b), v);
  assert.strictEqual(P.boardVersion({ events: [] }), '0'); assert.strictEqual(P.boardVersion(null), '0');
});

// Regression (A1): two idle agents in one project that both answered NO_WORK used to wake each other, because each
// prod logged an event that changed the board version the other was paused on.
test('two agents that answered NO_WORK stay paused while only prods happen', () => {
  const board = { events: [{ at: T - 100 * M, kind: 'task.stage', ref: 'T1' }] };
  const agents = { a: pr({ lastAt: T - 31 * M }), b: pr({ minutes: 60, lastAt: T - 10 * M }) }; let sent = 0; const proddedAt = {}; // different intervals: b's prods land when a is past due
  for (let now = T; now < T + 24 * 60 * M; now += 30000) {
    for (const [sid, st] of Object.entries(agents)) {
      const version = P.boardVersion(board);
      const d = P.due(st, { run: run({ statusSince: 0 }), version, now });
      if (d.unpause) st.pausedAt = null;
      if (d.send) { st.lastAt = now; proddedAt[sid] = now; P.sent(st); sent++; board.events.push({ at: now, kind: 'agent.prod', ref: null }); continue; }
      if (!proddedAt[sid]) continue; // it answers only once prodded
      const pause = P.noWork(st, { state: 'idle', lastText: 'NO_WORK: nothing for ' + sid, lastActivity: proddedAt[sid] + 1000 }, version);
      if (pause) Object.assign(st, pause);
    }
  }
  assert.strictEqual(sent, 2, 'one prod each, then quiet for the rest of the day');
  assert.strictEqual(agents.a.pausedReason, 'nothing for a');
  // a real change on the board lifts the pause
  board.events.push({ at: T + 25 * 60 * M, kind: 'task.created', ref: 'T9' });
  assert.deepStrictEqual(P.due(agents.a, { run: run({ statusSince: 0 }), version: P.boardVersion(board), now: T + 26 * 60 * M }), { send: true, unpause: true });
});

test('a prod that could not be delivered is retried with a doubling wait, up to a day', () => {
  const st = pr(); let now = T; const at = [];
  for (let i = 0; i < 4000 && at.length < 8; i++, now += M) if (P.due(st, { run: run({ statusSince: 0 }), version: '1', now }).send) { at.push((now - T) / M); P.failed(st, new Error('host down'), now); }
  assert.deepStrictEqual(at.slice(0, 5), [0, 60, 180, 420, 900]); // 30 min x 2, 4, 8, 16
  assert.ok(at[at.length - 1] - at[at.length - 2] <= 24 * 60); assert.strictEqual(st.error, 'host down');
  P.sent(st); assert.strictEqual(st.failures, 0); assert.strictEqual(st.error, null);
});

test('NO_WORK counts only when it came after the prod', () => {
  const st = pr({ lastAt: T });
  assert.strictEqual(P.noWork(st, { state: 'idle', lastText: 'NO_WORK: x', lastActivity: T - 1 }, 'v'), null);
  assert.strictEqual(P.noWork(st, { state: 'working', lastText: 'NO_WORK: x', lastActivity: T + 1 }, 'v'), null);
  assert.deepStrictEqual(P.noWork(st, { state: 'idle', lastText: 'Checked.\nNO_WORK: all claimed', lastActivity: T + 1 }, 'v'), { pausedAt: 'v', pausedReason: 'all claimed' });
});
