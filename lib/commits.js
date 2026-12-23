// Commit history for the Commits tab: every branch's log with parents (merges) and the branch each commit was
// reached from, and one commit's full message, files and diff. Read-only.
const { git, repoInfo } = require('./git');

const FMT = ['%H', '%h', '%an', '%aI', '%s', '%D', '%P', '%S', '%cI'].join('%x1f');
const MAX_PATCH = 200 * 1024;
const branchName = ref => String(ref || '').replace(/^refs\/(heads|remotes|tags)\//, '');
const ids = (s, letter) => [...new Set(String(s || '').match(new RegExp(`\\b${letter}\\d+\\b`, 'g')) || [])];

function parseLog(out) {
  return out.split(/\r?\n/).filter(Boolean).map(l => {
    const [hash, short, author, at, subject, refs, parents, source, committed] = l.split('\x1f');
    const ps = (parents || '').split(' ').filter(Boolean);
    return { hash, short, author, at, committed, subject, refs, parents: ps, merge: ps.length > 1, branch: branchName(source), tasks: ids(subject, 'T'), issues: ids(subject, 'B') };
  });
}
// The same change can be in the log twice (rebased or cherry-picked): same author, author time and subject.
// Later copies point at the first one, so they are not counted as more work.
function markCopies(list) {
  const seen = new Map();
  for (const c of list) { if (c.merge) continue; const k = [c.author, c.at, c.subject].join('\x1f'); if (seen.has(k)) c.copyOf = seen.get(k); else seen.set(k, c.short); }
  return list;
}
async function rootOf(dir) { const i = dir && await repoInfo(dir); if (!i) throw new Error(dir ? `${dir} is not a git repository.` : 'No repository folder set for this project.'); return i.mainRoot; }

const CACHE_MS = 15000;
const cache = new Map(); // root -> { at, data }; expired entries are dropped, so closed projects' logs are not kept
async function log(dir, { days = 120, max = 1500 } = {}) {
  const root = await rootOf(dir); const c = cache.get(root);
  if (c && Date.now() - c.at < CACHE_MS) return c.data;
  for (const [k, v] of cache) if (Date.now() - v.at >= CACHE_MS) cache.delete(k);
  const r = await git(root, ['log', '--all', `--since=${days}.days`, `-n${max + 1}`, '--date-order', '--format=' + FMT], { allowFail: true });
  if (r.code !== 0) throw new Error('Git could not read the commits. Try again in a moment.'); // never an empty list: that would read as no commits
  const list = parseLog(r.out); const more = list.length > max;
  const data = { commits: markCopies(list.slice(0, max)), days, max, truncated: more };
  cache.set(root, { at: Date.now(), data }); return data;
}
const isHash = h => /^[0-9a-f]{7,40}$/i.test(String(h || ''));
async function detail(dir, hash) {
  if (!isHash(hash)) throw new Error('Not a commit id.');
  const root = await rootOf(dir);
  // a merge is compared with its first parent: what it brought into the branch
  const [head, stat] = await Promise.all([
    git(root, ['show', '-s', '--format=%H%x1f%h%x1f%an%x1f%aI%x1f%cn%x1f%cI%x1f%P%x1f%B', hash]),
    git(root, ['show', '--format=', '--numstat', '--first-parent', '-m', hash]),
  ]);
  const [full, short, author, at, committer, committed, parents, message] = head.out.split('\x1f');
  const files = stat.out.split(/\r?\n/).filter(Boolean).map(l => { const [a, d, ...f] = l.split('\t'); return { path: f.join('\t'), added: a === '-' ? null : Number(a), removed: d === '-' ? null : Number(d) }; });
  const inBranches = (await git(root, ['branch', '--all', '--contains', full, '--format=%(refname:short)'], { allowFail: true })).out.split(/\r?\n/).filter(Boolean).slice(0, 30);
  return { hash: full, short, author, at, committer, committed, parents: parents.split(' ').filter(Boolean), message: message.trim(), files, branches: inBranches };
}
async function patch(dir, hash, file) {
  if (!isHash(hash)) throw new Error('Not a commit id.');
  const root = await rootOf(dir);
  const r = await git(root, ['show', '--format=', '--first-parent', '-m', '--no-ext-diff', '--no-textconv', hash, '--', ':(literal,top)' + String(file || '')]);
  return { patch: r.out.slice(0, MAX_PATCH), truncated: r.out.length > MAX_PATCH };
}
module.exports = { log, detail, patch, parseLog, markCopies };
