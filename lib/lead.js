// Project Lead agents: one agent per project that finds work on the board, starts and stops team
// agents to do it (up to a limit the user sets), reviews their results and keeps the board current.
// Mode 'manage' runs the lead read-only (no file-editing tools); 'manage+dev' lets it develop too.
//
// State lives in G().leads[projectId] = { sessionId, runId, name, maxAgents, mode, paused, keepBusy,
// prodMinutes, model, effort, team: [{ runId, sessionId, name, taskId, cwd, branch, startedAt, endedAt }], createdAt }.
// Lead tools reach us through server.js agentTool → tool(name, args, { me, run, agent, project, cwd }).

let ctx = null;
const G = () => ctx.G();
const leads = () => (G().leads ||= {});
const MODES = ['manage', 'manage+dev'];
const PERMS = ['auto', 'acceptEdits', 'plan', 'default'];
const EFFORTS = ['', 'low', 'medium', 'high', 'xhigh', 'max'];
const MAX_LIMIT = 12;
const clampMax = n => Math.max(1, Math.min(MAX_LIMIT, Math.round(Number(n) || 3)));
const clip = (s, n) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
const save = () => ctx.store.saveGlobal();

// ---------------------------------------------------------------- runs and agents
const runs = () => ctx.runner.list() || [];
// The current host run for a conversation: a resumed or reconfigured agent gets a new run id but keeps its session id.
function runFor(ref) {
  if (!ref) return null;
  const all = runs().filter(r => (ref.sessionId && r.sessionId === ref.sessionId) || (ref.runId && r.id === ref.runId));
  return all.find(r => r.alive) || all.sort((a, b) => (b.startedAt || 0) - (a.startedAt || 0))[0] || null;
}
const agentFor = sid => sid ? ctx.liveAgents().find(a => a.sessionId === sid) || null : null;
// Keep a record's runId/sessionId in step with the host.
function sync(ref) {
  const r = runFor(ref); if (!r) return null;
  let dirty = false;
  if (r.id !== ref.runId) { ref.runId = r.id; dirty = true; }
  if (r.sessionId && r.sessionId !== ref.sessionId) { ref.sessionId = r.sessionId; dirty = true; }
  if (dirty) save();
  return r;
}
// working | waiting | idle | asleep | permission | starting | stopped
function stateOf(ref) {
  const r = runFor(ref);
  if (!r || !r.alive) return 'stopped';
  if ((r.pending || []).length) return 'permission';
  const a = agentFor(r.sessionId || ref.sessionId);
  if (a) return a.state;
  if (!r.sessionId) return 'starting';
  return r.busy ? 'working' : 'idle';
}
const alive = ref => { const r = runFor(ref); return !!(r && r.alive); };
const activeTeam = L => (L.team || []).filter(alive);
function tagSession(sid, patch) {
  if (!sid) return;
  const cur = G().sessionNotes[sid] || {};
  if (Object.keys(patch).every(k => cur[k] === patch[k])) return;
  G().sessionNotes[sid] = { ...cur, ...patch }; save(); ctx.invalidateAgents();
}
function log(pid, text, taskId) {
  try { const p = ctx.store.getProject(pid); ctx.store.logEvent(p, 'lead', text, (leads()[pid] || {}).name || 'lead', taskId); ctx.store.saveProject(p); } catch {}
}

