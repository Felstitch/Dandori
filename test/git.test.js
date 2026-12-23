// lib/git.js (T67): snapshots re-run git only for what changed, reads never take git's optional locks, and new
// worktrees go to a short folder when the repository's path is long. Uses throwaway repositories in the temp folder.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const os = require('os'); const path = require('path');
const { execFileSync } = require('child_process');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'dandori-git-test-'));
process.env.DANDORI_DIR = path.join(TMP, 'data'); // never the user's data folder
process.env.DANDORI_WORKTREES = path.join(TMP, 'wt');
const G = require('../lib/git');
const run = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...a], { cwd, encoding: 'utf8', windowsHide: true });
function repo(dir) {
  fs.mkdirSync(dir, { recursive: true });
  run(dir, 'init', '-q', '-b', 'main'); fs.writeFileSync(path.join(dir, 'a.txt'), 'one\n'); run(dir, 'add', '.'); run(dir, 'commit', '-q', '-m', 'first');
  return dir;
}
const wait = ms => new Promise(r => setTimeout(r, ms));
async function snap(p) { G._test.expire(p.id); const before = G.stats.calls; const s = await G.snapshot(p); return { s, calls: G.stats.calls - before }; }
test.after(() => { G.stopWatching(); try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {} });

test('a snapshot with nothing changed starts no git process; edits, new worktrees and commits are picked up', { skip: !G._test.WATCH_OK && 'folder watching is not used on this platform' }, async () => {
  const root = repo(path.join(TMP, 'r1')); const p = { id: 'p1', root };
  let { s } = await snap(p); assert.ifError(s.error); assert.strictEqual(s.worktrees.length, 1); assert.deepStrictEqual(s.worktrees[0].dirty, []);
  await wait(300);
  let r = await snap(p); assert.strictEqual(r.calls, 0, 'unchanged: no git'); assert.strictEqual(r.s.worktrees.length, 1);
  fs.writeFileSync(path.join(root, 'b.txt'), 'new\n'); await wait(400);
  r = await snap(p); assert.ok(r.calls > 0); assert.deepStrictEqual(r.s.worktrees[0].dirty.map(d => d.file), ['b.txt']);
  // a worktree added by hand (as an agent or the user would) shows up, and so do its edits and commits
  const wt = await G.addWorktree(root, 'feature', 'main'); await wait(400);
  r = await snap(p); assert.strictEqual(r.s.worktrees.length, 2);
  fs.writeFileSync(path.join(wt.path, 'c.txt'), 'c\n'); await wait(400);
  r = await snap(p); const w2 = r.s.worktrees.find(w => w.branch === wt.branch); assert.deepStrictEqual(w2.dirty.map(d => d.file), ['c.txt']);
  run(wt.path, 'add', '.'); run(wt.path, 'commit', '-q', '-m', 'c'); await wait(400);
  r = await snap(p); const w3 = r.s.worktrees.find(w => w.branch === wt.branch); assert.strictEqual(w3.ahead, 1); assert.deepStrictEqual(w3.dirty, []);
  assert.deepStrictEqual(r.s.worktrees.find(w => w.branch === 'main').dirty.map(d => d.file), ['b.txt'], 'the main folder keeps its own status');
  await wait(300); r = await snap(p); assert.strictEqual(r.calls, 0, 'quiet again');
  // forced: everything is read again
  const before = G.stats.calls; await G.snapshot(p, { force: true }); assert.ok(G.stats.calls - before >= 3);
});

test('reads do not rewrite the index (no optional locks), so agents\' own git commands are never locked out', async () => {
  const root = repo(path.join(TMP, 'r2')); const idx = path.join(root, '.git', 'index');
  // make the index's cached file times stale: a plain `git status` would refresh and rewrite it
  const old = new Date(Date.now() + 5000); fs.utimesSync(path.join(root, 'a.txt'), old, old);
  const before = fs.statSync(idx).mtimeMs; await wait(50);
  await G.snapshot({ id: 'p2', root }, { force: true });
  assert.strictEqual(fs.statSync(idx).mtimeMs, before);
  assert.ok(!fs.existsSync(idx + '.lock'));
});

