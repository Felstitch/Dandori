// Read-only git inspection (plus `worktree add` when launching agents).
const { execFile } = require('child_process');
const fs = require('fs'); const path = require('path'); const crypto = require('crypto');

// At most this many git processes at once: a refresh of every project would otherwise start one per worktree together.
const MAX_GIT = 4;
let running = 0; const waiting = [];
const slot = () => running < MAX_GIT ? (running++, Promise.resolve()) : new Promise(res => waiting.push(res));
const release = () => { const next = waiting.shift(); if (next) next(); else running--; };
const stats = { calls: 0 }; // process starts, for measurements

function git(cwd, args, { allowFail = false, timeout = 20000, write = false } = {}) {
  // safe.directory is passed per command only (never written to your git config),
  // so repos on drives that don't record ownership (e.g. exFAT/FAT) can still be read.
  // --no-optional-locks: reads never write the index or take index.lock, so they can't make an agent's own
  // git commands fail ("index.lock exists") while Dandori looks at its worktree. Only `write` calls may take locks.
  const full = [...(write ? [] : ['--no-optional-locks']), '-c', 'safe.directory=' + cwd.replace(/\\/g, '/'), '-c', 'core.quotepath=off', ...args];
  return slot().then(() => new Promise((resolve, reject) => {
    stats.calls++;
    try {
      execFile('git', full, { cwd, timeout, maxBuffer: 32 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
        release();
        if (err && !allowFail) return reject(Object.assign(new Error(err.killed ? `git did not answer within ${Math.round(timeout / 1000)} s. The PC may be busy; Dandori will try again.` : (stderr || err.message).trim()), { timedOut: !!err.killed }));
        resolve({ code: err ? (err.code ?? 1) : 0, out: stdout, err: stderr });
      });
    } catch (e) { release(); reject(e); } // a bad argument throws before any process starts: the slot is freed
  }));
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

// ---------- where new worktrees go ----------
// In the repository (<root>/.claude/worktrees/<name>) unless that folder's path would be longer than LONG_WORKTREE
// characters: Windows tools and builds break on paths over 260 characters, and a deep repository leaves too little room.
// Then new worktrees go to a short folder outside it: <data>/worktrees/<repo>-<hash>/<name> (DANDORI_WORKTREES moves it).
// Existing worktrees are never moved; git lists worktrees wherever they are, so everything that lists them still works.
const LONG_WORKTREE = 100;
const dataDir = () => require('./store').DATA_DIR; // only when a short location is needed (keeps this module light)
const shortHome = () => process.env.DANDORI_WORKTREES || path.join(dataDir(), 'worktrees');
function repoTag(root) {
  const base = path.basename(root).toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-|-$/g, '').slice(0, 20) || 'repo';
  const key = process.platform === 'win32' ? path.resolve(root).toLowerCase() : path.resolve(root);
  return base + '-' + crypto.createHash('sha1').update(key).digest('hex').slice(0, 6);
}
function worktreeParent(root, longest = 'x'.repeat(43)) {
  const inRepo = path.join(root, '.claude', 'worktrees');
  return path.join(inRepo, longest).length > LONG_WORKTREE ? path.join(shortHome(), repoTag(root)) : inRepo;
}
// The folder name a worktree is known by in the dashboard: its folder under .claude/worktrees or the short location.
function worktreeName(dir) {
  const m = /[\\/]\.claude[\\/]worktrees[\\/]([^\\/]+)/.exec(dir || ''); if (m) return m[1];
  let home; try { home = shortHome(); } catch { return null; }
  const rel = path.relative(home, path.resolve(dir || '.'));
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
  const parts = rel.split(/[\\/]/); return parts.length >= 2 ? parts[1] : null;
}
// The main folder of the repository a linked worktree belongs to, read from its .git file (no git process), and the
// worktree's own top folder. Cached; null when the folder is not inside a linked worktree.
const ownerCache = new Map();
function linked(dir) {
  if (!dir) return null;
  if (ownerCache.has(dir)) return ownerCache.get(dir);
  let hit = null;
  try {
    let d = path.resolve(dir);
    for (let i = 0; i < 40; i++) { // a cwd may be a subfolder of the worktree
      let st = null; try { st = fs.statSync(path.join(d, '.git')); } catch {}
      if (st && st.isDirectory()) break; // a main checkout
      if (st && st.isFile()) {
        const m = /^gitdir:\s*(.+?)\s*$/m.exec(fs.readFileSync(path.join(d, '.git'), 'utf8'));
        const gd = m && path.resolve(d, m[1]);
        if (gd && path.basename(path.dirname(gd)) === 'worktrees') hit = { owner: path.dirname(path.dirname(path.dirname(gd))), top: d };
        break;
      }
      const up = path.dirname(d); if (up === d) break; d = up;
    }
  } catch {}
  if (ownerCache.size > 500) ownerCache.clear();
  ownerCache.set(dir, hit); return hit;
}
const worktreeOwner = dir => { const h = linked(dir); return h ? h.owner : null; };
// The same place in the repository's main folder: <worktree>/src/x -> <main>/src/x (to find the project a worktree belongs to).
const mainPathFor = dir => { const h = linked(dir); return h ? path.join(h.owner, path.relative(h.top, path.resolve(dir))) : null; };