// ---------------------------------------------------------------- prompts
function boardPrompt(meta) {
  // The standard board prompt from lib/runner.js (needed when we replace the whole system prompt on reconfigure).
  if (ctx.runner && typeof ctx.runner.boardSystemPrompt === 'function') return ctx.runner.boardSystemPrompt({ projectId: meta.id });
  return [ // fallback for an older runner
    `You are an agent managed from the user's Dandori dashboard for the project "${meta.name}".`,
    'Use the dandori MCP tools to read the project board (directives, systems, tasks), report bugs and technical debt you find, and link commits to tasks.',
    'Put the task id in commit messages (e.g. "T12: ...") so the dashboard links the commit to the task.',
    'Before editing a file another agent is likely to touch, call dandori claim_files; if a file is claimed by someone else, coordinate instead of editing it.',
    'Check dandori inbox when you start and between major steps: the user may have left you instructions there.',
  ].join('\n');
}
function leadPrompt(meta, L) {
  const manage = L.mode === 'manage';
  return [
    `## You are the project Lead for "${meta.name}"`,
    'The user appointed you to run this project\'s work through a team of agents. You find work on the board, hand it out, review the results and keep the board accurate.',
    '',
    '## Limits and mode',
    `- You may run at most ${L.maxAgents} team agent${L.maxAgents === 1 ? '' : 's'} at once. start_agent refuses beyond that; stop agents you no longer need to free a slot. The user can change the limit at any time; team_status always shows the current one.`,
    manage
      ? '- Mode: MANAGE ONLY. You coordinate; you never write or edit code, configs or docs yourself. File-editing tools are disabled for you, and you must not change files any other way (no shell redirects, scripts, git commits or merges). Delegate every change to a team agent.'
      : '- Mode: MANAGE + DEVELOP. You may also do development yourself, but coordinating comes first: keep slots used well and reviews done before you take a task yourself. When you do, claim the task (claim_task) and files (claim_files) like any other agent.',
    '- If team_status says you are paused, do not start new agents; keep reviewing, messaging and stopping the current ones.',
    '',
    '## Finding work',
    '- overview: systems with completion and blockers, open bugs and debt. list_tasks with stage todo, and in_progress (an in-progress task whose agent is gone needs a new one).',
    '- Prefer tasks in systems that are not blocked by unfinished dependencies, then critical and high bugs. Avoid giving two agents work on the same files.',
    '- If a task is too big or vague, split it: create_task with a short imperative title, a description that says what done looks like, and an estimate.',
    '',
    '## Delegating',
    '- Prefer small, well-scoped tasks (a few hours of work) with clear done criteria. One task per agent.',
    '- start_agent with taskId (the agent receives the full task brief) and crisp instructions: the goal, the files or area, how to verify (which tests to run), and what to report back.',
    '- Agents start in their own git worktree and branch by default, so they don\'t collide. Don\'t merge or push branches unless the user asked you to; log which branches are ready instead.',
    '- To give an idle team agent its next task, use assign_task when its context is relevant; otherwise stop it and start a fresh one.',
    '',
    '## Supervising',
    '- Dandori messages you (lines starting with "[Dandori]") when a team agent finishes a turn, asks something, stops, or waits for the user\'s permission. Permission prompts are for the user; you can\'t answer them.',
    '- Review before assigning more: read_agent to see what it did, get_item for the task stage and notes, and check that tests were run and passed. If the work is incomplete or wrong, message_agent with specific feedback.',
    '- Never mark a task validated: only the user validates. Agents set implemented and tested.',
    '- Stop agents that are finished or no longer needed (stop_agent); their conversation is kept.',
    '',
    '## Reporting',
    '- Use log for milestones and decisions (started an agent on T4; T4 implemented on branch X; T7 blocked on Y). Keep your chat replies short.',
    '- When there is nothing useful left to start or review, reply with one line beginning NO_WORK: and the reason, then stop.',
  ].join('\n');
}
function kickoff(meta, L, extra) {
  return [
    `You are now the Lead of "${meta.name}". You can run up to ${L.maxAgents} team agent${L.maxAgents === 1 ? '' : 's'} at once, in ${L.mode === 'manage' ? 'manage-only mode (you coordinate; you do not edit files)' : 'manage + develop mode'}.`,
    'Start with team_status, then overview and list_tasks to see what needs doing. Pick well-scoped work, start agents for it with clear briefs, and log your plan.',
    extra ? '\n## Notes from the user\n' + extra : '',
  ].filter(Boolean).join('\n');
}
const TEAM_PROMPT = [
  '## You are on a project Lead\'s team',
  'You were started by the project Lead, another agent that coordinates this project\'s work for the user. Its messages arrive starting with "[Lead]"; treat them as instructions from the user\'s coordinator.',
  '- Do the brief you were given. If you notice other problems, record them with report_issue rather than fixing them.',
  '- Keep your task\'s stage current (implemented, then tested once tests cover it and pass). Never mark it validated.',
  '- Commit your work on your branch with the task id in the message.',
  '- When you finish or get stuck, end your turn with a short summary: what changed (files, commits, branch), how you verified it, and what is left or blocking. The lead reads it.',
].join('\n');

