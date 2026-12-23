// lib/voice.js settings: missing means a fresh set-up; an unreadable file is reported and kept, never replaced.
const test = require('node:test'); const assert = require('node:assert');
const fs = require('fs'); const os = require('os'); const path = require('path');
const voice = require('../lib/voice');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dandori-voice-')); voice.init(dir);
const file = path.join(dir, 'whisper', 'settings.json');
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
test('with no settings the defaults apply, and a model choice is saved', () => {
  const s = voice.status(); assert.strictEqual(s.model, 'base.en'); assert.strictEqual(s.installed, false);
  assert.strictEqual(voice.setModel('small.en').model, 'small.en');
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { model: 'small.en' });
  assert.throws(() => voice.setModel('huge'), /Unknown model/);
});
// regression: a settings file that did not parse read as empty, and the next save replaced it
test('an unreadable settings file is reported and not overwritten', () => {
  fs.writeFileSync(file, '{"model": "small.en", "version": "v1.7');
  assert.throws(() => voice.setModel('base'), e => e.code === 'UNREADABLE');
  assert.strictEqual(fs.readFileSync(file, 'utf8'), '{"model": "small.en", "version": "v1.7');
  assert.ok(fs.readdirSync(path.dirname(file)).some(f => f.startsWith('settings.json.corrupt-')), 'no copy was kept');
});
