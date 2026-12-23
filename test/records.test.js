// Commits, directive versions, local days and efficiency figures (D25: COM-01, DIR-02, HIS-01, HIS-02).
// Runs on a throwaway data folder and a throwaway git repository.
const os = require('os'); const fs = require('fs'); const path = require('path');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'dandori-records-'));
process.env.DANDORI_DIR = path.join(TMP, 'data'); process.env.CLAUDE_CONFIG_DIR = path.join(TMP, 'claude'); fs.mkdirSync(process.env.DANDORI_DIR, { recursive: true });
const test = require('node:test'); const assert = require('node:assert'); const { execFileSync } = require('child_process');
const commits = require('../lib/commits'), directives = require('../lib/directives'), eff = require('../lib/efficiency'), agents = require('../lib/agents'), store = require('../lib/store');
test.after(() => { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {} });
const DAY = 86400000;

test('commit log: merges, task ids and copies', () => {
  const L = (hash, subject, parents, at = '2026-12-01T10:00:00Z', src = 'refs/heads/main') => [hash.repeat(40), hash.repeat(7), 'Dev', at, subject, '', parents, src, at].join('\x1f');
  const list = commits.markCopies(commits.parseLog([L('a', 'T12: retry (B3)', 'p1'), L('b', 'Merge branch x', 'p1 p2'), L('c', 'T12: retry (B3)', 'p9', undefined, 'refs/heads/agent/x'), L('d', 'T12: retry (B3)', 'p1', '2026-12-02T10:00:00Z')].join('\n')));
  assert.deepStrictEqual(list.map(c => c.merge), [false, true, false, false]);
  assert.deepStrictEqual([list[0].tasks, list[0].issues, list[2].branch], [['T12'], ['B3'], 'agent/x']);
  assert.deepStrictEqual(list.map(c => c.copyOf), [undefined, undefined, 'aaaaaaa', undefined]); // another author time is another commit
});
test('commit details and patch come from the repository; ids are checked', async () => {
  const dir = path.join(TMP, 'repo'); fs.mkdirSync(dir);
  const g = (...a) => execFileSync('git', ['-c', 'user.name=Dev', '-c', 'user.email=dev@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...a], { cwd: dir, encoding: 'utf8' });
  g('init', '-q', '-b', 'main'); fs.writeFileSync(path.join(dir, 'a.txt'), 'one\n'); g('add', '.'); g('commit', '-qm', 'T1: first\n\nThe body.');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'one\ntwo\n'); g('commit', '-qam', 'T1: second');
  const l = await commits.log(dir); assert.deepStrictEqual(l.commits.map(c => c.subject), ['T1: second', 'T1: first']); assert.strictEqual(l.truncated, false);
  const d = await commits.detail(dir, l.commits[0].hash); assert.deepStrictEqual(d.files, [{ path: 'a.txt', added: 1, removed: 0 }]); assert.deepStrictEqual(d.branches, ['main']);
  assert.match((await commits.detail(dir, l.commits[1].hash)).message, /The body\./);
  assert.match((await commits.patch(dir, l.commits[0].hash, 'a.txt')).patch, /^\+two$/m);
  fs.mkdirSync(path.join(TMP, 'broken')); g('clone', '-q', '.', path.join(TMP, 'broken')); fs.writeFileSync(path.join(TMP, 'broken', '.git', 'packed-refs'), 'not a ref file\n'); fs.writeFileSync(path.join(TMP, 'broken', '.git', 'refs', 'heads', 'main'), 'f'.repeat(40) + '\n');
  await assert.rejects(commits.log(path.join(TMP, 'broken')), 'a failed read is an error, not an empty history');
  await assert.rejects(commits.detail(dir, '--output=x'), /Not a commit id/); await assert.rejects(commits.patch(dir, 'HEAD', 'a.txt'), /Not a commit id/);
});

test('directive edits keep the replaced wording; deleting clears superseded links', () => {
  const p = store.addProject({ name: 'Records test', root: TMP });
  const a = store.createItem(p.id, 'directive', { title: 'Old', body: 'first' }, 'you'), b = store.createItem(p.id, 'directive', { title: 'New', body: 'x' }, 'you');
  store.updateItem(p.id, a.id, { body: 'second' }, 'you'); store.updateItem(p.id, a.id, { status: 'superseded', supersededBy: b.id }, 'you');
  const v = directives.versions(process.env.DANDORI_DIR, store.getProject(p.id), p.id, a.id);
  assert.deepStrictEqual(v.edits.map(e => e.body), ['first']); // a status change is not a new wording
  store.deleteItem(p.id, b.id, 'you'); assert.strictEqual(store.getProject(p.id).directives.find(d => d.id === a.id).supersededBy, null);
});
test('directive copies: only files of the same document, never a path outside the folder', () => {
  const dir = path.join(process.env.DANDORI_DIR, 'directives', 'p1'); fs.mkdirSync(dir, { recursive: true });
  for (const f of ['20261201-100000-Plan.md', '20261205-100000-Plan.md', '20261205-100000-Other.md']) fs.writeFileSync(path.join(dir, f), f);
  const c = directives.copies(process.env.DANDORI_DIR, 'p1', { body: `text (Dandori's copy: ${path.join(dir, '20261205-100000-Plan.md')})` });
  assert.deepStrictEqual(c.map(x => [x.id, x.current]), [['file:20261201-100000-Plan.md', false], ['file:20261205-100000-Plan.md', true]]); assert.strictEqual(c[0].at, Date.UTC(2026, 11, 1, 10));
  assert.strictEqual(directives.readCopy(process.env.DANDORI_DIR, 'p1', '20261201-100000-Plan.md'), '20261201-100000-Plan.md');
  assert.throws(() => directives.readCopy(process.env.DANDORI_DIR, 'p1', '../../global.json'), /No such document/);
});

test('activity is filed under the local day, not the UTC one', () => {
  for (const [h, m] of [[0, 5], [23, 55]]) { // one of the two is another day in UTC wherever this runs, except in UTC itself
    const at = new Date(2026, 11, 21, h, m); const a = agents._test.blankAgg('x.jsonl');
    agents._test.ingestRecord(a, { type: 'user', timestamp: at.toISOString(), message: { role: 'user', content: 'Hello there' } });
    assert.deepStrictEqual(Object.keys(a.days), ['2026-12-21']); assert.strictEqual(a.dayBasis, 'local');
  }
});

// ---- efficiency ----
const NOW = new Date(2026, 11, 22, 12).getTime(), FROM = new Date(2026, 11, 16).getTime(), TO = new Date(2026, 11, 23).getTime();
const dayStart = k => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d).getTime(); };
const T = (id, ...h) => ({ id, stage: h[h.length - 1][0], history: h.map(([stage, ago]) => ({ stage, at: NOW - ago * 3600000 })) });
const run = (tasks, o = {}) => { const r = eff.compute({ projects: [{ id: 'p', name: 'P', board: { tasks, events: o.events || [] }, git: o.git || null, lead: o.lead || null }], sessions: o.sessions || [], from: FROM, to: TO, dayStart, allowance: o.allowance, allProjects: o.allProjects ?? true, now: NOW }); return { ...r, by: Object.fromEntries(r.metrics.map(m => [m.id, m])) }; };

