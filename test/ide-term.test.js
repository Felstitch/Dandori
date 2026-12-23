// Terminal lifecycle (lib/ide.js): every process a workspace terminal starts ends when the terminal does, whether the
// page goes away, the shell exits by itself, or the server quits. Real ptys, so Windows only (where the conhost
// quirk lives) and only when node-pty is installed. Each case runs test/fixtures/ide-term-server.js in its own process.
const test = require('node:test'); const assert = require('node:assert');
const fs = require('fs'); const os = require('os'); const path = require('path'); const { execFile } = require('child_process');

let pty = true; try { require('@lydell/node-pty'); } catch { pty = false; }
const skip = process.platform !== 'win32' ? 'Windows only' : !pty ? 'node-pty is not installed' : false;
const FIXTURE = path.join(__dirname, 'fixtures', 'ide-term-server.js');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dandori-ide-term-'));
const run = (mode, n) => new Promise((resolve, reject) => execFile(process.execPath, [FIXTURE, root, mode, String(n)], { timeout: 60000, windowsHide: true }, (e, out, err) => {
  if (e) return reject(new Error(`${mode} ${n}: ${err || e.message}`)); resolve(JSON.parse(String(out).trim().split('\n').pop()));
}));
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
const gone = async (pids, ms = 5000) => { const end = Date.now() + ms; while (Date.now() < end && pids.some(alive)) await new Promise(r => setTimeout(r, 200)); return pids.filter(alive); };
test.after(() => { try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); } catch {} }); // shells may still hold it briefly

test('closing the page ends every terminal and what runs in it', { skip }, async () => {
  const r = await run('close', 2);
  assert.strictEqual(r.children.length, 2);
  assert.deepStrictEqual(await gone(r.children), [], 'processes started in the terminals are still running');
  assert.deepStrictEqual(r.conhosts, [], 'a pseudoconsole host was left behind');
});
// regression: with several terminals opened at once only a lone new conhost was ever matched, so these leaked
test('shells that exit by themselves leave no conhost behind, also when several terminals opened together', { skip }, async () => {
  const r = await run('selfexit', 3);
  assert.deepStrictEqual(r.conhosts, [], 'conhost.exe processes were left behind');
});
test('quitting the server ends what runs in its terminals', { skip }, async () => {
  const r = await run('exit', 1);
  assert.deepStrictEqual(await gone(r.children), [], 'a process started in a terminal outlived the server');
});
