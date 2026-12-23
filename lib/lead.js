// Project Lead agents: one agent per project that finds work on the board, starts and stops team
// agents to do it (up to a limit the user sets), reviews their results and keeps the board current.
// Mode 'manage' runs the lead read-only (no file-editing tools); 'manage+dev' lets it develop too.
//
// State lives in G().leads[projectId] = { sessionId, runId, name, maxAgents, mode, paused, keepBusy,
// prodMinutes, model, effort, accounts, defaultAccount, team: [{ runId, sessionId, name, taskId, cwd, branch, accountId, provider, model, effort,
// permissionMode, startedAt, endedAt, lastState }], createdAt }. accounts: null (any available) or the account ids the user allowed
// for team agents; defaultAccount: '' or one of them (lib/lead-accounts.js).
// Lead tools reach us through server.js agentTool → tool(name, args, { me, run, agent, project, cwd }). tool() returns
// PASS for a tool that also exists elsewhere (read_agent) when the caller is not a lead, so the server handles it itself.

const fs = require('fs');
const path = require('path');
const PASS = Symbol.for('dandori.lead.pass');
const LA = require('./lead-accounts');
const halt = require('./halt');
let ctx = null;
// Accounts, usage and providers come from ctx when given (tests), else the dashboard's own modules.
const ACC = () => ctx.accounts || require('./accounts');
const USAGE = () => ctx.usage || require('./usage');
const PROV = () => ctx.providers || require('./providers');
const isForbidden = v => PROV().isForbidden(v);
const REFUSAL = () => PROV().REFUSAL;
const accountList = () => { try { return ACC().list(); } catch { return []; } };
// Usage rows, but never more than `ms` of waiting (a Codex account's first read can take ~20s): null = still loading.
function usageRows(ms = 6000) {
  let p; try { p = Promise.resolve(USAGE().accountRows(5 * 60000)); } catch { return Promise.resolve(null); }
  return Promise.race([p.catch(() => null), new Promise(res => setTimeout(() => res(null), ms).unref())]);
}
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
const untag = sid => tagSession(sid, { role: null, leadOf: null });
function stopProd(sid) { const pr = sid && G().prods && G().prods[sid]; if (pr && pr.enabled) { pr.enabled = false; save(); } }
// A lead record that is dropped (dismissed, replaced, project removed): its sessions lose their role tags, the old lead
// is no longer prodded, and team updates queued for it are discarded. `keep` lists session ids that stay on (carried over).
function retire(pid, L, keep = new Set()) {
  if (L.sessionId && !keep.has(L.sessionId)) { stopProd(L.sessionId); untag(L.sessionId); }
  for (const m of L.team || []) if (m.sessionId && !keep.has(m.sessionId)) untag(m.sessionId);
  delete queue[pid];
}
// Team slots taken by starts and resumes still in flight (they're not in the host's run list yet), and the tasks they're for.
const inflight = {};
const pending = pid => (inflight[pid] ||= { n: 0, tasks: new Set() });
const usedSlots = (pid, L) => activeTeam(L).length + pending(pid).n;
// git worktree creation picks a free branch name, then creates it: one at a time so two starts can't pick the same name.
let wtChain = Promise.resolve();
const serialWorktree = fn => { const p = wtChain.then(() => fn()); wtChain = p.catch(() => {}); return p; };
// After reconfigure the host stops the process but waits at most 8s for it; a message sent before it exits is lost.
async function waitExit(runId, ms = 15000) {
  const end = Date.now() + ms;
  for (;;) {
    const r = runs().find(x => x.id === runId); if (!r || !r.alive) return true;
    if (Date.now() > end) return false;
    await new Promise(res => setTimeout(res, 300)); await ctx.runner.refresh().catch(() => {});
  }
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
    '## Accounts and models',
    '- Team agents can run on different accounts and providers (Claude accounts, OpenAI Codex, Antigravity, OpenRouter). team_status lists the accounts you may use, each with its models (long lists as a count; pass models to list them), effort levels and current usage headroom (5-hour and weekly limits, or spend for pay-per-use OpenRouter). The user decides which accounts you may use; never try others.',
    '- start_agent takes account (an account id from team_status, or a provider name such as claude or codex), model and effort. Leave them out to use your default account and its default model.',
    '- Spread work across the accounts you may use and prefer ones with headroom; don\'t start agents on an account that is exhausted or nearly so. Unknown usage is unknown, not zero.',
    '- Pick a model suited to the task: a strong model for design, tricky bugs and reviews; a smaller, cheaper one for mechanical edits, docs and tests. Raise effort only where it pays off.',
    '- Never use Grok or xAI models: Dandori refuses them.',
    '',
    '## Delegating',
    '- Prefer small, well-scoped tasks (a few hours of work) with clear done criteria. One task per agent.',
    '- start_agent with taskId (the agent receives the full task brief) and crisp instructions: the goal, the files or area, how to verify (which tests to run), and what to report back.',
    '- Agents start in their own git worktree and branch by default, so they don\'t collide. Don\'t merge or push branches unless the user asked you to; log which branches are ready instead.',
    '- To give an idle team agent its next task, use assign_task when its context is relevant; otherwise stop it and start a fresh one.',
    '- You and your agents may start ultracode or /swarm when the work warrants it (large, parallel or high-stakes), and may use in-session sub-agents for read-only or single-file work in their own area. Say so in briefs where it fits; it costs far more usage, so not for routine tasks.',
    '',
    '## Supervising',
    '- When a team agent\'s session grows too large, Dandori swaps it for a fresh session automatically (same call-sign, folder, branch and task, continuing from a handover brief). You don\'t need to do this yourself; team_status shows freshSessions.',
    '- Team agents have call-sign names (like GIS-03) that stay the same as they move between tasks; refer to them by call-sign. start_agent\'s optional name is a short role ("Frontend"), never the task. team_status shows what each one is working on.',
    '- Dandori messages you only when a team agent reports its task complete (the message reads "An agent has completed it\'s task." followed by the agent and task). Then review its work (read_agent, the task stage, tests) before assigning more. You are not woken for anything else, so when you are active, glance at team_status for agents that are blocked, asking something or stopped. Permission prompts are for the user; you can\'t answer them.',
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
  '- When your task is truly finished and verified, end your final message with a short summary (what changed: files, commits, branch; how you verified it), then the completion line on its own line, exactly: Task <your task id> Complete (for example: Task T12 Complete). If you had no task id, use: Task Complete. Only that line notifies the lead, so never write it before the work is done, and never in any other message.',
  '- If you are blocked, say so in your summary; the lead reads your conversation when it checks on the team.',
].join('\n');
// Keep-busy nudge for a lead (server.js prodTick uses it instead of its generic "claim it and do it" text).
function leadProdText(L, mins) {
  return [
    `[Dandori auto-prod] You've been idle for about ${mins} minutes. As the project lead, check team_status, then the board: overview, list_tasks (in-progress tasks whose agent is gone, then todo) and open bugs.`,
    'Review any team agent that reported back, and start or assign agents for well-scoped work if you have free slots.',
    L.mode === 'manage' ? 'You are in manage-only mode: delegate the work, never do it yourself.' : 'Take a task yourself only when coordinating is under control.',
    'If there is nothing to start or review, reply with one line that starts with NO_WORK: and the reason, then stop.',
  ].join(' ');
}

