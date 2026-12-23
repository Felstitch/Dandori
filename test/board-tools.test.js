// Board tools agents call (lib/board-tools.js)
const test = require('node:test'); const assert = require('node:assert');
const fs = require('fs'); const path = require('path'); const os = require('os');
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'dandori-bt-')); process.env.DANDORI_DIR = DIR;
const store = require('../lib/store'); const { boardTool, taskBrief } = require('../lib/board-tools');
test.after(() => fs.rmSync(DIR, { recursive: true, force: true }));
const live = new Set(['busy-agent']); const ctx = { isLive: sid => live.has(sid), gitSnap: () => undefined };
const meta = store.addProject({ name: 'Tools' }); const pid = meta.id;
const call = (tool, args, me = 'me') => boardTool(tool, args, { pid, me, by: me }, ctx);

test('claim_task takes a free task and refuses one a running agent holds', () => {
  const d = store.createItem(pid, 'directive', { title: 'Dir', body: 'Do it well' }, 't');
  const s = store.createItem(pid, 'system', { name: 'Sys', directiveId: d.id }, 't');
  const t1 = store.createItem(pid, 'task', { title: 'One', systemId: s.id }, 't'); const t2 = store.createItem(pid, 'task', { title: 'Two', assignee: 'busy-agent' }, 't');
  assert.strictEqual(call('claim_task', { id: t1.id }).stage, 'in_progress'); assert.strictEqual(store.global.sessionNotes.me.taskId, t1.id);
  assert.match(call('claim_task', { id: t2.id }).error, /already assigned/);
  live.delete('busy-agent'); assert.strictEqual(call('claim_task', { id: t2.id }).assignee, 'me', 'a stopped agent\'s task can be taken'); live.add('busy-agent');
  const brief = taskBrief(pid, t1.id); assert.match(brief, /^# Task T\d+: One/); assert.match(brief, /## System: Sys/); assert.match(brief, /## Directive: Dir\nDo it well/);
});
test('update_task never validates; notes and commits are appended', () => {
  const t = store.createItem(pid, 'task', { title: 'Three' }, 't');
  assert.match(call('update_task', { id: t.id, stage: 'validated' }).error, /Only the user/);
  const r = call('update_task', { id: t.id, stage: 'implemented', note: 'done', commits: ['abc123'] });
  assert.strictEqual(r.stage, 'implemented'); assert.match(r.notes, /\] done$/); assert.deepStrictEqual(r.commits, ['abc123']);
});
test('claim_files: a file a running agent claimed is reported, others are taken; release frees only mine', () => {
  assert.strictEqual(call('claim_files', { files: ['a\\b.js'] }, 'busy-agent'), 'All files claimed.');
  const r = call('claim_files', { files: ['a/b.js', 'c.js'] });
  assert.strictEqual(r.claimed, 1); assert.match(r.alreadyClaimed[0], /^a\/b\.js \(claimed by busy-agent/);
  call('release_files', {}); const claims = store.global.fileClaims[pid];
  assert.deepStrictEqual(Object.keys(claims), ['a/b.js']); assert.strictEqual(claims['a/b.js'].by, 'busy-agent');
});
test('overview, log and unknown tools', () => {
  const o = call('overview', {}); assert.strictEqual(o.project, 'Tools'); assert.strictEqual(o.mergeConflicts, 'unknown');
  assert.match(call('log', { text: ' ' }).error, /some text/); assert.strictEqual(call('log', { text: 'milestone' }), 'Logged.');
  assert.strictEqual(store.getProject(pid).events.slice(-1)[0].kind, 'agent.log');
  assert.strictEqual(call('no_such_tool', {}), undefined);
});
