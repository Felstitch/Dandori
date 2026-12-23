const test = require('node:test'); const assert = require('node:assert');
delete process.env.DANDORI_CPU_LIMIT; delete process.env.DANDORI_FAKE_CPU;
const C = require('../lib/cpulimit');
test('limit is kept between 10% and 90%', () => { assert.strictEqual(C.clampLimit(5), 10); assert.strictEqual(C.clampLimit(95), 90); assert.strictEqual(C.clampLimit('55'), 55); assert.strictEqual(C.clampLimit('x'), 50); });
test('a Dandori on another port (a sandbox) never limits agents', () => {
  let asked = 0; C.init({ port: 4417, binDir: '.', settings: () => ({ on: true, limit: 50 }), rootPids: () => { asked++; return [process.pid]; } });
  C.sync(); const s = C.status();
  assert.strictEqual(asked, 0); assert.strictEqual(s.running, false); assert.strictEqual(s.cpu, null);
  if (process.platform === 'win32') assert.strictEqual(s.inactive, true);
  C.stop();
});

// T67 P1: stopping an agent kills its background jobs even when the agent's own process has already ended by the time
// the helper hears about it (the host's taskkill can win the race). Windows only; the roots are this test's own
// throwaway processes, never real agents (DANDORI_CPU_LIMIT=force, port 4417, clean-up timer off).
test('killOwned kills what an ended agent left running, and nothing else', { skip: process.platform !== 'win32' && 'Windows only', timeout: 60000 }, async () => {
  const { spawn } = require('child_process'); const fs = require('fs'); const os = require('os'); const path = require('path');
  const alive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const until = async (fn, ms) => { const end = Date.now() + ms; while (Date.now() < end) { if (fn()) return true; await wait(200); } return fn(); };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dandori-cpu-test-')); const pidFile = path.join(dir, 'bg.pid');
  // the "agent": starts a background job that outlives it, then stays alive until killed
  const root = spawn(process.execPath, ['-e', `const c=require('child_process').spawn(process.execPath,['-e','setTimeout(()=>{},60000)'],{detached:true,stdio:'ignore',windowsHide:true});require('fs').writeFileSync(${JSON.stringify(pidFile)},String(c.pid));c.unref();setTimeout(()=>{},60000)`], { stdio: 'ignore', windowsHide: true });
  const bystander = spawn(process.execPath, ['-e', 'setTimeout(()=>{},60000)'], { stdio: 'ignore', windowsHide: true });
  let roots = [root.pid]; let bg = null;
  process.env.DANDORI_CPU_LIMIT = 'force';
  try {
    C.init({ port: 4417, binDir: path.join(__dirname, '..', 'lib'), dataDir: dir, settings: () => ({ on: false, limit: 50, cleanup: false }), rootPids: () => roots });
    C.sync();
    assert.ok(await until(() => fs.existsSync(pidFile), 10000)); bg = Number(fs.readFileSync(pidFile, 'utf8'));
    assert.ok(await until(() => (C.status().owned || 0) >= 1, 20000), 'the helper tracks the background job: ' + JSON.stringify(C.status()));
    root.kill(); await until(() => !alive(root.pid), 5000); roots = []; C.sync(); await wait(1200); // the root is gone before the stop arrives
    assert.ok(alive(bg), 'clean-up is off, so the job is still running');
    assert.strictEqual(C.killOwned(root.pid), true);
    assert.ok(await until(() => !alive(bg), 8000), 'the background job was killed');
    assert.ok(alive(bystander.pid), 'a process the agent did not start is untouched');
  } finally {
    delete process.env.DANDORI_CPU_LIMIT; C.stop();
    try { root.kill(); } catch {} try { bystander.kill(); } catch {} if (bg && alive(bg)) try { process.kill(bg); } catch {}
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  }
});