// ---------------------------------------------------------------- appoint / change / dismiss
// Keep busy is off unless the user turns it on (D49); a nudge interval the user sets is at least an hour. A shorter interval
// stored before this rule is left as it is until the user changes it.
const PROD_MIN = 60, PROD_MAX = 240;
const prodMins = v => Math.max(PROD_MIN, Math.min(PROD_MAX, Math.round(Number(v) || PROD_MIN)));
const appointing = new Set(); // projects with an appointment in progress (a double submit must not start two leads)
async function appoint(pid, b) {
  const meta = ctx.projMeta(pid); if (!meta) throw new Error('No such project');
  if (appointing.has(pid)) throw new Error('A lead is already being appointed for this project.');
  const cur = leads()[pid];
  // a lead whose run the host hasn't reported yet is still starting, not gone
  if (cur && (alive(cur) || (cur.runId && !runFor(cur) && Date.now() - (cur.createdAt || 0) < 60000))) throw new Error('This project already has a lead. Dismiss it first.');
  appointing.add(pid);
  try { return await appointNow(pid, b, meta, cur); } finally { appointing.delete(pid); }
}
async function appointNow(pid, b, meta, cur) {
  const carried = cur ? (cur.team || []).filter(alive) : [];
  const L = {
    sessionId: null, runId: null, name: '', maxAgents: clampMax(b.maxAgents), mode: MODES.includes(b.mode) ? b.mode : 'manage',
    paused: false, autoFresh: b.autoFresh !== false, keepBusy: b.keepBusy === true, prodMinutes: prodMins(b.prodMinutes),
    model: b.model || '', effort: EFFORTS.includes(b.effort) ? b.effort : '', team: carried, createdAt: Date.now(),
    ...LA.cleanSettings(b, accountList(), cur ? { accounts: cur.accounts, defaultAccount: cur.defaultAccount } : {}),
  };
  // on failure the previous record (with any team still running) comes back as it was
  const restore = () => { if (cur) leads()[pid] = cur; else delete leads()[pid]; save(); };
  // on success the replaced lead (and its ended members) lose their tags and prods; carried-over members keep theirs
  const retireOld = () => { if (cur) retire(pid, cur, new Set([L.sessionId, ...L.team.map(m => m.sessionId)].filter(Boolean))); };
  const sys = leadPrompt(meta, L); let warning = null;
  if (b.sessionId) {
    // Promote an agent Dandori already runs: restart it with the lead prompt and permissions, then brief it.
    const r = runFor({ sessionId: b.sessionId });
    if (!r) throw new Error('Only agents Dandori runs can be promoted. Start a new lead instead.');
    if (r.projectId && r.projectId !== pid) throw new Error('That agent belongs to another project.');
    if (Object.entries(leads()).some(([k, x]) => k !== pid && x.sessionId === b.sessionId)) throw new Error('That agent is already the lead of another project.');
    L.sessionId = b.sessionId; L.runId = r.id; L.name = r.name;
    L.team = L.team.filter(m => m.sessionId !== b.sessionId);
    leads()[pid] = L; save();
    try { await ctx.runner.reconfigure(r.id, { readOnly: L.mode === 'manage', systemPrompt: boardPrompt(meta) + '\n\n' + sys }); }
    catch (e) { restore(); if (!cur || cur.sessionId !== b.sessionId) { untag(b.sessionId); stopProd(b.sessionId); } throw e; }
    retireOld(); tagSession(L.sessionId, { role: 'lead', leadOf: pid });
    // From here it is the lead (its process is configured as one). If the briefing fails, say so rather than undoing it.
    try {
      if (!await waitExit(r.id)) warning = 'Its old process did not exit within 15 seconds, so the briefing may not have reached it. Check its chat.';
      const nr = await ctx.runner.send(r.id, '[Dandori] ' + kickoff(meta, L, b.instructions) + '\nYour lead tools (team_status, start_agent, stop_agent, message_agent, assign_task, read_agent, rename_agent) are available now.');
      if (nr && nr.id) L.runId = nr.id;
    } catch (e) { warning = `It is the lead now, but Dandori couldn't brief it (${e.message}). Message it from its chat to start it.`; }
  } else {
    if (!meta.root) throw new Error('Set a folder for this project first: the lead works from the project folder.');
    L.name = clip(b.name || `Lead · ${meta.name}`, 60);
    leads()[pid] = L; save();
    try {
      const run = await ctx.runner.start({ name: L.name, projectId: pid, cwd: meta.root, prompt: kickoff(meta, L, b.instructions), model: L.model, effort: L.effort,
        permissionMode: 'auto', readOnly: L.mode === 'manage', systemPrompt: sys, role: 'lead' });
      L.runId = run.id; if (run.sessionId) L.sessionId = run.sessionId;
    } catch (e) { restore(); throw e; }
    retireOld();
    if (L.sessionId) tagSession(L.sessionId, { role: 'lead', leadOf: pid });
  }
  save(); ctx.invalidateAgents(); await ctx.runner.refresh().catch(() => {});
  syncProd(L);
  log(pid, `${L.name} appointed as project lead (${L.mode === 'manage' ? 'manage only' : 'manage + develop'}, up to ${L.maxAgents} agents; accounts: ${LA.describe(L, accountList())})`);
  return { ...view(pid), warning };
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
  if (b.accounts !== undefined || b.defaultAccount !== undefined) {
    const list = accountList(); const next = LA.cleanSettings(b, list, { accounts: L.accounts, defaultAccount: L.defaultAccount });
    if (JSON.stringify(next.accounts) !== JSON.stringify(L.accounts || null) || next.defaultAccount !== (L.defaultAccount || '')) {
      L.accounts = next.accounts; L.defaultAccount = next.defaultAccount;
      notes.push(`The user changed the accounts you may use for team agents: ${LA.describe(L, list)}. Agents already running keep their account. team_status lists the accounts with their models and usage.`);
      log(pid, `Lead accounts set to ${LA.describe(L, list)}`);
    }
  }
  if (b.keepBusy !== undefined) { L.keepBusy = !!b.keepBusy; L.prodSet = undefined; }
  if (b.autoFresh !== undefined) L.autoFresh = !!b.autoFresh;
  if (b.prodMinutes !== undefined) L.prodMinutes = prodMins(b.prodMinutes);
  if (b.prodMinutes !== undefined && L.sessionId && G().prods && G().prods[L.sessionId]) G().prods[L.sessionId].minutes = L.prodMinutes;
  let restarted = false; let warning = null;
  // reapply: the run's permissions no longer match the mode (changed from the agent's chat); restart it with the mode's settings
  const reapply = !!b.reapply && b.mode === L.mode;
  if (b.mode !== undefined && MODES.includes(b.mode) && (b.mode !== L.mode || reapply)) {
    L.mode = b.mode; save();
    const r = sync(L);
    const msg = L.mode === 'manage' ? `The user ${reapply ? 'restored' : 'switched you to'} MANAGE ONLY: from now on you coordinate and never edit files yourself; delegate all changes to team agents. File-editing tools are now disabled.`
      : `The user ${reapply ? 'restored' : 'switched you to'} MANAGE + DEVELOP: you may now also do development yourself when coordinating is under control. Claim tasks and files like any other agent.`;
    if (r) {
      await ctx.runner.reconfigure(r.id, { readOnly: L.mode === 'manage', systemPrompt: boardPrompt(meta) + '\n\n' + leadPrompt(meta, L) });
      if (r.alive) { if (!await waitExit(r.id)) warning = 'Its old process did not exit within 15 seconds, so the change notice may not have reached it. Check its chat.'; const nr = await ctx.runner.send(r.id, '[Dandori] ' + [msg, ...notes].join('\n')); if (nr && nr.id) L.runId = nr.id; notes.length = 0; restarted = true; }
      else notes.push(msg);
    }
    log(pid, `Lead ${reapply ? 'mode re-applied' : 'switched to'} ${L.mode === 'manage' ? 'manage only' : 'manage + develop'}`);
  }
  syncProd(L);
  save();
  if (restarted) await ctx.runner.refresh().catch(() => {});
  if (notes.length) tell(pid, notes.join('\n'), true);
  return { ...view(pid), restarted, ...(warning ? { warning } : {}) };
}

