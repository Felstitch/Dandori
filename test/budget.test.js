const test = require('node:test'); const assert = require('node:assert');
const B = require('../lib/budget');
const DAY = B.DAY, T0 = Date.UTC(2027, 0, 15); // window start, at midnight UTC (the history test counts UTC days)
const reset = T0 + 7 * DAY;
const cfg = B.settings({});
const at = (d, h = 12) => T0 + (d - 1) * DAY + h * 3600000;      // day d of the window, at hour h
const lim = p => ({ key: 'week', percent: p, resetsAt: reset });

test('day 1 allows 100/7 + 5 = 19.3%', () => { const p = B.pace(lim(19), at(1), cfg); assert.strictEqual(p.day, 1); assert.strictEqual(p.allowed, 19.3); assert.strictEqual(p.over, false); });
test('over pace on day 1 at 25%, lifts at the start of day 2', () => { const p = B.pace(lim(25), at(1), cfg); assert.strictEqual(p.over, true); assert.strictEqual(p.liftAt, T0 + DAY); });
test('unused days carry forward (day 5 allows 76.4%)', () => { const p = B.pace(lim(70), at(5), cfg); assert.strictEqual(p.allowed, 76.4); assert.strictEqual(p.over, false); });
test('heavy overuse waits several days', () => { const p = B.pace(lim(60), at(2), cfg); assert.strictEqual(p.over, true); assert.strictEqual(p.liftAt, T0 + 3 * DAY); /* day 4 allows 62.1 */ });
test('day 7 allows 100%', () => assert.strictEqual(B.pace(lim(99), at(7), cfg).over, false));
test('no reset time or no figure: pace unknown, never paused', () => { assert.strictEqual(B.pace({ key: 'week', percent: 90 }, at(1), cfg).known, false); assert.strictEqual(B.pace({ key: 'week', percent: null, resetsAt: reset }, at(1), cfg).known, false); });
test('custom pace: 10%/day, no buffer', () => { const p = B.pace(lim(25), at(2), B.settings({ daily: 10, buffer: 0 })); assert.strictEqual(p.allowed, 20); assert.strictEqual(p.over, true); });
const rows = p => [{ accountId: 'claude', label: 'Claude', kind: 'limits', limits: [{ key: '5h', percent: 3, resetsAt: at(1, 15) }, lim(p)] },
  { accountId: 'ag:gemini', label: 'AG · Gemini', kind: 'limits', limits: [lim(5)] }, { accountId: 'ag:cg', label: 'AG · Claude & GPT', kind: 'limits', limits: [lim(40)] },
  { accountId: 'or', label: 'OpenRouter', kind: 'spend', spend: { total: 3 } }];
