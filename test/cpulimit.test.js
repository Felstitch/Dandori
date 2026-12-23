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
