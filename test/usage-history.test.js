// Usage history file (lib/usage-history.js): trimming moves old samples to the archive, never deletes them
const test = require('node:test'); const assert = require('node:assert');
const fs = require('fs'); const path = require('path'); const os = require('os');
const H = require('../lib/usage-history'); const { readJsonl } = require('../lib/persist');
const D = 86400000, NOW = Date.UTC(2027, 5, 1);

test('samples older than the kept days move to the archive; the newest of each limit is returned', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dandori-uh-')); const h = H.open(dir);
  const s = (daysAgo, key, percent) => ({ at: NOW - daysAgo * D, row: 'claude', label: 'Claude', key, percent, resetsAt: null });
  h.append([s(400, '5h', 1), s(200, 'week', 2), s(10, '5h', 3), s(2, '5h', 4), s(1, 'week', 5)]);
  fs.appendFileSync(h.file, 'not json\n');
  const last = h.load(NOW);
  assert.deepStrictEqual(Object.keys(last).sort(), ['claude|5h', 'claude|week']); assert.strictEqual(last['claude|5h'].percent, 4);
  assert.deepStrictEqual(h.samples().map(x => x.percent), [3, 4, 5]);
  assert.deepStrictEqual(readJsonl(h.archive).records.map(x => x.percent), [1, 2]);
  assert.match(fs.readFileSync(h.file, 'utf8'), /not json/, 'a line that does not parse is left, not dropped');
  h.load(NOW); assert.strictEqual(readJsonl(h.archive).records.length, 2, 'a second start archives nothing twice');
  fs.rmSync(dir, { recursive: true, force: true });
});
test('a missing file is an empty history', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dandori-uh-')); const h = H.open(dir);
  assert.deepStrictEqual(h.load(NOW), {}); assert.deepStrictEqual(h.samples(), []);
  fs.rmSync(dir, { recursive: true, force: true });
});