// ---------------------------------------------------------------- appoint / change / dismiss
async function appoint(pid, b) {
  const meta = ctx.projMeta(pid); if (!meta) throw new Error('No such project');
  const cur = leads()[pid];
  if (cur && alive(cur)) throw new Error('This project already has a lead. Dismiss it first.');
  const L = {
    sessionId: null, runId: null, name: '', maxAgents: clampMax(b.maxAgents), mode: MODES.includes(b.mode) ? b.mode : 'manage',
    paused: false, keepBusy: b.keepBusy !== false, prodMinutes: Math.max(5, Math.min(240, Math.round(Number(b.prodMinutes) || 15))),
    model: b.model || '', effort: EFFORTS.includes(b.effort) ? b.effort : '', team: cur ? (cur.team || []).filter(alive) : [], createdAt: Date.now(),
  };
  const sys = leadPrompt(meta, L);
  if (b.sessionId) {
    // Promote an agent Dandori already runs: restart it with the lead prompt and permissions, then brief it.
    const r = runFor({ sessionId: b.sessionId });
    if (!r) throw new Error('Only agents Dandori runs can be promoted. Start a new lead instead.');
    if (r.projectId && r.projectId !== pid) throw new Error('That agent belongs to another project.');
    if (Object.entries(leads()).some(([k, x]) => k !== pid && x.sessionId === b.sessionId)) throw new Error('That agent is already the lead of another project.');
    L.sessionId = b.sessionId; L.runId = r.id; L.name = r.name;
    L.team = L.team.filter(m => m.sessionId !== b.sessionId);
    leads()[pid] = L; save();
    await ctx.runner.reconfigure(r.id, { readOnly: L.mode === 'manage', systemPrompt: boardPrompt(meta) + '\n\n' + sys });
    const nr = await ctx.runner.send(r.id, '[Dandori] ' + kickoff(meta, L, b.instructions) + '\nYour lead tools (team_status, start_agent, stop_agent, message_agent, assign_task, read_agent) are available now.');
    if (nr && nr.id) L.runId = nr.id;
  } else {
    if (!meta.root) throw new Error('Set a folder for this project first: the lead works from the project folder.');
    L.name = clip(b.name || `Lead · ${meta.name}`, 60);
    leads()[pid] = L; save();
    try {
      const run = await ctx.runner.start({ name: L.name, projectId: pid, cwd: meta.root, prompt: kickoff(meta, L, b.instructions), model: L.model, effort: L.effort,
        permissionMode: 'auto', readOnly: L.mode === 'manage', systemPrompt: sys, role: 'lead' });
      L.runId = run.id; if (run.sessionId) L.sessionId = run.sessionId;
    } catch (e) { delete leads()[pid]; save(); throw e; }
  }
  save(); ctx.invalidateAgents(); await ctx.runner.refresh().catch(() => {});
  log(pid, `${L.name} appointed as project lead (${L.mode === 'manage' ? 'manage only' : 'manage + develop'}, up to ${L.maxAgents} agents)`);
  return view(pid);
}

async function change(pid, b) {
  const L = leads()[pid]; if (!L) throw new Error('This project has no lead.');
  const meta = ctx.projMeta(pid); const notes = [];
  if (b.maxAgents !== undefined && clampMax(b.maxAgents) !== L.maxAgents) {
    L.maxAgents = clampMax(b.maxAgents); notes.push(`The user changed your team limit to ${L.maxAgents} agent${L.maxAgents === 1 ? '' : 's'} at once.`);
    const over = activeTeam(L).length - L.maxAgents; if (over > 0) notes.push(`You are ${over} over the new limit: stop ${over} agent${over > 1 ? 's' : ''} once ${over > 1 ? 'they finish' : 'it finishes'} its current step.`);
  }
  if (b.paused !== undefined && !!b.paused !== !!L.paused) {
    L.paused = !!b.paused; notes.push(L.paused ? 'The user paused you: do not start new agents. Keep reviewing and messaging your current team.' : 'The user resumed you: you may start agents again.');
  }
  if (b.keepBusy !== undefined) L.keepBusy = !!b.keepBusy;
  if (b.prodMinutes !== undefined) L.prodMinutes = Math.max(5, Math.min(240, Math.round(Number(b.prodMinutes) || 15)));
  if (b.keepBusy !== undefined || b.prodMinutes !== undefined) applyProd(L);
  let restarted = false;
  if (b.mode !== undefined && MODES.includes(b.mode) && b.mode !== L.mode) {
    L.mode = b.mode; save();
    const r = sync(L);
    const msg = L.mode === 'manage' ? 'The user switched you to MANAGE ONLY: from now on you coordinate and never edit files yourself; delegate all changes to team agents. File-editing tools are now disabled.'
      : 'The user switched you to MANAGE + DEVELOP: you may now also do development yourself when coordinating is under control. Claim tasks and files like any other agent.';
    if (r) {
      await ctx.runner.reconfigure(r.id, { readOnly: L.mode === 'manage', systemPrompt: boardPrompt(meta) + '\n\n' + leadPrompt(meta, L) });
      if (r.alive) { const nr = await ctx.runner.send(r.id, '[Dandori] ' + [msg, ...notes].join('\n')); if (nr && nr.id) L.runId = nr.id; notes.length = 0; restarted = true; }
      else notes.push(msg);
    }
    log(pid, `Lead switched to ${L.mode === 'manage' ? 'manage only' : 'manage + develop'}`);
  }
  save();
  if (restarted) await ctx.runner.refresh().catch(() => {});
  if (notes.length) tell(pid, notes.join('\n'), true);
  return { ...view(pid), restarted };
}