async function dismiss(pid, b) {
  const L = leads()[pid]; if (!L) return view(pid);
  // Drop the record before any await, so a tick running meanwhile can't re-tag the lead or flush updates to it.
  delete leads()[pid]; retire(pid, L); save(); ctx.invalidateAgents();
  const stopped = [];
  if (b.stopTeam) for (const m of activeTeam(L)) { const r = runFor(m); if (r) { await ctx.runner.stop(r.id, { by: 'user', reason: 'lead dismissed' }); stopped.push(m.name); } }
  const r = runFor(L);
  if (L.pendingRetire) { const o = runFor({ runId: L.pendingRetire.runId }); if (o && o.alive) ctx.runner.stop(o.id, { by: 'user', reason: 'lead dismissed' }).catch(() => {}); }
  if (b.stopLead && r && r.alive) await ctx.runner.stop(r.id, { by: 'user', reason: 'lead dismissed' });
  else if (r && r.alive) ctx.runner.send(r.id, '[Dandori] The user dismissed you as project lead. Your lead tools no longer work; do not start or manage agents any more.').catch(() => {});
  log(pid, `${L.name || 'Lead'} dismissed${stopped.length ? `; stopped ${stopped.join(', ')}` : ''}`);
  return view(pid);
}

// Keep busy rides on the dashboard's auto-prod for the lead's session, but only while the lead's process is alive and it
// isn't paused: the generic prod resumes a stopped agent, and a stopped lead must stay stopped. L.prodSet remembers what we
// last wrote, so a change made from the chat's auto-prod control is adopted as the lead's keep-busy setting.
function syncProd(L) {
  if (!L.sessionId) return;
  const prods = (G().prods ||= {}); const pr = prods[L.sessionId];
  let dirty = false;
  if (pr && typeof L.prodSet === 'boolean' && pr.enabled !== L.prodSet) { L.keepBusy = !!pr.enabled; dirty = true; }
  const want = !!L.keepBusy && !L.paused && alive(L);
  if (pr || want) {
    const p = pr || (prods[L.sessionId] = { enabled: false, minutes: L.prodMinutes || 15 });
    if (p.enabled !== want) { p.enabled = want; if (want) { p.pausedAt = null; p.lastAt = Date.now(); } dirty = true; }
  }
  if (L.prodSet !== want) { L.prodSet = want; dirty = true; }
  if (dirty) save();
}

// ---------------------------------------------------------------- views
function memberView(m, L) {
  const r = runFor(m); const sid = (r && r.sessionId) || m.sessionId; const a = agentFor(sid);
  const p = ctx.store.getProject(Object.keys(leads()).find(k => leads()[k] === L));
  const taskId = (a && a.taskId) || m.taskId || null; const t = taskId && p ? p.tasks.find(x => x.id === taskId) : null;
  const tool = a && a.lastTool ? `${a.lastTool.name} ${a.lastTool.detail || ''}`.trim() : '';
  return { name: displayName(sid, m.name || (r && r.name)), formerName: m.formerName || null, freshSessions: m.freshCount || 0, refreshing: !!(m.handingOver || m.pendingRetire), sessionId: sid, runId: r ? r.id : m.runId, state: stateOf(m), alive: !!(r && r.alive), taskId, taskTitle: t ? t.title : null, taskStage: t ? t.stage : null,
    branch: m.branch || (a && a.branch) || null, worktree: !!m.worktree, current: a ? (a.state === 'working' ? tool : clip(a.lastText, 160)) : '', lastActivity: Math.max((a && a.lastActivity) || 0, (r && r.statusSince) || 0) || null,
    permission: r && (r.pending || [])[0] ? `${r.pending[0].tool} ${r.pending[0].description || ''}`.trim() : null, startedAt: m.startedAt, endedAt: r && !r.alive ? r.endedAt || m.endedAt || null : null, model: (a && a.model) || (r && r.model) || m.model || null,
    ...accountOf(m, r) };
}
// The account a member runs on (its host run knows; older records only have it on the member, or nothing: this computer's login).
function accountOf(m, r) {
  const id = (r && r.accountId) || m.accountId || ACC().DEFAULT_ID || 'claude';
  let a = null; try { a = ACC().get(id); } catch {}
  const provider = (r && r.provider) || m.provider || (a && a.provider) || 'claude';
  let pl = a && a.providerLabel; if (!pl) { try { pl = PROV().PROVIDERS[provider].label; } catch { pl = provider; } }
  return { accountId: id, accountLabel: a ? a.label : id, provider, providerLabel: pl, effort: (r && r.effort) || m.effort || '' };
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
      keepBusy: !!L.keepBusy, autoFresh: L.autoFresh !== false, prodMinutes: L.prodMinutes || 15, prodPaused: pr && pr.pausedAt ? pr.pausedReason || 'no work' : null, model: (a && a.model) || L.model || null, effort: L.effort || '',
      createdAt: L.createdAt, lastActivity: a ? a.lastActivity : (r && r.statusSince) || null, current: a ? (a.state === 'working' && a.lastTool ? `${a.lastTool.name} ${a.lastTool.detail || ''}`.trim() : clip(a.lastText, 200)) : '',
      permission: r && (r.pending || [])[0] ? `${r.pending[0].tool} ${r.pending[0].description || ''}`.trim() : null,
      // its run's file-editing permission no longer matches the mode (changed from the agent's chat)
      modeMismatch: !!(r && typeof r.readOnly === 'boolean' && r.readOnly !== (L.mode === 'manage')),
      accounts: Array.isArray(L.accounts) ? L.accounts : null, defaultAccount: L.defaultAccount || '', accountsText: LA.describe(L, accountList()),
      accountsUnavailable: Array.isArray(L.accounts) ? LA.unavailable(L, accountList(), isForbidden) : [], accountsUsable: LA.usable(L, accountList(), isForbidden).length,
      used: team.filter(m => m.alive).length, team, others: projAgents.filter(x => x.sessionId !== sid && !teamSids.has(x.sessionId)).map(x => ({ name: x.name, sessionId: x.sessionId, state: x.state, taskId: x.taskId })) },
  };
}

// ---------------------------------------------------------------- call-signs
// Team agents get stable identity names ("GIS-03"), never the task they started on: agents move between tasks, and
// what an agent is working on now is shown separately (from the board). Numbers are never reused within a project.
function callsignPrefix(name) {
  const words = String(name || 'Agent').split(/[^A-Za-z0-9]+/).filter(Boolean);
  if (!words.length) return 'AG';
  if (words.length === 1) return words[0].slice(0, 5).toUpperCase();
  if (/^[A-Z0-9]{2,5}$/.test(words[0])) return words[0];
  return words.map(w => w[0]).join('').slice(0, 4).toUpperCase();
}
function nextCallsign(pid, L) {
  const meta = ctx.projMeta(pid); L.seq = (L.seq || 0) + 1;
  return `${callsignPrefix(meta && meta.name)}-${String(L.seq).padStart(2, '0')}`;
}
const displayName = (sid, fallback) => (sid && G().sessionNotes && G().sessionNotes[sid] && G().sessionNotes[sid].label) || fallback;
// one-time: members named after a task (from before call-signs) get one; the old name keeps working in findAgent
function migrateName(pid, L, m) {
  if (m.renamed || !/^T\d+\b/i.test(m.name || '')) return false;
  m.formerName = m.name; m.name = nextCallsign(pid, L); m.renamed = true;
  if (m.sessionId && !(G().sessionNotes[m.sessionId] || {}).label) tagSession(m.sessionId, { label: m.name });
  return true;
}

