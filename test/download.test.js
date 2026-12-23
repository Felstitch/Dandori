// lib/download.js against a local HTTP server (ephemeral port).
const test = require('node:test'); const assert = require('node:assert');
const fs = require('fs'); const os = require('os'); const path = require('path'); const http = require('http'); const crypto = require('crypto');
const { download } = require('../lib/download');

const body = crypto.randomBytes(3 * 1024 * 1024 + 17);
let server, base; const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dandori-dl-'));
test.before(() => new Promise(res => {
  server = http.createServer((req, res2) => {
    if (req.url === '/file') { res2.writeHead(200, { 'Content-Length': body.length }); return res2.end(body); }
    if (req.url === '/stall') { res2.writeHead(200, { 'Content-Length': body.length }); res2.write(body.subarray(0, 1000)); return; } // never finishes
    if (req.url === '/moved') { res2.writeHead(302, { Location: '/file' }); return res2.end(); }
    res2.writeHead(404); res2.end();
  }).listen(0, '127.0.0.1', () => { base = `http://127.0.0.1:${server.address().port}`; res(); });
}));
test.after(() => { server.closeAllConnections(); server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('downloads, follows redirects, reports progress and the SHA-256', async () => {
  const dest = path.join(dir, 'a.bin'); let last = null;
  const r = await download(base + '/moved', dest, { onProgress: (g, t) => { last = [g, t]; } });
  assert.strictEqual(r.bytes, body.length);
  assert.strictEqual(r.sha256, crypto.createHash('sha256').update(body).digest('hex'));
  assert.deepStrictEqual(fs.readFileSync(dest), body);
  assert.deepStrictEqual(last, [body.length, body.length]);
});
test('an HTTP error rejects and leaves no file', async () => {
  const dest = path.join(dir, 'b.bin');
  await assert.rejects(download(base + '/missing', dest), /Download failed \(404\)/);
  assert.ok(!fs.existsSync(dest));
});
// regression: a stalled transfer kept voice set-up "in progress" for good, which also refused every retry
test('a stalled transfer is stopped and leaves no partial file', async () => {
  const dest = path.join(dir, 'c.bin'); const t = Date.now();
  await assert.rejects(download(base + '/stall', dest, { idleMs: 300 }), /stalled/);
  assert.ok(Date.now() - t < 5000); assert.ok(!fs.existsSync(dest));
});
// regression: a write stream error had no listener, which crashes the whole server
test('a disk error rejects instead of crashing', async () => {
  await assert.rejects(download(base + '/file', path.join(dir, 'no', 'such', 'folder', 'd.bin')), /ENOENT/);
});
