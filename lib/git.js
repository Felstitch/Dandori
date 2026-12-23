// Read-only git inspection (plus `worktree add` when launching agents).
const { execFile } = require('child_process');
const fs = require('fs'); const path = require('path');

function git(cwd, args, { allowFail = false, timeout = 20000 } = {}) {
  // safe.directory is passed per command only (never written to your git config),
  // so repos on drives that don't record ownership (e.g. exFAT/FAT) can still be read.
  const full = ['-c', 'safe.directory=' + cwd.replace(/\\/g, '/'), '-c', 'core.quotepath=off', ...args];
  return new Promise((resolve, reject) => {
    execFile('git', full, { cwd, timeout, maxBuffer: 32 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
      if (err && !allowFail) return reject(Object.assign(new Error(err.killed ? `git did not answer within ${Math.round(timeout / 1000)} s. The PC may be busy; Dandori will try again.` : (stderr || err.message).trim()), { timedOut: !!err.killed }));
      resolve({ code: err ? (err.code ?? 1) : 0, out: stdout, err: stderr });
    });
  });
}

async function repoInfo(dir) {
  try {
    const top = (await git(dir, ['rev-parse', '--show-toplevel'])).out.trim();
    const common = (await git(dir, ['rev-parse', '--path-format=absolute', '--git-common-dir'])).out.trim();
    const mainRoot = path.dirname(common);
    return { top: path.resolve(top), mainRoot: path.resolve(mainRoot) };
  } catch (e) { if (e.timedOut) throw e; return null; } // slow is not the same as "not a repository"
}

async function baseBranch(root, configured) {
  if (configured) return configured;
  for (const b of ['main', 'master', 'trunk', 'develop']) {
    const r = await git(root, ['rev-parse', '--verify', '--quiet', 'refs/heads/' + b], { allowFail: true });
    if (r.code === 0) return b;
  }
  return (await git(root, ['rev-parse', '--abbrev-ref', 'HEAD'])).out.trim();
}

async function worktrees(root) {
  const out = (await git(root, ['worktree', 'list', '--porcelain'])).out;
  const list = []; let cur = null;
  for (const line of out.split(/\r?\n/)) {
    if (line.startsWith('worktree ')) { cur = { path: path.resolve(line.slice(9)) }; list.push(cur); }
    else if (!cur) continue;
    else if (line.startsWith('HEAD ')) cur.head = line.slice(5);
    else if (line.startsWith('branch ')) cur.branch = line.slice(7).replace('refs/heads/', '');
    else if (line === 'detached') cur.detached = true;
    else if (line.startsWith('prunable')) cur.prunable = true;
    else if (line === 'locked' || line.startsWith('locked ')) cur.locked = true;
  }
  return list;
}

async function worktreeDetail(wt, base) {
  if (wt.prunable) return { ...wt, dirty: [], changed: [], ahead: 0, behind: 0 };
  const [status, counts, diff, last] = await Promise.all([
    git(wt.path, ['status', '--porcelain=v1', '-uall'], { allowFail: true }),
    wt.branch && wt.branch !== base ? git(wt.path, ['rev-list', '--left-right', '--count', `${base}...HEAD`], { allowFail: true }) : null,
    wt.branch && wt.branch !== base ? git(wt.path, ['diff', '--name-only', `${base}...HEAD`], { allowFail: true }) : null,
    git(wt.path, ['log', '-1', '--format=%h%x1f%s%x1f%aI'], { allowFail: true }),
  ]);
  const dirty = status.out.split(/\r?\n/).filter(Boolean).map(l => ({ code: l.slice(0, 2).trim(), file: l.slice(3).replace(/^.* -> /, '') }));
  let ahead = 0, behind = 0;
  if (counts && counts.code === 0) [behind, ahead] = counts.out.trim().split(/\s+/).map(Number);
  const changed = diff && diff.code === 0 ? diff.out.split(/\r?\n/).filter(Boolean) : [];
  const [lh, ls, la] = (last.out.trim() || '').split('\x1f');
  return { ...wt, dirty, changed, ahead, behind, lastCommit: lh ? { hash: lh, subject: ls, at: la } : null };
}

// Real merge conflicts via `git merge-tree --write-tree` (git >= 2.38), no working tree touched.
async function mergeConflicts(root, a, b) {
  const r = await git(root, ['merge-tree', '--write-tree', '--name-only', '--no-messages', a, b], { allowFail: true });
  if (r.code === 0) return [];
  if (r.code !== 1) return null; // error / unsupported
  const lines = r.out.split(/\r?\n/).filter(Boolean);
  return lines.slice(1); // first line is the tree id
}

const COMMIT_FMT = ['%H', '%h', '%an', '%aI', '%s', '%D'].join('%x1f');
async function commits(root, { days = 120, max = 600 } = {}) {
  const r = await git(root, ['log', '--all', `--since=${days}.days`, `-n${max}`, '--date-order', '--format=' + COMMIT_FMT], { allowFail: true });
  return r.out.split(/\r?\n/).filter(Boolean).map(l => {
    const [hash, short, author, at, subject, refs] = l.split('\x1f');
    return { hash, short, author, at, subject, refs, tasks: [...new Set((subject.match(/\bT\d+\b/g) || []))] };
  });
}

