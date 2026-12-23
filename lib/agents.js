// Claude session tracking: live registry + incremental transcript index + health insights.
const fs = require('fs');
const path = require('path');
const os = require('os');
const store = require('./store');

const accounts = require('./accounts');
const gitlib = require('./git');

// Every Claude config folder in use: this computer's own (~/.claude or CLAUDE_CONFIG_DIR) plus one
// per extra Claude account. Each has its own sessions/ registry and projects/ transcripts.
const claudeDirs = () => accounts.claudeDirs();
const INDEX_FILE = path.join(store.DATA_DIR, 'transcript-index.json');

const clip = (s, n) => { if (!s) return ''; s = String(s).replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
const isAlive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const prettyTool = n => { const m = n && n.match(/^mcp__(.+?)__(.+)$/); return m ? m[2].replace(/_/g, ' ') : (n || ''); };
function toolDetail(input) {
  if (!input || typeof input !== 'object') return '';
  const base = p => p ? String(p).split(/[\\/]/).slice(-2).join('/') : '';
  return input.description || (input.file_path && base(input.file_path)) || input.pattern || input.command || input.url || input.query || input.prompt || input.title || input.intro || (input.action ? input.action + (input.text ? ': ' + input.text : '') : '') || '';
}
function userText(msg) {
  const c = msg && msg.content;
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) { if (c.some(b => b.type === 'tool_result')) return null; return c.filter(b => b.type === 'text').map(b => b.text).join(' ') || null; }
  return null;
}
const isNoise = t => !t || /^\s*<(system-reminder|command-|local-command|side-sessions-event|task-notification|ci-monitor)/.test(t) || t.startsWith('[Usage limit') || t.startsWith('This session is being continued');

// ---------------- transcript index (whole-file aggregates, read incrementally) ----------------
let index = {};
try { index = JSON.parse(fs.readFileSync(INDEX_FILE, 'utf8')); } catch {}
let indexDirty = false;
setInterval(() => { if (indexDirty) { indexDirty = false; fs.writeFile(INDEX_FILE, JSON.stringify(index), () => {}); } }, 10000).unref();

// Activity is counted per calendar day of this computer, not per UTC day (D25 HIS-01): an evening session west of
// UTC would otherwise be filed under tomorrow. dayBasis marks aggregates counted this way; older ones are re-read.
const localDay = t => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const DAY_BASIS = 'local';

const INTERESTING = /"type":"(user|assistant|cost-state|custom-title|ai-title|last-prompt)"|compact_boundary/;

function blankAgg(file) {
  return { file, offset: 0, size: 0, sessionId: path.basename(file, '.jsonl'), cwd: null, branch: null, title: null, firstPrompt: null,
    firstAt: null, lastAt: null, turns: 0, toolCalls: 0, toolErrors: 0, compactions: 0, turnsSinceCompact: 0, cost: null,
    linesAdded: 0, linesRemoved: 0, model: null, context: 0, peakContext: 0, days: {}, dayBasis: DAY_BASIS, filesTouched: [] };
}

function ingestRecord(a, r) {
  const ts = r.timestamp ? Date.parse(r.timestamp) : null;
  if (ts) { if (!a.firstAt) a.firstAt = ts; a.lastAt = ts; }
  if (r.cwd && !a.cwd) a.cwd = r.cwd;
  if (r.gitBranch) a.branch = r.gitBranch;
  const day = ts ? localDay(ts) : null;
  const bump = (k) => { if (!day) return; const d = (a.days[day] ||= { turns: 0, tools: 0 }); d[k]++; };
  switch (r.type) {
    case 'custom-title': a.title = r.customTitle; break;
    case 'ai-title': if (!a.title) a.title = r.aiTitle || r.title; break;
    case 'cost-state': a.cost = r.totalCostUSD; a.linesAdded = r.totalLinesAdded || 0; a.linesRemoved = r.totalLinesRemoved || 0; break;
    case 'system': if (r.subtype === 'compact_boundary') { a.compactions++; a.turnsSinceCompact = 0; } break;
    case 'user': {
      if (r.permissionMode) a.permissionMode = r.permissionMode;
      if (r.isSidechain || r.isMeta || r.isCompactSummary) break;
      const t = userText(r.message);
      if (!isNoise(t)) { a.turns++; a.turnsSinceCompact++; bump('turns'); if (!a.firstPrompt) a.firstPrompt = clip(t, 400); }
      if (Array.isArray(r.message?.content)) for (const b of r.message.content) if (b.type === 'tool_result' && b.is_error) a.toolErrors++;
      break;
    }
    case 'assistant': {
      if (r.isSidechain) break;
      const m = r.message || {};
      if (m.model && m.model !== '<synthetic>') a.model = m.model;
      const u = m.usage;
      if (u) { a.context = (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0); a.peakContext = Math.max(a.peakContext, a.context); }
      for (const b of m.content || []) if (b.type === 'tool_use') {
        a.toolCalls++; bump('tools');
        const fp = b.input && (b.input.file_path || b.input.notebook_path);
        if (fp && /^(Edit|Write|NotebookEdit|MultiEdit)$/.test(b.name)) { a.filesTouched = [fp, ...a.filesTouched.filter(x => x !== fp)].slice(0, 40); }
      }
      break;
    }
  }
}

