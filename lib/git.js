// Read-only git inspection (plus `worktree add` when launching agents).
const { execFile } = require('child_process');
const path = require('path');

function git(cwd, args, { allowFail = false, timeout = 20000 } = {}) {
  // safe.directory is passed per command only (never written to your git config),
  // so repos on drives that don't record ownership (e.g. exFAT/FAT) can still be read.
  const full = ['-c', 'safe.directory=' + cwd.replace(/\\/g, '/'), '-c', 'core.quotepath=off', ...args];
  return new Promise((resolve, reject) => {
    execFile('git', full, { cwd, timeout, maxBuffer: 32 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
      if (err && !allowFail) return reject(new Error((stderr || err.message).trim()));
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
  } catch { return null; }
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
async function snapshot(project, { force = false } = {}) {
  if (!project.root) return { error: 'No repository folder set for this project.' };
  const c = snapCache.get(project.id);
  if (!force && c && Date.now() - c.at < 15000) return c.data;
  if (c && c.pending) return c.pending;
  const pending = (async () => {
    try {
      const info = await repoInfo(project.root);
      if (!info) return { error: `${project.root} is not a git repository.` };
      const root = info.mainRoot;
      const base = await baseBranch(root, project.baseBranch);
      const wts = await worktrees(root);
      const details = await Promise.all(wts.map(w => worktreeDetail(w, base)));
      // conflicts: every non-base branch against base, and branch pairs among active branches
      const branches = details.filter(d => d.branch && d.branch !== base && !d.prunable);
      const conflicts = [];
      for (const d of branches) {
        const files = await mergeConflicts(root, base, d.branch);
        if (files && files.length) conflicts.push({ type: 'merge', a: base, b: d.branch, files });
      }
      for (let i = 0; i < branches.length; i++) for (let j = i + 1; j < branches.length; j++) {
        const A = branches[i], B = branches[j];
        if (!A.ahead || !B.ahead) continue;
        const files = await mergeConflicts(root, A.branch, B.branch);
        if (files && files.length) conflicts.push({ type: 'merge', a: A.branch, b: B.branch, files });
      }
      // overlap radar: same file touched (committed or uncommitted) in more than one worktree
      const touch = new Map();
      for (const d of details) {
        const files = new Set([...(d.changed || []), ...d.dirty.map(x => x.file)]);
        for (const f of files) { if (!touch.has(f)) touch.set(f, []); touch.get(f).push(d.branch || path.basename(d.path)); }
      }
      const overlaps = [...touch.entries()].filter(([, ws]) => ws.length > 1).map(([file, ws]) => ({ file, worktrees: ws }));
      const log = await commits(root);
      const data = { root, base, worktrees: details, conflicts, overlaps, commits: log, at: Date.now() };
      return data;
    } catch (e) { return { error: e.message }; }
  })();
  snapCache.set(project.id, { at: c ? c.at : 0, data: c && c.data, pending });
  const data = await pending;
  snapCache.set(project.id, { at: Date.now(), data });
  return data;
}

module.exports = { git, repoInfo, worktrees, snapshot, addWorktree, commits, baseBranch };