// ---------------------------------------------------------------- fresh sessions for heavy team agents
// A team agent whose session has grown heavy (Dandori's health check says a fresh session would be cheaper) is swapped,
// at a safe moment, for a fresh session that continues from a handover brief: same call-sign, folder, branch, task,
// model and permissions. Dandori does this itself on the lead's behalf, so it costs no lead turn. The old session is
// shut down and removed from Dandori (its transcript stays on disk and in History).
const FRESH_COOLDOWN = 30 * 60000;
async function refreshHeavy(pid, L, m) {
  if (L.autoFresh === false || L.paused || m.handingOver || m.pendingRetire || !m.sessionId) return false;
  if (m.freshAt && Date.now() - m.freshAt < FRESH_COOLDOWN) return false;
  const r = runFor(m); if (!r || !r.alive || r.busy || (r.pending || []).length) return false;
  const a = agentFor(m.sessionId);
  const heavy = a && a.health && (a.health.suggestFresh || (process.env.DANDORI_TEST_HEAVY && String(m.name).startsWith(process.env.DANDORI_TEST_HEAVY))); // env: testing only
  if (!a || a.state !== 'idle' || !heavy) return false; // only between tasks/turns, never mid-work
  const cwd = m.cwd || r.cwd; if (!cwd || !fs.existsSync(cwd)) return false;
  m.handingOver = true; m.freshAt = Date.now(); save();
  try {
    const brief = ctx.agents.handoffBrief(m.sessionId);
    const prompt = brief + `\n\n## You are ${m.name}, continuing in a fresh session\nThe previous session for this work grew too large, so Dandori started you fresh with the brief above. You keep the same name, folder${m.branch ? ', branch ' + m.branch : ''}${m.taskId ? ' and task (' + m.taskId + ')' : ''}. Pick up where it left off; check the repository state rather than assuming. When the work is done and verified, end with a short summary and then, on its own line: ${completionLine(m.taskId)}`;
    const nr = await ctx.runner.start({ name: m.name, projectId: pid, taskId: m.taskId || undefined, cwd, branch: m.branch || undefined, prompt, model: m.model || '',
      ...(m.accountId ? { accountId: m.accountId } : {}), ...(m.effort ? { effort: m.effort } : {}), permissionMode: PERMS.includes(m.permissionMode) ? m.permissionMode : 'auto', systemPrompt: TEAM_PROMPT, role: 'team' });
    m.pendingRetire = { sessionId: m.sessionId, runId: r.id, since: Date.now() };
    m.runId = nr.id; m.sessionId = null; m.scanEnd = null; m.lastState = 'starting';
    m.freshCount = (m.freshCount || 0) + 1; save(); ctx.invalidateAgents();
    log(pid, `${m.name} had grown heavy; continued in a fresh session`, m.taskId || undefined);
  } catch (e) { log(pid, `Could not start a fresh session for ${m.name}: ${e.message}`); }
  finally { m.handingOver = false; save(); }
  return true;
}
// Once the fresh session has a session id, retire the heavy one: hand over its name and task, stop it, remove it.
// If the fresh session never starts (2 minutes), keep the old one as it was.
function finishRefresh(pid, m) {
  const old = m.pendingRetire; if (!old) return false;
  const nr = runFor({ runId: m.runId });
  if (!m.sessionId) {
    if ((nr && !nr.alive) || Date.now() - old.since > 120000) { m.runId = old.runId; m.sessionId = old.sessionId; m.pendingRetire = null; m.lastState = 'idle'; save(); log(pid, `Fresh session for ${m.name} did not start; kept the existing one`); return true; }
    return false;
  }
  const oldNote = G().sessionNotes[old.sessionId] || {};
  if (oldNote.label) tagSession(m.sessionId, { label: oldNote.label });
  tagSession(old.sessionId, { replacedBy: m.sessionId, replacedByName: m.name, retired: Date.now(), role: null, leadOf: null });
  if (G().prods && G().prods[old.sessionId]) G().prods[old.sessionId].enabled = false;
  try { const p = ctx.store.getProject(pid); for (const t of p.tasks.filter(x => x.assignee === old.sessionId)) ctx.store.updateItem(pid, t.id, { assignee: m.sessionId }, 'dandori'); } catch {}
  m.previous = [...(m.previous || []), old.sessionId].slice(-5); m.pendingRetire = null; save();
  (async () => { try { await ctx.runner.stop(old.runId, { by: 'dandori', reason: 'fresh session' }); await waitExit(old.runId); await ctx.runner.forget(old.runId); } catch {} ctx.invalidateAgents(); })();
  return true;
}

// ---------------------------------------------------------------- fresh sessions for the lead itself
// The lead gets the same treatment (D49): when it is idle and its context has passed ~250k tokens, Dandori starts a fresh
// session from a handover brief and moves the lead role to it. The lead record (settings, limit, accounts, team, pause)
// stays as it is; only its session and run change. Completions queued meanwhile go to the fresh session.
const LEAD_FRESH_TOKENS = () => Number(process.env.DANDORI_LEAD_FRESH_TOKENS) || 250000; // env: testing only
function leadFreshText(meta, L) {
  return `\n\n## You are ${L.name || 'the Lead'} of "${meta.name}", continuing in a fresh session\nYour previous session had grown past about ${Math.round(LEAD_FRESH_TOKENS() / 1000)}k tokens, so Dandori started you fresh with the brief above. You are still the project lead, with the same settings, team limit (${L.maxAgents}), mode (${L.mode === 'manage' ? 'manage only' : 'manage + develop'}), accounts and team${L.paused ? ', and you are still PAUSED by the user (do not start new agents)' : ''}. Start with team_status and your inbox, check the board rather than assuming, then carry on.`;
}
async function refreshLead(pid, L) {
  if (L.autoFresh === false || L.handingOver || L.pendingRetire || !L.sessionId) return false;
  if (L.freshAt && Date.now() - L.freshAt < FRESH_COOLDOWN) return false;
  const r = runFor(L); if (!r || !r.alive || r.busy || (r.pending || []).length) return false;
  const a = agentFor(L.sessionId);
  if (!a || a.state !== 'idle' || !(Number(a.context) >= LEAD_FRESH_TOKENS())) return false;
  const meta = ctx.projMeta(pid); const cwd = r.cwd || (meta && meta.root);
  if (!meta || !cwd || !fs.existsSync(cwd)) return false;
  L.handingOver = true; L.freshAt = Date.now(); save();
  try {
    const prompt = ctx.agents.handoffBrief(L.sessionId) + leadFreshText(meta, L);
    const nr = await ctx.runner.start({ name: L.name, projectId: pid, cwd, prompt, model: L.model || r.model || '', ...(L.effort ? { effort: L.effort } : {}),
      ...(r.accountId ? { accountId: r.accountId } : {}), permissionMode: 'auto', readOnly: L.mode === 'manage', systemPrompt: leadPrompt(meta, L), role: 'lead' });
    if (leads()[pid] !== L) { ctx.runner.stop(nr.id).catch(() => {}); return false; } // dismissed meanwhile
    L.pendingRetire = { sessionId: L.sessionId, runId: r.id, since: Date.now() };
    L.runId = nr.id; L.sessionId = nr.sessionId || null; L.freshCount = (L.freshCount || 0) + 1;
    save(); ctx.invalidateAgents();
    log(pid, `${L.name} had grown past ${Math.round(LEAD_FRESH_TOKENS() / 1000)}k tokens; continued in a fresh session`);
  } catch (e) { log(pid, `Could not start a fresh session for ${L.name}: ${e.message}`); }
  finally { L.handingOver = false; save(); }
  return true;
}
// Once the fresh lead session has a session id: tag it, retire the old one (tags, prod, tasks), stop and forget the old run.
// If it never starts (2 minutes), the old session stays the lead.
function finishLeadRefresh(pid, L) {
  const old = L.pendingRetire; if (!old) return false;
  if (!L.sessionId) {
    const nr = runFor({ runId: L.runId });
    if ((nr && !nr.alive) || Date.now() - old.since > 120000) { L.runId = old.runId; L.sessionId = old.sessionId; L.pendingRetire = null; save(); log(pid, `Fresh session for ${L.name} did not start; kept the existing one`); return true; }
    return false;
  }
  if (L.sessionId === old.sessionId) { L.pendingRetire = null; save(); return true; }
  const oldNote = G().sessionNotes[old.sessionId] || {};
  tagSession(L.sessionId, { role: 'lead', leadOf: pid, ...(oldNote.label ? { label: oldNote.label } : {}) });
  tagSession(old.sessionId, { replacedBy: L.sessionId, replacedByName: L.name, retired: Date.now(), role: null, leadOf: null });
  const prods = G().prods || {};
  if (prods[old.sessionId]) { prods[L.sessionId] = { ...prods[old.sessionId], count: 0 }; prods[old.sessionId].enabled = false; }
  try { const p = ctx.store.getProject(pid); for (const t of p.tasks.filter(x => x.assignee === old.sessionId)) ctx.store.updateItem(pid, t.id, { assignee: L.sessionId }, 'dandori'); } catch {}
  L.previous = [...(L.previous || []), old.sessionId].slice(-5); L.pendingRetire = null; save(); syncProd(L);
  (async () => { try { await ctx.runner.stop(old.runId, { by: 'dandori', reason: 'fresh session' }); await waitExit(old.runId); await ctx.runner.forget(old.runId); } catch {} ctx.invalidateAgents(); })();
  return true;
}

