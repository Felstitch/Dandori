// Antigravity agents for the agent host, through `agy acp` (Agent Client Protocol: JSON-RPC 2.0
// over stdio). Standalone (copied next to the host): no app requires.
//
// Why ACP and not `agy -p --input-format stream-json`: print mode has no per-run way to add an MCP
// server (only the global ~/.gemini/config/mcp_config.json or a file inside the project), while
// ACP's session/new takes mcpServers. ACP also gives session/load (resume), session/cancel
// (interrupt) and per-session model and mode. Nothing is written to the user's ~/.gemini files.
//
// Permissions are fixed at launch (the user's decision): agy asks the client before risky actions
// and Dandori answers from a fixed rule set, never asking the user. Refusals go into the chat.
//   high (default, acceptEdits, auto): agy "auto" mode; edits only inside the agent's folders,
//                                      commands allowed
//   read-only (plan, read-only flag):  agy "default" mode; edits and commands refused
//   bypass (bypassPermissions):        --dangerously-skip-permissions
'use strict';
const fs = require('fs');
const path = require('path');

const clip = (s, n) => { s = String(s == null ? '' : s); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
const ANSI = /\x1b\[[0-9;]*m/g;
const WRITE_KINDS = new Set(['edit', 'delete', 'move']);
const EFFORT = { low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'xhigh' };

function level(run) {
  if (run.readOnly || run.permissionMode === 'plan') return 'read-only';
  if (run.permissionMode === 'bypassPermissions') return 'bypass';
  return 'high';
}
// agy reports some paths as "/C:/Users/..."
const normPath = p => { let s = String(p || ''); if (/^\/[A-Za-z]:[\\/]/.test(s)) s = s.slice(1); return /^([A-Za-z]:)?[\\/]/.test(s) ? path.normalize(s) : s; };
const within = (file, roots) => {
  const f = path.resolve(normPath(file)).toLowerCase();
  return roots.some(r => { const root = path.resolve(r).toLowerCase(); return f === root || f.startsWith(root.endsWith(path.sep) ? root : root + path.sep); });
};
// The fixed rule set. -> { allow, why }
function decide(run, toolCall) {
  const lv = level(run); const kind = toolCall.kind || 'other';
  const locs = (toolCall.locations || []).map(l => l.path).filter(Boolean);
  if (lv === 'bypass') return { allow: true };
  if (lv === 'read-only') {
    if (WRITE_KINDS.has(kind) || kind === 'execute') return { allow: false, why: 'this agent is read-only' };
    return { allow: true };
  }
  if (WRITE_KINDS.has(kind)) {
    const roots = [run.cwd, ...(run.addDirs || [])].filter(Boolean);
    const outside = locs.filter(l => !within(l, roots));
    if (!locs.length) return { allow: false, why: 'it did not say which files it would change' };
    if (outside.length) return { allow: false, why: `outside the agent's folders (${outside.map(normPath).join(', ')})` };
  }
  return { allow: true };
}
function args(run) {
  const a = ['acp'];
  for (const d of run.addDirs || []) a.push('--add-dir', d);
  if (level(run) === 'bypass') a.push('--dangerously-skip-permissions');
  return a;
}
function mcpServers(run) {
  if (!run.mcp) return [];
  const env = { ...(run.mcp.env || {}), DEVBOARD_AGENT: run.id };
  return [{ name: 'dandori', command: run.mcp.command, args: run.mcp.args || [], env: Object.entries(env).map(([name, value]) => ({ name, value: String(value) })) }];
}
function instructions(run) {
  const ro = level(run) === 'read-only' ? 'You are read-only in this session: investigate and propose, but do not change files or run commands.' : '';
  return [run.systemPrompt, ro].filter(Boolean).join('\n\n');
}
// "gemini-4-neon-low" -> model gemini-4-neon, thinking low (agy lists both forms)
function splitModel(m) { const x = /^(.*)-(low|medium|high|xhigh)$/.exec(m || ''); return x ? { model: x[1], thought: x[2] } : { model: m || '', thought: null }; }

function create({ DATA_DIR, push, persist, guard }) {
  const CHAT_DIR = path.join(DATA_DIR, 'chats');
  fs.mkdirSync(CHAT_DIR, { recursive: true });
  const writeMeta = run => { if (!run.sessionId) return; try { fs.writeFileSync(path.join(CHAT_DIR, run.sessionId + '.meta.json'), JSON.stringify({ sessionId: run.sessionId, provider: 'antigravity',
    name: run.name, cwd: run.cwd, branch: run.branch || null, model: run.model || null, projectId: run.projectId || null, accountId: run.accountId || null, updatedAt: Date.now() })); } catch {} };
  const chat = (run, item) => { if (!run.sessionId || run.cx.loading) return; try { fs.appendFileSync(path.join(CHAT_DIR, run.sessionId + '.jsonl'), JSON.stringify({ at: Date.now(), ...item }) + '\n'); } catch {} };

  const write = (run, msg) => { try { run.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n'); } catch {} };
  function request(run, method, params, timeoutMs = 120000) {
    const cx = run.cx; const id = cx.nextId++;
    return new Promise((resolve, reject) => {
      const t = timeoutMs ? setTimeout(() => { delete cx.waiters[id]; reject(new Error(`Antigravity did not answer ${method}.`)); }, timeoutMs) : null;
      cx.waiters[id] = m => { if (t) clearTimeout(t); m.error ? reject(new Error(m.error.message || 'Antigravity refused ' + method)) : resolve(m.result); };
      write(run, { id, method, params });
    });
  }
  async function setOption(run, configId, value) {
    const opt = (run.cx.options || []).find(o => o.id === configId);
    if (!opt || !(opt.options || []).some(o => o.value === value)) { push(run, { kind: 'info', text: `Antigravity has no ${configId} "${value}"; using ${opt ? opt.currentValue : 'its default'}.` }); return false; }
    if (opt.currentValue === value) return true;
    const r = await request(run, 'session/set_config_option', { sessionId: run.sessionId, configId, value });
    if (r && r.configOptions) run.cx.options = r.configOptions;
    return true;
  }

  function start(run, opts, spawnProc) {
    run.client = 'agy';
    run.cx = { nextId: 1, waiters: {}, tools: {}, queue: [], ready: null, prompting: false, text: '', loading: false, options: [] };
    const proc = spawnProc(args(run));
    run.proc = proc; run.pid = proc.pid;
    run.exited = new Promise(res => proc.on('exit', res));
    push(run, { kind: 'info', text: `Started Antigravity in ${run.cwd}${run.branch ? ' on ' + run.branch : ''} (${run.permissionMode}${run.readOnly ? ', read-only' : ''}; permissions fixed at launch: ${level(run)})` });
    let buf = '';
    proc.stdout.on('data', d => {
      buf += d.toString('utf8'); const lines = buf.split('\n'); buf = lines.pop();
      for (const l of lines) { if (!l.trim()) continue; let m; try { m = JSON.parse(l); } catch { push(run, { kind: 'raw', text: l.slice(0, 500) }); continue; } try { onMessage(run, m); } catch (e) { push(run, { kind: 'error', text: 'Dandori could not handle an Antigravity message: ' + e.message }); } }
    });
    let lastErr = '';
    proc.stderr.on('data', d => { for (const line of d.toString('utf8').replace(ANSI, '').split(/\r?\n/)) { const t = line.trim(); if (!t || t === lastErr) continue; lastErr = t; push(run, { kind: 'stderr', text: t.slice(0, 800) }); } });
    proc.stdin.on('error', () => {});
    proc.on('error', e => { push(run, { kind: 'error', text: e.message }); run.alive = false; run.busy = false; persist(); });
    proc.on('exit', code => { for (const w of Object.values(run.cx.waiters)) w({ error: { message: 'Antigravity exited.' } }); run.pending = []; run.alive = false; run.busy = false; run.exitCode = code; run.endedAt = Date.now(); push(run, { kind: 'info', text: `Exited (${code})` }); persist(); });

    run.cx.ready = (async () => {
      await request(run, 'initialize', { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } }, 60000);
      const common = { cwd: run.cwd, mcpServers: mcpServers(run) };
      const sys = instructions(run);
      const meta = sys ? { _meta: { antigravity: { systemPrompt: { append: sys } } } } : {};
      let r;
      if (opts.resumeSessionId) {
        run.cx.loading = true; // session/load replays the history as updates: don't log it twice
        try { r = await request(run, 'session/load', { sessionId: opts.resumeSessionId, ...common, ...meta }); } finally { run.cx.loading = false; }
        run.sessionId = opts.resumeSessionId;
      } else { r = await request(run, 'session/new', { ...common, ...meta }); run.sessionId = r.sessionId; }
      run.cx.options = (r && r.configOptions) || [];
      await setOption(run, 'mode', level(run) === 'read-only' ? 'default' : 'auto');
      const sm = splitModel(run.model);
      if (sm.model) { guard.assertAllowed({ model: sm.model }); await setOption(run, 'model', sm.model); }
      const thought = sm.thought || EFFORT[run.effort];
      if (thought) await setOption(run, 'thought_level', thought);
      const cur = id => ((run.cx.options || []).find(o => o.id === id) || {}).currentValue || null;
      run.model = cur('model') || run.model;
      run.applied = { effort: cur('thought_level'), ultracode: false, ultracodeAvailable: false, model: cur('model') };
      writeMeta(run);
      push(run, { kind: 'info', text: `Session ${run.sessionId}${opts.resumeSessionId ? ' (resumed)' : ''} · ${run.model || 'default model'}` });
      run.busy = false; run.statusSince = Date.now(); persist();
    })().catch(e => { push(run, { kind: 'error', text: 'Antigravity could not start: ' + e.message + (/auth|login|sign/i.test(e.message) ? ' Sign in with agy login.' : '') }); run.busy = false; persist(); try { proc.kill(); } catch {} });
    return run;
  }

  // ---------- turns ----------
  function flushText(run) { const t = run.cx.text.trim(); run.cx.text = ''; if (t) { push(run, { kind: 'text', text: t }); chat(run, { kind: 'assistant', text: t }); } }
  async function beginTurn(run, text, images) {
    await run.cx.ready;
    if (!run.alive || !run.sessionId) return;
    run.busy = true; run.statusSince = Date.now(); run.cx.prompting = true;
    chat(run, { kind: 'user', text, images: (images || []).map(im => `data:${im.type || 'image/png'};base64,${im.data}`).filter(u => u.length < 4_000_000) });
    const prompt = [];
    if (text) prompt.push({ type: 'text', text });
    for (const im of images || []) if (im && im.data) prompt.push({ type: 'image', mimeType: im.type || 'image/png', data: im.data });
    try {
      const r = await request(run, 'session/prompt', { sessionId: run.sessionId, prompt }, 0);
      flushText(run);
      if (r && r.stopReason === 'cancelled') push(run, { kind: 'info', text: 'Interrupted' });
      else if (r && r.stopReason && r.stopReason !== 'end_turn') { push(run, { kind: 'info', text: `Turn ended: ${r.stopReason}` }); chat(run, { kind: 'divider', text: `Turn ended: ${r.stopReason}` }); }
      else push(run, { kind: 'done', text: 'Turn finished' });
    } catch (e) {
      flushText(run);
      push(run, { kind: 'error', text: e.message + (/auth|login|sign in/i.test(e.message) ? ' Sign in with agy login.' : '') });
      chat(run, { kind: 'divider', text: 'Turn failed: ' + clip(e.message, 300) });
    }
    run.cx.prompting = false; run.busy = false; run.statusSince = Date.now(); persist();
    const q = run.cx.queue.shift(); if (q) beginTurn(run, q.text, q.images);
  }
  function send(run, text, images) {
    push(run, { kind: 'you', text: text + (images && images.length ? ` [${images.length} image${images.length > 1 ? 's' : ''}]` : '') });
    if (run.cx.prompting) { run.cx.queue.push({ text, images }); return run; }
    run.busy = true; run.statusSince = Date.now();
    beginTurn(run, text, images);
    return run;
  }
  function interrupt(run) {
    if (!run.cx || !run.sessionId || !run.cx.prompting) return;
    run.cx.queue = [];
    write(run, { method: 'session/cancel', params: { sessionId: run.sessionId } });
    push(run, { kind: 'info', text: 'Interrupt sent' });
  }

  // ---------- agy asks the client ----------
  function onRequest(run, m) {
    if (m.method !== 'session/request_permission') return write(run, { id: m.id, error: { code: -32601, message: 'Not supported by Dandori' } });
    const p = m.params || {}; const tc = p.toolCall || {}; const d = decide(run, tc);
    const opt = (p.options || []).find(o => o.kind === (d.allow ? 'allow_once' : 'reject_once')) || (p.options || []).find(o => /^(allow|reject)/.test(o.kind) && o.kind.startsWith(d.allow ? 'allow' : 'reject'));
    write(run, { id: m.id, result: opt ? { outcome: { outcome: 'selected', optionId: opt.optionId } } : { outcome: { outcome: 'cancelled' } } });
    const what = clip(tc.title ? `${tc.name || tc.kind || 'tool'}: ${normPath(tc.title.replace(/^File (\.\.\/)+/, ''))}` : (tc.name || tc.kind || 'an action'), 300);
    if (d.allow) push(run, { kind: 'info', text: `Allowed by the launch rules: ${what}` });
    else {
      const text = `Refused ${what}: ${d.why}. Permissions are fixed at launch; restart the agent with other permissions to allow it.`;
      push(run, { kind: 'tool-error', text }); chat(run, { kind: 'divider', text });
    }
  }

  // ---------- updates ----------
  const toolName = t => t.name === 'call_mcp_tool' ? (String(t.title || '').replace(/^MCP Tool\s*/i, '').trim() || 'MCP tool') : ({ edit: 'Edit', delete: 'Delete', move: 'Move', execute: 'Shell', read: 'Read', search: 'Search', fetch: 'Fetch' })[t.kind] || t.name || 'Tool';
  function toolDone(run, t) {
    const files = (t.locations || []).map(l => normPath(l.path)).filter(Boolean);
    const input = t.rawInput || t.args || {};
    const detail = t.name === 'call_mcp_tool' ? JSON.stringify(input.Arguments || input.arguments || {}) : t.kind === 'execute' ? (input.CommandLine || input.command || input.Command || t.title || '') : files.length ? files.map(f => f.split(/[\\/]/).slice(-2).join('/')).join(', ') : (t.title || '');
    const out = (t.content || []).map(c => c.type === 'content' && c.content && c.content.text ? c.content.text : c.type === 'diff' ? `${c.path || ''}\n${c.newText || ''}` : c.text || '').filter(Boolean).join('\n')
      || (t.rawOutput && Object.keys(t.rawOutput).length ? JSON.stringify(t.rawOutput) : '');
    chat(run, { kind: 'tool', id: t.toolCallId, name: toolName(t), rawName: t.name === 'call_mcp_tool' ? 'mcp__dandori__' + toolName(t) : t.kind === 'edit' ? 'Edit' : t.kind === 'execute' ? 'Bash' : (t.name || t.kind || 'tool'), ...(WRITE_KINDS.has(t.kind) ? { files } : {}),
      detail: clip(detail, 300), input: clip(JSON.stringify(input, null, 1), 3000) });
    chat(run, { kind: 'result', id: t.toolCallId, error: t.status === 'failed', text: clip(out || (t.status === 'failed' ? 'Failed' : ''), 4000), images: [] });
    if (t.status === 'failed') push(run, { kind: 'tool-error', text: clip(`${toolName(t)} ${detail}: failed`, 400) });
  }
  function onUpdate(run, u) {
    const cx = run.cx;
    switch (u.sessionUpdate) {
      case 'agent_message_chunk': if (!cx.loading && u.content && u.content.type === 'text') cx.text += u.content.text; break;
      case 'tool_call': case 'tool_call_update': {
        const t = cx.tools[u.toolCallId] = { ...(cx.tools[u.toolCallId] || {}), ...u };
        if (u.sessionUpdate === 'tool_call' && !cx.loading) { flushText(run); push(run, { kind: 'tool', text: clip(`${toolName(t)} ${normPath(t.title || '')}`, 300) }); }
        if ((t.status === 'completed' || t.status === 'failed') && !t.logged) { t.logged = true; toolDone(run, t); }
        const ids = Object.keys(cx.tools); if (ids.length > 300) delete cx.tools[ids[0]];
        break;
      }
      case 'plan': if (Array.isArray(u.entries)) chat(run, { kind: 'plan', input: { todos: u.entries.map(e => ({ content: e.content, status: e.status })) } }); break;
      case 'config_option_update': if (Array.isArray(u.configOptions)) cx.options = u.configOptions; break;
      case 'session_info_update': if (u.title) run.title = u.title; break;
    }
  }
  function onMessage(run, m) {
    if (m.id !== undefined && m.method === undefined) { const w = run.cx.waiters[m.id]; if (w) { delete run.cx.waiters[m.id]; w(m); } return; }
    if (m.id !== undefined) return onRequest(run, m);
    if (m.method === 'session/update' && m.params && m.params.update) onUpdate(run, m.params.update);
  }

  function respond() { throw new Error('Antigravity agents have no approvals to answer: their permissions are fixed at launch.'); }
  // Model and thinking level change live (session/set_config_option).
  async function setFlags(run, what = {}) {
    await run.cx.ready;
    const sm = splitModel(run.model);
    if (what.model && sm.model) { guard.assertAllowed({ model: sm.model }); if (!await setOption(run, 'model', sm.model)) throw new Error(`Antigravity does not offer the model "${sm.model}".`); }
    const thought = (what.model && sm.thought) || (what.effort && EFFORT[run.effort]);
    if (thought && !await setOption(run, 'thought_level', thought)) throw new Error(`Antigravity does not offer the thinking level "${thought}".`);
    const cur = id => ((run.cx.options || []).find(o => o.id === id) || {}).currentValue || null;
    run.model = cur('model') || run.model; writeMeta(run);
    run.applied = { effort: cur('thought_level'), model: cur('model'), ultracode: false, ultracodeAvailable: false };
    push(run, { kind: 'info', text: `Model ${run.applied.model || 'default'}, thinking ${run.applied.effort || 'default'}` });
    return { applied: run.applied, appliesOn: 'now' };
  }

  return { start, send, respond, interrupt, setFlags };
}

module.exports = { create, decide, level, args, mcpServers, instructions, splitModel, normPath };
