// attention counts, validation rules and pipeline figures (lib/attention.js, lib/review.js, public/ops.js)
const test = require('node:test'); const assert = require('node:assert');
const A = require('../lib/attention'), R = require('../lib/review'), O = require('../public/ops.js');
const NOW = Date.UTC(2027, 0, 20), H = 3600000, D = 24 * H;
const task = (id, stage, x = {}) => ({ id, title: 'Task ' + id, description: 'x', stage, estimate: 2, updated: NOW - D, assignee: null, commits: [], history: [{ stage, at: NOW - D }], ...x });
const board = (tasks = [], issues = [], systems = []) => ({ tasks, issues, systems, directives: [], events: [] });
const snap = (conflicts = [], worktrees = [], failed = []) => ({ base: 'main', conflicts, worktrees, overlaps: [], checks: { done: 1, failed } });
const conf = (a, b, f = ['x.js']) => ({ a, b, files: f });
const feed = (o = {}, g = {}) => { const n = A.build({ now: NOW, live: [], projects: [{ meta: { id: 'p', name: 'P' }, metrics: { systems: {} }, board: board(), snap: snap(), ...o }], ...o.ctx }); const r = A.group(n, { names: { p: 'P' }, ...g }); return { n, ...r, c: A.counts(r.items, r.hidden) }; };

test('many conflicting pairs become one item; conflicts with the base stay separate and more severe', () => {
  const l = []; for (let i = 0; i < 159; i++) l.push(conf('b' + i, 'c' + i)); l.push(conf('main', 'x'), conf('main', 'y'));
  const f = feed({ snap: snap(l) }); assert.strictEqual(f.items.length, 2); assert.strictEqual(f.c.notices, 161); assert.strictEqual(f.c.urgent, 1);
  assert.deepStrictEqual(f.items.map(i => [i.level, i.count]), [['high', 2], ['med', 159]]);
});
test('tasks to validate and answers needed are counted apart', () => {
  const live = [{ sessionId: 's', name: 'a', projectId: 'p', state: 'waiting', health: { tips: [] }, permRequests: [] }];
  const f = feed({ board: board([task('T1', 'tested'), task('T2', 'tested'), task('T3', 'implemented')]), ctx: { live } });
  assert.strictEqual(f.c.validations, 2); assert.strictEqual(f.c.answers, 1); assert.strictEqual(f.c.urgent, 1); assert.strictEqual(f.items[0].cat, 'decision');
});
test('acknowledged items stay listed but stop counting; dismissed ones are hidden and can be listed', () => {
  const l = { snap: snap([conf('main', 'x'), conf('main', 'y')]) }; const keys = feed(l).n.map(n => n.key); const all = Object.fromEntries(keys.map(k => [k, 1]));
  let f = feed(l, { acked: all }); assert.strictEqual(f.items.length, 1); assert.strictEqual(f.c.items, 0); assert.strictEqual(f.c.urgent, 0); assert.strictEqual(f.c.acked, 1); assert.strictEqual(f.c.notices, 2);
  f = feed(l, { acked: { [keys[0]]: 1 } }); assert.strictEqual(f.c.urgent, 1); // one record not seen yet: the group still counts
  f = feed(l, { dismissed: all }); assert.strictEqual(f.items.length, 0); assert.strictEqual(f.hidden.length, 2);
});
test('dismissals stored by earlier versions still apply', () => assert.strictEqual(feed({ snap: snap([conf('main', 'x', ['a', 'b'])]) }).n[0].key, 'conflict:p:main:x:a,b'));
test('a group gets a new key only when a new record joins', () => {
  const k = (l, seen) => feed({ snap: snap(l) }, { seen }).items[0].key; const [x, y, z] = ['x', 'y', 'z'].map(b => conf('main', b)); const id = b => `conflict:p:main:${b}:x.js`;
  const seen = { [id('x')]: 5, [id('y')]: 9, [id('z')]: 7 }; assert.strictEqual(k([x, y, z], seen), k([x, y], seen)); assert.notStrictEqual(k([x, y], seen), k([x, z], seen));
});
test('a merge check that could not run is reported as unknown', () => { const f = feed({ snap: snap([], [], [{ a: 'main', b: 'x' }]) }); assert.strictEqual(f.items.length, 1); assert.match(f.items[0].reason, /unknown/); });

test('test state: nothing but a zero exit on the current commit is a pass', () => {
  const w = { head: 'a' }; const s = (r, c = true) => R.testState(r, w, c).state;
  assert.strictEqual(s(null), 'not_run'); assert.strictEqual(s(null, false), 'no_command'); assert.strictEqual(s({ running: true }), 'running'); assert.strictEqual(s({ code: 0, head: 'a' }), 'passed');
  assert.strictEqual(s({ code: 0, head: 'b' }), 'passed_old'); assert.strictEqual(s({ code: 1, head: 'a' }), 'failed'); assert.strictEqual(s({ code: -1 }), 'unavailable');
});
test('validating untested work needs a written reason', () => {
  for (const s of ['todo', 'in_progress', 'implemented']) { assert.ok(R.stageProblem(task('T1', s), 'validated')); assert.ok(R.stageProblem(task('T1', s), 'validated', '  ')); assert.strictEqual(R.stageProblem(task('T1', s), 'validated', 'docs only'), null); }
  assert.strictEqual(R.stageProblem(task('T1', 'tested'), 'validated'), null); assert.strictEqual(R.stageProblem(task('T1', 'todo'), 'implemented'), null);
});
test('risk names its reasons and is never low without a passing run', () => {
  const base = { meta: { id: 'p', testCommand: 'x' }, metrics: { systems: {} }, live: [], board: board() }; const t = task('T1', 'tested', { branch: 'f' }); const sn = snap([], [{ path: '/w', branch: 'f', head: 'a' }]);
  const s = (commits, run) => R.summary({ ...base, task: t, snap: sn, commits, tests: run ? { '/w': run } : {} });
  assert.strictEqual(s([]).risk, 'high'); assert.strictEqual(s([{ hash: 'a' }]).risk, 'medium'); assert.strictEqual(s([{ hash: 'a' }], { code: 0, head: 'a' }).risk, 'low'); assert.strictEqual(s([{ hash: 'a' }], { code: 1, head: 'a' }).risk, 'high');
});

