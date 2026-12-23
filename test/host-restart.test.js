// Restart the agent host when idle (lib/host-restart.js)
const test = require('node:test'); const assert = require('node:assert');
const HR = require('../lib/host-restart');
function fake({ runs, held = () => false, stopFails = [] }) {
  const log = [];
  const runner = {
    refresh: async () => {}, restartHost: async () => { log.push('restart'); return { version: 9 }; },
    stop: async id => { log.push('stop ' + id); if (stopFails.includes(id)) throw new Error('host busy'); runs.find(r => r.id === id).alive = false; },
    send: async (id, text) => { log.push('note ' + id); },
  };
  const h = HR.create({ runner, liveRuns: () => runs, liveAgents: () => [], held, labelOf: r => r.name, invalidate: () => {}, sleep: async () => {} });
  return { h, log };
}
const quiet = async fn => { const e = console.error; console.error = () => {}; try { return await fn(); } finally { console.error = e; } };

test('waits for two calm checks, then stops, restarts and sends each agent one note', async () => {
  const runs = [{ id: 'a', name: 'A', alive: true, busy: true }, { id: 'b', name: 'B', alive: true }];
  const { h, log } = fake({ runs });
  h.arm(); await h.tick(); assert.deepStrictEqual(h.view().waiting, ['A']); assert.deepStrictEqual(log, []);
  runs[0].busy = false; await h.tick(); assert.deepStrictEqual(log, [], 'one calm check is not enough');
  await h.tick(); assert.deepStrictEqual(log, ['stop a', 'stop b', 'restart', 'note a', 'note b']);
  assert.strictEqual(h.view().armed, false); assert.deepStrictEqual(h.view().last.resumed, 2); h.disarm();
});
test('a stop that fails does not abort the restart half way', async () => {
  const runs = [{ id: 'a', name: 'A', alive: true }, { id: 'b', name: 'B', alive: true }];
  const { h, log } = fake({ runs, stopFails: ['a'] });
  h.arm(); await quiet(async () => { await h.tick(); await h.tick(); });
  assert.deepStrictEqual(log, ['stop a', 'stop b', 'restart', 'note a', 'note b']); assert.strictEqual(h.view().error, null); h.disarm();
});
test('no notes if the kill switch was pressed during the restart; nothing at all while it holds', async () => {
  let holding = false; const runs = [{ id: 'a', name: 'A', alive: true }];
  const { h, log } = fake({ runs, held: () => holding });
  h.arm(); await h.tick();
  // press the kill switch between the calm check and the restart

  holding = false; const p = h.tick(); holding = true; await p;
  assert.ok(log.includes('restart')); assert.ok(!log.some(l => l.startsWith('note')), 'nobody is woken'); assert.strictEqual(h.view().last.held, true);
  const { h: h2, log: log2 } = fake({ runs: [{ id: 'x', alive: true }], held: () => true }); h2.arm(); await h2.tick(); await h2.tick(); assert.deepStrictEqual(log2, []); h2.disarm();
});
