// IDE workspace (IDE mode): file tree, file read/write, quick-open list, content search, light git, agent presence,
// and terminals (node-pty over a WebSocket). Every route is refused unless Settings → IDE mode is on.
// Paths in the API are always relative to a project root (root index `r`: 0 = main root, 1.. = extraRoots).
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { execFile } = require('child_process');
const { Worker } = require('worker_threads');

const MAX_READ = 5 * 1024 * 1024;        // files larger than this are not opened in the editor
const MAX_SEARCH_FILE = 1024 * 1024;     // the non-git search skips files larger than this
const MAX_RESULTS = 2000;                // search hits returned
const MAX_FILES = 50000;                 // quick-open list cap
const SEARCH_TIMEOUT = 10000;            // a search (its JS regex work runs in a worker) is stopped after this
const MAX_SEARCH_WORKERS = 2;            // older searches are stopped when more than this many run at once
const HIDDEN = new Set(['.git', 'node_modules']);
const SKIP_SCAN = new Set(['.git', 'node_modules', '.hg', '.svn', 'dist', 'build', 'out', 'target', 'bin', 'obj', '.next', '.cache', '__pycache__', '.venv', 'venv', '.vs', '.idea']);
const WIN = process.platform === 'win32';
const norm = p => { const r = path.resolve(p); return WIN ? r.toLowerCase() : r; };
const inside = (abs, root) => { const a = norm(abs), r = norm(root); return a === r || a.startsWith(r.endsWith(path.sep) ? r : r + path.sep); };
const toRel = (root, abs) => path.relative(root, abs).split(path.sep).join('/');
const bad = (msg) => { throw new Error(msg); };

function git(cwd, args, { timeout = 20000, maxBuffer = 64 * 1024 * 1024, allowFail = false } = {}) {
  return new Promise((resolve, reject) => {
    // safe.directory names only the project folder (as lib/git.js does), never `*`: a repository git discovers in a
    // parent folder that belongs to someone else stays untrusted, so its config (core.fsmonitor, hooks…) never runs
    execFile('git', ['-c', 'safe.directory=' + cwd.replace(/\\/g, '/'), '-c', 'core.quotepath=off', ...args], { cwd, timeout, maxBuffer, windowsHide: true, encoding: 'buffer' }, (err, stdout, stderr) => {
      if (err && !allowFail) return reject(new Error(String(stderr || err.message).trim().split('\n')[0] || 'git failed'));
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, out: stdout || Buffer.alloc(0), err: String(stderr || '') });
    });
  });
}
const isBinary = buf => { const n = Math.min(buf.length, 8000); for (let i = 0; i < n; i++) if (buf[i] === 0) return true; return false; };

