// File persistence used by the board store and the usage history: atomic JSON writes, reads that never mistake an
// unreadable file for an empty one, and append-only archives for records that leave a bounded list.
'use strict';
const fs = require('fs');
const path = require('path');

// Write to a temporary file, flush it to disk, then rename over the target: a crash leaves the old file or the new
// one, never a torn one.
function writeJsonAtomic(file, obj, { indent = 2, mode } = {}) {
  const tmp = file + '.tmp';
  const fd = fs.openSync(tmp, 'w', mode);
  try { fs.writeSync(fd, JSON.stringify(obj, null, indent)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  fs.renameSync(tmp, file);
}

// An unreadable file: the caller must not carry on as if it were empty, or its next save overwrites the user's data.
class UnreadableFile extends Error {
  constructor(file, cause, keptAt) {
    super(`${file} could not be read (${cause.code || cause.message})${keptAt ? `; a copy was kept at ${keptAt}` : ''}. Repair or remove it, then start Dandori again.`);
    this.code = 'UNREADABLE'; this.file = file; this.keptAt = keptAt || null; this.cause = cause;
  }
}
// A copy of a file that would not parse, so nothing done afterwards can lose it. One copy per version of the file.
function keepCorrupt(file) {
  try {
    const st = fs.statSync(file); const dest = `${file}.corrupt-${Math.round(st.mtimeMs)}`;
    if (!fs.existsSync(dest)) fs.copyFileSync(file, dest);
    return dest;
  } catch { return null; }
}
// Missing file: the fallback. Present but unreadable or not JSON: UnreadableFile (a parse failure keeps a copy).
function readJson(file, fallback) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return fallback; throw new UnreadableFile(file, e); }
  try { return JSON.parse(text); } catch (e) { throw new UnreadableFile(file, e, keepCorrupt(file)); }
}

// Records that drop out of a bounded in-file list go here, one JSON object per line, so trimming never deletes them.
function appendJsonl(file, records) {
  if (!records.length) return;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, records.map(r => JSON.stringify(r)).join('\n') + '\n');
}
// Every parseable line of a JSONL file ([] when missing). Lines that do not parse are counted, not thrown.
function readJsonl(file) {
  let text; try { text = fs.readFileSync(file, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return { records: [], bad: 0 }; throw e; }
  const records = []; let bad = 0;
  for (const l of text.split('\n')) { if (!l.trim()) continue; try { records.push(JSON.parse(l)); } catch { bad++; } }
  return { records, bad };
}

module.exports = { writeJsonAtomic, readJson, keepCorrupt, UnreadableFile, appendJsonl, readJsonl };