// ---------------------------------------------------------------- completion phrase
// The lead is woken only when a team agent writes "Task T12 Complete" (or "Task Complete" without a task id) on a line of
// its own. Detection costs no model usage: each tick reads only the bytes appended to the agent's transcript since the
// last tick and checks the agent's own messages (never the brief, which quotes the phrase). Each task fires once.
const completionLine = id => id ? `Task ${id} Complete` : 'Task Complete';
const PHRASE = /^[\s>*_`#-]*Task\s+(T\d+\s+)?Complete[\s.!*_`]*$/im;
function scanCompletion(pid, m) {
  let feed;
  try {
    if (m.scanEnd == null) {
      // first look at this agent: a member started a while ago (e.g. before this feature) starts from the end, so old text can't fire
      if (Date.now() - (m.startedAt || 0) > 30 * 60000) { m.scanEnd = ctx.agents.chatItems(m.sessionId).end; return true; }
      m.scanEnd = 0;
    }
    feed = ctx.agents.chatItems(m.sessionId, { after: m.scanEnd });
  } catch { return false; } // no transcript yet
  if (feed.end === m.scanEnd) return false;
  m.scanEnd = feed.end;
  for (const it of feed.items) {
    if (it.kind !== 'assistant') continue;
    const hit = PHRASE.exec(it.text || ''); if (!hit) continue;
    const id = hit[1] ? hit[1].trim().toUpperCase() : (m.taskId || '');
    const key = id || 'task';
    if ((m.completed ||= []).includes(key)) continue;
    m.completed.push(key);
    const who = id && !m.name.toUpperCase().startsWith(id) ? `${m.name}, ${id}` : m.name; // the name often begins with the task id already
    tell(pid, `An agent has completed it's task. (${who})`);
    log(pid, `${m.name} reported ${id || 'its task'} complete`, id || undefined);
  }
  return true;
}

// ---------------------------------------------------------------- notifications to the lead
// A member's last seen state is kept on the member (m.lastState), so it survives its session id arriving and dashboard restarts.
const queue = {};         // pid -> { lines: [], since }
function tell(pid, line, now) {
  const q = (queue[pid] ||= { lines: [], since: Date.now() });
  if (!q.lines.length) q.since = Date.now();
  q.lines.push(line); if (q.lines.length > 20) q.lines.splice(0, q.lines.length - 20);
  if (now) flush(pid, true);
}
function flush(pid, force) {
  const q = queue[pid]; const L = leads()[pid]; if (!q || !q.lines.length || !L) return;
  if (halt.held(ctx.G)) return; // the kill switch: queued until the user resumes
  const r = runFor(L);
  if (!r || !r.alive) return; // never wake a stopped lead: completions wait (max 20) and are delivered once it runs again
  const a = agentFor(r.sessionId);
  const busy = r.busy || (a && a.state === 'working') || (r.pending || []).length;
  if (busy && !force && Date.now() - q.since < 120000) return; // batch until its turn ends (at most 2 minutes)
  const lines = q.lines; const text = lines.join('\n'); // terse on purpose: each line is one completion
  q.lines = [];
  // not delivered (host unreachable, budget guard): the lines go back in front of anything queued since, still capped
  Promise.resolve().then(() => ctx.runner.send(r.id, text)).catch(e => {
    const cur = (queue[pid] ||= { lines: [], since: Date.now() }); cur.lines = [...lines, ...cur.lines].slice(-20);
    console.error(`lead: could not tell the lead of ${pid} (${e && e.message}); will retry`);
  });
}
function tick() {
  // the kill switch holds every agent: no fresh sessions and no messages to leads until the user resumes
  // (bookkeeping, completion scans and queueing go on, so nothing is lost meanwhile)
  const held = halt.held(ctx.G);
  for (const [pid, L] of Object.entries(leads())) {
    if (!ctx.projMeta(pid)) { delete leads()[pid]; retire(pid, L); save(); continue; }
    const lr = sync(L);
    if (L.pendingRetire) finishLeadRefresh(pid, L);
    else if (!held && lr) refreshLead(pid, L).catch(() => {});
    if (L.sessionId && !L.pendingRetire) { tagSession(L.sessionId, { role: 'lead', leadOf: pid }); syncProd(L); }
    let dirty = false;
    for (const m of L.team || []) {
      const r = sync(m);
      if (migrateName(pid, L, m)) dirty = true;
      if (finishRefresh(pid, m)) dirty = true;
      else if (!m.pendingRetire && !held) refreshHeavy(pid, L, m).catch(() => {});
      // the call-sign becomes the display name once; a name the user gives it later is never overwritten
      if (m.sessionId) tagSession(m.sessionId, { role: 'team', leadOf: pid, ...(m.renamed && m.name && !(G().sessionNotes[m.sessionId] || {}).label ? { label: m.name } : {}) });
      if (m.sessionId && scanCompletion(pid, m)) dirty = true;
      const st = stateOf(m); const prev = m.lastState;
      if (prev !== st) { m.lastState = st; dirty = true; }
      if (r && !r.alive && !m.endedAt) { m.endedAt = r.endedAt || Date.now(); dirty = true; }
      if (r && r.alive && m.endedAt) { m.endedAt = null; dirty = true; }
      if (prev === undefined || prev === st) continue;
      if (st === 'stopped' && m.stoppedByLead) m.stoppedByLead = false;
    }
    // forget members that ended long ago
    const before = (L.team || []).length;
    L.team = (L.team || []).filter(m => { const keep = !m.endedAt || Date.now() - m.endedAt < 12 * 3600000; if (!keep && m.sessionId) untag(m.sessionId); return keep; });
    if (dirty || L.team.length !== before) save();
    if (lr) flush(pid);
  }
}

