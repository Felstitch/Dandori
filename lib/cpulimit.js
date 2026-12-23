// Agent processes (Windows): containment, clean-up, the kill switch and the CPU limit.
// - Containment: every process an agent starts is recorded with the agent that owns it, also after its parent has
//   ended (background loops, wrappers, game and test processes they launch later).
// - Clean-up: when an agent's own process ends (stopped, crashed, closed in the Claude app), whatever it left running
//   is killed after a short grace period (setting: cpu.cleanup, on by default).
// - Stop: stopping an agent kills everything it owns (killOwned); the kill switch kills every tracked process (killAll).
// - CPU limit: agent processes go into job objects with a hard CPU cap, a share of the whole PC that all agents share
//   (a process joins the first job that accepts it; a new job is made only when none does), and get below-normal
//   priority (setting: cpu.on, cpu.limit).
// - Stop after the agent's own process has ended: the helper remembers each root's start time while it owns processes.
// The work is done by lib/cpu-helper.ps1 (copied to <data>/bin); this module keeps it running and tells it which
// processes are agents. Elsewhere the feature reports itself unsupported and does nothing.
const { spawn } = require('child_process'); const path = require('path');

const SUPPORTED = process.platform === 'win32';
// Only the main Dandori (port 4317) touches agent processes: a sandbox on another port sees the same Claude sessions
// and must never move or kill the user's real agents. DANDORI_CPU_LIMIT=force runs it anyway (tests, with your own
// test processes as roots); DANDORI_FAKE_CPU=1 reports made-up figures without touching any process (screenshots).
const FAKE = !!process.env.DANDORI_FAKE_CPU;
const ACTIVE = () => SUPPORTED && !FAKE && (process.env.DANDORI_CPU_LIMIT === 'force' || deps.port === 4317);
const CLEANUP_SECONDS = 10;
let deps = null; let helper = null; let last = null; let sent = {}; let restartAt = 0; let timer = null;

function cfg() { const c = deps.settings() || {}; return { on: c.on !== false, limit: clampLimit(c.limit), cleanup: c.cleanup !== false }; }
function clampLimit(v) { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.max(10, Math.min(90, n)) : 50; }

function start() {
  if (helper || Date.now() < restartAt) return;
  const ps = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  helper = spawn(ps, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(deps.binDir || __dirname, 'cpu-helper.ps1')], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  sent = {}; let buf = '';
  helper.stdout.on('data', d => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1); try { if (l) last = { ...JSON.parse(l), at: Date.now() }; } catch {} } });
  helper.stderr.on('data', d => { last = { ...(last || {}), error: String(d).trim().slice(0, 200) }; });
  helper.on('exit', () => { helper = null; restartAt = Date.now() + 10000; });
  helper.on('error', e => { last = { error: e.message }; helper = null; restartAt = Date.now() + 60000; });
  helper.stdin.on('error', () => {});
  helper.unref(); for (const s of [helper.stdin, helper.stdout, helper.stderr]) s.unref && s.unref(); // never keeps Dandori from exiting
  send(`name Dandori-agents-${deps.port}`);
  if (deps.dataDir) send(`state ${path.join(deps.dataDir, 'agent-processes.txt')}`);
}
function send(line) { if (helper && helper.stdin.writable) helper.stdin.write(line + '\n'); }
function sendOnce(key, line) { if (sent[key] !== line) { send(line); sent[key] = line; } }

function sync() {
  if (!ACTIVE()) return;
  const c = cfg();
  const roots = [...new Set(deps.rootPids().filter(p => Number.isInteger(p) && p > 0 && p !== process.pid))].sort((a, b) => a - b).join(',');
  start(); if (!helper) return;
  const protect = [process.pid, process.ppid, ...(deps.protectPids ? deps.protectPids() : [])].filter(p => Number.isInteger(p) && p > 0);
  sendOnce('protect', `protect ${[...new Set(protect)].join(',')}`);
  sendOnce('limit', `limit ${c.on ? c.limit : 0}`);
  sendOnce('autokill', `autokill ${c.cleanup ? CLEANUP_SECONDS : 0}`);
  sendOnce('roots', `roots ${roots}`);
}
// Kill everything the agent with this root process started (the root itself is stopped by its owner: the host or taskkill).
function killOwned(pid) { if (!ACTIVE() || !Number.isInteger(pid) || pid <= 0) return false; sync(); send(`kill ${pid}`); return !!helper; }
// The kill switch: every tracked process and every agent root, repeated for 10 s to catch anything that respawns.
function killAll() { if (!ACTIVE()) return false; sync(); send('killall'); return !!helper; }

function status() {
  const c = cfg();
  if (FAKE) return { supported: true, on: c.on, limit: c.limit, cleanup: c.cleanup, running: true, cpu: c.on ? Math.min(31, c.limit) : null, processes: c.on ? 12 : null, groups: 1, failed: 0, owned: 46, orphans: 0, killed: 0, error: null };
  if (!ACTIVE()) return { supported: SUPPORTED, inactive: true, on: c.on, limit: c.limit, cleanup: c.cleanup, running: false, cpu: null, processes: null, groups: null, failed: null, owned: null, orphans: null, killed: null, error: null };
  const fresh = last && last.at && Date.now() - last.at < 10000;
  return { supported: SUPPORTED, on: c.on, limit: c.limit, cleanup: c.cleanup, running: !!helper,
    cpu: c.on && fresh && last.cpu != null ? last.cpu : null, processes: c.on && fresh ? last.procs : null,
    groups: c.on && fresh ? last.jobs : null, failed: c.on && fresh ? last.failed : null,
    owned: fresh ? last.owned : null, orphans: fresh ? last.orphans : null, killed: fresh ? last.killed : null, error: last && last.error || null };
}

function init(d) {
  deps = d; if (!ACTIVE()) return;
  timer = setInterval(() => { try { sync(); } catch {} }, 3000); timer.unref();
  setTimeout(() => { try { sync(); } catch {} }, 1500).unref();
}
function stop() { if (timer) clearInterval(timer); if (helper) { try { helper.stdin.end(); } catch {} } }

module.exports = { init, sync, status, stop, clampLimit, killOwned, killAll, SUPPORTED, CLEANUP_SECONDS };
