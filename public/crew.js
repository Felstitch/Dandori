/* The Agents page (monitoring and organisation views) and the session inspector beside a conversation
   (D25 AGT-01, AGT-02, CHAT-02). app.js calls viewAgents() and drawInspector(); one agent's panel is agentCard()
   in app.js. Filter fields use data-rf and actions data-r, handled by the listeners in records.js. */

const AF = { q: '', project: '', role: '', model: '', sort: ['attention', 'activity', 'context', 'cost', 'duration', 'name'].includes(localStorage.db_agentSort) ? localStorage.db_agentSort : 'attention', view: localStorage.db_agentView === 'org' ? 'org' : 'monitor', stoppedQ: '', stoppedOpen: localStorage.db_stoppedOpen === '1', stoppedLimit: 30 };
const ORG = { data: null, at: 0, load: false, err: null };
const roleName = a => a.role === 'lead' ? 'Lead' : a.role === 'team' ? 'Team' : 'Independent';
const runOf = sid => (S.state.runs || []).filter(r => r.sessionId === sid).sort((x, y) => (y.alive - x.alive) || (y.startedAt || 0) - (x.startedAt || 0))[0] || null;

function agentSort(list) {
  const k = { attention: a => 0, activity: a => -(a.lastActivity || 0), context: a => -(a.context || 0), cost: a => -(a.cost ?? -1), duration: a => a.startedAt || Infinity, name: a => 0 }[AF.sort];
  return list.sort((x, y) => (AF.sort === 'attention' ? agentRank(x) - agentRank(y) : AF.sort === 'name' ? x.name.localeCompare(y.name) : k(x) - k(y)) || (y.lastActivity || 0) - (x.lastActivity || 0));
}
function viewAgents() {
  const ag = S.state.agents; const f = S.agentFilter; const ap = appearance(); const q = AF.q.trim().toLowerCase();
  const inState = (a, k) => k === 'all' || (k === 'attention' ? agentRank(a) === 0 : k === 'working' ? a.state === 'working' || a.state === 'background' : a.state === k);
  const other = a => (!q || [a.name, a.lastPrompt, a.branch, a.cwd, a.model, a.work && a.work.taskId, a.work && a.work.title].some(v => String(v || '').toLowerCase().includes(q)))
    && (!AF.project || (AF.project === '-' ? !a.projectId : a.projectId === AF.project)) && (!AF.role || roleName(a) === AF.role) && (!AF.model || a.model === AF.model);
  const pool = ag.filter(other); const list = agentSort(pool.filter(a => inState(a, f)));
  const active = ag.filter(a => a.state === 'working' || a.state === 'background').length, need = ag.filter(a => agentRank(a) === 0).length;
  const org = AF.view === 'org'; const byProject = localStorage.db_groupAgents !== '0';
  const head = `<div class="head"><div><h1>Agents</h1><div class="sub">${active} working, ${need} waiting for you, ${ag.length} running</div></div><div class="grow"></div>
    <div class="seg" role="group" aria-label="Agents view">${[['monitor', 'layout-grid', 'Monitor'], ['org', 'workflow', 'Organisation']].map(([k, i, l]) => `<button class="btn sm ${AF.view === k ? 'on' : ''}" data-r="agView" data-v="${k}" aria-pressed="${AF.view === k}">${ic(i, 14)}${l}</button>`).join('')}</div></div>`;
  if (org) return head + orgView();
  const idx = new Map(ag.slice().sort((x, y) => (x.startedAt || 0) - (y.startedAt || 0)).map((a, i) => [a.sessionId, i + 1]));
  const panels = arr => `<div class="mongrid ${S.compact ? 'compact' : ''}">${arr.map(a => agentCard(a, idx.get(a.sessionId))).join('')}</div>`;
  const narrowed = q || AF.project || AF.role || AF.model || f !== 'all'; let body;
  if (!list.length) body = `<div class="empty"><b>${ag.length ? 'No agents match' : 'No agents running'}</b>${ag.length ? 'Change or clear the filters.' : 'Start one with New agent, or open a session in the Claude app.'}</div>`;
  else if (byProject) {
    const groups = new Map(); for (const a of list) { const k = a.projectId || ''; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(a); }
    const order = [...S.state.projects.map(p => p.id).filter(id => groups.has(id)), ...(groups.has('') ? [''] : [])];
    body = order.map(k => { const p = projById(k); return `<div class="group"><div class="gh"><i class="sq" style="--c:${p ? p.color : 'var(--text-tertiary)'}"></i>${p ? `<a href="#/p/${p.id}">${esc(p.name)}</a>` : 'Not in a project'}<span class="cnt">${groups.get(k).length}</span></div>${panels(groups.get(k))}</div>`; }).join('');
  } else body = panels(list);
  const filters = [['all', 'All'], ['attention', 'Need you'], ['working', 'Working'], ['idle', 'Idle'], ['asleep', 'Asleep']]; const models = [...new Set(ag.map(a => a.model).filter(Boolean))].sort();
  return head + `<div class="monhead"><div class="seg" role="group" aria-label="Filter by status">${filters.map(([k, l]) => `<button class="btn sm ${f === k ? 'on' : ''}" data-act="agentFilter" data-f="${k}" aria-pressed="${f === k}">${l} <span class="num faint">${pool.filter(a => inState(a, k)).length}</span></button>`).join('')}</div>
    ${recSearch('agq', AF.q, 'Search name, task, branch')}${recSel('agproj', AF.project, 'Project', [['', 'All projects'], ...S.state.projects.map(p => [p.id, p.name]), ['-', 'Not in a project']])}${recSel('agrole', AF.role, 'Role', [['', 'Any role'], ['Lead', 'Leads'], ['Team', 'Team agents'], ['Independent', 'Independent']])}${models.length > 1 ? recSel('agmodel', AF.model, 'Model', [['', 'Any model'], ...models.map(m => [m, modelName(m)])]) : ''}
    ${recSel('agsort', AF.sort, 'Sort by', [['attention', 'Sort: needs you first'], ['activity', 'Sort: last activity'], ['context', 'Sort: context used'], ['cost', 'Sort: session cost'], ['duration', 'Sort: longest running'], ['name', 'Sort: name']])}${narrowed ? '<button class="btn sm ghost" data-r="agClear">Clear</button>' : ''}<div class="grow"></div>
    <label class="chk"><input type="checkbox" data-act-change="groupAgents" ${byProject ? 'checked' : ''}> Group by project</label>
    <div class="seg" role="group" aria-label="Panel density" title="Panel density">${[['dense', 'rows-3', 'Dense'], ['normal', 'layout-grid', 'Normal'], ['wide', 'columns-2', 'Wide']].map(([k, i, l]) => `<button class="btn sm ${ap.grid === k ? 'on' : ''}" data-act="gridDensity" data-g="${k}" title="${l} panels">${ic(i, 14)}</button>`).join('')}</div>
    <button class="btn sm ghost" data-act="compact" title="Show or hide messages, plans and details">${S.compact ? 'Show details' : 'Hide details'}</button></div>
  ${cpuLine()}${body}${stoppedRuns()}`;
}
// CPU is measured for all agents together (the shared limit), never per agent, and is labelled that way.
function cpuLine() { const c = S.state.cpu; return c && c.cpu != null ? `<p class="faint small recnote">All agents together: ${Math.round(c.cpu)}% of this PC's CPU${c.on ? `, limited to ${c.limit}%` : ''}${c.processes != null ? `, ${c.processes} processes` : ''}. Not measured for each agent.</p>` : ''; }