// Search matching runs in a worker thread: a user regex can backtrack for hours, and the server shares its event loop
// with the whole app (Electron main process). The worker is terminated when the search takes too long.
// Self-contained (it runs from source text): receives workerData, posts { hits } batches and finally { done }.
function searchWorker() {
  const { parentPort, workerData: D } = require('worker_threads');
  const fs = require('fs'), path = require('path');
  const rx = new RegExp(D.source, D.flags);
  const toRel = (root, abs) => path.relative(root, abs).split(path.sep).join('/');
  const isBinary = buf => { const n = Math.min(buf.length, 8000); for (let i = 0; i < n; i++) if (buf[i] === 0) return true; return false; };
  let hits = [], count = 0, last = Date.now();
  const flush = () => { if (hits.length) parentPort.postMessage({ hits }); hits = []; last = Date.now(); };
  // col/len are offsets in the full line; long lines are cut to a snippet that starts at textStart
  const push = (file, line, lineText, m) => {
    const col = m ? m.index : 0, len = m ? m[0].length : 0;
    let text = lineText, textStart = 0;
    if (lineText.length > 400) { textStart = Math.max(0, col - 100); text = lineText.slice(textStart, Math.max(col + len, col + 300)).slice(0, 2000); }
    hits.push({ file, line, text, col, len, textStart }); count++;
    if (Date.now() - last > 150) flush();
    return count < D.maxResults;
  };
  let truncated = false;
  if (D.mode === 'git') {
    // git grep output: path NUL line NUL text
    for (const l of D.out.split('\n')) {
      if (!l) continue;
      const a = l.indexOf('\0'), c = l.indexOf('\0', a + 1); if (a < 0 || c < 0) continue;
      const file = toRel(D.root, path.join(D.top, l.slice(0, a)));
      const lineText = l.slice(c + 1).replace(/\r$/, '');
      if (!push(file, Number(l.slice(a + 1, c)), lineText, rx.exec(lineText))) { truncated = true; break; }
    }
  } else {
    let files = 0; const stack = [D.root];
    walk: while (stack.length) {
      const dir = stack.pop(); let ents; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
      for (const d of ents) {
        const full = path.join(dir, d.name);
        if (d.isDirectory()) { if (!D.skip.includes(d.name)) stack.push(full); continue; }
        if (!d.isFile()) continue;
        if (++files > D.maxFiles) { truncated = true; break walk; }
        let buf; try { if (fs.statSync(full).size > D.maxSize) continue; buf = fs.readFileSync(full); } catch { continue; }
        if (isBinary(buf)) continue;
        const ls = buf.toString('utf8').split(/\r?\n/);
        for (let i = 0; i < ls.length; i++) { const m = rx.exec(ls[i]); if (m && !push(toRel(D.root, full), i + 1, ls[i], m)) { truncated = true; break walk; } }
      }
    }
  }
  flush(); parentPort.postMessage({ done: true, truncated });
}
const SEARCH_SRC = '(' + searchWorker.toString() + ')()';
const searchJobs = new Set();
function runSearchJob(data) {
  return new Promise((resolve, reject) => {
    const results = []; let settled = false;
    const w = new Worker(SEARCH_SRC, { eval: true, workerData: data });
    const job = { stop: () => finish({ truncated: true, stopped: true }) };
    const finish = (extra, err) => {
      if (settled) return; settled = true; clearTimeout(timer); searchJobs.delete(job); w.terminate().catch(() => {});
      if (err) reject(err); else resolve({ results: results.slice(0, MAX_RESULTS), ...extra });
    };
    const timer = setTimeout(() => finish({ truncated: true, timedOut: true }), SEARCH_TIMEOUT);
    w.on('message', m => { if (m.hits) results.push(...m.hits); if (m.done) finish({ truncated: !!m.truncated }); });
    w.on('error', e => finish(null, e));
    w.on('exit', () => finish({ truncated: true, crashed: true })); // only reached without 'done' (finish runs once): results are partial
    searchJobs.add(job);
    // never let searches pile up (each may be pinned on a slow regex until its timeout): stop the oldest
    if (searchJobs.size > MAX_SEARCH_WORKERS) searchJobs.values().next().value.stop();
  });
}