async function addWorktree(root, name, base) {
  const safe = name.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'agent';
  const parent = worktreeParent(root);
  let branch = 'dandori/' + safe, dir = path.join(parent, safe), n = 2;
  const exists = async b => (await git(root, ['rev-parse', '--verify', '--quiet', 'refs/heads/' + b], { allowFail: true })).code === 0;
  while (await exists(branch) || fs.existsSync(dir)) { branch = `dandori/${safe}-${n}`; dir = path.join(parent, `${safe}-${n}`); n++; }
  if (!parent.startsWith(path.join(root, '.claude'))) fs.mkdirSync(parent, { recursive: true });
  await git(root, ['worktree', 'add', '-b', branch, dir, base], { write: true });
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
// prev: this worktree's detail from the last snapshot, when change tracking says nothing in it changed (its status is reused)
async function worktreeDetailCached(wt, base, baseSha, prev) {
  if (wt.prunable) return { ...wt, dirty: [], changed: [], ahead: 0, behind: 0 };
  const status = prev ? { code: 0, out: '' } : await git(wt.path, ['status', '--porcelain=v1', '-uall'], { allowFail: true });
  const dirty = prev ? prev.dirty : status.out.split(/\r?\n/).filter(Boolean).map(l => ({ code: l.slice(0, 2).trim(), file: l.slice(3).replace(/^.* -> /, '') }));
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
// ---------- change tracking ----------
// A snapshot re-runs git only for what can have changed. Where the platform watches folders natively (Windows, macOS),
// each repository gets one recursive watcher on its main folder (which holds .git and any worktrees nested under
// .claude/worktrees) and one per worktree outside it. Events only mark things to look at again:
//   a file in a worktree           -> that worktree's status
//   .git/worktrees/<id>/..., .git/index, .git/HEAD -> that worktree's status
//   other .git changes (refs, packed-refs, config) -> the worktree list (commits move heads; ahead/behind are cached by commit)
//   .git/objects                   -> nothing (written together with a ref or the index)
// With nothing marked, the last snapshot is reused without starting git. Everything is rechecked every FULL_RECHECK,
// when forced, and wherever a watcher can't be set up or failed (then that worktree is polled as before). Elsewhere
// (Linux: recursive watching walks every folder) snapshots poll as before.
const WATCH_OK = (process.platform === 'win32' || process.platform === 'darwin') && !process.env.DANDORI_GIT_POLL;
const FULL_RECHECK = 5 * 60000;
const FLOOD = 20000; // events within a second that mean a watcher is spinning (it is closed and the folder polled)
const nk = p => { const r = path.resolve(p); return process.platform === 'win32' ? r.toLowerCase() : r; };
const trackers = new Map(); // project id + main root -> tracker (a tracker's marks are used up by one project's snapshot)
function tracker(id, root) {
  const tk = id + '|' + nk(root); let t = trackers.get(tk);
  if (!t) trackers.set(tk, t = { tk, root, watchers: new Map(), polled: new Set(), dirty: new Set(), list: true, all: true, byGitId: new Map(), nested: [], data: null, key: null, fullAt: 0, used: 0 });
  t.used = Date.now(); return t;
}
function closeWatcher(t, k) { const w = t.watchers.get(k); if (w) { try { w.close(); } catch {} t.watchers.delete(k); } }
function closeTracker(t) { for (const k of [...t.watchers.keys()]) closeWatcher(t, k); trackers.delete(t.tk); }
function watch(t, dir, onRel) {
  const k = nk(dir); if (t.watchers.has(k) || t.polled.has(k)) return;
  let n = 0, since = Date.now(); let w;
  const fail = () => { closeWatcher(t, k); t.polled.add(k); t.all = true; };
  try {
    w = fs.watch(dir, { recursive: true }, (ev, f) => {
      const now = Date.now(); if (now - since > 1000) { since = now; n = 0; }
      if (++n > FLOOD) return fail();
      const rel = f == null ? null : String(f).replace(/^\\\\\?\\/, '');
      // the watched folder itself was removed or renamed: Windows then repeats this event in a tight loop
      if (rel == null || path.isAbsolute(rel)) { if (rel != null) { closeWatcher(t, k); t.all = true; t.list = true; } else t.all = true; return; }
      onRel(rel.replace(/\\/g, '/'));
    });
    w.on('error', fail);
    if (w.unref) w.unref();
    t.watchers.set(k, w);
  } catch { t.polled.add(k); }
}
// Set up watchers for this repository's worktrees (from the worktree list); returns worktree keys that are polled.
function syncWatchers(t, root, wts) {
  const rootK = nk(root); const inRoot = p => nk(p).startsWith(rootK + path.sep);
  const main = wts.find(w => nk(w.path) === rootK);
  t.byGitId = new Map(); t.nested = [];
  for (const w of wts) {
    if (w === main) continue;
    try { const m = /^gitdir:\s*(.+?)\s*$/m.exec(fs.readFileSync(path.join(w.path, '.git'), 'utf8')); if (m) t.byGitId.set(path.basename(m[1]).toLowerCase(), nk(w.path)); } catch {}
    if (inRoot(w.path)) t.nested.push({ rel: path.relative(root, w.path).replace(/\\/g, '/').toLowerCase() + '/', k: nk(w.path) });
  }
  const mainK = main ? nk(main.path) : rootK;
  if (fs.existsSync(path.join(root, '.git')) && fs.statSync(path.join(root, '.git')).isDirectory()) {
    watch(t, root, rel => {
      const r = process.platform === 'win32' ? rel.toLowerCase() : rel;
      if (r === '.git' || r.startsWith('.git/')) {
        const g = r.slice(5);
        if (g.startsWith('objects/') || g === 'objects') return;
        const wm = /^worktrees\/([^/]+)/.exec(g);
        if (wm) { const k = t.byGitId.get(wm[1].toLowerCase()); if (k) t.dirty.add(k); if (!k || /^worktrees\/[^/]+\/head$/i.test(g)) t.list = true; return; }
        if (g === 'index' || g === 'index.lock') { t.dirty.add(mainK); return; }
        t.list = true; return; // HEAD, refs, packed-refs, config, logs: heads may have moved
      }
      const nested = t.nested.find(x => (r + '/').startsWith(x.rel)); t.dirty.add(nested ? nested.k : mainK);
    });
  } else t.polled.add(rootK); // a separate git folder: the main folder is polled
  for (const w of wts) if (!w.prunable && !inRoot(w.path) && nk(w.path) !== rootK) { const k = nk(w.path); watch(t, w.path, () => t.dirty.add(k)); }
  // watchers of worktrees that are gone from the list
  const want = new Set([rootK, ...wts.map(w => nk(w.path))]);
  for (const k of [...t.watchers.keys()]) if (!want.has(k)) closeWatcher(t, k);
  for (const k of [...t.polled]) if (!want.has(k)) t.polled.delete(k);
  const polled = new Set(); for (const w of wts) { const k = nk(w.path); if (t.polled.has(k) || (inRoot(w.path) ? t.polled.has(rootK) : !t.watchers.has(k))) polled.add(k); }
  if (t.polled.has(rootK)) polled.add(rootK);
  return polled;
}
// Repositories nobody asked about for 10 minutes (project removed or moved) lose their watchers.
setInterval(() => { for (const t of [...trackers.values()]) if (Date.now() - t.used > 10 * 60000) closeTracker(t); }, 60000).unref();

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
      const t = WATCH_OK ? tracker(project.id, root) : null; const key = `${project.root}|${base}`; const now = Date.now();
      const full = !t || force || t.all || !t.data || t.key !== key || now - t.fullAt > FULL_RECHECK;
      if (t && !full && !t.list && !t.dirty.size && !t.polled.size) return { ...t.data, at: now }; // nothing changed
      let marked = new Set();
      if (t) { marked = t.dirty; t.dirty = new Set(); t.list = false; if (full) t.all = false; } // cleared before git runs: events meanwhile count
      const wts = await worktrees(root);
      const polled = t ? syncWatchers(t, root, wts) : null;
      const prevBy = new Map(((t && !full && t.data && t.data.worktrees) || []).map(d => [nk(d.path), d]));
      const reuse = w => { if (!t || full) return null; const k = nk(w.path); const p = prevBy.get(k);
        return p && !marked.has(k) && !polled.has(k) && !p.statusUnknown && p.head === w.head && p.branch === w.branch ? p : null; };
      const onBase = wts.find(w => w.branch === base);
      const baseSha = onBase && onBase.head ? onBase.head : (await git(root, ['rev-parse', '--verify', '--quiet', base], { allowFail: true })).out.trim();
      const details = await Promise.all(wts.map(w => worktreeDetailCached(w, base, baseSha, reuse(w))));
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
      const data = { root, base, worktrees: details, conflicts, checks, overlaps, commits: log, at: Date.now() };
      if (t) { t.data = data; t.key = key; if (full) t.fullAt = now; }
      return data;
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
// Close every watcher and forget cached snapshots (tests, shutdown).
function stopWatching() { for (const t of [...trackers.values()]) closeTracker(t); snapCache.clear(); }
module.exports = { checkFolder, memo, show, remember, git, repoInfo, worktrees, snapshot, addWorktree, commits, baseBranch, worktreeName, worktreeOwner, mainPathFor, worktreeParent, stopWatching, stats, LONG_WORKTREE,
  _test: { trackers, repoTag, WATCH_OK, expire: id => { const c = snapCache.get(id); if (c) c.at = 0; } } };