// How a run ended, from what is recorded: a stop request, the exit code, or neither.
function endReason(r) {
  const asked = (S.state.stopAsked || {})[r.id]; const near = asked && (!r.endedAt || Math.abs(r.endedAt - asked) < 60000);
  if (near) return ['Stopped', 'var(--text-tertiary)', 'Stopped on request']; if (r.exitCode === 0) return ['Ended', 'var(--text-tertiary)', 'Its process ended normally'];
  if (r.exitCode != null) return ['Failed', 'var(--status-error-text)', `Its process ended with exit code ${r.exitCode}`]; return ['Disconnected', 'var(--status-attention)', 'Its process ended without an exit code, for example because the agent host restarted'];
}
function stoppedRuns() {
  const live = new Set(S.state.agents.map(a => a.sessionId)); const seen = new Set();
  const all = (S.state.runs || []).filter(r => !r.alive && r.sessionId && !live.has(r.sessionId)).sort((a, b) => (b.endedAt || 0) - (a.endedAt || 0)).filter(r => !seen.has(r.sessionId) && seen.add(r.sessionId)); if (!all.length) return '';
  const q = AF.stoppedQ.trim().toLowerCase(); const name = r => (S.state.labels || {})[r.sessionId] || r.name; const list = all.filter(r => (!AF.project || (AF.project === '-' ? !r.projectId : r.projectId === AF.project)) && (!q || [name(r), r.cwd, r.branch, projById(r.projectId)?.name, endReason(r)[0]].some(v => String(v || '').toLowerCase().includes(q))));
  const count = {}; for (const r of all) { const k = endReason(r)[0]; count[k] = (count[k] || 0) + 1; }
  return `<section class="stopped"><h2><button type="button" class="lnkb foldh" data-r="stFold" aria-expanded="${AF.stoppedOpen}">${ic(AF.stoppedOpen ? 'chevron-down' : 'chevron-right', 14)}Not running <span class="cnt">${all.length}</span></button><span class="note2">${Object.entries(count).map(([k, n]) => `${n} ${k.toLowerCase()}`).join(', ')}</span></h2>
    ${AF.stoppedOpen ? `<div class="recbar">${recSearch('stq', AF.stoppedQ, 'Search agents that are not running')}</div>${list.length ? `<div class="attn">${list.slice(0, AF.stoppedLimit).map(r => { const [l, c, why] = endReason(r); return `<div class="it"><span class="stl" style="color:${c}" title="${esc(why)}">${l}</span><div class="tx"><a class="stn" href="#/chat/${r.sessionId}">${esc(name(r))}</a><div class="faint small">${r.projectId ? esc(projById(r.projectId)?.name || r.projectId) + ', ' : ''}${r.endedAt ? ago(r.endedAt) + ' ago' : 'end time unknown'}${r.cost != null ? `, est. $${r.cost.toFixed(2)}` : ''}${r.branch ? `, <span class="mono">${esc(r.branch)}</span>` : ''}</div></div>
      <div class="acts"><button class="btn sm" data-act="message" data-sid="${r.sessionId}" title="Send a message; that resumes its conversation">${ic('play', 13)}Resume</button><a class="btn sm" href="#/chat/${r.sessionId}">Open chat</a><button class="iconbtn danger" data-act="forgetRun" data-run="${r.id}" data-name="${esc(r.name)}" title="Remove from Dandori (the conversation stays on disk)">${ic('x', 14)}</button></div></div>`; }).join('')}</div>${list.length > AF.stoppedLimit ? `<div class="recmore"><button type="button" class="btn sm" data-r="stMore">Show more <span class="faint">${list.length - AF.stoppedLimit} left</span></button></div>` : ''}` : '<div class="empty small"><b>None match</b>Try another word.</div>'}` : ''}</section>`;
}

