// lib/secret.js: a key survives protect -> reveal, and the stored text is not the key (DPAPI on Windows).
const test = require('node:test'); const assert = require('node:assert');
const secret = require('../lib/secret');
test('a key round-trips, and on Windows is stored encrypted', async () => {
  const key = 'sk-test-ünï-' + Math.random().toString(36).slice(2);
  const box = await secret.protect(key);
  if (process.platform === 'win32') { assert.strictEqual(box.scheme, 'dpapi'); assert.ok(!box.data.includes('sk-test')); }
  assert.strictEqual(await secret.reveal(box), key);
});
test('nothing to store, or nothing stored, is refused with a message', async () => {
  await assert.rejects(secret.protect(''), /Nothing to store/);
  await assert.rejects(secret.reveal(null), /No key stored/);
  await assert.rejects(secret.reveal({ scheme: 'other', data: 'x' }), /Unknown key storage/);
});