async function addWorktree(root, name, base) {
  const safe = name.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'agent';
  let branch = 'dandori/' + safe, dir = path.join(root, '.claude', 'worktrees', safe), n = 2;
  const exists = async b => (await git(root, ['rev-parse', '--verify', '--quiet', 'refs/heads/' + b], { allowFail: true })).code === 0;
  while (await exists(branch) || require('fs').existsSync(dir)) { branch = `dandori/${safe}-${n}`; dir = path.join(root, '.claude', 'worktrees', `${safe}-${n}`); n++; }
  await git(root, ['worktree', 'add', '-b', branch, dir, base]);
  return { path: dir, branch };
}

// ---------- per-project snapshot with caching ----------
const snapCache = new Map();
// ---------- snapshot, with memoised work ----------
// Starting a process is costly on Windows and blocks the server while it starts, so a refresh only runs what can
// have changed: the worktree list (it reports each worktree's commit), the base branch's commit and one status per
// worktree. Ahead/behind counts, changed files, last commit, merge-conflict checks and the log are cached by the
// commits involved, and recomputed only when a branch moves. Repo details and the base branch are re-read every
// 5 minutes.
const memo = new Map(); // key -> { at, value }
const RETRY = 2 * 60000; // an answer git failed to give is asked for again after this, not kept until the branch moves
async function remember(key, maxAge, fn, good = () => true) {
  const m = memo.get(key); if (m && Date.now() - m.at < Math.min(maxAge ?? Infinity, m.good ? Infinity : RETRY)) return m.value;
  const value = await fn(); memo.set(key, { at: Date.now(), value, good: !!good(value) });
  if (memo.size > 4000) for (const k of [...memo.keys()].slice(0, 1000)) memo.delete(k); // keep it bounded
  return value;
}
async function worktreeDetailCached(wt, base, baseSha) {
  if (wt.prunable) return { ...wt, dirty: [], changed: [], ahead: 0, behind: 0 };
  const status = await git(wt.path, ['status', '--porcelain=v1', '-uall'], { allowFail: true });
  const dirty = status.out.split(/\r?\n/).filter(Boolean).map(l => ({ code: l.slice(0, 2).trim(), file: l.slice(3).replace(/^.* -> /, '') }));
  const off = wt.branch && wt.branch !== base;
  const [rel, last] = await Promise.all([
    off ? remember(`rel|${wt.path}|${baseSha}|${wt.head}`, null, async () => {
      const [counts, diff] = await Promise.all([git(wt.path, ['rev-list', '--left-right', '--count', `${base}...HEAD`], { allowFail: true }), git(wt.path, ['diff', '--name-only', `${base}...HEAD`], { allowFail: true })]);
      let ahead = 0, behind = 0; if (counts.code === 0) [behind, ahead] = counts.out.trim().split(/\s+/).map(Number);
      return { ahead, behind, unknown: counts.code !== 0, changed: diff.code === 0 ? diff.out.split(/\r?\n/).filter(Boolean) : [] };
    }, v => !v.unknown) : { ahead: 0, behind: 0, changed: [] },
    remember(`last|${wt.path}|${wt.head}`, null, async () => {
      const r = await git(wt.path, ['log', '-1', '--format=%h%x1f%s%x1f%aI'], { allowFail: true });
      const [hash, subject, at] = (r.out.trim() || '').split('\x1f'); return hash ? { hash, subject, at } : null;
    }, Boolean),
  ]);
  // unknown: git could not answer, so 0 ahead or 0 uncommitted must not be read as "nothing there"
  return { ...wt, dirty, changed: rel.changed, ahead: rel.ahead, behind: rel.behind, lastCommit: last, relUnknown: !!rel.unknown, statusUnknown: status.code !== 0 };
}
async function snapshot(project, { force = false } = {}) {
  if (!project.root) return { error: 'No repository folder set for this project.' };
  const c = snapCache.get(project.id);
  if (!force && c && Date.now() - c.at < 15000) return c.data;
  if (c && c.pending) return c.pending;
  const pending = (async () => {
    try {
      const fresh = force ? 0 : 5 * 60000;
      const info = await remember('info|' + project.root, fresh, () => repoInfo(project.root));
      if (!info) return { error: `${project.root} is not a git repository.` };
      const root = info.mainRoot;
      const base = await remember(`base|${root}|${project.baseBranch || ''}`, fresh, () => baseBranch(root, project.baseBranch));
      const wts = await worktrees(root);
      const onBase = wts.find(w => w.branch === base);
      const baseSha = onBase && onBase.head ? onBase.head : (await git(root, ['rev-parse', '--verify', '--quiet', base], { allowFail: true })).out.trim();
      const details = await Promise.all(wts.map(w => worktreeDetailCached(w, base, baseSha)));
      const shaOf = b => b === base ? baseSha : (details.find(d => d.branch === b) || {}).head || b;
      // conflicts: every non-base branch against base, and branch pairs among active branches (cached by commits)
      const branches = details.filter(d => d.branch && d.branch !== base && !d.prunable);
      const conflict = (a, b) => remember(`mt|${root}|${shaOf(a)}|${shaOf(b)}`, null, () => mergeConflicts(root, a, b), v => v !== null);
      const conflicts = []; const checks = { done: 0, failed: [] }; // failed: git could not say whether the pair merges
      const note = (a, b, files) => { if (files === null) checks.failed.push({ a, b }); else checks.done++; };
      for (const d of branches) {
        const files = await conflict(base, d.branch); note(base, d.branch, files);
        if (files && files.length) conflicts.push({ type: 'merge', a: base, b: d.branch, files });
      }
      for (let i = 0; i < branches.length; i++) for (let j = i + 1; j < branches.length; j++) {
        const A = branches[i], B = branches[j];
        if (!A.ahead || !B.ahead) continue;
        const files = await conflict(A.branch, B.branch); note(A.branch, B.branch, files);
        if (files && files.length) conflicts.push({ type: 'merge', a: A.branch, b: B.branch, files });
      }
      // overlap radar: same file touched (committed or uncommitted) in more than one worktree
      const touch = new Map();
      for (const d of details) {
        const files = new Set([...(d.changed || []), ...d.dirty.map(x => x.file)]);
        for (const f of files) { if (!touch.has(f)) touch.set(f, []); touch.get(f).push(d.branch || path.basename(d.path)); }
      }
      const overlaps = [...touch.entries()].filter(([, ws]) => ws.length > 1).map(([file, ws]) => ({ file, worktrees: ws }));
      // the log covers all branches: re-read when any worktree's commit or the base moves, or every 5 minutes
      const log = await remember(`log|${root}|${baseSha}|${details.map(d => d.head).join(',')}`, fresh, () => commits(root));
      return { root, base, worktrees: details, conflicts, checks, overlaps, commits: log, at: Date.now() };
    } catch (e) { return { error: e.message }; }
  })();
  snapCache.set(project.id, { at: c ? c.at : 0, data: c && c.data, pending });
  const data = await pending;
  snapCache.set(project.id, { at: Date.now(), data });
  return data;
}

