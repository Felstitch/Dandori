// relative times and when their text next changes (public/time.js): the once-a-second redraw relies on CLOCK.next
// never being later than the moment a label would read differently
const test = require('node:test'); const assert = require('node:assert');
const T = require('../public/time.js');
const NOW = Date.UTC(2027, 0, 20, 12, 0, 0);
const at = (now, fn) => { const real = Date.now; Date.now = () => now; try { T.CLOCK.next = Infinity; const text = fn(); return { text, next: T.CLOCK.next }; } finally { Date.now = real; } };
// the first moment after `from` (1 ms steps up to `span`) at which fn's text differs
const firstChange = (from, fn, span) => { const t0 = at(from, fn).text; for (let t = from + 1; t <= from + span; t += 1) if (at(t, fn).text !== t0) return t; return Infinity; };

test('ago text is unchanged', () => {
  const cases = [[2000, 'now'], [7000, '7s'], [59400, '59s'], [60000, '1m'], [3599000, '59m'], [3600000, '1h 0m'], [5400000, '1h 30m'], [86400000, '1d'], [3 * 86400000 + 5, '3d']];
  for (const [d, want] of cases) assert.strictEqual(at(NOW, () => T.ago(NOW - d)).text, want, d + ' ms ago');
  assert.strictEqual(at(NOW, () => T.ago(0)).text, ''); assert.strictEqual(at(NOW, () => T.ago(new Date(NOW - 7000).toISOString())).text, '7s');
});
test('ago reports a next change no later than the real one', () => {
  for (const d of [0, 1200, 4400, 4600, 30000, 61000, 119400, 1800000, 3599400, 7260000, 86399000, 2 * 86400000 + 1000]) {
    const fn = () => T.ago(NOW - d); const { next } = at(NOW, fn); const real = firstChange(NOW, fn, 90000);
    assert.ok(next <= real, `${d} ms ago: noted ${next - NOW} ms, changes at ${real - NOW} ms`);
    // and not needlessly early: minute-level labels skip at least most of a minute
    if (d >= 60000 && real !== Infinity) assert.ok(real - next < 1000, `${d} ms ago: noted ${next - NOW}, real ${real - NOW}`);
  }
});
test('seconds-level labels ask for every tick; old labels do not', () => {
  assert.strictEqual(at(NOW, () => T.ago(NOW - 12000)).next, NOW);
  assert.ok(at(NOW, () => T.ago(NOW - 2 * 3600000)).next > NOW + 30000);
});
test('resetIn reports a next change no later than the real one', () => {
  for (const d of [30000, 95000, 600000, 3599000, 3600000, 3661000, 7200500, 86399000, 86400000 + 30000]) {
    const fn = () => T.resetIn(NOW + d); const { next } = at(NOW, fn); const real = firstChange(NOW, fn, 90000);
    assert.ok(next <= real, `resets in ${d} ms: noted ${next - NOW}, changes at ${real - NOW}`);
  }
  assert.strictEqual(at(NOW, () => T.resetIn(NOW + 5400000)).text, 'resets in 1h 30m');
  assert.strictEqual(at(NOW, () => T.resetIn(NOW + 600000)).text, 'resets in 10m');
});
test('the earliest change of several labels wins', () => {
  const r = at(NOW, () => [T.ago(NOW - 2 * 3600000), T.ago(NOW - 70000), T.resetIn(NOW + 5459000)]);
  assert.strictEqual(r.next, NOW - 70000 + 119500);
});