// Aggregates from before DAY_BASIS are re-read one file at a time in the background, so an upgrade never blocks the
// server on every old transcript at once. Until a file's turn comes its days stay as they were (pendingDays counts them).
const oldBasis = a => !!a && a.dayBasis !== DAY_BASIS;
function pendingDays() { return Object.values(index).filter(oldBasis).length; }
function redateNext() {
  const file = Object.keys(index).find(f => oldBasis(index[f])); if (!file) return false;
  const old = index[file]; delete index[file];
  let a = null; try { a = updateIndexFor(file); } catch {}
  if (!a) { index[file] = { ...old, dayBasis: DAY_BASIS }; indexDirty = true; } // gone from disk: nothing to re-read
  return true;
}
function redateLoop() { let more = false; try { more = redateNext(); } catch {} if (more) setTimeout(redateLoop, 250).unref(); }
setTimeout(redateLoop, 5000).unref();

function updateIndexFor(file) {
  let st; try { st = fs.statSync(file); } catch { return null; }
  let a = index[file];
  if (!a || st.size < a.offset) { a = index[file] = blankAgg(file); sessionFiles().set(a.sessionId, file); }
  if (st.size === a.offset) return a;
  const fd = fs.openSync(file, 'r');
  const CHUNK = 8 * 1024 * 1024; let pos = a.offset; let carry = '';
  try {
    while (pos < st.size) {
      const len = Math.min(CHUNK, st.size - pos);
      const buf = Buffer.alloc(len); fs.readSync(fd, buf, 0, len, pos); pos += len;
      const text = carry + buf.toString('utf8');
      const lines = text.split('\n'); carry = lines.pop();
      for (const line of lines) {
        if (line.length > 2_000_000 || !INTERESTING.test(line)) continue;
        if (line.startsWith('{"type":"api-request')) continue;
        try { ingestRecord(a, JSON.parse(line)); } catch {}
      }
    }
  } finally { fs.closeSync(fd); }
  a.offset = st.size - Buffer.byteLength(carry, 'utf8'); a.size = st.size; a.mtime = st.mtimeMs;
  indexDirty = true;
  return a;
}

function allTranscripts() {
  const out = [];
  for (const root of claudeDirs()) {
    const projects = path.join(root, 'projects');
    try {
      for (const d of fs.readdirSync(projects)) {
        const dir = path.join(projects, d);
        let files; try { files = fs.readdirSync(dir); } catch { continue; }
        for (const f of files) if (f.endsWith('.jsonl')) out.push(path.join(dir, f));
      }
    } catch {}
  }
  return out;
}
// Session id -> transcript file, from the index (every transcript ever read is in it). A session not found there is
// looked for in the Claude folders, which lists every project folder: a miss is remembered for MISS_TTL (a just-started
// agent has no transcript for a few seconds, and liveAgents asks every refresh), and one listing serves every miss
// within LIST_TTL.
let bySession = null;
function sessionFiles() { if (!bySession) { bySession = new Map(); for (const f of Object.keys(index)) bySession.set(index[f].sessionId, f); } return bySession; }
const MISS_TTL = 3000, LIST_TTL = 2000;
const missAt = new Map(); let listing = { at: 0, files: [] };
function findTranscript(sessionId) {
  const known = sessionFiles().get(sessionId); if (known && fs.existsSync(known)) return known;
  const m = missAt.get(sessionId); if (m && Date.now() - m < MISS_TTL) return null;
  if (Date.now() - listing.at > LIST_TTL) listing = { at: Date.now(), files: allTranscripts() };
  for (const f of listing.files) if (path.basename(f, '.jsonl') === sessionId) { sessionFiles().set(sessionId, f); missAt.delete(sessionId); return f; }
  if (missAt.size > 2000) missAt.clear();
  missAt.set(sessionId, Date.now()); return null;
}

