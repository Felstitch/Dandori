// Test fixture: lib/ide.js attached to a bare HTTP server, with one project rooted at argv[2].
//   node ide-term-server.js <root> <mode> [terminals]
// Opens [terminals] (default 1) terminals over the WebSocket at once and starts a long-running node child
// (sleeper.js) in each, then:
//   exit      prints {"children":[pids]} and leaves through process.exit(0), the way the desktop app quits
//   close     closes the WebSocket (the page went away), waits, prints {"children":[pids],"conhosts":[pids]}
//   selfexit  ends each shell from inside (`exit` after the child is stopped), waits, prints the same
// conhosts: conhost.exe processes still parented to this process (Windows), other than its own console host. Listens on an ephemeral port only.
const http = require('http'); const path = require('path'); const { execFileSync } = require('child_process');
const ide = require('../../lib/ide');
const [root, mode, nArg] = process.argv.slice(2); const N = Number(nArg) || 1;
const server = http.createServer((req, res) => { res.writeHead(404); res.end(); });
const ctx = { route: () => {}, server, G: () => ({ projects: [{ id: 'p', name: 'p', root }] }), appSettings: () => ({ ideMode: true }),
  liveAgents: () => [], authorizeUpgrade: () => ({ ok: true, remote: false }) };
ide.attach(ctx);
const conhosts = () => process.platform !== 'win32' ? [] : String(execFileSync('powershell.exe', ['-NoProfile', '-Command', `(Get-CimInstance Win32_Process -Filter "ParentProcessId=${process.pid} AND Name='conhost.exe'").ProcessId -join ','`], { windowsHide: true })).trim().split(',').filter(Boolean).map(Number);
const own = new Set(conhosts()); // this process's own console host, when started without a console
const report = o => process.stdout.write(JSON.stringify(o) + '\n', () => process.exit(0));
server.listen(0, '127.0.0.1', () => {
  const WebSocket = require('ws');
  const ws = new WebSocket(`ws://127.0.0.1:${server.address().port}/api/ide/term?pid=p`);
  const out = {}, children = {}, exited = new Set();
  const send = o => ws.send(JSON.stringify(o));
  ws.on('open', () => { for (let i = 1; i <= N; i++) send({ t: 'open', id: 't' + i, cols: 120, rows: 30 }); });
  ws.on('message', raw => {
    const m = JSON.parse(raw.toString());
    if (m.t === 'opened') send({ t: 'in', id: m.id, d: `& '${process.execPath}' '${path.join(__dirname, 'sleeper.js')}'\r` });
    else if (m.t === 'out') {
      out[m.id] = (out[m.id] || '') + m.d; const c = /CHILD=(\d+)/.exec(out[m.id]);
      if (!c || children[m.id]) return;
      children[m.id] = Number(c[1]);
      if (Object.keys(children).length < N) return;
      const kids = Object.values(children);
      if (mode === 'exit') report({ children: kids });
      else if (mode === 'close') { ws.close(); setTimeout(() => report({ children: kids, conhosts: conhosts().filter(c => !own.has(c)) }), 4000); }
      else if (mode === 'selfexit') for (const [id, pid] of Object.entries(children)) { try { process.kill(pid); } catch {} setTimeout(() => send({ t: 'in', id, d: 'exit\r' }), 500); }
    } else if (m.t === 'exit') {
      if (mode !== 'selfexit') { console.error('terminal exited early: ' + JSON.stringify(m)); process.exit(2); }
      exited.add(m.id); if (exited.size === N) setTimeout(() => report({ children: Object.values(children), conhosts: conhosts().filter(c => !own.has(c)) }), 4000);
    }
  });
  setTimeout(() => { console.error('timed out; terminal output: ' + JSON.stringify(out).slice(-800)); process.exit(3); }, 45000).unref();
});