const h = (...l) => l.map(([stage, at]) => ({ stage, at }));
test('time to validated only exists for validated tasks; open stays are kept apart', () => {
  const a = { stage: 'tested', history: h(['todo', 0], ['in_progress', 10], ['implemented', 30], ['tested', 40]) }; let s = O.stageStats([a], 100);
  assert.deepStrictEqual(s.cycle, []); assert.deepStrictEqual(s.running, [90]); assert.deepStrictEqual(s.done.in_progress, [20]); assert.deepStrictEqual(s.done.tested, []); assert.deepStrictEqual(s.open.tested, [60]); assert.deepStrictEqual(s.reached, [1, 1, 1, 1, 0]);
  s = O.stageStats([{ stage: 'validated', history: h(['in_progress', 10], ['tested', 40], ['validated', 70]) }], 100); assert.deepStrictEqual(s.cycle, [60]);
});
test('ready needs commits, no conflict, nothing uncommitted and a pass on the current commit', () => {
  const w = { path: '/w', branch: 'f', head: 'a', ahead: 1, behind: 3, dirty: [] }; const st = (x = {}, run = { code: 0, head: 'a' }, c = [], cmd = 'x') => O.branchState({ ...w, ...x }, { git: snap(c), tests: run ? { '/w': run } : {} }, { testCommand: cmd });
  assert.strictEqual(st().ready, true); assert.strictEqual(st({ ahead: 0 }).ready, false); assert.strictEqual(st({ ahead: 0 }).empty, true); assert.strictEqual(st({}, null).ready, false); assert.strictEqual(st({}, null, [], '').blockers[0].text, 'no test command');
  assert.strictEqual(st({}, { code: 0, head: 'old' }).ready, false); assert.strictEqual(st({ dirty: [{}] }).ready, false); assert.strictEqual(st({}, undefined, [conf('main', 'f')]).ready, false); assert.strictEqual(st({ relUnknown: true, ahead: 0 }).empty, false); assert.strictEqual(st({ statusUnknown: true }).ready, false);
});
test('issue progress follows its linked task', () => {
  const b = board([task('T1', 'in_progress', { assignee: 's' }), task('T2', 'tested')]); const s = (x, ag = []) => O.issueState({ status: 'open', ...x }, b, ag)[0];
  assert.strictEqual(s({}), 'open'); assert.strictEqual(s({ taskId: 'T1' }), 'stalled'); assert.strictEqual(s({ taskId: 'T1' }, [{ sessionId: 's' }]), 'progress'); assert.strictEqual(s({ taskId: 'T2' }), 'verify'); assert.strictEqual(s({ status: 'fixed' }), 'fixed');
});

test('git: a failed answer is asked for again, a good one is kept', async () => {
  const g = require('../lib/git.js'); let n = 0; const fail = () => { n++; return null; }; const ok = v => v !== null;
  await g.remember('t:a', null, fail, ok); await g.remember('t:a', null, fail, ok); assert.equal(n, 1); // not on every refresh
  g.memo.get('t:a').at -= 3 * 60000; assert.equal(await g.remember('t:a', null, () => [], ok).then(v => v.length), 0); // later it is
  g.memo.get('t:a').at -= 3 * 60000; await g.remember('t:a', null, fail, ok); assert.equal(n, 1); // and the good answer stays
});
test('git: too slow is reported as slow, not as a missing repository', async () => {
  const g = require('../lib/git.js');
  await assert.rejects(g.git(process.cwd(), ['log', '--all', '-p'], { timeout: 1 }), e => e.timedOut && /did not answer/.test(e.message));
  assert.equal(await g.repoInfo(require('os').tmpdir()), null);
});

test('a stuck agent keeps one key while its minutes count up, so acknowledging it lasts', () => {
  const A = require('../lib/attention.js'); const at = new Date(Date.now() - 40 * 60000).toISOString();
  const key = (min, when = at) => A.build({ now: Date.now(), live: [{ sessionId: 's1', name: 'A', state: 'working', projectId: 'p', lastTool: { at: when }, health: { tips: [{ level: 'med', text: 'Stuck on one step for ' + min + ' min.' }] } }], isAssistant: () => false, runs: [], labels: {}, projects: [], budgetRows: [], usage: null, setup: null }).find(n => n.key.startsWith('stuck:'));
  assert.equal(key(40).key, key(41).key); assert.equal(key(40).at, Date.parse(at));
  assert.notEqual(key(40).key, key(12, new Date().toISOString()).key); // stuck again on another step is new
});