test('new worktrees of a repository with a long path go to the short folder; others stay in the repository', async () => {
  const short = repo(path.join(TMP, 's'));
  const a = await G.addWorktree(short, 'Fix the thing', 'main');
  const fits = path.join(short, '.claude', 'worktrees', 'x'.repeat(43)).length <= G.LONG_WORKTREE; // the temp folder itself may be long
  assert.strictEqual(a.path, fits ? path.join(short, '.claude', 'worktrees', 'fix-the-thing') : path.join(TMP, 'wt', G._test.repoTag(short), 'fix-the-thing'));
  assert.strictEqual(a.branch, 'dandori/fix-the-thing');
  assert.strictEqual(G.worktreeParent('C:\\code\\app'), path.join('C:\\code\\app', '.claude', 'worktrees'), 'a short repository path keeps worktrees inside it');
  const longRoot = repo(path.join(TMP, 'a-rather-long-folder-name-for-a-repository', 'that-sits-deep-inside-other-folders', 'proj'));
  assert.ok(path.join(longRoot, '.claude', 'worktrees', 'x'.repeat(43)).length > G.LONG_WORKTREE);
  const b = await G.addWorktree(longRoot, 'Fix the thing', 'main');
  assert.ok(b.path.startsWith(path.join(TMP, 'wt') + path.sep), b.path);
  assert.strictEqual(path.basename(b.path), 'fix-the-thing');
  assert.ok(b.path.length < path.join(longRoot, '.claude', 'worktrees', 'fix-the-thing').length);
  // a second one with the same name gets the next free name and branch
  const c = await G.addWorktree(longRoot, 'Fix the thing', 'main');
  assert.strictEqual(path.basename(c.path), 'fix-the-thing-2'); assert.strictEqual(c.branch, 'dandori/fix-the-thing-2');
  // the repository still lists them, and they are recognised as its worktrees
  const s = await G.snapshot({ id: 'p3', root: longRoot }, { force: true });
  assert.deepStrictEqual(s.worktrees.map(w => w.branch).sort(), ['dandori/fix-the-thing', 'dandori/fix-the-thing-2', 'main']);
  assert.strictEqual(G.worktreeName(b.path), 'fix-the-thing'); assert.strictEqual(G.worktreeName(a.path), 'fix-the-thing');
  assert.strictEqual(G.worktreeName(longRoot), null);
  const norm = x => path.resolve(x).toLowerCase();
  assert.strictEqual(norm(G.worktreeOwner(path.join(b.path))), norm(longRoot));
  fs.mkdirSync(path.join(b.path, 'sub')); assert.strictEqual(norm(G.worktreeOwner(path.join(b.path, 'sub'))), norm(longRoot));
  assert.strictEqual(G.worktreeOwner(longRoot), null, 'the main folder is not a linked worktree');
  // repositories with the same folder name do not share a short folder
  assert.notStrictEqual(G._test.repoTag(longRoot), G._test.repoTag(path.join(TMP, 'other', 'proj')));
});

test('a watched worktree that is deleted closes its watcher instead of spinning', { skip: !G._test.WATCH_OK && 'folder watching is not used on this platform' }, async () => {
  const root = repo(path.join(TMP, 'r4')); const p = { id: 'p4', root };
  const ext = path.join(TMP, 'outside-wt'); run(root, 'worktree', 'add', '-q', '-b', 'ext', ext, 'main');
  await snap(p); const t = [...G._test.trackers.values()].find(x => x.tk.startsWith('p4|'));
  assert.strictEqual(t.watchers.size, 2);
  fs.rmSync(ext, { recursive: true, force: true }); await wait(500);
  const cpu0 = process.cpuUsage(); await wait(500); const used = process.cpuUsage(cpu0); assert.ok((used.user + used.system) / 1000 < 300, 'not spinning');
  const r = await snap(p); assert.ok(r.calls > 0, 'rechecked after the folder went away');
  assert.ok(r.s.worktrees.find(w => w.branch === 'ext').prunable);
});
