// Usage history: limit samples recorded by the budget tick (lib/budget.js sampleRows), one JSON object per line in
// <data>/usage-history.jsonl. This module is the only one that reads or writes it. The file keeps the last KEEP_DAYS;
// older samples move to usage-history.archive.jsonl when the server starts, so trimming never deletes them.
'use strict';
const fs = require('fs');
const path = require('path');
const { appendJsonl, readJsonl } = require('./persist');

const KEEP_DAYS = 180;

function open(dataDir) {
  const file = path.join(dataDir, 'usage-history.jsonl');
  const archive = path.join(dataDir, 'usage-history.archive.jsonl');
  const read = () => { try { return readJsonl(file).records; } catch (e) { console.error('Usage history not read:', e.message); return []; } };

  // At start: move samples older than KEEP_DAYS to the archive and return the last sample of each limit, so a
  // restart does not record duplicates.
  function load(now = Date.now()) {
    const last = {}; let text;
    try { text = fs.readFileSync(file, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') console.error('Usage history not read:', e.message); return last; }
    const cut = now - KEEP_DAYS * 86400000; const keep = [], old = [];
    for (const l of text.split('\n')) {
      if (!l.trim()) continue;
      let x; try { x = JSON.parse(l); } catch { keep.push(l); continue; } // an unparseable line is left where it is
      if (x.at >= cut) { keep.push(l); last[x.row + '|' + x.key] = x; } else old.push(x);
    }
    if (old.length) {
      try {
        appendJsonl(archive, old); // archive first: if the rewrite then fails, a sample is in both files, never in neither
        const tmp = file + '.tmp'; fs.writeFileSync(tmp, keep.join('\n') + (keep.length ? '\n' : '')); fs.renameSync(tmp, file);
      } catch (e) { console.error('Usage history not trimmed:', e.message); }
    }
    return last;
  }
  function append(samples) {
    try { appendJsonl(file, samples); } catch (e) { console.error('Usage samples not recorded:', e.message); }
  }
  return { file, archive, load, append, samples: read };
}

module.exports = { open, KEEP_DAYS };