// ---------------- organisation view: recorded leads and their teams ----------------
const TESTCMD = /\b(npm (run )?test|node --test|pytest|vitest|jest|playwright|cargo test|go test|dotnet test|mvn test|gradle test|ctest)\b/;
function orgState(m) {
  const a = S.state.agents.find(x => x.sessionId === m.sessionId); const st = a ? a.state : m.alive ? m.state : 'stopped';
  if (m.permission || (a && (a.permRequests || []).length)) return ['Blocked', 'var(--status-blocked-text)', 'Waiting for your approval']; if (st === 'waiting') return ['Blocked', 'var(--status-blocked-text)', 'Waiting for your answer'];
  const cmd = a && a.lastTool && !a.lastTool.done ? a.lastTool.detail : a && a.state === 'background' ? ((a.background || [])[0] || {}).label : ''; if (cmd && TESTCMD.test(cmd)) return ['Testing', 'var(--status-verified)', 'Running a test command'];
  if (st === 'working') return ['Working', 'var(--status-working)', a ? nowText(a) : m.current || '']; if (st === 'background') return ['In background', 'var(--status-info)', a ? nowText(a) : ''];
  if (st === 'starting') return ['Starting', 'var(--status-info)', '']; if (st === 'stopped') return ['Stopped', 'var(--text-tertiary)', m.endedAt ? `Stopped ${ago(m.endedAt)} ago` : '']; return [st === 'asleep' ? 'Asleep' : 'Idle', 'var(--status-idle)', m.lastActivity ? `Last active ${ago(m.lastActivity)} ago` : ''];
}
function orgLoad() { if (ORG.load || Date.now() - ORG.at < 5000) return; ORG.load = true; api('GET', '/api/org').then(r => { ORG.data = r.teams; ORG.err = null; }).catch(e => { ORG.err = e.message; }).finally(() => { ORG.load = false; ORG.at = Date.now(); if (S.route.view === 'agents' && AF.view === 'org') render(); }); }
function orgView() {
  orgLoad(); if (!ORG.data) return ORG.err ? `<div class="empty"><b>Couldn't load the organisation</b>${esc(ORG.err)}</div>` : '<div class="muted">Loading teams</div>';
  const node = (pid, m, lead) => { const [l, c, why] = orgState(m); const w = (S.state.agents.find(a => a.sessionId === m.sessionId) || {}).work; const tid = w ? w.taskId : m.taskId, tt = w ? w.title : m.taskTitle, ts = w ? w.stage : m.taskStage;
    return `<div class="onode ${lead ? 'lead' : ''} ${l === 'Stopped' ? 'off' : ''}" style="--c:${c}"><div class="onh">${m.sessionId ? `<a href="#/chat/${esc(m.sessionId)}" title="Open the conversation">${esc(m.name)}</a>` : `<span>${esc(m.name)}</span>`}<span class="state" style="--c:${c}">${l}</span></div>
      ${lead ? `<div class="ont"><span class="tag c" style="--c:var(--status-info)">${ic('user-cog', 11)}Lead</span>${m.paused ? ' <span class="tag c" style="--c:var(--status-attention)">Paused</span>' : ''}</div>` : `<div class="ont">${tid ? `<a href="#/p/${pid}/tasks" data-goto="${pid}" data-id="${esc(tid)}" title="${esc(tt || '')}"><span class="id">${esc(tid)}</span> ${esc(tt || '')}</a>${ts ? ` ${stageTag(ts)}` : ''}` : '<span class="faint">No task assigned</span>'}</div>`}
      ${why ? `<div class="onw" title="${esc(why)}">${esc(clipTxt(why, 90))}</div>` : ''}</div>`; };
  const pf = AF.project; const teams = ORG.data.filter(t => !pf || t.projectId === pf); const inTeam = new Set(ORG.data.flatMap(t => t.lead ? [t.lead.sessionId, ...t.lead.team.filter(m => m.alive).map(m => m.sessionId)] : []));
  const html = teams.map(t => { const p = projById(t.projectId); if (t.error || !p) return p ? `<div class="empty small"><b>${esc(p.name)}</b>${esc(t.error)}</div>` : ''; const run = t.lead.team.filter(m => m.alive), off = t.lead.team.filter(m => !m.alive); const key = 'org:' + t.projectId, open = S.expanded.has(key);
    return `<section class="orgt"><div class="gh2r"><i class="sq" style="--c:${p.color}"></i><a href="#/p/${p.id}">${esc(p.name)}</a><span class="faint small">${run.length} of ${t.lead.maxAgents} agents running</span></div><div class="orgtree">${node(t.projectId, t.lead, true)}${run.length || (open && off.length) ? `<div class="orgkids">${run.map(m => node(t.projectId, m)).join('')}${open ? off.map(m => node(t.projectId, m)).join('') : ''}</div>` : '<p class="faint small">No team agents running.</p>'}</div>
      ${off.length ? `<button type="button" class="btn sm ghost" data-r="orgOff" data-key="${key}" aria-expanded="${open}">${open ? 'Hide' : 'Show'} ${off.length} stopped team agent${off.length > 1 ? 's' : ''}</button>` : ''}</section>`; }).join('');
  const free = agentSort(S.state.agents.filter(a => !inTeam.has(a.sessionId) && (!pf || (pf === '-' ? !a.projectId : a.projectId === pf))));
  const card = a => node(a.projectId, { sessionId: a.sessionId, name: a.name, alive: true, lastActivity: a.lastActivity }); const lone = free.filter(a => a.role === 'lead'), rest = free.filter(a => a.role !== 'lead');
  const flat = (t, l) => l.length ? `<section class="orgt"><div class="gh2r">${t} <span class="cnt">${l.length}</span></div><div class="orgkids flat">${l.map(card).join('')}</div></section>` : '';
  return `<div class="recbar">${recSel('agproj', AF.project, 'Project', [['', 'All projects'], ...S.state.projects.map(p => [p.id, p.name]), ['-', 'Not in a project']])}<span class="faint small">Leads and the agents they started, as recorded. Agents without a recorded lead are listed on their own.</span></div>
    ${html || (lone.length ? '' : '<div class="empty small" style="margin-bottom:var(--s5)"><b>No project here has a lead</b>Appoint one from a project\'s Overview.</div>')}
    ${flat('Leads with no recorded team', lone)}${flat('Without a lead', rest)}`;
}