// ---------------------------------------------------------------- lead tools
const TOOLS = {
  team_status: true, start_agent: true, stop_agent: true, message_agent: true, assign_task: true, read_agent: true, rename_agent: true,
  lead_whoami: true, // internal: lets the MCP server decide whether to list the lead tools
};
// Tools that also exist outside the lead module: a caller that isn't a lead gets the server's own version.
const SHARED = new Set(['read_agent']);
// Which project the caller leads. The caller is identified by its host run id (the MCP server sends DEVBOARD_AGENT, which
// the agent host sets to the run id); a bare session id or a name is not accepted. The run must be alive (a tool call
// comes from a running process), belong to the project, and be the lead's current conversation.
function isAssistantCaller(c) {
  const id = String(c.agent || (c.run && c.run.id) || ''); const run = id && runs().find(r => r.id === id);
  if (!run) return false;
  const a = G().assistant || {};
  return !!((a.runs || {})[run.id] || (run.sessionId && ctx.isAssistantSession && ctx.isAssistantSession(run.sessionId)));
}
async function callerLead(c) {
  const id = String(c.agent || (c.run && c.run.id) || ''); if (!id) return null;
  const match = () => {
    const run = runs().find(r => r.id === id);
    if (!run || !run.alive) return null;
    for (const [pid, L] of Object.entries(leads())) {
      if (run.projectId && run.projectId !== pid) continue;
      if (L.sessionId ? run.sessionId === L.sessionId : run.id === L.runId) return [pid, L];
    }
    return null;
  };
  let hit = match();
  if (!hit && /^run-/.test(id)) { try { await ctx.runner.refresh(); } catch {} hit = match(); } // a just-resumed lead
  return hit;
}
function findAgent(pid, L, q) {
  const h = String(q || '').trim().toLowerCase(); if (!h) return null;
  const team = (L.team || []).map(m => { const r = runFor(m); const sid = (r && r.sessionId) || m.sessionId; return { name: displayName(sid, m.name || (r && r.name)), sessionId: sid, runId: r ? r.id : m.runId, member: m }; });
  const others = ctx.liveAgents().filter(a => a.projectId === pid && a.sessionId !== L.sessionId).map(a => ({ name: a.name, sessionId: a.sessionId, runId: a.runId, member: null }));
  const all = [...team, ...others.filter(o => !team.some(t => t.sessionId && t.sessionId === o.sessionId))];
  return all.find(x => (x.sessionId || '').toLowerCase() === h || (x.runId || '').toLowerCase() === h) || all.find(x => x.name.toLowerCase() === h)
    || all.find(x => x.member && (x.member.name || '').toLowerCase() === h) || all.find(x => x.member && x.member.formerName && x.member.formerName.toLowerCase() === h) || all.find(x => x.member && x.member.taskId && x.member.taskId.toLowerCase() === h) || all.find(x => x.name.toLowerCase().includes(h)) || all.find(x => h.length >= 6 && (x.sessionId || '').startsWith(h)) || null;
}
const ago = t => { if (!t) return 'unknown'; const s = Math.round((Date.now() - t) / 1000); return s < 60 ? s + 's ago' : s < 3600 ? Math.round(s / 60) + 'm ago' : Math.round(s / 3600) + 'h ago'; };

