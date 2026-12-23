// Repeatable performance measurement of Dandori on the D25 mock (D48 telemetry).
//   node scripts/_qa/perf.js [--app <checkout>] [--mock <dir>] [--port 4544] [--idle 30] [--active 30] [--no-test] [--json <file>]
// --app: the checkout to measure (default: this one), so main and a branch can be compared with the same script.
// --mock: the mock data folder made by mock/make.js (default: $TEMP/d25mock). It is only read; mock/run.js copies the
// board data into <mock>/run-<port> for each run.
//
// What it measures, and how:
//   start-up        server process start (and perf.js spawning mock/run.js) to the first 200 from /api/state
//   /api/state      latency (20 sequential requests after warm-up: min, median, p95, max) and body size, uncompressed
//   idle            server CPU (% of one core) and memory over --idle seconds with no client
//   active          the same over --active seconds while a simulated page polls the way public/app.js does
//                   (/api/state every 2.5 s, plus /api/projects/<id> for one open project)
//   processes       the server's descendant processes at the end of each phase, by image name (the agent host too)
//   spawns          child processes started by the server and the agent host per minute, by command (git, powershell...)
//   tests           wall time and result of `npm test` in the checkout, run after the server has stopped
// CPU and memory come from inside each process (process.cpuUsage, process.memoryUsage), recorded by a small probe
// loaded with NODE_OPTIONS=--require; the probe also counts child_process calls. It writes one file a second and
// adds no other work. Numbers are measured; nothing is estimated.
// Never uses the live ports (4317/4319) or the live data folder.
const fs = require('fs'); const os = require('os'); const path = require('path'); const http = require('http');
const { spawn, spawnSync, execFileSync } = require('child_process');

const argv = process.argv.slice(2);
const opt = (name, def) => { const i = argv.indexOf('--' + name); return i < 0 ? def : (argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : true); };
const APP = path.resolve(opt('app', path.join(__dirname, '..', '..')));
const MOCK = path.resolve(opt('mock', path.join(process.env.TEMP || os.tmpdir(), 'd25mock')));
const PORT = Number(opt('port', 4544));
const IDLE_S = Number(opt('idle', 30)); const ACTIVE_S = Number(opt('active', 30));
const RUN_TESTS = !argv.includes('--no-test'); const JSON_OUT = opt('json', null);
const POLL_MS = 2500; // public/app.js: setInterval(poll, 2500)
const WARMUP_MS = 8000; // let start-up work (first git scans, host start) settle before the idle window

if ([4316, 4317, 4319].includes(PORT) || [4316, 4317, 4319].includes(PORT + 10)) { console.error('Refusing a live port.'); process.exit(1); }
if (!fs.existsSync(path.join(MOCK, 'agents.json'))) { console.error(`No mock at ${MOCK}. Make one with scripts/_qa/mock/make.js.`); process.exit(1); }
if (!fs.existsSync(path.join(APP, 'server.js'))) { console.error(`No server.js in ${APP}.`); process.exit(1); }

// ---- the probe, loaded into every node process the run starts (run.js, server, host, placeholders) ----
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), `dandori-perf-${PORT}-`));
const PROBE = path.join(WORK, 'probe.js');
fs.writeFileSync(PROBE, `
const fs = require('fs'); const path = require('path'); const cp = require('child_process');
const script = path.basename(process.argv[1] || '');
const role = script === 'server.js' ? 'server' : script === 'agent-host.js' ? 'host' : null;
if (role) {
  const OUT = process.env.DANDORI_PERF_DIR; const spawns = {};
  const name = (cmd, shell) => { let c = String(cmd || '').trim(); if (shell || /\\s/.test(c) && !/^[a-z]:\\\\/i.test(c)) c = c.split(/\\s+/)[0];
    return path.basename(c.replace(/^"|"$/g, '')).toLowerCase().replace(/\\.(exe|cmd|bat)$/, ''); };
  const count = n => { spawns[n] = (spawns[n] || 0) + 1; };
  for (const fn of ['spawn', 'spawnSync', 'execFile', 'execFileSync', 'fork']) { const o = cp[fn]; cp[fn] = function (cmd, a, b) { count(fn === 'fork' ? 'node' : name(cmd, (Array.isArray(a) ? b : a)?.shell)); return o.apply(this, arguments); }; }
  for (const fn of ['exec', 'execSync']) { const o = cp[fn]; cp[fn] = function (cmd) { count(name(cmd, true)); return o.apply(this, arguments); }; }
  const startedAt = Date.now() - process.uptime() * 1000;
  const write = () => { try { const m = process.memoryUsage(); const c = process.cpuUsage();
    fs.writeFileSync(path.join(OUT, role + '-' + process.pid + '.json'), JSON.stringify({ role, pid: process.pid, startedAt, at: Date.now(), cpuUs: c.user + c.system, rss: m.rss, heapUsed: m.heapUsed, spawns })); } catch {} };
  write(); setInterval(write, 1000).unref();
}
`);

