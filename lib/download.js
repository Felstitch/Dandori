// Downloads a URL to a file, hashing it as it goes (voice set-up, app updates). One implementation so every
// download gets the same guarantees: write back-pressure (a large model never piles up in memory), errors from
// the network or the disk reject instead of crashing the process, a stalled transfer is stopped after `idleMs`
// without data, and a failed download leaves no partial file at `dest`.
'use strict';
const fs = require('fs');
const crypto = require('crypto');
const { Readable, Transform } = require('stream');
const { pipeline } = require('stream/promises');

const IDLE_MS = 60000;

// Resolves { sha256 (hex), bytes }. onProgress(received, total) is called as data arrives (total 0 when unknown).
async function download(url, dest, { headers = {}, onProgress = null, idleMs = IDLE_MS } = {}) {
  const ac = new AbortController(); let idle = null;
  const stall = () => { clearTimeout(idle); idle = setTimeout(() => ac.abort(new Error(`The download stalled (no data for ${Math.round(idleMs / 1000)} s).`)), idleMs); };
  stall();
  try {
    const r = await fetch(url, { headers: { 'User-Agent': 'Dandori', ...headers }, redirect: 'follow', signal: ac.signal });
    if (!r.ok || !r.body) throw new Error(`Download failed (${r.status}) for ${url}`);
    const total = Number(r.headers.get('content-length')) || 0; let bytes = 0;
    const hash = crypto.createHash('sha256');
    const meter = new Transform({ transform(chunk, enc, done) { stall(); hash.update(chunk); bytes += chunk.length; if (onProgress) onProgress(bytes, total); done(null, chunk); } });
    await pipeline(Readable.fromWeb(r.body), meter, fs.createWriteStream(dest), { signal: ac.signal });
    return { sha256: hash.digest('hex'), bytes };
  } catch (e) {
    try { fs.rmSync(dest, { force: true }); } catch {}
    throw ac.signal.aborted && ac.signal.reason instanceof Error ? ac.signal.reason : e;
  } finally { clearTimeout(idle); }
}

module.exports = { download, IDLE_MS };