test('efficiency: nothing recorded gives no figure, never zero', () => {
  const { by } = run([]);
  for (const id of ['per1kTools', 'perAllowance', 'costPerTask', 'testShare', 'rework', 'idle', 'validationDelay', 'conflicts', 'resources', 'leadOverhead']) { assert.strictEqual(by[id].value, null, id); assert.ok(by[id].detail, id); }
});
test('efficiency: figures from recorded stages, tool calls and costs', () => {
  const S = (sessionId, tools, cost, day = '2026-12-20') => ({ sessionId, projectId: 'p', days: { [day]: { turns: 1, tools } }, cost });
  const r = run([T('T1', ['implemented', 30], ['tested', 20], ['validated', 10]), T('T2', ['implemented', 30], ['in_progress', 20]), T('T3', ['tested', 48])],
    { sessions: [S('lead', 100, 3), S('w1', 400, null), S('old', 900, 50, '2026-11-01')], lead: { lead: 'lead', team: ['w1'] }, git: { branches: 4, conflicted: 1 }, allowance: [{ row: 'a', label: 'Claude', used: 5 }], events: [{ at: NOW - 1000, kind: 'tests', text: 'Tests passed (120s)' }] });
  assert.strictEqual(r.by.per1kTools.value, 2); assert.strictEqual(r.by.perAllowance.value, .2); assert.strictEqual(r.by.costPerTask.value, 3); assert.strictEqual(r.by.costPerTask.basis, 'estimate'); assert.deepStrictEqual(r.by.costPerTask.coverage, [1, 2]);
  assert.ok(Math.abs(r.by.rework.value - 1 / 3) < 1e-9); assert.strictEqual(r.by.validationDelay.value, 10 * 3600000); assert.deepStrictEqual(r.by.validationDelay.pending, { n: 1, median: 48 * 3600000 });
  assert.strictEqual(r.by.conflicts.value, .25); assert.strictEqual(r.by.leadOverhead.value, .25); assert.strictEqual(r.by.testShare.value, null); assert.match(r.by.testShare.detail, /2 min over 1 run/);
  assert.strictEqual(r.trend.length, 8); assert.deepStrictEqual([r.trend[7].validated, r.trend[7].tools], [1, 500]);
});
test('efficiency: allowance is not split per project or added across limits', () => {
  const s = [{ sessionId: 'a', projectId: 'p', days: { '2026-12-20': { turns: 1, tools: 10 } } }], used = { row: 'a', label: 'A', used: 5 };
  assert.strictEqual(run([], { sessions: s, allowance: [used], allProjects: false }).by.perAllowance.value, null);
  assert.strictEqual(run([], { sessions: s, allowance: [used, { ...used, row: 'b' }] }).by.perAllowance.value, null);
});
