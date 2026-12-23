const test = require('node:test'); const assert = require('node:assert');
const fs = require('fs'); const os = require('os'); const path = require('path');
const { hookCommand } = require('../lib/node-runtime');
const viaElectron = { command: 'C:\\Apps\\Dandori\\Dandori.exe', env: { ELECTRON_RUN_AS_NODE: '1' }, viaElectron: true };

test('with a system Node the hook command runs it directly', () => {
  assert.strictEqual(hookCommand(os.tmpdir(), 'C:\\x\\hook.js', { command: 'C:\\node\\node.exe', env: {}, viaElectron: false }), '"C:\\node\\node.exe" "C:\\x\\hook.js"');
});
// regression: /api/state builds the setup status on every poll, and each call rewrote the wrapper file
test('the Electron wrapper is written once, and again only when it is missing', { skip: process.platform !== 'win32' && 'Windows wrapper' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dandori-rt-')); const w = path.join(dir, 'dandori-node.cmd');
  try {
    assert.strictEqual(hookCommand(dir, 'h.js', viaElectron), `"${w}" "h.js"`);
    assert.match(fs.readFileSync(w, 'utf8'), /set ELECTRON_RUN_AS_NODE=1\r\n"C:\\Apps\\Dandori\\Dandori.exe" %\*/);
    const past = new Date(Date.now() - 60000); fs.utimesSync(w, past, past); const at = fs.statSync(w).mtimeMs;
    for (let i = 0; i < 5; i++) hookCommand(dir, 'h.js', viaElectron);
    assert.strictEqual(fs.statSync(w).mtimeMs, at, 'the wrapper was rewritten');
    fs.rmSync(w); hookCommand(dir, 'h.js', viaElectron); assert.ok(fs.existsSync(w), 'a deleted wrapper was not restored');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
