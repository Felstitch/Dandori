/* Dandori front-end. Vanilla JS, no build step. */
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const STAGES = ['todo', 'in_progress', 'implemented', 'tested', 'validated'];
const STAGE_LABEL = { todo: 'To do', in_progress: 'In progress', implemented: 'Implemented', tested: 'Tested', validated: 'Validated' };
const STATE = { working: ['Working', 'var(--busy)'], waiting: ['Waiting', 'var(--info)'], idle: ['Idle', 'var(--idle)'], asleep: ['Asleep', '#a77bdb'] };
const S = { state: null, proj: {}, route: { view: 'overview' }, compact: localStorage.db_compact === '1', agentFilter: localStorage.db_af || 'all', issueFilter: 'open', histProject: '' };

// ---------------- utils ----------------
async function api(method, url, body) {
  const r = await fetch(url, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) throw new Error(j.error || r.statusText);
  return j;
}
function toast(msg, err) { const t = $('#toast'); t.textContent = msg; t.className = 'on' + (err ? ' err' : ''); clearTimeout(t._h); t._h = setTimeout(() => t.className = '', err ? 5000 : 2600); }
const fail = e => toast(e.message || String(e), true);
function ago(ms) {
  if (!ms) return ''; const s = Math.max(0, Math.round((Date.now() - (typeof ms === 'string' ? Date.parse(ms) : ms)) / 1000));
  if (s < 5) return 'now'; if (s < 60) return s + 's'; if (s < 3600) return Math.floor(s / 60) + 'm';
  if (s < 86400) return Math.floor(s / 3600) + 'h ' + Math.floor(s % 3600 / 60) + 'm'; return Math.floor(s / 86400) + 'd';
}
const fmtDate = t => t ? new Date(t).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
const fmtDay = t => new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
const K = n => n >= 1000 ? Math.round(n / 1000) + 'k' : String(n || 0);
const pct = x => Math.round((x || 0) * 100) + '%';
const hrs = h => h == null ? '—' : h < 1 ? Math.round(h * 60) + ' min' : (Math.round(h * 10) / 10) + ' h';
const modelName = m => !m ? '' : m.replace(/^claude-/, '').replace(/-(\d+)-(\d+).*$/, ' $1.$2').replace(/^./, c => c.toUpperCase());
const projById = id => S.state?.projects.find(p => p.id === id);
const pcolor = id => projById(id)?.color || 'var(--faint)';

function ring(v, color, size = 54) {
  const r = size / 2 - 5, c = 2 * Math.PI * r;
  return `<svg class="ring" width="${size}" height="${size}"><circle cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" stroke="#222736" stroke-width="6"/>
    <circle cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" stroke="${color}" stroke-width="6" stroke-linecap="round" stroke-dasharray="${c * (v || 0)} ${c}" transform="rotate(-90 ${size / 2} ${size / 2})"/>
    <text x="50%" y="50%" text-anchor="middle" dominant-baseline="central">${Math.round((v || 0) * 100)}%</text></svg>`;
}
function stageBar(counts) {
  const total = STAGES.reduce((a, s) => a + (counts?.[s] || 0), 0);
  if (!total) return `<div class="sbar"></div>`;
  return `<div class="sbar" title="${STAGES.map(s => `${STAGE_LABEL[s]}: ${counts[s] || 0}`).join(' · ')}">${STAGES.map(s => counts[s] ? `<span style="width:${counts[s] / total * 100}%;background:var(--s-${s})"></span>` : '').join('')}</div>`;
}
const legend = () => `<div class="legend">${STAGES.map(s => `<span><i style="background:var(--s-${s})"></i>${STAGE_LABEL[s]}</span>`).join('')}</div>`;
const stageTag = s => `<span class="tag c" style="--c:var(--s-${s === 'todo' ? 'implemented' : s})">${STAGE_LABEL[s]}</span>`;

// ---------------- routing ----------------
function parseRoute() {
  const h = location.hash.replace(/^#\/?/, '').split('/');
  if (h[0] === 'p' && h[1]) return { view: 'project', id: h[1], tab: h[2] || 'overview' };
  if (h[0] === 'chat' && h[1]) return { view: 'chat', sid: h[1] };
  if (h[0] === 'run' && h[1]) return { view: 'run', id: h[1] };
  if (h[0] === 'assistant') return { view: 'assistant', sid: h[1] || null };
  return { view: h[0] || 'overview' };
}
window.addEventListener('hashchange', () => { document.body.classList.remove('navopen'); S.route = parseRoute(); if (!isChatView()) closeChat(); render(true); });
// The Assistant's conversation lives on the Assistant page; the chat engine serves both.
const asTarget = () => S.route.view !== 'assistant' || S.route.sid === 'new' ? null : (S.route.sid || (S.state && S.state.assistantCurrent) || null);
const isChatView = () => S.route.view === 'chat' || !!asTarget();
const chatSid = () => S.route.view === 'chat' ? S.route.sid : asTarget();

// ---------------- polling ----------------
async function poll() {
  try {
    S.state = await api('GET', '/api/state');
    $('#live').classList.remove('down'); $('#live span').textContent = 'live';
    if (S.route.view === 'project') await loadProject(S.route.id);
    if (S.route.view === 'pipeline' && pipePid()) await loadProject(pipePid());
    render();
  } catch (e) { $('#live').classList.add('down'); $('#live span').textContent = 'offline'; }
}
async function loadProject(id, force) {
  try { const prev = S.proj[id]; const next = await api('GET', `/api/projects/${id}${force ? '?git=force' : ''}`); S.proj[id] = next; trackBoardChanges(id, prev, next); } catch (e) { S.proj[id] = { error: e.message }; }
}

let lastHtml = '';
function render(force) {
  if (!S.state) return;
  renderNav();
  // don't clobber what the user is typing or selecting
  if (!force && (document.activeElement?.closest('#view') && /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName))) return;
  if (!force && window.getSelection().toString()) return;
  if (!force && document.querySelector('.dragging')) return;
  if (S.route.view === 'chat' && (S.state.assistant || []).includes(S.route.sid)) { location.replace(`#/assistant/${S.route.sid}`); return; }
  const v = S.route.view;
  const html = v === 'chat' ? viewChat() : v === 'run' ? viewRun() : v === 'pipeline' ? viewPipeline() : v === 'agents' ? viewAgents() : v === 'project' ? viewProject() : v === 'history' ? viewHistory() : v === 'setup' ? viewSetup() : v === 'settings' ? viewSettings() : v === 'assistant' ? viewAssistant() : viewOverview();
  if (html !== lastHtml || force) { const y = scrollY; $('#view').innerHTML = html; lastHtml = html; if (!force) scrollTo(0, y); afterRender(); }
}

function renderNav() {
  const st = S.state;
  const navV = S.route.view === 'chat' && (st.assistant || []).includes(S.route.sid) ? 'assistant' : S.route.view;
  $$('#nav nav a[data-v]').forEach(a => a.classList.toggle('on', a.dataset.v === navV));
  $('#gear').classList.toggle('on', S.route.view === 'settings');
  renderUsageNav();
  const high = st.attention.filter(a => a.level === 'high').length;
  $('#navAttn').textContent = high || ''; $('#mAttn').textContent = high || '';
  const busy = st.agents.filter(a => a.state === 'working').length; const waiting = st.agents.filter(a => a.state === 'waiting').length;
  $('#navBusy').textContent = busy || ''; $('#navBusy').title = `${busy} working, ${waiting} waiting`;
  const su = st.setup; $('#navSetup').textContent = (!su.hookInstalled || !su.mcpInstalled || su.claude.auth.ok === false || !su.claude.bin) ? '!' : '';
  const html = st.projects.map(p => `<a href="#/p/${p.id}" class="${S.route.view === 'project' && S.route.id === p.id ? 'on' : ''}"><i class="dotc" style="background:${p.color}"></i><span class="nm">${esc(p.name)}</span><span class="pc">${pct(p.metrics.completion)}</span></a>`).join('')
    || `<div class="faint small" style="padding:4px 10px">No projects yet</div>`;
  if ($('#projNav').innerHTML !== html) $('#projNav').innerHTML = html;
  const live = st.agents.map(a => ({ sid: a.sessionId, name: a.name, state: a.state, at: Math.max(a.lastActivity || 0, a.statusSince || 0), perm: (a.permRequests || []).length, pc: a.projectId }));
  const seen = new Set(live.map(x => x.sid));
  const stopped = (st.runs || []).filter(r => !r.alive && r.sessionId && !seen.has(r.sessionId) && (seen.add(r.sessionId) || true))
    .map(r => ({ sid: r.sessionId, name: r.name, state: 'stopped', at: r.endedAt || r.startedAt || 0, pc: r.projectId }));
  const list = live.concat(stopped).sort((x, y) => y.at - x.at);
  const ah = list.map(x => `<a href="#/chat/${x.sid}" class="${S.route.view === 'chat' && S.route.sid === x.sid ? 'on' : ''} st-${x.state}" title="${esc(x.name)} — ${x.state === 'stopped' ? 'Stopped' : STATE[x.state][0]}${x.pc ? ' · ' + esc(projById(x.pc)?.name || '') : ''}">
      <i class="adot" style="--c:${x.state === 'stopped' ? 'var(--faint)' : STATE[x.state][1]}"></i><span class="nm">${esc(x.name)}</span>${x.perm ? '<b class="pill">!</b>' : `<span class="pc">${ago(x.at)}</span>`}</a>`).join('')
    || '<div class="faint small" style="padding:4px 10px">No agents</div>';
  if ($('#agentNav').innerHTML !== ah) $('#agentNav').innerHTML = ah;
  document.title = (busy ? `(${busy}) ` : '') + 'Dandori';
}

// ================= OVERVIEW =================
let discoverCache = null;
function viewOverview() {
  const st = S.state; const ag = st.agents;
  const cnt = k => ag.filter(a => a.state === k).length;
  const totalRemaining = st.projects.reduce((a, p) => a + p.metrics.remaining, 0);
  const bugs = st.projects.reduce((a, p) => a + p.metrics.openBugs, 0);
  const conflicts = st.projects.reduce((a, p) => a + (p.git?.conflicts || 0), 0);
  if (!discoverCache) { discoverCache = []; api('GET', '/api/discover').then(d => { discoverCache = d; render(true); }).catch(() => {}); }
  return `<div class="head"><div><h1>Overview</h1><div class="sub">${st.projects.length} projects · ${ag.length} agents running</div></div><div class="grow"></div>
    <button class="btn" data-act="addProject">＋ Project</button><button class="btn pri" data-act="launch">＋ New agent</button></div>
  <div class="kpis">
    <div class="kpi"><div class="v" style="color:var(--busy)">${cnt('working')}</div><div class="l">Working</div><div class="s">${cnt('waiting')} waiting · ${cnt('idle')} idle · ${cnt('asleep')} asleep</div></div>
    <div class="kpi"><div class="v">${hrs(totalRemaining)}</div><div class="l">Estimated work left</div><div class="s">across all projects</div></div>
    <div class="kpi"><div class="v" style="color:${bugs ? 'var(--err)' : 'inherit'}">${bugs}</div><div class="l">Open bugs</div><div class="s">${st.projects.reduce((a, p) => a + p.metrics.openDebt, 0)} debt items</div></div>
    <div class="kpi"><div class="v" style="color:${conflicts ? 'var(--err)' : 'inherit'}">${conflicts}</div><div class="l">Merge conflicts</div><div class="s">between branches</div></div>
  </div>
  <div class="ov2">
    <div><h2>Projects</h2>
      ${st.projects.length ? `<div class="col" style="gap:12px">${st.projects.map(projectCard).join('')}</div>` : `<div class="empty"><b>No projects yet</b>Add one with ＋ Project. A project is a repo (plus any other folders) that agents work in.</div>`}</div>
    <div><h2>Agents <a class="act btn sm ghost" href="#/agents">Details →</a></h2>
      ${ag.length ? `<div class="tiles">${ag.map(agentTile).join('')}</div>
        <div class="legend" style="margin-top:10px">${Object.entries(STATE).map(([k, [l, c]]) => `<span><i style="background:${c};border-radius:50%"></i>${l} ${cnt(k)}</span>`).join('')}</div>`
        : `<div class="empty"><b>No agents running</b></div>`}</div>
  </div>
  <h2>Needs attention <span class="faint" style="text-transform:none;letter-spacing:0;font-weight:400">${st.attention.length || ''}</span></h2>
  ${st.attention.length ? `<div class="attn">${st.attention.slice(0, 14).map(attnItem).join('')}</div>` : `<div class="empty"><b>All clear</b>Nothing needs you right now.</div>`}
  ${discoverCache.length ? `<h2>Folders your agents have worked in</h2><div class="grid sm">${discoverCache.slice(0, 9).map(d => `<div class="panel col"><div class="row"><b style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(d.root.split(/[\\/]/).pop())}</b>${d.git ? '<span class="tag">git</span>' : ''}</div>
     <div class="faint small" style="word-break:break-all">${esc(d.root)}</div><div class="muted small">${d.sessions} session${d.sessions > 1 ? 's' : ''} · last ${ago(d.lastAt)} ago</div>
     <div><button class="btn sm" data-act="addProject" data-root="${esc(d.root)}">Add as project</button></div></div>`).join('')}</div>` : ''}`;
}
// Small agent tile for the overview grid
function agentTile(a) {
  const [label, color] = STATE[a.state]; const t = a.lastTool;
  const doing = a.state === 'working' ? (t ? `${t.name} · ${t.detail}` : 'Thinking…') : a.state === 'waiting' ? 'Waiting for your answer' : a.state === 'asleep' ? `Asleep ${ago(Math.max(a.statusSince || 0, a.lastActivity || 0))}` : (t ? `Last: ${t.name}` : 'Idle');
  const ctx = Math.min(1, (a.context || 0) / 1e6);
  const plan = a.plan && a.plan.length ? a.plan.filter(p => p.status === 'completed').length / a.plan.length : null;
  return `<div class="tile ${a.state}" style="--c:${color};--pc:${a.projectId ? pcolor(a.projectId) : 'transparent'}" data-href="#/chat/${a.sessionId}" title="${esc(a.name)} — ${label}\n${esc(doing)}\nClick to open the conversation">
    <div class="tn"><i></i><span>${esc(a.name)}</span></div>
    <div class="td">${esc(doing)}</div>
    <div class="tb"><span class="tl2" title="Context used">${'<b style="width:' + Math.round(ctx * 100) + '%;background:' + (ctx > .5 ? 'var(--err)' : ctx > .25 ? 'var(--warn)' : 'var(--faint)') + '"></b>'}</span>${plan != null ? `<span class="tl2" title="Plan progress"><b style="width:${Math.round(plan * 100)}%;background:var(--idle)"></b></span>` : ''}</div>
    ${a.health.suggestFresh && a.state !== 'asleep' ? '<em title="Getting heavy — consider a fresh session">⟳</em>' : ''}
  </div>`;
}
function attnItem(a) {
  const r = a.ref || {}; let acts = '';
  if (r.session) {
    acts += `<button class="btn sm" data-act="message" data-sid="${r.session}">Message</button>`;
    if (r.action === 'handoff') acts += `<button class="btn sm" data-act="handoff" data-sid="${r.session}">Fresh session</button>`;
    if (r.action === 'chat') acts += `<a class="btn sm pri" href="#/chat/${r.session}">Open chat</a>`;
    if (r.action === 'perm') acts = `<button class="btn sm danger" data-act="attnPerm" data-kind="deny" data-run="${r.run}" data-req="${esc(r.req)}">Deny</button>${r.always ? `<button class="btn sm" data-act="attnPerm" data-kind="always" data-run="${r.run}" data-req="${esc(r.req)}">Always allow this command</button>` : ''}${r.mode !== 'auto' && r.mode !== 'bypassPermissions' ? `<button class="btn sm" data-act="attnPerm" data-kind="auto" data-run="${r.run}" data-req="${esc(r.req)}" title="Restart this agent in Auto mode so safe actions stop asking">Switch to Auto</button>` : ''}<button class="btn sm pri" data-act="attnPerm" data-kind="once" data-run="${r.run}" data-req="${esc(r.req)}">Allow</button><a class="btn sm ghost" href="#/chat/${r.session}" title="Open chat">↗</a>`;
  }
  if (r.project) acts += `<a class="btn sm" href="#/p/${r.project}/${r.tab || 'overview'}">Open</a>`;
  if (r.view) acts += `<a class="btn sm" href="#/${r.view}">Open</a>`;
  acts += `<button class="btn sm ghost" data-act="dismiss" data-key="${esc(a.key)}" title="Dismiss">✕</button>`;
  return `<div class="it"><i class="lv ${a.level}"></i><div class="tx">${esc(a.text)}</div><div class="acts">${acts}</div></div>`;
}
function projectCard(p) {
  const m = p.metrics; const ag = S.state.agents.filter(a => a.projectId === p.id);
  return `<div class="panel pcard" style="--pc:${p.color}" data-href="#/p/${p.id}">
    <div class="top">${ring(m.completion, p.color, 46)}<div style="min-width:0;flex:1"><div class="nm">${esc(p.name)}</div><div class="path" title="${esc(p.root)}">${esc(p.root || 'no folder')}</div></div></div>
    ${stageBar(m.counts)}
    <div class="facts"><span><b>${p.counts.tasks}</b> tasks</span><span><b>${hrs(m.remaining)}</b> left</span><span>ETA <b>${m.etaDays == null ? '—' : Math.ceil(m.etaDays) + ' d'}</b></span>
      <span style="${m.openBugs ? 'color:var(--err)' : ''}"><b>${m.openBugs}</b> bugs</span><span><b>${m.openDebt}</b> debt</span>
      ${p.git?.conflicts ? `<span style="color:var(--err)"><b>${p.git.conflicts}</b> conflicts</span>` : ''}${p.git?.error ? `<span class="faint" title="${esc(p.git.error)}">git unavailable</span>` : ''}</div>
    <div class="avatars">${ag.map(a => `<span class="av ${a.state === 'working' ? 'busy' : ''}" title="${esc(a.name)} — ${STATE[a.state][0]}"><i style="background:${STATE[a.state][1]}"></i><span>${esc(a.name)}</span></span>`).join('') || '<span class="faint small">No agents on it</span>'}</div>
  </div>`;
}

// ================= AGENTS =================
function viewAgents() {
  const ag = S.state.agents; const f = S.agentFilter;
  const list = ag.filter(a => f === 'all' || a.state === f);
  const groups = new Map();
  for (const a of list) { const k = a.projectId || ''; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(a); }
  const order = [...S.state.projects.map(p => p.id).filter(id => groups.has(id)), ...(groups.has('') ? [''] : [])];
  const cnt = k => ag.filter(a => a.state === k).length;
  return `<div class="head"><div><h1>Agents</h1><div class="sub">${cnt('working')} working · ${cnt('waiting')} waiting · ${cnt('idle')} idle · ${cnt('asleep')} asleep</div></div><div class="grow"></div>
    <div class="row">${['all', 'working', 'waiting', 'idle', 'asleep'].map(k => `<button class="btn sm ${f === k ? '' : 'ghost'}" data-act="agentFilter" data-f="${k}">${k === 'all' ? 'All' : STATE[k][0]}</button>`).join('')}</div>
    <button class="btn sm ghost" data-act="compact">${S.compact ? 'Detailed' : 'Compact'}</button>
    <button class="btn pri" data-act="launch">＋ New agent</button></div>
  ${list.length ? order.map(k => {
    const p = projById(k);
    return `<div class="group"><div class="gh"><i style="background:${p ? p.color : 'var(--faint)'}"></i>${p ? `<a href="#/p/${p.id}" style="text-decoration:none">${esc(p.name)}</a>` : 'Not in a project'} <span class="muted">${groups.get(k).length}</span></div>
      <div class="grid ${S.compact ? 'compact' : ''}">${groups.get(k).map(agentCard).join('')}</div></div>`;
  }).join('') + stoppedRuns() : stoppedRuns() + `<div class="empty"><b>${ag.length ? 'Nothing here' : 'No agents running'}</b>${ag.length ? 'No agents match this filter.' : 'Start one with ＋ New agent, or open a session in the Claude app.'}</div>`}`;
}

