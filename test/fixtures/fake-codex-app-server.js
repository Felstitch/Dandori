// A stand-in for `codex app-server` in tests: speaks the same newline-delimited JSON-RPC.
// Started by the host as `<node> app-server` from a folder holding a copy of this file named
// "app-server". Records what it receives to fake-codex.log (one JSON object per line).
const fs = require('fs');
const path = require('path');
const LOG = path.join(process.cwd(), 'fake-codex.log');
const rec = o => fs.appendFileSync(LOG, JSON.stringify(o) + '\n');
rec({ started: true, env: { CODEX_HOME: process.env.CODEX_HOME || null, OPENAI_API_KEY: process.env.OPENAI_API_KEY || null } });
const out = m => process.stdout.write(JSON.stringify(m) + '\n');
const note = (method, params) => out({ method, params });
let thread = 'thr-' + Date.now(), turnN = 0, waiting = null;
function runTurn(turnId) {
  note('turn/started', { threadId: thread, turn: { id: turnId, status: 'inProgress', items: [] } });
  note('item/started', { threadId: thread, turnId, item: { type: 'commandExecution', id: 'cmd-1', command: 'npm test', cwd: process.cwd(), status: 'inProgress', commandActions: [], aggregatedOutput: null, exitCode: null } });
  waiting = { turnId };
  out({ id: 'srv-1', method: 'item/commandExecution/requestApproval', params: { threadId: thread, turnId, itemId: 'cmd-1', startedAtMs: Date.now(), command: 'npm test', cwd: process.cwd(), reason: 'run the tests' } });
}
function finishTurn(turnId, decision) {
  const ok = decision === 'accept' || decision === 'acceptForSession';
  note('item/completed', { threadId: thread, turnId, item: { type: 'commandExecution', id: 'cmd-1', command: 'npm test', cwd: process.cwd(), status: ok ? 'completed' : 'declined', aggregatedOutput: ok ? '13 passing' : null, exitCode: ok ? 0 : null } });
  note('turn/plan/updated', { threadId: thread, turnId, explanation: null, plan: [{ step: 'Run tests', status: 'completed' }, { step: 'Report', status: 'inProgress' }] });
  note('item/completed', { threadId: thread, turnId, item: { type: 'agentMessage', id: 'msg-1', text: ok ? 'Tests pass.' : 'You declined.' } });
  note('turn/completed', { threadId: thread, turn: { id: turnId, status: 'completed', items: [] } });
}
let buf = '';
process.stdin.on('data', d => {
  buf += d; const ls = buf.split('\n'); buf = ls.pop();
  for (const l of ls) {
    if (!l.trim()) continue; const m = JSON.parse(l); rec({ in: m });
    if (m.method === 'initialize') out({ id: m.id, result: { userAgent: 'fake', codexHome: process.env.CODEX_HOME } });
    else if (m.method === 'thread/start') out({ id: m.id, result: { thread: { id: thread }, model: m.params.model || 'fake-model', reasoningEffort: null } });
    else if (m.method === 'thread/resume') { thread = m.params.threadId; out({ id: m.id, result: { thread: { id: thread }, model: 'fake-model', reasoningEffort: null } }); }
    else if (m.method === 'turn/start') { const turnId = 'turn-' + (++turnN); out({ id: m.id, result: { turn: { id: turnId, status: 'inProgress', items: [] } } }); runTurn(turnId); }
    else if (m.method === 'turn/interrupt') { out({ id: m.id, result: {} }); if (waiting) { note('serverRequest/resolved', { threadId: thread, requestId: 'srv-1' }); note('turn/completed', { threadId: thread, turn: { id: waiting.turnId, status: 'interrupted', items: [] } }); waiting = null; } }
    else if (m.id === 'srv-1' && m.result) { const w = waiting; waiting = null; if (w) finishTurn(w.turnId, m.result.decision); }
  }
});
