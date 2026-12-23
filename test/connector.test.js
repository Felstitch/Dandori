const test = require('node:test'); const assert = require('node:assert');
const fs = require('fs'); const os = require('os'); const path = require('path'); const http = require('http');
process.env.DEVBOARD_FAKE_TAILSCALE = 'pc.example.ts.net'; // never touch the real Tailscale
process.env.DANDORI_CONNECTOR_PORT = '4498';
const C = require('../lib/connector');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'conn-'));
const sent = []; const toolCalls = [];
C.init({ dataDir: dir, port: 4499, version: 'test', tsBin: () => 'tailscale',
  agentTool: async a => { toolCalls.push(a); return a.tool === 'dandori_state' ? { projects: [] } : { id: 'T1' }; },
  deliver: async (sid, b) => { sent.push({ sid, text: b.text }); return { delivered: 'now' }; },
  findProject: h => /^trade/i.test(h) ? 'p1' : /^gis/i.test(h) ? 'p2' : null, projectNames: () => ['Trade Game', 'GIS Game'], projectName: p => p,
  leads: pid => pid === 'p1' ? [{ sessionId: 'lead-sid', name: 'Lead · Trade Game' }] : [] });

function post(p, body, method = 'POST') {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? '' : JSON.stringify(body);
    const r = http.request({ host: '127.0.0.1', port: 4498, path: p, method, headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } }, res => {
      let t = ''; res.on('data', c => t += c); res.on('end', () => resolve({ status: res.statusCode, body: t ? (() => { try { return JSON.parse(t); } catch { return t; } })() : null }));
    });
    r.on('error', reject); r.end(data);
  });
}

let mcp;
test('off by default: no listener', async () => { const s = await C.status(); assert.strictEqual(s.enabled, false); assert.strictEqual(s.maskedUrl, null); await assert.rejects(C.reveal()); await assert.rejects(post('/mcp/x', {})); });
test('enabling makes a secret address on the funnel port', async () => {
  const on = await C.enable(true); const s = await C.reveal();
  assert.match(s.url, /^https:\/\/pc\.example\.ts\.net:10000\/mcp\/[A-Za-z0-9_-]{32}$/);
  mcp = new URL(s.url).pathname; const secret = mcp.slice(5);
  // neither enabling nor the status carries the secret, only the public host and a masked address
  for (const r of [on, await C.status()]) { assert.ok(!JSON.stringify(r).includes(secret)); assert.strictEqual(r.host, 'pc.example.ts.net:10000'); assert.match(r.maskedUrl, /\/mcp\/•+$/); }
  assert.ok(!JSON.stringify(fs.readdirSync(dir)).includes('state'));
});
test('wrong or missing secret: bare 404', async () => {
  assert.strictEqual((await post('/mcp/wrong', { jsonrpc: '2.0', id: 1, method: 'tools/list' })).status, 404);
  assert.strictEqual((await post('/', {})).status, 404);
  assert.strictEqual((await post('/api/state', undefined, 'GET')).status, 404);
  assert.strictEqual((await post(mcp + 'x', {})).status, 404);
});
test('GET on the right address: 405', async () => assert.strictEqual((await post(mcp, undefined, 'GET')).status, 405));
test('initialize, notifications and tools/list', async () => {
  const i = await post(mcp, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't' } } });
  assert.strictEqual(i.body.result.serverInfo.name, 'dandori'); assert.ok(i.body.result.capabilities.tools);
  assert.strictEqual((await post(mcp, { jsonrpc: '2.0', method: 'notifications/initialized' })).status, 202);
  const l = await post(mcp, { jsonrpc: '2.0', id: 2, method: 'tools/list' });
  const names = l.body.result.tools.map(t => t.name);
  assert.ok(names.includes('message_lead') && names.includes('create_task'));
  for (const bad of ['start_agent', 'stop_agent', 'claim_files', 'update_task', 'resolve_issue']) assert.ok(!names.includes(bad), bad);
});
test('tools outside the list are refused', async () => {
  const r = await post(mcp, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'stop_agent', arguments: { agent: 'x' } } });
  assert.strictEqual(r.body.result.isError, true); assert.ok(!toolCalls.some(c => c.tool === 'stop_agent'));
});
test('message_lead reaches the project lead, marked as from the user', async () => {
  const r = await post(mcp, { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'message_lead', arguments: { project: 'trade', text: 'Add a harbour tax' } } });
  assert.strictEqual(r.body.result.isError, false); assert.match(r.body.result.content[0].text, /Lead · Trade Game/);
  assert.deepStrictEqual(sent, [{ sid: 'lead-sid', text: '[From the user, by voice through the Claude connector] Add a harbour tax' }]);
});
test('message_lead without a lead, or an unknown project, fails and sends nothing', async () => {
  const a = await post(mcp, { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'message_lead', arguments: { project: 'gis', text: 'x' } } });
  const b = await post(mcp, { jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'message_lead', arguments: { project: 'nope', text: 'x' } } });
  assert.strictEqual(a.body.result.isError, true); assert.match(a.body.result.content[0].text, /no lead/);
  assert.strictEqual(b.body.result.isError, true); assert.strictEqual(sent.length, 1);
});
test('board tools pass through; every call is logged', async () => {
  const r = await post(mcp, { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'create_task', arguments: { project: 'trade', title: 'Harbour tax' } } });
  assert.strictEqual(r.body.result.isError, false); assert.strictEqual(toolCalls.at(-1).tool, 'create_task');
  const log = (await C.status()).log; assert.ok(log.length >= 4); assert.strictEqual(log[0].tool, 'create_task'); assert.strictEqual(log[0].text, 'Harbour tax');
});
test('the call log never stores the address, even when a call contains it', async () => {
  await post(mcp, { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'log', arguments: { project: 'trade', text: `my address is https://pc.example.ts.net:10000${mcp}` } } });
  assert.ok(!fs.readFileSync(path.join(dir, 'connector-log.json'), 'utf8').includes(mcp.slice(5)));
  assert.match((await C.status()).log[0].text, /\[hidden\]/);
});
test('a rotation that cannot be saved fails and keeps the old address', async () => {
  const w = fs.writeFileSync; fs.writeFileSync = () => { throw new Error('disk full'); };
  try { await assert.rejects(C.rotate(), /disk full/); } finally { fs.writeFileSync = w; }
  assert.strictEqual((await post(mcp, { jsonrpc: '2.0', id: 8, method: 'ping' })).status, 200);
});
test('rotating the secret cuts off the old address', async () => {
  const r = await C.rotate(); assert.strictEqual(r.rotated, true); const s = await C.reveal(); assert.ok(!JSON.stringify(r).includes(new URL(s.url).pathname.slice(5))); const fresh = new URL(s.url).pathname; assert.notStrictEqual(fresh, mcp);
  assert.strictEqual((await post(mcp, { jsonrpc: '2.0', id: 8, method: 'ping' })).status, 404);
  assert.strictEqual((await post(fresh, { jsonrpc: '2.0', id: 8, method: 'ping' })).status, 200);
  mcp = fresh;
});
test('turning it off closes the listener', async () => { await C.enable(false); await new Promise(r => setTimeout(r, 50)); await assert.rejects(post(mcp, { jsonrpc: '2.0', id: 9, method: 'ping' })); fs.rmSync(dir, { recursive: true, force: true }); });