// Auto-prod control: checkbox + interval (minutes). Only dashboard-launched agents can be woken.
function prodControl(sid, managed) {
  const pr = (S.state.prods || {})[sid] || { enabled: false, minutes: 30 };
  const tip = !managed ? 'Only agents launched from the dashboard can be woken; an idle Claude app session can only be started from the app.'
    : pr.pausedAt ? `Paused: the agent said there was no work (${pr.pausedReason || ''}). Resumes when the board changes.`
    : 'When this agent has been idle this long, nudge it to check the board for work it can do.';
  return `<label class="prod ${pr.enabled ? 'on' : ''} ${pr.pausedAt ? 'paused' : ''}" title="${esc(tip)}"><input type="checkbox" data-prod="${sid}" ${pr.enabled ? 'checked' : ''} ${managed ? '' : 'disabled'}>
    Auto-prod <input type="number" min="1" max="1440" value="${pr.minutes || 30}" data-prodmin="${sid}" ${managed ? '' : 'disabled'}>m${pr.pausedAt ? ' · paused' : pr.enabled && pr.count ? ` · ${pr.count}×` : ''}</label>`;
}
function stoppedRuns() {
  const runs = (S.state.runs || []).filter(r => !r.alive && r.sessionId).sort((a, b) => (b.endedAt || 0) - (a.endedAt || 0)).slice(0, 12);
  if (!runs.length) return '';
  return `<div class="group"><div class="gh"><i style="background:var(--faint)"></i>Stopped dashboard agents <span class="muted">— message one to resume its conversation</span></div>
    <div class="grid sm">${runs.map(r => `<div class="panel row" style="padding:10px 14px;cursor:pointer" data-href="#/chat/${r.sessionId}"><div style="flex:1;min-width:0"><b>${esc(r.name)}</b>
      <div class="faint small">${r.projectId ? esc(projById(r.projectId)?.name || r.projectId) + ' · ' : ''}stopped ${ago(r.endedAt)} ago${r.cost != null ? ' · $' + r.cost.toFixed(2) : ''}</div></div><span class="btn sm">Open chat</span><button class="btn sm ghost danger" data-act="forgetRun" data-run="${r.id}" data-name="${esc(r.name)}" title="Remove from the dashboard (the conversation stays on disk)">✕</button></div>`).join('')}</div></div>`;
}
function agentCard(a) {
  const st = a.state; const [label] = STATE[st]; const t = a.lastTool;
  let nowLine;
  if (st === 'working' && t) nowLine = `<span class="tool">${esc(t.name)}</span><span class="det">${esc(t.detail)}</span><span class="ago">${ago(t.at)}</span>`;
  else if (st === 'working') nowLine = `<span class="tool">Thinking</span><span class="det">…</span>`;
  else if (st === 'waiting') nowLine = `<span class="tool">Waiting</span><span class="det">for your answer</span><span class="ago">${ago(a.statusSince || a.lastActivity)}</span>`;
  else nowLine = `<span class="tool">${label}</span><span class="det">${t ? 'last: ' + esc(t.name) + ' · ' + esc(t.detail) : 'waiting for you'}</span><span class="ago">${ago(Math.max(a.statusSince || 0, a.lastActivity || 0))}</span>`;
  let plan = '';
  if (a.plan && a.plan.length) {
    const ci = a.plan.findIndex(p => p.status === 'in_progress'); const done = a.plan.filter(p => p.status === 'completed').length;
    plan = `<div class="plan"><div class="bar">${a.plan.map(p => `<span class="${p.status}"></span>`).join('')}</div>
      <div class="step"><span class="faint">${ci >= 0 ? ci + 1 : done}/${a.plan.length}</span>${ci >= 0 ? `<b>${esc(a.plan[ci].content)}</b>` : done === a.plan.length ? 'All steps done' : 'Plan'}</div></div>`;
  }
  const chips = [];
  if (a.context) chips.push(`<span class="hchip ${a.context > 500000 ? 'high' : a.context > 250000 ? 'med' : ''}" title="Context the agent re-reads every turn">${K(a.context)} ctx</span>`);
  if (a.compactions) chips.push(`<span class="hchip ${a.compactions >= 3 ? 'med' : ''}">compacted ${a.compactions}×</span>`);
  if (a.recentErrors >= 6) chips.push(`<span class="hchip med">${a.recentErrors}/20 tool errors</span>`);
  if (a.subagents) chips.push(`<span class="hchip" style="color:var(--busy)">${a.subagents} subagent${a.subagents > 1 ? 's' : ''}</span>`);
  if (a.worktree) chips.push(`<span class="hchip" title="${esc(a.cwd)}">⎇ ${esc(a.branch || a.worktree)}</span>`); else if (a.branch) chips.push(`<span class="hchip">⎇ ${esc(a.branch)}</span>`);
  if (a.taskId) chips.push(`<span class="hchip" style="color:var(--info)">${esc(a.taskId)}</span>`);
  if (a.inbox) chips.push(`<span class="hchip" style="color:var(--info)" title="Messages waiting for it">✉ ${a.inbox}</span>`);
  if (a.managed) chips.push(`<span class="hchip" title="Launched from Dandori">Dandori</span>`);
  if (a.replacedBy) chips.unshift(`<a class="hchip" style="color:var(--info)" href="#/chat/${a.replacedBy}">→ replaced by ${esc(a.replacedByName || 'a fresh session')}</a>`);
  const fresh = a.health.suggestFresh && st !== 'asleep' && !a.replacedBy ? `<div class="fresh"><span>Getting heavy — a fresh session would be cheaper.</span><button class="btn sm" data-act="handoff" data-sid="${a.sessionId}">Fresh session</button></div>` : '';
  return `<article class="acard ${st}">
    <div class="top"><span class="dot"></span><div class="titles"><a class="name" href="#/chat/${a.sessionId}" title="Open the conversation">${esc(a.name)}</a>
      <div class="proj" title="${esc(a.cwd)}">${esc(a.folder)}${a.model ? ' · ' + esc(modelName(a.model)) : ''}</div></div><span class="badge">${label}</span></div>
    <div class="now">${nowLine}</div>
    ${plan}
    ${a.lastText ? `<div class="msg">${esc(a.lastText)}</div>` : ''}
    ${a.lastPrompt ? `<div class="prompt">${esc(a.lastPrompt)}</div>` : ''}
    ${chips.length ? `<div class="health">${chips.join('')}</div>` : ''}
    ${(a.permRequests || []).length ? `<a class="permban" href="#/chat/${a.sessionId}"><b>Needs permission</b><span>${esc(a.permRequests[0].tool)} · ${esc(a.permRequests[0].description || '')}</span><em>Review →</em></a>` : ''}
    ${fresh}
    <div class="afoot">${a.cost != null ? `<span>$${a.cost.toFixed(2)}</span>` : ''}${a.linesAdded || a.linesRemoved ? `<span><span class="add">+${a.linesAdded}</span> <span class="rem">−${a.linesRemoved}</span></span>` : ''}
      <span>${a.turns} prompt${a.turns === 1 ? '' : 's'}</span><span>up ${ago(a.startedAt)}</span>
      ${prodControl(a.sessionId, a.managed)}
      <span class="acts"><button class="btn sm ghost" data-act="message" data-sid="${a.sessionId}" title="Send a message">✉</button>
      <button class="btn sm ghost" data-act="move" data-sid="${a.sessionId}" title="Assign to a project">⇄</button>
      <a class="btn sm ghost" href="#/chat/${a.sessionId}" title="Open the conversation">☰</a>
      <button class="btn sm ghost" data-act="handoff" data-sid="${a.sessionId}" title="Fresh session from a handoff brief">⟳</button>
      <button class="btn sm ghost danger" data-act="shutdown" data-sid="${a.sessionId}" title="Shut down">⏻</button></span></div>
  </article>`;
}

// ================= PROJECT =================
const TABS = [['overview', 'Overview'], ['directives', 'Directives'], ['systems', 'Systems'], ['tasks', 'Tasks'], ['issues', 'Bugs & debt'], ['pipeline', 'Pipeline'], ['git', 'Worktrees & conflicts'], ['commits', 'Commits'], ['activity', 'Activity'], ['settings', 'Settings']];
function viewProject() {
  const id = S.route.id; const d = S.proj[id]; const meta = projById(id);
  if (!meta) return `<div class="empty"><b>Project not found</b><a href="#/">Back to overview</a></div>`;
  if (!d) { loadProject(id).then(() => render(true)); return `<div class="muted">Loading…</div>`; }
  if (d.error) return `<div class="empty"><b>Couldn't load</b>${esc(d.error)}</div>`;
  const b = d.board; const m = d.metrics; const tab = S.route.tab;
  const counts = { directives: b.directives.length, systems: b.systems.length, tasks: b.tasks.length, issues: m.openBugs + m.openDebt, git: d.git?.conflicts?.length || '', commits: '', activity: '' };
  const body = { pipeline: pipelineBody, overview: pOverview, directives: pDirectives, systems: pSystems, tasks: pTasks, issues: pIssues, git: pGit, commits: pCommits, activity: pActivity, settings: pSettings }[tab] || pOverview;
  return `<div class="head"><div class="row">${ring(m.completion, meta.color, 46)}<div><h1>${esc(meta.name)}</h1><div class="sub">${esc(meta.root || 'no folder')}${d.git && !d.git.error ? ` · base <b>${esc(d.git.base)}</b>` : ''}</div></div></div><div class="grow"></div>
    <button class="btn" data-act="newItem" data-kind="task">＋ Task</button><button class="btn" data-act="newItem" data-kind="issue">＋ Bug / debt</button>
    <button class="btn pri" data-act="launch" data-project="${id}">＋ Agent</button></div>
  <div class="tabs">${TABS.map(([k, l]) => `<a href="#/p/${id}/${k}" class="${tab === k ? 'on' : ''}">${l}${counts[k] ? `<b>${counts[k]}</b>` : ''}</a>`).join('')}</div>
  ${body(d, meta)}`;
}

function pOverview(d, meta) {
  const m = d.metrics; const b = d.board;
  const masters = b.directives.filter(x => !x.parentId);
  return `<div class="kpis">
    <div class="kpi"><div class="v">${pct(m.completion)}</div><div class="l">Complete</div><div class="s">weighted by estimate</div></div>
    <div class="kpi"><div class="v">${hrs(m.remaining)}</div><div class="l">Estimated work left</div><div class="s">${m.velocityPerDay ? hrs(m.velocityPerDay) + '/day lately' : 'no velocity yet'}</div></div>
    <div class="kpi"><div class="v">${m.etaDays == null ? '—' : Math.ceil(m.etaDays) + ' d'}</div><div class="l">At current pace</div><div class="s">based on last 14 days</div></div>
    <div class="kpi"><div class="v" style="color:${m.openBugs ? 'var(--err)' : 'inherit'}">${m.openBugs}</div><div class="l">Open bugs</div><div class="s">${m.openDebt} debt items</div></div>
    <div class="kpi"><div class="v" style="color:${d.git?.conflicts?.length ? 'var(--err)' : 'inherit'}">${d.git?.conflicts?.length ?? '—'}</div><div class="l">Merge conflicts</div><div class="s">${d.git?.worktrees?.length ?? 0} worktrees</div></div>
  </div>
  <h2>Feature pipeline</h2>
  <div class="panel col">${stageBar(m.counts)}${legend()}<div class="row wrap small muted">${STAGES.map(s => `<span><b style="color:var(--text)">${m.counts[s]}</b> ${STAGE_LABEL[s].toLowerCase()}</span>`).join(' · ')}</div></div>
  <div class="split">
    <div><h2>Systems <a class="act btn sm ghost" href="#/p/${meta.id}/systems">All →</a></h2>
      ${b.systems.length ? `<div class="panel col">${b.systems.map(s => sysRow(s, m)).join('')}</div>` : emptyBoard(meta)}
      <h2>Directives <a class="act btn sm ghost" href="#/p/${meta.id}/directives">All →</a></h2>
      ${masters.length ? `<div class="panel col">${masters.map(x => `<div class="row"><span class="id">${x.id}</span><b style="flex:1">${esc(x.title)}</b><span class="faint small">${b.directives.filter(y => y.parentId === x.id).length} sub</span></div>`).join('')}</div>` : `<div class="empty small">No directives yet.</div>`}
    </div>
    <div><h2>Agents here</h2>${d.agents.length ? `<div class="col">${d.agents.map(a => `<div class="panel row" style="padding:10px 14px"><i class="dot" style="--c:${STATE[a.state][1]};margin:0"></i><div style="flex:1;min-width:0"><b>${esc(a.name)}</b><div class="faint small">${esc(a.worktree ? '⎇ ' + (a.branch || a.worktree) : a.folder)} · ${STATE[a.state][0]}${a.taskId ? ' · ' + esc(a.taskId) : ''}</div></div><a class="btn sm" href="#/chat/${a.sessionId}" title="Open the conversation">Open chat</a><button class="btn sm ghost" data-act="message" data-sid="${a.sessionId}" title="Quick message">✉</button><button class="btn sm ghost danger" data-act="shutdown" data-sid="${a.sessionId}" title="Shut down">⏻</button></div>`).join('')}</div>` : `<div class="empty small">No agents in this project right now.</div>`}
      <h2>Recent activity</h2><div class="panel">${timeline(d.board.events.slice(-12).reverse())}</div></div>
  </div>`;
}
function emptyBoard(meta) {
  return `<div class="empty"><b>The board is empty</b>Import directives from your docs, add systems by hand, or have an agent survey the repo and fill it in.
    <div class="row" style="justify-content:center;margin-top:12px"><button class="btn" data-act="import">Import docs</button><button class="btn pri" data-act="bootstrap" data-project="${meta.id}">Have an agent map the project</button></div></div>`;
}
function sysRow(s, m) {
  const x = m.systems[s.id];
  return `<div class="row" style="cursor:pointer" data-act="editItem" data-id="${s.id}"><span class="id" style="width:28px">${s.id}</span><span style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(s.name)}${x.blockedBy.length ? ' <span class="tag c" style="--c:var(--warn)">blocked</span>' : ''}</span>
    <div style="width:140px">${stageBar(x.counts)}</div><span class="small muted" style="width:40px;text-align:right">${pct(x.completion)}</span></div>`;
}

function pDirectives(d, meta) {
  const b = d.board; const masters = b.directives.filter(x => !x.parentId);
  const orphans = b.directives.filter(x => x.parentId && !b.directives.some(y => y.id === x.parentId));
  return `<div class="row" style="margin-bottom:14px"><span class="muted">Master directives set the goals; subdirectives break them down. Systems link to the directive they serve.</span><div class="grow" style="flex:1"></div>
    <button class="btn" data-act="import">Import from docs</button><button class="btn pri" data-act="newItem" data-kind="directive">＋ Master directive</button></div>
  ${masters.length ? `<div class="dtree">${masters.concat(orphans).map(x => {
    const subs = b.directives.filter(y => y.parentId === x.id);
    const sys = b.systems.filter(s => s.directiveId === x.id || subs.some(y => y.id === s.directiveId));
    const comp = sys.length ? sys.reduce((a, s) => a + d.metrics.systems[s.id].completion, 0) / sys.length : null;
    return `<div class="dir"><div class="dh" data-act="toggleDir" data-id="${x.id}"><span class="id">${x.id}</span><span class="t">${esc(x.title)}</span>
      ${comp != null ? `<span class="small muted">${pct(comp)} · ${sys.length} system${sys.length > 1 ? 's' : ''}</span>` : ''}<span class="tag">${esc(x.status)}</span>
      <button class="btn sm ghost" data-act="newItem" data-kind="directive" data-parent="${x.id}">＋ Sub</button><button class="btn sm ghost" data-act="editItem" data-id="${x.id}">Edit</button></div>
      ${openDirs.has(x.id) && x.body ? `<div class="body">${esc(x.body)}</div>` : ''}
      ${subs.length ? `<div class="subs">${subs.map(y => `<div class="sub" data-act="editItem" data-id="${y.id}"><span class="id">${y.id}</span><span class="t">${esc(y.title)}</span>
        <span class="small faint">${b.systems.filter(s => s.directiveId === y.id).length || ''}</span><span class="tag">${esc(y.status)}</span></div>`).join('')}</div>` : ''}</div>`;
  }).join('')}</div>` : emptyBoard(meta)}`;
}
const openDirs = new Set();

function pSystems(d, meta) {
  const b = d.board; const m = d.metrics;
  if (!b.systems.length) return emptyBoard(meta);
  return `<div class="row" style="margin-bottom:12px"><span class="muted">Arrows point from a system to what it depends on. Amber = blocked by an unfinished dependency.</span><div style="flex:1"></div><button class="btn pri" data-act="newItem" data-kind="system">＋ System</button></div>
  <div class="graph">${depGraph(b, m)}</div>
  <h2>All systems</h2>
  <div class="panel" style="padding:4px 8px"><table class="t"><tr><th>System</th><th>Directive</th><th style="width:170px">Progress</th><th>Left</th><th>Depends on</th><th>Bugs / debt</th><th>Agents</th></tr>
  ${b.systems.map(s => { const x = m.systems[s.id]; const dir = b.directives.find(y => y.id === s.directiveId);
    const ags = d.agents.filter(a => b.tasks.some(t => t.systemId === s.id && t.assignee === a.sessionId));
    return `<tr class="click" data-act="editItem" data-id="${s.id}"><td><span class="id">${s.id}</span> <b>${esc(s.name)}</b>${x.blockedBy.length ? ' <span class="tag c" style="--c:var(--warn)">blocked</span>' : ''}<div class="faint small">${esc(s.description || '').slice(0, 120)}</div></td>
    <td class="small muted">${dir ? esc(dir.title) : '—'}</td><td>${stageBar(x.counts)}<div class="small faint" style="margin-top:4px">${pct(x.completion)} · ${x.taskCount} tasks</div></td><td class="small">${hrs(x.remaining)}</td>
    <td class="small">${(s.dependsOn || []).map(dd => `<span class="tag" style="${x.blockedBy.includes(dd) ? 'color:var(--warn)' : ''}">${esc(b.systems.find(y => y.id === dd)?.name || dd)}</span>`).join(' ') || '—'}</td>
    <td class="small">${x.openBugs ? `<span style="color:var(--err)">${x.openBugs}</span>` : 0} / ${x.openDebt}</td><td class="small">${ags.map(a => esc(a.name)).join(', ') || '—'}</td></tr>`; }).join('')}</table></div>`;
}
function depGraph(b, m) {
  const sys = b.systems; const byId = Object.fromEntries(sys.map(s => [s.id, s]));
  const layer = {}; const visiting = new Set();
  const L = id => { if (layer[id] != null) return layer[id]; if (visiting.has(id)) return 0; visiting.add(id);
    const deps = (byId[id].dependsOn || []).filter(x => byId[x]); layer[id] = deps.length ? Math.max(...deps.map(L)) + 1 : 0; visiting.delete(id); return layer[id]; };
  sys.forEach(s => L(s.id));
  const cols = []; sys.forEach(s => (cols[layer[s.id]] ||= []).push(s));
  const W = 200, H = 58, GX = 80, GY = 18, P = 20; const pos = {};
  cols.forEach((c, i) => c.forEach((s, j) => pos[s.id] = { x: P + i * (W + GX), y: P + j * (H + GY) }));
  const width = P * 2 + cols.length * (W + GX) - GX, height = P * 2 + Math.max(...cols.map(c => c.length)) * (H + GY) - GY;
  let edges = '', nodes = '';
  for (const s of sys) for (const dd of s.dependsOn || []) {
    if (!pos[dd]) continue; const a = pos[s.id], z = pos[dd]; const blocked = m.systems[s.id].blockedBy.includes(dd);
    const x1 = a.x, y1 = a.y + H / 2, x2 = z.x + W, y2 = z.y + H / 2, mx = (x1 + x2) / 2;
    edges += `<path d="M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}" fill="none" stroke="${blocked ? '#d9b74a' : '#3a4152'}" stroke-width="1.6" marker-end="url(#arr${blocked ? 'b' : ''})"/>`;
  }
  for (const s of sys) {
    const p = pos[s.id]; const x = m.systems[s.id]; const blocked = x.blockedBy.length; const c = x.completion;
    const col = c >= .999 ? 'var(--s-validated)' : c >= .6 ? 'var(--s-implemented)' : c > 0 ? 'var(--s-in_progress)' : '#3a4152';
    nodes += `<g class="gnode" data-act="editItem" data-id="${s.id}" transform="translate(${p.x},${p.y})"><rect class="bg" width="${W}" height="${H}" rx="10" fill="#171b25" stroke="${blocked ? '#d9b74a' : '#2c3242'}" stroke-width="1.4"/>
      <text x="12" y="22" fill="#e6e8ee" font-size="13" font-weight="600">${esc(s.name.length > 24 ? s.name.slice(0, 23) + '…' : s.name)}</text>
      <text x="${W - 12}" y="22" fill="#8a90a2" font-size="11.5" text-anchor="end">${pct(c)}</text>
      <rect x="12" y="34" width="${W - 24}" height="5" rx="2.5" fill="#262b38"/><rect x="12" y="34" width="${(W - 24) * c}" height="5" rx="2.5" fill="${col}"/>
      <text x="12" y="52" fill="#5a6072" font-size="10.5">${s.id} · ${x.taskCount} tasks${x.openBugs ? ` · ${x.openBugs} bugs` : ''}</text></g>`;
  }
  return `<svg width="${width}" height="${height}"><defs><marker id="arr" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0,0 L10,5 L0,10 z" fill="#3a4152"/></marker>
    <marker id="arrb" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0,0 L10,5 L0,10 z" fill="#d9b74a"/></marker></defs>${edges}${nodes}</svg>`;
}

