// lib/agents.js (T67): transcript lookup without rescanning every folder, session registry files of ended processes,
// and agents in worktrees outside their repository (the short worktree folder) still belong to their project.
// Uses a throwaway data folder and Claude folder; never ~/.dandori or ~/.claude.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const os = require('os'); const path = require('path');
const { execFileSync, spawn } = require('child_process');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'dandori-agents-test-'));
process.env.DANDORI_DIR = path.join(TMP, 'data'); process.env.CLAUDE_CONFIG_DIR = path.join(TMP, 'claude');
process.env.DANDORI_WORKTREES = path.join(TMP, 'wt');
fs.mkdirSync(path.join(TMP, 'claude', 'projects', 'proj'), { recursive: true }); fs.mkdirSync(path.join(TMP, 'claude', 'sessions'), { recursive: true });
const store = require('../lib/store'); const agents = require('../lib/agents'); const gitlib = require('../lib/git');
test.after(() => { gitlib.stopWatching(); try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {} });

const line = o => JSON.stringify(o) + '\n';
function transcript(sid, cwd) {
  const f = path.join(TMP, 'claude', 'projects', 'proj', sid + '.jsonl');
  fs.writeFileSync(f, line({ type: 'user', cwd, timestamp: new Date().toISOString(), message: { role: 'user', content: 'Do the thing' } }));
  return f;
}

test('a transcript is found by session id; a missing one is not looked for again on every call', () => {
  const f = transcript('s-known', TMP);
  assert.strictEqual(agents.findTranscript('s-known'), f);
  // the index knows it now: found without listing the folders
  let listed = 0; const orig = fs.readdirSync; fs.readdirSync = function () { listed++; return orig.apply(this, arguments); };
  try {
    agents.updateIndexFor(f);
    assert.strictEqual(agents.findTranscript('s-known'), f); assert.strictEqual(listed, 0);
    assert.strictEqual(agents.findTranscript('s-new'), null); const after = listed;
    assert.ok(after <= 2, 'one listing (shared with the lookup just before) serves the miss');
    for (let i = 0; i < 20; i++) assert.strictEqual(agents.findTranscript('s-new'), null);
    assert.strictEqual(listed, after, 'a miss is remembered for a few seconds');
  } finally { fs.readdirSync = orig; }
});

test('a transcript that appears after a miss is found once the miss expires', async () => {
  assert.strictEqual(agents.findTranscript('s-late'), null);
  const f = transcript('s-late', TMP);
  await new Promise(r => setTimeout(r, 3100));
  assert.strictEqual(agents.findTranscript('s-late'), f);
});

test('registry files of ended processes are not read; live ones are', async () => {
  const kid = spawn(process.execPath, ['-e', 'setTimeout(()=>{},20000)'], { stdio: 'ignore', windowsHide: true });
  try {
    const dead = spawn(process.execPath, ['-e', '0'], { stdio: 'ignore', windowsHide: true }); const deadPid = dead.pid;
    await new Promise(r => dead.on('exit', r));
    const S = path.join(TMP, 'claude', 'sessions');
    fs.writeFileSync(path.join(S, kid.pid + '.json'), JSON.stringify({ pid: kid.pid, sessionId: 's-live', cwd: TMP, name: 'Live', status: 'idle' }));
    fs.writeFileSync(path.join(S, deadPid + '.json'), JSON.stringify({ pid: deadPid, sessionId: 's-dead', cwd: TMP, name: 'Dead', status: 'idle' }));
    const read = []; const orig = fs.readFileSync; fs.readFileSync = function (p) { read.push(String(p)); return orig.apply(this, arguments); };
    let live; try { live = agents.liveAgents([]); } finally { fs.readFileSync = orig; }
    assert.deepStrictEqual(live.map(a => a.sessionId), ['s-live']);
    assert.ok(!read.some(p => p.endsWith(deadPid + '.json')), 'the ended process\'s file was not read');
  } finally { kid.kill(); }
});

test('an agent in a worktree outside its repository belongs to that repository\'s project and shows its worktree name', async () => {
  const root = path.join(TMP, 'a-rather-long-folder-name-for-a-repository', 'that-sits-deep-inside-other-folders', 'proj');
  fs.mkdirSync(path.join(root, 'app'), { recursive: true });
  const run = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { cwd: root, windowsHide: true, stdio: 'pipe' });
  run('init', '-q', '-b', 'main'); fs.writeFileSync(path.join(root, 'app', 'x.txt'), 'x'); run('add', '.'); run('commit', '-q', '-m', 'x');
  const wt = await gitlib.addWorktree(root, 'T9 Fix', 'main');
  assert.ok(!wt.path.startsWith(root), 'short folder');
  store.global.projects.push({ id: 'pw', name: 'W', root }, { id: 'papp', name: 'App', root: path.join(root, 'app') });
  try {
    assert.strictEqual(agents.projectFor('s-wt1', wt.path), 'pw');
    assert.strictEqual(agents.projectFor('s-wt2', path.join(wt.path, 'app')), 'papp', 'a project in a subfolder: the same subfolder of the worktree');
    assert.strictEqual(agents.projectFor('s-wt3', path.join(TMP, 'elsewhere')), null);
    const inRepo = path.join(root, '.claude', 'worktrees', 'old'); // existing worktrees inside the repository keep working
    assert.strictEqual(agents.projectFor('s-wt4', inRepo), 'pw'); assert.strictEqual(gitlib.worktreeName(inRepo), 'old');
    assert.strictEqual(gitlib.worktreeName(wt.path), 't9-fix');
  } finally { store.global.projects.splice(-2); }
});