async function dismiss(pid, b) {
  const L = leads()[pid]; if (!L) return view(pid);
  const stopped = [];
  if (b.stopTeam) for (const m of activeTeam(L)) { const r = runFor(m); if (r) { await ctx.runner.stop(r.id); stopped.push(m.name); } }
  if (G().prods && L.sessionId && G().prods[L.sessionId]) G().prods[L.sessionId].enabled = false;
  if (L.sessionId) tagSession(L.sessionId, { role: null, leadOf: null });
  const r = runFor(L);
  if (b.stopLead && r && r.alive) await ctx.runner.stop(r.id);
  else if (r && r.alive) ctx.runner.send(r.id, '[Dandori] The user dismissed you as project lead. Your lead tools no longer work; do not start or manage agents any more.').catch(() => {});
  for (const m of L.team || []) if (m.sessionId) tagSession(m.sessionId, { role: null, leadOf: null });
  delete leads()[pid]; save(); ctx.invalidateAgents();
  log(pid, `${L.name || 'Lead'} dismissed${stopped.length ? `; stopped ${stopped.join(', ')}` : ''}`);
  return view(pid);
}

function applyProd(L) {
  if (!L.sessionId) return;
  const prods = (G().prods ||= {});
  const pr = prods[L.sessionId] || (prods[L.sessionId] = { enabled: false, minutes: L.prodMinutes || 15 });
  const was = pr.enabled; pr.enabled = !!L.keepBusy; pr.minutes = L.prodMinutes || 15;
  if (pr.enabled && !was) { pr.pausedAt = null; pr.lastAt = Date.now(); }
  save();
}

// ---------------------------------------------------------------- views
function memberView(m, L) {
  const r = runFor(m); const sid = (r && r.sessionId) || m.sessionId; const a = agentFor(sid);
  const p = ctx.store.getProject(Object.keys(leads()).find(k => leads()[k] === L));
  const taskId = (a && a.taskId) || m.taskId || null; const t = taskId && p ? p.tasks.find(x => x.id === taskId) : null;
  const tool = a && a.lastTool ? `${a.lastTool.name} ${a.lastTool.detail || ''}`.trim() : '';
  return { name: (r && r.name) || m.name, sessionId: sid, runId: r ? r.id : m.runId, state: stateOf(m), alive: !!(r && r.alive), taskId, taskTitle: t ? t.title : null, taskStage: t ? t.stage : null,
    branch: m.branch || (a && a.branch) || null, worktree: !!m.worktree, current: a ? (a.state === 'working' ? tool : clip(a.lastText, 160)) : '', lastActivity: Math.max((a && a.lastActivity) || 0, (r && r.statusSince) || 0) || null,
    permission: r && (r.pending || [])[0] ? `${r.pending[0].tool} ${r.pending[0].description || ''}`.trim() : null, startedAt: m.startedAt, endedAt: r && !r.alive ? r.endedAt || m.endedAt || null : null, model: (a && a.model) || m.model || null };
}
function view(pid) {
  const meta = ctx.projMeta(pid); if (!meta) throw new Error('No such project');
  const L = leads()[pid];
  const snap = ctx.gitCache[pid]; const git = !!(snap && !snap.error);
  const projAgents = ctx.liveAgents().filter(a => a.projectId === pid);
  const managedRuns = runs().filter(r => r.projectId === pid && r.sessionId);
  // agents that could be promoted: ones Dandori runs (alive or resumable), most recent first
  const seen = new Set(); const candidates = [];
  for (const r of managedRuns.sort((a, b) => (b.alive - a.alive) || (b.startedAt || 0) - (a.startedAt || 0))) {
    if (seen.has(r.sessionId) || (L && r.sessionId === L.sessionId) || (L && (L.team || []).some(m => m.sessionId === r.sessionId))) continue;
    if (G().assistant && G().assistant.sessions && G().assistant.sessions[r.sessionId]) continue;
    seen.add(r.sessionId); const a = agentFor(r.sessionId);
    candidates.push({ sessionId: r.sessionId, name: r.name, alive: !!r.alive, state: r.alive ? (a ? a.state : r.busy ? 'working' : 'idle') : 'stopped', at: r.alive ? r.startedAt : r.endedAt });
    if (candidates.length >= 15) break;
  }
  if (!L) return { projectId: pid, lead: null, candidates, git, hasRoot: !!meta.root };
  const r = sync(L); const sid = L.sessionId; const a = agentFor(sid);
  const team = (L.team || []).map(m => memberView(m, L)).sort((x, y) => (y.alive - x.alive) || (y.startedAt || 0) - (x.startedAt || 0));
  const teamSids = new Set(team.map(m => m.sessionId).filter(Boolean));
  const pr = sid && G().prods ? G().prods[sid] : null;
  return {
    projectId: pid, git, hasRoot: !!meta.root, candidates,
    lead: { name: (r && r.name) || L.name, sessionId: sid, runId: r ? r.id : L.runId, state: stateOf(L), alive: !!(r && r.alive), mode: L.mode, maxAgents: L.maxAgents, paused: !!L.paused,
      keepBusy: !!L.keepBusy, prodMinutes: L.prodMinutes || 15, prodPaused: pr && pr.pausedAt ? pr.pausedReason || 'no work' : null, model: (a && a.model) || L.model || null, effort: L.effort || '',
      createdAt: L.createdAt, lastActivity: a ? a.lastActivity : (r && r.statusSince) || null, current: a ? (a.state === 'working' && a.lastTool ? `${a.lastTool.name} ${a.lastTool.detail || ''}`.trim() : clip(a.lastText, 200)) : '',
      permission: r && (r.pending || [])[0] ? `${r.pending[0].tool} ${r.pending[0].description || ''}`.trim() : null,
      used: team.filter(m => m.alive).length, team, others: projAgents.filter(x => x.sessionId !== sid && !teamSids.has(x.sessionId)).map(x => ({ name: x.name, sessionId: x.sessionId, state: x.state, taskId: x.taskId })) },
  };
}

