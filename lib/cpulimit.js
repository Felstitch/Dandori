// Agent CPU limit (Windows): every agent process, and everything it starts (test runners, compilers, game
// builds), shares one hard CPU cap, a percentage of the whole PC, and runs at below-normal priority.
// The work is done by lib/cpu-helper.ps1 (Windows job objects); this module keeps it running and tells it
// which processes are agents. Elsewhere the feature reports itself unsupported and does nothing.
const { spawn } = require('child_process'); const path = require('path');

const SUPPORTED = process.platform === 'win32';
// Only the main Dandori (port 4317) limits agents: a sandbox on another port sees the same Claude sessions
// and must never move the user's real agents. DANDORI_CPU_LIMIT=force runs it anyway (tests);
// DANDORI_FAKE_CPU=1 reports made-up figures without touching any process (screenshots).
const FAKE = !!process.env.DANDORI_FAKE_CPU;
const ACTIVE = () => SUPPORTED && !FAKE && (process.env.DANDORI_CPU_LIMIT === 'force' || deps.port === 4317);
let deps = null; let helper = null; let last = null; let sentRoots = ''; let sentLimit = null; let restartAt = 0; let timer = null;

function cfg() { const c = deps.settings() || {}; return { on: c.on !== false, limit: clampLimit(c.limit) }; }
function clampLimit(v) { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.max(10, Math.min(90, n)) : 50; }

function start() {
  if (helper || Date.now() < restartAt) return;
  const ps = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  helper = spawn(ps, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(deps.binDir || __dirname, 'cpu-helper.ps1')], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  sentRoots = ''; sentLimit = null; let buf = '';
  helper.stdout.on('data', d => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1); try { if (l) last = { ...JSON.parse(l), at: Date.now() }; } catch {} } });
  helper.stderr.on('data', d => { last = { ...(last || {}), error: String(d).trim().slice(0, 200) }; });
  helper.on('exit', () => { helper = null; restartAt = Date.now() + 10000; });
  helper.on('error', e => { last = { error: e.message }; helper = null; restartAt = Date.now() + 60000; });
  helper.stdin.on('error', () => {});
  helper.unref(); for (const s of [helper.stdin, helper.stdout, helper.stderr]) s.unref && s.unref(); // never keeps Dandori from exiting
  helper.stdin.write(`name Dandori-agents-${deps.port}\n`);
}
function send(line) { if (helper && helper.stdin.writable) helper.stdin.write(line + '\n'); }

function sync() {
  if (!ACTIVE()) return;
  const c = cfg();
  if (!c.on) { if (helper) { send('limit 0'); sentLimit = 0; } return; } // processes already in the job stay there, uncapped
  const roots = [...new Set(deps.rootPids().filter(p => Number.isInteger(p) && p > 0 && p !== process.pid))].sort((a, b) => a - b).join(',');
  if (!roots && !helper) return; // nothing to cap yet
  start(); if (!helper) return;
  if (sentLimit !== c.limit) { send(`limit ${c.limit}`); sentLimit = c.limit; }
  if (roots !== sentRoots) { send(`roots ${roots}`); sentRoots = roots; }
}

function status() {
  const c = cfg();
  if (FAKE) return { supported: true, on: c.on, limit: c.limit, running: c.on, cpu: c.on ? Math.min(31, c.limit) : null, processes: c.on ? 12 : null, groups: 1, failed: 0, error: null };
  if (!ACTIVE()) return { supported: SUPPORTED, inactive: true, on: c.on, limit: c.limit, running: false, cpu: null, processes: null, groups: null, failed: null, error: null };
  const fresh = last && last.at && Date.now() - last.at < 10000;
  return { supported: SUPPORTED, on: c.on, limit: c.limit, running: !!helper,
    cpu: c.on && fresh && last.cpu != null ? last.cpu : null, processes: c.on && fresh ? last.procs : null,
    groups: c.on && fresh ? last.jobs : null, failed: c.on && fresh ? last.failed : null, error: last && last.error || null };
}

function init(d) {
  deps = d; if (!ACTIVE()) return;
  timer = setInterval(() => { try { sync(); } catch {} }, 3000); timer.unref();
  setTimeout(() => { try { sync(); } catch {} }, 1500).unref();
}
function stop() { if (timer) clearInterval(timer); if (helper) { try { helper.stdin.end(); } catch {} } }

module.exports = { init, sync, status, stop, clampLimit, SUPPORTED };
