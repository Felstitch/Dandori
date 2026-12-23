// project settings checks (folder and base branch) and the board search behind the command palette
const test = require('node:test'); const assert = require('node:assert');
const fs = require('fs'); const os = require('os'); const path = require('path'); const { execFileSync } = require('child_process');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'proj-')); process.env.DANDORI_DIR = path.join(dir, 'data'); fs.mkdirSync(process.env.DANDORI_DIR);
const { checkFolder } = require('../lib/git'); const store = require('../lib/store');
const repo = path.join(dir, 'repo'), plain = path.join(dir, 'plain'), file = path.join(dir, 'a.txt');
const g = (...a) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { stdio: 'pipe' });
test.before(() => { fs.mkdirSync(repo); fs.mkdirSync(plain); fs.writeFileSync(file, 'x'); g('init', '-q', '-b', 'master'); g('commit', '-q', '--allow-empty', '-m', 'x'); g('branch', 'release'); });
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
const st = async (r, b) => (await checkFolder(r, b)).status;

test('tells a missing folder, a file, a plain folder and a repository apart', async () => {
  assert.strictEqual(await st(path.join(dir, 'gone')), 'missing'); assert.strictEqual(await st(file), 'file'); assert.strictEqual(await st(plain), 'notgit');
  assert.strictEqual(await st(''), 'none'); assert.strictEqual(await st('relative/path'), 'relative');
});
test('an unreadable folder is not reported as missing', async () => {
  const real = fs.readdirSync; fs.readdirSync = p => { if (p === plain) throw Object.assign(new Error('no'), { code: 'EACCES' }); return real(p); };
  try { const r = await checkFolder(plain); assert.strictEqual(r.status, 'denied'); assert.match(r.message, /exists but can't be read/); } finally { fs.readdirSync = real; }
});
test('the base branch: detected, set, and unknown', async () => {
  const a = await checkFolder(repo); assert.strictEqual(a.base, 'master'); assert.match(a.message, /detected/);
  const b = await checkFolder(repo, 'release'); assert.strictEqual(b.base, 'release'); assert.strictEqual(b.auto, 'master');
  assert.strictEqual(await st(repo, 'nope'), 'nobranch'); assert.strictEqual(await st(repo, '--all'), 'nobranch');
});
test('search covers every board, matches all words, and puts an exact id first', () => {
  const one = store.addProject({ name: 'One' }).id, two = store.addProject({ name: 'Two' }).id;
  store.createItem(one, 'task', { title: 'Harbour tax' }, 't'); store.createItem(two, 'directive', { title: 'Harbour rules' }, 't'); store.createItem(two, 'issue', { kind: 'bug', title: 'T1 regression' }, 't');
  assert.deepStrictEqual(store.searchItems('harbour').map(x => x.kind).sort(), ['directive', 'task']); assert.deepStrictEqual(store.searchItems('harbour tax').map(x => x.projectId), [one]);
  assert.strictEqual(store.searchItems('t1')[0].kind, 'task'); assert.deepStrictEqual(store.searchItems('  '), []);
});
