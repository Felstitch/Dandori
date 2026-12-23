// Directive documents: the copies kept when a directive was imported (the complete text; the board may hold a
// shortened one) and the wording an edit replaced.
const fs = require('fs'); const path = require('path');

const COPY = /Dandori's copy: (.+?)\)\s*$/;
const STAMP = /^(\d{4})(\d\d)(\d\d)-(\d\d)(\d\d)(\d\d)-(.+)$/; // UTC, see keepDirectiveCopy in store.js
const stampAt = n => { const m = STAMP.exec(n); return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : null; };
function copyDir(dataDir, pid) { return path.join(dataDir, 'directives', String(pid).replace(/[^\w.-]/g, '_')); }

// Copies of the same document name are its imported versions, oldest first.
function copies(dataDir, pid, directive) {
  const m = COPY.exec(directive.body || ''); if (!m) return [];
  const name = path.basename(m[1].replace(/\\/g, '/')); const s = STAMP.exec(name); if (!s) return [];
  let files = []; try { files = fs.readdirSync(copyDir(dataDir, pid)); } catch { return []; }
  return files.filter(f => (STAMP.exec(f) || [])[7] === s[7]).sort().map(f => ({ id: 'file:' + f, name: s[7], at: stampAt(f), current: f === name }));
}
function readCopy(dataDir, pid, file) {
  if (file !== path.basename(file) || !STAMP.test(file)) throw new Error('No such document.');
  const f = path.join(copyDir(dataDir, pid), file); if (!fs.existsSync(f)) throw new Error('That copy is no longer on disk.');
  return fs.readFileSync(f, 'utf8');
}
function versions(dataDir, p, pid, id) {
  const d = p.directives.find(x => x.id === id); if (!d) throw new Error('No such directive');
  const edits = ((p.directiveRevs || {})[id] || []).map((r, i) => ({ id: 'rev:' + i, title: r.title, body: r.body, at: r.replacedAt, by: r.by }));
  return { edits, copies: copies(dataDir, pid, d) };
}
module.exports = { versions, readCopy, copies, stampAt };