async function tool(name, args = {}, c = {}) {
  const hit = await callerLead(c);
  if (name === 'lead_whoami') return hit ? { lead: true, projectId: hit[0] } : { lead: false };
  if (!hit) return SHARED.has(name) && isAssistantCaller(c) ? PASS : { error: 'Only a project lead can use this tool. The user appoints a lead on the project\'s Overview page in Dandori.' };
  const [pid, L] = hit; const meta = ctx.projMeta(pid);
  switch (name) {
    case 'team_status': {
      const v = view(pid).lead;
      const L2 = [`Project: ${meta.name} (${pid})`, `You: ${v.name}, mode ${L.mode === 'manage' ? 'manage only (do not edit files)' : 'manage + develop'}${L.paused ? ', PAUSED by the user (do not start new agents)' : ''}.`,
        `Team slots: ${v.used} / ${L.maxAgents} in use, ${Math.max(0, L.maxAgents - v.used)} free.`, ''];
      const running = v.team.filter(m => m.alive); const ended = v.team.filter(m => !m.alive);
      const on = m => `; on ${m.accountId} (${m.providerLabel}), model ${m.model || 'default'}${m.effort ? `, effort ${m.effort}` : ''}`;
      L2.push('## Your running agents', ...(running.length ? running.map(m => `- ${m.name} [${m.state}] session ${m.sessionId || '(starting)'}${m.taskId ? ` task ${m.taskId}${m.taskStage ? ` (${m.taskStage})` : ''}` : ''}${m.branch ? ` branch ${m.branch}` : ''}${on(m)}; last activity ${ago(m.lastActivity)}${m.permission ? `; waiting for the user's permission: ${m.permission}` : m.current ? `; ${m.state === 'working' ? 'now' : 'last said'}: ${clip(m.current, 200)}` : ''}`) : ['- none']), '');
      if (ended.length) L2.push('## Your stopped agents (message_agent resumes one; it then counts toward the limit)', ...ended.map(m => `- ${m.name} session ${m.sessionId || '?'}${m.taskId ? ` task ${m.taskId}${m.taskStage ? ` (${m.taskStage})` : ''}` : ''}${on(m)}, stopped ${ago(m.endedAt)}`), '');
      L2.push('## Other agents in this project (not on your team; don\'t stop them)', ...(v.others.length ? v.others.map(o => `- ${o.name} [${o.state}] session ${o.sessionId}${o.taskId ? ` task ${o.taskId}` : ''}`) : ['- none']), '');
      const list = accountList(); const ok = LA.usable(L, list, isForbidden);
      const [rows, infos] = await Promise.all([usageRows(), Promise.all(ok.map(a => LA.modelsFor(a, PROV())))]);
      L2.push(...LA.section(L, list, rows, Object.fromEntries(ok.map((a, i) => [a.id, infos[i]])), isForbidden, Date.now(), { models: args.models }));
      return L2.join('\n');
    }
    case 'start_agent': {
      if (L.paused) return { error: 'The user has paused you: do not start new agents right now. You can still review, message and stop your current team.' };
      const used = usedSlots(pid, L);
      if (used >= L.maxAgents) return { error: `Team limit reached: ${used} of ${L.maxAgents} agents are running or starting. Stop an agent that is finished or idle (stop_agent), or assign_task to an idle one, before starting another.` };
      const p = ctx.store.getProject(pid);
      const task = args.taskId ? p.tasks.find(t => t.id === String(args.taskId).toUpperCase() || t.id === args.taskId) : null;
      if (args.taskId && !task) return { error: `No task ${args.taskId}. Use list_tasks to see task ids, or create_task first.` };
      if (!task && !String(args.instructions || '').trim()) return { error: 'Give the agent instructions (or a taskId).' };
      if (task) { const busy = taskTaken(pid, L, task); if (busy) return { error: busy + ' Pick another task.' }; }
      if (!meta.root) return { error: 'This project has no folder set.' };
      // reserve the slot (and the task) before the first await, so a concurrent start or resume can't take it too
      const fl = pending(pid); fl.n++; if (task) fl.tasks.add(task.id);
      try {
        // the account, model and effort, checked before a worktree is made for nothing
        const pick = await pickAccount(L, args); if (pick.error) return { error: pick.error };
        const { account, model, effort } = pick;
        const snap = ctx.gitCache[pid] || await ctx.refreshGit(pid).catch(() => null);
        const isGit = !!(snap && !snap.error);
        const where = args.worktree === 'same' || !isGit ? 'same' : 'new';
        const role = String(args.name || '').trim();
        const taskish = task && role && (role.toUpperCase().startsWith(task.id) || role.toLowerCase() === task.title.toLowerCase());
        const nm = clip(nextCallsign(pid, L) + (role && !taskish && !/^T\d+\b/i.test(role) ? ' · ' + clip(role, 20) : ''), 48);
        let cwd = meta.root, branch = null;
        if (where === 'new') {
          try {
            const repo = snap.root || meta.root;
            const wt = await serialWorktree(() => ctx.gitlib.addWorktree(repo, args.name || (task ? task.id + '-' + task.title : 'agent'), snap.base || 'HEAD'));
            // a project in a subfolder of its repository: start in the same subfolder of the new worktree
            const sub = path.relative(repo, meta.root);
            cwd = sub && !sub.startsWith('..') && !path.isAbsolute(sub) && fs.existsSync(path.join(wt.path, sub)) ? path.join(wt.path, sub) : wt.path;
            branch = wt.branch; ctx.refreshGit(pid, true).catch(() => {});
          } catch (e) { return { error: 'Could not create a worktree: ' + e.message + '. Try worktree "same".' }; }
        }
        const instr = String(args.instructions || '').trim();
        const prompt = (task ? ctx.taskBrief(pid, task.id) + (instr ? '\n\n## Instructions from your lead\n' + instr : '') : instr)
          + `\n\n(You were started by ${L.name || 'the project lead'}, which coordinates this project. When the work is done and verified, end with a short summary and then, on its own line: ${completionLine(task ? task.id : null)})`;
        const permissionMode = PERMS.includes(args.permissionMode) ? args.permissionMode : 'auto';
        let run;
        try { run = await ctx.runner.start({ name: nm, projectId: pid, taskId: task ? task.id : undefined, cwd, branch, prompt, model, effort, accountId: account.id, permissionMode, systemPrompt: TEAM_PROMPT, role: 'team' }); }
        catch (e) { return { error: startError(L, account, e) }; }
        (L.team ||= []).push({ runId: run.id, sessionId: run.sessionId || null, name: nm, renamed: true, taskId: task ? task.id : null, cwd, branch, worktree: where === 'new',
          accountId: account.id, provider: account.provider, model, effort, permissionMode, startedAt: Date.now(), endedAt: null, lastState: 'starting' });
        save(); ctx.invalidateAgents();
        const on = `${account.label} (${account.providerLabel || account.provider}), model ${model || account.model || 'default'}${effort ? ', effort ' + effort : ''}`;
        log(pid, `Lead started ${nm}${task ? ' on ' + task.id : ''} on ${on}${branch ? ' (branch ' + branch + ')' : ''}`, task ? task.id : undefined);
        const rows = await usageRows(1500); const warn = LA.headroomWarning(account, rows && rows.find(r => r.accountId === account.id));
        return `Started "${nm}"${task ? ` on ${task.id}` : ''} on ${on}, in ${branch ? `a new worktree on branch ${branch}` : cwd}. Run id ${run.id}; its session id appears in team_status within a few seconds. Slots: ${activeTeam(L).length + fl.n - 1} / ${L.maxAgents}. Dandori messages you only when it reports "${completionLine(task ? task.id : null)}"; check on it with team_status or read_agent otherwise.${warn}`;
      } finally { fl.n--; if (task) fl.tasks.delete(task.id); }
    }
    case 'stop_agent': {
      const t = findAgent(pid, L, args.agent);
      if (!t) return { error: `No agent matches "${args.agent}". Use team_status for names and session ids.` };
      if (!t.member) return { error: `${t.name} is not on your team (the user or someone else started it). Ask the user if it should be stopped.` };
      const r = runFor(t.member); if (!r || !r.alive) return `${t.name} is already stopped.`;
      t.member.stoppedByLead = true; await ctx.runner.stop(r.id, { by: 'lead' }); t.member.endedAt = Date.now(); save();
      log(pid, `Lead stopped ${t.name}`, t.member.taskId || undefined);
      return `Stopped ${t.name}. Its conversation is kept; message_agent resumes it. Slots: ${activeTeam(L).filter(m => m !== t.member).length} / ${L.maxAgents}.`;
    }
    case 'rename_agent': {
      // a team agent's display name (the label the user sees everywhere); the call-sign stays in front so names stay unique
      const t = findAgent(pid, L, args.agent);
      if (!t) return { error: `No agent matches "${args.agent}". Use team_status for names and session ids.` };
      if (!t.member) return { error: `${t.name} is not on your team, so you can't rename it. Ask the user.` };
      let name = String(args.name || '').replace(/\s+/g, ' ').trim();
      if (!name) return { error: 'Give the new name.' }; if (name.length > 40) return { error: 'Keep the name under 40 characters.' };
      const cur = displayName(t.sessionId, t.member.name || t.name); const sign = (/^([A-Z][A-Z0-9]*-\d+)\b/.exec(cur) || [])[1];
      if (sign && !name.startsWith(sign)) name = `${sign} · ${name}`;
      t.member.formerName = cur; t.member.name = name; t.member.renamed = true;
      if (t.sessionId) { const n = (G().sessionNotes ||= {}); n[t.sessionId] = { ...(n[t.sessionId] || {}), label: name.slice(0, 48) }; }
      save(); ctx.invalidateAgents && ctx.invalidateAgents(); log(pid, `Lead renamed ${cur} to ${name}`);
      return `Renamed ${cur} to ${name}. The old name still finds it.`;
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
      const busy = taskTaken(pid, L, task, t); if (busy) return { error: busy };
      // Deliver first: the board only changes once the agent has the brief (deliver refuses a stopped agent when paused or at the limit).
      const fl = pending(pid); fl.tasks.add(task.id);
      let res;
      try { res = await deliver(pid, L, t, `[Lead] Your next task is ${task.id}. Here is its brief:\n\n${ctx.taskBrief(pid, task.id)}${args.instructions ? '\n\n## Instructions from your lead\n' + args.instructions : ''}\n\nWhen it is done and verified, end with a short summary and then, on its own line: ${completionLine(task.id)}`); }
      finally { fl.tasks.delete(task.id); }
      if (res && res.error) return res;
      ctx.store.updateItem(pid, task.id, { assignee: t.sessionId, stage: task.stage === 'todo' ? 'in_progress' : task.stage }, L.name || 'lead');
      tagSession(t.sessionId, { taskId: task.id });
      if (t.member) { t.member.taskId = task.id; save(); }
      log(pid, `Lead assigned ${task.id} to ${t.name}`, task.id);
      return `Assigned ${task.id} to ${t.name} and sent it the brief. ${typeof res === 'string' ? res : ''}`.trim();
    }
    case 'read_agent': {
      // project-scoped: only agents findAgent knows (the team and this project's agents), never an arbitrary session id
      const t = findAgent(pid, L, args.agent);
      if (!t) return { error: `No agent in this project matches "${args.agent}". Use team_status for names and session ids.` };
      const sid = t.sessionId;
      if (!sid) return { error: `${t.name} has no conversation yet (still starting).` };
      let feed; try { feed = ctx.agents.chatItems(sid); } catch { return { error: `No conversation found for "${args.agent}". Use team_status for names and session ids.` }; }
      const n = Math.min(Number(args.limit) || 30, 120);
      const lines = feed.items.filter(i => ['user', 'assistant', 'tool', 'divider'].includes(i.kind)).slice(-n).map(i =>
        i.kind === 'tool' ? `  [tool] ${i.name} ${i.detail || ''}` : i.kind === 'divider' ? `--- ${i.text} ---` : `${i.kind === 'user' ? 'USER' : 'AGENT'}: ${(i.text || '').slice(0, 2500)}`);
      return `Agent: ${t ? t.name + ' (' + (t.member ? stateOf(t.member) : (agentFor(sid) || {}).state || 'unknown') + ')' : sid}\n\n` + lines.join('\n');
    }
  }
  return { error: 'Unknown lead tool ' + name };
}
// start_agent's account / model / effort -> { account, model, effort } or { error } (lib/lead-accounts.js).
async function pickAccount(L, args) {
  const list = accountList();
  const acc = LA.resolveAccount(args.account, L, list, isForbidden, REFUSAL()); if (acc.error) return acc;
  const info = await LA.modelsFor(acc.account, PROV());
  const m = LA.checkModel(args.model, acc.account, info, isForbidden, REFUSAL()); if (m.error) return m;
  const e = LA.checkEffort(args.effort, acc.account, info, m.entry); if (e.error) return e;
  return { account: acc.account, model: m.model, effort: e.effort };
}
// runner.start's errors (old agent host, missing CLI, account gone, refusal) with what the lead can do about them.
function startError(L, account, e) {
  const msg = String((e && e.message) || e);
  const others = LA.usable(L, accountList(), isForbidden).filter(a => a.id !== account.id);
  const alt = others.length ? ` Accounts you could use instead: ${others.map(a => a.id).join(', ')}.` : '';
  if (/newer agent host/i.test(msg)) return `Could not start the agent on ${account.label}: ${msg} Only the user can restart the agent host; tell them, and meanwhile use another account.${alt}`;
  return `Could not start the agent on ${account.label}: ${msg}${alt}`;
}
// Why a task can't be handed to an agent (`to`, the findAgent result it is for), or null.
function taskTaken(pid, L, task, to) {
  if (pending(pid).tasks.has(task.id)) return `${task.id} is being handed to another agent right now.`;
  const m = (L.team || []).find(x => x.taskId === task.id && (!to || x !== to.member) && alive(x));
  if (m) return `${task.id} is already being worked on by your agent ${m.name}.`;
  if (task.assignee && task.assignee !== L.sessionId && (!to || task.assignee !== to.sessionId) && ctx.liveAgents().some(a => a.sessionId === task.assignee))
    return `${task.id} is already assigned to a running agent (${(agentFor(task.assignee) || {}).name || task.assignee}).`;
  return null;
}
async function deliver(pid, L, t, text) {
  const r = t.member ? runFor(t.member) : runFor({ sessionId: t.sessionId, runId: t.runId });
  if (r && r.alive) {
    try { const nr = await ctx.runner.send(r.id, text); if (t.member && nr && nr.id && nr.id !== t.member.runId) { t.member.runId = nr.id; save(); } }
    catch (e) { return { error: `Could not reach ${t.name}: ${e.message}` }; }
    return `Delivered to ${t.name}.`;
  }
  // A stopped team agent is resumed with the message. The host may also have forgotten its run (pruned after a week, or
  // removed by the user); it is then resumed from its session with the team settings, not left in an inbox nobody reads.
  if (r || (t.member && t.member.sessionId)) {
    if (!t.member) return { error: `${t.name} is not running and isn't on your team.` };
    if (L.paused) return { error: `${t.name} is stopped and you are paused, so it can't be resumed now.` };
    const used = usedSlots(pid, L); if (used >= L.maxAgents) return { error: `${t.name} is stopped, and resuming it would exceed your limit (${used} / ${L.maxAgents} running or starting). Stop another agent first.` };
    const m = t.member; const fl = pending(pid); fl.n++;
    try {
      let nr;
      if (r) nr = await ctx.runner.send(r.id, text);
      else {
        if (!m.cwd || !fs.existsSync(m.cwd)) return { error: `${t.name}'s folder no longer exists (${m.cwd || 'unknown'}), so it can't be resumed. Start a new agent instead.` };
        nr = await ctx.runner.start({ name: t.name, projectId: pid, cwd: m.cwd, branch: m.branch || undefined, resumeSessionId: m.sessionId, prompt: text, model: m.model || '',
          ...(m.accountId ? { accountId: m.accountId } : {}), ...(m.effort ? { effort: m.effort } : {}), permissionMode: PERMS.includes(m.permissionMode) ? m.permissionMode : 'auto', systemPrompt: TEAM_PROMPT, role: 'team' });
      }
      if (nr && nr.id) m.runId = nr.id;
      m.endedAt = null; m.lastState = 'starting'; save();
      await ctx.runner.refresh().catch(() => {}); // the resumed run counts toward the limit before the reservation is released
    } catch (e) { return { error: `Could not resume ${t.name}: ${e.message}` }; }
    finally { fl.n--; }
    return `${t.name} was stopped; resumed it with your message.`;
  }
  if (!t.sessionId) return { error: `${t.name} is still starting; try again in a few seconds.` };
  ctx.store.pushInbox(t.sessionId, text, 'lead'); ctx.invalidateAgents();
  return `${t.name} isn't run by Dandori; left the message in its inbox (it sees it after its next step).`;
}

// ---------------------------------------------------------------- hooks for server.js
// The lead record a session belongs to: ['lead' | 'team', pid, L, member].
function roleOf(sid) {
  if (!sid) return null;
  for (const [pid, L] of Object.entries(leads())) {
    if (L.sessionId === sid) return ['lead', pid, L, null];
    const m = (L.team || []).find(x => x.sessionId === sid); if (m) return ['team', pid, L, m];
  }
  return null;
}
// Extra runner.start options for resuming a session the host no longer has a run for (POST /api/sessions/:sid/message),
// so a lead keeps its prompt, role and manage-only read-only, and a team agent its team prompt. null when not ours.
function resumeOpts(sid) {
  const hit = roleOf(sid); if (!hit) return null;
  const [role, pid, L, m] = hit; const meta = ctx.projMeta(pid); if (!meta) return null;
  return role === 'lead' ? { projectId: pid, systemPrompt: leadPrompt(meta, L), readOnly: L.mode === 'manage', role: 'lead' }
    : { projectId: pid, systemPrompt: TEAM_PROMPT, role: 'team', ...(m.branch ? { branch: m.branch } : {}), ...(m.accountId ? { accountId: m.accountId } : {}) };
}
// Auto-prod hooks (server.js prodTick): a lead is never prodded while stopped or paused, and gets a lead-specific nudge.
function prodAllowed(sid) {
  const hit = roleOf(sid); if (!hit || hit[0] !== 'lead') return true;
  return !hit[2].paused && alive(hit[2]);
}
function prodText(sid, mins) {
  const hit = roleOf(sid); return hit && hit[0] === 'lead' ? leadProdText(hit[2], mins) : null;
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
    const r = runFor(m); if (r && r.alive) { m.stoppedByLead = true; await ctx.runner.stop(r.id, { by: 'lead' }); }
    tell(id, `The user stopped ${m.name}.`); save(); return view(id);
  });
  ctx.route('GET', '/api/leads', () => Object.fromEntries(Object.keys(leads()).filter(pid => ctx.projMeta(pid)).map(pid => [pid, { sessionId: leads()[pid].sessionId, state: stateOf(leads()[pid]), mode: leads()[pid].mode, maxAgents: leads()[pid].maxAgents, used: activeTeam(leads()[pid]).length }])));
  setInterval(() => { try { tick(); } catch (e) { console.error('lead tick:', e.message); } }, 10000).unref();
  setTimeout(() => { try { tick(); } catch {} }, 3000).unref();
}

module.exports = { attach, view, TOOLS, tool, PASS, resumeOpts, prodAllowed, prodText, _test: { tick, tell, queue, appoint, change, leadPrompt, prodMins } };
