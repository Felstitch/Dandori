// Desktop notifications (electron/feed.js): which feed changes notify, and that its memory stays bounded.
const test = require('node:test'); const assert = require('node:assert');
const { createSeen, processFeed } = require('../electron/feed');
const ON = { enabled: true, needsYou: true, problems: true, finished: true, usage: true };
const feed = (o = {}) => ({ attention: [], agents: [], usage: { limits: [] }, ...o });

test('nothing notifies on the first feed; a new attention item does on the next', () => {
  const seen = createSeen();
  assert.deepStrictEqual(processFeed(seen, feed({ attention: [{ key: 'perm:1', text: 'old' }] }), ON).notes, []);
  const r = processFeed(seen, feed({ attention: [{ key: 'perm:1', text: 'old' }, { key: 'perm:2', text: 'May I?', ref: { session: 's1' } }] }), ON);
  assert.deepStrictEqual(r.notes, [{ title: 'An agent needs you', body: 'May I?', hash: '#/chat/s1' }]); assert.strictEqual(r.flash, true);
});
test('notifications off, or only when away while the window is in front: none, and no flash when in front', () => {
  const seen = createSeen(); processFeed(seen, feed(), ON);
  assert.deepStrictEqual(processFeed(seen, feed({ attention: [{ key: 'needs:a', text: 'x' }] }), { ...ON, enabled: false }).notes, []);
  const r = processFeed(seen, feed({ attention: [{ key: 'needs:b', text: 'y' }] }), { ...ON, onlyWhenAway: true }, false);
  assert.deepStrictEqual(r.notes, []); assert.strictEqual(r.flash, false);
});
test('an agent finishing is confirmed on two polls before it notifies', () => {
  const seen = createSeen(); const a = state => feed({ agents: [{ sessionId: 's1', name: 'A', state }] });
  processFeed(seen, a('working'), ON);
  assert.deepStrictEqual(processFeed(seen, a('idle'), ON).notes, []);
  assert.deepStrictEqual(processFeed(seen, a('idle'), ON).notes.map(n => n.title), ['A finished']);
  assert.deepStrictEqual(processFeed(seen, a('idle'), ON).notes, []);
});
test('a usage mark notifies once per limit window', () => {
  const seen = createSeen(); const resetsAt = Date.now() + 3600000;
  const u = level => feed({ usage: { limits: [{ key: 'session', label: '5-hour', percent: 81, level, resetsAt }] } });
  processFeed(seen, feed(), ON);
  assert.strictEqual(processFeed(seen, u('warning'), ON).notes.length, 1);
  assert.strictEqual(processFeed(seen, u('warning'), ON).notes.length, 0);
  assert.strictEqual(processFeed(seen, feed(), ON).notes.length, 0); // the usage read failed once
  assert.strictEqual(processFeed(seen, u('warning'), ON).notes.length, 0, 'the same window notified twice');
});
// regression: the app runs for weeks and kept every session and limit window it had ever seen
test('ended sessions and long-past limit windows are forgotten', () => {
  const seen = createSeen(); const day = 86400000; const t0 = Date.now();
  processFeed(seen, feed({ agents: Array.from({ length: 50 }, (_, i) => ({ sessionId: 's' + i, name: 'x', state: 'working' })), usage: { limits: [{ key: 'session', label: '5-hour', percent: 90, level: 'warning', resetsAt: t0 }] } }), ON, true, String, t0);
  assert.strictEqual(seen.agents.size, 50); assert.strictEqual(seen.usage.size, 1);
  processFeed(seen, feed({ agents: [{ sessionId: 's1', name: 'x', state: 'working' }] }), ON, true, String, t0 + 2 * day);
  assert.deepStrictEqual([...seen.agents.keys()], ['s1']); assert.strictEqual(seen.usage.size, 0);
});