function attach(ctx) {
  const { appSettings } = ctx;
  // IDE routes read and change files, so a request another website makes the browser send (an <img>, a form, a
  // no-cors fetch; these may carry no Origin header) is refused. Browsers mark those Sec-Fetch-Site: cross-site
  // (or same-site for another localhost port). Our own pages send same-origin; non-browser clients send nothing.
  const route = (method, pattern, fn) => ctx.route(method, pattern, (params, b, url, req) => {
    const site = req && req.headers && req.headers['sec-fetch-site'];
    if (site && site !== 'same-origin' && site !== 'none') { const e = new Error('Cross-site requests are not allowed'); e.status = 403; throw e; }
    return fn(params, b, url, req);
  });
  const repoCache = new Map(); // root -> { at, top } (top = git toplevel or null)

  function project(pid) {
    if (!appSettings().ideMode) { const e = new Error('IDE mode is off. Turn it on in Settings.'); e.status = 403; throw e; }
    const p = (ctx.G().projects || []).find(x => x.id === pid);
    if (!p) bad('Unknown project');
    if (!p.root) bad('This project has no folder.');
    if (!fs.existsSync(p.root)) bad('Project folder not found: ' + p.root);
    return p;
  }
  function rootOf(p, r) {
    const roots = [p.root, ...(p.extraRoots || [])].filter(Boolean);
    const i = Number(r) || 0; if (!roots[i]) bad('Unknown root'); return path.resolve(roots[i]);
  }
  // Resolve a client path safely inside the root. Rejects absolute paths, drive letters and `..` escapes.
  function resolveIn(p, rel, r, { write = false, link = false } = {}) {
    const root = rootOf(p, r);
    if (rel == null) rel = '';
    if (typeof rel !== 'string' || rel.includes('\0')) bad('Bad path');
    const clean = rel.replace(/\\/g, '/');
    if (path.isAbsolute(clean) || /^[a-zA-Z]:/.test(clean) || clean.startsWith('//')) bad('Paths must be relative to the project folder');
    const abs = path.resolve(root, clean);
    if (!inside(abs, root)) bad('Path is outside the project folder');
    // Windows: `name:stream` (NTFS alternate data streams, e.g. `.git::$INDEX_ALLOCATION`) and names ending in a dot
    // or space (Windows drops those, so `.git.` is `.git`) are never plain files; refuse them
    if (WIN && toRel(root, abs).split('/').some(s => s.includes(':') || (write && /[. ]$/.test(s)))) bad('Bad path');
    // Follow symlinks / junctions: the real location must also be inside. A path that doesn't exist yet (a new file, a
    // rename target) is checked through its deepest existing ancestor, since writing it would go through that folder.
    const realRoot = fs.realpathSync.native(root);
    if (link) { // the operation acts on the link entry, never follows it: its parent folder must be inside
      let isLink = false; try { isLink = fs.lstatSync(abs).isSymbolicLink(); } catch {}
      if (isLink) {
        let parent; try { parent = fs.realpathSync.native(path.dirname(abs)); } catch { bad('Path is outside the project folder'); }
        if (!inside(parent, realRoot)) bad('Path is outside the project folder');
        if (clean.split('/').some(s => s.toLowerCase() === '.git')) bad('Refusing to change files inside .git');
        return { root, abs, rel: toRel(root, abs) };
      }
    }
    let probe = abs; const rest = []; let real;
    for (;;) {
      try { real = fs.realpathSync.native(probe); break; } catch (e) {
        if (e.code !== 'ENOENT' && e.code !== 'ENOTDIR') bad('Cannot open ' + toRel(root, abs) + ': ' + (e.code || e.message));
        // the name exists but can't be resolved: a broken symlink, which a write would follow wherever it points
        let link = false; try { link = fs.lstatSync(probe).isSymbolicLink(); } catch {}
        if (link) bad('Path is outside the project folder');
        const up = path.dirname(probe); if (up === probe || !inside(up, root)) bad('Path is outside the project folder');
        rest.unshift(path.basename(probe)); probe = up;
      }
    }
    if (!inside(real, realRoot)) bad('Path is outside the project folder');
    // the .git guard looks at the real path too, so 8.3 short names (GIT~1) and other aliases are caught
    if (write && [...clean.split('/'), ...toRel(realRoot, real).split('/'), ...rest].some(s => s.toLowerCase() === '.git')) bad('Refusing to change files inside .git');
    if (write && norm(abs) === norm(root)) bad('Refusing to change the project folder itself');
    return { root, abs, rel: toRel(root, abs) };
  }
  async function repoTop(root) {
    const c = repoCache.get(root); if (c && Date.now() - c.at < 30000) return c.top;
    const r = await git(root, ['rev-parse', '--show-toplevel'], { allowFail: true, timeout: 8000 });
    const top = r.code === 0 ? path.resolve(r.out.toString('utf8').trim()) : null;
    repoCache.set(root, { at: Date.now(), top }); return top;
  }
  const q = (url, k) => url.searchParams.get(k);

  // ---------------- project info ----------------
  route('GET', '/api/ide/:pid/info', async ({ pid }) => {
    const p = project(pid); const root = rootOf(p, 0); const top = await repoTop(root);
    let branch = null;
    if (top) { const b = await git(root, ['rev-parse', '--abbrev-ref', 'HEAD'], { allowFail: true }); branch = b.code === 0 ? b.out.toString().trim() : null; }
    return { id: p.id, name: p.name, root, roots: [p.root, ...(p.extraRoots || [])].filter(Boolean), git: !!top, branch, sep: path.sep,
      shell: WIN ? 'powershell' : path.basename(process.env.SHELL || 'bash'), ptyAvailable: ptyAvailable() };
  });

  // ---------------- tree ----------------
  route('GET', '/api/ide/:pid/tree', async ({ pid }, b, url) => {
    const p = project(pid); const { abs, rel } = resolveIn(p, q(url, 'path') || '', q(url, 'r'));
    const all = q(url, 'all') === '1';
    let ents; try { ents = await fsp.readdir(abs, { withFileTypes: true }); } catch (e) { bad(e.code === 'ENOENT' ? 'Folder not found' : e.message); }
    const out = [];
    for (const d of ents) {
      if (!all && HIDDEN.has(d.name)) continue;
      let dir = d.isDirectory();
      if (d.isSymbolicLink()) { try { dir = (await fsp.stat(path.join(abs, d.name))).isDirectory(); } catch { continue; } }
      out.push({ name: d.name, dir, path: rel ? rel + '/' + d.name : d.name });
    }
    out.sort((a, b2) => (b2.dir - a.dir) || a.name.localeCompare(b2.name, undefined, { sensitivity: 'base', numeric: true }));
    return { path: rel, entries: out };
  });

  // ---------------- files ----------------
  route('GET', '/api/ide/:pid/file', async ({ pid }, b, url) => {
    const p = project(pid); const { abs, rel } = resolveIn(p, q(url, 'path'), q(url, 'r'));
    let st; try { st = await fsp.stat(abs); } catch { bad('File not found: ' + rel); }
    if (st.isDirectory()) bad('That is a folder');
    const base = { path: rel, size: st.size, mtime: st.mtimeMs };
    if (st.size > MAX_READ) return { ...base, tooLarge: true };
    const buf = await fsp.readFile(abs);
    if (isBinary(buf)) return { ...base, binary: true };
    let text = buf.toString('utf8'); const bom = text.charCodeAt(0) === 0xFEFF; if (bom) text = text.slice(1);
    const crlf = (text.match(/\r\n/g) || []).length, lf = (text.match(/(^|[^\r])\n/g) || []).length;
    return { ...base, content: text, bom, eol: crlf > lf ? 'crlf' : 'lf' };
  });
  route('PUT', '/api/ide/:pid/file', async ({ pid }, b) => {
    const p = project(pid); const { abs, rel } = resolveIn(p, b.path, b.r, { write: true });
    if (typeof b.content !== 'string') bad('content must be text');
    let st = null; try { st = await fsp.stat(abs); } catch {}
    if (st && st.isDirectory()) bad('That is a folder');
    if (st && b.expectMtime && !b.force && Math.abs(st.mtimeMs - b.expectMtime) > 1) {
      const e = new Error('CHANGED_ON_DISK: ' + rel + ' changed on disk since you opened it.'); throw e;
    }
    let text = b.content;
    // keep the file's line endings: an explicit eol from the editor wins, else match what is on disk
    let eol = b.eol;
    if (!eol && st) { try { const old = (await fsp.readFile(abs)).subarray(0, 65536).toString('utf8'); eol = /\r\n/.test(old) ? 'crlf' : 'lf'; } catch {} }
    if (eol === 'crlf') text = text.replace(/\r?\n/g, '\r\n'); else if (eol === 'lf') text = text.replace(/\r\n/g, '\n');
    if (b.bom) text = '﻿' + text;
    await fsp.mkdir(path.dirname(abs), { recursive: true });
    await fsp.writeFile(abs, text, 'utf8');
    const ns = await fsp.stat(abs);
    return { path: rel, mtime: ns.mtimeMs, size: ns.size };
  });
  route('POST', '/api/ide/:pid/create', async ({ pid }, b) => {
    const p = project(pid); const { abs, rel } = resolveIn(p, b.path, b.r, { write: true });
    if (!rel || /(^|\/)\.\.?$/.test(rel)) bad('Bad name');
    if (fs.existsSync(abs)) bad('Already exists: ' + rel);
    if (b.dir) await fsp.mkdir(abs, { recursive: true });
    else { await fsp.mkdir(path.dirname(abs), { recursive: true }); await fsp.writeFile(abs, '', { flag: 'wx' }); }
    return { path: rel, dir: !!b.dir };
  });
  route('POST', '/api/ide/:pid/rename', async ({ pid }, b) => {
    const p = project(pid);
    const from = resolveIn(p, b.from, b.r, { write: true, link: true }), to = resolveIn(p, b.to, b.r, { write: true });
    if (!fs.existsSync(from.abs)) bad('Not found: ' + from.rel);
    if (inside(to.abs, from.abs) && norm(to.abs) !== norm(from.abs)) bad('Cannot move a folder into itself');
    // allow a case-only rename on case-insensitive file systems
    if (fs.existsSync(to.abs) && norm(to.abs) !== norm(from.abs)) bad('Already exists: ' + to.rel);
    await fsp.mkdir(path.dirname(to.abs), { recursive: true });
    await fsp.rename(from.abs, to.abs);
    return { from: from.rel, to: to.rel };
  });
  route('POST', '/api/ide/:pid/delete', async ({ pid }, b) => {
    const p = project(pid); const { abs, rel } = resolveIn(p, b.path, b.r, { write: true, link: true });
    let present = fs.existsSync(abs); if (!present) { try { present = fs.lstatSync(abs).isSymbolicLink(); } catch {} } // a broken link can still be removed
    if (!present) bad('Not found: ' + rel);
    await fsp.rm(abs, { recursive: true, force: true });
    return { path: rel };
  });
  // modification times of open files, to notice changes made on disk (by agents, git, other editors)
  route('POST', '/api/ide/:pid/stat', async ({ pid }, b) => {
    const p = project(pid); const out = {};
    for (const rel of (b.paths || []).slice(0, 200)) {
      try { const { abs } = resolveIn(p, rel, b.r); const st = await fsp.stat(abs); out[rel] = st.isDirectory() ? null : st.mtimeMs; } catch { out[rel] = null; }
    }
    return { mtimes: out };
  });

  // ---------------- quick-open file list ----------------
  async function walk(root, { maxFiles = 20000, maxSize = Infinity, onFile } = {}) {
    const files = []; const stack = [root]; let truncated = false;
    while (stack.length) {
      const dir = stack.pop(); let ents; try { ents = await fsp.readdir(dir, { withFileTypes: true }); } catch { continue; }
      for (const d of ents) {
        const full = path.join(dir, d.name);
        if (d.isDirectory()) { if (!SKIP_SCAN.has(d.name)) stack.push(full); continue; }
        if (!d.isFile()) continue;
        if (files.length >= maxFiles) { truncated = true; return { files, truncated }; }
        if (onFile) { if (await onFile(full) === false) { truncated = true; return { files, truncated }; } }
        files.push(toRel(root, full));
      }
    }
    return { files, truncated };
  }
  route('GET', '/api/ide/:pid/files', async ({ pid }, b, url) => {
    const p = project(pid); const root = rootOf(p, q(url, 'r'));
    if (await repoTop(root)) {
      const r = await git(root, ['ls-files', '-co', '--exclude-standard', '-z'], { allowFail: true, timeout: 30000 });
      if (r.code === 0) {
        const all = [...new Set(r.out.toString('utf8').split('\0').filter(Boolean))];
        return { files: all.slice(0, MAX_FILES), truncated: all.length > MAX_FILES, source: 'git' };
      }
    }
    const w = await walk(root, { maxFiles: 20000 });
    return { ...w, source: 'scan' };
  });

  // ---------------- search in files ----------------
  route('GET', '/api/ide/:pid/search', async ({ pid }, b, url) => {
    const p = project(pid); const root = rootOf(p, q(url, 'r'));
    const text = q(url, 'q') || ''; if (!text) return { results: [], truncated: false };
    const cs = q(url, 'case') === '1', re = q(url, 'regex') === '1', word = q(url, 'word') === '1';
    let rx; try { rx = new RegExp(re ? text : text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), cs ? '' : 'i'); } catch (e) { bad('Invalid regular expression: ' + e.message); }
    if (word) rx = new RegExp('\\b(?:' + rx.source + ')\\b', rx.flags);
    // only compiled here (for the error message); all matching runs in the search worker, never on this event loop
    const job = { source: rx.source, flags: rx.flags, root, maxResults: MAX_RESULTS };
    if (await repoTop(root)) {
      const args = ['grep', '-n', '-I', '--null', '--no-color', '--untracked', '--exclude-standard', '--full-name'];
      // --full-name gives repo-relative names; the worker converts them back to project-relative
      if (!cs) args.push('-i'); if (word) args.push('-w'); args.push(re ? '-P' : '-F', '-e', text, '--', '.');
      let r = await git(root, args, { allowFail: true, timeout: 30000 });
      if (r.code > 1 && re) { args[args.indexOf('-P')] = '-E'; r = await git(root, args, { allowFail: true, timeout: 30000 }); }
      if (r.code > 1) bad(r.err.trim().split('\n')[0] || 'Search failed');
      return runSearchJob({ ...job, mode: 'git', top: await repoTop(root), out: r.out.toString('utf8') });
    }
    return runSearchJob({ ...job, mode: 'scan', maxFiles: 20000, maxSize: MAX_SEARCH_FILE, skip: [...SKIP_SCAN] });
  });

  // ---------------- git (read-only) ----------------
  route('GET', '/api/ide/:pid/git/status', async ({ pid }) => {
    const p = project(pid); const root = rootOf(p, 0); const top = await repoTop(root);
    if (!top) return { git: false, files: {} };
    const [st, br] = await Promise.all([
      git(root, ['status', '--porcelain=v1', '-z', '-uall'], { allowFail: true, timeout: 20000 }),
      git(root, ['rev-parse', '--abbrev-ref', 'HEAD'], { allowFail: true }),
    ]);
    const files = {}; const parts = st.out.toString('utf8').split('\0');
    for (let i = 0; i < parts.length; i++) {
      const e = parts[i]; if (e.length < 4) continue;
      const xy = e.slice(0, 2), f = e.slice(3);
      if (xy[0] === 'R' || xy[0] === 'C') i++; // the original name follows a rename
      const rel = toRel(root, path.join(top, f)); if (rel.startsWith('..')) continue;
      let code = 'M';
      if (xy === '??') code = 'U'; else if (/U|AA|DD/.test(xy)) code = 'C'; else if (xy.includes('D')) code = 'D'; else if (xy[0] === 'A') code = 'A'; else if (xy[0] === 'R') code = 'R';
      files[rel] = code;
    }
    return { git: true, branch: br.code === 0 ? br.out.toString().trim() : null, files };
  });
  route('GET', '/api/ide/:pid/git/head', async ({ pid }, b, url) => {
    const p = project(pid); const { root, rel } = resolveIn(p, q(url, 'path'), 0);
    if (!await repoTop(root)) bad('Not a git repository');
    const r = await git(root, ['show', 'HEAD:./' + rel], { allowFail: true, maxBuffer: MAX_READ * 2 });
    if (r.code !== 0) return { path: rel, exists: false, content: '' };
    if (isBinary(r.out)) return { path: rel, exists: true, binary: true };
    let t = r.out.toString('utf8'); if (t.charCodeAt(0) === 0xFEFF) t = t.slice(1);
    return { path: rel, exists: true, content: t };
  });

  // ---------------- agent presence: which live agent touched / claimed which file ----------------
  route('GET', '/api/ide/:pid/presence', async ({ pid }) => {
    const p = project(pid); const root = rootOf(p, 0);
    const roots = [p.root, ...(p.extraRoots || [])].filter(Boolean).map(r => path.resolve(r));
    const touched = {};
    const relFor = (abs, cwd) => {
      if (!abs) return null;
      abs = abs.replace(/\//g, path.sep);
      if (!path.isAbsolute(abs)) abs = path.resolve(cwd || root, abs);
      // an agent in a worktree edits its own copy: map it to the same path in the main folder
      const wt = /[\\/]\.claude[\\/]worktrees[\\/][^\\/]+[\\/](.+)$/.exec(abs);
      if (wt && inside(abs, root)) return { rel: wt[1].split(/[\\/]/).join('/'), worktree: true };
      if (inside(abs, root)) return { rel: toRel(root, abs), worktree: false };
      if (cwd && inside(abs, cwd) && !roots.some(r => norm(r) === norm(cwd))) return { rel: toRel(cwd, abs), worktree: true };
      return null;
    };
    for (const a of ctx.liveAgents().filter(x => x.projectId === pid)) {
      (a.filesTouched || []).forEach((f, i) => {
        const m = relFor(f, a.cwd); if (!m) return;
        (touched[m.rel] ||= []).push({ sid: a.sessionId, name: a.name, state: a.state, rank: i, worktree: m.worktree, branch: a.branch || null });
      });
    }
    const live = new Set(ctx.liveAgents().map(a => a.sessionId));
    const claims = {};
    for (const [k, c] of Object.entries((ctx.G().fileClaims || {})[pid] || {})) {
      const m = relFor(k, root); if (!m) continue;
      claims[m.rel] = { sid: c.by, name: c.name, note: c.note || '', at: c.at, live: live.has(c.by) };
    }
    return { touched, claims };
  });

  // ---------------- terminals: node-pty over a WebSocket at /api/ide/term?pid=… ----------------
  let ptyMod; function ptyAvailable() { if (ptyMod === undefined) { try { ptyMod = require('@lydell/node-pty'); } catch { ptyMod = null; } } return !!ptyMod; }
  let WSS = null;
  ctx.server.on('upgrade', (req, socket, head) => {
    let url; try { url = new URL(req.url, 'http://localhost'); } catch { return; }
    if (url.pathname !== '/api/ide/term') return; // someone else's socket
    const refuse = (code, msg) => { try { socket.write(`HTTP/1.1 ${code} ${msg}\r\nConnection: close\r\n\r\n`); } catch {} socket.destroy(); };
    const auth = ctx.authorizeUpgrade(req);
    if (!auth || !auth.ok) return refuse(403, 'Forbidden');
    if (auth.remote === true) return refuse(403, 'Terminals are only available on this PC');
    if (!appSettings().ideMode) return refuse(403, 'IDE mode is off');
    let p; try { p = project(url.searchParams.get('pid')); } catch { return refuse(404, 'Unknown project'); }
    if (!ptyAvailable()) return refuse(500, 'Terminal support is not installed');
    if (!WSS) { const { WebSocketServer } = require('ws'); WSS = new WebSocketServer({ noServer: true, maxPayload: 4 * 1024 * 1024 }); }
    WSS.handleUpgrade(req, socket, head, ws => session(ws, p));
  });
  function shellCmd() {
    if (WIN) return { file: 'powershell.exe', args: ['-NoLogo'] };
    return { file: process.env.SHELL || '/bin/bash', args: [] };
  }
  function session(ws, p) {
    const ptys = new Map();
    const send = o => { if (ws.readyState === 1) ws.send(JSON.stringify(o)); };
    ws.on('message', raw => {
      let m; try { m = JSON.parse(raw.toString()); } catch { return; }
      const t = m.id && ptys.get(m.id);
      if (m.t === 'open' && m.id && !ptys.has(m.id) && ptys.size < 12) {
        const sh = shellCmd(); const cols = Math.max(10, Math.min(500, m.cols | 0 || 80)), rows = Math.max(4, Math.min(200, m.rows | 0 || 24));
        let cwd = p.root; try { if (m.cwd) cwd = resolveIn(p, m.cwd, 0).abs; } catch {}
        const env = { ...process.env, TERM: 'xterm-256color', COLORTERM: 'truecolor', DANDORI_PROJECT: p.id };
        delete env.ELECTRON_RUN_AS_NODE;
        let pty; const spawnAt = Date.now(); try { pty = ptyMod.spawn(sh.file, sh.args, { name: 'xterm-256color', cols, rows, cwd, env }); }
        catch (e) { return send({ t: 'exit', id: m.id, code: -1, error: e.message }); }
        ptys.set(m.id, pty); pty._ddSpawnAt = spawnAt; trackConhost(pty);
        // batch output a little so a chatty process doesn't flood the socket with tiny frames
        let buf = '', timer = null;
        pty.onData(d => { buf += d; if (!timer) timer = setTimeout(() => { timer = null; const out = buf; buf = ''; send({ t: 'out', id: m.id, d: out }); }, 8); });
        pty.onExit(({ exitCode }) => { if (timer) { clearTimeout(timer); timer = null; if (buf) send({ t: 'out', id: m.id, d: buf }); } ptys.delete(m.id); reapConhost(pty); send({ t: 'exit', id: m.id, code: exitCode }); });
        send({ t: 'opened', id: m.id, shell: path.basename(sh.file).replace(/\.exe$/i, ''), cwd, pid: pty.pid });
      } else if (m.t === 'in' && t && typeof m.d === 'string') { try { t.write(m.d); } catch {} }
      else if (m.t === 'resize' && t) { try { t.resize(Math.max(10, Math.min(500, m.cols | 0)), Math.max(4, Math.min(200, m.rows | 0))); } catch {} }
      else if (m.t === 'kill' && t) killPty(t); // onExit reports it
    });
    const cleanup = () => { for (const t of ptys.values()) killPty(t); ptys.clear(); };
    ws.on('close', cleanup); ws.on('error', cleanup);
  }
  // pty.kill() closes the pseudoconsole and every process attached to it (taskkill first would leave conhost behind)
  function killPty(t) { t._ddKilled = true; try { t.kill(); } catch {} }
  // ConPTY quirk: when the shell exits by itself (`exit`), node-pty leaves its headless conhost.exe running.
  // Note which conhost belongs to each pty right after spawn, and end it once the shell has exited on its own.
  // Terminals opened together (the workspace restores several at once) are matched in one listing: each spawn makes
  // one conhost, so the unclaimed ones, oldest first, belong to the batch's ptys in spawn order. When the counts
  // differ the match is unknown and nothing is claimed (a conhost is never ended on a guess).
  const claimedConhosts = new Set(); let conhostBatch = []; let conhostTimer = null;
  function listConhosts() {
    return new Promise(res => execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `Get-CimInstance Win32_Process -Filter "ParentProcessId=${process.pid} AND Name='conhost.exe'" | ForEach-Object { "$($_.ProcessId):$(([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds())" }`],
      { windowsHide: true, timeout: 15000 }, (e, out) => res(e ? [] : String(out).trim().split(/\s+/).filter(Boolean).map(l => { const [pid, t] = l.split(':'); return { pid: Number(pid), created: Number(t) || 0 }; }))));
  }
  function trackConhost(pty) {
    if (!WIN) return;
    conhostBatch.push(pty); clearTimeout(conhostTimer);
    conhostTimer = setTimeout(async () => {
      const batch = conhostBatch; conhostBatch = []; conhostTimer = null;
      // only conhosts made by these spawns: not this process's own console host, if it was started with one
      const since = Math.min(...batch.map(t => t._ddSpawnAt)) - 50;
      const fresh = (await listConhosts()).filter(c => !claimedConhosts.has(c.pid) && c.created >= since).sort((a, b) => a.created - b.created);
      if (fresh.length !== batch.length) return;
      batch.forEach((t, i) => { t._ddConhost = fresh[i].pid; claimedConhosts.add(fresh[i].pid); if (t._ddExited) endConhost(t); });
    }, 400);
  }
  function reapConhost(pty) { pty._ddExited = true; if (pty._ddConhost) endConhost(pty); }
  function endConhost(pty) {
    const c = pty._ddConhost;
    setTimeout(() => { claimedConhosts.delete(c); if (!pty._ddKilled) { try { process.kill(c); } catch {} } }, 1500);
  }
}

module.exports = { attach };