// ---------------- live detail (tail parse) ----------------
function readTail(file, bytes) {
  const st = fs.statSync(file); const start = Math.max(0, st.size - bytes);
  const fd = fs.openSync(file, 'r'); const buf = Buffer.alloc(st.size - start);
  fs.readSync(fd, buf, 0, buf.length, start); fs.closeSync(fd);
  let text = buf.toString('utf8'); if (start > 0) text = text.slice(text.indexOf('\n') + 1);
  return text;
}
// Reads what an agent is doing from the end of its transcript. Working agents append to their transcripts every
// few seconds, so the parser keeps its state per file and reads only the bytes added since the last call (the first
// call, a shrink or a jump of more than the tail size starts over from the last 768 KB).
const TAIL = 768 * 1024;
const tailState = new Map();
const BG_START = /(?:running in background with ID|moved to the background \(ID):?\s*([A-Za-z0-9_-]+)/;
const BG_END = /<task-notification>(?:(?!<\/task-notification>)[\s\S])*?<task-id>([^<]+)<\/task-id>(?:(?!<\/task-notification>)[\s\S])*?<status>([^<]+)<\/status>/g;
const BG_STOP = /Successfully stopped task:?\s*([A-Za-z0-9_-]+)/;
function newParser() {
  return { size: 0, partial: '', lastPrompt: null, prompts: [], lastText: null, lastTool: null, recentTools: [], plan: null, errs: [],
    // background tasks: started by a tool result ("running in background with ID", "moved to the background (ID"),
    // finished by a <task-notification> with that task id and a status, or by a "Successfully stopped task" result
    bg: new Map(), toolsById: new Map(), subAt: 0, subagents: 0 };
}
function readRange(file, start, end) {
  const fd = fs.openSync(file, 'r'); const buf = Buffer.alloc(end - start);
  try { fs.readSync(fd, buf, 0, buf.length, start); } finally { fs.closeSync(fd); }
  return buf.toString('utf8');
}
function feed(p, text) {
  const lines = (p.partial + text).split('\n'); p.partial = lines.pop(); // the last piece may be a line still being written
  for (const line of lines) {
    if (!line || line.startsWith('{"type":"api-request')) continue;
    let r; try { r = JSON.parse(line); } catch { continue; }
    if (line.includes('<task-notification>')) for (const m of line.matchAll(BG_END)) if (!/^(running|pending)$/i.test(m[2])) p.bg.delete(m[1]);
    if (r.type === 'last-prompt' && r.lastPrompt && !isNoise(r.lastPrompt)) p.lastPrompt = clip(r.lastPrompt, 400);
    if (r.type === 'user' && !r.isSidechain && !r.isMeta) {
      const t = userText(r.message);
      if (!isNoise(t)) { p.lastPrompt = clip(t, 400); p.prompts.push(clip(t, 600)); if (p.prompts.length > 3) p.prompts.shift(); p.lastText = null; }
      if (Array.isArray(r.message?.content)) for (const b of r.message.content) if (b.type === 'tool_result') {
        p.errs.push(!!b.is_error); if (p.errs.length > 20) p.errs.shift();
        if (p.lastTool && b.tool_use_id === p.lastTool.id) { p.lastTool.done = true; p.lastTool.isError = !!b.is_error; }
        const txt = typeof b.content === 'string' ? b.content : Array.isArray(b.content) ? b.content.map(c => c && c.text || '').join(' ') : '';
        const st = BG_START.exec(txt); if (st) { const t = p.toolsById.get(b.tool_use_id); p.bg.set(st[1], { id: st[1], label: t ? t.detail || t.name : 'Background task', at: r.timestamp }); }
        const sp = BG_STOP.exec(txt); if (sp) p.bg.delete(sp[1]);
      }
    }
    if (r.type === 'assistant' && !r.isSidechain) {
      for (const b of r.message?.content || []) {
        if (b.type === 'text' && b.text.trim()) p.lastText = clip(b.text, 700);
        if (b.type !== 'tool_use') continue;
        if (/update_plan$/.test(b.name) || b.name === 'TodoWrite') {
          const items = b.input?.items || b.input?.todos;
          if (Array.isArray(items)) p.plan = items.map(i => ({ content: i.content, status: i.status }));
          else if (p.plan && b.input) {
            const cur = p.plan.findIndex(i => i.status === 'in_progress');
            if (b.input.advance && cur >= 0) { p.plan[cur].status = 'completed'; const n = p.plan.findIndex(i => i.status === 'pending'); if (n >= 0) p.plan[n].status = 'in_progress'; }
            for (const d of b.input.done || []) if (p.plan[d - 1]) p.plan[d - 1].status = 'completed';
            if (b.input.start && p.plan[b.input.start - 1]) { p.plan.forEach(i => { if (i.status === 'in_progress') i.status = 'pending'; }); p.plan[b.input.start - 1].status = 'in_progress'; }
          }
          continue;
        }
        p.lastTool = { id: b.id, name: prettyTool(b.name), detail: clip(toolDetail(b.input), 160), at: r.timestamp, done: false };
        p.toolsById.set(b.id, { name: p.lastTool.name, detail: clip((b.input && b.input.description) || p.lastTool.detail, 120) });
        if (p.toolsById.size > 400) p.toolsById.delete(p.toolsById.keys().next().value);
        p.recentTools.push({ name: p.lastTool.name, detail: clip(p.lastTool.detail, 80) });
        if (p.recentTools.length > 8) p.recentTools.shift();
      }
    }
  }
}
function liveDetail(file) {
  const size = fs.statSync(file).size;
  let p = tailState.get(file);
  if (!p || size < p.size || size - p.size > TAIL) {
    p = newParser(); const start = Math.max(0, size - TAIL);
    let text = readRange(file, start, size); if (start > 0) text = text.slice(text.indexOf('\n') + 1);
    feed(p, text); p.size = size; tailState.set(file, p);
  } else if (size > p.size) { feed(p, readRange(file, p.size, size)); p.size = size; }
  // subagents running now: their transcripts changed in the last 2 minutes (checked at most every 10 s)
  const now = Date.now();
  if (now - p.subAt > 10000) {
    p.subAt = now; p.subagents = 0;
    try { const subDir = path.join(file.replace(/\.jsonl$/, ''), 'subagents'); for (const f of fs.readdirSync(subDir)) if (f.endsWith('.jsonl') && now - fs.statSync(path.join(subDir, f)).mtimeMs < 120000) p.subagents++; } catch {}
  }
  return { lastPrompt: p.lastPrompt, recentPrompts: p.prompts.slice(), lastText: p.lastText, lastTool: p.lastTool, recentTools: p.recentTools.slice(),
    recentErrors: p.errs.filter(Boolean).length, plan: p.plan, subagents: p.subagents,
    // a background command cannot outlive about two hours; older unfinished entries are assumed gone
    background: [...p.bg.values()].filter(t => !t.at || now - Date.parse(t.at) < 150 * 60000) };
}

// ---------------- project mapping ----------------
const norm = p => p ? path.resolve(p).toLowerCase().replace(/[\\/]+$/, '') : '';
function projectFor(sessionId, cwd) {
  const g = store.global;
  if (g.sessionProject[sessionId]) return g.sessionProject[sessionId];
  return projectForPath(cwd) || projectForPath(gitlib.mainPathFor(cwd)); // a worktree outside the repository: by its repository
}
function projectForPath(cwd) {
  const g = store.global;
  const c = norm(cwd); if (!c) return null; let best = null, bestLen = -1;
  for (const p of g.projects) {
    for (const r of [p.root, ...(p.extraRoots || [])]) {
      const n = norm(r);
      if (n && (c === n || c.startsWith(n + path.sep)) && n.length > bestLen) { best = p.id; bestLen = n.length; }
    }
  }
  return best;
}

// ---------------- health ----------------
const K = n => Math.round(n / 1000) + 'k';
function health(a, live, status) {
  const tips = []; let score = 0;
  if (a.context > 500000) { score += 3; tips.push({ level: 'high', text: `Very heavy context (${K(a.context)} tokens). Every turn re-reads all of it.` }); }
  else if (a.context > 250000) { score += 2; tips.push({ level: 'med', text: `Heavy context (${K(a.context)} tokens).` }); }
  if (a.compactions >= 3) { score += 2; tips.push({ level: 'med', text: `Compacted ${a.compactions}× — early decisions now only survive as summaries.` }); }
  else if (a.compactions >= 1) { score += 1; tips.push({ level: 'low', text: `Compacted ${a.compactions}×.` }); }
  if (live && live.recentErrors >= 6) { score += 2; tips.push({ level: 'med', text: `${live.recentErrors} of its last 20 tool calls failed — it may be going in circles.` }); }
  if (a.turns > 60) { score += 1; tips.push({ level: 'low', text: `${a.turns} prompts long.` }); }
  if (live && status === 'busy' && live.lastTool && !live.lastTool.done && live.lastTool.at && Date.now() - Date.parse(live.lastTool.at) > 20 * 60000)
    tips.push({ level: 'med', text: `Stuck on one step for ${Math.round((Date.now() - Date.parse(live.lastTool.at)) / 60000)} min.` });
  // Waiting: a question tool is open, or it stopped on a question.
  const askOpen = live && live.lastTool && !live.lastTool.done && /^(AskUserQuestion|ExitPlanMode)$/.test(live.lastTool.name);
  const needsYou = !!(askOpen || (status !== 'busy' && live && live.lastText && /\?\s*$/.test(live.lastText)));
  return { score, tips, suggestFresh: score >= 3, needsYou };
}

const DAY = 86400000;
// Display state: working | waiting | background | idle | asleep
// background: its turn has ended but a background task it started is still running (it is not doing nothing).
function agentState(status, h, statusSince, lastActivity, background) {
  if (h.needsYou) return 'waiting';
  if (status === 'busy') return 'working';
  if (background && background.length) return 'background';
  const quietSince = Math.max(statusSince || 0, lastActivity || 0);
  if (quietSince && Date.now() - quietSince > DAY) return 'asleep';
  return 'idle';
}

// ---------------- public API ----------------
function liveAgents(runs) {
  const entries = [];
  for (const root of claudeDirs()) { const dir = path.join(root, 'sessions'); try { for (const f of fs.readdirSync(dir)) if (/^\d+\.json$/.test(f)) entries.push(path.join(dir, f)); } catch {} }
  const out = []; const seen = new Set();
  for (const f of entries) {
    if (!isAlive(Number(path.basename(f, '.json')))) continue; // <pid>.json: a file left by an ended process is not read
    let s; try { s = JSON.parse(fs.readFileSync(f, 'utf8')); } catch { continue; }
    if (!s.pid || !isAlive(s.pid) || seen.has(s.sessionId)) continue;
    if (s.cwd && path.resolve(s.cwd).toLowerCase().startsWith(path.join(store.DATA_DIR, 'suggest').toLowerCase())) continue; // reply-suggestion helper
    seen.add(s.sessionId);
    out.push(describe(s.sessionId, { pid: s.pid, name: s.name, cwd: s.cwd, status: s.status || 'unknown', statusSince: s.statusUpdatedAt || s.updatedAt, startedAt: s.startedAt, entrypoint: s.entrypoint }, runs));
  }
  // dashboard-launched runs that aren't in the registry (yet)
  for (const r of runs) if (r.sessionId && r.alive && !seen.has(r.sessionId)) {
    seen.add(r.sessionId);
    out.push(describe(r.sessionId, { pid: r.pid, name: r.name, cwd: r.cwd, status: r.busy ? 'busy' : 'idle', statusSince: r.statusSince, startedAt: r.startedAt, entrypoint: 'dandori' }, runs));
  }
  // stable order by start time, with sleeping agents sunk to the bottom
  out.sort((a, b) => (a.state === 'asleep') - (b.state === 'asleep') || (a.startedAt || 0) - (b.startedAt || 0));
  return out;
}

function describe(sessionId, s, runs) {
  const file = findTranscript(sessionId);
  const a = file ? updateIndexFor(file) : blankAgg('');
  let live = null; try { if (file) live = liveDetail(file); } catch {}
  const run = runs.find(r => r.sessionId === sessionId);
  // The host's busy flag can be wrong: a resumed agent reports an empty "turn finished" at start-up and then
  // works on, and an agent can start a turn on its own (a queued message, a finished background task).
  // So a run also counts as busy while its conversation has a tool call that hasn't returned (up to 15 min),
  // or the conversation was written to after the host last saw a turn end (for up to a minute after the write).
  const mt = a.mtime || 0;
  const toolOpen = !!(live && live.lastTool && !live.lastTool.done && Date.now() - Date.parse(live.lastTool.at) < 15 * 60000);
  const wroteAfter = !!(run && run.statusSince && mt > run.statusSince + 2000 && Date.now() - mt < 60000);
  const status = run && run.alive ? (run.busy || toolOpen || wroteAfter ? 'busy' : 'idle') : s.status;
  const cwd = s.cwd || a.cwd || '';
  const worktree = gitlib.worktreeName(cwd);
  const note = store.global.sessionNotes[sessionId] || {};
  const h = health(a, live, status);
  if (note.replacedBy) h.suggestFresh = false;
  const perms = run && run.alive ? (run.pending || []) : [];
  if (perms.length) h.needsYou = true;
  return {
    state: agentState(status, h, s.statusSince, a.mtime || a.lastAt, live && live.background),
    sessionId, pid: s.pid, name: note.label || s.name || a.title || 'Untitled session', label: note.label || null, origName: s.name || a.title || null, cwd, status, statusSince: s.statusSince, startedAt: s.startedAt || a.firstAt,
    entrypoint: s.entrypoint, managed: !!run, runId: run && run.id, projectId: projectFor(sessionId, cwd),
    folder: cwd.split(/[\\/]/).filter(Boolean).pop() || '', worktree, branch: a.branch,
    model: a.model || (run && run.model) || null, provider: (run && run.provider) || 'claude', cost: a.cost, linesAdded: a.linesAdded, linesRemoved: a.linesRemoved, turns: a.turns, compactions: a.compactions,
    context: a.context, peakContext: a.peakContext, toolCalls: a.toolCalls, lastActivity: a.mtime || a.lastAt, firstPrompt: a.firstPrompt,
    filesTouched: a.filesTouched.slice(0, 15), role: note.role || null, leadOf: note.leadOf || null, taskId: note.taskId || null, replacedBy: note.replacedBy || null, replacedByName: note.replacedByName || null, permRequests: perms, permissionMode: (run && run.permissionMode) || a.permissionMode || null, readOnly: !!(run && run.readOnly),
    inbox: (store.global.inbox[sessionId] || []).length,
    ...(live || {}), health: h,
  };
}

// history: every transcript ever, summarised
function history() {
  const list = [];
  for (const f of allTranscripts()) {
    const a = updateIndexFor(f); if (!a || !a.firstAt) continue;
    list.push({ sessionId: a.sessionId, title: a.title, cwd: a.cwd, branch: a.branch, firstAt: a.firstAt, lastAt: a.lastAt, turns: a.turns,
      toolCalls: a.toolCalls, cost: a.cost, compactions: a.compactions, model: a.model, days: a.days, firstPrompt: a.firstPrompt,
      linesAdded: a.linesAdded, linesRemoved: a.linesRemoved, projectId: projectFor(a.sessionId, a.cwd) });
  }
  // Codex agents: summarised from the host's chat logs, same item shape plus provider: 'codex'
  for (const c of codexSessions()) {
    if (!c.firstAt) continue;
    list.push({ sessionId: c.sessionId, title: c.title, cwd: c.cwd, branch: c.branch, firstAt: c.firstAt, lastAt: c.lastAt, turns: c.turns,
      toolCalls: c.toolCalls, cost: null, compactions: c.compactions, model: c.model, days: c.days, firstPrompt: c.firstPrompt,
      linesAdded: 0, linesRemoved: 0, projectId: c.projectId || projectFor(c.sessionId, c.cwd), provider: c.provider });
  }
  return list.sort((x, y) => y.lastAt - x.lastAt);
}

// ---------------- Codex sessions (from <DATA_DIR>/chats, written by the agent host) ----------------
// <thread>.jsonl holds chat items; <thread>.meta.json the folder, branch, name and model. Logs from
// hosts older than v10 have no meta file: fall back to the host's saved run list.
const CHAT_DIR = () => path.join(store.DATA_DIR, 'chats');
let hostRunsCache = { mtime: 0, bySession: {} };
function hostRunsBySession() {
  const f = path.join(store.DATA_DIR, 'host-runs.json');
  let st; try { st = fs.statSync(f); } catch { return {}; }
  if (st.mtimeMs !== hostRunsCache.mtime) {
    const bySession = {};
    try { for (const r of JSON.parse(fs.readFileSync(f, 'utf8')).runs || []) if (r.sessionId && (r.provider === 'codex' || r.provider === 'antigravity')) { const o = bySession[r.sessionId]; if (!o || (r.startedAt || 0) > (o.startedAt || 0)) bySession[r.sessionId] = r; } } catch {}
    hostRunsCache = { mtime: st.mtimeMs, bySession };
  }
  return hostRunsCache.bySession;
}
const codexAggs = new Map(); // file -> aggregate, read incrementally as the log grows
function codexAgg(file) {
  let st; try { st = fs.statSync(file); } catch { return null; }
  let a = codexAggs.get(file);
  if (!a || st.size < a.offset) a = { sessionId: path.basename(file, '.jsonl'), offset: 0, firstAt: null, lastAt: null, turns: 0, toolCalls: 0, compactions: 0, days: {},
    firstPrompt: null, recentPrompts: [], lastText: null, plan: null, files: [] };
  if (st.size > a.offset) {
    const fd = fs.openSync(file, 'r'); const buf = Buffer.alloc(st.size - a.offset);
    try { fs.readSync(fd, buf, 0, buf.length, a.offset); } finally { fs.closeSync(fd); }
    const text = buf.toString('utf8'); const lastNl = text.lastIndexOf('\n');
    if (lastNl >= 0) {
      for (const line of text.slice(0, lastNl).split('\n')) {
        let it; try { it = JSON.parse(line); } catch { continue; }
        const at = it.at || null; if (at) { if (!a.firstAt) a.firstAt = at; a.lastAt = at; }
        const day = at ? localDay(at) : null; const d = day ? (a.days[day] ||= { turns: 0, tools: 0 }) : null;
        if (it.kind === 'user' && it.text) { a.turns++; if (d) d.turns++; if (!a.firstPrompt) a.firstPrompt = clip(it.text, 400); a.recentPrompts = [...a.recentPrompts, clip(it.text, 300)].slice(-3); }
        else if (it.kind === 'tool') {
          a.toolCalls++; if (d) d.tools++;
          if (it.rawName === 'Edit') for (const f of (it.files || String(it.detail || '').split(', ')).filter(Boolean)) a.files = [f, ...a.files.filter(x => x !== f)].slice(0, 30);
        }
        else if (it.kind === 'assistant' && it.text) a.lastText = clip(it.text, 2000);
        else if (it.kind === 'plan' && it.input && Array.isArray(it.input.todos)) a.plan = it.input.todos;
        else if (it.kind === 'divider' && /compacted/i.test(it.text || '')) a.compactions++;
      }
      a.offset += Buffer.byteLength(text.slice(0, lastNl + 1));
    }
    codexAggs.set(file, a);
  }
  return a;
}
function codexMeta(sessionId) {
  try { return JSON.parse(fs.readFileSync(path.join(CHAT_DIR(), sessionId + '.meta.json'), 'utf8')); } catch {}
  const r = hostRunsBySession()[sessionId];
  return r ? { sessionId, provider: r.provider, name: r.name, cwd: r.cwd, branch: r.branch || null, model: r.model || null, projectId: r.projectId || null } : {};
}
function codexSession(sessionId) {
  const file = codexChatFile(sessionId); if (!file) return null;
  const a = codexAgg(file); if (!a) return null;
  const m = codexMeta(sessionId);
  const note = store.global.sessionNotes[sessionId] || {};
  return { ...a, file, provider: m.provider || 'codex', cwd: m.cwd || null, branch: m.branch || null, model: m.model || null, projectId: m.projectId || null,
    title: note.label || m.name || clip(a.firstPrompt, 40) || (m.provider === 'antigravity' ? 'Antigravity session' : 'Codex session') };
}
function codexSessions() {
  let files = []; try { files = fs.readdirSync(CHAT_DIR()).filter(f => f.endsWith('.jsonl')); } catch {}
  return files.map(f => codexSession(path.basename(f, '.jsonl'))).filter(Boolean);
}
function codexHandoffBrief(sessionId) {
  const c = codexSession(sessionId); if (!c || !c.firstAt) return null;
  const lines = [
    `You are taking over from an earlier ${c.provider === 'antigravity' ? 'Antigravity' : 'Codex'} session ("${c.title}"). Continue its work.`,
    '', '## Where it was working', `- Folder: ${c.cwd || 'unknown'}`, c.branch ? `- Branch: ${c.branch}` : null,
    '', '## Original request', c.firstPrompt || '(unknown)',
  ];
  if (c.recentPrompts.length > 1) lines.push('', '## Most recent instructions from the user', ...c.recentPrompts.map(p => '- ' + p));
  if (c.plan) lines.push('', '## Its plan at handoff', ...c.plan.map(p => `- [${p.status === 'completed' ? 'x' : p.status === 'in_progress' ? '>' : ' '}] ${p.content}`));
  if (c.lastText) lines.push('', '## Its last message', c.lastText);
  if (c.files.length) lines.push('', '## Files it edited most recently', ...c.files.slice(0, 20).map(f => '- ' + f));
  lines.push('', `Its conversation log (one JSON item per line) is at ${c.file} if you need a specific detail (search it; don't read it whole).`,
    'Start by checking `git status` / `git log -5` to confirm the state, then carry on with the in-progress step.');
  return lines.filter(l => l !== null).join('\n');
}

// A brief a fresh session can pick up from.
function handoffBrief(sessionId) {
  const file = findTranscript(sessionId);
  if (!file) { const b = codexHandoffBrief(sessionId); if (b) return b; throw new Error('Transcript not found'); }
  const a = updateIndexFor(file); const live = liveDetail(file);
  const lines = [
    `You are taking over from an earlier Claude session ("${a.title || sessionId}") that had grown too long (${K(a.context)} tokens of context, compacted ${a.compactions}×). Continue its work.`,
    '', `## Where it was working`, `- Folder: ${a.cwd}`, a.branch ? `- Branch: ${a.branch}` : '',
    '', `## Original request`, a.firstPrompt || '(unknown)',
  ];
  if (live.recentPrompts.length) lines.push('', '## Most recent instructions from the user', ...live.recentPrompts.map(p => '- ' + p));
  if (live.plan) lines.push('', '## Its plan at handoff', ...live.plan.map(p => `- [${p.status === 'completed' ? 'x' : p.status === 'in_progress' ? '>' : ' '}] ${p.content}`));
  if (live.lastText) lines.push('', '## Its last message', live.lastText);
  if (a.filesTouched.length) lines.push('', '## Files it edited most recently', ...a.filesTouched.slice(0, 20).map(f => '- ' + f));
  lines.push('', `The full earlier transcript is at ${file} if you need a specific detail (search it; don't read it whole).`,
    'Start by checking `git status` / `git log -5` to confirm the state, then carry on with the in-progress step.');
  return lines.filter(l => l !== null).join('\n');
}

// ---------------- chat feed ----------------
// Turns a transcript into chat items. `after` is a byte offset from a previous call, so the page
// only fetches what's new. Without it, the last ~2 MB is read (older history: `before`).
function resultText(c) {
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) return c.map(x => x.type === 'text' ? x.text : x.type === 'image' ? '[image]' : '').join('\n');
  return '';
}
const imgOf = b => b && b.type === 'image' && b.source && b.source.type === 'base64' && b.source.data && b.source.data.length < 4_000_000 ? `data:${b.source.media_type || 'image/png'};base64,${b.source.data}` : null;
const imagesIn = c => Array.isArray(c) ? c.map(imgOf).filter(Boolean) : [];
// Codex agents have no Claude transcript: the agent host writes their chat as ready-made items,
// one JSON object per line, in <DATA_DIR>/chats/<thread id>.jsonl. Same paging as transcripts.
const codexChatFile = sessionId => /^[\w-]+$/.test(sessionId || '') ? path.join(store.DATA_DIR, 'chats', sessionId + '.jsonl') : null;
function codexChatItems(file, { after = null, before = null } = {}) {
  const size = fs.statSync(file).size;
  let start, end = size;
  if (after != null) start = Math.min(Number(after), size);
  else if (before != null) { end = Math.min(Number(before), size); start = Math.max(0, end - 1024 * 1024); }
  else start = Math.max(0, size - 1024 * 1024);
  const items = [];
  if (end > start) {
    const fd = fs.openSync(file, 'r'); const buf = Buffer.alloc(end - start); fs.readSync(fd, buf, 0, buf.length, start); fs.closeSync(fd);
    let text = buf.toString('utf8');
    if (start > 0 && after == null) { const nl = text.indexOf('\n'); start += Buffer.byteLength(text.slice(0, nl + 1)); text = text.slice(nl + 1); }
    const lastNl = text.lastIndexOf('\n');
    if (lastNl < text.length - 1) { end = start + Buffer.byteLength(text.slice(0, lastNl + 1)); text = text.slice(0, lastNl + 1); }
    for (const line of text.split('\n')) { if (!line) continue; try { const it = JSON.parse(line); if (it && it.kind) items.push(it); } catch {} }
  }
  return { file, start, end, size, items };
}
function chatItems(sessionId, { after = null, before = null } = {}) {
  const file = findTranscript(sessionId);
  if (!file) { const cf = codexChatFile(sessionId); if (cf && fs.existsSync(cf)) return codexChatItems(cf, { after, before }); throw new Error('No transcript for this session yet.'); }
  const size = fs.statSync(file).size;
  let start, end = size;
  if (after != null) start = Math.min(Number(after), size);
  else if (before != null) { end = Number(before); start = Math.max(0, end - 2 * 1024 * 1024); }
  else start = Math.max(0, size - 2 * 1024 * 1024);
  const items = [];
  if (end > start) {
    const fd = fs.openSync(file, 'r'); const buf = Buffer.alloc(end - start); fs.readSync(fd, buf, 0, buf.length, start); fs.closeSync(fd);
    let text = buf.toString('utf8');
    // align to whole lines: drop a partial first line (unless at a known boundary) and a partial last line
    if (start > 0 && after == null) { const nl = text.indexOf('\n'); text = text.slice(nl + 1); start += Buffer.byteLength(buf.toString('utf8').slice(0, nl + 1)); }
    const lastNl = text.lastIndexOf('\n');
    if (lastNl < text.length - 1) { end = start + Buffer.byteLength(text.slice(0, lastNl + 1)); text = text.slice(0, lastNl + 1); }
    for (const line of text.split('\n')) {
      if (!line || line.startsWith('{"type":"api-request') || line.length > 3_000_000) continue;
      let r; try { r = JSON.parse(line); } catch { continue; }
      const at = r.timestamp ? Date.parse(r.timestamp) : null;
      if (r.type === 'system' && r.subtype === 'compact_boundary') { items.push({ kind: 'divider', text: 'Conversation compacted', at }); continue; }
      if (r.isSidechain) continue;
      if (r.type === 'user') {
        if (r.isMeta || r.isCompactSummary) continue;
        const c = r.message?.content;
        if (Array.isArray(c) && c.some(b => b.type === 'tool_result')) {
          for (const b of c) if (b.type === 'tool_result') items.push({ kind: 'result', id: b.tool_use_id, error: !!b.is_error, text: clip(resultText(b.content), 4000), images: imagesIn(b.content), at });
          continue;
        }
        const t = userText(r.message); const im = imagesIn(c);
        if ((t && !isNoise(t)) || im.length) items.push({ kind: 'user', text: t && !isNoise(t) ? (t.length > 20000 ? t.slice(0, 20000) + '…' : t) : '', images: im, at });
        else if (t && /^\s*<side-sessions-event|^\s*<task-notification/.test(t)) items.push({ kind: 'divider', text: 'Background task update', at });
      } else if (r.type === 'assistant') {
        for (const b of r.message?.content || []) {
          if (b.type === 'text' && b.text.trim()) items.push({ kind: 'assistant', text: b.text, at });
          else if (b.type === 'tool_use') {
            if (/update_plan$/.test(b.name) || b.name === 'TodoWrite') items.push({ kind: 'plan', input: b.input, at });
            else items.push({ kind: 'tool', id: b.id, name: prettyTool(b.name), rawName: b.name, detail: clip(toolDetail(b.input), 300), input: clip(JSON.stringify(b.input, null, 1), 3000), at });
          }
        }
      }
    }
  }
  return { file, start, end, size, items };
}

// What's needed to continue a session in the dashboard: its folder, title and permission mode.
function sessionInfo(sessionId) {
  const file = findTranscript(sessionId); if (!file) return null;
  const a = updateIndexFor(file);
  // <config folder>/projects/<project>/<session>.jsonl: the folder tells which Claude account it belongs to
  return { cwd: a.cwd, title: a.title || clip(a.firstPrompt, 40) || 'Conversation', permissionMode: a.permissionMode || null, projectId: projectFor(sessionId, a.cwd),
    claudeDir: path.dirname(path.dirname(path.dirname(file))) };
}

module.exports = { sessionInfo, liveAgents, history, handoffBrief, projectFor, findTranscript, updateIndexFor, allTranscripts, chatItems, localDay, pendingDays, _test: { liveDetail, agentState, ingestRecord, blankAgg } };
