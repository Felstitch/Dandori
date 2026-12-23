/* Dandori operations views: overview, Attention Centre, validation queue, project overview, task board, pipelines,
   bugs and debt, worktrees and conflicts. Loaded before app.js, which provides the shared helpers (S, api, esc, ic,
   ago, hrs, ...) and calls these view functions when it renders. */

const OPS = { sub: null, open: new Set(), attn: null, attnAt: 0, val: null, valAt: 0, rev: {}, busy: false,
  f: Object.assign({ aCat: '', aProject: '', aSort: 'severity', aGroup: 'cat', vProject: '', vRisk: '', vSort: 'age', vGroup: 'project', tQ: '', tStage: '', tFlag: '', tGroup: '', tView: 'board',
    iQ: '', iStatus: 'open', iSeverity: '', iSystem: '', iReporter: '', iState: '', iSort: 'severity', gFilter: '', gConf: 'branch', dFilter: '', dSort: 'blocker' }, typeof localStorage === 'undefined' ? {} : opsPrefs()) };
// how lists are arranged is remembered on this device; what they are filtered to is not
function opsPrefs() { try { return JSON.parse(localStorage.db_ops || '{}'); } catch { return {}; } }
const OPS_KEEP = ['aSort', 'aGroup', 'vSort', 'vGroup', 'tGroup', 'tView', 'iSort', 'gConf', 'dSort'];
function opsSet(k, v) { OPS.f[k] = v; if (OPS_KEEP.includes(k)) localStorage.db_ops = JSON.stringify(Object.fromEntries(OPS_KEEP.map(x => [x, OPS.f[x]]))); }