// ---------------- session inspector (CHAT-02) ----------------
const INSP_MQ = matchMedia('(min-width: 1180px)');
const inspDocked = () => INSP_MQ.matches && !isMobile(); const inspOn = () => localStorage.db_inspect !== '0';
function inspToggle() { if (!inspDocked()) { openSheet('Session details', `<div class="insp insheet" id="inspSheet">${inspHtml()}</div>`); return; } localStorage.db_inspect = inspOn() ? '0' : '1'; inspSync(); drawInspector(); drawChatChrome(); }
function inspSync() { const w = $('#insp'); if (!w) return; const on = inspDocked() && inspOn(); w.hidden = !on; $('#view').classList.toggle('with-insp', on); }
INSP_MQ.addEventListener('change', () => { inspSync(); drawInspector(); });
function inspHtml() {
  const d = C.data; if (!d) return '<div class="muted small">Loading</div>'; const a = d.agent, run = d.run, pid = a?.projectId || run?.projectId, p = projById(pid); const P = S.proj[pid];
  if (pid && p && !P && !inspHtml.busy) { inspHtml.busy = true; loadProject(pid).finally(() => { inspHtml.busy = false; drawInspector(); }); }
  const board = P && P.board, w = a && a.work; const task = w && board ? board.tasks.find(t => t.id === w.taskId) : null; const sys = task && board.systems.find(s => s.id === task.systemId); const cwd = a?.cwd || run?.cwd || '', branch = a?.branch || run?.branch;
  const wt = P && P.git && !P.git.error ? P.git.worktrees.find(x => cwd && cwd.toLowerCase().startsWith(x.path.toLowerCase()) && x.path !== P.git.root) : null; const none = '<span class="faint">—</span>'; const row = (k, v, t = '') => `<div class="ir" ${t ? `title="${esc(t)}"` : ''}><dt>${k}</dt><dd>${v}</dd></div>`; const sec = (t, h) => `<section><h3 class="rech">${t}</h3><dl>${h}</dl></section>`;
  const cost = a?.cost ?? run?.cost; const PM = { acceptEdits: 'Edit files, asks for the rest', auto: 'Auto', plan: 'Plan only', bypassPermissions: 'Bypass all checks' }; const perm = run?.permissionMode || a?.permissionMode; const pr = (S.state.prods || {})[C.sid]; const st = a ? stateOf(a) : run && run.alive ? STATE[run.busy ? 'working' : 'idle'] : STATE.stopped; const files = a?.filesTouched || [];
  const queued = (d.inbox || 0) + C.pending.filter(x => x.queued && !x.failed && x.how !== 'inbox').length; const end = !a && run && !run.alive ? endReason(run) : null; const cpu = S.state.cpu;
  return sec('Session', row('State', `<span class="state" style="--c:${st[1]}">${st[0]}</span>${end ? ` <span class="faint small">${esc(end[2])}</span>` : ''}`) + row('Now', a ? esc(nowText(a)) : none) + row('Provider', run ? esc(provLabel(run.provider)) : a ? esc(provLabel(a.provider || 'claude')) : none) + row('Model', a?.model || run?.model ? esc(modelName(a?.model || run.model)) : none) + row('Effort', run ? esc(run.effort ? EFFORT_LABEL[run.effort] || run.effort : 'Default') : '<span class="faint">Set in the Claude app</span>') + row('Started', a?.startedAt ? `${ago(a.startedAt)} ago` : none) + row('Last activity', a?.lastActivity ? `${ago(a.lastActivity)} ago` : none) + row('Queued', queued ? `${queued} message${queued > 1 ? 's' : ''}` : 'None'))
    + sec('Work', row('Task', w ? `<a href="#/p/${pid}/tasks" data-goto="${pid}" data-id="${esc(w.taskId)}"><span class="id">${esc(w.taskId)}</span> ${esc(w.title)}</a> ${stageTag(w.stage)}` : '<span class="faint">None recorded</span>') + row('System', sys ? `<a href="#/p/${pid}/systems">${esc(sys.name)}</a>` : none) + row('Project', p ? `<a href="#/p/${pid}">${esc(p.name)}</a>` : '<span class="faint">Not in a project</span>') + row('Branch', branch ? `<span class="mono">${esc(branch)}</span>` : none) + (wt ? row('Worktree', `<a href="#/p/${pid}/git">${wt.dirty.length} uncommitted, ${wt.ahead} ahead, ${wt.behind} behind</a>`) : '') + row('Folder', cwd ? `<button type="button" class="hash wrap" data-r="copy" data-v="${esc(cwd)}" title="Copy the path">${esc(cwd)}${ic('copy', 11)}</button>` : none))
    + sec('Usage', row('Context', a?.context ? `${a.context.toLocaleString()} tokens` : none, 'Tokens in the last request. The size of the model\'s window is not reported, so no percentage is shown.') + (a?.compactions ? row('Compacted', `${a.compactions} time${a.compactions > 1 ? 's' : ''}`) : '') + row('Cost', cost != null ? `$${cost.toFixed(2)} <span class="faint small">estimate, not billed</span>` : '<span class="faint">Not recorded</span>', 'What this session would cost at API prices, as recorded by its client. On a subscription nothing is billed for it.') + row('CPU', cpu && cpu.cpu != null ? `${Math.round(cpu.cpu)}% <span class="faint small">all agents together</span>` : '<span class="faint">Not measured</span>'))
    + sec('Permissions', row('Mode', perm ? (perm === 'bypassPermissions' ? `<span class="riskflag">${ic('shield-alert', 12)}No permission checks</span>` : esc(PM[perm] || perm)) : none) + row('Files', run ? (run.readOnly ? 'Read-only' : 'Can edit') : none) + row('Auto-prod', pr && pr.enabled ? `Every ${pr.minutes} min idle${pr.pausedAt ? ', paused' : ''}` : 'Off'))
    + `<section><h3 class="rech">Files edited <span class="cnt">${files.length}${files.length >= 15 ? '+' : ''}</span></h3>${files.length ? `<ul class="ifiles">${files.slice(0, 8).map(f => `<li class="mono" title="${esc(f)}">${esc(f.split(/[\\/]/).slice(-2).join('/'))}</li>`).join('')}</ul>${files.length > 8 ? `<div class="faint small">and ${files.length - 8} more</div>` : ''}` : '<div class="faint small">None recorded.</div>'}</section>
    <div class="iacts">${wt ? `<a class="btn sm" href="#/p/${pid}/git">${ic('git-compare', 13)}Worktrees</a>` : ''}<a class="btn sm" href="#/agents">${ic('bot', 13)}All agents</a></div>`;
}
function drawInspector() {
  inspSync(); for (const el of [$('#insp'), $('#inspSheet')]) { if (!el || el.hidden) continue; if (el.contains(document.activeElement) || (window.getSelection().toString() && el.contains(window.getSelection().anchorNode))) continue; const h = (el.id === 'insp' ? '<h2 class="dirt">Session details</h2>' : '') + inspHtml(); if (el._h !== h) { el._h = h; const y = el.scrollTop; el.innerHTML = h; el.scrollTop = y; } }
}