// ---------------------------------------------------------------- notifications to the lead
const seen = new Map();   // member key -> last state
const queue = {};         // pid -> { lines: [], since }
function tell(pid, line, now) {
  const q = (queue[pid] ||= { lines: [], since: Date.now() });
  if (!q.lines.length) q.since = Date.now();
  q.lines.push(line); if (q.lines.length > 20) q.lines.splice(0, q.lines.length - 20);
  if (now) flush(pid, true);
}
function flush(pid, force) {
  const q = queue[pid]; const L = leads()[pid]; if (!q || !q.lines.length || !L) return;
  const r = runFor(L);
  if (!r || !r.alive) { if (Date.now() - q.since > 30 * 60000) q.lines = []; return; } // never wake a stopped lead
  const a = agentFor(r.sessionId);
  const busy = r.busy || (a && a.state === 'working') || (r.pending || []).length;
  if (busy && !force && Date.now() - q.since < 120000) return; // batch until its turn ends (at most 2 minutes)
  const used = activeTeam(L).length;
  const text = `[Dandori] Team update:\n${q.lines.map(l => '- ' + l).join('\n')}\nSlots: ${used} / ${L.maxAgents} in use${L.paused ? ' (you are paused: do not start new agents)' : ''}. Review with read_agent before assigning more.`;
  q.lines = [];
  ctx.runner.send(r.id, text).catch(() => {});
}
function tick() {
  for (const [pid, L] of Object.entries(leads())) {
    if (!ctx.projMeta(pid)) { delete leads()[pid]; save(); continue; }
    const lr = sync(L);
    if (L.sessionId) {
      tagSession(L.sessionId, { role: 'lead', leadOf: pid });
      if (L.keepBusy && !(G().prods && G().prods[L.sessionId] && G().prods[L.sessionId].enabled) && !L.prodApplied) { applyProd(L); L.prodApplied = true; save(); }
    }
    let dirty = false;
    for (const m of L.team || []) {
      const r = sync(m);
      if (m.sessionId) tagSession(m.sessionId, { role: 'team', leadOf: pid });
      const st = stateOf(m); const key = pid + ':' + (m.sessionId || m.runId); const prev = seen.get(key); seen.set(key, st);
      if (r && !r.alive && !m.endedAt) { m.endedAt = r.endedAt || Date.now(); dirty = true; }
      if (r && r.alive && m.endedAt) { m.endedAt = null; dirty = true; }
      if (prev === undefined || prev === st) continue;
      const a = agentFor(m.sessionId); const who = `${m.name}${m.taskId ? ` (${m.taskId})` : ''}`;
      if (st === 'stopped') { if (m.stoppedByLead) m.stoppedByLead = false; else tell(pid, `${who} stopped${r && r.exitCode ? ` (exit code ${r.exitCode})` : ''}.`); }
      else if (st === 'permission') tell(pid, `${who} is waiting for the user's permission: ${clip(r.pending[0].tool + ' ' + (r.pending[0].description || ''), 160)}. The user has been notified; you can't answer it.`);
      else if (st === 'waiting' && prev !== 'permission') tell(pid, `${who} is asking something: "${clip(a && a.lastText, 300)}". Answer with message_agent if you can.`);
      else if (st === 'idle' && (prev === 'working' || prev === 'starting')) tell(pid, `${who} finished its turn: "${clip(a && a.lastText, 300)}"`);
    }
    // forget members that ended long ago
    const before = (L.team || []).length;
    L.team = (L.team || []).filter(m => !m.endedAt || Date.now() - m.endedAt < 12 * 3600000);
    if (dirty || L.team.length !== before) save();
    if (lr) flush(pid);
  }
}

