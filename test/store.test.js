// Board persistence (lib/store.js, lib/persist.js): unreadable files are never overwritten, bounded lists archive
// what they drop instead of deleting it.
const test = require('node:test'); const assert = require('node:assert');
const fs = require('fs'); const path = require('path'); const os = require('os');
const { spawnSync } = require('child_process');
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'dandori-store-'));
process.env.DANDORI_DIR = DIR;
const persist = require('../lib/persist');
const store = require('../lib/store');
test.after(() => fs.rmSync(DIR, { recursive: true, force: true }));

test('readJson: a missing file is the fallback; a corrupt one throws and keeps a copy', () => {
  const f = path.join(DIR, 'x.json');
  assert.deepStrictEqual(persist.readJson(f, { a: 1 }), { a: 1 });
  fs.writeFileSync(f, '{"half": ');
  assert.throws(() => persist.readJson(f, {}), e => e.code === 'UNREADABLE' && fs.readFileSync(e.keptAt, 'utf8') === '{"half": ');
  persist.writeJsonAtomic(f, { ok: true }); assert.deepStrictEqual(persist.readJson(f), { ok: true }); assert.ok(!fs.existsSync(f + '.tmp'));
});

test('a board file that will not parse is shown empty and never overwritten', () => {
  const meta = store.addProject({ name: 'Broken' });
  store.createItem(meta.id, 'task', { title: 'kept' }, 'test');
  const file = path.join(DIR, 'projects', meta.id + '.json');
  const original = fs.readFileSync(file, 'utf8').slice(0, -3); fs.writeFileSync(file, original); // torn
  // a fresh process (no cache) reads the torn file
  const r = spawnSync(process.execPath, ['-e', `
    const s = require(${JSON.stringify(path.join(__dirname, '..', 'lib', 'store'))});
    const p = s.getProject(${JSON.stringify(meta.id)});
    let err = null; try { s.createItem(${JSON.stringify(meta.id)}, 'task', { title: 'new' }, 'test'); } catch (e) { err = e.message; }
    console.log(JSON.stringify({ tasks: p.tasks.length, err, problem: s.boardProblem(${JSON.stringify(meta.id)}) }));`], { env: { ...process.env, DANDORI_DIR: DIR }, encoding: 'utf8' });
  const out = JSON.parse(r.stdout.trim().split('\n').pop());
  assert.strictEqual(out.tasks, 0); assert.match(out.err, /Not saved/); assert.match(out.problem, /could not be read/);
  assert.strictEqual(fs.readFileSync(file, 'utf8'), original, 'the torn file is left as it was');
  assert.ok(fs.readdirSync(path.join(DIR, 'projects')).some(f => f.startsWith(meta.id + '.json.corrupt-')), 'a copy is kept');
});

test('an unreadable global.json stops the start instead of starting blank', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'dandori-g-')); fs.writeFileSync(path.join(d, 'global.json'), '{ not json');
  const r = spawnSync(process.execPath, ['-e', `require(${JSON.stringify(path.join(__dirname, '..', 'lib', 'store'))})`], { env: { ...process.env, DANDORI_DIR: d }, encoding: 'utf8' });
  assert.notStrictEqual(r.status, 0); assert.match(r.stderr, /global\.json could not be read/);
  assert.strictEqual(fs.readFileSync(path.join(d, 'global.json'), 'utf8'), '{ not json');
  fs.rmSync(d, { recursive: true, force: true });
});

test('events past the kept 2000 move to the archive, none are lost', () => {
  const meta = store.addProject({ name: 'Busy' }); const p = store.getProject(meta.id);
  for (let i = 0; i < 2105; i++) store.logEvent(p, 'note', 'e' + i, 'test');
  store.saveProject(p);
  assert.strictEqual(p.events.length, 2000);
  const { records } = persist.readJsonl(path.join(DIR, 'projects', meta.id + '.archive.jsonl'));
  const texts = [...records.filter(r => r.type === 'event').map(r => r.text), ...p.events.map(e => e.text)];
  assert.deepStrictEqual(texts.filter(t => /^e\d+$/.test(t)), Array.from({ length: 2105 }, (_, i) => 'e' + i), 'every event, in order');
});

test('directive wordings past the kept 20 move to the archive', () => {
  const meta = store.addProject({ name: 'Wordy' }); const d = store.createItem(meta.id, 'directive', { title: 'D', body: 'v0' }, 'test');
  for (let i = 1; i <= 25; i++) store.updateItem(meta.id, d.id, { body: 'v' + i }, 'test');
  const p = store.getProject(meta.id); assert.strictEqual(p.directiveRevs[d.id].length, 20);
  const { records } = persist.readJsonl(path.join(DIR, 'projects', meta.id + '.archive.jsonl'));
  assert.deepStrictEqual(records.filter(r => r.type === 'directiveRev').map(r => r.body), ['v0', 'v1', 'v2', 'v3', 'v4']);
});