// One commit, or a branch against the base, as text (read only). Refs are checked by the caller.
const DIFF_MAX = 400000;
async function show(root, range, { patch = true } = {}) {
  const cmd = range.includes('...') ? ['diff'] : ['show', '--format=', '--first-parent'];
  const files = (await git(root, [...cmd, '--numstat', '--no-renames', range, '--'])).out.split(/\r?\n/).filter(Boolean).map(l => { const [add, del, ...f] = l.split('\t'); return { file: f.join('\t'), add: add === '-' ? null : Number(add), del: del === '-' ? null : Number(del) }; });
  if (!patch) return { files };
  const out = (await git(root, [...cmd, '--patch', '--no-color', '--no-ext-diff', '--no-renames', range, '--'])).out;
  return { files, patch: out.slice(0, DIFF_MAX), truncated: out.length > DIFF_MAX };
}

// A folder as a project root: what is wrong with it, told apart (missing, not readable, a file, not a git repo), and
// the base branch Dandori would use. status ok and notgit can be saved; the rest cannot.
async function checkFolder(root, configured) {
  const dir = String(root || '').trim(); const want = String(configured || '').trim();
  if (!dir) return { status: 'none', message: 'No folder: worktrees, commits and conflicts are not tracked.' };
  if (!path.isAbsolute(dir)) return { status: 'relative', message: 'Enter the full path, starting with the drive or root.' };
  try { if (!fs.statSync(dir).isDirectory()) return { status: 'file', message: 'This is a file, not a folder.' }; fs.readdirSync(dir); }
  catch (e) {
    if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return { status: 'missing', message: 'This folder does not exist. Check the path, and that its drive is connected.' };
    return { status: 'denied', message: `This folder exists but can't be read (${e.code || e.message}). Check its permissions.` };
  }
  const info = await repoInfo(dir);
  if (!info) return { status: 'notgit', message: 'The folder exists but is not a git repository, so worktrees, commits and conflicts are not tracked.' };
  const auto = await baseBranch(info.mainRoot, '').catch(() => null);
  if (want) {
    const r = want.startsWith('-') ? { code: 1 } : await git(info.mainRoot, ['rev-parse', '--verify', '--quiet', want + '^{commit}'], { allowFail: true });
    if (r.code !== 0) return { status: 'nobranch', auto, message: `There is no branch called "${want}" in this repository.${auto ? ` Leave it blank to use ${auto}.` : ''}` };
  }
  return { status: 'ok', auto, base: want || auto, message: want ? `Git repository. Base branch: ${want} (set here).` : `Git repository. Base branch: ${auto || 'unknown'} (detected).` };
}
module.exports = { checkFolder, memo, show, remember, git, repoInfo, worktrees, snapshot, addWorktree, commits, baseBranch };