function pTasks(d, meta) {
  const b = d.board; const sysName = id => b.systems.find(s => s.id === id)?.name;
  const agentName = sid => S.state.agents.find(a => a.sessionId === sid)?.name;
  const filt = S.taskSystem || '';
  const tasks = b.tasks.filter(t => !filt || t.systemId === filt);
  return `<div class="row" style="margin-bottom:12px"><select data-act="taskSystem"><option value="">All systems</option>${b.systems.map(s => `<option value="${s.id}" ${filt === s.id ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select>
    <span class="muted small draghint">Drag cards between columns. Implemented = code in · Tested = tests pass · Validated = you've checked it.</span><div style="flex:1"></div><button class="btn pri" data-act="newItem" data-kind="task">＋ Task</button></div>
  <div class="kanban">${STAGES.map(st => {
    const col = tasks.filter(t => t.stage === st);
    return `<div class="kcol" data-stage="${st}"><div class="kh"><i style="background:var(--s-${st})"></i>${STAGE_LABEL[st]}<span class="n">${col.length}${col.length ? ' · ' + hrs(col.reduce((a, t) => a + (t.estimate || 0), 0)) : ''}</span></div>
      ${col.map(t => { const commits = d.commitsByTask[t.id] || []; const live = t.assignee && S.state.agents.find(a => a.sessionId === t.assignee);
        return `<div class="task ${S.flash === t.id ? 'flash' : (S.flashes && S.flashes[t.id] > Date.now()) ? 'aflash' : ''}" draggable="true" data-task="${t.id}" data-act="editItem" data-id="${t.id}"><div class="t">${esc(t.title)}</div>
        <div class="meta"><span class="id">${t.id}</span>${t.systemId ? `<span class="tag" title="${esc(sysName(t.systemId) || t.systemId)}">${esc(sysName(t.systemId) || t.systemId)}</span>` : ''}<span>${hrs(t.estimate)}</span>
        ${commits.length ? `<span title="${esc(commits.map(c => c.short + ' ' + c.subject).join('\n'))}">◆ ${commits.length}</span>` : ''}
        ${t.assignee ? `<span class="av ${live?.state === 'working' ? 'busy' : ''}" title="${live ? 'running' : 'not running'}"><i style="background:${live ? STATE[live.state][1] : 'var(--faint)'}"></i><span>${esc(agentName(t.assignee) || t.assignee.slice(0, 8))}</span></span>` : ''}
        ${b.issues.some(i => i.taskId === t.id && i.status === 'open') ? '<span style="color:var(--err)">● bug</span>' : ''}</div>
        ${st === 'todo' || (st === 'in_progress' && !live) ? `<div><button class="btn sm" data-act="dispatch" data-task="${t.id}">▶ Dispatch agent</button></div>` : ''}
        ${st === 'tested' ? `<div><button class="btn sm" data-act="validate" data-task="${t.id}">✓ Validate</button></div>` : ''}</div>`; }).join('')}
    </div>`;
  }).join('')}</div>`;
}

function pIssues(d, meta) {
  const b = d.board; const f = S.issueFilter;
  const sysName = id => b.systems.find(s => s.id === id)?.name || '';
  const rank = { critical: 0, high: 1, medium: 2, low: 3 };
  const table = kind => {
    const list = b.issues.filter(i => i.kind === kind && (f === 'all' || (f === 'open' ? i.status === 'open' : i.status !== 'open'))).sort((x, y) => rank[x.severity] - rank[y.severity] || y.created - x.created);
    return list.length ? `<div class="panel" style="padding:4px 8px"><table class="t"><tr><th style="width:60px">ID</th><th>Title</th><th>Severity</th><th>System</th><th>Reported</th><th>Status</th></tr>
      ${list.map(i => `<tr class="click" data-act="editItem" data-id="${i.id}"><td class="id">${i.id}</td><td>${esc(i.title)}${i.files?.length ? `<div class="faint small mono">${esc(i.files.slice(0, 3).join(', '))}</div>` : ''}</td><td><span class="sev ${i.severity}">${i.severity}</span></td>
      <td class="small muted">${esc(sysName(i.systemId))}</td><td class="small faint">${esc(i.createdBy)} · ${ago(i.created)} ago</td><td><span class="tag">${i.status}</span></td></tr>`).join('')}</table></div>`
      : `<div class="empty small">No ${f === 'all' ? '' : f} ${kind === 'bug' ? 'bugs' : 'debt items'}.</div>`;
  };
  return `<div class="row" style="margin-bottom:6px">${['open', 'closed', 'all'].map(k => `<button class="btn sm ${f === k ? '' : 'ghost'}" data-act="issueFilter" data-f="${k}">${k[0].toUpperCase() + k.slice(1)}</button>`).join('')}
    <span class="muted small">Agents with the Dandori tools report these as they find them.</span><div style="flex:1"></div><button class="btn pri" data-act="newItem" data-kind="issue">＋ Report</button></div>
  <h2>Known bugs</h2>${table('bug')}<h2>Technical debt</h2>${table('debt')}`;
}

function pGit(d, meta) {
  const g = d.git;
  if (!g || g.error) return `<div class="empty"><b>No git data</b>${esc(g?.error || 'Loading…')}<div style="margin-top:10px"><a class="btn sm" href="#/p/${meta.id}/settings">Project settings</a></div></div>`;
  const agentsIn = wt => S.state.agents.filter(a => a.cwd && a.cwd.toLowerCase().replace(/[\\/]+$/, '') === wt.path.toLowerCase().replace(/[\\/]+$/, ''));
  const claims = Object.entries(d.fileClaims || {});
  return `<div class="row" style="margin-bottom:12px"><span class="muted">${g.worktrees.length} worktrees · base <b>${esc(g.base)}</b> · checked ${ago(g.at)} ago</span><div style="flex:1"></div>
    <button class="btn" data-act="refreshGit">↻ Re-check</button><button class="btn pri" data-act="launch" data-project="${meta.id}" data-worktree="new">＋ Agent in new worktree</button></div>
  <h2>Integration conflicts</h2>
  ${g.conflicts.length ? `<div class="col">${g.conflicts.map(c => `<div class="panel" style="border-color:color-mix(in srgb,var(--err) 40%,var(--line))"><div class="row"><b style="color:var(--err)">✕ ${esc(c.b)}</b><span class="muted">won't merge cleanly into</span><b>${esc(c.a)}</b></div>
    <div class="mono faint" style="margin-top:6px">${c.files.map(esc).join('<br>')}</div></div>`).join('')}</div>` : `<div class="panel muted">✓ Every branch merges cleanly into ${esc(g.base)} and with each other.</div>`}
  ${g.overlaps.length ? `<h2>Overlapping work <span class="faint" style="text-transform:none;letter-spacing:0;font-weight:400">same file changed in several worktrees — likely future conflicts</span></h2>
    <div class="panel" style="padding:4px 8px"><table class="t"><tr><th>File</th><th>Changed in</th></tr>${g.overlaps.slice(0, 40).map(o => `<tr><td class="mono">${esc(o.file)}</td><td>${o.worktrees.map(w => `<span class="tag">${esc(w)}</span>`).join(' ')}</td></tr>`).join('')}</table></div>` : ''}
  <h2>Worktrees &amp; agents</h2>
  <div class="panel" style="padding:4px 8px"><table class="t"><tr><th>Branch / folder</th><th>Agents</th><th>vs ${esc(g.base)}</th><th>Uncommitted</th><th>Last commit</th><th>Tests</th></tr>
  ${g.worktrees.map(w => { const ags = agentsIn(w); const tr = d.tests[w.path];
    return `<tr><td><b>${esc(w.branch || (w.detached ? 'detached' : '?'))}</b>${w.prunable ? ' <span class="tag">missing</span>' : ''}<div class="faint small mono">${esc(w.path)}</div></td>
    <td>${ags.map(a => `<span class="av ${a.state === 'working' ? 'busy' : ''}"><i style="background:${STATE[a.state][1]}"></i><span>${esc(a.name)}</span></span>`).join(' ') || '<span class="faint small">none</span>'}</td>
    <td class="small">${w.branch === g.base ? '<span class="faint">base</span>' : `<span class="add">↑${w.ahead}</span> <span class="${w.behind > 20 ? 'rem' : 'faint'}">↓${w.behind}</span>`}<div class="faint small">${w.changed.length} files changed</div></td>
    <td class="small">${w.dirty.length ? `<span style="color:var(--warn)" title="${esc(w.dirty.slice(0, 30).map(x => x.code + ' ' + x.file).join('\n'))}">${w.dirty.length} files</span>` : '<span class="faint">clean</span>'}</td>
    <td class="small">${w.lastCommit ? `<span class="mono">${esc(w.lastCommit.hash)}</span> ${esc(w.lastCommit.subject.slice(0, 60))}<div class="faint">${ago(w.lastCommit.at)} ago</div>` : ''}</td>
    <td class="small">${tr ? (tr.running ? '<span style="color:var(--busy)">running…</span>' : `<span style="color:${tr.code === 0 ? 'var(--idle)' : 'var(--err)'}" data-act="testOut" data-path="${esc(w.path)}" title="Show output">${tr.code === 0 ? '✓ passed' : '✕ failed'}</span> <span class="faint">${ago(tr.ended)} ago</span>`) : ''}
      ${meta.testCommand ? ` <button class="btn sm ghost" data-act="runTests" data-path="${esc(w.path)}">▶ Run</button>` : ''}</td></tr>`; }).join('')}</table></div>
  ${!meta.testCommand ? `<div class="faint small" style="margin-top:8px">Set a test command in <a href="#/p/${meta.id}/settings">Settings</a> to run tests per worktree from here.</div>` : ''}
  <h2>File claims <span class="faint" style="text-transform:none;letter-spacing:0;font-weight:400">agents reserve files before editing so they don't collide</span></h2>
  ${claims.length ? `<div class="panel" style="padding:4px 8px"><table class="t"><tr><th>File</th><th>Claimed by</th><th>Note</th><th></th></tr>${claims.map(([f, c]) => `<tr><td class="mono">${esc(f)}</td><td>${esc(c.name)} <span class="faint small">${ago(c.at)} ago</span></td><td class="small muted">${esc(c.note)}</td><td><button class="btn sm ghost" data-act="releaseClaim" data-file="${esc(f)}">Release</button></td></tr>`).join('')}</table></div>` : `<div class="faint small">No files claimed.</div>`}`;
}

function pCommits(d, meta) {
  const g = d.git; if (!g || g.error) return `<div class="empty">${esc(g?.error || 'No git data')}</div>`;
  const b = d.board; const tt = id => b.tasks.find(t => t.id === id);
  const linked = Object.entries(d.commitsByTask).filter(([id]) => tt(id));
  return `<div class="split"><div><h2>Recent commits <span class="faint" style="text-transform:none;letter-spacing:0;font-weight:400">all branches</span></h2>
    <div class="panel" style="padding:4px 8px"><table class="t">${g.commits.slice(0, 150).map(c => `<tr><td class="mono faint" style="width:70px">${esc(c.short)}</td><td>${esc(c.subject)}${c.refs ? ` <span class="tag">${esc(c.refs.replace('HEAD -> ', '').split(',')[0])}</span>` : ''}
      ${c.tasks.filter(tt).map(t => `<span class="tag c" style="--c:var(--info);cursor:pointer" data-act="editItem" data-id="${t}">${t}</span>`).join(' ')}</td><td class="small faint" style="white-space:nowrap">${esc(c.author)}<br>${ago(c.at)} ago</td></tr>`).join('')}</table></div></div>
  <div><h2>Commits by task</h2>${linked.length ? `<div class="col">${linked.map(([id, cs]) => { const t = tt(id); return `<div class="panel"><div class="row" style="cursor:pointer" data-act="editItem" data-id="${id}"><span class="id">${id}</span><b style="flex:1">${esc(t.title)}</b>${stageTag(t.stage)}</div>
    <div class="mono small muted" style="margin-top:6px">${cs.slice(0, 8).map(c => `${esc(c.short)} ${esc(c.subject.slice(0, 70))}`).join('<br>')}</div></div>`; }).join('')}</div>`
    : `<div class="empty small">No commits linked yet. Commits whose message mentions a task id (like <span class="mono">T4: …</span>) link automatically; agents can also link hashes with the update_task tool.</div>`}</div></div>`;
}

function timeline(events) {
  const color = k => /bug|issue|fail/i.test(k) ? 'var(--err)' : /stage|tests/.test(k) ? 'var(--s-implemented)' : /agent/.test(k) ? 'var(--busy)' : 'var(--faint)';
  return events.length ? `<div class="tl">${events.map(e => `<div class="e"><span class="w">${fmtDate(e.at)}</span><span class="k"><i style="background:${color(e.kind)}"></i></span><span style="flex:1">${esc(e.text)}</span><span class="faint small">${esc(e.by)}</span></div>`).join('')}</div>` : `<div class="faint small">Nothing yet.</div>`;
}
function pActivity(d) { return `<div class="panel">${timeline(d.board.events.slice().reverse().slice(0, 300))}</div>`; }

function pSettings(d, meta) {
  return `<div class="panel" style="max-width:720px"><form class="form" data-form="projectSettings">
    <label>Name<input name="name" value="${esc(meta.name)}"></label>
    <label>Repository folder<input name="root" value="${esc(meta.root || '')}" placeholder="D:\\My Project"></label>
    <label>Other folders that belong to this project <span class="hint">one per line — agents working there are grouped here (e.g. a game install the code targets)</span><textarea name="extraRoots" style="min-height:60px">${esc((meta.extraRoots || []).join('\n'))}</textarea></label>
    <div class="two"><label>Base branch <span class="hint">blank = auto (main/master)</span><input name="baseBranch" value="${esc(meta.baseBranch || '')}"></label>
    <label>Colour<input name="color" type="color" value="${esc(meta.color)}" style="height:38px;padding:3px"></label></div>
    <label>Test command <span class="hint">run from the dashboard in any worktree, e.g. <span class="mono">cargo test</span> or <span class="mono">dotnet test</span></span><input name="testCommand" value="${esc(meta.testCommand || '')}"></label>
    <div class="acts"><button type="button" class="btn danger left" data-act="deleteProject">Remove project</button><button type="button" class="btn" data-act="import">Import docs</button><button class="btn pri">Save</button></div>
  </form></div>`;
}

// ================= PIPELINE =================
function viewPipeline() {
  const ps = S.state.projects;
  if (!ps.length) return `<div class="head"><div><h1>Pipeline</h1></div></div><div class="empty"><b>No projects yet</b>Add a project to see its pipeline.</div>`;
  const pid = pipePid();
  const d = S.proj[pid];
  if (!d) { loadProject(pid).then(() => render(true)); return '<div class="muted">Loading…</div>'; }
  return `<div class="head"><div><h1>Pipeline</h1><div class="sub">How work flows from idea to merged code</div></div><div class="grow"></div>
    <select data-act="pipeProject">${ps.map(p => `<option value="${p.id}" ${p.id === pid ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select>
    <a class="btn" href="#/p/${pid}">Open project</a></div>${pipelineBody(d, projById(pid))}`;
}

function stageStats(tasks) {
  // time spent in each stage, from task history; reached = tasks that ever got to a stage
  const idx = Object.fromEntries(STAGES.map((s, i) => [s, i]));
  const dwell = Object.fromEntries(STAGES.map(s => [s, []])); const reached = STAGES.map(() => 0);
  const doneByDay = {};
  for (const t of tasks) {
    const h = (t.history || []).slice().sort((a, b) => a.at - b.at);
    let maxI = idx[t.stage] ?? 0;
    for (let i = 0; i < h.length; i++) {
      maxI = Math.max(maxI, idx[h[i].stage] ?? 0);
      const end = h[i + 1] ? h[i + 1].at : (h[i].stage === t.stage ? Date.now() : null);
      if (end && h[i].stage !== 'validated') dwell[h[i].stage].push(end - h[i].at);
      if ((idx[h[i].stage] ?? 0) >= 2 && (!h[i - 1] || (idx[h[i - 1].stage] ?? 0) < 2)) { const k = new Date(h[i].at).toISOString().slice(0, 10); doneByDay[k] = (doneByDay[k] || 0) + 1; }
    }
    for (let i = 0; i <= maxI; i++) reached[i]++;
  }
  const avg = a => a.length ? a.reduce((x, y) => x + y, 0) / a.length : null;
  return { avgDwell: Object.fromEntries(STAGES.map(s => [s, avg(dwell[s])])), reached, doneByDay };
}
const dur = ms => ms == null ? '—' : ms < 3600000 ? Math.max(1, Math.round(ms / 60000)) + 'm' : ms < 86400000 ? (Math.round(ms / 360000) / 10) + 'h' : (Math.round(ms / 8640000) / 10) + 'd';

function pipelineBody(d, meta) {
  const b = d.board; const tasks = b.tasks; const st = stageStats(tasks);
  const sysOf = id => b.systems.find(s => s.id === id);
  const agentsBy = sid => S.state.agents.find(a => a.sessionId === sid);
  // bottleneck: most work-in-progress hours among the middle stages (ignores To do / Validated)
  const wip = s => tasks.filter(t => t.stage === s).reduce((a, t) => a + (t.estimate || 1), 0);
  const mids = ['in_progress', 'implemented', 'tested'];
  const bottleneck = mids.reduce((best, s) => wip(s) > (best ? wip(best) : 0) ? s : best, null);
  const total = tasks.length || 1;
  const stations = STAGES.map((s, i) => {
    const col = tasks.filter(t => t.stage === s);
    const agents = [...new Set(col.map(t => t.assignee).filter(Boolean))].map(agentsBy).filter(Boolean);
    const chips = col.slice(0, 7).map(t => { const sy = sysOf(t.systemId); return `<div class="pchip" data-goto="${meta.id}" data-id="${t.id}" title="${esc(t.title)}${sy ? ' · ' + esc(sy.name) : ''}"><i style="background:${sy ? `hsl(${[...sy.id].reduce((a, c) => a + c.charCodeAt(0) * 47, 0) % 360} 55% 60%)` : 'var(--faint)'}"></i>${esc(t.title)}</div>`; }).join('');
    return `<div class="station ${s} ${s === bottleneck && wip(s) > 0 ? 'neck' : ''}" style="--sc:var(--s-${s})">
      ${s === bottleneck && wip(s) > 0 ? '<div class="necktag">Bottleneck</div>' : ''}
      <div class="sh"><span>${STAGE_LABEL[s]}</span><b>${col.length}</b></div>
      <div class="sm"><span>${hrs(col.reduce((a, t) => a + (t.estimate || 0), 0))} of work</span><span title="Average time tasks spend here">⏱ ${dur(st.avgDwell[s])}</span></div>
      ${agents.length ? `<div class="sag">${agents.map(a => `<span class="av ${a.state === 'working' ? 'busy' : ''}"><i style="background:${STATE[a.state][1]}"></i><span>${esc(a.name)}</span></span>`).join('')}</div>` : ''}
      <div class="chips">${chips || '<span class="faint small">empty</span>'}${col.length > 7 ? `<span class="faint small">+${col.length - 7} more</span>` : ''}</div>
    </div>${i < STAGES.length - 1 ? `<div class="pipe ${S.state.agents.some(a => a.projectId === meta.id && a.state === 'working') ? 'flow' : ''}"><span></span></div>` : ''}`;
  }).join('');
  // funnel band: share of tasks that ever reached each stage
  const W = 1000, H = 54; const xs = STAGES.map((_, i) => i * (W / (STAGES.length - 1)));
  const hgt = i => Math.max(3, (st.reached[i] / total) * (H - 6));
  const top = xs.map((x, i) => `${x},${H / 2 - hgt(i) / 2}`).join(' '); const bot = xs.slice().reverse().map((x, j) => { const i = STAGES.length - 1 - j; return `${x},${H / 2 + hgt(i) / 2}`; }).join(' ');
  const funnel = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" class="funnel"><defs><linearGradient id="fg" x1="0" x2="1">${STAGES.map((s, i) => `<stop offset="${i / (STAGES.length - 1)}" stop-color="${getComputedStyle(document.documentElement).getPropertyValue('--s-' + s).trim() || '#888'}"/>`).join('')}</linearGradient></defs><polygon points="${top} ${bot}" fill="url(#fg)" opacity=".55"/></svg>
    <div class="funnel-l">${STAGES.map((s, i) => `<span>${st.reached[i]} reached ${STAGE_LABEL[s].toLowerCase()}</span>`).join('')}</div>`;
  // throughput: tasks reaching "implemented" per day, last 14 days
  const days = [...Array(14)].map((_, i) => { const dd = new Date(Date.now() - (13 - i) * 86400000); return dd.toISOString().slice(0, 10); });
  const mx = Math.max(1, ...days.map(k => st.doneByDay[k] || 0));
  const thr = `<div class="thr">${days.map(k => `<i title="${k}: ${st.doneByDay[k] || 0} implemented" style="height:${Math.max(2, (st.doneByDay[k] || 0) / mx * 100)}%"></i>`).join('')}</div>`;
  const sum14 = days.reduce((a, k) => a + (st.doneByDay[k] || 0), 0);

  return `<h2>Work pipeline <span class="faint" style="text-transform:none;letter-spacing:0;font-weight:400">${tasks.length} tasks · ${hrs(d.metrics.remaining)} left</span></h2>
  ${tasks.length ? `<div class="panel"><div class="stations">${stations}</div>${funnel}</div>
    <div class="kpis" style="margin-top:12px">
      <div class="kpi"><div class="l">Implemented, last 14 days</div><div class="v">${sum14}</div>${thr}</div>
      <div class="kpi"><div class="l">Average task cycle</div><div class="v">${dur(['in_progress', 'implemented', 'tested'].reduce((a, s) => a + (st.avgDwell[s] || 0), 0) || null)}</div><div class="s">in progress → validated</div></div>
      <div class="kpi"><div class="l">Waiting on you</div><div class="v" style="color:${tasks.filter(t => t.stage === 'tested').length ? 'var(--s-tested)' : 'inherit'}">${tasks.filter(t => t.stage === 'tested').length}</div><div class="s">tested, needs validation</div></div>
      <div class="kpi"><div class="l">Blocked systems</div><div class="v" style="color:${Object.values(d.metrics.systems).filter(x => x.blockedBy.length).length ? 'var(--warn)' : 'inherit'}">${Object.values(d.metrics.systems).filter(x => x.blockedBy.length).length}</div><div class="s">waiting on dependencies</div></div>
    </div>`
    : `<div class="panel"><div class="stations">${stations}</div></div><div class="faint small" style="margin-top:8px">No tasks yet — add some on the Tasks tab, or have an agent map the project.</div>`}
  <h2>Delivery pipeline <span class="faint" style="text-transform:none;letter-spacing:0;font-weight:400">each worktree's path to merging into ${esc(d.git?.base || 'main')}</span></h2>
  ${deliveryPipeline(d, meta)}`;
}

function deliveryPipeline(d, meta) {
  const g = d.git; if (!g || g.error) return `<div class="empty small">${esc(g?.error || 'No git data')}</div>`;
  const rows = g.worktrees.filter(w => w.branch !== g.base && !w.prunable);
  if (!rows.length) return `<div class="empty small">No branches besides ${esc(g.base)}. Launch an agent in a new worktree to start one.</div>`;
  const norm = p => (p || '').toLowerCase().replace(/[\\/]+$/, '');
  const STEPS = ['Agent', 'Changes saved', 'Commits', 'Tests', 'Merges cleanly', 'Up to date', 'Ready'];
  return `<div class="panel dp"><div class="dprow dph"><span>Branch</span>${STEPS.map(s => `<span>${s}</span>`).join('')}</div>
  ${rows.map(w => {
    const ags = S.state.agents.filter(a => norm(a.cwd) === norm(w.path));
    const tr = d.tests[w.path]; const conflict = g.conflicts.find(c => c.b === w.branch && c.a === g.base);
    const step = (state, label, tip) => `<span class="dstep ${state}" title="${esc(tip || label)}"><i></i><em>${esc(label)}</em></span>`;
    const s1 = ags.length ? step(ags.some(a => a.state === 'working') ? 'run' : 'ok', ags.map(a => a.name).join(', '), ags.map(a => `${a.name}: ${STATE[a.state][0]}`).join('\n')) : step('na', 'none');
    const s2 = w.dirty.length ? step('warn', `${w.dirty.length} unsaved`, w.dirty.slice(0, 20).map(x => x.code + ' ' + x.file).join('\n')) : step('ok', 'clean');
    const s3 = w.ahead ? step('ok', `${w.ahead} ahead`, w.lastCommit ? `${w.lastCommit.hash} ${w.lastCommit.subject}` : '') : step('na', 'none');
    const s4 = tr ? (tr.running ? step('run', 'running') : step(tr.code === 0 ? 'ok' : 'bad', tr.code === 0 ? 'passed' : 'failed', `${ago(tr.ended)} ago`)) : step('na', meta.testCommand ? 'not run' : 'no command');
    const s5 = conflict ? step('bad', `${conflict.files.length} conflict${conflict.files.length > 1 ? 's' : ''}`, conflict.files.join('\n')) : w.ahead ? step('ok', 'clean') : step('na', '—');
    const s6 = w.behind ? step(w.behind > 20 ? 'warn' : 'ok', `${w.behind} behind`, `${g.base} has ${w.behind} commits this branch doesn't`) : step('ok', 'current');
    const ready = w.ahead && !w.dirty.length && !conflict && tr && tr.code === 0 && !tr.running;
    const blockers = [!w.ahead && 'nothing committed', w.dirty.length && 'unsaved changes', conflict && 'conflicts', !tr && 'tests not run', tr && (tr.running ? 'tests running' : tr.code !== 0 && 'tests failing')].filter(Boolean);
    const s7 = ready ? step('ok', 'Ready to merge') : step('na', blockers[0] || 'not ready', 'Blocked by: ' + blockers.join(', '));
    return `<div class="dprow"><span class="dpb"><b>${esc(w.branch || 'detached')}</b><small class="mono faint">${esc(w.path.split(/[\\/]/).slice(-2).join('/'))}</small>
      ${meta.testCommand ? `<button class="btn sm ghost" data-act="runTests" data-project="${meta.id}" data-path="${esc(w.path)}" title="Run tests here">▶ tests</button>` : ''}</span>${s1}${s2}${s3}${s4}${s5}${s6}${s7}</div>`;
  }).join('')}</div>`;
}

// ================= CHAT =================
// A full conversation view for any session, read from its transcript. Dashboard-launched agents
// can be driven from here; Claude app sessions get messages through the hook.
const C = { attach: [], sid: null, items: [], start: 0, end: 0, results: {}, open: new Set(), pending: [], data: null, timer: null, busyFetch: false };

function md(src) {
  // small, safe markdown: everything is escaped first
  const blocks = []; let text = String(src || '').replace(/\r/g, '');
  text = text.replace(/```(\w*)\n?([\s\S]*?)```/g, (_, lang, code) => { blocks.push(`<pre class="code">${esc(code.replace(/\n$/, ''))}</pre>`); return `\u0000${blocks.length - 1}\u0000`; });
  const inline = s => esc(s)
    .replace(/`([^`]+)`/g, (_, c) => `<code>${c}</code>`)
    .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
    .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<i>$2</i>')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>')
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, '<span class="lnk" title="$2">$1</span>');
  const out = []; const lines = text.split('\n'); let i = 0;
  while (i < lines.length) {
    const l = lines[i];
    if (/^\u0000\d+\u0000$/.test(l.trim())) { out.push(blocks[+l.trim().slice(1, -1)]); i++; continue; }
    if (/^#{1,4}\s/.test(l)) { const lv = l.match(/^#+/)[0].length; out.push(`<h${lv + 2} class="mh">${inline(l.replace(/^#+\s/, ''))}</h${lv + 2}>`); i++; continue; }
    if (/^\s*\|.*\|\s*$/.test(l) && /^\s*\|[\s:|-]+\|\s*$/.test(lines[i + 1] || '')) {
      const row = r => r.trim().replace(/^\||\|$/g, '').split('|').map(c => c.trim());
      const head = row(l); i += 2; const body = [];
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) body.push(row(lines[i++]));
      out.push(`<table class="mt"><tr>${head.map(h => `<th>${inline(h)}</th>`).join('')}</tr>${body.map(r => `<tr>${r.map(c => `<td>${inline(c)}</td>`).join('')}</tr>`).join('')}</table>`); continue;
    }
    if (/^\s*([-*]|\d+\.)\s/.test(l)) {
      const ordered = /^\s*\d+\./.test(l); const itemsL = [];
      while (i < lines.length && /^\s*([-*]|\d+\.)\s/.test(lines[i])) {
        const ind = lines[i].match(/^\s*/)[0].length; let it = lines[i].replace(/^\s*([-*]|\d+\.)\s/, ''); i++;
        while (i < lines.length && lines[i].trim() && !/^\s*([-*]|\d+\.)\s/.test(lines[i]) && /^\s{2,}/.test(lines[i])) it += ' ' + lines[i++].trim();
        itemsL.push(`<li style="margin-left:${Math.min(ind, 8) * 6}px">${inline(it)}</li>`);
      }
      out.push(ordered ? `<ol>${itemsL.join('')}</ol>` : `<ul>${itemsL.join('')}</ul>`); continue;
    }
    if (!l.trim()) { i++; continue; }
    const para = [l]; i++;
    while (i < lines.length && lines[i].trim() && !/^(#{1,4}\s|\s*([-*]|\d+\.)\s|\s*\|)/.test(lines[i]) && !/^\u0000/.test(lines[i].trim())) para.push(lines[i++]);
    out.push(`<p>${para.map(inline).join('<br>')}</p>`);
  }
  return out.join('').replace(/\u0000(\d+)\u0000/g, (_, k) => blocks[k]);
}

function viewChat() {
  // static shell: the conversation is filled in by the chat poller so ticking timers don't rebuild it
  return `<div class="chat"><div class="chead" id="chead"></div>
    <div class="clog" id="clog"><div class="muted" style="padding:40px;text-align:center">Loading conversation…</div></div>
    <div class="cfoot"><div id="cperms"></div><div id="cplan"></div><div class="cstatus" id="cstatus"></div><div class="csug" id="csug"></div>
      <form class="cin" data-form="chat"><div class="catt" id="catt"></div><textarea name="text" rows="1" placeholder="Message this agent…  (Enter to send, Shift+Enter for a new line; paste or drop images)"></textarea>
      <input type="file" id="cfile" accept="image/*" multiple hidden>
      <div class="cbtns" id="cbtns"></div></form><div class="cnote" id="cnote"></div></div></div>`;
}

async function openChat(sid) {
  if (C.sid !== sid) Object.assign(C, { sug: null, sugKey: null, sid, items: [], start: 0, end: 0, results: {}, open: new Set(), pending: [], data: null });
  clearInterval(C.timer); await chatFetch(true); C.timer = setInterval(() => chatFetch(false), 1500);
}
function closeChat() { clearInterval(C.timer); C.timer = null; C.sid = null; }

async function chatFetch(initial) {
  if (C.busyFetch || !C.sid || !isChatView()) return; C.busyFetch = true;
  try {
    const d = await api('GET', `/api/sessions/${C.sid}/chat${initial ? '' : `?after=${C.end}`}`);
    if (initial) { C.start = d.start; C.items = []; }
    C.end = d.end; C.data = d;
    let changed = initial;
    for (const it of d.items) { if (it.kind === 'result') C.results[it.id] = it; else C.items.push(it); changed = true; }
    // a pending message is done once it shows up in the transcript (or the inbox empties)
    C.pending = C.pending.filter(p => !(p.how !== 'inbox' && d.items.some(it => it.kind === 'user' && (p.text ? it.text.trim().startsWith(p.text.trim()) : (it.images || []).length))) && !(p.how === 'inbox' && !d.inbox && (p.delivered = true) && Date.now() - p.at > 8000));
    if (changed) drawChatLog(initial);
    drawChatChrome();
  } catch (e) { $('#clog') && ($('#clog').innerHTML = `<div class="empty"><b>Can't open this conversation</b>${esc(e.message)}</div>`); }
  finally { C.busyFetch = false; }
}

function currentPlan(items) {
  let plan = null;
  for (const it of items) if (it.kind === 'plan') {
    const inp = it.input || {}; const list = inp.items || inp.todos;
    if (Array.isArray(list)) plan = list.map(x => ({ content: x.content, status: x.status }));
    else if (plan) {
      const cur = plan.findIndex(x => x.status === 'in_progress');
      if (inp.advance && cur >= 0) { plan[cur].status = 'completed'; const nx = plan.findIndex(x => x.status === 'pending'); if (nx >= 0) plan[nx].status = 'in_progress'; }
      for (const k of inp.done || []) if (plan[k - 1]) plan[k - 1].status = 'completed';
      if (inp.start && plan[inp.start - 1]) { plan.forEach(x => { if (x.status === 'in_progress') x.status = 'pending'; }); plan[inp.start - 1].status = 'in_progress'; }
    }
  }
  return plan;
}

function toolLine(t) {
  const r = C.results[t.id]; const open = C.open.has(t.id);
  const st = !r ? 'run' : r.error ? 'err' : 'ok';
  return `<div class="tline ${st} ${open ? 'open' : ''}" data-act="toggleTool" data-id="${t.id}"><div class="th"><i></i><b>${esc(t.name)}</b><span>${esc(t.detail)}</span><em>${open ? '⌃' : '›'}</em></div>${r && r.images && r.images.length ? imgs(r.images, 'tim') : ''}
    ${open ? `<div class="tbody"><div class="tl3">Input</div><pre>${esc(t.input)}</pre>${r ? `<div class="tl3">${r.error ? 'Error' : 'Result'}</div><pre class="${r.error ? 'e' : ''}">${esc(r.text || '(empty)')}</pre>` : '<div class="tl3">Running…</div>'}</div>` : ''}</div>`;
}

function drawChatLog(scrollToEnd) {
  const log = $('#clog'); if (!log) return;
  const atBottom = scrollToEnd || log.scrollHeight - log.scrollTop - log.clientHeight < 80;
  const html = []; let group = [];
  const flush = () => {
    if (!group.length) return;
    const g = group; group = [];
    if (g.length > 5 && !C.open.has('g:' + g[0].id)) html.push(`<div class="tgroup"><div class="tmore" data-act="toggleTool" data-id="g:${g[0].id}">› ${g.length - 3} earlier steps</div>${g.slice(-3).map(toolLine).join('')}</div>`);
    else html.push(`<div class="tgroup">${g.map(toolLine).join('')}</div>`);
  };
  if (C.start > 0) html.push(`<div class="cearly"><button class="btn sm ghost" data-act="chatEarlier">Load earlier messages</button></div>`);
  for (const it of C.items) {
    if (it.kind === 'tool') { group.push(it); continue; }
    if (it.kind === 'plan') continue;
    flush();
    if (it.kind === 'user') html.push(`<div class="mu">${imgs(it.images)}${it.text ? `<div class="bubble">${esc(it.text).replace(/\n/g, '<br>')}</div>` : ''}<div class="mt2">${fmtDate(it.at)}</div></div>`);
    else if (it.kind === 'assistant') html.push(`<div class="ma">${md(it.text)}${imgs(it.images)}</div>`);
    else if (it.kind === 'divider') html.push(`<div class="cdiv"><span>${esc(it.text)}</span></div>`);
  }
  flush();
  for (const p of C.pending) html.push(`<div class="mu pending">${imgs(p.images)}${p.text ? `<div class="bubble">${esc(p.text).replace(/\n/g, '<br>')}</div>` : ''}<div class="mt2">${p.how === 'inbox' ? (p.delivered ? 'Delivered' : 'Queued — delivered at its next step') : 'Sending…'}</div></div>`);
  if (!C.items.length && !C.pending.length) html.push(`<div class="muted" style="padding:40px;text-align:center">No messages yet.</div>`);
  log.innerHTML = html.join('');
  if (atBottom) log.scrollTop = log.scrollHeight;
}

function drawChatChrome() {
  const d = C.data; if (!d || !$('#chead')) return;
  const a = d.agent; const run = d.run; const managed = !!run;
  const state = a ? a.state : run && run.alive ? (run.busy ? 'working' : 'idle') : 'stopped';
  const [label, color] = STATE[state] || ['Stopped', 'var(--faint)'];
  const name = a?.name || run?.name || 'Session';
  const pid = a?.projectId || run?.projectId;
  if (S.route.view === 'assistant') {
    const conv = (asList || []).find(c => c.sessionId === C.sid);
    const ahead = `<span class="aicon sm">✦</span><div class="ct"><b>Assistant</b><span class="faint small">${esc(conv ? conv.title : 'Conversation')}${a?.model ? ' · ' + esc(modelName(a.model)) : ''}${(a?.cost ?? run?.cost) != null ? ' · $' + (a?.cost ?? run?.cost).toFixed(2) : ''}</span></div>
      <span class="badge" style="--c:${color}">${label}</span>
      ${managed ? `<select id="ceffort" title="Reasoning effort. Applies right away.">${effortOpts(run.effort)}</select>
        <label class="chk small" title="${esc(ULTRA_HINT)}"><input type="checkbox" id="cultra" ${run.ultracode ? 'checked' : ''} ${run.applied && !run.applied.ultracodeAvailable && !run.ultracode ? 'disabled' : ''}> ultracode</label>` : ''}
      <select id="ashist" title="Earlier conversations"><option value="">History…</option>${(asList || []).map(c => `<option value="${c.sessionId}" ${c.sessionId === C.sid ? 'disabled' : ''}>${esc(c.title)} · ${ago(c.lastActivity)}</option>`).join('')}</select>
      <button type="button" class="btn sm pri" data-act="asNew">＋ New chat</button>`;
    if (!$('#chead').contains(document.activeElement) && $('#chead').innerHTML !== ahead) $('#chead').innerHTML = ahead;
    const ta = $('.cin textarea'); if (ta && !ta.dataset.as) { ta.dataset.as = 1; ta.placeholder = 'Ask anything…  (Enter to send, Shift+Enter for a new line)'; }
  }
  const head = `<a class="btn sm ghost" href="#/agents">←</a><i class="cdot ${state}" style="--c:${color}"></i>
    <div class="ct"><b>${esc(name)}</b><span class="faint small">${pid ? `<a href="#/p/${pid}">${esc(projById(pid)?.name || pid)}</a> · ` : ''}${esc(a?.cwd || run?.cwd || '')}${a?.model ? ' · ' + esc(modelName(a.model)) : ''}${a?.context ? ' · ' + K(a.context) + ' context' : ''}${(a?.cost ?? run?.cost) != null ? ' · $' + (a?.cost ?? run?.cost).toFixed(2) : ''}</span></div>
    <span class="badge" style="--c:${color}">${label}</span>
    ${managed ? `<select id="cperm" title="Permissions — changing them restarts the agent; the conversation is kept">${['acceptEdits', 'auto', 'plan', 'bypassPermissions'].map(m => `<option value="${m}" ${run.permissionMode === m ? 'selected' : ''}>${{ acceptEdits: 'Edit files', auto: 'Auto', plan: 'Plan only', bypassPermissions: 'Bypass (risky)' }[m]}</option>`).join('')}</select>
      <label class="chk small"><input type="checkbox" id="cro" ${run.readOnly ? 'checked' : ''}> read-only</label>
      <select id="ceffort" title="Reasoning effort. Changes apply right away, without a restart.">${effortOpts(run.effort)}</select>
      <label class="chk small" title="${esc(run.applied && !run.applied.ultracodeAvailable ? 'Ultracode is not available on this model.' : ULTRA_HINT)}"><input type="checkbox" id="cultra" ${run.ultracode ? 'checked' : ''} ${run.applied && !run.applied.ultracodeAvailable && !run.ultracode ? 'disabled' : ''}> ultracode</label>` : ''}
    ${managed ? `<button class="btn sm ghost" data-act="addFolder" title="${esc((run.addDirs || []).length ? 'Extra folders: ' + run.addDirs.join(', ') : 'Give this agent access to another folder')}">＋ Folder${(run.addDirs || []).length ? ` (${run.addDirs.length})` : ''}</button>` : ''}
    ${prodControl(C.sid, managed)}
    ${a && a.health.suggestFresh ? `<button class="btn sm" data-act="handoff" data-sid="${C.sid}">⟳ Fresh session</button>` : ''}
    ${a ? `<button class="btn sm ghost danger" data-act="shutdown" data-sid="${C.sid}" title="Shut down">⏻</button>` : managed && !run.alive ? `<button class="btn sm ghost danger" data-act="forgetRun" data-run="${run.id}" data-name="${esc(run.name)}" title="Remove from the dashboard">✕ Forget</button>` : ''}`;
  if (S.route.view !== 'assistant' && !$('#chead').contains(document.activeElement) && $('#chead').innerHTML !== head) $('#chead').innerHTML = head;
  // status line
  const t = a?.lastTool;
  let status = '';
  const nPerm = managed && run.alive ? (run.pending || []).length : 0;
  if (nPerm) status = `<i style="background:var(--info)"></i>Waiting for your permission (${nPerm})`;
  else if (state === 'working') status = `<i class="spin"></i>${t && !t.done ? `${esc(t.name)} · ${esc(t.detail)} <span class="faint">${ago(t.at)}</span>` : 'Thinking…'}`;
  else if (state === 'waiting') status = `<i style="background:var(--info)"></i>Waiting for your answer`;
  else if (state === 'stopped') status = managed ? `<i style="background:var(--faint)"></i>Stopped — send a message to resume this conversation` : `<i style="background:var(--faint)"></i>Not running`;
  else status = `<i style="background:${color}"></i>${label}${a?.statusSince ? ' · ' + ago(a.statusSince) : ''}`;
  $('#cstatus').innerHTML = status;
  // pinned plan
  const plan = currentPlan(C.items);
  const icon = { completed: '✓', in_progress: '▸', pending: '○' };
  const ph = plan ? `<div class="cplan">${plan.map(p => `<div class="${p.status}"><i>${icon[p.status] || '○'}</i>${esc(p.content)}</div>`).join('')}</div>` : '';
  if ($('#cplan').innerHTML !== ph) $('#cplan').innerHTML = ph;
  // permission requests waiting on you
  const perms = managed && run.alive ? (run.pending || []) : [];
  const permHtml = perms.map(p => p.toolName === 'AskUserQuestion' ? askCard(p) : `<div class="permcard" data-req="${esc(p.requestId)}"><div class="ph"><b>Allow ${esc(p.tool)}?</b><span class="faint small">${ago(p.at)} ago</span></div>
    ${p.description ? `<div class="pd">${esc(p.description)}</div>` : ''}${p.reason ? `<div class="faint small">${esc(p.reason)}</div>` : ''}
    <details><summary class="faint small">Details</summary><pre>${esc(p.inputText)}</pre></details>
    <div class="pa"><input class="pmsg" placeholder="Reason, if denying (the agent sees it)">
      <button type="button" class="btn sm danger" data-act="permDeny" data-req="${esc(p.requestId)}">Deny</button>
      ${p.suggestions && p.suggestions.length ? `<button type="button" class="btn sm" data-act="permAlways" data-req="${esc(p.requestId)}" title="${esc(suggestionText(p.suggestions))}">${esc(suggestionLabel(p.suggestions))}</button>` : ''}
      ${run.permissionMode !== 'auto' && run.permissionMode !== 'bypassPermissions' ? `<button type="button" class="btn sm" data-act="permSwitchAuto" title="Restart this agent in Auto mode (like the Claude app): safe actions are approved automatically, so you stop getting these. The conversation is kept.">Switch to Auto</button>` : ''}
      <button type="button" class="btn sm pri" data-act="permAllow" data-req="${esc(p.requestId)}">Allow once</button></div></div>`).join('');
  const cp = $('#cperms');
  // Redraw whenever the set of requests changes. The only thing that holds a redraw back is you typing
  // a reason or answer into a card whose request is still pending.
  const typing = document.activeElement && document.activeElement.classList.contains('pmsg') && cp && cp.contains(document.activeElement)
    && perms.some(p => p.requestId === document.activeElement.closest('.permcard')?.dataset.req);
  const permKey = perms.map(p => p.requestId).join(',');
  if (cp && !typing && cp.dataset.key !== permKey) { cp.innerHTML = permHtml; cp.dataset.key = permKey; }
  maybeSuggest(state, perms.length > 0);
  // buttons + note
  const btns = `<button type="button" class="btn sm ghost" data-act="chatAttach" title="Attach images">📎</button>${managed && run.alive && run.busy ? `<button type="button" class="btn sm" data-act="chatInterrupt">Interrupt</button>` : ''}${managed && run.alive ? `<button type="button" class="btn sm ghost" data-act="chatStop">Stop</button>` : ''}<button class="btn pri">Send</button>`;
  if ($('#cbtns').innerHTML !== btns) $('#cbtns').innerHTML = btns;
  $('#cnote').innerHTML = managed ? '' : !a ? 'Not running anywhere. Send a message to continue this conversation here; it runs in the Dandori agent host with its original folder and permission mode.' : `Claude app session — ${d.hookInstalled ? (state === 'working' ? 'messages reach it at its next step.' : 'messages wait until it next runs; prompt it in the Claude app to wake it.') : 'install the message hook in Setup so messages reach it.'}${d.inbox ? ` <b>${d.inbox} waiting.</b>` : ''}${state !== 'working' ? ` <button type="button" class="btn sm" data-act="takeOver" title="Continue this conversation in Dandori instead of the Claude app">Move to Dandori${d.inbox ? ' and deliver' : ''}</button>` : ''}`;
}

async function chatSend(text, images = []) {
  const d = C.data; const managed = !!d?.run;
  C.pending.push({ text, images: images.map(i => i.url), at: Date.now(), how: managed || !d?.agent ? 'run' : 'inbox' }); drawChatLog(true);
  try { await api('POST', `/api/sessions/${C.sid}/message`, { text, images: images.map(({ name, type, data }) => ({ name, type, data })) }); setTimeout(() => chatFetch(false), 600); }
  catch (e) { C.pending = C.pending.filter(p => p.text !== text); drawChatLog(); fail(e); }
}

function imgs(list, cls = 'cim') { return list && list.length ? `<div class="${cls}">${list.map(u => `<img src="${esc(u)}" data-act="viewImg" alt="image">`).join('')}</div>` : ''; }
function drawAttach() {
  const el = $('#catt'); if (!el) return;
  el.innerHTML = C.attach.map((a, i) => `<span class="att"><img src="${a.url}"><button type="button" data-act="unattach" data-i="${i}" title="Remove">✕</button></span>`).join('');
}
async function addImages(files) {
  for (const file of files) {
    if (!/^image\//.test(file.type)) continue;
    if (file.size > 8 * 1024 * 1024) { toast(`${file.name} is over 8 MB`, true); continue; }
    const url = await new Promise(res => { const r = new FileReader(); r.onload = () => res(r.result); r.readAsDataURL(file); });
    C.attach.push({ name: file.name || 'pasted.png', type: file.type, data: url.split(',')[1], url });
  }
  drawAttach();
}
document.addEventListener('paste', e => { if (!e.target.closest('form[data-form=chat]')) return; const fl = [...(e.clipboardData?.files || [])]; if (fl.length) { e.preventDefault(); addImages(fl); } });
document.addEventListener('change', e => { if (e.target.id === 'cfile') { addImages([...e.target.files]); e.target.value = ''; } });
document.addEventListener('dragover', e => { if (e.target.closest('.chat') && [...(e.dataTransfer?.items || [])].some(i => i.kind === 'file')) { e.preventDefault(); $('.chat').classList.add('dropping'); } });
document.addEventListener('dragleave', e => { if (e.target.classList?.contains('chat')) e.target.classList.remove('dropping'); });
document.addEventListener('drop', e => { const c = e.target.closest('.chat'); if (!c || !e.dataTransfer?.files?.length) return; e.preventDefault(); c.classList.remove('dropping'); addImages([...e.dataTransfer.files]); });
document.addEventListener('keydown', e => {
  const ta = e.target.closest?.('form[data-form=chat] textarea'); if (!ta) return;
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); ta.form.requestSubmit(); }
  if (e.key === 'Tab' && !e.shiftKey && !ta.value && C.sug && C.sug.next) { e.preventDefault(); ta.value = C.sug.next; ta.dispatchEvent(new Event('input', { bubbles: true })); }
});
document.addEventListener('input', e => { const ta = e.target.closest?.('form[data-form=chat] textarea'); if (ta) { ta.style.height = 'auto'; ta.style.height = Math.min(220, ta.scrollHeight) + 'px'; } });

function suggestionLabel(sg) {
  const s = sg[0] || {};
  if (s.type === 'addDirectories') return 'Allow this folder (session)';
  if (s.type === 'setMode') return `Allow — switch to ${s.mode === 'acceptEdits' ? 'auto-accept edits' : s.mode}`;
  return 'Always allow this exact command';
}
function suggestionText(sg) { return sg.map(s => s.type === 'addRules' ? (s.rules || []).map(r => `${r.toolName}(${r.ruleContent || ''})`).join(', ') : s.type === 'addDirectories' ? (s.directories || []).join(', ') : s.type === 'setMode' ? 'mode: ' + s.mode : s.type).join('; ') + ' — for this session only'; }
async function switchToAuto(runId) {
  if (!runId) return;
  await api('POST', `/api/runs/${runId}/reconfigure`, { permissionMode: 'auto', text: 'You are now in Auto mode, so safe actions no longer need approval. Your last command did not run; continue where you left off.' });
}
function askCard(p) {
  const qs = (p.input && p.input.questions) || []; const q = qs[0] || {};
  return `<div class="permcard ask" data-req="${esc(p.requestId)}" data-q="${esc(q.question || '')}"><div class="ph"><b>${esc(q.question || 'The agent has a question')}</b><span class="faint small">${esc(q.header || '')}</span></div>
    <div class="opts">${(q.options || []).map(o => `<button type="button" class="opt" data-act="askPick" data-label="${esc(o.label)}"><b>${esc(o.label)}</b>${o.description ? `<span>${esc(o.description)}</span>` : ''}</button>`).join('')}</div>
    <div class="pa"><input class="pmsg" placeholder="Or type your own answer"><button type="button" class="btn sm" data-act="askOther">Answer</button></div></div>`;
}
async function askAnswer(card, label) {
  const run = C.data?.run; if (!run) return; card.style.opacity = .5;
  try { await api('POST', `/api/runs/${run.id}/permission`, { requestId: card.dataset.req, allow: true, answers: { [card.dataset.q]: label } }); $('#cperms').dataset.key = ''; await chatFetch(false); }
  catch (e) { fail(e); card.style.opacity = 1; }
}
// Reply suggestions: clickable answers when the agent asks something, and a Tab-to-fill prediction.
function maybeSuggest(state, hasPerms) {
  const on = (S.state?.settings || {}).suggestions !== false;
  const lastA = [...C.items].reverse().find(i => i.kind === 'assistant');
  const idle = (state === 'idle' || state === 'waiting' || state === 'stopped') && !hasPerms;
  const key = lastA ? C.sid + ':' + lastA.at + ':' + lastA.text.length : null;
  if (!on || !idle || !key) { if (C.sug) { C.sug = null; drawSuggest(); } return; }
  if (C.sugKey === key) return;
  C.sugKey = key; C.sug = null; drawSuggest();
  api('GET', `/api/sessions/${C.sid}/suggest`).then(r => { if (C.sugKey === key) { C.sug = r; drawSuggest(); } }).catch(() => {});
}
function drawSuggest() {
  const el = $('#csug'); const ta = $('form[data-form=chat] textarea'); if (!el || !ta) return;
  const s = C.sug;
  el.innerHTML = s && s.options && s.options.length ? s.options.map(o => `<button type="button" class="sugbtn" data-act="useSug" data-text="${esc(o)}">${esc(o)}</button>`).join('') : '';
  ta.placeholder = s && s.next ? `${s.next}   ⇥ Tab` : 'Message this agent…  (Enter to send, Shift+Enter for a new line; paste or drop images)';
}
async function permAnswer(el, body) {
  const run = C.data?.run; if (!run) return; el.blur();
  el.closest('.permcard').style.opacity = .5;
  try { await api('POST', `/api/runs/${run.id}/permission`, { requestId: el.dataset.req, ...body }); $('#cperms').dataset.key = ''; await chatFetch(false); }
  catch (e) { fail(e); el.closest('.permcard').style.opacity = 1; }
}

// #/run/<id>: wait for a just-launched agent's session, then open its chat
function viewRun() {
  const id = S.route.id;
  setTimeout(async function check() {
    if (S.route.view !== 'run' || S.route.id !== id) return;
    try { const r = await api('GET', `/api/runs/${id}`); if (r.sessionId) return location.replace(`#/chat/${r.sessionId}`);
      const last = r.log.slice(-1)[0]; if (last && last.kind === 'error') { $('#runwait').innerHTML = `<b style="color:var(--err)">Couldn't start</b><div class="muted">${esc(last.text)}</div>`; return; } } catch {}
    setTimeout(check, 800);
  }, 300);
  return `<div class="empty" id="runwait" style="margin-top:80px"><b>Starting the agent…</b>Its conversation opens here as soon as it's running.</div>`;
}

// ================= HISTORY =================
let histCache = null, histAt = 0;
function viewHistory() {
  if (!histCache || Date.now() - histAt > 60000) { histAt = Date.now(); api('GET', '/api/history').then(h => { histCache = h; render(true); }).catch(fail); if (!histCache) return '<div class="muted">Loading history…</div>'; }
  const h = histCache; const pf = S.histProject;
  const sessions = h.sessions.filter(s => !pf || s.projectId === pf || (pf === '-' && !s.projectId));
  // daily activity heat map (last 20 weeks)
  const days = {}; for (const s of sessions) for (const [d, v] of Object.entries(s.days || {})) days[d] = (days[d] || 0) + v.turns + v.tools / 10;
  for (const [pid, cs] of Object.entries(h.commits)) if (!pf || pf === pid) for (const c of cs) { const d = c.at.slice(0, 10); days[d] = (days[d] || 0) + 1; }
  const end = new Date(); end.setHours(0, 0, 0, 0); const start = new Date(end); start.setDate(start.getDate() - 7 * 20 - end.getDay());
  const max = Math.max(1, ...Object.values(days)); let cells = '';
  for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) { const k = d.toISOString().slice(0, 10); const v = days[k] || 0;
    cells += `<i title="${k}: ${Math.round(v)} activity" style="${v ? `background:color-mix(in srgb, var(--accent) ${15 + 85 * Math.sqrt(v / max)}%, #1a1e28)` : ''}"></i>`; }
  // lanes: last 30 days of session spans
  const t0 = Date.now() - 30 * 86400000; const span = Date.now() - t0;
  const recent = sessions.filter(s => s.lastAt > t0).slice(0, 30);
  const totalCost = sessions.reduce((a, s) => a + (s.cost || 0), 0);
  const perProject = {}; for (const s of h.sessions) { const k = s.projectId || '-'; (perProject[k] ||= { n: 0, cost: 0, turns: 0, commits: 0 }); perProject[k].n++; perProject[k].cost += s.cost || 0; perProject[k].turns += s.turns; }
  for (const [pid, cs] of Object.entries(h.commits)) (perProject[pid] ||= { n: 0, cost: 0, turns: 0, commits: 0 }).commits = cs.length;
  return `<div class="head"><div><h1>History</h1><div class="sub">${sessions.length} sessions · $${totalCost.toFixed(2)} recorded spend</div></div><div class="grow"></div>
    <select data-act="histProject"><option value="">All projects</option>${h.projects.map(p => `<option value="${p.id}" ${pf === p.id ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}<option value="-" ${pf === '-' ? 'selected' : ''}>Not in a project</option></select></div>
  <div class="kpis">${Object.entries(perProject).map(([pid, v]) => `<div class="kpi" style="border-top:2px solid ${pid === '-' ? 'var(--faint)' : pcolor(pid)}"><div class="l">${esc(pid === '-' ? 'Not in a project' : projById(pid)?.name || pid)}</div><div class="v">${v.n}</div><div class="s">sessions · ${v.turns} prompts · ${v.commits} commits · $${v.cost.toFixed(0)}</div></div>`).join('')}</div>
  <h2>Activity, last 20 weeks</h2><div class="panel"><div class="heat">${cells}</div></div>
  <h2>Sessions, last 30 days</h2><div class="panel lanes">${recent.map(s => `<div class="lane"><span title="${esc(s.title || s.firstPrompt)}" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(s.title || clipTxt(s.firstPrompt, 40) || s.sessionId.slice(0, 8))}</span>
    <div class="bars"><span style="left:${Math.max(0, (s.firstAt - t0) / span * 100)}%;width:${Math.max(.4, (s.lastAt - Math.max(s.firstAt, t0)) / span * 100)}%;background:${s.projectId ? pcolor(s.projectId) : 'var(--faint)'}" title="${fmtDate(s.firstAt)} → ${fmtDate(s.lastAt)}"></span></div></div>`).join('') || '<span class="faint">No sessions in the last 30 days.</span>'}
    <div class="lane faint small"><span></span><div class="row" style="justify-content:space-between"><span>${fmtDay(t0)}</span><span>${fmtDay(t0 + span / 2)}</span><span>today</span></div></div></div>
  <h2>All sessions</h2><div class="panel" style="padding:4px 8px"><table class="t"><tr><th>Session</th><th>Project</th><th>When</th><th>Prompts</th><th>Context peak</th><th>Cost</th></tr>
    ${sessions.slice(0, 200).map(s => `<tr><td><a href="#/chat/${s.sessionId}" style="color:inherit"><b>${esc(s.title || 'Untitled')}</b></a><div class="faint small">${esc(clipTxt(s.firstPrompt, 110))}</div></td><td class="small">${s.projectId ? `<span class="tag c" style="--c:${pcolor(s.projectId)}">${esc(projById(s.projectId)?.name)}</span>` : `<span class="faint">${esc((s.cwd || '').split(/[\\/]/).pop())}</span>`}</td>
    <td class="small muted">${fmtDate(s.firstAt)}<br><span class="faint">→ ${ago(s.lastAt)} ago</span></td><td class="small">${s.turns}</td><td class="small">${s.compactions ? s.compactions + '× compacted' : ''}</td><td class="small">${s.cost != null ? '$' + s.cost.toFixed(2) : '—'}</td></tr>`).join('')}</table></div>`;
}
const clipTxt = (s, n) => !s ? '' : s.length > n ? s.slice(0, n - 1) + '…' : s;

// ================= SETUP =================
function viewSetup() {
  const su = S.state.setup; const bin = su.claude.bin; const q = s => `"${s}"`;
  const hookCfg = JSON.stringify({ hooks: Object.fromEntries(['PostToolUse', 'UserPromptSubmit', 'Stop'].map(e => [e, [{ hooks: [{ type: 'command', command: su.hookCommand || `"${su.node}" "${su.hookPath}"` }] }]])) }, null, 2);
  const step = (ok, title, body) => `<div class="step"><div class="st ${ok ? 'ok' : 'no'}">${ok ? '✓' : '!'}</div><div style="flex:1"><b>${title}</b><div class="muted small" style="margin-top:4px">${body}</div></div></div>`;
  return `<div class="head"><div><h1>Setup</h1><div class="sub">Three optional integrations. The dashboard works without them; each one unlocks more control.</div></div></div>
  <div class="panel setup">
  ${step(!!bin && su.claude.auth.ok !== false, 'Launch agents from the dashboard', bin ? `Using the Claude Code CLI at <span class="mono">${esc(bin)}</span>.
     ${su.claude.auth.ok === false ? `<br><b style="color:var(--warn)">It isn't logged in yet.</b> Run it once in a terminal and use <span class="mono">/login</span>:<pre>& ${esc(q(bin))}</pre>` : su.claude.auth.ok ? ' Logged in and working.' : ' Login is checked the first time you launch an agent. If it says "Not logged in", run it once in a terminal and use /login.'}`
    : `Claude Code CLI not found. Install it, or set the CLAUDE_BIN environment variable to its path before starting Dandori.`)}
  ${step(su.mcpInstalled, 'Give your Claude app sessions the board tools', `Agents launched from here get them automatically. To give your existing Claude app sessions the same tools (read the board, claim tasks, report bugs, link commits, read their inbox), register the MCP server once:
     <pre>${esc(bin ? q(bin) : 'claude')} mcp add --scope user dandori${esc(Object.entries(su.nodeEnv || {}).map(([k, v]) => ` -e ${k}=${v}`).join(''))} -- ${esc(q(su.node))} ${esc(q(su.mcpPath))}</pre>New sessions pick it up; running ones need a restart.`)}
  ${step(su.hookInstalled, 'Message running Claude app sessions', `Lets messages you send from the dashboard reach a Claude app session mid-task (after its next tool call, or when it tries to finish). Add this to <span class="mono">~/.claude/settings.json</span> (merge with any hooks you already have):
     <pre>${esc(hookCfg)}</pre>Without it, messages wait in the agent's inbox until it checks with the dandori inbox tool. Sessions that are idle only see messages once they next run.`)}
  </div>
  <h2>Agent host</h2><div class="panel row"><div style="flex:1"><b>${su.claude.host && su.claude.host.up ? '✓ Running' : '! Not running'}</b>${su.claude.host && su.claude.host.pid ? ` <span class="faint small">pid ${su.claude.host.pid} · v${su.claude.host.version}</span>` : ''}
    <div class="muted small">Dashboard-launched agents run in this separate background process, so restarting the dashboard doesn't interrupt them. It starts automatically.${su.claude.host && su.claude.host.version && su.claude.host.version < su.claude.host.latest ? ' <b style="color:var(--warn)">An update is ready: restart the host when no agents are running.</b>' : ''}</div></div>
    ${su.claude.host && su.claude.host.version < su.claude.host.latest ? '<button class="btn" data-act="restartHost">Restart host</button>' : ''}</div>
  <h2>About</h2><div class="panel muted small">Board data lives in <span class="mono">${esc(su.dataDir)}</span>. Everything stays on this machine; the server only accepts requests from localhost.</div>`;
}

// ---------- effort & ultracode ----------
const EFFORT_LABEL = { '': 'Default effort', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Max' };
const effortOpts = v => Object.entries(EFFORT_LABEL).map(([k, l]) => `<option value="${k}" ${(v || '') === k ? 'selected' : ''}>${l}</option>`).join('');
const ULTRA_HINT = 'Ultracode: on big tasks, Claude plans and runs multi-agent workflows by itself. Much more thorough, and uses much more of your plan. Needs a model that supports it (e.g. Opus).';
const agentDefaults = () => (S.state && S.state.app && S.state.app.agentDefaults) || { effort: '', ultracode: false };

// ================= ASSISTANT =================
let asList = null, asAt = 0;
function viewAssistant() {
  const target = asTarget();
  if (target) {
    if (S.route.sid && S.route.sid !== S.state.assistantCurrent) { S.state.assistantCurrent = S.route.sid; api('POST', '/api/assistant/current', { sessionId: S.route.sid }).catch(() => {}); }
    if (Date.now() - asAt > 8000) { asAt = Date.now(); api('GET', '/api/assistant').then(r => { asList = r.conversations; }).catch(() => {}); }
    return viewChat().replace('class="chat"', 'class="chat aschat"');
  }
  if (Date.now() - asAt > 4000) { asAt = Date.now(); api('GET', '/api/assistant').then(r => { asList = r.conversations; render(); }).catch(() => {}); }
  const draft = $('#asText') ? $('#asText').value : '';
  const st = { working: 'var(--busy)', waiting: 'var(--info)', idle: 'var(--idle)', asleep: '#a77bdb', stopped: 'var(--faint)' };
  const conv = asList || [];
  return `<div class="assist">
    <div class="ahead"><div class="aicon">✦</div><h1>Assistant</h1><div class="sub">A regular Claude chat that can see all of Dandori: every project, agent, task, bug and your usage. Ask about your work or anything else.</div></div>
    <form class="acompose" data-form="assistant">
      <textarea id="asText" name="text" rows="3" placeholder="Ask anything… e.g. “What are my agents doing right now?” or “Which project is closest to done?”">${esc(draft)}</textarea>
      <div class="arow"><select name="model" title="Model"><option value="">Default model</option><option value="opus">Opus</option><option value="sonnet">Sonnet</option><option value="haiku">Haiku</option></select><select name="effort" title="Reasoning effort">${effortOpts(agentDefaults().effort)}</select><label class="chk small" title="${esc(ULTRA_HINT)}"><input type="checkbox" name="ultracode" ${agentDefaults().ultracode ? 'checked' : ''}> Ultracode</label><span class="faint small">Enter to send · Shift+Enter for a new line</span><button class="btn pri">Ask</button></div>
    </form>
    <div class="achips">${['Summarize what all my agents are doing', 'What needs my attention today?', 'Which project is closest to done, and what\'s left?', 'How much Claude usage do I have left this week?'].map(q => `<button type="button" class="chip" data-act="asAsk" data-q="${esc(q)}">${esc(q)}</button>`).join('')}</div>
    ${conv.length ? `<h2>Earlier conversations</h2><div class="alist">${conv.map(c => `<div class="aconv" data-href="#/assistant/${c.sessionId}"><i style="background:${st[c.state] || 'var(--faint)'}"></i><span class="t">${esc(c.title)}</span><span class="faint small">${c.state === 'stopped' ? '' : c.state + ' · '}${ago(c.lastActivity)}</span><button type="button" class="btn sm ghost" data-act="asForget" data-sid="${c.sessionId}" title="Remove from this list (the conversation stays in History)">✕</button></div>`).join('')}</div>` : ''}
  </div>`;
}

// ================= SETTINGS =================
const IS_APP = /Electron/.test(navigator.userAgent);
const resetIn = t => {
  if (!t) return ''; const s = Math.max(0, (t - Date.now()) / 1000);
  if (s < 3600) return `resets in ${Math.max(1, Math.round(s / 60))}m`;
  if (s < 86400) return `resets in ${Math.floor(s / 3600)}h ${Math.floor(s % 3600 / 60)}m`;
  return 'resets ' + new Date(t).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' });
};
// The sidebar shows the 5-hour window and the all-models week; model-specific weekly caps are on the Settings page.
const mainLimits = u => (u?.limits || []).filter(l => l.group === 'session' || l.key === 'weekly_all');
function renderUsageNav() {
  const el = $('#usage'); const st = S.state; const u = st.usage;
  if (!st.app?.usage.show || !u) { el.hidden = true; return; }
  const ls = mainLimits(u);
  const html = ls.length ? ls.map(l => `<div class="ur ${l.level}"><div class="top"><span>${esc(l.label)}</span><b>${Math.round(l.percent)}%</b></div><div class="bar"><span style="width:${Math.min(100, l.percent)}%"></span></div><div class="rs">${resetIn(l.resetsAt)}</div></div>`).join('')
    : `<div class="err">Usage: ${esc(u.error || 'not available')}</div>`;
  if (el.innerHTML !== html) el.innerHTML = html;
  el.hidden = false;
}
const sw = (key, on, extra = '') => `<label class="switch"><input type="checkbox" data-set="${key}" ${on ? 'checked' : ''} ${extra}><i></i></label>`;
const srow = (title, desc, control, cls = '') => `<div class="srow ${cls}"><div class="lbl"><b>${title}</b>${desc ? `<div class="muted small">${desc}</div>` : ''}</div>${control}</div>`;
function viewSettings() {
  const a = S.state.app; const n = a.notify; const u = S.state.usage;
  const appOnly = IS_APP ? '' : 'off';
  const nOff = !n.enabled || !IS_APP ? 'off' : '';
  return `<div class="head"><div><h1>Settings</h1><div class="sub">How Dandori runs, what it tells you about, and your Claude plan usage.</div></div></div>
  <div class="settings">
  ${IS_APP ? '' : `<div class="note">You're viewing Dandori in a browser. Tray, startup and desktop notification options take effect in the Dandori desktop app (<span class="mono">Start Dandori App.cmd</span>); you can still change them here.</div>`}
  <h2>Desktop app</h2><div class="panel">
    ${srow('Keep running in the tray when closed', 'Closing the window hides Dandori to the system tray, so notifications keep arriving. Quit from the tray icon. When off, closing the window quits. Agents keep running either way.', sw('closeToTray', a.closeToTray), appOnly)}
    ${srow('Launch when Windows starts', 'Opens Dandori when you sign in to Windows.', sw('launchAtStartup', a.launchAtStartup), appOnly)}
    ${srow('Start in the tray', 'When launched at startup, start in the tray without opening a window.', sw('startHidden', a.startHidden), 'sub ' + (IS_APP && a.launchAtStartup ? '' : 'off'))}
  </div>
  <h2>Phone &amp; remote access</h2>${remotePanel()}
  <h2>Notifications</h2><div class="panel">
    ${srow('Desktop notifications', 'Windows notifications from Dandori. Clicking one opens the agent or item it is about.', sw('notify.enabled', n.enabled), appOnly)}
    ${srow('An agent needs you', 'Permission prompts, questions, and agents waiting on your answer.', sw('notify.needsYou', n.needsYou), 'sub ' + nOff)}
    ${srow('An agent finishes', 'An agent finished working and is idle.', sw('notify.finished', n.finished), 'sub ' + nOff)}
    ${srow('Problems', 'Merge conflicts, stuck agents, and new critical bugs.', sw('notify.problems', n.problems), 'sub ' + nOff)}
    ${srow('Usage warnings', `When the 5-hour or weekly usage passes ${u?.meter?.warning ?? 75}% and ${u?.meter?.critical ?? 90}%.`, sw('notify.usage', n.usage), 'sub ' + nOff)}
    ${srow('Only when Dandori is in the background', "Skip notifications while you're looking at the Dandori window. The taskbar button still flashes.", sw('notify.onlyWhenAway', n.onlyWhenAway), 'sub ' + nOff)}
    ${srow('Play a sound', '', sw('notify.sound', n.sound), 'sub ' + nOff)}
  </div>
  <h2>Claude usage</h2><div class="panel">
    ${srow('Show usage in the sidebar', 'Your 5-hour and weekly plan usage, read from the Claude account Claude Code is logged in with.', sw('usage.show', a.usage.show))}
    ${srow('Refresh every', '', `<select data-set="usage.refreshMin" data-num="1" ${a.usage.show ? '' : 'disabled'}>${[1, 2, 5, 10, 15, 30].map(m => `<option value="${m}" ${a.usage.refreshMin === m ? 'selected' : ''}>${m} min</option>`).join('')}</select>`, 'sub ' + (a.usage.show ? '' : 'off'))}
    ${a.usage.show ? `<div class="ubig">${u && u.limits.length ? u.limits.map(l => `<div class="ur ${l.level}"><div class="top"><span class="muted">${esc(l.label)}</span><b>${Math.round(l.percent)}%</b></div><div class="bar"><span style="width:${Math.min(100, l.percent)}%"></span></div><div class="faint small">${l.resetsAt ? resetIn(l.resetsAt) + ' · ' + fmtDate(l.resetsAt) : ''}</div></div>`).join('') : `<div class="muted small">${esc(u?.error || 'Loading…')}</div>`}</div>
      <div class="srow"><div class="lbl faint small">${u ? `Updated ${ago(u.at)} ago${u.plan ? ' · ' + esc(u.plan) + ' plan' : ''}${u.stale ? ' · last refresh failed: ' + esc(u.stale) : ''}` : ''}</div><button class="btn sm" data-act="refreshUsage">Refresh now</button></div>` : ''}
  </div>
  <h2>New agents</h2><div class="panel">
    ${srow('Default effort', 'Reasoning effort that new agents and Assistant chats start with. Higher effort is more thorough and uses more of your plan. You can change it per agent from its chat page.', `<select data-set="agentDefaults.effort">${effortOpts(a.agentDefaults.effort)}</select>`)}
    ${srow('Ultracode by default', esc(ULTRA_HINT), sw('agentDefaults.ultracode', a.agentDefaults.ultracode))}
  </div>
  <h2>Chat</h2><div class="panel">
    ${srow('Reply suggestions', 'Clickable answers when an agent asks you something, and a Tab-to-fill prediction in the message box. Made by a quick Haiku call each time an agent finishes a turn (about $0.001 each).', sw('suggestions', S.state.settings?.suggestions !== false))}
  </div></div>`;
}
// ---------- phone & remote access (managed only from the PC) ----------
let rs = null, rsAt = 0, rsBusy = false;
function loadRemote(force) {
  if (S.state.client?.remote || rsBusy || (!force && Date.now() - rsAt < 6000)) return;
  rsBusy = true; rsAt = Date.now();
  api('GET', '/api/remote/status').then(r => { rs = r; render(true); }).catch(e => { rs = { error: e.message }; }).finally(() => { rsBusy = false; });
}
function remotePanel() {
  if (S.state.client?.remote) return `<div class="panel"><div class="srow"><div class="lbl"><b>Connected remotely${S.state.client.device ? ' from ' + esc(S.state.client.device) : ''}</b><div class="muted small">Remote access and paired devices can only be changed on the PC itself.</div></div></div></div>`;
  loadRemote();
  if (!rs) return '<div class="panel"><div class="srow muted small">Checking Tailscale…</div></div>';
  if (rs.error) return `<div class="panel"><div class="srow muted small">${esc(rs.error)}</div></div>`;
  const t = rs.tailscale || {};
  const step = !t.installed ? `<div class="note"><b>1. Install Tailscale</b> on this PC and on your phone, and sign in to the same account on both. It's free for personal use and creates a private network between your own devices; Dandori is never put on the open internet. <a href="https://tailscale.com/download" target="_blank" rel="noopener">tailscale.com/download</a><br><button class="btn sm" data-act="remoteRefresh" style="margin-top:8px">I've installed it</button></div>`
    : !t.running ? `<div class="note">Tailscale is installed but not running. Open the Tailscale app on this PC. <button class="btn sm" data-act="remoteRefresh">Check again</button>${t.error ? `<div class="faint small">${esc(t.error)}</div>` : ''}</div>`
    : !t.loggedIn ? `<div class="note">Tailscale isn't signed in on this PC. Open the Tailscale app and sign in${t.authUrl ? `, or <a href="${esc(t.authUrl)}" target="_blank" rel="noopener">sign in here</a>` : ''}. <button class="btn sm" data-act="remoteRefresh">Check again</button></div>` : '';
  const phones = (t.peers || []).filter(p => /ios|android/i.test(p.os || ''));
  return `<div class="panel">
    ${step}
    ${t.loggedIn ? srow('Allow access from my phone', `Publishes Dandori at <span class="mono">${esc(t.url || '')}</span> to your Tailscale devices only. Each phone also has to be paired below.${phones.length ? ` Phones on your Tailscale: ${phones.map(p => `${esc(p.name)} (${p.online ? 'online' : 'offline'})`).join(', ')}.` : ' No phone on your Tailscale yet: install Tailscale on it and sign in with the same account.'}`,
      `<label class="switch"><input type="checkbox" data-act-change="remoteToggle" ${rs.enabled ? 'checked' : ''}><i></i></label>`) : ''}
    ${rs.serveNote ? `<div class="note">${rs.serveNote}</div>` : ''}
    ${t.loggedIn && rs.enabled && !t.serving ? `<div class="note">Tailscale isn't publishing Dandori yet. <button class="btn sm" data-act="remoteServe">Try again</button></div>` : ''}
    ${rs.enabled && t.serving ? srow('Pair a phone', 'Shows a QR code. Scan it with the phone (with Tailscale on), tap Pair, then use Share → Add to Home Screen to get the app icon. The code works once and expires in 10 minutes.', '<button class="btn pri" data-act="remotePair">Pair a phone</button>') : ''}
    ${rs.devices.length ? `<div class="srow"><div class="lbl"><b>Paired devices</b>${rs.devices.map(d => `<div class="devrow"><span>${esc(d.name)}</span><span class="faint small">paired ${fmtDay(d.createdAt)} · last used ${ago(d.lastSeen)} ago</span><button class="btn sm ghost danger" data-act="remoteRevoke" data-id="${d.id}">Revoke</button></div>`).join('')}</div></div>` : ''}
  </div>`;
}
async function saveSetting(key, value) {
  const [a, b] = key.split('.'); const patch = b ? { [a]: { [b]: value } } : { [a]: value };
  try {
    S.state.app = await api('POST', '/api/app-settings', patch);
    if (a === 'suggestions') S.state.settings = { ...S.state.settings, suggestions: value };
    toast('Saved'); render(true);
  } catch (e) { fail(e); render(true); }
}

// ================= MODALS =================
function modal(html, wide) { const m = $('#modal'); m.innerHTML = `<div class="box ${wide ? 'wide' : ''}">${html}</div>`; m.hidden = false; const f = m.querySelector('input,textarea,select'); f && f.focus(); }
function closeModal() { $('#modal').hidden = true; $('#modal').innerHTML = ''; S.openItem = null; }
$('#modal').addEventListener('mousedown', e => { if (e.target.id === 'modal') closeModal(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape') { if (!$('#modal').hidden) closeModal(); else if (!$('#drawer').hidden) closeDrawer(); } });
function confirmBox(title, text, okLabel = 'Confirm', danger) {
  return new Promise(res => {
    modal(`<h3>${esc(title)}</h3><p class="muted">${text}</p><div class="form"><div class="acts"><button class="btn" id="cNo">Cancel</button><button class="btn ${danger ? 'danger' : 'pri'}" id="cYes">${esc(okLabel)}</button></div></div>`);
    $('#cNo').onclick = () => { closeModal(); res(false); }; $('#cYes').onclick = () => { closeModal(); res(true); };
  });
}
const formData = f => Object.fromEntries(new FormData(f).entries());
const curProject = () => S.route.view === 'project' ? S.route.id : null;
const pipePid = () => { const ps = S.state?.projects || []; return ps.some(p => p.id === S.pipeProject) ? S.pipeProject : ps[0]?.id; };
const activePid = () => curProject() || (S.route.view === 'pipeline' ? pipePid() : null);

function projectModal(root) {
  const name = root ? root.split(/[\\/]/).filter(Boolean).pop() : '';
  modal(`<h3>Add project</h3><form class="form" data-form="addProject">
    <label>Name<input name="name" value="${esc(name)}" required></label>
    <label>Repository folder <span class="hint">the git repo root; worktrees under it are found automatically</span><input name="root" value="${esc(root || '')}" placeholder="D:\\My Project"></label>
    <label>Test command <span class="hint">optional</span><input name="testCommand" placeholder="cargo test"></label>
    <div class="acts"><button type="button" class="btn" data-act="closeModal">Cancel</button><button class="btn pri">Add project</button></div></form>`);
}

function itemModal(kind, item, extra = {}) {
  const pid = curProject(); const d = S.proj[pid]; const b = d.board; const isNew = !item; item = item || { ...extra };
  const opts = (list, sel, labelFn, blank = '— none —') => `<option value="">${blank}</option>` + list.map(x => `<option value="${x.id}" ${sel === x.id ? 'selected' : ''}>${x.id} · ${esc(labelFn(x))}</option>`).join('');
  let f = '';
  if (kind === 'directive') f = `<label>Title<input name="title" value="${esc(item.title)}" required></label>
    <label>Parent <span class="hint">blank = master directive</span><select name="parentId">${opts(b.directives.filter(x => !x.parentId && x.id !== item.id), item.parentId, x => x.title)}</select></label>
    <label>Text<textarea name="body" style="min-height:160px">${esc(item.body)}</textarea></label>
    <label>Status<select name="status">${['active', 'paused', 'done'].map(s => `<option ${item.status === s ? 'selected' : ''}>${s}</option>`).join('')}</select></label>`;
  if (kind === 'system') {
    const m = d.metrics.systems[item.id];
    f = `<label>Name<input name="name" value="${esc(item.name)}" required></label>
    <label>Description<textarea name="description">${esc(item.description)}</textarea></label>
    <label>Serves directive<select name="directiveId">${opts(b.directives, item.directiveId, x => x.title)}</select></label>
    <label>Depends on <span class="hint">systems this one needs</span><select name="dependsOn" multiple size="${Math.min(8, Math.max(3, b.systems.length))}">${b.systems.filter(s => s.id !== item.id).map(s => `<option value="${s.id}" ${(item.dependsOn || []).includes(s.id) ? 'selected' : ''}>${s.id} · ${esc(s.name)}</option>`).join('')}</select></label>
    ${m ? `<div class="panel col small">${stageBar(m.counts)}<span class="muted">${pct(m.completion)} complete · ${hrs(m.remaining)} left · ${m.taskCount} tasks</span></div>` : ''}`;
  }
  if (kind === 'task') {
    const commits = !isNew ? (d.commitsByTask[item.id] || []) : [];
    f = `<label>Title<input name="title" value="${esc(item.title)}" required></label>
    <label>What done looks like<textarea name="description">${esc(item.description)}</textarea></label>
    <div class="two"><label>System<select name="systemId">${opts(b.systems, item.systemId, x => x.name)}</select></label>
    <label>Stage<select name="stage">${STAGES.map(s => `<option value="${s}" ${(item.stage || 'todo') === s ? 'selected' : ''}>${STAGE_LABEL[s]}</option>`).join('')}</select></label></div>
    <div class="two"><label>Estimate (hours)<input name="estimate" type="number" min="0" step="0.5" value="${item.estimate ?? 2}"></label>
    <label>Assigned agent<select name="assignee"><option value="">— none —</option>${S.state.agents.filter(a => a.projectId === pid || a.sessionId === item.assignee).map(a => `<option value="${a.sessionId}" ${item.assignee === a.sessionId ? 'selected' : ''}>${esc(a.name)}</option>`).join('')}${item.assignee && !S.state.agents.some(a => a.sessionId === item.assignee) ? `<option value="${esc(item.assignee)}" selected>${esc(item.assignee.slice(0, 8))} (not running)</option>` : ''}</select></label></div>
    <label>Linked commits <span class="hint">hashes; commits with "${item.id || 'T#'}" in the message link automatically</span><input name="commits" value="${esc((item.commits || []).join(' '))}"></label>
    ${commits.length ? `<div class="mono small muted">${commits.map(c => `${esc(c.short)} ${esc(c.subject)}`).join('<br>')}</div>` : ''}
    ${item.notes ? `<label>Notes<pre class="brief">${esc(item.notes)}</pre></label>` : ''}
    ${item.history ? `<div class="small faint">${item.history.map(h => `${STAGE_LABEL[h.stage]} · ${esc(h.by)} · ${fmtDate(h.at)}`).join('<br>')}</div>` : ''}`;
  }
  if (kind === 'issue') f = `<div class="two"><label>Kind<select name="kind"><option value="bug" ${item.kind !== 'debt' ? 'selected' : ''}>Bug</option><option value="debt" ${item.kind === 'debt' ? 'selected' : ''}>Technical debt</option></select></label>
    <label>Severity<select name="severity">${['low', 'medium', 'high', 'critical'].map(s => `<option ${(item.severity || 'medium') === s ? 'selected' : ''}>${s}</option>`).join('')}</select></label></div>
    <label>Title<input name="title" value="${esc(item.title)}" required></label>
    <label>Details<textarea name="body">${esc(item.body)}</textarea></label>
    <div class="two"><label>System<select name="systemId">${opts(b.systems, item.systemId, x => x.name)}</select></label>
    <label>Status<select name="status">${['open', 'fixed', 'wontfix'].map(s => `<option ${(item.status || 'open') === s ? 'selected' : ''}>${s}</option>`).join('')}</select></label></div>
    ${item.notes ? `<pre class="brief">${esc(item.notes)}</pre>` : ''}`;
  const title = { directive: 'Directive', system: 'System', task: 'Task', issue: item.kind === 'debt' ? 'Technical debt' : 'Bug / debt' }[kind];
  modal(`<h3>${isNew ? 'New ' + title.toLowerCase() : `<span class="id">${item.id}</span> ${title}`}</h3>
    <form class="form" data-form="item" data-kind="${kind}" data-id="${item.id || ''}">${f}
    ${!isNew && item.parentId !== undefined ? '' : ''}${extra.parentId ? `<input type="hidden" name="parentId" value="${extra.parentId}">` : ''}
    <div class="acts">${!isNew ? `<button type="button" class="btn danger left" data-act="deleteItem" data-id="${item.id}">Delete</button>` : ''}
      ${kind === 'task' && !isNew ? `<button type="button" class="btn" data-act="dispatch" data-task="${item.id}">▶ Dispatch agent</button>` : ''}
      <button type="button" class="btn" data-act="closeModal">Cancel</button><button class="btn pri">${isNew ? 'Create' : 'Save'}</button></div></form>`, kind === 'task' || kind === 'directive');
  // remember what's open so it can follow changes agents make while you look at it
  S.openItem = isNew ? null : { pid, kind, id: item.id, sig: itemSig(item), dirty: false };
}
const itemSig = it => JSON.stringify(it);
const BOARD_COLLS = { directive: 'directives', system: 'systems', task: 'tasks', issue: 'issues' };
// Called whenever a project's data is reloaded: highlight cards that changed and keep an open item window current.
function trackBoardChanges(pid, prev, next) {
  if (next && next.board) next._at = Date.now();
  if (!prev || !prev.board || !next || !next.board) return;
  const now = Date.now(); S.flashes = S.flashes || {}; next._at = now;
  // only compare against a recent snapshot, so returning to a project after a while doesn't light up every card
  if (now - (prev._at || 0) < 15000) {
    const old = new Map(prev.board.tasks.map(t => [t.id, itemSig(t)]));
    for (const t of next.board.tasks) if (old.get(t.id) !== itemSig(t)) S.flashes[t.id] = now + 3200;
  }
  const o = S.openItem; const m = $('#modal');
  if (!o || o.pid !== pid || m.hidden) return;
  const it = next.board[BOARD_COLLS[o.kind]].find(x => x.id === o.id);
  if (!it) { showItemBanner('This item was deleted.', false); return; }
  const sig = itemSig(it); if (sig === o.sig) return;
  if (o.dirty) { o.pending = it; showItemBanner(`${o.id} was just changed${it.assignee ? ' by its agent' : ''}. Reload to see it (your unsaved edits here would be lost).`, true); return; }
  const box = $('#modal .box'); const y = box ? box.scrollTop : 0; const focused = document.activeElement && document.activeElement.name;
  itemModal(o.kind, it);
  const nb = $('#modal .box'); if (nb) { nb.scrollTop = y; nb.classList.add('updated'); setTimeout(() => nb.classList.remove('updated'), 1600); }
  // put focus back where it was (or nowhere), not on the window's first field
  const back = focused && $(`#modal [name="${focused}"]`);
  if (back) back.focus({ preventScroll: true }); else if (document.activeElement && document.activeElement.closest('#modal')) document.activeElement.blur();
}
function showItemBanner(text, reload) {
  const box = $('#modal .box'); if (!box) return;
  let b = box.querySelector('.ibanner'); if (!b) { b = document.createElement('div'); b.className = 'ibanner'; box.prepend(b); }
  b.innerHTML = `<span>${esc(text)}</span>${reload ? '<button type="button" class="btn sm" data-act="reloadItem">Reload</button>' : ''}`;
}

async function launchModal(opts = {}) {
  const st = S.state; const pid = opts.projectId || curProject() || st.projects[0]?.id || '';
  if (pid && !S.proj[pid]) await loadProject(pid);
  const d = S.proj[pid]; const wts = d?.git?.worktrees || [];
  const tasks = d ? d.board.tasks.filter(t => t.stage === 'todo' || t.stage === 'in_progress' || t.id === opts.taskId) : [];
  const auth = st.setup.claude.auth.ok === false ? `<div class="fresh" style="color:var(--warn)"><span>The Claude CLI isn't logged in yet, so launches will fail. See <a href="#/setup" data-act="closeModal">Setup</a>.</span></div>` : '';
  modal(`<h3>${opts.handoffFrom ? 'Fresh session from handoff' : 'New agent'}</h3>${auth}
  <form class="form" data-form="launch">
    ${opts.handoffFrom ? `<input type="hidden" name="handoffFrom" value="${esc(opts.handoffFrom)}"><label>Handoff brief <span class="hint">the new session starts from this instead of the old one's full history</span><pre class="brief">${esc(opts.brief || '')}</pre></label>
      <div class="hint small faint">The old session is shut down as soon as this one is running. Its conversation stays on disk.</div>` : ''}
    <div class="two"><label>Project<select name="projectId" data-act="launchProject">${st.projects.map(p => `<option value="${p.id}" ${p.id === pid ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}<option value="" ${!pid ? 'selected' : ''}>— none (pick a folder) —</option></select></label>
    <label>Name<input name="name" value="${esc(opts.name || '')}" placeholder="e.g. Pathfinding" required></label></div>
    <label>Where it works <span class="hint">a new worktree keeps it from colliding with other agents</span>
      <select name="where">${pid && d?.git && !d.git.error ? `<option value="new" ${opts.worktree === 'new' || (!opts.cwd && !opts.handoffFrom) ? 'selected' : ''}>New worktree + branch off ${esc(d.git.base)}</option>` : ''}
      ${wts.map(w => `<option value="${esc(w.path)}" ${opts.cwd && opts.cwd.toLowerCase() === w.path.toLowerCase() ? 'selected' : ''}>${esc(w.branch || w.path)} — ${esc(w.path)}</option>`).join('')}
      ${opts.cwd && !wts.some(w => w.path.toLowerCase() === opts.cwd.toLowerCase()) ? `<option value="${esc(opts.cwd)}" selected>${esc(opts.cwd)}</option>` : ''}
      ${d?.meta?.root && !wts.length ? `<option value="${esc(d.meta.root)}">${esc(d.meta.root)}</option>` : ''}<option value="custom">Another folder…</option></select></label>
    <label data-custom hidden>Folder<input name="cwd" placeholder="D:\\Some folder"></label>
    ${!opts.handoffFrom ? `<label>Task from the board <span class="hint">its brief (system, directive, dependencies, open bugs) becomes the prompt</span><select name="taskId" data-act="launchTask"><option value="">— none —</option>${tasks.map(t => `<option value="${t.id}" ${opts.taskId === t.id ? 'selected' : ''}>${t.id} · ${esc(t.title)}</option>`).join('')}</select></label>
    <pre class="brief" data-brief ${opts.brief ? '' : 'hidden'}>${esc(opts.brief || '')}</pre>` : ''}
    <label>Extra folders it can access <span class="hint">optional, one per line — e.g. a second repo or a game install</span><textarea name="addDirs" style="min-height:44px" placeholder="D:\\Other project">${esc((opts.addDirs || []).join('\n'))}</textarea></label>
    <label>${opts.handoffFrom ? 'Extra instructions' : 'Instructions'}<textarea name="prompt" placeholder="${opts.handoffFrom || opts.taskId ? 'Optional' : 'What should it do?'}"></textarea></label>
    <div class="two"><label>Model<select name="model"><option value="">Default</option><option value="opus">Opus</option><option value="sonnet">Sonnet</option><option value="haiku">Haiku</option><option value="fable">Fable</option></select></label>
    <label>Permissions<select name="permissionMode"><option value="auto">Auto (approves safe actions, like the Claude app)</option><option value="acceptEdits">Edit files; asks you for other actions</option><option value="plan">Plan only (no board tools, no edits)</option><option value="bypassPermissions">Bypass all checks (risky)</option></select></label></div>
    <div class="two"><label>Effort<select name="effort">${effortOpts(agentDefaults().effort)}</select></label>
    <label class="chk" style="align-self:end;padding-bottom:8px" title="${esc(ULTRA_HINT)}"><input type="checkbox" name="ultracode" ${agentDefaults().ultracode ? 'checked' : ''}> Ultracode <span class="hint">multi-agent workflows on big tasks; uses much more usage</span></label></div>
    <label class="chk"><input type="checkbox" name="readOnly"> Read-only: can read the repo and use the board tools, but can't change files</label>
    <div class="acts"><button type="button" class="btn" data-act="closeModal">Cancel</button><button class="btn pri">Launch</button></div></form>`, true);
  $('#modal select[name=permissionMode]').value = ['auto', 'acceptEdits', 'plan', 'bypassPermissions'].includes(opts.permissionMode) ? opts.permissionMode : 'auto';
}

function messageModal(sid) {
  const a = S.state.agents.find(x => x.sessionId === sid); if (!a) return toast('Agent is gone', true);
  const hook = S.state.setup.hookInstalled;
  const how = a.managed ? 'It gets this right away.' : hook ? (a.state === 'working' ? 'It sees this after its next step.' : 'It sees this the next time it works (an idle session only wakes up when you prompt it in the Claude app).') : `This waits in its inbox until it checks with the dandori inbox tool. Install the message hook in <a href="#/setup" data-act="closeModal">Setup</a> to deliver it mid-task.`;
  modal(`<h3>Message ${esc(a.name)}</h3><form class="form" data-form="message" data-sid="${sid}"><label>Message<textarea name="text" required placeholder="e.g. Stop after this step and commit what you have."></textarea></label>
    <div class="hint small faint">${how}</div>${a.inbox ? `<div class="small" style="color:var(--info)">${a.inbox} earlier message${a.inbox > 1 ? 's' : ''} still waiting. <button type="button" class="btn sm ghost" data-act="clearInbox" data-sid="${sid}">Clear</button></div>` : ''}
    <div class="acts"><button type="button" class="btn" data-act="closeModal">Cancel</button><button class="btn pri">Send</button></div></form>`);
}
function moveModal(sid) {
  const a = S.state.agents.find(x => x.sessionId === sid); if (!a) return;
  modal(`<h3>Assign ${esc(a.name)} to a project</h3><form class="form" data-form="move" data-sid="${sid}">
    <label>Project<select name="projectId"><option value="">— automatic (by folder) —</option>${S.state.projects.map(p => `<option value="${p.id}" ${a.projectId === p.id ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></label>
    <label>Tell the agent <span class="hint">optional — e.g. to switch focus. An agent's folder is fixed; for work in another repo, start a fresh session there instead.</span><textarea name="note"></textarea></label>
    <div class="acts"><button type="button" class="btn" data-act="handoff" data-sid="${sid}">Fresh session elsewhere…</button><button type="button" class="btn" data-act="closeModal">Cancel</button><button class="btn pri">Save</button></div></form>`);
}
function importModal() {
  const pid = curProject(); if (!pid) return;
  modal(`<h3>Import directives from docs</h3><p class="muted small">The file's title becomes a master directive and each <span class="mono">##</span> section becomes a subdirective.</p><div class="col" id="docList"><span class="muted">Looking for markdown files…</span></div>`, true);
  api('GET', `/api/projects/${pid}/docs`).then(docs => {
    $('#docList').innerHTML = docs.length ? docs.slice(0, 60).map(d => `<div class="row"><span class="mono" style="flex:1">${esc(d.rel)}</span>${d.directive ? '<span class="tag c" style="--c:var(--accent)">likely</span>' : ''}<span class="faint small">${Math.round(d.size / 1024)} KB</span><button class="btn sm" data-act="doImport" data-file="${esc(d.path)}">Import</button></div>`).join('') : '<span class="muted">No markdown files found in the project folder.</span>';
  }).catch(fail);
}

// ---------------- drawer (managed agent conversation) ----------------
let drawerRun = null, drawerTimer = null;
async function openDrawer(id) {
  drawerRun = id; $('#drawer').hidden = false;
  $('#drawer').innerHTML = `<div class="dh"><span class="t">Agent</span><select id="dperm" title="Permissions — changing them restarts the agent; the conversation is kept"><option value="auto">Auto (approves safe actions, like the Claude app)</option><option value="acceptEdits">Edit files; asks you for other actions</option><option value="plan">Plan only (no board tools, no edits)</option><option value="bypassPermissions">Bypass all checks (risky)</option></select>
    <label class="chk small" title="Can't change files"><input type="checkbox" id="dro"> read-only</label><button class="btn sm" data-act="interrupt">Interrupt</button><button class="btn sm danger" data-act="stopRun">Stop</button><button class="btn sm ghost" data-act="closeDrawer">✕</button></div>
    <div class="log" id="dlog"></div><form class="send" data-form="runMsg"><textarea name="text" placeholder="Reply… (Ctrl+Enter to send)"></textarea><button class="btn pri">Send</button></form>`;
  clearInterval(drawerTimer); await refreshDrawer(); drawerTimer = setInterval(refreshDrawer, 1500);
}
async function refreshDrawer() {
  if (!drawerRun) return;
  try {
    const r = await api('GET', `/api/runs/${drawerRun}`);
    if (!$('#dperm').matches(':focus')) { $('#dperm').value = r.permissionMode; $('#dro').checked = !!r.readOnly; }
    $('#drawer .t').innerHTML = `${esc(r.name)} <span class="faint small" style="font-weight:400">${r.alive ? (r.busy ? 'working' : 'idle') : 'ended'} · ${esc(r.cwd)}</span>`;
    const log = $('#dlog'); const atBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 40;
    log.innerHTML = r.log.map(l => `<div class="l ${l.kind}">${esc(l.kind === 'tool' ? '› ' + l.text : l.text)}</div>`).join('');
    if (atBottom) log.scrollTop = log.scrollHeight;
  } catch (e) { clearInterval(drawerTimer); }
}
function closeDrawer() { drawerRun = null; clearInterval(drawerTimer); $('#drawer').hidden = true; }

// ---------------- actions ----------------
const ACT = {
  async addProject(el) { projectModal(el.dataset.root); },
  closeModal, closeDrawer,
  launch(el) { launchModal({ projectId: el.dataset.project, worktree: el.dataset.worktree }).catch(fail); },
  message(el) { messageModal(el.dataset.sid); },
  move(el) { moveModal(el.dataset.sid); },
  runlog(el) { openDrawer(el.dataset.run); },
  permAllow(el) { permAnswer(el, { allow: true }); },
  async restartHost() { try { await api('POST', '/api/host/restart'); toast('Agent host restarted'); poll(); } catch (e) { fail(e); } },
  async forgetRun(el, e) {
    e.stopPropagation();
    if (!await confirmBox(`Forget ${el.dataset.name}?`, 'Removes this stopped agent from the dashboard. Its conversation stays on disk, but you will no longer be able to resume it from here.', 'Forget', true)) return;
    try { await api('DELETE', `/api/runs/${el.dataset.run}`); toast('Removed'); poll(); } catch (err) { fail(err); }
  },
  async permSwitchAuto() { await switchToAuto(C.data?.run?.id); chatFetch(false); },
  async attnPerm(el) {
    const { run, req, kind } = el.dataset; el.closest('.it').style.opacity = .5;
    try {
      if (kind === 'auto') await switchToAuto(run);
      else await api('POST', `/api/runs/${run}/permission`, { requestId: req, allow: kind !== 'deny', always: kind === 'always' });
      toast(kind === 'deny' ? 'Denied' : kind === 'auto' ? 'Switched to Auto' : 'Allowed'); poll();
    } catch (e) { fail(e); el.closest('.it').style.opacity = 1; }
  },
  askPick(el) { const card = el.closest('.permcard'); askAnswer(card, el.dataset.label); },
  askOther(el) { const card = el.closest('.permcard'); const v = card.querySelector('.pmsg').value.trim(); if (v) askAnswer(card, v); },
  useSug(el) { chatSend(el.dataset.text); C.sug = null; drawSuggest(); },
  async refreshUsage(el) { el.disabled = true; el.textContent = 'Refreshing…'; try { S.state.usage = await api('GET', '/api/usage'); render(true); } catch (e) { fail(e); } },
  async toggleSuggest() { await api('POST', '/api/settings', { suggestions: !(S.state.settings || {}).suggestions }); await poll(); render(true); },
  permAlways(el) { permAnswer(el, { allow: true, always: true }); },
  permDeny(el) { permAnswer(el, { allow: false, message: el.closest('.permcard').querySelector('.pmsg').value.trim() }); },
  addFolder() {
    const run = C.data?.run; if (!run) return;
    modal(`<h3>Give ${esc(run.name)} access to a folder</h3><form class="form" data-form="addFolder"><label>Folder<input name="dir" placeholder="D:\\Some folder" required></label>
      ${(run.addDirs || []).length ? `<div class="small muted">Already has: ${run.addDirs.map(esc).join(', ')}</div>` : ''}
      <div class="hint small faint">The agent restarts with access to it; its conversation is kept.${run.busy ? ' <b>It is working right now — this interrupts it.</b>' : ''}</div>
      <div class="acts"><button type="button" class="btn" data-act="closeModal">Cancel</button><button class="btn pri">Add folder</button></div></form>`);
  },
  toggleTool(el) { const id = el.dataset.id; C.open.has(id) ? C.open.delete(id) : C.open.add(id); drawChatLog(); },
  async chatEarlier() { try { const d = await api('GET', `/api/sessions/${C.sid}/chat?before=${C.start}`); const older = d.items.filter(i => i.kind !== 'result'); for (const it of d.items) if (it.kind === 'result') C.results[it.id] = it; C.items = older.concat(C.items); C.start = d.start; const log = $('#clog'); const h = log.scrollHeight; drawChatLog(); log.scrollTop = log.scrollHeight - h; } catch (e) { fail(e); } },
  chatInterrupt() { if (C.data?.run) api('POST', `/api/runs/${C.data.run.id}/interrupt`).catch(fail); },
  async takeOver() {
    const sid = C.sid; const n = C.data?.inbox || 0;
    if (!await confirmBox('Move this conversation to Dandori?', `Dandori ends the session's idle process in the Claude app and continues the same conversation here, with its folder and permission mode${n ? `, and delivers the ${n} waiting message${n > 1 ? 's' : ''} right away` : ''}. Nothing is lost.<br><br>Afterwards, keep using it here rather than in the Claude app, so two copies don't run at once.`, 'Move to Dandori')) return;
    toast('Moving…');
    try { const r = await api('POST', `/api/sessions/${sid}/takeover`); toast(r.delivered ? `Moved, and delivered ${r.delivered} message${r.delivered > 1 ? 's' : ''}` : 'Moved to Dandori'); setTimeout(() => chatFetch(false), 1500); poll(); } catch (e) { fail(e); }
  },
  reloadItem() { const o = S.openItem; if (o && o.pending) itemModal(o.kind, o.pending); },
  async asNew() { S.state.assistantCurrent = null; await api('POST', '/api/assistant/current', { sessionId: null }).catch(() => {}); closeChat(); location.hash = '#/assistant/new'; },
  remoteRefresh() { loadRemote(true); },
  async remoteServe() { try { const r = await api('POST', '/api/remote/enable', { on: true }); rs = { ...rs, enabled: r.enabled, tailscale: r.tailscale, serveNote: serveNote(r.serve) }; render(true); } catch (e) { fail(e); } },
  async remotePair() {
    try {
      const r = await api('POST', '/api/remote/pair');
      modal(`<h3>Pair a phone</h3><div class="pairbox"><div class="qr">${r.qr}</div>
        <ol class="small"><li>Make sure Tailscale is on, on the phone.</li><li>Scan this code with the phone's camera and open the link.</li><li>Tap <b>Pair this device</b>.</li><li>Add it to your home screen: Safari → Share → <b>Add to Home Screen</b>, or Chrome → ⋮ → <b>Add to Home screen</b> / <b>Install app</b>.</li></ol>
        <div class="muted small">Or open <span class="mono">${esc(r.url.replace(/pair\?code=.*/, 'pair'))}</span> and type the code:</div><div class="paircode">${esc(r.code)}</div>
        <div class="faint small" id="pairExp"></div></div><div class="acts"><button class="btn" data-act="closeModal">Done</button></div>`);
      const tick = () => { const el = $('#pairExp'); if (!el) return clearInterval(h); const s = Math.max(0, Math.round((r.expires - Date.now()) / 1000)); el.textContent = s ? `Expires in ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` : 'Expired. Make a new code.'; if (!s) clearInterval(h); };
      const h = setInterval(tick, 1000); tick();
      const was = rs.devices.length; const watch = setInterval(async () => { if ($('#modal').hidden) return clearInterval(watch); try { const s = await api('GET', '/api/remote/status'); if (s.devices.length > was) { clearInterval(watch); rs = s; closeModal(); toast(`Paired: ${s.devices[s.devices.length - 1].name}`); render(true); } } catch {} }, 2500);
    } catch (e) { fail(e); }
  },
  async remoteRevoke(el) { if (!await confirmBox('Revoke this device?', 'It is signed out of Dandori immediately and would need to be paired again.', 'Revoke', true)) return; await api('DELETE', `/api/remote/devices/${el.dataset.id}`).catch(fail); loadRemote(true); },
  asAsk(el) { $('#asText').value = el.dataset.q; $('#asText').closest('form').requestSubmit(); },
  async asForget(el, e) { e.stopPropagation(); await api('DELETE', `/api/assistant/${el.dataset.sid}`).catch(fail); asAt = 0; render(true); },
  async chatStop() { if (C.data?.run && await confirmBox('Stop this agent?', 'Ends its process. Send a message to resume the conversation later.', 'Stop', true)) api('POST', `/api/runs/${C.data.run.id}/stop`).catch(fail); },
  chatAttach() { $('#cfile').click(); },
  unattach(el) { C.attach.splice(+el.dataset.i, 1); drawAttach(); },
  viewImg(el) { modal(`<img src="${el.getAttribute('src')}" style="max-width:100%;border-radius:8px"><div class="form"><div class="acts"><button class="btn" data-act="closeModal">Close</button></div></div>`, true); },
  async handoff(el) {
    const a = S.state.agents.find(x => x.sessionId === el.dataset.sid);
    try { const { brief } = await api('GET', `/api/sessions/${el.dataset.sid}/handoff`);
      await launchModal({ handoffFrom: el.dataset.sid, brief, projectId: a?.projectId, cwd: a?.cwd, name: (a?.name || 'Agent') + ' (fresh)', permissionMode: a?.permissionMode }); } catch (e) { fail(e); }
  },
  async shutdown(el) {
    const a = S.state.agents.find(x => x.sessionId === el.dataset.sid); if (!a) return;
    const ok = await confirmBox(`Shut down ${a.name}?`, `This ends the agent's process${a.state === 'working' ? ' <b>while it is in the middle of work</b>' : ''}. Its conversation is kept on disk and can be resumed later.${a.managed ? '' : ' It is a Claude app session, so the app will show it as stopped.'}`, 'Shut down', true);
    if (!ok) return;
    try { await api('POST', `/api/sessions/${a.sessionId}/shutdown`); toast(`${a.name} shut down`); setTimeout(poll, 800); } catch (e) { fail(e); }
  },
  async dismiss(el) { await api('POST', '/api/dismiss', { key: el.dataset.key }).catch(fail); poll(); },
  agentFilter(el) { S.agentFilter = localStorage.db_af = el.dataset.f; render(true); },
  issueFilter(el) { S.issueFilter = el.dataset.f; render(true); },
  compact() { S.compact = !S.compact; localStorage.db_compact = S.compact ? '1' : '0'; render(true); },
  newItem(el) { if (!curProject()) return; itemModal(el.dataset.kind, null, el.dataset.parent ? { parentId: el.dataset.parent } : {}); },
  editItem(el) {
    const d = S.proj[curProject()]; if (!d) return; const id = el.dataset.id;
    for (const [kind, coll] of [['directive', 'directives'], ['system', 'systems'], ['task', 'tasks'], ['issue', 'issues']]) { const it = d.board[coll].find(x => x.id === id); if (it) return itemModal(kind, it); }
  },
  toggleDir(el, e) { if (e.target.closest('button')) return; const id = el.dataset.id; openDirs.has(id) ? openDirs.delete(id) : openDirs.add(id); render(true); },
  async deleteItem(el) { if (!await confirmBox('Delete ' + el.dataset.id + '?', 'This removes it from the board.', 'Delete', true)) return; await api('DELETE', `/api/projects/${curProject()}/items/${el.dataset.id}`).catch(fail); await refreshProject(); },
  async dispatch(el) { closeModal(); const t = el.dataset.task; const pid = curProject(); const { brief } = await api('GET', `/api/projects/${pid}/brief/${t}`);
    const task = S.proj[pid].board.tasks.find(x => x.id === t); launchModal({ projectId: pid, taskId: t, brief, name: `${t} ${task.title}`.slice(0, 40) }).catch(fail); },
  async validate(el) { await api('PATCH', `/api/projects/${curProject()}/items/${el.dataset.task}`, { stage: 'validated' }).catch(fail); toast('Validated'); await refreshProject(); },
  import() { importModal(); },
  async doImport(el) { try { const r = await api('POST', `/api/projects/${curProject()}/import`, { file: el.dataset.file }); toast(`Imported ${r.master.title} with ${r.subs} subdirectives`); closeModal(); await refreshProject(); } catch (e) { fail(e); } },
  async bootstrap(el) {
    const pid = el.dataset.project;
    launchModal({ projectId: pid, name: 'Board survey', cwd: projById(pid)?.root }).then(() => {
      $('#modal textarea[name=prompt]').value = 'Survey this repository and fill in the Dandori project board using the dandori tools:\n1. Read the README, design/directive docs and the code layout.\n2. add_directive for the master goal(s) and their sub-goals as the docs describe them.\n3. add_system for each major subsystem, with dependsOn between them.\n4. create_task for the remaining work you can identify per system, with hour estimates; mark already-built things by creating tasks and moving them to implemented (or tested if tests cover them).\n5. report_issue for bugs and technical debt you notice.\nDo not change any code. Finish with a short summary of the board you built.';
      $('#modal select[name=permissionMode]').value = 'auto'; $('#modal input[name=readOnly]').checked = true;
    });
  },
  async refreshGit() { toast('Checking git…'); await loadProject(curProject(), true); render(true); },
  async runTests(el) { try { await api('POST', `/api/projects/${el.dataset.project || activePid()}/tests`, { cwd: el.dataset.path }); toast('Tests started'); setTimeout(refreshProject, 1000); } catch (e) { fail(e); } },
  testOut(el) { const tr = S.proj[curProject()].tests[el.dataset.path]; modal(`<h3>Test output</h3><pre class="brief" style="max-height:60vh">${esc(tr.output || '(no output)')}</pre><div class="form"><div class="acts"><button class="btn" data-act="closeModal">Close</button></div></div>`, true); },
  async releaseClaim(el) { await api('POST', `/api/projects/${curProject()}/claims/clear`, { file: el.dataset.file }).catch(fail); await refreshProject(); },
  async deleteProject() { const pid = curProject(); if (!await confirmBox('Remove this project?', 'Its board is archived in the data folder; your repo is not touched.', 'Remove', true)) return; await api('DELETE', `/api/projects/${pid}`); location.hash = '#/'; poll(); },
  async clearInbox(el) { await api('DELETE', `/api/sessions/${el.dataset.sid}/inbox`); closeModal(); poll(); },
  interrupt() { api('POST', `/api/runs/${drawerRun}/interrupt`).catch(fail); },
  async stopRun() { if (await confirmBox('Stop this agent?', 'Ends its process. You can resume it by sending another message.', 'Stop', true)) api('POST', `/api/runs/${drawerRun}/stop`).catch(fail); },
};
async function refreshProject() { const pid = activePid(); if (pid) await loadProject(pid); await poll(); render(true); }

document.addEventListener('click', e => {
  const el = e.target.closest('[data-act]');
  if (el && ACT[el.dataset.act] && !(el.tagName === 'SELECT')) { if (el.tagName === 'A' && el.dataset.act !== 'closeModal') e.preventDefault(); ACT[el.dataset.act](el, e); return; }
  const chip = e.target.closest('[data-goto]'); if (chip) { location.hash = `#/p/${chip.dataset.goto}/tasks`; setTimeout(() => ACT.editItem(chip), 400); return; }
  const card = e.target.closest('[data-href]'); if (card) location.hash = card.dataset.href;
});
document.addEventListener('change', e => {
  const el = e.target;
  if (el.dataset.set) return saveSetting(el.dataset.set, el.type === 'checkbox' ? el.checked : el.dataset.num ? Number(el.value) : el.value);
  if (el.dataset.act === 'taskSystem') { S.taskSystem = el.value; render(true); }
  if (el.dataset.prod) { api('POST', `/api/sessions/${el.dataset.prod}/prod`, { enabled: el.checked }).then(() => { toast(el.checked ? 'Auto-prod on' : 'Auto-prod off'); poll(); }).catch(fail); }
  if (el.dataset.prodmin) { api('POST', `/api/sessions/${el.dataset.prodmin}/prod`, { minutes: el.value }).then(() => { toast(`Interval set to ${el.value} min`); poll(); }).catch(fail); }
  if (el.dataset.actChange === 'remoteToggle') {
    el.disabled = true;
    api('POST', '/api/remote/enable', { on: el.checked }).then(r => { rs = { ...rs, enabled: r.enabled, tailscale: r.tailscale, serveNote: r.enabled ? serveNote(r.serve) : '' }; toast(r.enabled ? 'Remote access on' : 'Remote access off'); render(true); }).catch(e => { fail(e); loadRemote(true); });
    return;
  }
  if (el.id === 'ashist' && el.value) { location.hash = `#/assistant/${el.value}`; return; }
  if (el.id === 'ceffort' || el.id === 'cultra') {
    const run = C.data?.run; if (!run) return;
    const body = el.id === 'ceffort' ? { effort: el.value } : { ultracode: el.checked };
    api('POST', `/api/runs/${run.id}/flags`, body).then(r => {
      const a = r.applied;
      if (a && el.id === 'cultra' && el.checked && !a.ultracode) toast('Ultracode is saved but not active: this model does not support it.', true);
      else toast(el.id === 'ceffort' ? `Effort: ${EFFORT_LABEL[el.value] || el.value}${run.alive ? ' (applies now)' : ''}` : `Ultracode ${el.checked ? 'on' : 'off'}${run.alive ? ' (applies now)' : ''}`);
      chatFetch(false);
    }).catch(e => { fail(e); chatFetch(false); });
    return;
  }
  if (el.id === 'cperm' || el.id === 'cro') {
    const run = C.data?.run; if (!run) return;
    const body = { permissionMode: $('#cperm').value, readOnly: $('#cro').checked };
    confirmBox('Change permissions?', `This restarts the agent with <b>${esc(body.permissionMode)}${body.readOnly ? ', read-only' : ''}</b>. Its conversation is kept; anything it is doing right now stops.`, 'Restart with these').then(ok => {
      if (!ok) return drawChatChrome();
      api('POST', `/api/runs/${run.id}/reconfigure`, body).then(() => { toast('Permissions changed — send a message to continue'); chatFetch(false); }).catch(fail);
    });
  }
  if (el.id === 'dperm' || el.id === 'dro') {
    const body = { permissionMode: $('#dperm').value, readOnly: $('#dro').checked };
    confirmBox('Change permissions?', `This restarts the agent with <b>${esc(body.permissionMode)}${body.readOnly ? ', read-only' : ''}</b>. Its conversation is kept; anything it is doing right now stops.`, 'Restart with these').then(ok => {
      if (!ok) return refreshDrawer();
      api('POST', `/api/runs/${drawerRun}/reconfigure`, body).then(() => { toast('Permissions changed — send a message to continue'); refreshDrawer(); }).catch(fail);
    });
  }
  if (el.dataset.act === 'histProject') { S.histProject = el.value; render(true); }
  if (el.dataset.act === 'pipeProject') { S.pipeProject = el.value; loadProject(el.value).then(() => render(true)); }
  if (el.name === 'where') { const c = $('#modal [data-custom]'); if (c) c.hidden = el.value !== 'custom'; }
  if (el.dataset.act === 'launchProject') { const name = $('#modal input[name=name]').value; launchModal({ projectId: el.value, name }).catch(fail); }
  if (el.dataset.act === 'launchTask') {
    const pid = $('#modal select[name=projectId]').value; const pre = $('#modal [data-brief]');
    if (!el.value) { pre.hidden = true; return; }
    api('GET', `/api/projects/${pid}/brief/${el.value}`).then(r => { pre.textContent = r.brief; pre.hidden = false; const n = $('#modal input[name=name]'); if (!n.value) n.value = el.options[el.selectedIndex].text.replace(' · ', ' ').slice(0, 40); });
  }
});
document.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.target.id === 'asText') { e.preventDefault(); e.target.closest('form').requestSubmit(); } });
document.addEventListener('keydown', e => { if (e.key === 'Enter' && e.ctrlKey && e.target.closest('form[data-form=runMsg]')) e.target.closest('form').requestSubmit(); });

document.addEventListener('submit', async e => {
  const f = e.target; if (!f.dataset.form) return; e.preventDefault();
  const v = formData(f); const pid = curProject();
  try {
    switch (f.dataset.form) {
      case 'assistant': {
        if (!v.text.trim()) return;
        const btn = f.querySelector('.btn.pri'); btn.disabled = true; btn.textContent = 'Starting…';
        try { const r = await api('POST', '/api/assistant', { text: v.text, model: v.model, effort: v.effort || '', ultracode: v.ultracode === 'on' }); f.reset(); asAt = 0; if (r.sessionId) { S.state.assistantCurrent = r.sessionId; S.state.assistant = [...(S.state.assistant || []), r.sessionId]; location.hash = `#/assistant/${r.sessionId}`; } else location.hash = `#/run/${r.id}`; setTimeout(poll, 1500); }
        finally { btn.disabled = false; btn.textContent = 'Ask'; }
        break;
      }
      case 'addProject': { const p = await api('POST', '/api/projects', v); closeModal(); discoverCache = null; await poll(); location.hash = `#/p/${p.id}`; toast('Project added'); break; }
      case 'projectSettings': await api('PATCH', `/api/projects/${pid}`, { ...v, extraRoots: v.extraRoots.split(/\r?\n/).map(s => s.trim()).filter(Boolean) }); toast('Saved'); await loadProject(pid, true); await poll(); render(true); break;
      case 'item': {
        const kind = f.dataset.kind; const id = f.dataset.id;
        if (kind === 'system') v.dependsOn = [...f.querySelector('[name=dependsOn]').selectedOptions].map(o => o.value);
        if (kind === 'task') { v.commits = v.commits.split(/[\s,]+/).filter(Boolean); v.estimate = Number(v.estimate); }
        for (const k of ['parentId', 'systemId', 'directiveId', 'assignee']) if (k in v && v[k] === '') v[k] = null;
        if (id) await api('PATCH', `/api/projects/${pid}/items/${id}`, v); else { const it = await api('POST', `/api/projects/${pid}/items`, { ...v, kind }); S.flash = it.id; }
        closeModal(); await refreshProject(); break;
      }
      case 'launch': {
        const body = { addDirs: (v.addDirs || '').split(/\r?\n/).map(x => x.trim()).filter(Boolean), projectId: v.projectId || null, name: v.name, taskId: v.taskId || null, prompt: v.prompt, model: v.model, effort: v.effort || '', ultracode: v.ultracode === 'on', permissionMode: v.permissionMode, readOnly: v.readOnly === 'on', handoffFrom: v.handoffFrom || null };
        if (v.where === 'new') body.worktree = 'new'; else body.cwd = v.where === 'custom' ? v.cwd : v.where;
        const btn = f.querySelector('.btn.pri'); btn.disabled = true; btn.textContent = 'Launching…';
        const r = await api('POST', '/api/runs', body); closeModal(); toast(`Launched in ${r.cwd}`); location.hash = `#/run/${r.id}`; setTimeout(poll, 1500); break;
      }
      case 'message': { const r = await api('POST', `/api/sessions/${f.dataset.sid}/message`, v); closeModal(); toast(r.delivered === 'now' ? 'Sent' : 'Queued for delivery'); poll(); break; }
      case 'move': await api('POST', `/api/sessions/${f.dataset.sid}/project`, v); closeModal(); toast('Updated'); poll(); break;
      case 'addFolder': {
        const run = C.data?.run; const dir = v.dir.trim(); if (!run || !dir) return;
        await api('POST', `/api/runs/${run.id}/reconfigure`, { addDirs: [...(run.addDirs || []), dir], text: `You now have access to ${dir}. Continue where you left off.` });
        closeModal(); toast('Folder added — agent restarted with access'); chatFetch(false); break;
      }
      case 'chat': {
        const text = v.text.trim(); const imgs = C.attach.slice();
        if (!text && !imgs.length) return;
        f.reset(); C.attach = []; drawAttach(); f.querySelector('textarea').style.height = '';
        await chatSend(text, imgs); break;
      }
      case 'runMsg': { if (!v.text.trim()) return; const r = await api('POST', `/api/runs/${drawerRun}/message`, v); f.reset(); if (r.id !== drawerRun) openDrawer(r.id); else refreshDrawer(); break; }
    }
  } catch (err) { fail(err); const btn = f.querySelector('.btn.pri'); if (btn && btn.disabled) { btn.disabled = false; btn.textContent = 'Launch'; } }
});

// drag & drop on the kanban
document.addEventListener('dragstart', e => { const t = e.target.closest?.('.task'); if (!t) return; t.classList.add('dragging'); e.dataTransfer.setData('text/plain', t.dataset.task); });
document.addEventListener('dragend', e => { e.target.closest?.('.task')?.classList.remove('dragging'); $$('.kcol').forEach(c => c.classList.remove('drop')); });
document.addEventListener('dragover', e => { const c = e.target.closest('.kcol'); if (!c) return; e.preventDefault(); $$('.kcol').forEach(x => x.classList.toggle('drop', x === c)); });
document.addEventListener('drop', async e => {
  const c = e.target.closest('.kcol'); if (!c) return; e.preventDefault();
  const id = e.dataTransfer.getData('text/plain'); const stage = c.dataset.stage;
  $$('.kcol').forEach(x => x.classList.remove('drop')); $$('.dragging').forEach(x => x.classList.remove('dragging'));
  try { await api('PATCH', `/api/projects/${curProject()}/items/${id}`, { stage }); S.flash = id; await refreshProject(); } catch (err) { fail(err); }
});

$('#addProj').onclick = () => projectModal();
$('#launchBtn').onclick = () => launchModal({ projectId: curProject() }).catch(fail);
function afterRender() { if (S.flash) setTimeout(() => S.flash = null, 1700); syncAnimations(); if (isChatView()) openChat(chatSid()); }
// The view is rebuilt as timers tick, which would restart every looping animation from zero.
// Pinning each infinite animation to the shared document clock makes rebuilt elements continue
// exactly where the old ones were, so loops stay smooth.
function syncAnimations() {
  const now = document.timeline.currentTime;
  for (const a of document.getAnimations()) {
    const t = a.effect && a.effect.getTiming && a.effect.getTiming();
    if (t && t.iterations === Infinity) a.currentTime = now;
  }
}

S.route = parseRoute();
poll(); setInterval(poll, 2500);
setInterval(() => { if (S.state) render(); }, 1000);

// typing in an open item window marks it as edited, so agent updates don't overwrite it
document.addEventListener('input', e => { if (S.openItem && e.target.closest('#modal form[data-form=item]')) S.openItem.dirty = true; });
document.addEventListener('change', e => { if (S.openItem && e.target.closest('#modal form[data-form=item]')) S.openItem.dirty = true; });

// phone layout: the sidebar slides in from the menu button
document.getElementById('menuBtn').addEventListener('click', () => document.body.classList.toggle('navopen'));
document.getElementById('navback').addEventListener('click', () => document.body.classList.remove('navopen'));
document.getElementById('nav').addEventListener('click', e => { if (e.target.closest('a[href], #launchBtn')) document.body.classList.remove('navopen'); });

// what to tell the user after asking Tailscale to publish Dandori
function serveNote(r) {
  if (!r || r.ok) return '';
  if (r.enableUrl) return `Tailscale needs HTTPS turned on for your network first (one time). <a href="${esc(r.enableUrl)}" target="_blank" rel="noopener">Turn it on here</a>, then press Try again.`;
  return 'Tailscale said: <span class="mono small">' + esc(r.message || 'unknown error') + '</span>';
}