const sleep = ms => new Promise(r => setTimeout(r, ms));
function get(p) {
  return new Promise((resolve, reject) => {
    const t = process.hrtime.bigint();
    const req = http.get({ host: '127.0.0.1', port: PORT, path: p, timeout: 15000 }, res => {
      const chunks = []; res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, ms: Number(process.hrtime.bigint() - t) / 1e6, bytes: Buffer.concat(chunks).length, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject); req.on('timeout', () => req.destroy(new Error('timeout')));
  });
}
const readProbes = () => fs.readdirSync(WORK).filter(f => f.endsWith('.json')).map(f => { try { return JSON.parse(fs.readFileSync(path.join(WORK, f), 'utf8')); } catch { return null; } }).filter(Boolean);
const probe = role => readProbes().filter(p => p.role === role).sort((a, b) => b.at - a.at)[0] || null;
const fresh = async (role, after) => { for (let i = 0; i < 30; i++) { const p = probe(role); if (p && p.at > after) return p; await sleep(200); } return probe(role); };
const sumSpawns = list => { const out = {}; for (const p of list) for (const [k, v] of Object.entries(p?.spawns || {})) out[k] = (out[k] || 0) + v; return out; };
const diff = (b, a) => { const out = {}; for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) { const d = (b[k] || 0) - (a[k] || 0); if (d) out[k] = d; } return out; };
const perMin = (counts, s) => Object.fromEntries(Object.entries(counts).sort((x, y) => y[1] - x[1]).map(([k, v]) => [k, +(v * 60 / s).toFixed(1)]));
const pct = (arr, q) => { const s = [...arr].sort((a, b) => a - b); return +s[Math.min(s.length - 1, Math.floor(q * s.length))].toFixed(1); };
const mb = b => +(b / 1048576).toFixed(1);

function processTree(rootPid) {
  if (process.platform !== 'win32') { // ps on Linux/macOS
    const rows = execFileSync('ps', ['-A', '-o', 'pid=,ppid=,comm='], { encoding: 'utf8' }).trim().split('\n').map(l => l.trim().split(/\s+/));
    return tree(rows.map(([pid, ppid, ...n]) => ({ pid: +pid, ppid: +ppid, name: path.basename(n.join(' ')) })), rootPid);
  }
  const out = execFileSync('powershell', ['-NoProfile', '-Command', 'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId) $($_.Name)" }'], { encoding: 'utf8', windowsHide: true });
  return tree(out.trim().split(/\r?\n/).map(l => { const [pid, ppid, ...n] = l.trim().split(' '); return { pid: +pid, ppid: +ppid, name: n.join(' ') }; }), rootPid);
}
function tree(rows, rootPid) {
  const kids = new Map(); for (const r of rows) { if (!kids.has(r.ppid)) kids.set(r.ppid, []); kids.get(r.ppid).push(r); }
  const found = []; const walk = pid => { for (const k of kids.get(pid) || []) { if (k.pid === pid) continue; found.push(k); walk(k.pid); } }; walk(rootPid);
  return found;
}
const byName = list => { const out = {}; for (const p of list) out[p.name] = (out[p.name] || 0) + 1; return out; };
// the server's descendants, plus the agent host and its descendants (the host is detached, but on Windows its parent
// id still names the server)
function serverProcs() {
  const s = probe('server'); if (!s) return null;
  const list = processTree(s.pid); const h = probe('host');
  if (h && !list.some(p => p.pid === h.pid)) list.push({ pid: h.pid, name: 'node.exe (host)' }, ...processTree(h.pid));
  return { total: list.length, byName: byName(list) };
}

async function phase(label, seconds, client) {
  const roles = ['server', 'host'];
  const before = Object.fromEntries(roles.map(r => [r, probe(r)])); const t0 = Date.now();
  let samples = []; const stop = { v: false };
  const rssPeak = { server: 0 }; const watch = setInterval(() => { const s = probe('server'); if (s) rssPeak.server = Math.max(rssPeak.server, s.rss); }, 1000);
  const loop = client ? client(stop, samples) : null;
  await sleep(seconds * 1000); stop.v = true; await loop; clearInterval(watch);
  const after = {}; for (const r of roles) after[r] = before[r] ? await fresh(r, t0 + seconds * 1000) : probe(r);
  const wall = (after.server.at - before.server.at) / 1000;
  const res = {
    seconds: +wall.toFixed(1),
    serverCpuPct: +((after.server.cpuUs - before.server.cpuUs) / 1e6 / wall * 100).toFixed(2),
    hostCpuPct: after.host && before.host ? +((after.host.cpuUs - before.host.cpuUs) / 1e6 / wall * 100).toFixed(2) : null,
    serverRssMb: mb(after.server.rss), serverRssPeakMb: mb(Math.max(rssPeak.server, after.server.rss)), serverHeapMb: mb(after.server.heapUsed),
    hostRssMb: after.host ? mb(after.host.rss) : null,
    spawnsPerMin: perMin(diff(sumSpawns(Object.values(after)), sumSpawns(Object.values(before))), wall),
    processes: serverProcs(),
  };
  if (samples.length) res.requests = { count: samples.length, medianMs: pct(samples, 0.5), p95Ms: pct(samples, 0.95) };
  console.log(`  ${label}: server CPU ${res.serverCpuPct}% of a core, RSS ${res.serverRssMb} MB; spawns/min ${JSON.stringify(res.spawnsPerMin)}`);
  return res;
}

