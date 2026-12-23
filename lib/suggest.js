// Reply suggestions: clickable answers when an agent asks something, and a Tab-to-fill prediction, from one quick
// Haiku call per finished agent turn (the page asks only when the agent is idle). Each turn is asked about once:
// answers are cached by turn (kept across restarts, latest CACHE_MAX), at most MAX_RUNNING calls run at once, and
// none start while the kill switch holds the agents.
'use strict';
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { writeJsonAtomic, readJson } = require('./persist');

const CACHE_MAX = 300, MAX_RUNNING = 2, TIMEOUT = 30000, RETRY_AFTER = 10 * 60000;
const EMPTY = { options: [], next: '' };

const promptFor = (userText, agentText) => `You suggest replies for a person chatting with an AI coding agent. Reply with ONLY a JSON object: {"options": [...], "next": "..."}.
- options: if the agent's last message ends by asking the person something (a question or a choice), give 2-3 short replies they would likely click, each under 45 characters, most likely first. Otherwise [].
- next: the single most likely next message the person would type, under 100 characters, in their voice; "" if unclear.

THE PERSON'S LAST MESSAGE:
${String(userText).slice(-1500)}

THE AGENT'S LAST MESSAGE:
${String(agentText).slice(-3500)}`;

// the CLI's --output-format json reply -> { options, next, cost }
function parseReply(out) {
  const r = JSON.parse(out); const m = String(r.result || '').match(/\{[\s\S]*\}/); const j = m ? JSON.parse(m[0]) : {};
  return { options: (Array.isArray(j.options) ? j.options : []).filter(x => typeof x === 'string' && x.trim()).slice(0, 3).map(x => x.trim().slice(0, 60)),
    next: typeof j.next === 'string' ? j.next.trim().slice(0, 140) : '', cost: r.total_cost_usd };
}

// opts: { dataDir, findClaude: () => bin|null, held: () => bool, run?: (bin, prompt, cwd) => Promise<stdout>, saveDelay? } (run, saveDelay: tests)
function create({ dataDir, findClaude, held, run = runClaude, saveDelay = 2000 }) {
  const dir = path.join(dataDir, 'suggest'); fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'cache.json');
  let saved = {}; try { saved = readJson(file, {}) || {}; } catch (e) { console.error('Reply suggestion cache not loaded:', e.message); }
  const cache = new Map(Object.entries(saved)); const running = new Map(); const failed = new Map(); /* key -> { at, error } */ const queue = []; let active = 0; let saveTimer = null;
  const save = () => { clearTimeout(saveTimer); saveTimer = setTimeout(() => { try { writeJsonAtomic(file, Object.fromEntries(cache), { indent: 0 }); } catch (e) { console.error('Reply suggestion cache not saved:', e.message); } }, saveDelay); saveTimer.unref?.(); };
  const remember = (key, r) => { cache.set(key, r); while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value); save(); };
  const slot = () => active < MAX_RUNNING ? (active++, Promise.resolve()) : new Promise(res => queue.push(res));
  const release = () => { const next = queue.shift(); if (next) next(); else active--; };

  // key: one agent turn (session, time, length); resolves to { options, next, cost? } or { ..., error } / { ..., held }
  function get(key, userText, agentText) {
    if (cache.has(key)) return Promise.resolve(cache.get(key));
    if (running.has(key)) return running.get(key);
    const f = failed.get(key); if (f && Date.now() - f.at < RETRY_AFTER) return Promise.resolve({ ...EMPTY, error: f.error });
    if (held()) return Promise.resolve({ ...EMPTY, held: true });
    const bin = findClaude(); if (!bin) return Promise.resolve(EMPTY);
    const p = slot().then(() => held() ? { ...EMPTY, held: true } : run(bin, promptFor(userText, agentText), dir).then(parseReply))
      .then(r => { if (!r.held) remember(key, r); return r; },
        e => { console.error('Reply suggestion failed:', e.message); failed.set(key, { at: Date.now(), error: e.message }); if (failed.size > CACHE_MAX) failed.delete(failed.keys().next().value); return { ...EMPTY, error: e.message }; }) // not saved: asked again after RETRY_AFTER
      .finally(() => { running.delete(key); release(); });
    running.set(key, p); return p;
  }
  return { get, size: () => cache.size };
}

function runClaude(bin, prompt, cwd) {
  return new Promise((resolve, reject) => {
    const p = spawn(bin, ['-p', '--model', 'haiku', '--output-format', 'json', '--no-session-persistence', '--tools', '', '--strict-mcp-config'], { cwd, windowsHide: true });
    let out = '', err = ''; const timer = setTimeout(() => { try { p.kill(); } catch {} }, TIMEOUT);
    p.stdout.on('data', d => out += d); p.stderr.on('data', d => { err = (err + d).slice(-500); }); p.stdin.on('error', () => {}); p.stdin.end(prompt);
    p.on('close', code => { clearTimeout(timer); code === 0 && out ? resolve(out) : reject(new Error(`claude exited ${code}${err ? ': ' + err.trim().split('\n').pop() : ''}`)); });
    p.on('error', e => { clearTimeout(timer); reject(e); });
  });
}

module.exports = { create, parseReply, promptFor, CACHE_MAX, MAX_RUNNING };