test('evaluate: paused accounts, per-group rows, spend accounts ignored', () => {
  const e = B.evaluate(rows(30), {}, at(1));
  assert.strictEqual(e.claude.paused, true); assert.strictEqual(e.ag.paused, false); assert.strictEqual(e.ag.partly, true); assert.strictEqual(e.ag.rows.length, 2); assert.strictEqual(e.or, undefined);
});
test('bypass until a time, and the master switch', () => {
  assert.strictEqual(B.evaluate(rows(30), { bypass: { claude: at(3) } }, at(1)).claude.paused, false);
  assert.strictEqual(B.evaluate(rows(30), { bypass: { claude: at(1, 6) } }, at(1)).claude.paused, true); // bypass expired
  assert.strictEqual(B.evaluate(rows(30), { enabled: false }, at(1)).claude.paused, false);
});
test('refusal names the account, day and pace', () => assert.match(B.refusal(B.evaluate(rows(30), {}, at(1)).claude), /Claude has used 30% of its week on day 1 of 7 \(the pace allows 19\.3%\)/));
test('history: daily increases, window resets, peaks', () => {
  const s = [{ at: at(1, 1), row: 'claude', label: 'Claude', key: 'week', percent: 2, resetsAt: reset }, { at: at(1, 20), row: 'claude', key: 'week', percent: 10, resetsAt: reset },
    { at: at(2, 9), row: 'claude', key: 'week', percent: 25, resetsAt: reset }, { at: reset + 3600000, row: 'claude', key: 'week', percent: 4, resetsAt: reset + 7 * DAY }];
  const h = B.history(s, { days: 30, now: reset + 2 * 3600000, tzOffsetMin: 0 })[0];
  assert.deepStrictEqual(h.days.map(d => d.used), [8, 15, 4]); assert.deepStrictEqual(h.weeks.map(w => w.peak), [25, 4]);
});
test('sampling records changes and a heartbeat, not repeats', () => {
  const last = {}; const r = rows(30);
  assert.strictEqual(B.sampleRows(r, last, at(1)).length, 4); // claude 5h + week, two AG weeks
  assert.strictEqual(B.sampleRows(r, last, at(1) + 60000).length, 0);
  assert.strictEqual(B.sampleRows(r, last, at(1) + 31 * 60000).length, 4);
});
test('Antigravity groups pause separately; agents are judged by their model', () => {
  const ag = [{ accountId: 'ag:gemini', label: 'AG · Gemini', kind: 'limits', limits: [lim(5)] }, { accountId: 'ag:claude-and-gpt', label: 'AG · Claude & GPT', kind: 'limits', limits: [lim(40)] }];
  const e = B.evaluate(ag, {}, at(1));
  assert.strictEqual(e.ag.paused, false); assert.strictEqual(e.ag.partly, true);
  assert.strictEqual(B.pausedFor(e, 'ag', 'gemini-4-neon'), null);
  assert.strictEqual(B.pausedFor(e, 'ag', ''), null);                       // no model chosen: Antigravity's own (Gemini) default
  assert.match(B.pausedFor(e, 'ag', 'claude-opus-5-5'), /AG · Claude & GPT has used 40%/);
  assert.match(B.pausedFor(e, 'ag', 'gpt-6.2-astra'), /Claude & GPT/);
  // both over: the whole account is paused
  const both = B.evaluate([{ ...ag[0], limits: [lim(30)] }, ag[1]], {}, at(1));
  assert.strictEqual(both.ag.paused, true); assert.ok(B.pausedFor(both, 'ag', 'gemini-4-neon'));
});
test('single-limit accounts behave as before', () => {
  const e = B.evaluate(rows(30), {}, at(1)); assert.ok(B.pausedFor(e, 'claude', 'opus')); assert.strictEqual(B.pausedFor(B.evaluate(rows(10), {}, at(1)), 'claude', 'opus'), null);
});
// (agent display states live in lib/agents.js; a quick check here keeps all fast unit tests in one run)
test('agent state: a finished turn with a background task still running is "background", not idle', () => {
  const { agentState } = require('../lib/agents')._test;
  const h = { needsYou: false };
  assert.strictEqual(agentState('idle', h, Date.now(), Date.now(), [{ id: 'b1', label: 'godot --headless' }]), 'background');
  assert.strictEqual(agentState('idle', h, Date.now(), Date.now(), []), 'idle');
  assert.strictEqual(agentState('busy', h, Date.now(), Date.now(), [{ id: 'b1' }]), 'working');
  assert.strictEqual(agentState('idle', { needsYou: true }, Date.now(), Date.now(), [{ id: 'b1' }]), 'waiting');
});
test('background tasks are read from the transcript: started, finished by a notification, or stopped', () => {
  const fs = require('fs'), os = require('os'), path = require('path'); const { liveDetail } = require('../lib/agents')._test;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bg-')); const now = new Date().toISOString();
  const use = (id, cmd) => JSON.stringify({ type: 'assistant', timestamp: now, message: { content: [{ type: 'tool_use', id, name: 'Bash', input: { command: cmd, description: cmd, run_in_background: true } }] } });
  const res = (id, text) => JSON.stringify({ type: 'user', timestamp: now, message: { content: [{ type: 'tool_result', tool_use_id: id, content: text }] } });
  const note = (task, status) => JSON.stringify({ type: 'queue-operation', operation: 'enqueue', timestamp: now, content: `<task-notification>\n<task-id>${task}</task-id>\n<status>${status}</status>\n</task-notification>` });
  const write = (name, lines) => { const f = path.join(dir, name + '.jsonl'); fs.writeFileSync(f, lines.join('\n') + '\n'); return liveDetail(f).background.map(t => t.id); };
  assert.deepStrictEqual(write('a', [use('t1', 'godot --headless'), res('t1', 'Command running in background with ID: b1')]), ['b1']);
  assert.deepStrictEqual(write('b', [use('t1', 'godot'), res('t1', 'Command running in background with ID: b1'), note('b1', 'completed')]), []);
  assert.deepStrictEqual(write('c', [use('t1', 'npm test'), res('t1', 'Command did not complete within its 600s timeout and was moved to the background (ID: b2).'), use('t2', 'x'), res('t2', 'Successfully stopped task: b2')]), []);
  assert.deepStrictEqual(write('d', [use('t1', 'a'), res('t1', 'Command running in background with ID: b1'), use('t2', 'b'), res('t2', 'Command running in background with ID: b3'), note('b1', 'failed')]), ['b3']);
});
