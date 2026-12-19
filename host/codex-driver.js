// Codex agents for the agent host, through `codex app-server` (JSON-RPC 2.0 over stdio, one JSON
// object per line, no "jsonrpc" field on the wire). One app-server process per agent, with that
// account's CODEX_HOME in its environment. Standalone (copied next to the host): no app requires.
//
// What maps to what:
//   Dandori run          Codex thread (run.sessionId = thread id); one turn per message
//   pending approvals    item/commandExecution|fileChange|permissions/requestApproval and MCP
//                        elicitations, in the same shape as Claude permission requests
//   respond / interrupt  JSON-RPC response / turn/interrupt
//   board tools          mcp_servers.dandori in thread/start's config, approval mode "approve"
//   chat view            <DATA_DIR>/chats/<thread id>.jsonl, one chat item per line, in the shape
//                        lib/agents.js chatItems() returns for Claude transcripts
'use strict';
const fs = require('fs');
const path = require('path');

const CLIENT = { name: 'dandori', title: 'Dandori', version: '1' };
const clip = (s, n) => { s = String(s == null ? '' : s); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
const ANSI = /\x1b\[[0-9;]*m/g;

// Dandori permission modes onto Codex's approval policy and sandbox.
// (Codex's own docs list approval_policy "untrusted" as unsupported, so it is not used.)
function policy(run) {
  const m = run.permissionMode;
  let p = m === 'bypassPermissions' ? { approvalPolicy: 'never', sandbox: 'danger-full-access' }
    : m === 'auto' ? { approvalPolicy: 'on-request', sandbox: 'workspace-write', approvalsReviewer: 'auto_review' }
    : m === 'acceptEdits' ? { approvalPolicy: 'on-request', sandbox: 'workspace-write' }
    : m === 'plan' ? { approvalPolicy: 'never', sandbox: 'read-only' }
    : { approvalPolicy: 'on-request', sandbox: 'read-only' }; // default: edits and riskier commands ask
  if (run.readOnly) p = { approvalPolicy: 'never', sandbox: 'read-only' };
  return p;
}
function threadConfig(run) {
  const config = {};
  if (run.mcp) config.mcp_servers = { dandori: { command: run.mcp.command, args: run.mcp.args || [], env: { ...(run.mcp.env || {}), DEVBOARD_AGENT: run.id },
    default_tools_approval_mode: 'approve', startup_timeout_sec: 20 } }; // board tools never need approval
  if (run.addDirs && run.addDirs.length) config.sandbox_workspace_write = { writable_roots: run.addDirs };
  return config;
}
function instructions(run) {
  const plan = run.permissionMode === 'plan' && !run.readOnly ? 'You are in plan mode: investigate and propose a plan, but do not change any files.' : '';
  return [run.systemPrompt, plan].filter(Boolean).join('\n\n') || null;
}

function create({ DATA_DIR, push, persist, onExit }) {
  const CHAT_DIR = path.join(DATA_DIR, 'chats');
  fs.mkdirSync(CHAT_DIR, { recursive: true });
  // Beside each chat log: what the history list and handoff briefs need (Codex has no Claude transcript).
  const writeMeta = run => { if (!run.sessionId) return; try { fs.writeFileSync(path.join(CHAT_DIR, run.sessionId + '.meta.json'), JSON.stringify({ sessionId: run.sessionId, provider: 'codex',
    name: run.name, cwd: run.cwd, branch: run.branch || null, model: run.model || null, projectId: run.projectId || null, accountId: run.accountId || null, updatedAt: Date.now() })); } catch {} };
  const chat = (run, item) => { if (!run.sessionId) return; try { fs.appendFileSync(path.join(CHAT_DIR, run.sessionId + '.jsonl'), JSON.stringify({ at: Date.now(), ...item }) + '\n'); } catch {} };

  function write(run, msg) { try { run.proc.stdin.write(JSON.stringify(msg) + '\n'); } catch {} }
  function request(run, method, params, timeoutMs = 120000) {
    const cx = run.cx; const id = cx.nextId++;
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => { delete cx.waiters[id]; reject(new Error(`Codex did not answer ${method}.`)); }, timeoutMs);
      cx.waiters[id] = m => { clearTimeout(t); m.error ? reject(new Error(m.error.message || 'Codex refused ' + method)) : resolve(m.result); };
      write(run, { method, id, params });
    });
  }

  function start(run, opts, spawnProc) {
    run.client = 'codex';
    run.cx = { nextId: 1, waiters: {}, items: {}, queue: [], ready: null, turnId: null };
    const proc = spawnProc(['app-server']);
    run.proc = proc; run.pid = proc.pid;
    run.exited = new Promise(res => proc.on('exit', res));
    push(run, { kind: 'info', text: `Started Codex in ${run.cwd}${run.branch ? ' on ' + run.branch : ''} (${run.permissionMode}${run.readOnly ? ', read-only' : ''})` });
    let buf = '';
    proc.stdout.on('data', d => {
      buf += d.toString('utf8'); const lines = buf.split('\n'); buf = lines.pop();
      for (const l of lines) { if (!l.trim()) continue; let m; try { m = JSON.parse(l); } catch { push(run, { kind: 'raw', text: l.slice(0, 500) }); continue; } try { onMessage(run, m); } catch (e) { push(run, { kind: 'error', text: 'Dandori could not handle a Codex message: ' + e.message }); } }
    });
    // Codex logs to stderr; keep it, but not the same line over and over (it retries connections)
    let lastErr = '';
    proc.stderr.on('data', d => {
      for (const line of d.toString('utf8').replace(ANSI, '').split(/\r?\n/)) {
        const t = line.trim(); if (!t || /^WARNING: proceeding, even though we could not create PATH aliases/.test(t)) continue;
        const key = t.replace(/^\S*\d{4}-\d\d-\d\dT\S+\s*/, ''); if (key === lastErr) continue;
        lastErr = key; push(run, { kind: 'stderr', text: t.slice(0, 800) });
      }
    });
    proc.stdin.on('error', () => {});
    proc.on('error', e => { push(run, { kind: 'error', text: e.message }); run.alive = false; run.busy = false; persist(); });
    proc.on('exit', code => { for (const w of Object.values(run.cx.waiters)) w({ error: { message: 'Codex exited.' } }); run.pending = []; run.alive = false; run.busy = false; run.exitCode = code; run.endedAt = Date.now(); push(run, { kind: 'info', text: `Exited (${code})` }); persist(); if (onExit) onExit(run); });

    run.cx.ready = (async () => {
      await request(run, 'initialize', { clientInfo: CLIENT, capabilities: { experimentalApi: false, requestAttestation: false } }, 60000);
      write(run, { method: 'initialized' });
      const p = policy(run);
      const common = { cwd: run.cwd, approvalPolicy: p.approvalPolicy, sandbox: p.sandbox, ...(p.approvalsReviewer ? { approvalsReviewer: p.approvalsReviewer } : {}),
        config: threadConfig(run), developerInstructions: instructions(run), ...(run.model ? { model: run.model } : {}) };
      const r = opts.resumeSessionId
        ? await request(run, 'thread/resume', { threadId: opts.resumeSessionId, ...common, excludeTurns: true })
        : await request(run, 'thread/start', { ...common, serviceName: 'dandori' });
      run.sessionId = r.thread.id; run.model = r.model || run.model; writeMeta(run);
      run.applied = { effort: r.reasoningEffort || run.effort || null, ultracode: false, ultracodeAvailable: false, model: r.model || null };
      push(run, { kind: 'info', text: `Session ${run.sessionId}${opts.resumeSessionId ? ' (resumed)' : ''} · ${r.model || 'default model'}` });
      run.busy = false; run.statusSince = Date.now(); persist();
    })().catch(e => { push(run, { kind: 'error', text: 'Codex could not start: ' + e.message }); run.busy = false; persist(); try { proc.kill(); } catch {} });
    return run;
  }

  // ---------- messages ----------
  function input(text, images) {
    const out = [];
    if (text) out.push({ type: 'text', text, text_elements: [] });
    for (const im of images || []) if (im && im.data) out.push({ type: 'image', url: `data:${im.type || 'image/png'};base64,${im.data}` });
    return out;
  }
  async function beginTurn(run, text, images) {
    await run.cx.ready;
    if (!run.alive || !run.sessionId) return;
    run.busy = true; run.statusSince = Date.now();
    chat(run, { kind: 'user', text, images: (images || []).map(im => `data:${im.type || 'image/png'};base64,${im.data}`).filter(u => u.length < 4_000_000) });
    try {
      const r = await request(run, 'turn/start', { threadId: run.sessionId, input: input(text, images), ...(run.model ? { model: run.model } : {}), ...(run.effort ? { effort: run.effort } : {}) });
      run.cx.turnId = r && r.turn ? r.turn.id : run.cx.turnId;
    } catch (e) { run.busy = false; push(run, { kind: 'error', text: e.message }); next(run); }
    persist();
  }
  // Claude takes messages while it works and reads them after; Codex runs one turn at a time, so queue.
  function send(run, text, images) {
    push(run, { kind: 'you', text: text + (images && images.length ? ` [${images.length} image${images.length > 1 ? 's' : ''}]` : '') });
    if (run.busy && run.cx.turnId) { run.cx.queue.push({ text, images }); return run; }
    run.busy = true; run.statusSince = Date.now();
    beginTurn(run, text, images);
    return run;
  }
  function next(run) { const q = run.cx.queue.shift(); if (q) beginTurn(run, q.text, q.images); }

  function interrupt(run) {
    if (!run.cx || !run.sessionId || !run.cx.turnId) return;
    run.cx.queue = [];
    request(run, 'turn/interrupt', { threadId: run.sessionId, turnId: run.cx.turnId }, 15000).catch(() => {});
    push(run, { kind: 'info', text: 'Interrupt sent' });
  }

  // ---------- approvals ----------
  const reply = (run, id, result) => write(run, { id, result });
  const replyError = (run, id, message) => write(run, { id, error: { code: -32601, message } });
  function pendingFrom(run, m) {
    const p = m.params || {}; const it = run.cx.items[p.itemId] || {};
    const base = { requestId: 'cx-' + m.id, rawId: m.id, method: m.method, at: Date.now(), reason: p.reason || '', blockedPath: null };
    if (m.method === 'item/commandExecution/requestApproval') {
      const cmd = p.command || it.command || '';
      return { ...base, tool: 'Shell', toolName: 'Bash', description: clip(cmd, 400), input: { command: cmd, cwd: p.cwd || it.cwd || run.cwd },
        suggestions: [{ type: 'addRules', rules: [{ toolName: 'Shell', ruleContent: clip(cmd, 200) }], behavior: 'allow', destination: 'session' }] };
    }
    if (m.method === 'item/fileChange/requestApproval') {
      const changes = (it.changes || []).map(c => ({ path: c.path, kind: c.kind && (c.kind.type || c.kind), diff: clip(c.diff, 6000) }));
      return { ...base, tool: 'Edit', toolName: 'Edit', description: changes.length ? changes.map(c => c.path).join(', ') : (p.grantRoot ? 'Write under ' + p.grantRoot : 'File changes'),
        input: { changes, ...(p.grantRoot ? { grantRoot: p.grantRoot } : {}) }, blockedPath: p.grantRoot || null,
        suggestions: [{ type: 'addRules', rules: [{ toolName: 'Edit', ruleContent: 'files in this session' }], behavior: 'allow', destination: 'session' }] };
    }
    if (m.method === 'item/permissions/requestApproval') {
      return { ...base, tool: 'More permissions', toolName: 'Permissions', description: p.reason || 'Codex asks for extra permissions', input: { permissions: p.permissions, cwd: p.cwd },
        suggestions: [{ type: 'addRules', rules: [{ toolName: 'Permissions', ruleContent: 'for this session' }], behavior: 'allow', destination: 'session' }], requested: p.permissions };
    }
    if (m.method === 'mcpServer/elicitation/request') {
      return { ...base, tool: `${p.serverName || 'MCP'} tool`, toolName: 'Mcp', description: clip(p.message || p.url || 'An MCP server asks to continue', 400), input: { server: p.serverName, mode: p.mode, message: p.message, url: p.url }, suggestions: [] };
    }
    return null;
  }
  function onServerRequest(run, m) {
    const pend = pendingFrom(run, m);
    if (!pend) return replyError(run, m.id, 'Not supported by Dandori');
    run.pending.push(pend);
    push(run, { kind: 'perm', text: `Asks permission: ${pend.tool} ${pend.description}` });
    persist();
  }
  function respond(run, requestId, { allow, always, message }) {
    const p = run.pending.find(x => x.requestId === requestId); if (!p) throw new Error('That request was already answered.');
    let result;
    if (p.method === 'item/permissions/requestApproval') result = allow ? { permissions: p.requested || {}, scope: always ? 'session' : 'turn' } : { permissions: {}, scope: 'turn' };
    else if (p.method === 'mcpServer/elicitation/request') result = { action: allow ? 'accept' : 'decline', content: allow ? {} : null, _meta: null };
    else result = { decision: allow ? (always ? 'acceptForSession' : 'accept') : 'decline' };
    reply(run, p.rawId, result);
    run.pending = run.pending.filter(x => x !== p);
    push(run, { kind: 'info', text: `${allow ? (always ? 'Allowed for this session' : 'Allowed once') : 'Denied'}: ${p.tool} ${p.description}` });
    // Codex has no field for a reason; pass it on as the next message so the agent sees it.
    if (!allow && message) run.cx.queue.unshift({ text: `I denied that (${p.tool}): ${message}`, images: [] });
    persist();
    return { ok: true };
  }

  // ---------- notifications ----------
  function itemToChat(run, item) {
    switch (item.type) {
      case 'agentMessage': if (item.text && item.text.trim()) { push(run, { kind: 'text', text: item.text }); chat(run, { kind: 'assistant', text: item.text }); } break;
      case 'commandExecution':
        chat(run, { kind: 'tool', id: item.id, name: 'Shell', rawName: 'Bash', detail: clip(item.command, 300), input: clip(item.command, 3000) });
        chat(run, { kind: 'result', id: item.id, error: item.status !== 'completed' || (item.exitCode != null && item.exitCode !== 0), text: clip(item.aggregatedOutput || (item.status === 'declined' ? 'Declined' : ''), 4000), images: [] });
        if (item.status === 'failed' || (item.exitCode != null && item.exitCode !== 0)) push(run, { kind: 'tool-error', text: clip(`${item.command}: ${item.aggregatedOutput || 'exit ' + item.exitCode}`, 400) });
        break;
      case 'fileChange': {
        const paths = (item.changes || []).map(c => c.path);
        chat(run, { kind: 'tool', id: item.id, name: 'Edit', rawName: 'Edit', files: paths.slice(0, 50), detail: clip(paths.map(p => p.split(/[\\/]/).slice(-2).join('/')).join(', '), 300), input: clip((item.changes || []).map(c => c.diff).join('\n'), 3000) });
        chat(run, { kind: 'result', id: item.id, error: item.status !== 'completed', text: item.status === 'completed' ? `Changed ${paths.length} file${paths.length === 1 ? '' : 's'}` : item.status, images: [] });
        break;
      }
      case 'mcpToolCall': {
        const res = item.result && Array.isArray(item.result.content) ? item.result.content.filter(c => c.type === 'text').map(c => c.text).join('\n') : item.error ? (item.error.message || JSON.stringify(item.error)) : '';
        chat(run, { kind: 'tool', id: item.id, name: `${item.tool}`, rawName: `mcp__${item.server}__${item.tool}`, detail: clip(JSON.stringify(item.arguments || {}), 300), input: clip(JSON.stringify(item.arguments || {}, null, 1), 3000) });
        chat(run, { kind: 'result', id: item.id, error: !!item.error || item.status === 'failed', text: clip(res, 4000), images: [] });
        break;
      }
      case 'webSearch': chat(run, { kind: 'tool', id: item.id, name: 'Web search', rawName: 'WebSearch', detail: clip(item.query || (item.action && item.action.query) || '', 300), input: clip(JSON.stringify(item), 3000) }); break;
      case 'contextCompaction': chat(run, { kind: 'divider', text: 'Conversation compacted' }); break;
    }
  }
  function onMessage(run, m) {
    const cx = run.cx;
    if (m.id !== undefined && m.method === undefined) { const w = cx.waiters[m.id]; if (w) { delete cx.waiters[m.id]; w(m); } return; }
    if (m.id !== undefined) return onServerRequest(run, m);
    const p = m.params || {};
    switch (m.method) {
      case 'turn/started': cx.turnId = p.turn ? p.turn.id : cx.turnId; run.busy = true; run.statusSince = Date.now(); break;
      case 'item/started':
        if (p.item) { cx.items[p.item.id] = p.item; const ids = Object.keys(cx.items); if (ids.length > 300) delete cx.items[ids[0]]; }
        if (p.item && p.item.type === 'commandExecution') push(run, { kind: 'tool', text: `Shell ${clip(p.item.command, 300)}` });
        if (p.item && p.item.type === 'mcpToolCall') push(run, { kind: 'tool', text: `${p.item.server}.${p.item.tool} ${clip(JSON.stringify(p.item.arguments || {}), 300)}` });
        break;
      case 'item/completed': if (p.item) { cx.items[p.item.id] = p.item; itemToChat(run, p.item); } break;
      case 'turn/plan/updated':
        if (Array.isArray(p.plan)) chat(run, { kind: 'plan', input: { todos: p.plan.map(s => ({ content: s.step, status: s.status === 'inProgress' ? 'in_progress' : s.status })) } });
        break;
      case 'serverRequest/resolved': { const before = run.pending.length; run.pending = run.pending.filter(x => String(x.rawId) !== String(p.requestId)); if (run.pending.length !== before) persist(); break; }
      case 'error': if (!p.willRetry && p.error) { push(run, { kind: 'error', text: p.error.message }); cx.lastError = p.error.message; } break;
      case 'turn/completed': {
        const t = p.turn || {}; cx.turnId = null; if (t.status !== 'failed') cx.lastError = null; run.pending = []; run.busy = false; run.statusSince = Date.now();
        if (t.status === 'failed') {
          const msg = (t.error && t.error.message) || cx.lastError || 'The turn failed.';
          if (msg !== cx.lastError) push(run, { kind: 'error', text: msg });
          if (/401|unauthori[sz]ed|not logged in|authentication/i.test(msg)) push(run, { kind: 'error', text: 'Codex is not signed in for this account. Run codex login with CODEX_HOME set to the account folder.' });
          chat(run, { kind: 'divider', text: 'Turn failed: ' + clip(msg, 300) });
        }
        else if (t.status === 'interrupted') push(run, { kind: 'info', text: 'Interrupted' });
        else push(run, { kind: 'done', text: 'Turn finished' });
        persist(); next(run);
        break;
      }
      case 'account/rateLimits/updated': run.rateLimits = p.rateLimits || null; break;
      case 'mcpServer/startupStatus/updated':
        if (p.name === 'dandori' && p.status === 'ready' && !cx.boardReady) { cx.boardReady = true; push(run, { kind: 'info', text: 'Board tools ready' }); }
        if (p.name === 'dandori' && /fail|error/i.test(String(p.status))) push(run, { kind: 'error', text: 'Board tools did not start: ' + (p.error || p.failureReason || p.status) });
        break;
    }
  }

  // Model and effort apply from the next turn (turn/start carries both).
  async function setFlags(run) { run.applied = { ...(run.applied || {}), effort: run.effort || null, model: run.model || null, ultracode: false, ultracodeAvailable: false }; push(run, { kind: 'info', text: `From the next turn: ${run.model || 'default model'}, effort ${run.effort || 'default'}` }); return { applied: run.applied, appliesOn: 'next-turn' }; }

  return { start, send, respond, interrupt, setFlags };
}

module.exports = { create, policy, threadConfig, instructions };
