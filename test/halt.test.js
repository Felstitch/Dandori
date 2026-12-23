const test = require('node:test'); const assert = require('node:assert');
const halt = require('../lib/halt');
const state = {}; const G = () => state;
test('nothing is held until the kill switch', () => { assert.strictEqual(halt.held(G), false); assert.strictEqual(halt.view(G), null); assert.strictEqual(halt.blocked(G, 'start_agent'), null); });
test('while held, tools that set agents going are refused and read tools are not', () => {
  state.halt = { at: Date.UTC(2026, 11, 23, 20, 39), runs: ['run-a', 'run-b'], sessions: ['s1'] };
  for (const t of ['start_agent', 'message_agent', 'assign_task', 'message_lead']) assert.match(halt.blocked(G, t), /kill switch/);
  for (const t of ['overview', 'list_tasks', 'read_agent', 'team_status', 'stop_agent']) assert.strictEqual(halt.blocked(G, t), null);
  assert.deepStrictEqual(halt.view(G), { at: state.halt.at, runs: 2, sessions: 1 });
});
test('the resume note says what happened and asks the agent to check before carrying on', () => {
  const n = halt.resumeNote(state.halt.at);
  assert.match(n, /kill switch/); assert.match(n, /was killed/); assert.match(n, /where you were cut off/); assert.match(n, /do not start loops/);
});