// ---------------------------------------------------------------- lead tools
const TOOLS = {
  team_status: true, start_agent: true, stop_agent: true, message_agent: true, assign_task: true, read_agent: true,
  lead_whoami: true, // internal: lets the MCP server decide whether to list the lead tools
};
async function callerLead(c) {
  const match = () => {
    const run = c.run || runs().find(r => r.id === c.agent);
    for (const [pid, L] of Object.entries(leads())) {
      if (run && ((run.sessionId && run.sessionId === L.sessionId) || run.id === L.runId)) return [pid, L];
      if (c.me && c.me === L.sessionId) return [pid, L];
    }
    return null;
  };
  let hit = match();
  if (!hit && c.agent && /^run-/.test(c.agent)) { try { await ctx.runner.refresh(); } catch {} hit = match(); } // a just-resumed lead
  return hit;
}
function findAgent(pid, L, q) {
  const h = String(q || '').trim().toLowerCase(); if (!h) return null;
  const team = (L.team || []).map(m => { const r = runFor(m); return { name: (r && r.name) || m.name, sessionId: (r && r.sessionId) || m.sessionId, runId: r ? r.id : m.runId, member: m }; });
  const others = ctx.liveAgents().filter(a => a.projectId === pid && a.sessionId !== L.sessionId).map(a => ({ name: a.name, sessionId: a.sessionId, runId: a.runId, member: null }));
  const all = [...team, ...others.filter(o => !team.some(t => t.sessionId && t.sessionId === o.sessionId))];
  return all.find(x => (x.sessionId || '').toLowerCase() === h || (x.runId || '').toLowerCase() === h) || all.find(x => x.name.toLowerCase() === h)
    || all.find(x => x.member && x.member.taskId && x.member.taskId.toLowerCase() === h) || all.find(x => x.name.toLowerCase().includes(h)) || all.find(x => h.length >= 6 && (x.sessionId || '').startsWith(h)) || null;
}
const ago = t => { if (!t) return 'unknown'; const s = Math.round((Date.now() - t) / 1000); return s < 60 ? s + 's ago' : s < 3600 ? Math.round(s / 60) + 'm ago' : Math.round(s / 3600) + 'h ago'; };

