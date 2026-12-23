// Runs Dandori on the D25 mock data (see make.js) on a sandbox port, with made-up agents.
//   node scripts/_qa/mock/run.js <mockDir> <port> [appDir]
// appDir: the checkout whose server.js and public/ to run (default: this checkout), so each agent can show its own
// branch. Uses fake Tailscale and fake CPU figures; never the live ports (4317/4319), ~/.devboard or ~/.claude.
// Each made-up agent gets a placeholder process (Dandori only lists agents whose process is alive); they exit
// when this script exits.
const fs = require('fs'); const path = require('path'); const { spawn } = require('child_process');
const [mockDir, portArg, appArg] = process.argv.slice(2);
if (!mockDir || !portArg) { console.error('usage: run.js <mockDir> <port> [appDir]'); process.exit(1); }
const port = Number(portArg); if ([4317, 4319, 4316].includes(port)) { console.error('Refusing a live port.'); process.exit(1); }
const mock = path.resolve(mockDir); const app = path.resolve(appArg || path.join(__dirname, '..', '..', '..'));
// each run gets its own copy of the board data and Claude folder (several sandboxes can share one mock; the git
// repositories are shared and only read)
const RUN = path.join(mock, `run-${port}`); fs.rmSync(RUN, { recursive: true, force: true });
fs.cpSync(path.join(mock, 'data'), path.join(RUN, 'data'), { recursive: true }); fs.cpSync(path.join(mock, 'claude'), path.join(RUN, 'claude'), { recursive: true });
const CLAUDE = path.join(RUN, 'claude'); const SESS = path.join(CLAUDE, 'sessions');
for (const f of fs.readdirSync(SESS)) fs.rmSync(path.join(SESS, f));
const agents = JSON.parse(fs.readFileSync(path.join(mock, 'agents.json'), 'utf8'));
const kids = [];
for (const a of agents) {
  const k = spawn(process.execPath, ['-e', `const p=${process.pid};setInterval(()=>{try{process.kill(p,0)}catch{process.exit(0)}},2000)`], { stdio: 'ignore', windowsHide: true });
  kids.push(k);
  fs.writeFileSync(path.join(SESS, k.pid + '.json'), JSON.stringify({ pid: k.pid, sessionId: a.sid, cwd: a.cwd, name: a.name, status: a.status, statusUpdatedAt: a.statusSince, updatedAt: a.statusSince, startedAt: a.startedAt, entrypoint: 'cli' }));
}
const env = { ...process.env, DANDORI_DIR: path.join(RUN, 'data'), CLAUDE_CONFIG_DIR: CLAUDE, PORT: String(port), DEVBOARD_HOST_PORT: String(port + 10),
  DEVBOARD_FAKE_TAILSCALE: 'mock-pc.example.ts.net', DANDORI_FAKE_CPU: '1', DANDORI_KILL_OTHERS: '1', // the mock's agents are placeholders, safe to stop
  DANDORI_CONNECTOR_PORT: String(port + 100) };
delete env.DANDORI_CPU_LIMIT;
const srv = spawn(process.execPath, [path.join(app, 'server.js')], { cwd: app, env, stdio: 'inherit' });
const end = () => { for (const k of kids) try { k.kill(); } catch {} try { srv.kill(); } catch {} process.exit(0); };
srv.on('exit', end); process.on('SIGINT', end); process.on('SIGTERM', end);
console.log(`Mock Dandori on http://127.0.0.1:${port} (app ${app}, ${agents.length} agents)`);