async function main() {
  const result = { app: APP, branch: null, commit: null, mock: MOCK, port: PORT, node: process.version, platform: `${process.platform} ${os.release()}`, cpus: os.cpus().length, at: new Date().toISOString() };
  try { result.branch = execFileSync('git', ['-C', APP, 'rev-parse', '--abbrev-ref', 'HEAD'], { encoding: 'utf8' }).trim(); result.commit = execFileSync('git', ['-C', APP, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim(); } catch {}
  result.agents = JSON.parse(fs.readFileSync(path.join(MOCK, 'agents.json'), 'utf8')).length;
  console.log(`Measuring ${APP} (${result.branch} ${result.commit}) on the mock at ${MOCK}, port ${PORT}`);

  const log = fs.openSync(path.join(WORK, 'server.log'), 'w');
  const env = { ...process.env, DANDORI_PERF_DIR: WORK, NODE_OPTIONS: `${process.env.NODE_OPTIONS || ''} --require "${PROBE.replace(/\\/g, '/')}"`.trim() };
  const tSpawn = Date.now();
  const runner = spawn(process.execPath, [path.join(__dirname, 'mock', 'run.js'), MOCK, String(PORT), APP], { env, stdio: ['ignore', log, log], windowsHide: true });
  let stopped = false;
  const stopAll = () => {
    if (stopped) return; stopped = true;
    // the whole tree perf.js started: run.js, the server, the agent host, the placeholder agents, git children
    const pids = [runner.pid, probe('server')?.pid, probe('host')?.pid].filter(Boolean);
    for (const pid of pids) {
      if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
      else try { process.kill(pid, 'SIGKILL'); } catch {}
    }
  };
  process.on('SIGINT', () => { stopAll(); process.exit(130); });
  try {
    let first = null;
    for (let i = 0; i < 600 && !first; i++) { try { const r = await get('/api/state'); if (r.status === 200) first = r; } catch {} if (!first) await sleep(50); }
    if (!first) throw new Error('the server did not answer /api/state within 30 s; see ' + path.join(WORK, 'server.log'));
    const tFirst = Date.now(); const s = probe('server');
    result.startup = { fromServerStartMs: s ? Math.round(tFirst - s.startedAt) : null, fromLaunchMs: tFirst - tSpawn };
    console.log(`  start-up: ${result.startup.fromServerStartMs} ms from server start (${result.startup.fromLaunchMs} ms including mock set-up)`);

    await sleep(WARMUP_MS);
    const lat = []; let size = 0; let projectId = null;
    for (let i = 0; i < 20; i++) { const r = await get('/api/state'); lat.push(r.ms); size = r.bytes; if (!projectId) try { const j = JSON.parse(r.body); projectId = (j.projects || [])[0]?.id || null; } catch {} }
    result.state = { medianMs: pct(lat, 0.5), p95Ms: pct(lat, 0.95), minMs: pct(lat, 0), maxMs: pct(lat, 1), kb: +(size / 1024).toFixed(1) };
    console.log(`  /api/state: median ${result.state.medianMs} ms, p95 ${result.state.p95Ms} ms, ${result.state.kb} KB`);
    if (projectId) { const r = await get(`/api/projects/${projectId}`); result.project = { id: projectId, ms: +r.ms.toFixed(1), kb: +(r.bytes / 1024).toFixed(1) }; }

    result.idle = await phase('idle', IDLE_S, null);
    result.active = await phase('active', ACTIVE_S, (stop, samples) => (async () => {
      while (!stop.v) {
        const t = Date.now();
        try { samples.push((await get('/api/state')).ms); if (projectId) await get(`/api/projects/${projectId}`); } catch {}
        await sleep(Math.max(0, POLL_MS - (Date.now() - t)));
      }
    })());
  } finally { stopAll(); }
  await sleep(1500);

  if (RUN_TESTS) {
    const t = Date.now();
    const r = spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['test'], { cwd: APP, encoding: 'utf8', shell: process.platform === 'win32', windowsHide: true, env: { ...process.env, NODE_OPTIONS: process.env.NODE_OPTIONS || '' } });
    const out = (r.stdout || '') + (r.stderr || ''); const n = k => +((out.match(new RegExp(`^(?:#|ℹ) ${k} (\\d+)`, 'm')) || [])[1] || 0);
    result.tests = { wallMs: Date.now() - t, ok: r.status === 0, tests: n('tests'), pass: n('pass'), fail: n('fail') };
    console.log(`  npm test: ${result.tests.wallMs} ms, ${result.tests.pass}/${result.tests.tests} pass${result.tests.ok ? '' : ' (FAILED)'}`);
  }
  if (JSON_OUT) fs.writeFileSync(path.resolve(JSON_OUT), JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result, null, 2));
  try { fs.rmSync(WORK, { recursive: true, force: true }); } catch {}
}
main().catch(e => { console.error(e.message); process.exit(1); });
