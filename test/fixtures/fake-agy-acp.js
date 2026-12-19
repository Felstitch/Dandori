// A stand-in for `agy acp` in tests: Agent Client Protocol over stdio. Started by the host as
// `<node> acp [flags]` from a folder holding a copy of this file named "acp". Records what it
// receives to fake-agy.log.
const fs = require('fs');
const path = require('path');
const LOG = path.join(process.cwd(), 'fake-agy.log');
const rec = o => fs.appendFileSync(LOG, JSON.stringify(o) + '\n');
rec({ started: true, argv: process.argv.slice(2) });
const out = m => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
const opts = cur => [{ id: 'model', currentValue: cur.model, options: [{ value: 'gemini-4-neon' }, { value: 'gemini-4-carbon' }] },
  { id: 'mode', currentValue: cur.mode, options: [{ value: 'default' }, { value: 'accept-edits' }, { value: 'auto' }, { value: 'plan' }] },
  { id: 'thought_level', currentValue: cur.thought, options: [{ value: 'low' }, { value: 'medium' }, { value: 'high' }, { value: 'xhigh' }] }];
const cur = { model: 'gemini-4-carbon', mode: 'default', thought: 'high' };
let sid = 'agy-' + Date.now(), pendingPrompt = null, permId = 900;
const update = u => out({ method: 'session/update', params: { sessionId: sid, update: u } });
function firstTurn(id) {
  update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Work' } });
  update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'ing.' } });
  const inside = path.join(process.cwd(), 'hello.txt');
  update({ sessionUpdate: 'tool_call', toolCallId: 't1', kind: 'edit', status: 'in_progress', title: 'File hello.txt', locations: [{ path: inside }], rawInput: { Path: inside, Content: 'hi' } });
  update({ sessionUpdate: 'tool_call_update', toolCallId: 't1', kind: 'edit', status: 'completed', locations: [{ path: '/' + inside.replace(/\\/g, '/') }], content: [{ type: 'diff', path: inside, newText: 'hi' }] });
  const outside = path.join(path.dirname(process.cwd()), 'outside.txt');
  update({ sessionUpdate: 'tool_call', toolCallId: 't2', kind: 'edit', status: 'pending', title: 'File ../outside.txt', locations: [{ path: outside }], rawInput: { Path: outside } });
  out({ id: ++permId, method: 'session/request_permission', params: { sessionId: sid, toolCall: { toolCallId: 't2', name: 'write_file', kind: 'edit', title: 'File ../outside.txt', locations: [{ path: outside }] },
    options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }, { optionId: 'deny', name: 'Deny', kind: 'reject_once' }] } });
  pendingPrompt = { id, stage: 'perm' };
}
let buf = '';
process.stdin.on('data', d => {
  buf += d; const ls = buf.split('\n'); buf = ls.pop();
  for (const l of ls) {
    if (!l.trim()) continue; const m = JSON.parse(l); rec({ in: m });
    if (m.method === 'initialize') out({ id: m.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } });
    else if (m.method === 'session/new') out({ id: m.id, result: { sessionId: sid, configOptions: opts(cur) } });
    else if (m.method === 'session/load') {
      sid = m.params.sessionId;
      update({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'old prompt' } });
      update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'old reply' } });
      out({ id: m.id, result: { configOptions: opts(cur) } });
    }
    else if (m.method === 'session/set_config_option') { cur[m.params.configId === 'thought_level' ? 'thought' : m.params.configId] = m.params.value; out({ id: m.id, result: { configOptions: opts(cur) } }); }
    else if (m.method === 'session/prompt') {
      const text = (m.params.prompt[0] || {}).text || '';
      if (/wait/.test(text)) pendingPrompt = { id: m.id, stage: 'wait' };
      else if (/hello/.test(text)) firstTurn(m.id);
      else { update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Resumed fine.' } }); out({ id: m.id, result: { stopReason: 'end_turn' } }); }
    }
    else if (m.method === 'session/cancel') { if (pendingPrompt && pendingPrompt.stage === 'wait') { out({ id: pendingPrompt.id, result: { stopReason: 'cancelled' } }); pendingPrompt = null; } }
    else if (m.id === permId && m.result && pendingPrompt && pendingPrompt.stage === 'perm') {
      const ok = m.result.outcome.optionId === 'allow';
      update({ sessionUpdate: 'tool_call_update', toolCallId: 't2', kind: 'edit', status: ok ? 'completed' : 'failed', locations: [{ path: 'x' }], rawOutput: ok ? {} : { error: 'permission denied' } });
      update({ sessionUpdate: 'plan', entries: [{ content: 'Write file', status: 'completed', priority: 'high' }, { content: 'Report', status: 'in_progress', priority: 'low' }] });
      update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Done.' } });
      out({ id: pendingPrompt.id, result: { stopReason: 'end_turn' } }); pendingPrompt = null;
    }
  }
});