// ---------------- small shared pieces ----------------
const plural = (n, one, many) => `${n} ${n === 1 ? one : many || one + 's'}`;
const opsSel = (k, opts, title) => `<select data-ops="${k}" title="${esc(title)}" aria-label="${esc(title)}">${opts.map(([v, l]) => `<option value="${esc(v)}" ${OPS.f[k] === v ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
const opsFind = (k, ph) => `<input type="search" data-opsq="${k}" value="${esc(OPS.f[k])}" placeholder="${esc(ph)}" aria-label="${esc(ph)}">`;
// filter chips: [value, label, count]; those with a count of zero are left out unless chosen
const opsChips = (k, list, label) => `<div class="fchips" role="group" aria-label="${esc(label)}">${list.filter(([v, , n]) => n !== 0 || !v || OPS.f[k] === v).map(([v, l, n]) => `<button type="button" class="btn sm ${OPS.f[k] === v ? 'on' : 'ghost'}" data-act="opsPick" data-k="${k}" data-v="${esc(v)}" aria-pressed="${OPS.f[k] === v}">${esc(l)}${n == null ? '' : ` <b>${n}</b>`}</button>`).join('')}</div>`;
const kpi = (l, v, s, o = {}) => `<${o.href ? `a href="${o.href}"` : 'div'} class="kpi ${o.href ? 'lk' : ''}" ${o.title ? `title="${esc(o.title)}"` : ''}><div class="l">${l}</div><div class="v ${o.cls || ''}">${v}</div><div class="s">${s}</div></${o.href ? 'a' : 'div'}>`;
// a disclosure whose open state survives the regular re-render
function disc(key, head, body, cls = '') {
  const on = OPS.open.has(key);
  return `<div class="disc ${cls} ${on ? 'open' : ''}"><button type="button" class="dischd" data-act="opsToggle" data-key="${esc(key)}" aria-expanded="${on}">${ic(on ? 'chevron-down' : 'chevron-right', 14)}${head}</button>${on ? `<div class="discbd">${body()}</div>` : ''}</div>`;
}
// at most n rows, then a button for the rest
function capped(key, list, n, row) {
  const all = OPS.open.has('all:' + key); const show = all ? list : list.slice(0, n);
  return show.map(row).join('') + (list.length > n ? `<button type="button" class="btn sm ghost more" data-act="opsToggle" data-key="all:${esc(key)}">${all ? 'Show fewer' : `Show ${list.length - n} more`}</button>` : '');
}
const hint = t => `<span class="hinti" tabindex="0" data-tipme title="${esc(t)}" aria-label="${esc(t)}">${ic('info', 13)}</span>`;
// a link such as #/p/x/tasks/tested sets a filter once, on arrival; after that the controls decide
function onSub(fn) { const k = S.route.sub ? location.hash : null; if (k && OPS.sub !== k) { OPS.sub = k; fn(S.route.sub); } }
const normPath = p => (p || '').toLowerCase().replace(/[\\/]+$/, '');
const agentLabel = sid => { const a = S.state.agents.find(x => x.sessionId === sid); return a ? a.name : (S.state.labels || {})[sid] || (sid ? sid.slice(0, 8) : ''); };
// the "no permission checks" mark (permFlag in app.js), by session id
const agentFlag = sid => permFlag(S.state.agents.find(x => x.sessionId === sid), true);
const by = (list, f) => { const m = new Map(); for (const x of list) { const k = f(x); if (!m.has(k)) m.set(k, []); m.get(k).push(x); } return m; };
const median = l => { if (!l.length) return null; const s = l.slice().sort((a, b) => a - b), i = s.length >> 1; return s.length % 2 ? s[i] : (s[i - 1] + s[i]) / 2; };

// ================= OVERVIEW =================
let discoverCache = null;
function viewOverview() {
  const st = S.state; const ag = st.agents; const ps = st.projects; const c = st.attentionCounts || {};
  const cnt = k => ag.filter(a => a.state === k).length; const sum = f => ps.reduce((a, p) => a + (f(p) || 0), 0);
  const bugs = sum(p => p.metrics.openBugs), serious = sum(p => p.metrics.criticalBugs), base = sum(p => p.git?.baseConflicts), pairs = sum(p => p.git?.conflicts);
  const noGit = ps.filter(p => !p.git || p.git.error).length;
  const heavy = ag.filter(a => a.health?.suggestFresh && a.state !== 'asleep' && !a.replacedBy).length;
  const toValidate = sum(p => p.metrics.counts.tested);
  if (!discoverCache) { discoverCache = []; api('GET', '/api/discover').then(d => { discoverCache = d; render(true); }).catch(() => {}); }
  const items = st.attention; const shown = items.filter(i => i.cat !== 'info').slice(0, 6);
  return `<div class="head"><div><h1>Overview</h1><div class="sub">${plural(ps.length, 'project')} · ${plural(ag.length, 'agent')}${st.cpu && st.cpu.on && st.cpu.cpu != null ? ` · agents using ${Math.round(st.cpu.cpu)}% CPU (limit ${st.cpu.limit}%)` : ''}</div></div><div class="grow"></div>
    <button class="btn" data-act="addProject">${ic('plus', 14)}Project</button></div>
  <div class="kpis ovk">
    ${kpi('Working', cnt('working'), `${cnt('background') ? cnt('background') + ' in background · ' : ''}${cnt('idle')} idle · ${cnt('asleep')} asleep`, { href: '#/agents', cls: cnt('working') ? 'work' : '', title: 'Agents working right now' })}
    ${kpi('Answers needed', c.answers ?? '—', 'approvals and questions', { href: '#/attention/decision', cls: c.answers ? 'attn' : '', title: 'Agents that are paused until you approve something or answer. Tasks to validate are counted separately.' })}
    ${kpi('To validate', toValidate, 'tested tasks', { href: '#/validation', cls: toValidate ? 'attn' : '', title: 'Tasks in Tested, in all projects. Nothing is stopped by them, but only you can accept them.' })}
    ${kpi('Conflicts', base, `with a base branch · ${pairs - base} other pairs${noGit ? ` · ${noGit} unknown` : ''}`, { href: '#/attention/conflict', cls: base ? 'alert' : '', title: `Branches that cannot merge into their project's base branch. Other pairs are branches that conflict with each other.${noGit ? ` Git could not be read, or has not been read yet, in ${plural(noGit, 'project')}.` : ''}` })}
    ${kpi('Open bugs', bugs, `${serious} high or critical · ${sum(p => p.metrics.openDebt)} debt`, { href: '#/projects', cls: serious ? 'alert' : '', title: 'Open bugs in all projects. Open a project to see its list.' })}
    ${kpi('Handovers due', heavy, 'sessions getting heavy', { href: '#/attention/context', title: 'Running agents whose session has grown large enough that a fresh one is suggested' })}
    ${kpi('Work left', hrs(sum(p => p.metrics.remaining)), 'estimated, all projects', { href: '#/projects', title: 'Sum of task estimates, less the share already done. An estimate, not a measurement.' })}
  </div>
  <h2>Needs attention <span class="cnt">${items.length || ''}</span><a class="act btn sm ghost" href="#/attention">Attention Centre${ic('arrow-right', 13)}</a></h2>
  ${shown.length ? `<div class="attn attnl">${shown.map(i => attnItem(i)).join('')}</div>${items.length > shown.length ? `<div class="faint small" style="margin-top:6px">${items.length - shown.length} more in the <a href="#/attention">Attention Centre</a>.</div>` : ''}`
    : `<div class="empty small"><b>Nothing needs you right now</b>${items.length ? `${plural(items.length, 'information notice')} in the <a href="#/attention">Attention Centre</a>.` : c.acked ? `${plural(c.acked, 'acknowledged item')} still open in the <a href="#/attention/acked">Attention Centre</a>.` : 'Approvals, conflicts, failures and tasks to validate appear here.'}</div>`}
  <div class="ov2 ${ag.length ? '' : 'solo'}">
    <div><h2>Projects <span class="cnt">${ps.length}</span></h2>
      ${ps.length ? `<div class="plist">${ps.map(projectCard).join('')}</div>` : `<div class="empty"><b>No projects yet</b>Add one with Project. A project is a repo (plus any other folders) that agents work in.</div>`}</div>
    <div><h2>Agents <span class="cnt">${ag.length}</span><a class="act btn sm ghost" href="#/agents">Monitoring${ic('arrow-right', 13)}</a></h2>
      ${ag.length ? `<div class="tiles">${ag.slice().sort((x, y) => agentRank(x) - agentRank(y)).slice(0, 12).map(agentTile).join('')}</div>${ag.length > 12 ? `<div class="faint small" style="margin-top:6px">${ag.length - 12} more in <a href="#/agents">Monitoring</a>.</div>` : ''}` : `<div class="empty small"><b>No agents running</b>Start one with New agent.</div>`}
      ${st.app?.usage.show && S.acct.rows && S.acct.rows.length ? `<h2>Usage</h2><div class="panel">${usageMeter({ wide: true })}</div>` : st.usage && st.usage.limits && st.usage.limits.length ? `<h2>Plan usage <span class="note2">measured</span></h2><div class="panel col">${st.usage.limits.map(gauge).join('')}</div>` : ''}</div>
  </div>
  ${discoverCache.length ? `<h2>Folders your agents have worked in</h2><div class="grid sm">${discoverCache.slice(0, 9).map(d => `<div class="panel col"><div class="row"><b style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:500">${esc(d.root.split(/[\\/]/).pop())}</b>${d.git ? '<span class="tag">git</span>' : ''}</div>
     <div class="faint mono" style="word-break:break-all">${esc(d.root)}</div><div class="muted small">${d.sessions} session${d.sessions > 1 ? 's' : ''} · last ${ago(d.lastAt)} ago</div>
     <div><button class="btn sm" data-act="addProject" data-root="${esc(d.root)}">Add as project</button></div></div>`).join('')}</div>` : ''}`;
}
function projectCard(p) {
  const m = p.metrics; const ag = S.state.agents.filter(a => a.projectId === p.id); const u = `#/p/${p.id}/`; const total = p.counts.tasks; const blk = (m.blocked || [])[0];
  return `<div class="prow" style="--c:${p.color}" data-href="#/p/${p.id}">
    <i class="sq"></i><div style="min-width:0"><div class="nm">${esc(p.name)}</div><div class="path" title="${esc(p.root || '')}">${esc(p.root || 'no folder')}</div></div><div class="pv" title="Progress weighted by estimate. Not the share you have validated.">${pct(m.completion)}</div>
    ${stageBar(m.counts)}
    <div class="facts"><a href="${u}tasks"><b>${total}</b> tasks</a><span title="Tasks you have validated, of all tasks"><b>${m.counts.validated}/${total}</b> validated</span>${m.counts.tested ? `<a class="attn" href="#/validation/${p.id}"><b>${m.counts.tested}</b> to validate</a>` : ''}
      <span title="Estimated"><b>${hrs(m.remaining)}</b> left</span><span title="Estimate: work left at the pace of the last 14 days">ETA <b>${m.etaDays == null ? '—' : Math.ceil(m.etaDays) + ' d'}</b></span>
      <a class="${m.criticalBugs ? 'alert' : ''}" href="${u}issues"><b>${m.openBugs}</b> bugs</a><a href="${u}issues"><b>${m.openDebt}</b> debt</a>
      ${p.git?.conflicts ? `<a class="${p.git.baseConflicts ? 'alert' : ''}" href="${u}git"><b>${p.git.conflicts}</b> conflicts</a>` : ''}${p.git?.error ? `<span class="faint" title="${esc(p.git.error)}">git unavailable</span>` : ''}</div>
    ${blk ? `<div class="pblk">${ic('lock', 12)}<span>${esc(blk.name)} is blocked by ${esc(blk.by.join(', '))}${m.blocked.length > 1 ? `, and ${m.blocked.length - 1} more blocked` : ''}</span></div>` : ''}
    ${ag.length ? `<div class="avatars">${ag.slice(0, 6).map(a => `<span class="av" title="${esc(a.name)}: ${stateOf(a)[0]}"><i style="background:${stateOf(a)[1]}"></i><span>${esc(a.name)}</span>${permFlag(a, true)}${agentRank(a) === 0 ? `<span class="flag">${(a.permRequests || []).length ? 'approve' : 'input'}</span>` : ''}</span>`).join('')}${ag.length > 6 ? `<span class="faint small">+${ag.length - 6} more</span>` : ''}</div>` : ''}
  </div>`;
}

// ================= ATTENTION CENTRE =================
const ATTN_CATS = [['decision', 'Approval or answer', 'hand'], ['agent', 'Agent needs help', 'bot'], ['validation', 'Awaiting validation', 'list-checks'], ['conflict', 'Integration and conflicts', 'git-merge'], ['defect', 'Critical defects', 'bug'], ['context', 'Context and handover', 'rotate-ccw'], ['budget', 'Usage and providers', 'gauge'], ['info', 'Information', 'info']];
const LEVELS = { high: 'Urgent', med: 'Review', low: 'Note' };
const attnCat = k => ATTN_CATS.find(c => c[0] === k) || ATTN_CATS[7];
function attnItem(a, full) {
  const r = a.ref || {}; const many = a.count > 1; let acts = '';
  if (r.session) {
    if (r.action === 'handoff') acts += `<button class="btn sm" data-act="handoff" data-sid="${r.session}">${ic('rotate-ccw', 13)}Fresh session</button>`;
    if (r.action === 'chat' || !r.action) acts += `<a class="btn sm" href="#/chat/${r.session}">Open chat</a>`;
    if (r.action === 'perm') acts = `<button class="btn sm danger" data-act="attnPerm" data-kind="deny" data-run="${r.run}" data-req="${esc(r.req)}">Deny</button>${r.always ? `<button class="btn sm" data-act="attnPerm" data-kind="always" data-run="${r.run}" data-req="${esc(r.req)}">Always allow this command</button>` : ''}${r.mode !== 'auto' && r.mode !== 'bypassPermissions' ? `<button class="btn sm" data-act="attnPerm" data-kind="auto" data-run="${r.run}" data-req="${esc(r.req)}" title="Restart this agent in Auto mode so safe actions stop asking">Switch to Auto</button>` : ''}<button class="btn sm warnb" data-act="attnPerm" data-kind="once" data-run="${r.run}" data-req="${esc(r.req)}">Allow</button><a class="btn sm ghost" href="#/chat/${r.session}" title="Open chat">${ic('external-link', 13)}</a>`;
    else acts += `<button class="btn sm ghost" data-act="message" data-sid="${r.session}" title="Send a message">${ic('mail', 14)}</button>`;
  }
  if (r.validation) acts += `<a class="btn sm" href="#/validation/${r.validation}${!many && r.item ? '/' + r.item : ''}">Review</a>`;
  if (r.project) {
    if (full && (a.cat === 'conflict' || a.cat === 'defect')) acts += `<button class="btn sm ghost" data-act="attnAgent" data-key="${esc(a.key)}" title="Start an agent on this, with the details filled in">${ic('bot', 13)}Assign agent</button>`;
    acts += `<a class="btn sm" href="#/p/${r.project}/${r.tab || 'overview'}">Open</a>`;
  }
  if (r.view) acts += `<a class="btn sm" href="#/${r.view}">Open</a>`;
  if (a.dismissed) acts = `<button class="btn sm" data-act="attnMark" data-do="restore" data-key="${esc(a.key)}">Show again</button>`;
  else {
    acts += a.acked ? `<button class="btn sm ghost" data-act="attnMark" data-do="unack" data-key="${esc(a.key)}">${ic('undo-2', 13)}Not seen</button>` : `<button class="btn sm ghost" data-act="attnMark" data-do="ack" data-key="${esc(a.key)}" title="Acknowledge: it stops counting, and stays listed until the problem is gone">${ic('check', 14)}</button>`;
    // a waiting agent or a task to validate cannot be made to go away by hiding it
    if (a.cat !== 'decision' && a.cat !== 'validation') acts += `<button class="btn sm ghost" data-act="attnMark" data-do="dismiss" data-key="${esc(a.key)}" title="Dismiss: hide it. This does not fix the problem">${ic('x', 14)}</button>`;
  }
  const p = a.project && projById(a.project); const key = 'attn:' + (a.key.split('@')[0]); const open = OPS.open.has(key);
  const meta = [`<span class="cat">${ic(attnCat(a.cat)[2], 12)}${attnCat(a.cat)[1]}</span>`, p && `<span class="pj" style="--c:${p.color}"><i class="sq"></i>${esc(p.name)}</span>`, a.session && a.cat !== 'decision' && esc(agentLabel(a.session)), a.session && agentFlag(a.session), a.at && `<span title="${esc(fmtDate(a.at))}">${many ? 'oldest ' : a.atKind === 'since' ? '' : 'noticed '}${ago(a.at)}${ago(a.at) === 'now' ? '' : ' ago'}</span>`, a.acked && 'acknowledged, still open'].filter(Boolean).join('<i class="dot"></i>');
  return `<div class="it l-${a.level} ${a.acked ? 'ackd' : ''}"><span class="lv ${a.level}">${LEVELS[a.level] || a.level}</span><div class="tx"><div class="tt">${esc(a.text)}</div>${a.reason ? `<div class="rs">${esc(a.reason)}</div>` : ''}<div class="mt">${meta}${full && many ? `<button type="button" class="lnk" data-act="opsToggle" data-key="${esc(key)}" aria-expanded="${open}">${open ? 'Hide' : 'Show'} ${a.count} records</button>` : ''}</div></div><div class="acts">${acts}</div>
    ${full && many && open ? `<div class="mem">${attnMembers(a, key)}</div>` : ''}</div>`;
}
function attnMembers(a, key) {
  const ms = a.members || []; let top = '';
  if (a.cat === 'conflict') { // counted from the records; a file that recurs is a fact, the reason why is not claimed
    const f = [...by(ms.flatMap(m => m.files.map(x => [x, m])), x => x[0])].map(([file, l]) => [file, l.length]).sort((x, y) => y[1] - x[1]).slice(0, 5);
    top = `<div class="small muted" style="margin-bottom:6px">Files that appear most: ${f.map(([x, n]) => `<span class="mono">${esc(x)}</span> (${n} of ${ms.length})`).join(', ')}</div>`;
  }
  return top + capped(key, ms, 25, m => `<div class="mrw">${m.task ? `<span class="id">${m.task}</span>` : ''}<span class="t">${esc(m.title || m.text)}${m.files ? `<span class="mono faint"> ${esc(m.files.slice(0, 3).join(', '))}${m.files.length > 3 ? ` +${m.files.length - 3}` : ''}</span>` : ''}</span><span class="faint small">${m.acked ? 'acknowledged · ' : ''}${m.at ? ago(m.at) : ''}</span>
    ${m.ref.validation ? `<a class="btn sm ghost" href="#/validation/${m.ref.validation}/${m.ref.item}">Review</a>` : m.ref.item ? `<button class="btn sm ghost" data-goto="${m.ref.project}" data-id="${m.ref.item}">Open</button>` : ''}
    ${m.acked ? '' : `<button class="btn sm ghost" data-act="attnMark" data-do="ack" data-key="${esc(m.key)}" title="Acknowledge only this record">${ic('check', 13)}</button>`}</div>`);
}
async function loadAttn() {
  if (OPS.attnBusy) return; OPS.attnBusy = true;
  try { OPS.attn = await api('GET', '/api/attention'); OPS.attnErr = null; } catch (e) { OPS.attnErr = e.message; }
  OPS.attnAt = Date.now(); OPS.attnBusy = false; if (S.route.view === 'attention') render();
}
function viewAttention() {
  onSub(s => { OPS.f.aCat = s; });
  if (Date.now() - OPS.attnAt > 4000) loadAttn();
  const d = OPS.attn; const f = OPS.f;
  const head = sub => `<div class="head"><div><h1>Attention</h1><div class="sub">${sub}</div></div></div>`;
  if (!d) return head('') + (OPS.attnErr ? `<div class="empty"><b>Couldn't load the list</b>${esc(OPS.attnErr)}</div>` : '<div class="muted">Loading…</div>');
  const c = d.counts; const open = d.items.filter(i => !i.acked), acked = d.items.filter(i => i.acked);
  const pool = f.aCat === 'dismissed' ? d.hidden : f.aCat === 'acked' ? acked : f.aCat ? open.filter(i => i.cat === f.aCat) : open;
  const lv = { high: 0, med: 1, low: 2 }; const list = pool.filter(i => !f.aProject || i.project === f.aProject)
    .sort((x, y) => f.aSort === 'oldest' ? (x.at || 9e15) - (y.at || 9e15) : f.aSort === 'newest' ? (y.at || 0) - (x.at || 0) : lv[x.level] - lv[y.level] || pool.indexOf(x) - pool.indexOf(y)); // the server's order puts what holds up work first
  const gk = { cat: i => attnCat(i.cat)[1], project: i => projById(i.project)?.name || 'No project', level: i => LEVELS[i.level] }[f.aGroup];
  let groups = gk ? [...by(list, gk)] : [['', list]];
  if (f.aGroup === 'cat') groups.sort((x, y) => ATTN_CATS.findIndex(k => k[1] === x[0]) - ATTN_CATS.findIndex(k => k[1] === y[0]));
  return head(`${plural(c.items, 'item')} · ${c.urgent} urgent${OPS.attnErr ? ` · <span class="bad">not updated: ${esc(OPS.attnErr)}</span>` : ''}`) + `
  <div class="kpis">
    ${kpi('Urgent', c.urgent, 'the number in the sidebar', { cls: c.urgent ? 'alert' : '', title: 'Items marked Urgent that you have not acknowledged: agents waiting for you, conflicts with a base branch, stuck agents, critical bugs, paused accounts.' })}
    ${kpi('Answers needed', c.answers, 'agents paused for you', { href: '#/attention/decision', cls: c.answers ? 'attn' : '' })}
    ${kpi('To validate', c.validations, 'tested tasks', { href: '#/validation', cls: c.validations ? 'attn' : '' })}
    ${kpi('Listed items', c.items, `${c.acked} acknowledged · ${c.dismissed} dismissed`, { title: 'Related records are grouped, so one item can stand for many.' })}
    ${kpi('Records behind them', c.notices, 'before grouping', { title: 'Every single conflict, task, request and warning, including acknowledged ones.' })}
  </div>
  ${opsChips('aCat', [['', 'All', open.length], ...ATTN_CATS.map(([k, l]) => [k, l, open.filter(i => i.cat === k).length]), ['acked', 'Acknowledged', acked.length], ['dismissed', 'Dismissed', d.hidden.length]], 'Category')}
  <div class="boardbar">${opsSel('aProject', [['', 'All projects'], ...S.state.projects.map(p => [p.id, p.name])], 'Project')}${opsSel('aSort', [['severity', 'Most severe first'], ['oldest', 'Oldest first'], ['newest', 'Newest first']], 'Sort')}${opsSel('aGroup', [['cat', 'Group by category'], ['project', 'Group by project'], ['level', 'Group by severity'], ['', 'No grouping']], 'Group')}
    <span class="muted small">Acknowledged items stop counting and stay under Acknowledged until the problem is gone. Dismissed items are hidden. Neither fixes the problem.</span></div>
  ${list.length ? groups.map(([g, l]) => `${g ? `<h2>${esc(g)} <span class="cnt">${l.length}</span></h2>` : ''}<div class="attn attnl">${capped('attnlist:' + g, l, 60, i => attnItem(i, true))}</div>`).join('') : `<div class="empty"><b>${f.aCat || f.aProject ? 'Nothing here with these filters' : 'Nothing needs you right now'}</b>${f.aCat || f.aProject ? '<button class="btn sm" data-act="opsClear" data-keys="aCat,aProject" style="margin-top:10px">Show everything</button>' : 'Approvals, conflicts, failures and tasks to validate appear here.'}</div>`}`;
}

// ================= VALIDATION QUEUE =================
const TEST_WORD = { passed: ['Passed', 'ok', 'Dandori ran the test command on the current commit and it exited with 0.'], passed_old: ['Passed on an older commit', 'wait', 'The branch has new commits since this run.'], failed: ['Failed', 'bad', 'The last run exited with an error.'], running: ['Running', 'run', ''],
  not_run: ['Not run', 'na', 'A test command is set, but it has not been run in this worktree since Dandori started.'], no_command: ['No test command', 'na', 'This project has no test command, so Dandori cannot check. This is not a pass.'], unavailable: ['Could not run', 'wait', 'The test command could not be started, so the result is unknown.'], no_worktree: ['No worktree found', 'na', 'The branch is not checked out in a worktree Dandori can see, so there is no test run to show.'] };
const MARK = { ok: 'check', bad: 'x', wait: 'clock', run: 'loader', info: 'arrow-down', na: '' };
const mark = (state, text, tip = '') => `<span class="mk ${state}" ${tip ? `title="${esc(tip)}" data-tipme` : ''}><i>${MARK[state] ? ic(MARK[state], 10) : ''}</i>${esc(text)}</span>`;
const testMark = t => { const w = TEST_WORD[t.state] || TEST_WORD.not_run; return mark(w[1], w[0] + (t.at && t.state !== 'running' ? ` · ${ago(t.at)}${ago(t.at) === 'now' ? '' : ' ago'}` : ''), w[2] + (t.dirty ? ' There were uncommitted changes when it ran.' : '')); };
const riskTag = s => `<span class="tag c" style="--c:var(--status-${{ high: 'error', medium: 'attention', low: 'info' }[s.risk]})" title="${esc(s.riskReasons.length ? 'Because ' + s.riskReasons.join('; ') : 'No warning signs in what is recorded')}">${{ high: 'High', medium: 'Medium', low: 'Low' }[s.risk]} risk</span>`;
async function loadVal() {
  if (OPS.valBusy) return; OPS.valBusy = true;
  try { OPS.val = (await api('GET', '/api/validation')).tasks; OPS.valErr = null; } catch (e) { OPS.valErr = e.message; }
  OPS.valAt = Date.now(); OPS.valBusy = false; if (S.route.view === 'validation') render();
}
async function loadReview(pid, tid) {
  const k = pid + '/' + tid; if (OPS.rev[k]?.busy) return; OPS.rev[k] = { ...OPS.rev[k], busy: true };
  try { OPS.rev[k] = { data: await api('GET', `/api/projects/${pid}/review/${tid}`), at: Date.now() }; } catch (e) { OPS.rev[k] = { error: e.message, at: Date.now() }; }
  if (S.route.view === 'validation') render();
}
function valGroups(list) {
  const g = OPS.f.vGroup;
  if (g !== 'related') return g ? [...by(list, t => g === 'project' ? projById(t.project)?.name || t.project : g === 'system' ? (t.system ? `${projById(t.project)?.name}: ${t.system.name}` : 'No system') : { high: 'High risk', medium: 'Medium risk', low: 'Low risk' }[t.risk])] : [['', list]];
  // tasks that share a commit are reviewed next to each other
  const left = new Set(list); const out = []; const alone = [];
  for (const t of list) { if (!left.has(t)) continue; left.delete(t); const set = [t]; for (let i = 0; i < set.length; i++) for (const o of [...left]) if (o.project === set[i].project && o.commits.some(c => set[i].commits.includes(c))) { left.delete(o); set.push(o); } if (set.length > 1) out.push([`${set.length} tasks sharing commits`, set]); else alone.push(t); }
  return alone.length ? [...out, ['No shared commits', alone]] : out;
}
function viewValidation() {
  const r = S.route; const f = OPS.f; const pid = r.sub, tid = r.item;
  onSub(s => { f.vProject = projById(s) ? s : ''; });
  if (Date.now() - OPS.valAt > 5000) loadVal();
  const all = OPS.val; const head = `<div class="head"><div><h1>Validation</h1><div class="sub">${all ? `${plural(all.length, 'tested task')} waiting for you` : ''}${OPS.valErr && all ? ` · <span class="bad">not updated: ${esc(OPS.valErr)}</span>` : ''}</div></div></div>`;
  if (!all) return head + (OPS.valErr ? `<div class="empty"><b>Couldn't load the queue</b>${esc(OPS.valErr)}</div>` : '<div class="muted">Loading…</div>');
  const rk = { high: 0, medium: 1, low: 2 };
  const list = all.filter(t => (!f.vProject || t.project === f.vProject) && (!f.vRisk || t.risk === f.vRisk)).sort((a, b) => f.vSort === 'risk' ? rk[a.risk] - rk[b.risk] || a.since - b.since : f.vSort === 'new' ? b.since - a.since : a.since - b.since);
  const row = t => `<a class="vrow ${t.id === tid && t.project === pid ? 'on' : ''}" href="#/validation/${t.project}/${t.id}" style="--c:${pcolor(t.project)}"><i class="sq"></i><span class="vt"><span class="id">${t.id}</span> ${esc(t.title)}</span><span class="vm">${riskTag(t)}${testMark(t.test)}<span title="Time in Tested">waiting ${ago(t.since)}</span></span></a>`;
  return `<div class="valp ${tid ? 'has' : ''}">${head}
  <div class="boardbar">${opsSel('vProject', [['', 'All projects'], ...S.state.projects.filter(p => p.metrics.counts.tested || p.id === f.vProject).map(p => [p.id, `${p.name} (${p.metrics.counts.tested})`])], 'Project')}${opsSel('vRisk', [['', 'Any risk'], ['high', 'High risk'], ['medium', 'Medium risk'], ['low', 'Low risk']], 'Risk')}${opsSel('vSort', [['age', 'Waiting longest first'], ['new', 'Newest first'], ['risk', 'Highest risk first']], 'Sort')}${opsSel('vGroup', [['project', 'Group by project'], ['system', 'Group by system'], ['risk', 'Group by risk'], ['related', 'Group by shared commits'], ['', 'No grouping']], 'Group')}</div>
  <div class="val2"><div class="vlist" data-keep="vlist">${list.length ? valGroups(list).map(([g, l]) => `${g ? `<div class="vgrp">${esc(g)} <b>${l.length}</b></div>` : ''}${l.map(row).join('')}`).join('') : `<div class="empty small"><b>${all.length ? 'No tasks match these filters' : 'Nothing to validate'}</b>${all.length ? '' : 'Tasks appear here when they reach Tested.'}</div>`}</div>
  <div class="vdet" data-keep="vdet:${esc(pid + '/' + tid)}">${tid ? reviewPane(pid, tid) : `<div class="empty"><b>Choose a task to review</b>You see what it had to do, what changed and what was tested. Each task is decided on its own.</div>`}</div></div></div>`;
}
function reviewPane(pid, tid) {
  const k = pid + '/' + tid; const r = OPS.rev[k];
  if (!r || (Date.now() - r.at > 6000 && !r.busy)) loadReview(pid, tid);
  if (!r || (!r.data && !r.error)) return '<div class="muted">Loading…</div>';
  if (r.error) return `<div class="empty"><b>Couldn't load ${esc(tid)}</b>${esc(r.error)}</div>`;
  const d = r.data, t = d.task, s = d.summary; const p = projById(pid); const live = t.assignee && S.state.agents.find(a => a.sessionId === t.assignee);
  const sec = (title, body) => `<section><h3>${title}</h3>${body}</section>`; const none = x => `<div class="muted small">${x}</div>`;
  const reported = (t.history || []).filter(h => h.stage === 'tested').pop(); const linked = d.issues.filter(i => i.linked), near = d.issues.filter(i => !i.linked);
  const issue = i => `<div class="mrw"><span class="id">${i.id}</span><span class="sev ${i.severity}">${i.severity}</span><span class="t">${esc(i.title)}</span><span class="tag">${esc(i.status)}</span></div>`;
  return `<a class="btn sm ghost vback" href="#/validation/${pid}">${ic('arrow-left', 13)}Queue</a>
  <div class="vh"><div class="mt"><span class="pj" style="--c:${pcolor(pid)}"><i class="sq"></i>${esc(p?.name || pid)}</span><span class="id">${t.id}</span>${stageTag(t.stage)}${riskTag(s)}<span>waiting ${ago(s.since)}</span><button type="button" class="lnk" data-goto="${esc(pid)}" data-id="${t.id}">Open task</button></div><h2 class="vtt">${esc(t.title)}</h2></div>
  ${s.riskReasons.length ? `<div class="note warnn"><b>Check first:</b> ${esc(s.riskReasons.join('; '))}.</div>` : ''}
  ${sec('What done looks like', t.description ? `<div class="prose">${esc(t.description)}</div>` : none('No acceptance criteria were written for this task.'))}
  ${sec('Context', `<dl class="kv"><dt>Directive</dt><dd>${d.directive ? `${d.master ? esc(d.master.title) + ' / ' : ''}<span class="id">${d.directive.id}</span> ${esc(d.directive.title)}` : 'none linked'}</dd><dt>System</dt><dd>${s.system ? `<span class="id">${s.system.id}</span> ${esc(s.system.name)}` : 'none linked'}</dd>
    <dt>Depends on</dt><dd>${d.dependsOn.length ? d.dependsOn.map(x => `${esc(x.name)} (${pct(x.completion)}${x.blocking ? ', <span class="blk">not built yet</span>' : ''})`).join(', ') : 'nothing'}</dd><dt>Agent</dt><dd>${t.assignee ? `<a href="#/chat/${esc(t.assignee)}">${esc(agentLabel(t.assignee))}</a> ${live ? agentFlag(t.assignee) : '(not running)'}` : 'unassigned'}</dd><dt>Estimate</dt><dd>${hrs(t.estimate)}</dd></dl>`)}
  ${sec('What the agent reported', t.notes ? `<pre class="brief">${esc(t.notes)}</pre>` : none('No notes were left on this task.'))}
  ${sec('Tests', `<dl class="kv"><dt>Reported</dt><dd>${reported ? `${esc(reported.by)} moved it to Tested on ${fmtDate(reported.at)}. This is a claim, not a result.` : 'unknown'}</dd><dt>Run by Dandori</dt><dd>${testMark(s.test)}${s.test.command ? ` <span class="mono small">${esc(s.test.command)}</span>` : ''}<div class="muted small">${esc((TEST_WORD[s.test.state] || ['', '', ''])[2])}${s.branch ? ` Branch <span class="mono">${esc(s.branch)}</span>.` : ''}</div>
    ${s.worktree && s.test.state !== 'no_command' && s.test.state !== 'running' ? `<button class="btn sm" data-act="runTests" data-project="${esc(pid)}" data-path="${esc(s.worktree)}">${ic('play', 12)}Run tests</button>` : ''}</dd></dl>${d.testOutput ? disc('out:' + k, 'Test output', () => `<pre class="brief">${esc(d.testOutput)}</pre>`) : ''}`)}
  ${sec(`Changes <span class="cnt">${plural(d.files.length, 'file')} · ${plural(d.commits.length, 'commit')}</span>`, d.gitError ? none('Git is unavailable: ' + esc(d.gitError)) : d.commits.length ? `${d.commits.map(c => `<div class="mrw"><span class="mono">${esc(c.short)}</span><span class="t">${esc(c.subject)}</span><span class="faint small">${ago(c.at)}</span><button class="btn sm ghost" data-act="showDiff" data-project="${esc(pid)}" data-commit="${esc(c.hash)}">${ic('file-diff', 13)}Diff</button></div>`).join('')}
    ${d.filesError ? none('Some files could not be read: ' + esc(d.filesError)) : ''}<div class="vfiles">${capped('files:' + k, d.files, 12, x => `<div class="mono small"><span class="add">+${x.add}</span> <span class="rem">-${x.del}</span> ${esc(x.file)}</div>`)}</div>` : none(`No commit mentions ${t.id} or is linked to it, so the changes can't be shown.`))}
  ${sec('Known problems', `${linked.length ? linked.map(issue).join('') : none('No bug or debt is linked to this task. Untested cases are only known if the agent wrote them in the notes above.')}${near.length ? disc('near:' + k, `${plural(near.length, 'open issue')} in the same system`, () => near.map(issue).join('')) : ''}`)}
  ${d.related.length ? sec('Shares commits with', `${d.related.map(x => `<a class="mrw" href="#/validation/${pid}/${x.id}"><span class="id">${x.id}</span><span class="t">${esc(x.title)}</span>${ic('chevron-right', 14)}</a>`).join('')}${none('These have the same evidence, but each needs its own decision.')}`) : ''}
  <div class="vact">${t.stage === 'tested' ? `<button class="btn pri" data-act="reviewDo" data-do="validate" data-pid="${esc(pid)}" data-id="${t.id}" data-updated="${t.updated}">${ic('check', 14)}Validate ${t.id}</button><button class="btn" data-act="reviewAsk" data-do="revise" data-pid="${esc(pid)}" data-id="${t.id}" data-updated="${t.updated}">Request revisions</button><button class="btn danger" data-act="reviewAsk" data-do="reject" data-pid="${esc(pid)}" data-id="${t.id}" data-updated="${t.updated}">Reject</button>` : `<span class="muted">This task is now in ${STAGE_LABEL[t.stage]}. There is nothing to decide.</span>`}</div>`;
}

// ================= PROJECT OVERVIEW =================
// The checks a branch passes on its way to merging. Used by the delivery pipeline and the project overview, so
// "ready" means one thing. It only describes; nothing is allowed or refused because of it.
function branchState(w, d, meta, agents = []) {
  const g = d.git; const tr = d.tests[w.path]; const ags = agents.filter(a => normPath(a.cwd) === normPath(w.path));
  const conflict = g.conflicts.find(c => c.b === w.branch && c.a === g.base); const unchecked = ((g.checks || {}).failed || []).some(c => c.b === w.branch && c.a === g.base);
  const test = !tr ? (meta.testCommand ? 'not_run' : 'no_command') : tr.running ? 'running' : tr.code === -1 || tr.code == null ? 'unavailable' : tr.code !== 0 ? 'failed' : tr.head && w.head && tr.head !== w.head ? 'passed_old' : 'passed';
  const blockers = []; const add = (id, sev, text) => blockers.push({ id, sev, text });
  if (w.relUnknown) add('unknown', 4, 'git could not compare it with the base');
  if (conflict) add('conflict', 6, `conflicts with ${g.base}`);
  if (test === 'failed') add('failed', 5, 'tests failed');
  if (unchecked) add('unknown', 4, 'merge check could not run');
  if (w.statusUnknown) add('unknown', 4, 'uncommitted changes unknown'); else if (w.dirty.length) add('dirty', 3, 'uncommitted changes');
  if (test !== 'passed' && test !== 'failed') add('tests', 2, { not_run: 'tests not run', no_command: 'no test command', running: 'tests running', unavailable: 'tests could not run', passed_old: 'tests passed on an older commit' }[test]);
  const empty = !w.ahead && !w.relUnknown;
  return { w, ags, tr, test, conflict, unchecked, empty, blockers, ready: !empty && !blockers.length, sev: empty ? 0 : blockers.reduce((a, b) => Math.max(a, b.sev), 0) };
}
const mergeable = d => !d.git || d.git.error ? null : d.git.worktrees.filter(w => w.branch !== d.git.base && !w.prunable);
function pOverview(d, meta) {
  const m = d.metrics; const b = d.board; const u = `#/p/${meta.id}/`; const masters = b.directives.filter(x => !x.parentId); const total = b.tasks.length;
  const wts = mergeable(d); const bs = wts && wts.map(w => branchState(w, d, meta, S.state.agents)); const withWork = bs && bs.filter(x => !x.empty); const ready = bs && bs.filter(x => x.ready).length;
  const base = d.git?.conflicts ? d.git.conflicts.filter(c => c.a === d.git.base) : []; const noEst = b.tasks.filter(t => !t.estimate).length;
  const crit = b.issues.filter(i => i.status === 'open' && i.kind === 'bug' && i.severity === 'critical'); const failed = (bs || []).filter(x => x.test === 'failed');
  const stuck = b.systems.filter(s => m.systems[s.id].blockedBy.length && b.tasks.some(t => t.systemId === s.id && t.stage === 'in_progress')); const idleTodo = m.counts.todo && !d.agents.length;
  // the most serious thing that is recorded or measured, first match wins
  const next = crit.length ? ['error', `Critical bug ${crit[0].id} is open: ${crit[0].title}`, `${u}issues/critical`, 'Open bugs'] : base.length ? ['error', `${plural(new Set(base.map(c => c.b)).size, 'branch', 'branches')} cannot merge into ${d.git.base}`, `${u}git/conflicts`, 'See conflicts']
    : failed.length ? ['error', `Tests failed on ${failed[0].w.branch}`, `${u}pipeline/failed`, 'See the branch'] : stuck.length ? ['blocked', `${stuck[0].name} has work in progress but depends on unfinished ${m.systems[stuck[0].id].blockedBy.map(x => b.systems.find(s => s.id === x)?.name || x).join(', ')}`, `${u}tasks/blocked`, 'See blocked tasks']
    : m.counts.tested ? ['attention', `${plural(m.counts.tested, 'tested task')} ${m.counts.tested === 1 ? 'waits' : 'wait'} for your validation`, `#/validation/${meta.id}`, 'Review'] : idleTodo ? ['info', `${plural(m.counts.todo, 'task')} to do and no agent running here`, `${u}tasks/todo`, 'Open the board'] : null;
  const bar = (label, tip, v, txt, sub, href, tok) => `<a class="rdy" href="${href}"><span class="rl">${label} ${hint(tip)}</span><span class="rb"><i style="width:${Math.round((v || 0) * 100)}%;background:var(--${tok})"></i></span><b>${txt}</b><span class="rs">${sub}</span></a>`;
  const ev = d.board.events.slice().reverse(); const key = e => /^(issue\.created|issue\.status|task\.exemption|directive\.created|system\.created)$/.test(e.kind) || (e.kind === 'task.stage' && /→ (implemented|tested|validated)$/.test(e.text)) || (e.kind === 'tests' && /FAILED/.test(e.text));
  const main = ev.filter(key).slice(0, 10), routine = ev.filter(e => !key(e)).slice(0, 25);
  return `<div class="kpis">
    ${kpi('Progress', pct(m.completion), 'weighted by estimate', { href: u + 'tasks', title: 'Each task counts by its estimate and its stage: in progress 25%, implemented 60%, tested 85%, validated 100%. It does not mean the work is accepted or ready to release.' })}
    ${kpi('To validate', m.counts.tested, `${m.counts.validated} of ${total} validated`, { href: `#/validation/${meta.id}`, cls: m.counts.tested ? 'attn' : '' })}
    ${kpi('Work left', hrs(m.remaining), `estimate${noEst ? ` · ${noEst} not estimated` : ''}`, { href: u + 'tasks', title: `Sum of the task estimates entered by you or by agents, less the share already done.${noEst ? ` ${plural(noEst, 'task')} without an estimate ${noEst === 1 ? 'adds' : 'add'} nothing here and ${noEst === 1 ? 'counts' : 'count'} as 1 h in Progress.` : ''}` })}
    ${kpi('At recent pace', m.etaDays == null ? '—' : '~' + Math.ceil(m.etaDays) + ' d', m.velocityPerDay ? `${hrs(m.velocityPerDay)} of estimates a day, 14 days` : 'no progress in 14 days', { href: u + 'pipeline', title: 'Work left divided by the estimated hours completed per day over the last 14 days. It assumes the pace and the estimates hold and that no work is added. It is not a commitment.' })}
    ${kpi('Open bugs', m.openBugs, `${m.criticalBugs} high or critical · ${m.openDebt} debt`, { href: u + 'issues', cls: m.criticalBugs ? 'alert' : '' })}
    ${kpi('Merge conflicts', d.git?.conflicts ? d.git.conflicts.length : '—', d.git?.conflicts ? `${base.length} with ${esc(d.git.base)} · ${plural(d.git.worktrees.length, 'worktree')}` : 'git unavailable', { href: u + 'git', cls: base.length ? 'alert' : '' })}
  </div>
  ${next ? `<div class="nexts" style="--c:var(--status-${next[0]})"><span class="state" style="--c:var(--status-${next[0]})">Next</span><span class="t">${esc(next[1])}</span><a class="btn sm" href="${next[2]}">${next[3]}</a></div>` : ''}
  <h2>Progress and readiness</h2>
  <div class="panel rdyp">
    ${bar('Work done', 'Progress weighted by estimate and stage. Work can be done without being accepted.', m.completion, total ? pct(m.completion) : '—', total ? `${plural(total, 'task')} on the board` : 'no tasks yet', u + 'tasks', 'status-info')}
    ${bar('Accepted by you', 'Tasks you validated, of all tasks on the board. There is no cancelled stage, so every task counts.', total ? m.counts.validated / total : 0, total ? `${m.counts.validated} of ${total}` : '—', `${m.counts.tested} tested, waiting for you`, `#/validation/${meta.id}`, 'status-success')}
    ${bar('Ready to merge', `Branches with commits that have no conflict with the base, nothing uncommitted, and a passing test run on their current commit.${meta.testCommand ? '' : ' This project has no test command, so no branch can be shown as ready.'}`, withWork && withWork.length ? ready / withWork.length : 0, !bs ? '—' : withWork.length ? `${ready} of ${withWork.length}` : '—', !bs ? 'git unavailable' : !withWork.length ? 'no branch has commits to merge' : meta.testCommand ? 'branches with commits' : 'no test command set', u + 'pipeline', 'status-verified')}
  </div>
  ${typeof leadPanel === 'function' ? leadPanel(meta.id) : ''}
  <h2>Feature pipeline <a class="act btn sm ghost" href="${u}pipeline">Pipeline${ic('arrow-right', 13)}</a></h2>
  <div class="panel col">${stageBar(m.counts)}<div class="stl">${STAGES.map(s => `<a href="${u}tasks/${s}"><i style="background:var(--stage-${s})"></i><b>${m.counts[s]}</b> ${STAGE_LABEL[s].toLowerCase()}</a>`).join('')}</div></div>
  <div class="split">
    <div><h2>Systems <a class="act btn sm ghost" href="#/p/${meta.id}/systems">All${ic('arrow-right', 13)}</a></h2>
      ${b.systems.length ? `<div class="panel col">${b.systems.map(s => sysRow(s, m)).join('')}</div>` : emptyBoard(meta)}
      <h2>Directives <a class="act btn sm ghost" href="#/p/${meta.id}/directives">All${ic('arrow-right', 13)}</a></h2>
      ${masters.length ? `<div class="panel col">${masters.map(x => `<div class="row"><span class="id">${x.id}</span><span style="flex:1;font-weight:500">${esc(x.title)}</span><span class="faint small">${b.directives.filter(y => y.parentId === x.id).length} sub</span></div>`).join('')}</div>` : `<div class="empty small">No directives yet.</div>`}
    </div>
    <div><h2>Agents here <span class="cnt">${d.agents.length}</span></h2>${d.agents.length ? `<div class="attn">${d.agents.map(a => `<div class="it"><i class="led" style="--c:${stateOf(a)[1]}"></i><div class="tx" style="min-width:0"><a href="#/chat/${a.sessionId}" style="text-decoration:none;font-weight:500">${esc(a.name)}</a> ${permFlag(a, true)}${a.role === 'lead' ? ' <span class="tag c" style="--c:var(--status-info)">Lead</span>' : ''}<div class="faint mono" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${a.worktree || a.branch ? esc(a.branch || a.worktree) : esc(a.folder)} · ${stateOf(a)[0]}${a.taskId ? ' · ' + esc(a.taskId) : ''}</div></div>
      <div class="acts"><a class="btn sm" href="#/chat/${a.sessionId}">Open chat</a><button class="iconbtn" data-act="message" data-sid="${a.sessionId}" title="Quick message">${ic('mail', 15)}</button><button class="iconbtn danger" data-act="shutdown" data-sid="${a.sessionId}" title="Shut down">${ic('power', 15)}</button></div></div>`).join('')}</div>` : `<div class="empty small">No agents in this project right now.</div>`}
      <h2>Recent developments <a class="act btn sm ghost" href="${u}activity">All activity${ic('arrow-right', 13)}</a></h2><div class="panel">${main.length ? timeline(main) : '<div class="muted small">Nothing was finished, reported or failed recently.</div>'}${routine.length ? disc('routine:' + meta.id, 'Routine updates', () => timeline(routine)) : ''}</div></div>
  </div>`;
}

// ================= TASKS =================
function pTasks(d, meta) {
  const b = d.board; const f = OPS.f;
  onSub(s => { f.tFlag = ''; f.tStage = ''; S.taskSystem = ''; S.taskAgent = ''; f.tQ = ''; if (STAGES.includes(s)) f.tStage = s; else f.tFlag = s; });
  const sysName = id => b.systems.find(s => s.id === id)?.name; const filt = S.taskSystem || '', af = S.taskAgent || ''; const dense = appearance().board === 'compact';
  const blockedSys = new Set(Object.entries(d.metrics.systems).filter(([, x]) => x.blockedBy.length).map(([k]) => k));
  const openBug = new Set(b.issues.filter(i => i.status === 'open' && i.taskId).map(i => i.taskId));
  const info = t => ({ commits: d.commitsByTask[t.id] || [], live: t.assignee && S.state.agents.find(a => a.sessionId === t.assignee), blocked: !!t.systemId && blockedSys.has(t.systemId) && t.stage !== 'validated', bug: openBug.has(t.id) });
  const flag = { blocked: t => info(t).blocked, bug: t => info(t).bug, unassigned: t => !t.assignee, stopped: t => t.stage === 'in_progress' && !info(t).live, nocommit: t => !['todo', 'in_progress'].includes(t.stage) && !info(t).commits.length };
  const q = f.tQ.trim().toLowerCase();
  const pool = b.tasks.filter(t => (!filt || t.systemId === filt) && (!af || (af === '-' ? !t.assignee : t.assignee === af)) && (!flag[f.tFlag] || flag[f.tFlag](t)) && (!q || `${t.id} ${t.title} ${t.description || ''}`.toLowerCase().includes(q)));
  const filtered = pool.length !== b.tasks.length || !!f.tStage; const tasks = f.tStage ? pool.filter(t => t.stage === f.tStage) : pool;
  const assignees = [...new Set(b.tasks.map(t => t.assignee).filter(Boolean))];
  const card = t => { const { commits, live, blocked, bug } = info(t); const st = t.stage; const needsYou = st === 'tested';
    return `<div class="task ${blocked ? 'blocked' : ''} ${needsYou ? 'needsyou' : ''} ${S.flash === t.id ? 'flash' : (S.flashes && S.flashes[t.id] > Date.now()) ? 'aflash' : ''}" draggable="true" data-task="${t.id}" data-act="editItem" data-id="${t.id}">
        <div class="t">${esc(t.title)}</div>
        ${blocked ? `<div class="flagline" title="Its system depends on unfinished work">Blocked by dependency</div>` : needsYou ? '<div class="flagline">Needs your validation</div>' : ''}
        <div class="meta"><span class="id">${t.id}</span>${t.assignee ? `<span class="av" title="${live ? 'running' : 'not running'}"><i style="background:${live ? stateOf(live)[1] : 'var(--text-disabled)'}"></i><span>${esc(agentLabel(t.assignee))}</span></span>${agentFlag(t.assignee)}` : '<span class="faint">unassigned</span>'}
          ${t.systemId ? `<span class="tag" title="${esc(sysName(t.systemId) || t.systemId)}">${esc(sysName(t.systemId) || t.systemId)}</span>` : ''}<span class="est">${hrs(t.estimate)}</span>
          ${commits.length ? `<span class="mono" title="${esc(commits.map(c => c.short + ' ' + c.subject).join('\n'))}">${ic('git-commit-horizontal', 13)}${esc(commits[0].short)}${commits.length > 1 ? ` +${commits.length - 1}` : ''}</span>` : ''}
          ${bug ? `<span style="color:var(--status-error-text)" title="Has an open bug">${ic('bug', 13)}bug</span>` : ''}</div>
        ${st === 'todo' || (st === 'in_progress' && !live) ? `<div class="tacts"><button class="btn sm" data-act="dispatch" data-task="${t.id}">${ic('play', 12)}Dispatch agent</button></div>` : ''}
        ${needsYou ? `<div class="tacts"><button class="btn sm" data-act="review" data-task="${t.id}">${ic('list-checks', 13)}Review</button></div>` : ''}</div>`; };
  const lanes = (list, key, cap) => `<div class="kanban ${dense ? 'board-compact' : ''} ${f.tStage ? 'one' : ''}" data-keep="kan:${esc(key)}">${STAGES.filter(s => !f.tStage || s === f.tStage).map(st => {
    const col = list.filter(t => t.stage === st).sort((x, y) => st === 'validated' ? y.updated - x.updated : 0);
    return `<div class="kcol" data-stage="${st}" style="--sc:var(--stage-${st})"><div class="kh">${STAGE_LABEL[st]}<span class="n">${col.length}${col.length ? ' · ' + hrs(col.reduce((a, t) => a + (t.estimate || 0), 0)) : ''}</span></div><div class="kcards" data-keep="lane:${esc(key)}:${st}">${col.length ? capped(`lane:${meta.id}:${key}:${st}`, col, cap, card) : '<div class="klempty">None</div>'}</div></div>`; }).join('')}</div>`;
  const table = list => list.length ? `<div class="panel tpad"><table class="t"><tr><th>Task</th><th>Stage</th><th>System</th><th>Agent</th><th>Estimate</th><th>Commit</th><th>In stage</th><th>Flags</th></tr>${list.slice(0, OPS.open.has('all:tt') ? undefined : 100).map(t => { const x = info(t);
    return `<tr class="click" data-act="editItem" data-id="${t.id}"><td><span class="id">${t.id}</span> ${esc(t.title)}</td><td>${stageTag(t.stage)}</td><td class="small muted">${esc(sysName(t.systemId) || '—')}</td><td class="small">${t.assignee ? `${esc(agentLabel(t.assignee))} ${agentFlag(t.assignee)}` : '<span class="faint">unassigned</span>'}</td><td class="mono small">${hrs(t.estimate)}</td><td class="mono small">${x.commits[0] ? esc(x.commits[0].short) : '—'}</td><td class="mono small">${ago(((t.history || []).slice(-1)[0] || {}).at || t.updated)}</td><td class="small">${[x.blocked && '<span class="blk">blocked</span>', x.bug && '<span class="bad">open bug</span>'].filter(Boolean).join(', ') || '—'}</td></tr>`; }).join('')}</table>${list.length > 100 ? `<button type="button" class="btn sm ghost more" data-act="opsToggle" data-key="all:tt">${OPS.open.has('all:tt') ? 'Show fewer' : `Show ${list.length - 100} more`}</button>` : ''}</div>` : '<div class="empty small">No tasks match.</div>';
  const gk = f.tGroup === 'system' ? t => sysName(t.systemId) || 'No system' : f.tGroup === 'agent' ? t => t.assignee ? agentLabel(t.assignee) : 'Unassigned' : null;
  const flags = [['', 'Any condition'], ['blocked', 'Blocked'], ['bug', 'Has an open bug'], ['unassigned', 'Unassigned'], ['stopped', 'Agent not running'], ['nocommit', 'Finished, no commit linked']];
  return `<div class="boardbar">${opsFind('tQ', 'Find a task')}<select data-act="taskSystem" title="Filter by system" aria-label="System"><option value="">All systems</option>${b.systems.map(s => `<option value="${s.id}" ${filt === s.id ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select>
    <select data-act="taskAgent" title="Filter by agent" aria-label="Agent"><option value="">All agents</option><option value="-" ${af === '-' ? 'selected' : ''}>Unassigned</option>${assignees.map(sid => `<option value="${esc(sid)}" ${af === sid ? 'selected' : ''}>${esc(agentLabel(sid))}</option>`).join('')}</select>
    ${opsSel('tFlag', flags, 'Condition')}${f.tView === 'board' ? opsSel('tGroup', [['', 'No grouping'], ['system', 'Group by system'], ['agent', 'Group by agent']], 'Group') : ''}<div style="flex:1"></div>
    <div class="seg" title="View"><button class="btn sm ${f.tView === 'board' ? 'on' : ''}" data-act="opsPick" data-k="tView" data-v="board">Board</button><button class="btn sm ${f.tView === 'table' ? 'on' : ''}" data-act="opsPick" data-k="tView" data-v="table">Table</button></div>
    ${f.tView === 'board' ? `<div class="seg" title="Card density"><button class="btn sm ${dense ? '' : 'on'}" data-act="boardDensity" data-d="expanded">Expanded</button><button class="btn sm ${dense ? 'on' : ''}" data-act="boardDensity" data-d="compact">Compact</button></div>` : ''}</div>
  <div class="stagebar">${opsChips('tStage', [['', 'All stages', pool.length], ...STAGES.map(s => [s, STAGE_LABEL[s], pool.filter(t => t.stage === s).length])].map(([v, l, n]) => [v, l, n || (v ? '0' : n)]), 'Stage')}
    ${filtered ? `<span class="muted small">Showing ${tasks.length} of ${b.tasks.length}</span><button class="btn sm ghost" data-act="taskClear">${ic('x', 12)}Clear</button>` : '<span class="muted small draghint">Implemented: code is in. Tested: reported as tested. Validated: you accepted it.</span>'}<div style="flex:1"></div>${pool.some(t => t.stage === 'tested') ? `<a class="btn sm" href="#/validation/${meta.id}">${ic('list-checks', 13)}Validation queue</a>` : ''}<button class="btn sm pri" data-act="newItem" data-kind="task">${ic('plus', 13)}Task</button></div>
  ${f.tView === 'table' ? table(tasks.slice().sort((x, y) => STAGES.indexOf(x.stage) - STAGES.indexOf(y.stage))) : gk ? [...by(tasks, gk)].sort((x, y) => y[1].length - x[1].length).map(([g, l]) => { const k = `swim:${meta.id}:${g}`; const shut = OPS.open.has(k); return `<div class="swim"><button type="button" class="dischd" data-act="opsToggle" data-key="${esc(k)}" aria-expanded="${!shut}">${ic(shut ? 'chevron-right' : 'chevron-down', 14)}<b>${esc(g)}</b><span class="faint small">${STAGES.map(s => [l.filter(t => t.stage === s).length, STAGE_LABEL[s].toLowerCase()]).filter(x => x[0]).map(x => x.join(' ')).join(' · ')}</span></button>${shut ? '' : lanes(l, g, 6)}</div>`; }).join('') : lanes(tasks, 'all', 40)}`;
}
// A stage change made by dragging. Validating goes through the review; skipping Tested needs a written reason.
async function opsMove(pid, id, stage) {
  const t = S.proj[pid]?.board.tasks.find(x => x.id === id); if (!t || t.stage === stage) return;
  if (stage === 'validated' && t.stage === 'tested') { location.hash = `#/validation/${pid}/${id}`; return; }
  const body = { stage }; if (stage === 'validated') { body.exemption = await askExemption(t); if (!body.exemption) return; }
  await api('PATCH', `/api/projects/${pid}/items/${id}`, body); S.flash = id;
}
function askExemption(t) {
  return new Promise(done => {
    modal(`<h3>Validate ${t.id} without testing?</h3><form class="form" id="exform"><p class="muted">${t.id} is in ${STAGE_LABEL[t.stage]}. Nothing shows that it was tested. You can accept it anyway; your reason is kept in the task's history.</p>
      <label>Reason<textarea name="why" required placeholder="e.g. documentation only, checked by hand"></textarea></label><div class="acts"><button type="button" class="btn" id="exno">Cancel</button><button class="btn">Validate as an exemption</button></div></form>`);
    const end = v => { closeModal(); done(v); }; $('#exno').onclick = () => end(null); $('#exform').onsubmit = e => { e.preventDefault(); end($('#exform textarea').value.trim() || null); };
  });
}

// ================= BUGS AND DEBT =================
const VERIFY = { unverified: 'Not verified', confirmed: 'Confirmed', regression: 'Regression' };
// what is being done about an issue, read from its status and its linked task
function issueState(i, b, agents) {
  if (i.status === 'fixed') return ['fixed', 'Fixed', 'success']; if (i.status !== 'open') return ['wontfix', "Won't fix", 'idle'];
  const t = i.taskId && b.tasks.find(x => x.id === i.taskId); if (!t) return ['open', 'Not assigned', 'idle'];
  if (t.stage === 'validated') return ['verify', `${t.id} validated, close it`, 'verified']; if (t.stage === 'implemented' || t.stage === 'tested') return ['verify', `Fix awaiting verification (${t.id})`, 'verified'];
  if (t.stage === 'todo') return ['assigned', `Planned in ${t.id}`, 'info'];
  return agents.some(a => a.sessionId === t.assignee) ? ['progress', `In progress (${t.id})`, 'working'] : ['stalled', `Agent stopped (${t.id})`, 'blocked'];
}
function pIssues(d, meta) {
  const b = d.board; const f = OPS.f; const rank = { critical: 0, high: 1, medium: 2, low: 3 };
  onSub(s => { f.iSeverity = rank[s] != null ? s : ''; f.iStatus = 'open'; });
  const sysName = id => b.systems.find(s => s.id === id)?.name || ''; const q = f.iQ.trim().toLowerCase();
  const st = new Map(b.issues.map(i => [i, issueState(i, b, S.state.agents)]));
  const list = b.issues.filter(i => (!f.iStatus || (f.iStatus === 'open' ? i.status === 'open' : i.status !== 'open')) && (!f.iSeverity || i.severity === f.iSeverity) && (!f.iSystem || i.systemId === f.iSystem) && (!f.iReporter || i.createdBy === f.iReporter) && (!f.iState || st.get(i)[0] === f.iState || (i.verification || 'unverified') === f.iState) && (!q || `${i.id} ${i.title} ${i.body || ''} ${(i.files || []).join(' ')}`.toLowerCase().includes(q)))
    .sort((x, y) => f.iSort === 'oldest' ? x.created - y.created : f.iSort === 'newest' ? y.created - x.created : rank[x.severity] - rank[y.severity] || x.created - y.created);
  const table = kind => { const l = list.filter(i => i.kind === kind);
    return l.length ? `<div class="panel tpad"><table class="t itab"><colgroup><col style="width:58px"><col><col style="width:92px"><col style="width:150px"><col style="width:112px"><col style="width:210px"><col style="width:150px"><col style="width:64px"></colgroup><tr><th>ID</th><th>Title</th><th>Severity</th><th>System</th><th>Checked</th><th>Resolution</th><th>Reported by</th><th>Age</th></tr>
      ${l.slice(0, OPS.open.has('all:iss:' + kind) ? undefined : 60).map(i => { const s = st.get(i); return `<tr class="click ${kind === 'bug' && i.severity === 'critical' && i.status === 'open' ? 'crit' : ''}" data-act="editItem" data-id="${i.id}"><td class="id">${i.id}</td><td>${esc(i.title)}${i.files?.length ? `<div class="faint small mono" title="${esc(i.files.join('\n'))}">${esc(i.files.slice(0, 3).join(', '))}${i.files.length > 3 ? ` +${i.files.length - 3}` : ''}</div>` : ''}</td><td><span class="sev ${i.severity}">${i.severity}</span></td>
      <td class="small muted">${esc(sysName(i.systemId) || '—')}</td><td class="small">${VERIFY[i.verification || 'unverified']}</td><td><span class="tag ${s[2] === 'idle' ? '' : 'c'}" style="--c:var(--status-${s[2]})">${esc(s[1])}</span></td><td class="small muted">${esc(i.createdBy)}</td><td class="mono small" title="${esc(fmtDate(i.created))}">${ago(i.created)}</td></tr>`; }).join('')}</table>${l.length > 60 ? `<button type="button" class="btn sm ghost more" data-act="opsToggle" data-key="all:iss:${kind}">${OPS.open.has('all:iss:' + kind) ? 'Show fewer' : `Show ${l.length - 60} more`}</button>` : ''}</div>`
      : `<div class="empty small">${b.issues.some(i => i.kind === kind) ? `No ${kind === 'bug' ? 'bugs' : 'debt items'} match these filters.` : kind === 'bug' ? 'No bugs reported.' : 'No debt recorded.'}</div>`; };
  const n = s => b.issues.filter(i => s === 'open' ? i.status === 'open' : i.status !== 'open').length; const cnt = k => list.filter(i => i.kind === k).length;
  return `<div class="boardbar">${opsChips('iStatus', [['open', 'Open', n('open')], ['closed', 'Closed', n('closed')], ['', 'All', b.issues.length]], 'Status')}<div style="flex:1"></div><button class="btn pri" data-act="newItem" data-kind="issue">${ic('plus', 14)}Report</button></div>
  <div class="boardbar">${opsFind('iQ', 'Find a bug or debt item')}${opsSel('iSeverity', [['', 'Any severity'], ...Object.keys(rank).map(s => [s, s[0].toUpperCase() + s.slice(1)])], 'Severity')}${opsSel('iSystem', [['', 'All systems'], ...b.systems.map(s => [s.id, s.name])], 'System')}
    ${opsSel('iState', [['', 'Any progress'], ['unverified', 'Not verified'], ['confirmed', 'Confirmed'], ['regression', 'Regression'], ['open', 'Not assigned'], ['assigned', 'Planned'], ['progress', 'In progress'], ['stalled', 'Agent stopped'], ['verify', 'Awaiting verification']], 'Progress')}${opsSel('iReporter', [['', 'Any reporter'], ...[...new Set(b.issues.map(i => i.createdBy))].sort().map(x => [x, x])], 'Reporter')}${opsSel('iSort', [['severity', 'Most severe first'], ['oldest', 'Oldest first'], ['newest', 'Newest first']], 'Sort')}</div>
  <h2>Bugs <span class="cnt">${cnt('bug')}</span></h2>${table('bug')}<h2>Technical debt <span class="cnt">${cnt('debt')}</span></h2>${table('debt')}
  <div class="faint small" style="margin-top:8px">Agents report these as they find them. A report is not verified until you mark it Confirmed or Regression.</div>`;
}
// what the agent is told when an issue is handed to it
const issueBrief = (i, b) => [`Investigate and fix ${i.kind === 'debt' ? 'this technical debt' : 'this bug'} from the Dandori board.`, '', `${i.id} (${i.severity}): ${i.title}`, i.body || '(no details were given; reproduce it first)', i.systemId ? `System: ${b.systems.find(s => s.id === i.systemId)?.name || i.systemId}` : '', (i.files || []).length ? `Files: ${i.files.join(', ')}` : '', '', `Confirm the cause before changing code. Mention ${i.id} in commit messages, add or update a test where it makes sense, and use resolve_issue only when the fix is in and checked.`].filter((x, n, l) => x || l[n - 1]).join('\n');

// ================= PIPELINES =================
function viewPipeline() {
  const ps = S.state.projects;
  if (!ps.length) return `<div class="head"><div><h1>Pipeline</h1></div></div><div class="empty"><b>No projects yet</b>Add a project to see its pipeline.</div>`;
  const pid = pipePid(); const d = S.proj[pid];
  if (!d) { loadProject(pid).then(() => render(true)); return '<div class="muted">Loading…</div>'; }
  return `<div class="head"><div><h1>Pipeline</h1><div class="sub">How work flows from idea to merged code</div></div><div class="grow"></div>
    <select data-act="pipeProject" aria-label="Project">${ps.map(p => `<option value="${p.id}" ${p.id === pid ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select>
    <a class="btn" href="#/p/${pid}">Open project</a></div>${d.error ? `<div class="empty"><b>Couldn't load</b>${esc(d.error)}</div>` : pipelineBody(d, projById(pid))}`;
}
// Time in each stage, from task history. Finished stays and stays still running are kept apart: mixing them gives a
// number that is neither. cycle: first In progress to Validated, only for tasks that are validated.
function stageStats(tasks, now = Date.now()) {
  const L = ['todo', 'in_progress', 'implemented', 'tested', 'validated']; const idx = Object.fromEntries(L.map((s, i) => [s, i]));
  const done = Object.fromEntries(L.map(s => [s, []])), open = Object.fromEntries(L.map(s => [s, []])); const reached = L.map(() => 0); const doneByDay = {}; const cycle = [], running = [];
  for (const t of tasks) {
    const h = (t.history || []).slice().sort((a, b) => a.at - b.at); let maxI = idx[t.stage] ?? 0; let had = false;
    for (let i = 0; i < h.length; i++) {
      const k = idx[h[i].stage] ?? 0; maxI = Math.max(maxI, k);
      if (h[i + 1]) (done[h[i].stage] || []).push(h[i + 1].at - h[i].at); else if (h[i].stage === t.stage) open[t.stage].push(now - h[i].at);
      if (k >= 2 && !had) { had = true; const day = new Date(h[i].at).toISOString().slice(0, 10); doneByDay[day] = (doneByDay[day] || 0) + 1; }
    }
    for (let i = 0; i <= maxI; i++) reached[i]++;
    const start = h.find(x => x.stage === 'in_progress'); const end = t.stage === 'validated' && h.filter(x => x.stage === 'validated').pop();
    if (start && end && end.at > start.at) cycle.push(end.at - start.at); else if (start && t.stage !== 'validated' && t.stage !== 'todo') running.push(now - start.at);
  }
  return { done, open, reached, doneByDay, cycle, running };
}
const dur = ms => ms == null ? '—' : ms < 3600000 ? Math.max(1, Math.round(ms / 60000)) + 'm' : ms < 86400000 ? (Math.round(ms / 360000) / 10) + 'h' : (Math.round(ms / 8640000) / 10) + 'd';
function pipelineBody(d, meta) {
  const b = d.board; const tasks = b.tasks; const st = stageStats(tasks); const u = `#/p/${meta.id}/`; const goto = s => s === 'tested' ? `#/validation/${meta.id}` : `${u}tasks/${s}`;
  const sysOf = id => b.systems.find(s => s.id === id); const agentsBy = sid => S.state.agents.find(a => a.sessionId === sid);
  // bottleneck: most estimated hours among the middle stages (ignores To do and Validated)
  const wip = s => tasks.filter(t => t.stage === s).reduce((a, t) => a + (t.estimate || 1), 0);
  const neck = ['in_progress', 'implemented', 'tested'].reduce((best, s) => wip(s) > (best ? wip(best) : 0) ? s : best, null);
  const total = tasks.length || 1; const flowing = S.state.agents.some(a => a.projectId === meta.id && a.state === 'working');
  const stations = STAGES.map((s, i) => {
    const col = tasks.filter(t => t.stage === s); const agents = [...new Set(col.map(t => t.assignee).filter(Boolean))].map(agentsBy).filter(Boolean);
    const dn = st.done[s], op = st.open[s]; const time = s === 'validated' ? '' : dn.length ? `<span title="Median time ${plural(dn.length, 'finished stay')} lasted, over the whole history">${ic('clock', 11)}${dur(median(dn))} median, n=${dn.length}</span>` : op.length ? `<span title="No task has left this stage yet, so there is no typical time. This is the longest current stay.">${ic('clock', 11)}up to ${dur(Math.max(...op))} so far</span>` : `<span>${ic('clock', 11)}no data</span>`;
    const chips = col.slice(0, 5).map(t => { const sy = sysOf(t.systemId); return `<div class="pchip" data-goto="${meta.id}" data-id="${t.id}" title="${esc(t.title)}${sy ? ' · ' + esc(sy.name) : ''}"><i style="background:var(--stage-${s})"></i>${esc(t.title)}</div>`; }).join('');
    return `<div class="station ${s} ${s === neck ? 'neck' : ''}" style="--sc:var(--stage-${s})">
      ${s === neck ? `<a class="necktag" href="${goto(s)}" title="Most estimated hours are waiting in this stage. Open them.">Bottleneck${ic('arrow-right', 11)}</a>` : ''}
      <a class="sh" href="${u}tasks/${s}"><span>${STAGE_LABEL[s]}</span><b>${col.length}</b></a>
      <div class="sm"><span title="Total estimate of the tasks in this stage, not time spent">${hrs(col.reduce((a, t) => a + (t.estimate || 0), 0))} estimated</span>${time}</div>
      ${agents.length ? `<div class="sag">${agents.slice(0, 3).map(a => `<span class="av ${a.state === 'working' ? 'busy' : ''}"><i style="background:${stateOf(a)[1]}"></i><span>${esc(a.name)}</span></span>${permFlag(a, true)}`).join('')}${agents.length > 3 ? `<span class="faint small">+${agents.length - 3}</span>` : ''}</div>` : ''}
      <div class="chips">${chips || '<span class="faint small">empty</span>'}${col.length > 5 ? `<a class="small" href="${u}tasks/${s}">${col.length - 5} more</a>` : ''}</div>
    </div>${i < STAGES.length - 1 ? `<div class="pipe ${flowing ? 'flow' : ''}"><span></span></div>` : ''}`;
  }).join('');
  const reach = `<div class="reach"><div class="rh">Reached at least once ${hint('How many tasks have ever got this far, including those now in a later stage. The numbers above count where tasks are now.')}</div>${STAGES.map((s, i) => `<div class="rc"><span class="rb"><i style="width:${st.reached[i] / total * 100}%;background:var(--stage-${s})"></i></span><span><b>${st.reached[i]}</b> of ${tasks.length} <span class="faint">${STAGE_LABEL[s].toLowerCase()}</span></span></div>`).join('')}</div>`;
  const days = [...Array(14)].map((_, i) => new Date(Date.now() - (13 - i) * 86400000).toISOString().slice(0, 10)); const mx = Math.max(1, ...days.map(k => st.doneByDay[k] || 0)); const sum14 = days.reduce((a, k) => a + (st.doneByDay[k] || 0), 0);
  const thr = `<div class="thr">${days.map(k => `<i title="${k}: ${st.doneByDay[k] || 0} implemented" style="height:${Math.max(2, (st.doneByDay[k] || 0) / mx * 100)}%"></i>`).join('')}</div>`;
  const waiting = tasks.filter(t => t.stage === 'tested').length; const blk = Object.values(d.metrics.systems).filter(x => x.blockedBy.length).length;
  return `<h2>Work pipeline <span class="note2">${plural(tasks.length, 'task')} · ${hrs(d.metrics.remaining)} estimated left</span></h2>
  ${tasks.length ? `<div class="panel"><div class="stations" data-keep="stations">${stations}</div>${reach}</div>
    <div class="kpis" style="margin-top:12px">
      <div class="kpi"><div class="l">Implemented, last 14 days</div><div class="v">${sum14}</div>${thr}</div>
      ${st.cycle.length ? kpi('Time to validated', dur(median(st.cycle)), `median, ${plural(st.cycle.length, 'validated task')}`, { title: `From first In progress to Validated, over the whole history. Average ${dur(st.cycle.reduce((a, x) => a + x, 0) / st.cycle.length)}.` }) : kpi('Time to validated', '—', st.running.length ? `none finished; ${plural(st.running.length, 'started task')} open ${dur(median(st.running))} (median)` : 'no task has been validated', { title: 'Shown once a task has gone from In progress to Validated.' })}
      ${kpi('Waiting on you', waiting, 'tested, need validation', { href: `#/validation/${meta.id}`, cls: waiting ? 'attn' : '' })}
      ${kpi('Blocked systems', blk, 'waiting on dependencies', { href: `${u}tasks/blocked`, cls: blk ? 'blkv' : '' })}
    </div>`
    : `<div class="panel"><div class="stations">${stations}</div></div><div class="faint small" style="margin-top:8px">No tasks yet. Add some on the Tasks tab, or have an agent map the project.</div>`}
  <h2>Delivery pipeline <span class="note2">each worktree's path to merging into ${esc(d.git?.base || 'main')}</span></h2>
  ${deliveryPipeline(d, meta)}`;
}
function deliveryPipeline(d, meta) {
  const g = d.git; if (!g || g.error) return `<div class="empty small pathw"><b>Git is unavailable</b>${esc(g?.error || 'It has not been read yet.')}</div>`;
  const f = OPS.f; const has = (x, id) => x.blockers.some(b => b.id === id);
  const F = { ready: ['Ready', x => x.ready], conflict: ['Conflicts', x => !!x.conflict], failed: ['Tests failed', x => x.test === 'failed'], tests: ['Needs tests', x => !x.empty && has(x, 'tests')], dirty: ['Uncommitted', x => has(x, 'dirty')], behind: ['Behind base', x => x.w.behind > 0 && !x.empty], unknown: ['Unknown', x => has(x, 'unknown')], empty: ['Nothing to merge', x => x.empty] };
  if (S.route.tab === 'pipeline') onSub(s => { f.dFilter = F[s] ? s : ''; });
  const rows = mergeable(d).map(w => branchState(w, d, meta, S.state.agents));
  if (!rows.length) return `<div class="empty small">No branches besides ${esc(g.base)}. Launch an agent in a new worktree to start one.</div>`;
  const list = rows.filter(x => !F[f.dFilter] || F[f.dFilter][1](x)).sort((x, y) => f.dSort === 'ready' ? y.ready - x.ready || x.empty - y.empty || x.sev - y.sev : f.dSort === 'behind' ? y.w.behind - x.w.behind : f.dSort === 'name' ? String(x.w.branch).localeCompare(String(y.w.branch)) : y.sev - x.sev || y.ready - x.ready);
  const step = (state, label, tip, o = {}) => `<${o.act || o.href ? `${o.href ? `a href="${o.href}"` : `button type="button" ${o.act}`}` : 'span'} class="dstep ${state}" title="${esc(tip || label)}"><i>${MARK[state] ? ic(MARK[state], 10) : ''}</i><em>${esc(label)}</em></${o.href ? 'a' : o.act ? 'button' : 'span'}>`;
  const row = x => { const { w, ags, tr, conflict } = x; const git = `#/p/${meta.id}/git`; const tw = TEST_WORD[x.test];
    const s1 = ags.length ? step(ags.some(a => a.state === 'working') ? 'run' : 'ok', ags.map(a => a.name).join(', '), ags.map(a => `${a.name}: ${stateOf(a)[0]}`).join('\n'), { href: '#/chat/' + ags[0].sessionId }) : step('na', 'none', 'No running agent works in this worktree');
    const s2 = w.statusUnknown ? step('wait', 'unknown', 'git status failed here') : w.dirty.length ? step('wait', `${w.dirty.length} uncommitted`, w.dirty.slice(0, 20).map(y => y.code + ' ' + y.file).join('\n'), { href: git }) : step('ok', 'all saved', 'No uncommitted changes');
    const s3 = w.relUnknown ? step('wait', 'unknown', 'git could not compare this branch with the base') : w.ahead ? step('ok', plural(w.ahead, 'commit'), w.lastCommit ? `${w.lastCommit.hash} ${w.lastCommit.subject}` : '', { act: `data-act="showDiff" data-project="${meta.id}" data-branch="${esc(w.branch || '')}"` }) : step('na', 'none', `No commits that ${g.base} does not have`);
    const s4 = step(tw[1], tw[0], tw[2] + (tr && tr.ended ? ` ${ago(tr.ended)} ago.` : ''), tr && !tr.running ? { act: `data-act="testOut" data-path="${esc(w.path)}"` } : x.test === 'no_command' ? { href: `#/p/${meta.id}/settings` } : {});
    const s5 = conflict ? step('bad', plural(conflict.files.length, 'conflict'), conflict.files.join('\n'), { href: git + '/conflicts' }) : x.unchecked ? step('wait', 'not checked', 'The merge check could not run') : w.ahead ? step('ok', 'no conflict', `Checked ${ago(g.at)} ago against ${g.base}. New commits can change this.`) : step('na', 'nothing to merge');
    const s6 = w.relUnknown ? step('wait', 'unknown') : w.behind ? step(w.behind > 20 && !x.empty ? 'wait' : 'info', `${w.behind} behind`, `${g.base} has ${plural(w.behind, 'commit')} this branch doesn't. That alone does not stop a merge.`) : step('ok', 'up to date');
    const s7 = x.ready ? step('ok', 'Ready to merge', 'No conflict, nothing uncommitted, and tests passed on the current commit') : x.empty ? step('na', 'Nothing to merge') : step(x.sev >= 5 ? 'bad' : 'wait', x.blockers.slice().sort((a, b) => b.sev - a.sev)[0].text, 'Not ready: ' + x.blockers.map(b => b.text).join(', '));
    return `<div class="dprow"><span class="dpb"><b title="${esc(w.branch || 'detached')}">${esc(w.branch || 'detached')}</b><small class="mono faint" title="${esc(w.path)}">${esc(w.path.split(/[\\/]/).slice(-2).join('/'))}</small>${ags.some(isBypass) ? `<span>${permFlag(ags.find(isBypass), true)}</span>` : ''}
      ${meta.testCommand ? `<button class="btn sm ghost" data-act="runTests" data-project="${meta.id}" data-path="${esc(w.path)}" title="Run tests here">${ic('play', 12)}Tests</button>` : ''}</span>${s1}${s2}${s3}${s4}${s5}${s6}${s7}</div>`; };
  return `<div class="boardbar">${opsChips('dFilter', [['', 'All', rows.length], ...Object.entries(F).map(([k, [l, fn]]) => [k, l, rows.filter(fn).length])], 'Branches')}<div style="flex:1"></div>${opsSel('dSort', [['blocker', 'Worst blocker first'], ['ready', 'Closest to ready first'], ['behind', 'Most behind first'], ['name', 'Branch name']], 'Sort')}</div>
  <div class="mklegend">${mark('ok', 'verified')}${mark('wait', 'pending or unknown')}${mark('bad', 'failed or blocked')}${mark('run', 'running')}${mark('info', 'for information')}${mark('na', 'not reached')}</div>
  <div class="panel dp" data-keep="dp"><div class="dprow dph"><span>Branch</span>${['Agent', 'Changes saved', 'Commits', 'Tests', 'Merge check', 'Up to date', 'Ready'].map(s => `<span>${s}</span>`).join('')}</div>${list.length ? capped('dp:' + meta.id, list, 40, row) : '<div class="muted small" style="padding:12px">No branches match.</div>'}</div>`;
}

// ================= WORKTREES AND CONFLICTS =================
function pGit(d, meta) {
  const g = d.git; const f = OPS.f;
  if (!g || g.error) return `<div class="empty pathw"><b>No git data</b>${esc(g?.error || 'Loading…')}<div style="margin-top:10px"><button class="btn sm" data-act="refreshGit">${ic('refresh-cw', 13)}Try again</button> <a class="btn sm" href="#/p/${meta.id}/settings">Project settings</a></div></div>`;
  onSub(s => { f.gFilter = s === 'conflicts' ? 'conflict' : s; });
  const claims = Object.entries(d.fileClaims || {}); const checks = g.checks || { done: null, failed: [] }; const base = g.conflicts.filter(c => c.a === g.base), pairs = g.conflicts.filter(c => c.a !== g.base);
  const inConf = new Set(base.map(c => c.b)); const DAY = 86400000;
  const rows = g.worktrees.map(w => { const isBase = w.branch === g.base; const ags = S.state.agents.filter(a => a.cwd && normPath(a.cwd) === normPath(w.path)); const known = !w.relUnknown && !w.statusUnknown && !w.prunable; const age = w.lastCommit ? Date.now() - Date.parse(w.lastCommit.at) : null; const tr = d.tests[w.path];
    const merged = !isBase && known && !!w.branch && !w.ahead; const clean = merged && !w.dirty.length && !ags.length && !w.locked && age != null && age > DAY;
    return { w, isBase, ags, tr, merged, clean, conf: inConf.has(w.branch), work: !isBase && !w.prunable && (w.ahead > 0 || w.dirty.length > 0), quiet: !isBase && !ags.length && !merged && (w.prunable || (age != null && age > 14 * DAY) || (tr && !tr.running && tr.code !== 0)) }; });
  const F = { active: ['Agent working here', r => r.ags.length > 0], work: ['Unmerged work', r => r.work], conflict: ['Conflicts with base', r => r.conf], merged: ['Fully merged', r => r.merged], quiet: ['Failed or inactive', r => r.quiet] };
  const list = rows.filter(r => !F[f.gFilter] || F[f.gFilter][1](r)).sort((a, b) => b.isBase - a.isBase || !!b.ags.length - !!a.ags.length || b.conf - a.conf || b.work - a.work); const clean = rows.filter(r => r.clean);
  const confRow = c => `<div class="mrw"><span class="t"><b>${esc(c.b)}</b> <span class="muted">and</span> <b>${esc(c.a)}</b><div class="mono faint small">${c.files.slice(0, 8).map(esc).join('<br>')}${c.files.length > 8 ? `<br>+${c.files.length - 8} more` : ''}</div></span><button class="btn sm ghost" data-act="showDiff" data-project="${meta.id}" data-branch="${esc(c.b)}">${ic('file-diff', 13)}Diff</button></div>`;
  const groupBy = l => f.gConf === 'file' ? [...by(l.flatMap(c => c.files.map(x => [x, c])), x => x[0])].map(([k, v]) => [k, v.map(x => x[1])]) : [...by(l.flatMap(c => [[c.b, c], ...(c.a === g.base ? [] : [[c.a, c]])]), x => x[0])].map(([k, v]) => [k, v.map(x => x[1])]);
  const confSec = (key, l) => { const gs = groupBy(l).sort((a, b) => b[1].length - a[1].length); return capped(key, gs, 12, ([k, cs]) => disc(`${key}:${k}`, `<b class="mono">${esc(k)}</b><span class="faint small">${f.gConf === 'file' ? `in ${plural(cs.length, 'conflict')}` : key === 'cb' ? plural(cs[0].files.length, 'file') : `conflicts with ${plural(cs.length, 'other branch', 'other branches')}`}</span>`, () => capped(`${key}:${k}`, cs, 20, confRow))); };
  const failed = checks.failed.length;
  return `<div class="row wrap" style="margin-bottom:12px"><span class="muted">${plural(g.worktrees.length, 'worktree')} · base <b>${esc(g.base)}</b> · last checked ${ago(g.at)}${ago(g.at) === 'now' ? '' : ' ago'}${Date.now() - g.at > 180000 ? ' <span class="tag c" style="--c:var(--status-attention)">Out of date</span>' : ''}</span><div style="flex:1"></div>
    <button class="btn" data-act="refreshGit">${ic('refresh-cw', 14)}Re-check</button><button class="btn pri" data-act="launch" data-project="${meta.id}" data-worktree="new">${ic('git-branch', 14)}Agent in new worktree</button></div>
  <h2>Integration conflicts <span class="cnt">${g.conflicts.length || ''}</span>${g.conflicts.length ? `<span class="act seg"><button class="btn sm ${f.gConf === 'branch' ? 'on' : ''}" data-act="opsPick" data-k="gConf" data-v="branch">By branch</button><button class="btn sm ${f.gConf === 'file' ? 'on' : ''}" data-act="opsPick" data-k="gConf" data-v="file">By file</button></span>` : ''}</h2>
  ${failed ? `<div class="note warnn"><b>${plural(failed, 'branch pair')} could not be checked.</b> Whether they conflict is unknown: ${checks.failed.slice(0, 4).map(c => esc(`${c.b} with ${c.a}`)).join(', ')}${failed > 4 ? ` +${failed - 4}` : ''}.</div>` : ''}
  ${base.length ? `<div class="cbox bad"><div class="cbh"><span class="state" style="--c:var(--status-error)">Blocks merging</span><b>${plural(new Set(base.map(c => c.b)).size, 'branch', 'branches')} cannot merge cleanly into ${esc(g.base)}</b><button class="btn sm" data-act="conflictAgent" data-project="${meta.id}">${ic('bot', 13)}Assign agent</button></div>${confSec('cb', base)}</div>` : ''}
  ${pairs.length ? `<div class="cbox"><div class="cbh"><span class="state" style="--c:var(--status-attention)">Later</span><b>${plural(pairs.length, 'pair')} of branches conflict with each other</b><span class="muted small">This matters when both branches of a pair are merged.</span></div>${confSec('cp', pairs)}</div>` : ''}
  ${!g.conflicts.length && !(failed && !checks.done) ? `<div class="panel muted">${ic('check', 14)} ${checks.done === 0 ? 'There are no other branches to check.' : `No conflicts in the ${checks.done == null ? '' : checks.done + ' '}branch pairs checked ${ago(g.at)}${ago(g.at) === 'now' ? '' : ' ago'}. New commits can change this.`}</div>` : ''}
  ${g.overlaps.length ? `<h2>Overlapping work <span class="note2">same file changed in several worktrees; likely future conflicts</span></h2>
    <div class="panel tpad"><table class="t"><tr><th>File</th><th>Changed in</th></tr>${g.overlaps.slice(0, 40).map(o => `<tr><td class="mono">${esc(o.file)}</td><td>${o.worktrees.map(w => `<span class="tag">${esc(w)}</span>`).join(' ')}</td></tr>`).join('')}</table>${g.overlaps.length > 40 ? `<div class="faint small" style="padding:8px">First 40 of ${g.overlaps.length} files.</div>` : ''}</div>` : ''}
  <h2>Worktrees</h2>
  ${opsChips('gFilter', [['', 'All', rows.length], ...Object.entries(F).map(([k, [l, fn]]) => [k, l, rows.filter(fn).length])], 'Worktrees')}
  <div class="panel tpad"><table class="t"><tr><th>Branch / folder</th><th>Agents</th><th>Against ${esc(g.base)}</th><th>Uncommitted</th><th>Last commit</th><th>Tests</th></tr>
  ${list.slice(0, OPS.open.has('all:wt') ? undefined : 50).map(r => { const { w, ags, tr } = r; const t = branchState(w, d, meta, []).test;
    return `<tr class="${r.isBase ? 'basew' : ''}"><td><b title="${esc(w.branch || '')}">${esc(w.branch || (w.detached ? 'detached' : '?'))}</b> ${r.isBase ? '<span class="tag">Base</span>' : ''}${w.prunable ? '<span class="tag">Folder missing</span>' : ''}${r.conf ? '<span class="tag c" style="--c:var(--status-error)">Conflicts</span>' : ''}${r.merged ? '<span class="tag">Merged</span>' : ''}${w.locked ? '<span class="tag">Locked</span>' : ''}<div class="faint small mono pathw">${esc(w.path)}</div></td>
    <td>${ags.map(a => `<a class="av ${a.state === 'working' ? 'busy' : ''}" href="#/chat/${a.sessionId}" title="${esc(a.name)}: ${stateOf(a)[0]}"><i style="background:${stateOf(a)[1]}"></i><span>${esc(a.name)}</span></a>${permFlag(a, true)}`).join(' ') || '<span class="faint small">none</span>'}</td>
    <td class="small">${r.isBase ? '<span class="faint">—</span>' : w.relUnknown || w.prunable ? 'unknown' : `${w.ahead ? `<b>${plural(w.ahead, 'commit')}</b> to merge` : 'nothing to merge'}<div class="faint small">${w.behind ? `${w.behind} behind` : 'up to date'}${w.changed.length ? ` · ${plural(w.changed.length, 'file')} changed` : ''}</div>${w.ahead ? `<button class="btn sm ghost" data-act="showDiff" data-project="${meta.id}" data-branch="${esc(w.branch)}">${ic('file-diff', 12)}Diff</button>` : ''}`}</td>
    <td class="small">${w.statusUnknown || w.prunable ? 'unknown' : w.dirty.length ? `<span class="wrn" title="${esc(w.dirty.slice(0, 30).map(x => x.code + ' ' + x.file).join('\n'))}">${plural(w.dirty.length, 'file')}</span>` : '<span class="faint">none</span>'}</td>
    <td class="small">${w.lastCommit ? `<span class="mono">${esc(w.lastCommit.hash)}</span> <span title="${esc(w.lastCommit.subject)}">${esc(clipTxt(w.lastCommit.subject, 60))}</span><div class="faint">${ago(w.lastCommit.at)} ago</div>` : '—'}</td>
    <td class="small">${tr && !tr.running ? `<button type="button" class="lnk" data-act="testOut" data-path="${esc(w.path)}" title="Show output">${testMark({ state: t, at: tr.ended, dirty: tr.dirty })}</button>` : testMark({ state: t })}
      ${meta.testCommand && !w.prunable ? ` <button class="btn sm ghost" data-act="runTests" data-path="${esc(w.path)}" title="Run the test command here">${ic('play', 12)}Run</button>` : ''}</td></tr>`; }).join('')}</table>${list.length > 50 ? `<button type="button" class="btn sm ghost more" data-act="opsToggle" data-key="all:wt">${OPS.open.has('all:wt') ? 'Show fewer' : `Show ${list.length - 50} more`}</button>` : ''}${list.length ? '' : '<div class="muted small" style="padding:12px">No worktrees match.</div>'}</div>
  ${!meta.testCommand ? `<div class="faint small" style="margin-top:8px">Set a test command in <a href="#/p/${meta.id}/settings">Settings</a> to run tests per worktree from here.</div>` : ''}
  ${clean.length ? `<h2>Could be cleaned up <span class="cnt">${clean.length}</span></h2><div class="panel">${disc('clean:' + meta.id, `${plural(clean.length, 'worktree')} with nothing left to merge`, () => `<div class="muted small" style="margin-bottom:6px">Every commit is in ${esc(g.base)}, nothing is uncommitted, no agent is running there, and the last commit is over a day old. Dandori does not remove worktrees. Check each one, then run the command yourself.</div>${clean.map(r => `<div class="mrw"><span class="t"><b>${esc(r.w.branch)}</b><div class="mono small faint">git worktree remove "${esc(r.w.path)}"</div></span><span class="faint small">last commit ${ago(r.w.lastCommit.at)} ago</span></div>`).join('')}`)}</div>` : ''}
  <h2>File claims <span class="note2">agents reserve files before editing so they don't collide</span></h2>
  ${claims.length ? `<div class="panel tpad"><table class="t"><tr><th>File</th><th>Claimed by</th><th>Note</th><th></th></tr>${claims.map(([x, c]) => `<tr><td class="mono">${esc(x)}</td><td>${esc(c.name)} <span class="faint small">${ago(c.at)} ago</span></td><td class="small muted">${esc(c.note)}</td><td><button class="btn sm ghost" data-act="releaseClaim" data-file="${esc(x)}">Release</button></td></tr>`).join('')}</table></div>` : `<div class="faint small">No files claimed.</div>`}`;
}

// ================= ACTIONS =================
const opsAgent = async (pid, name, prompt) => { await launchModal({ projectId: pid, name, worktree: 'new' }); const t = $('#modal textarea[name=prompt]'); if (t) t.value = prompt; };
const conflictPrompt = (list, base) => `Resolve merge conflicts that Dandori's merge check found:\n${list.slice(0, 30).map(c => `- ${c.branch} and ${c.other}: ${c.files.slice(0, 6).join(', ')}${c.files.length > 6 ? ` +${c.files.length - 6}` : ''}`).join('\n')}${list.length > 30 ? `\n- and ${list.length - 30} more` : ''}\n\nWork in your own worktree. Look at both sides of each conflict before choosing, keep the intent of both, and run the tests. Do not merge into ${base || 'the base branch'}, push, or delete branches or worktrees. Report what you resolved and what needs a decision.`;
const OPS_ACT = {
  opsPick(el) { opsSet(el.dataset.k, el.dataset.v); render(true); },
  opsClear(el) { for (const k of el.dataset.keys.split(',')) opsSet(k, ''); render(true); },
  opsToggle(el, e) { if (e) e.stopPropagation(); const k = el.dataset.key; OPS.open.has(k) ? OPS.open.delete(k) : OPS.open.add(k); render(true); },
  leadIntro() { localStorage.db_leadintro = localStorage.db_leadintro === 'off' ? 'on' : 'off'; render(true); },
  issueFile(el) { const pid = curProject(); closeModal(); const [p, line] = el.dataset.path.split(/:(?=\d+$)/); WS.openFile(pid, p, line ? Number(line) : undefined); },
  taskClear() { Object.assign(OPS.f, { tQ: '', tStage: '', tFlag: '' }); S.taskSystem = ''; S.taskAgent = ''; render(true); },
  review(el) { location.hash = `#/validation/${curProject()}/${el.dataset.task}`; },
  // acts on every record behind an item, so a record that turns up later is new again
  async attnMark(el) {
    const { key, do: what } = el.dataset;
    try {
      const d = await api('GET', '/api/attention'); const all = d.items.concat(d.hidden); const it = all.find(i => i.key === key) || all.flatMap(i => i.members || []).find(m => m.key === key);
      if (!it) { toast('That item is already gone'); await poll(); return; }
      const keys = it.members ? it.members.map(m => m.key) : [it.key];
      if (what === 'ack' || what === 'unack') await api('POST', '/api/attention/ack', { keys, on: what === 'ack' }); else await api('POST', '/api/dismiss', { keys, on: what === 'dismiss' });
      toast({ ack: 'Acknowledged. You can find it under Acknowledged until it is resolved', unack: 'Counting again', dismiss: 'Dismissed. You can bring it back from the Attention Centre', restore: 'Shown again' }[what]);
      if (S.route.view === 'attention') await loadAttn(); await poll(); render(true);
    } catch (e) { fail(e); }
  },
  async attnAgent(el) {
    const it = OPS.attn && OPS.attn.items.find(i => i.key === el.dataset.key); if (!it) return;
    try {
      if (it.cat === 'conflict') { const l = (it.members || [it]).filter(m => m.files); return await opsAgent(it.project, 'Resolve conflicts', l.length ? conflictPrompt(l) : `${it.text}\n${it.reason || ''}`); }
      if (!S.proj[it.project]) await loadProject(it.project); const b = S.proj[it.project].board; const l = (it.members || [it]).map(m => b.issues.find(x => x.id === m.issue)).filter(Boolean); if (l.length) await opsAgent(it.project, `Fix ${l.map(i => i.id).join(', ')}`.slice(0, 40), l.map(i => issueBrief(i, b)).join('\n\n---\n\n'));
    } catch (e) { fail(e); }
  },
  conflictAgent(el) { const g = S.proj[el.dataset.project].git; opsAgent(el.dataset.project, 'Resolve conflicts', conflictPrompt(g.conflicts.filter(c => c.a === g.base).map(c => ({ branch: c.b, other: c.a, files: c.files })), g.base)).catch(fail); },
  issueAgent(el) { const pid = curProject(); const b = S.proj[pid].board; const i = b.issues.find(x => x.id === el.dataset.id); closeModal(); if (i.taskId && b.tasks.some(t => t.id === i.taskId)) return ACT.dispatch({ dataset: { task: i.taskId } }).catch(fail); opsAgent(pid, `Fix ${i.id}`, issueBrief(i, b)).catch(fail); },
  async issueTask(el) {
    const pid = curProject(); const b = S.proj[pid].board; const i = b.issues.find(x => x.id === el.dataset.id);
    try { const t = await api('POST', `/api/projects/${pid}/items`, { kind: 'task', title: `Fix ${i.id}: ${i.title}`.slice(0, 160), description: `${i.body || ''}\n\nDone when ${i.id} no longer happens and a test or a written check shows it.`.trim(), systemId: i.systemId || null });
      await api('PATCH', `/api/projects/${pid}/items/${i.id}`, { taskId: t.id }); closeModal(); await refreshProject(); toast(`Created ${t.id} for ${i.id}`); } catch (e) { fail(e); }
  },
  async reviewDo(el, e, extra = {}) {
    const { pid, id, updated } = el.dataset; const what = el.dataset.do; if (OPS.busy) return; OPS.busy = true;
    try {
      const r = await api('POST', `/api/projects/${pid}/review/${id}`, { decision: what, updated: Number(updated), ...extra });
      // go to the next task in the list as shown, so the queue can be worked through one by one
      const l = $$('.vlist .vrow').map(x => x.getAttribute('href')); const at = l.indexOf(`#/validation/${pid}/${id}`); const next = l[at + 1] || l[at - 1] || `#/validation/${pid}`;
      toast(what === 'validate' ? `${id} validated` : `${id} ${what === 'revise' ? 'sent back for revisions' : 'rejected'}${r.sent ? (/^failed/.test(r.sent) ? `; the agent could not be told (${r.sent.slice(8)})` : '; the agent was told') : ''}`);
      delete OPS.rev[pid + '/' + id]; closeModal(); if (S.proj[pid]) loadProject(pid); location.hash = next; await Promise.all([loadVal(), poll()]); render(true);
    } catch (err) { fail(err); delete OPS.rev[pid + '/' + id]; loadReview(pid, id); } finally { OPS.busy = false; }
  },
  reviewAsk(el) {
    const { pid, id, updated } = el.dataset; const what = el.dataset.do; const t = OPS.rev[pid + '/' + id]?.data?.task; const live = t && S.state.agents.find(a => a.sessionId === t.assignee);
    modal(`<h3>${what === 'revise' ? `Request revisions to ${id}` : `Reject ${id}?`}</h3><form class="form" id="rvform"><p class="muted">${what === 'revise' ? 'The task goes back to In progress.' : 'The task goes back to To do. Its commits and branch are not touched.'} Your note is added to the task.</p>
      <label>${what === 'revise' ? 'What needs to change' : 'Why it is rejected'}<textarea name="note" required></textarea></label>${what === 'revise' && live ? `<label class="chk"><input type="checkbox" name="tell" checked> Send this to ${esc(live.name)}</label>` : what === 'revise' ? '<div class="hint small">Its agent is not running, so nothing is sent. Dispatch an agent from the board to continue.</div>' : ''}
      <div class="acts"><button type="button" class="btn" data-act="closeModal">Cancel</button><button class="btn ${what === 'reject' ? 'danger' : 'pri'}">${what === 'revise' ? 'Request revisions' : 'Reject'}</button></div></form>`);
    $('#rvform').onsubmit = e => { e.preventDefault(); const v = $('#rvform textarea').value.trim(); if (v) OPS_ACT.reviewDo({ dataset: { pid, id, updated, do: what } }, null, { note: v, tell: !!$('#rvform [name=tell]')?.checked }); };
  },
  async showDiff(el) {
    const { project, commit, branch } = el.dataset; modal('<h3>Changes</h3><p class="muted">Loading…</p>', true);
    try {
      const d = await api('GET', `/api/projects/${project}/diff?${commit ? 'commit=' + commit : 'branch=' + encodeURIComponent(branch)}`); const lines = d.patch.split('\n'); const cut = lines.length > 4000;
      const cls = l => /^(\+\+\+|---|index |new file|deleted file|diff )/.test(l) ? 'h' : l[0] === '+' ? 'a' : l[0] === '-' ? 'd' : l[0] === '@' ? 'k' : '';
      modal(`<h3>${commit ? 'Commit ' + esc(commit.slice(0, 8)) : esc(branch)} <span class="cnt">${plural(d.files.length, 'file')}</span></h3><div class="dfl">${d.files.slice(0, 60).map(f => `<div class="mono small"><span class="add">+${f.add ?? '?'}</span> <span class="rem">-${f.del ?? '?'}</span> ${esc(f.file)}</div>`).join('')}</div>
        <pre class="dfp">${lines.slice(0, 4000).map(l => `<span class="${cls(l)}">${esc(l) || ' '}</span>`).join('')}</pre>${cut || d.truncated ? '<div class="muted small">This diff is long, so only the first part is shown.</div>' : ''}<div class="form"><div class="acts"><button class="btn" data-act="closeModal">Close</button></div></div>`, true);
    } catch (e) { closeModal(); fail(e); }
  },
};

if (typeof document !== 'undefined') {
  window.addEventListener('hashchange', () => { OPS.sub = null; });
  // a re-render replaces the controls, so focus goes back to the one in use
  const again = q => { render(true); const n = $(q); if (n) { n.focus({ preventScroll: true }); if (n.type === 'search') n.setSelectionRange(n.value.length, n.value.length); } };
  document.addEventListener('change', e => { const k = e.target.dataset && e.target.dataset.ops; if (k) { opsSet(k, e.target.value); again(`[data-ops="${k}"]`); } });
  document.addEventListener('input', e => { const k = e.target.dataset && e.target.dataset.opsq; if (k) { OPS.f[k] = e.target.value; clearTimeout(OPS.qt); OPS.qt = setTimeout(() => again(`[data-opsq="${k}"]`), 150); } });
}
// Areas that scroll inside the page (board lanes, wide tables) keep their place when the view is rebuilt.
function opsKeep(root) {
  const at = new Map([...root.querySelectorAll('[data-keep]')].map(e => [e.dataset.keep, [e.scrollLeft, e.scrollTop]]));
  return () => { for (const e of root.querySelectorAll('[data-keep]')) { const p = at.get(e.dataset.keep); if (p) { e.scrollLeft = p[0]; e.scrollTop = p[1]; } } };
}
if (typeof module !== 'undefined') module.exports = { stageStats, branchState, issueState, median, valGroups, OPS };