async function tool(name, args = {}, c = {}) {
  const hit = await callerLead(c);
  if (name === 'lead_whoami') return hit ? { lead: true, projectId: hit[0] } : { lead: false };
  if (!hit) return { error: 'Only a project lead can use this tool. The user appoints a lead on the project\'s Overview page in Dandori.' };
  const [pid, L] = hit; const meta = ctx.projMeta(pid);
  switch (name) {
    case 'team_status': {
      const v = view(pid).lead;
      const L2 = [`Project: ${meta.name} (${pid})`, `You: ${v.name}, mode ${L.mode === 'manage' ? 'manage only (do not edit files)' : 'manage + develop'}${L.paused ? ', PAUSED by the user (do not start new agents)' : ''}.`,
        `Team slots: ${v.used} / ${L.maxAgents} in use, ${Math.max(0, L.maxAgents - v.used)} free.`, ''];
      const running = v.team.filter(m => m.alive); const ended = v.team.filter(m => !m.alive);
      L2.push('## Your running agents', ...(running.length ? running.map(m => `- ${m.name} [${m.state}] session ${m.sessionId || '(starting)'}${m.taskId ? ` task ${m.taskId}${m.taskStage ? ` (${m.taskStage})` : ''}` : ''}${m.branch ? ` branch ${m.branch}` : ''}; last activity ${ago(m.lastActivity)}${m.permission ? `; waiting for the user's permission: ${m.permission}` : m.current ? `; ${m.state === 'working' ? 'now' : 'last said'}: ${clip(m.current, 200)}` : ''}`) : ['- none']), '');
      if (ended.length) L2.push('## Your stopped agents (message_agent resumes one; it then counts toward the limit)', ...ended.map(m => `- ${m.name} session ${m.sessionId || '?'}${m.taskId ? ` task ${m.taskId}${m.taskStage ? ` (${m.taskStage})` : ''}` : ''}, stopped ${ago(m.endedAt)}`), '');
      L2.push('## Other agents in this project (not on your team; don\'t stop them)', ...(v.others.length ? v.others.map(o => `- ${o.name} [${o.state}] session ${o.sessionId}${o.taskId ? ` task ${o.taskId}` : ''}`) : ['- none']));
      return L2.join('\n');
    }
    case 'start_agent': {
      if (L.paused) return { error: 'The user has paused you: do not start new agents right now. You can still review, message and stop your current team.' };
      const used = activeTeam(L).length;
      if (used >= L.maxAgents) return { error: `Team limit reached: ${used} of ${L.maxAgents} agents are running. Stop an agent that is finished or idle (stop_agent), or assign_task to an idle one, before starting another.` };
      const p = ctx.store.getProject(pid);
      const task = args.taskId ? p.tasks.find(t => t.id === String(args.taskId).toUpperCase() || t.id === args.taskId) : null;
      if (args.taskId && !task) return { error: `No task ${args.taskId}. Use list_tasks to see task ids, or create_task first.` };
      if (!task && !String(args.instructions || '').trim()) return { error: 'Give the agent instructions (or a taskId).' };
      if (task && task.assignee && task.assignee !== L.sessionId && ctx.liveAgents().some(a => a.sessionId === task.assignee)) return { error: `${task.id} is already assigned to a running agent (${(agentFor(task.assignee) || {}).name || task.assignee}). Pick another task.` };
      const snap = ctx.gitCache[pid] || await ctx.refreshGit(pid).catch(() => null);
      const isGit = !!(snap && !snap.error);
      const where = args.worktree === 'same' || !isGit ? 'same' : 'new';
      const nm = clip(args.name || (task ? `${task.id} ${task.title}` : 'Agent'), 48);
      let cwd = meta.root, branch = null;
      if (!cwd) return { error: 'This project has no folder set.' };
      if (where === 'new') {
        try { const wt = await ctx.gitlib.addWorktree(snap.root || meta.root, args.name || (task ? task.id + '-' + task.title : 'agent'), snap.base || 'HEAD'); cwd = wt.path; branch = wt.branch; ctx.refreshGit(pid, true).catch(() => {}); }
        catch (e) { return { error: 'Could not create a worktree: ' + e.message + '. Try worktree "same".' }; }
      }
      const instr = String(args.instructions || '').trim();
      const prompt = (task ? ctx.taskBrief(pid, task.id) + (instr ? '\n\n## Instructions from your lead\n' + instr : '') : instr)
        + `\n\n(You were started by ${L.name || 'the project lead'}, which coordinates this project. When done, end with a short summary for it.)`;
      const model = String(args.model || '').toLowerCase(); const effort = EFFORTS.includes(args.effort) ? args.effort : '';
      const permissionMode = PERMS.includes(args.permissionMode) ? args.permissionMode : 'auto';
      let run;
      try { run = await ctx.runner.start({ name: nm, projectId: pid, taskId: task ? task.id : undefined, cwd, branch, prompt, model, effort, permissionMode, systemPrompt: TEAM_PROMPT, role: 'team' }); }
      catch (e) { return { error: 'Could not start the agent: ' + e.message }; }
      (L.team ||= []).push({ runId: run.id, sessionId: run.sessionId || null, name: nm, taskId: task ? task.id : null, cwd, branch, worktree: where === 'new', model, startedAt: Date.now(), endedAt: null });
      save(); ctx.invalidateAgents();
      log(pid, `Lead started ${nm}${task ? ' on ' + task.id : ''}${branch ? ' (branch ' + branch + ')' : ''}`, task ? task.id : undefined);
      return `Started "${nm}"${task ? ` on ${task.id}` : ''} in ${branch ? `a new worktree on branch ${branch}` : cwd}. Run id ${run.id}; its session id appears in team_status within a few seconds. Slots: ${used + 1} / ${L.maxAgents}. You'll get a [Dandori] message when it finishes its turn or needs something.`;
    }
    case 'stop_agent': {
      const t = findAgent(pid, L, args.agent);
      if (!t) return { error: `No agent matches "${args.agent}". Use team_status for names and session ids.` };
      if (!t.member) return { error: `${t.name} is not on your team (the user or someone else started it). Ask the user if it should be stopped.` };
      const r = runFor(t.member); if (!r || !r.alive) return `${t.name} is already stopped.`;
      t.member.stoppedByLead = true; await ctx.runner.stop(r.id); t.member.endedAt = Date.now(); save();
      log(pid, `Lead stopped ${t.name}`, t.member.taskId || undefined);
      return `Stopped ${t.name}. Its conversation is kept; message_agent resumes it. Slots: ${activeTeam(L).filter(m => m !== t.member).length} / ${L.maxAgents}.`;
    }
    case 'message_agent': {
      const text = String(args.text || '').trim(); if (!text) return { error: 'Empty message.' };
      const t = findAgent(pid, L, args.agent); if (!t) return { error: `No agent matches "${args.agent}". Use team_status for names and session ids.` };
      return deliver(pid, L, t, '[Lead] ' + text);
    }
    case 'assign_task': {
      const p = ctx.store.getProject(pid);
      const task = p.tasks.find(x => x.id === String(args.taskId || '').toUpperCase() || x.id === args.taskId); if (!task) return { error: `No task ${args.taskId}.` };
      const t = findAgent(pid, L, args.agent); if (!t) return { error: `No agent matches "${args.agent}". Use team_status for names and session ids.` };
      if (!t.sessionId) return { error: `${t.name} is still starting; try again in a few seconds.` };
      if (task.assignee && task.assignee !== t.sessionId && ctx.liveAgents().some(a => a.sessionId === task.assignee)) return { error: `${task.id} is already assigned to a running agent (${(agentFor(task.assignee) || {}).name || task.assignee}).` };
      ctx.store.updateItem(pid, task.id, { assignee: t.sessionId, stage: task.stage === 'todo' ? 'in_progress' : task.stage }, L.name || 'lead');
      tagSession(t.sessionId, { taskId: task.id });
      if (t.member) { t.member.taskId = task.id; save(); }
      const res = await deliver(pid, L, t, `[Lead] Your next task is ${task.id}. Here is its brief:\n\n${ctx.taskBrief(pid, task.id)}${args.instructions ? '\n\n## Instructions from your lead\n' + args.instructions : ''}`);
      if (res && res.error) return res;
      log(pid, `Lead assigned ${task.id} to ${t.name}`, task.id);
      return `Assigned ${task.id} to ${t.name} and sent it the brief. ${typeof res === 'string' ? res : ''}`.trim();
    }
    case 'read_agent': {
      const t = findAgent(pid, L, args.agent); const sid = t ? t.sessionId : args.agent;
      if (!sid) return { error: `${t ? t.name + ' has no conversation yet (still starting).' : `No agent matches "${args.agent}".`}` };
      let feed; try { feed = ctx.agents.chatItems(sid); } catch { return { error: `No conversation found for "${args.agent}". Use team_status for names and session ids.` }; }
      const n = Math.min(Number(args.limit) || 30, 120);
      const lines = feed.items.filter(i => ['user', 'assistant', 'tool', 'divider'].includes(i.kind)).slice(-n).map(i =>
        i.kind === 'tool' ? `  [tool] ${i.name} ${i.detail || ''}` : i.kind === 'divider' ? `--- ${i.text} ---` : `${i.kind === 'user' ? 'USER' : 'AGENT'}: ${(i.text || '').slice(0, 2500)}`);
      return `Agent: ${t ? t.name + ' (' + (t.member ? stateOf(t.member) : (agentFor(sid) || {}).state || 'unknown') + ')' : sid}\n\n` + lines.join('\n');
    }
  }
  return { error: 'Unknown lead tool ' + name };
}
async function deliver(pid, L, t, text) {
  const r = t.member ? runFor(t.member) : runFor({ sessionId: t.sessionId, runId: t.runId });
  if (r) {
    if (!r.alive) {
      if (!t.member) return { error: `${t.name} is not running and isn't on your team.` };
      if (L.paused) return { error: `${t.name} is stopped and you are paused, so it can't be resumed now.` };
      const used = activeTeam(L).length; if (used >= L.maxAgents) return { error: `${t.name} is stopped, and resuming it would exceed your limit (${used} / ${L.maxAgents} running). Stop another agent first.` };
    }
    const nr = await ctx.runner.send(r.id, text);
    if (t.member && nr && nr.id) { t.member.runId = nr.id; t.member.endedAt = null; save(); }
    return r.alive ? `Delivered to ${t.name}.` : `${t.name} was stopped; resumed it with your message.`;
  }
  if (!t.sessionId) return { error: `${t.name} is still starting; try again in a few seconds.` };
  ctx.store.pushInbox(t.sessionId, text, 'lead'); ctx.invalidateAgents();
  return `${t.name} isn't run by Dandori; left the message in its inbox (it sees it after its next step).`;
}

// ---------------------------------------------------------------- attach
function attach(c) {
  ctx = c;
  const need = pid => { if (!ctx.projMeta(pid)) throw new Error('No such project'); return pid; };
  ctx.route('GET', '/api/projects/:id/lead', ({ id }) => view(need(id)));
  ctx.route('POST', '/api/projects/:id/lead', ({ id }, b) => appoint(need(id), b || {}));
  ctx.route('PATCH', '/api/projects/:id/lead', ({ id }, b) => change(need(id), b || {}));
  ctx.route('POST', '/api/projects/:id/lead/dismiss', ({ id }, b) => dismiss(need(id), b || {}));
  ctx.route('POST', '/api/projects/:id/lead/team/stop', async ({ id }, b) => {
    const L = leads()[need(id)]; if (!L) throw new Error('This project has no lead.');
    const m = (L.team || []).find(x => x.sessionId === b.sessionId || x.runId === b.runId); if (!m) throw new Error('Not on the lead\'s team.');
    const r = runFor(m); if (r && r.alive) { m.stoppedByLead = true; await ctx.runner.stop(r.id); }
    tell(id, `The user stopped ${m.name}.`); save(); return view(id);
  });
  ctx.route('GET', '/api/leads', () => Object.fromEntries(Object.keys(leads()).filter(pid => ctx.projMeta(pid)).map(pid => [pid, { sessionId: leads()[pid].sessionId, state: stateOf(leads()[pid]), mode: leads()[pid].mode, maxAgents: leads()[pid].maxAgents, used: activeTeam(leads()[pid]).length }])));
  setInterval(() => { try { tick(); } catch (e) { console.error('lead tick:', e.message); } }, 10000).unref();
  setTimeout(() => { try { tick(); } catch {} }, 3000).unref();
}

module.exports = { attach, TOOLS, tool };
