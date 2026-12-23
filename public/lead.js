// Project Lead: an agent that finds work on a project's board, runs a team of agents to do it and
// reviews the results. leadPanel(projectId) returns the "Project lead" section for the project's
// Overview tab; the handlers below are merged into app.js's ACT table.

const LEAD = { data: {}, at: {}, loading: {}, err: {}, maxPending: {}, maxT: {} }; // maxPending: a +/- limit not yet saved
const LEAD_STATE = {
  working: ['Working', 'var(--status-working)'], background: ['In background', 'var(--status-info)'], waiting: ['Asking', 'var(--status-attention)'], permission: ['Needs you', 'var(--status-attention)'],
  idle: ['Idle', 'var(--status-idle)'], asleep: ['Asleep', 'var(--status-idle)'], starting: ['Starting', 'var(--status-info)'], stopped: ['Stopped', 'var(--text-disabled)'],
};
const LEAD_MODE = {
  manage: ['Manage only', 'Coordinates only: it plans, starts and reviews agents but does not edit files itself. File-editing tools are switched off; it can still run commands, so treat this as a strong rule rather than a sandbox.'],
  'manage+dev': ['Manage + develop', 'Coordinates first, and may also take on development work itself when the team is running smoothly.'],
};
const LEAD_MODELS = [['', 'Default model'], ['opus', 'Opus'], ['sonnet', 'Sonnet'], ['haiku', 'Haiku'], ['fable', 'Fable']];

(function leadCss() {
  if (document.getElementById('lead-css')) return;
  const s = document.createElement('style'); s.id = 'lead-css';
  s.textContent = `
.leadp { padding: 0; }
.leadp .lh { display: flex; align-items: center; gap: var(--s3); padding: var(--s3) var(--s4); }
.leadp .lh .lic { flex: none; display: grid; place-items: center; width: 32px; height: 32px; border: 1px solid var(--border-default); border-radius: var(--radius-medium); color: var(--text-secondary); background: var(--bg-surface); }
.leadp .lh.on .lic { color: var(--accent-text); border-color: color-mix(in srgb, var(--accent-primary) 45%, transparent); }
.leadp .lh .lbl { flex: 1; min-width: 0; }
.leadp .lh .lbl b { font-weight: 500; font-size: var(--fs-panel); }
.leadp .lh .lbl a.an { font-weight: 500; font-size: var(--fs-panel); color: var(--text-primary); text-decoration: none; }
.leadp .lh .lbl a.an:hover { text-decoration: underline; text-decoration-color: var(--border-strong); }
.leadp .lh .lbl .d { color: var(--text-secondary); font-size: var(--fs-meta); margin-top: 2px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.leadp .lh .lbl .d.wrap { white-space: normal; }
.leadp .ctl { display: grid; grid-template-columns: minmax(0, 1.5fr) minmax(0, 1fr) minmax(0, 1fr); border-top: 1px solid var(--border-subtle); }
.leadp .ctl > div { padding: var(--s3) var(--s4); border-right: 1px solid var(--border-subtle); min-width: 0; display: flex; flex-direction: column; gap: 6px; }
.leadp .ctl > div:last-child { border-right: 0; }
.leadp .ctl .seg { align-self: flex-start; }
.leadp .k { font: 500 var(--fs-label)/1.4 var(--font-sans); letter-spacing: .1em; text-transform: uppercase; color: var(--text-tertiary); }
.leadp .ctl .h { color: var(--text-tertiary); font-size: var(--fs-meta); }
.leadp .step { display: inline-flex; align-items: center; gap: var(--s2); }
.leadp .step b { font: 400 var(--fs-metric)/1 var(--font-mono); font-variant-numeric: tabular-nums; min-width: 1.4em; text-align: center; }
.leadp .step .iconbtn { border: 1px solid var(--border-default); font: 500 14px/1 var(--font-mono); }
.leadp .slots { display: flex; gap: 3px; margin-top: 2px; }
.leadp .slots i { flex: 1; max-width: 28px; height: 4px; background: var(--border-default); }
.leadp .slots i.on { background: var(--status-working); }
.leadp .slots i.over { background: var(--status-error); }
.leadp .kb { display: flex; align-items: center; gap: var(--s2); color: var(--text-secondary); font-size: var(--fs-meta); }
.leadp .kb select { height: var(--control-h-sm); font-size: var(--fs-meta); }
.leadp .team { border-top: 1px solid var(--border-subtle); }
.leadp .team .tt { display: flex; align-items: center; gap: var(--s2); padding: var(--s2) var(--s4) 0; }
.leadp .trow { display: grid; grid-template-columns: 6px minmax(110px, 1.1fr) auto minmax(0, 2fr) auto auto auto; align-items: center; gap: var(--s3); padding: 7px var(--s4); border-bottom: 1px solid var(--border-subtle); font-size: var(--fs-body); }
.leadp .trow:last-child { border-bottom: 0; }
.leadp .trow.off { opacity: .55; }
.leadp .trow .who { display: flex; flex-direction: column; min-width: 0; }
.leadp .trow .pm { color: var(--text-tertiary); font: 400 var(--fs-meta)/1.3 var(--font-mono); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.leadp .accts { display: flex; align-items: center; gap: var(--s3); padding: var(--s2) var(--s4); border-top: 1px solid var(--border-subtle); min-width: 0; }
.leadp .accts .v { flex: 1; min-width: 0; color: var(--text-secondary); font-size: var(--fs-meta); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
#modal .leadacc { display: flex; flex-direction: column; gap: var(--s2); }
#modal .leadacc .alist { display: flex; flex-direction: column; gap: 4px; padding: var(--s2) var(--s3); border: 1px solid var(--border-subtle); border-radius: var(--radius-medium); }
#modal .leadacc .alist .why { color: var(--text-tertiary); }
#modal .leadacc select { align-self: flex-start; max-width: 100%; }
.leadp .trow .nm { color: var(--text-primary); text-decoration: none; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 500; }
.leadp .trow .nm:hover { text-decoration: underline; text-decoration-color: var(--border-strong); }
.leadp .trow .det { color: var(--text-secondary); font-size: var(--fs-meta); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.leadp .trow .det em { font-style: normal; color: var(--status-attention); }
.leadp .trow .ago { color: var(--text-tertiary); font: 400 var(--fs-meta) var(--font-mono); }
.leadp .trow .acts { display: flex; gap: 2px; }
.leadp .tempty { padding: var(--s3) var(--s4); color: var(--text-tertiary); font-size: var(--fs-meta); }
.leadp .note { margin: 0 var(--s4) var(--s3); }
.leadp .note.attn { border-left-color: var(--status-attention); }
.leadp .note.err { border-left-color: var(--status-error); }
.leadp .note .nacts { display: flex; gap: var(--s2); margin-top: var(--s2); }
.leadp .intro { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); border-top: 1px solid var(--border-subtle); }
.leadp .intro > div { padding: var(--s3) var(--s4); border-right: 1px solid var(--border-subtle); color: var(--text-secondary); font-size: var(--fs-meta); }
.leadp .intro > div:last-child { border-right: 0; }
.leadp .intro b { display: flex; align-items: center; gap: 6px; color: var(--text-primary); font-weight: 500; font-size: var(--fs-body); margin-bottom: 2px; }
.leadp .intro b .ic { color: var(--text-tertiary); }
#modal .leadsrc .opt { all: unset; cursor: pointer; display: flex; gap: var(--s3); align-items: flex-start; padding: var(--s3); border: 1px solid var(--border-default); border-radius: var(--radius-medium); background: var(--bg-primary); }
#modal .leadsrc { display: grid; grid-template-columns: 1fr 1fr; gap: var(--s2); }
#modal .leadsrc .opt:hover { border-color: var(--border-strong); }
#modal .leadsrc .opt.on { border-color: var(--accent-primary); background: var(--bg-selected); }
#modal .leadsrc .opt b { display: block; color: var(--text-primary); font-weight: 500; font-size: var(--fs-body); }
#modal .leadsrc .opt span { display: block; color: var(--text-tertiary); font-size: var(--fs-meta); font-weight: 400; margin-top: 2px; }
#modal .leadsrc .opt .ic { flex: none; margin-top: 1px; color: var(--text-secondary); }
#modal .leadsrc .opt.on .ic { color: var(--accent-text); }
#modal .leadsrc .opt.dis { opacity: .45; pointer-events: none; }
#modal .leadkb { display: flex; align-items: center; gap: var(--s2); color: var(--text-secondary); font-size: var(--fs-meta); }
#modal .leadkb select { height: var(--control-h-sm); }
@media (max-width: 900px) { .leadp .ctl, .leadp .intro { grid-template-columns: 1fr; } .leadp .ctl > div, .leadp .intro > div { border-right: 0; border-bottom: 1px solid var(--border-subtle); }
  .leadp .trow { grid-template-columns: 6px minmax(0, 1fr) auto auto; } .leadp .trow .det, .leadp .trow .ago { display: none; } }
/* narrow panel (phone, or a slim column): the header's action drops below the text at full width */
.leadp { container-type: inline-size; }
@container (max-width: 520px) { .leadp .accts { flex-wrap: wrap; } .leadp .accts .v { flex-basis: 100%; order: 3; white-space: normal; } .leadp .accts .btn { margin-left: auto; } .leadp .lh { flex-wrap: wrap; } .leadp .lh .lbl { flex: 1 1 calc(100% - 48px); } .leadp .lh > .btn { flex: 1 1 100%; } }
`;
  document.head.appendChild(s);
})();

function leadLoad(pid) {
  if (LEAD.loading[pid]) return LEAD.loading[pid];
  LEAD.loading[pid] = api('GET', `/api/projects/${encodeURIComponent(pid)}/lead`)
    .then(d => { leadKeepPending(pid, d); LEAD.data[pid] = d; LEAD.err[pid] = null; })
    .catch(e => { LEAD.err[pid] = e.message; })
    .finally(() => { LEAD.at[pid] = Date.now(); LEAD.loading[pid] = null; });
  return LEAD.loading[pid];
}
// A reload that lands while a +/- change is waiting to be sent must not show (or send) the old limit.
function leadKeepPending(pid, d) { if (LEAD.maxPending[pid] != null && d && d.lead) d.lead.maxAgents = LEAD.maxPending[pid]; }
async function leadRefresh(pid) { LEAD.at[pid] = 0; await leadLoad(pid); render(true); }
const leadPlain = s => String(s || '').replace(/\*\*|__|`/g, '').replace(/^#+\s*/gm, '');
const leadLed = st => `<span class="led" style="--c:${(LEAD_STATE[st] || LEAD_STATE.idle)[1]}"></span>`;
const leadState = st => { const [l, c] = LEAD_STATE[st] || [st, 'var(--status-idle)']; return `<span class="state" style="--c:${c}">${esc(l)}</span>`; };

// The "Project lead" section for the project Overview tab.
function leadPanel(pid) {
  if (!LEAD.loading[pid] && Date.now() - (LEAD.at[pid] || 0) > 4000) leadLoad(pid).then(() => render());
  const d = LEAD.data[pid];
  const title = (extra = '') => `<h2>Project lead${extra}</h2>`;
  if (!d) return title() + `<div class="panel leadp"><div class="tempty">${LEAD.err[pid] ? 'Couldn\'t load the lead: ' + esc(LEAD.err[pid]) : 'Loading…'}</div></div>`;
  const L = d.lead;
  if (!L) {
    return title() + `<div class="panel leadp">
      <div class="lh"><span class="lic">${ic('user-cog', 18)}</span>
        <div class="lbl"><b>No lead yet</b><div class="d wrap">Appoint an agent to run this project for you. It finds work on the board, starts agents to do it, reviews what they did and keeps the board up to date.</div></div>
        <button class="btn pri" data-act="leadAppoint" data-pid="${esc(pid)}" ${d.hasRoot ? '' : 'disabled title="Set a project folder first"'}>${ic('user-cog', 14)} Appoint a lead</button></div>
      ${localStorage.db_leadintro === 'off' ? '<div class="introt"><button type="button" class="lnk small" data-act="leadIntro">What a lead does</button></div>' : `<div class="intro">
        <div><b>${ic('list-checks', 14)} Finds work</b>Reads tasks, blockers and open bugs, and splits vague work into clear tasks.</div>
        <div><b>${ic('users', 14)} Runs a team</b>Starts and stops agents, each in its own worktree, up to the limit you set.</div>
        <div><b>${ic('eye', 14)} Reviews</b>Checks each result before assigning more. Only you validate tasks.</div>
      </div><div class="introt"><button type="button" class="lnk small" data-act="leadIntro">Hide this explanation</button></div>`}
      ${d.hasRoot ? '' : '<div class="note">Set a folder for this project in Settings first: the lead works from the project folder.</div>'}
    </div>`;
  }
  const running = L.team.filter(m => m.alive); const stopped = L.team.filter(m => !m.alive).slice(0, 4);
  const max = L.maxAgents; const used = L.used;
  const now = L.permission ? `<em>Waiting for your permission:</em> ${esc(L.permission)}`
    : L.current ? (L.state === 'working' ? esc(L.current) : 'Last said: ' + esc(leadPlain(L.current))) : L.alive ? 'Starting up…' : 'Stopped. Send it a message from its chat to resume.';
  const slots = Array.from({ length: Math.max(max, used) }, (_, i) => `<i class="${i < used ? (i >= max ? 'over' : 'on') : ''}"></i>`).join('');
  const pr = (S.state.prods || {})[L.sessionId];
  const pm = m => `${m.providerLabel || 'unknown provider'} · ${m.model || 'default model'}${m.effort ? ' · ' + m.effort : ''}`;
  const row = m => `<div class="trow ${m.alive ? '' : 'off'}">${leadLed(m.state)}
      <span class="who">${m.sessionId ? `<a class="nm" href="#/chat/${esc(m.sessionId)}" title="Open the conversation">${esc(m.name)}</a>` : `<span class="nm">${esc(m.name)}</span>`}
        <span class="pm" title="Account ${esc(m.accountLabel || m.accountId || 'unknown')}: ${esc(pm(m))}">${esc(pm(m))}</span></span>
      ${m.taskId ? `<span class="tag" title="${esc(m.taskTitle || '')}${m.taskStage ? ' · ' + esc(m.taskStage.replace('_', ' ')) : ''}">${esc(m.taskId)}</span>` : '<span></span>'}
      <span class="det" title="${esc(m.permission || m.current || '')}">${m.permission ? `<em>Needs your permission:</em> ${esc(m.permission)}` : m.alive ? esc(leadPlain(m.current) || (m.branch ? 'Branch ' + m.branch : '')) : `Stopped ${m.endedAt ? ago(m.endedAt) + ' ago' : ''}`}</span>
      <span class="ago">${m.alive && m.lastActivity ? ago(m.lastActivity) : ''}</span>
      ${leadState(m.state)}
      <span class="acts">${m.sessionId ? `<a class="iconbtn" href="#/chat/${esc(m.sessionId)}" title="Open chat">${ic('message-square-text', 15)}</a>` : ''}${m.alive ? `<button class="iconbtn danger" data-act="leadStopMember" data-pid="${esc(pid)}" data-sid="${esc(m.sessionId || '')}" data-run="${esc(m.runId || '')}" data-name="${esc(m.name)}" title="Stop this agent">${ic('square', 14)}</button>` : ''}</span></div>`;
  return title(` <span class="cnt">${used} / ${max} agents</span>`) + `<div class="panel leadp">
    <div class="lh on"><span class="lic">${ic('user-cog', 18)}</span>
      <div class="lbl">${L.sessionId ? `<a class="an" href="#/chat/${esc(L.sessionId)}" title="Open the lead's conversation">${esc(L.name)}</a>` : `<b>${esc(L.name)}</b>`}
        <div class="d" title="${esc(L.permission || L.current || '')}">${now}</div></div>
      ${leadState(L.state)}
      ${L.sessionId ? `<a class="btn sm" href="#/chat/${esc(L.sessionId)}">${ic('message-square-text', 14)} Open chat</a>` : ''}
      <button class="btn sm" data-act="leadPause" data-pid="${esc(pid)}" title="${L.paused ? 'Let the lead start agents again' : 'Stop the lead from starting new agents. It keeps reviewing its current team.'}">${ic(L.paused ? 'play' : 'pause', 14)} ${L.paused ? 'Resume' : 'Pause'}</button>
      <button class="btn sm ghost" data-act="leadDismiss" data-pid="${esc(pid)}" title="Remove the lead role">${ic('x', 14)} Dismiss</button></div>
    ${L.paused ? '<div class="note attn">Paused. The lead won\'t start new agents; it keeps reviewing and messaging its current team.</div>' : ''}
    ${!L.alive && L.sessionId ? '<div class="note">The lead\'s process has ended, so it isn\'t watching its team. Message it from its chat to resume it.</div>' : ''}
    ${L.modeMismatch ? `<div class="note attn">${L.mode === 'manage' ? 'File editing was switched back on from the lead\'s chat, so it is not running as manage only.' : 'The lead was made read-only from its chat, so it can\'t develop as manage + develop allows.'}
      <div class="nacts"><button class="btn sm" data-act="leadReapply" data-pid="${esc(pid)}" title="Restarts the lead's process with the mode's permissions. Its conversation is kept.">${ic('rotate-ccw', 14)} Re-apply ${esc(LEAD_MODE[L.mode][0].toLowerCase())}</button>
      <button class="btn sm ghost" data-act="leadMode" data-pid="${esc(pid)}" data-mode="${L.mode === 'manage' ? 'manage+dev' : 'manage'}">Switch to ${esc(LEAD_MODE[L.mode === 'manage' ? 'manage+dev' : 'manage'][0].toLowerCase())}</button></div></div>` : ''}
    <div class="ctl">
      <div><span class="k">Mode</span>
        <div class="seg">${Object.entries(LEAD_MODE).map(([k, [l]]) => `<button class="btn sm ${L.mode === k ? 'on' : ''}" data-act="leadMode" data-pid="${esc(pid)}" data-mode="${k}">${l}</button>`).join('')}</div>
        <div class="h">${esc(LEAD_MODE[L.mode][1])}</div></div>
      <div><span class="k">Agents at once</span>
        <div class="step"><button class="iconbtn" data-act="leadMax" data-pid="${esc(pid)}" data-d="-1" title="Fewer" ${max <= 1 ? 'disabled' : ''}>&minus;</button><b>${max}</b><button class="iconbtn" data-act="leadMax" data-pid="${esc(pid)}" data-d="1" title="More" ${max >= 12 ? 'disabled' : ''}>${ic('plus', 13)}</button></div>
        <div class="slots" title="${used} running">${slots}</div>
        <div class="h">${used} running · ${Math.max(0, max - used)} free${used > max ? ' · over the limit, the lead will stop some' : ''}</div></div>
      <div><span class="k">Keep busy</span>
        <div class="kb"><label class="switch" title="Nudge the lead to look for work when it has been idle"><input type="checkbox" data-lead-keep="${esc(pid)}" ${L.keepBusy ? 'checked' : ''}><i></i></label>
          after <select data-lead-min="${esc(pid)}" ${L.keepBusy ? '' : 'disabled'}>${[...new Set([L.prodMinutes || 60, 60, 90, 120, 180, 240])].sort((x, y) => x - y).map(n => `<option value="${n}" ${(L.prodMinutes || 60) === n ? 'selected' : ''}>${n} min</option>`).join('')}</select> idle</div>
        <div class="kb" style="margin-top:6px"><label class="switch" title="When a team agent's session gets heavy, or the lead's passes about 250k tokens, continue it in a fresh session (same name, folder, branch, task and lead settings) and remove the heavy one"><input type="checkbox" data-lead-fresh="${esc(pid)}" ${L.autoFresh !== false ? 'checked' : ''}><i></i></label> Refresh heavy agents and the lead automatically</div>
        <div class="h">${!L.keepBusy ? 'Off: the lead only acts when an agent reports back or you message it.' : L.prodPaused ? 'Resting: it found no work. It wakes when the board changes.' : pr && pr.count ? `Nudged ${pr.count}× so far.` : 'Checks the board for new work when idle.'}</div></div>
    </div>
    ${leadAccountsRow(pid, L)}
    <div class="team">
      <div class="tt"><span class="k">Team</span></div>
      ${running.length ? running.map(row).join('') : `<div class="tempty">${L.paused ? 'No agents running.' : 'No agents running yet. The lead starts them as it finds work.'}</div>`}
      ${stopped.length ? stopped.map(row).join('') : ''}
    </div>
  </div>`;
}

// ---------------- accounts the lead may start team agents on
// Accounts that can run agents (S.accounts comes from app.js loadAccounts). Loaded once on demand.
function leadRunnable() {
  if (!S.accounts && !LEAD.acctLoading) LEAD.acctLoading = loadAccounts().then(() => render()).finally(() => { LEAD.acctLoading = null; });
  return (S.accounts?.accounts || []).filter(a => a.canRun);
}
// The panel row: shown when there is a choice to make (two or more accounts) or the user made one.
function leadAccountsRow(pid, L) {
  const runnable = leadRunnable();
  if (runnable.length < 2 && !L.accounts) return '';
  const bad = L.accountsUnavailable || [];
  return `<div class="accts"><span class="k">Accounts</span><span class="v" title="${esc(L.accountsText || '')}">${esc(L.accountsText || 'Any available account')}</span>
      <button class="btn sm" data-act="leadAccounts" data-pid="${esc(pid)}" title="Choose which accounts and providers the lead may start agents on">${ic('sliders-horizontal', 14)} Change</button></div>
    ${!L.accountsUsable ? '<div class="note err">None of the accounts the lead may use can run agents right now, so it can\'t start any. Change the accounts, or fix them in Settings.</div>'
      : bad.length ? `<div class="note attn">Not usable right now: ${bad.map(u => `${esc(u.label)} (${esc(u.reason)})`).join('; ')}.</div>` : ''}`;
}
// Form fields for the choice (appoint and change dialogs). cur: { accounts: null | [ids], defaultAccount }.
function leadAccountFields(cur) {
  const all = S.accounts?.accounts || [];
  const runnable = all.filter(a => a.canRun);
  const chosen = Array.isArray(cur.accounts); const sel = new Set(chosen ? cur.accounts : runnable.map(a => a.id));
  const why = a => !a.canRun ? `Dandori can't launch ${a.providerLabel} agents yet` : a.provider === 'openrouter' && !a.hasKey ? 'no key saved' : '';
  return `<div class="leadacc" id="leadAcc">
    <label>Providers this lead may use<div class="seg" style="align-self:flex-start">
      <button type="button" class="btn sm ${chosen ? '' : 'on'}" data-act="leadAccMode" data-v="any">Any available</button>
      <button type="button" class="btn sm ${chosen ? 'on' : ''}" data-act="leadAccMode" data-v="chosen">Chosen accounts</button></div>
      <span class="hint">${chosen ? 'The lead only starts agents on the accounts you tick.' : 'The lead may start agents on any account that can run them, including ones you add later.'}</span></label>
    <div class="alist" ${chosen ? '' : 'hidden'}>${all.map(a => `<label class="chk"><input type="checkbox" data-lead-acc value="${esc(a.id)}" ${sel.has(a.id) && a.canRun ? 'checked' : ''} ${a.canRun ? '' : 'disabled'}><span>${esc(a.label)} · ${esc(a.providerLabel)}${why(a) ? ` <span class="why">(${esc(why(a))})</span>` : ''}</span></label>`).join('')}</div>
    <label>Default account <span class="hint">used when the lead doesn't name one</span><select name="defaultAccount">
      <option value="">Automatic (this computer's Claude login when allowed)</option>
      ${runnable.map(a => `<option value="${esc(a.id)}" ${cur.defaultAccount === a.id ? 'selected' : ''} ${chosen && !sel.has(a.id) ? 'disabled' : ''}>${esc(a.label)} · ${esc(a.providerLabel)}</option>`).join('')}</select></label>
  </div>`;
}
// The form's choice as the API wants it, or a message when it can't be sent.
function leadAccountValue(f) {
  const box = f.querySelector('#leadAcc'); if (!box) return {};
  const chosen = box.querySelector('[data-act=leadAccMode].on').dataset.v === 'chosen';
  const ids = [...box.querySelectorAll('[data-lead-acc]:checked')].map(x => x.value);
  if (chosen && !ids.length) return { error: 'Tick at least one account, or allow any available account.' };
  const def = box.querySelector('[name=defaultAccount]').value;
  return { accounts: chosen ? ids : 'any', defaultAccount: chosen && def && !ids.includes(def) ? '' : def };
}
function leadAccSync() {
  const box = $('#leadAcc'); if (!box) return;
  const chosen = box.querySelector('[data-act=leadAccMode].on').dataset.v === 'chosen';
  const ids = new Set([...box.querySelectorAll('[data-lead-acc]:checked')].map(x => x.value));
  box.querySelector('.alist').hidden = !chosen;
  box.querySelector('.hint').textContent = chosen ? 'The lead only starts agents on the accounts you tick.' : 'The lead may start agents on any account that can run them, including ones you add later.';
  const s = box.querySelector('[name=defaultAccount]');
  for (const o of s.options) if (o.value) o.disabled = chosen && !ids.has(o.value);
  if (s.selectedOptions[0] && s.selectedOptions[0].disabled) s.value = '';
}
function leadAccountsModal(pid) {
  const L = LEAD.data[pid]?.lead; if (!L) return;
  modal(`<h3>Accounts for the lead's agents</h3>
  <p class="muted small" style="margin-top:0">Which accounts and providers ${esc(L.name)} may start team agents on. Agents already running keep their account. The lead sees each account's models and usage, and spreads work across them.</p>
  <div class="form" id="leadAccForm" data-pid="${esc(pid)}">
    ${leadAccountFields(L)}
    <div class="acts"><button type="button" class="btn" data-act="closeModal">Cancel</button><button type="button" class="btn pri" data-act="leadAccountsGo">${ic('check', 14)} Save</button></div>
  </div>`);
}

// ---------------- appoint
function leadAppointModal(pid) {
  const d = LEAD.data[pid] || { candidates: [] }; const proj = projById(pid);
  const cands = d.candidates || []; const def = agentDefaults();
  modal(`<h3>Appoint a project lead</h3>
  <p class="muted small" style="margin-top:0">The lead runs ${esc(proj ? proj.name : 'this project')} for you: it picks well-scoped tasks from the board, starts agents with clear briefs, reviews their results and keeps the board current. You stay in charge: only you validate tasks, and permission prompts still come to you.</p>
  <div class="form" id="leadForm" data-pid="${esc(pid)}">
    <div class="leadsrc">
      <button type="button" class="opt on" data-act="leadSrc" data-v="new">${ic('plus', 16)}<div><b>Start a new agent</b><span>A fresh agent in the project folder, briefed as the lead.</span></div></button>
      <button type="button" class="opt ${cands.length ? '' : 'dis'}" data-act="leadSrc" data-v="promote">${ic('user-cog', 16)}<div><b>Promote an existing agent</b><span>${cands.length ? 'One of this project\'s Dandori agents. It restarts once; its conversation is kept.' : 'No Dandori-run agents in this project yet.'}</span></div></button>
    </div>
    <label data-src="promote" hidden>Agent<select name="sessionId">${cands.map(c => `<option value="${esc(c.sessionId)}">${esc(c.name)} · ${c.alive ? (LEAD_STATE[c.state] || [c.state])[0].toLowerCase() : 'stopped ' + ago(c.at) + ' ago'}</option>`).join('')}</select></label>
    <div class="two">
      <label>Agents at once<input type="number" name="maxAgents" min="1" max="12" value="3" style="width:96px"><span class="hint">The most team agents it may run together. You can change this any time.</span></label>
      <label>Mode<div class="seg" style="align-self:flex-start">${Object.entries(LEAD_MODE).map(([k, [l]]) => `<button type="button" class="btn sm ${k === 'manage' ? 'on' : ''}" data-act="leadModeSel" data-v="${k}">${l}</button>`).join('')}</div>
        <span class="hint" id="leadModeHint">${esc(LEAD_MODE.manage[1])}</span></label>
    </div>
    <div class="two" data-src="new">
      <label>Model <span class="hint">planning and reviewing benefit from a strong model</span><select name="model">${LEAD_MODELS.map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}</select></label>
      <label>Effort<select name="effort">${effortOpts(def.effort)}</select></label>
    </div>
    ${(S.accounts?.accounts || []).filter(a => a.canRun).length > 1 ? leadAccountFields({ accounts: null, defaultAccount: '' }) : ''}
    <div class="leadkb"><label class="switch"><input type="checkbox" name="keepBusy"><i></i></label> Keep it busy: after <select name="prodMinutes">${[60, 90, 120, 180, 240].map(n => `<option value="${n}" ${n === 60 ? 'selected' : ''}>${n} min</option>`).join('')}</select> idle, nudge it to look for more work</div>
    <label>Notes for the lead <span class="hint">optional: priorities, areas to leave alone, how to test</span><textarea name="instructions" placeholder="e.g. Focus on the open bugs first. Run npm test before marking anything tested."></textarea></label>
    <div class="acts"><button type="button" class="btn" data-act="closeModal">Cancel</button><button type="button" class="btn pri" data-act="leadAppointGo">${ic('user-cog', 14)} Appoint lead</button></div>
  </div>`, true);
}

Object.assign(ACT, {
  async leadAppoint(el) { const pid = el.dataset.pid; await Promise.all([leadLoad(pid), S.accounts ? null : loadAccounts()]); leadAppointModal(pid); },
  async leadAccounts(el) { const pid = el.dataset.pid; await loadAccounts(); leadAccountsModal(pid); },
  leadAccMode(el) { const box = $('#leadAcc'); if (!box) return; $$('[data-act=leadAccMode]', box).forEach(b => b.classList.toggle('on', b === el)); leadAccSync(); },
  async leadAccountsGo(el) {
    const f = $('#leadAccForm'); if (!f) return; const pid = f.dataset.pid;
    const v = leadAccountValue(f); if (v.error) return toast(v.error, true);
    el.disabled = true;
    try { const d = await api('PATCH', `/api/projects/${encodeURIComponent(pid)}/lead`, v); leadKeepPending(pid, d); LEAD.data[pid] = d; LEAD.at[pid] = Date.now(); closeModal(); toast('Accounts saved. The lead has been told.'); render(true); }
    catch (e) { el.disabled = false; fail(e); }
  },
  leadSrc(el) {
    const f = $('#leadForm'); if (!f) return;
    $$('.leadsrc .opt', f).forEach(b => b.classList.toggle('on', b === el));
    $$('[data-src]', f).forEach(x => { x.hidden = x.dataset.src !== el.dataset.v; });
  },
  leadModeSel(el) {
    const f = $('#leadForm'); if (!f) return;
    $$('[data-act=leadModeSel]', f).forEach(b => b.classList.toggle('on', b === el));
    $('#leadModeHint').textContent = LEAD_MODE[el.dataset.v][1];
  },
  async leadAppointGo(el) {
    const f = $('#leadForm'); if (!f) return; const pid = f.dataset.pid;
    const v = n => (f.querySelector(`[name=${n}]`) || {}).value;
    const promote = $('.leadsrc .opt.on', f).dataset.v === 'promote';
    const body = { maxAgents: Number(v('maxAgents')) || 3, mode: $('[data-act=leadModeSel].on', f).dataset.v, keepBusy: f.querySelector('[name=keepBusy]').checked,
      prodMinutes: Number(v('prodMinutes')) || 60, instructions: (v('instructions') || '').trim() };
    const acc = leadAccountValue(f); if (acc.error) return toast(acc.error, true); Object.assign(body, acc);
    if (promote) { body.sessionId = v('sessionId'); if (!body.sessionId) return toast('Pick an agent to promote', true); }
    else { body.model = v('model'); body.effort = v('effort'); }
    el.disabled = true; el.textContent = promote ? 'Promoting…' : 'Starting…';
    try {
      const d = await api('POST', `/api/projects/${encodeURIComponent(pid)}/lead`, body);
      leadKeepPending(pid, d); LEAD.data[pid] = d; LEAD.at[pid] = Date.now(); closeModal();
      if (d.warning) toast(d.warning, true);
      else toast(promote ? 'Lead appointed. It restarts once with its new role.' : 'Lead started. It will look at the board and start agents.');
      render(true);
    } catch (e) { el.disabled = false; el.innerHTML = `${ic('user-cog', 14)} Appoint lead`; fail(e); }
  },
  async leadMode(el) {
    const pid = el.dataset.pid; const L = LEAD.data[pid]?.lead; const mode = el.dataset.mode; if (!L || L.mode === mode) return;
    const [label, desc] = LEAD_MODE[mode];
    const ok = await confirmBox(`Switch the lead to ${label.toLowerCase()}?`, `${esc(desc)}<br><br>${L.alive ? 'This restarts the lead\'s process with the new permissions. Its conversation is kept, but whatever it is doing right now stops.' : 'It takes effect the next time the lead runs.'}`, `Switch to ${label.toLowerCase()}`);
    if (!ok) return;
    try { const d = await api('PATCH', `/api/projects/${encodeURIComponent(pid)}/lead`, { mode }); leadKeepPending(pid, d); LEAD.data[pid] = d; LEAD.at[pid] = Date.now(); toast(`Lead switched to ${label.toLowerCase()}`); render(true); } catch (e) { fail(e); }
  },
  async leadMax(el) {
    const pid = el.dataset.pid; const L = LEAD.data[pid]?.lead; if (!L) return;
    const cur = LEAD.maxPending[pid] ?? L.maxAgents;
    const n = Math.max(1, Math.min(12, cur + Number(el.dataset.d))); if (n === cur) return;
    LEAD.maxPending[pid] = n; L.maxAgents = n; render(true); // feels instant; the lead is told about the new limit
    clearTimeout(LEAD.maxT[pid]); LEAD.maxT[pid] = setTimeout(async () => {
      const want = LEAD.maxPending[pid];
      try {
        const d = await api('PATCH', `/api/projects/${encodeURIComponent(pid)}/lead`, { maxAgents: want });
        if (LEAD.maxPending[pid] === want) delete LEAD.maxPending[pid]; // else another click is waiting: keep showing it
        leadKeepPending(pid, d); LEAD.data[pid] = d; LEAD.at[pid] = Date.now();
        toast(`The lead may now run ${want} agent${want === 1 ? '' : 's'} at once`); render(true);
      } catch (e) { if (LEAD.maxPending[pid] === want) delete LEAD.maxPending[pid]; fail(e); leadRefresh(pid); }
    }, 600);
  },
  async leadReapply(el) {
    const pid = el.dataset.pid; const L = LEAD.data[pid]?.lead; if (!L) return;
    try { const d = await api('PATCH', `/api/projects/${encodeURIComponent(pid)}/lead`, { mode: L.mode, reapply: true }); leadKeepPending(pid, d); LEAD.data[pid] = d; LEAD.at[pid] = Date.now(); toast(`${LEAD_MODE[L.mode][0]} re-applied`); render(true); } catch (e) { fail(e); }
  },
  async leadPause(el) {
    const pid = el.dataset.pid; const L = LEAD.data[pid]?.lead; if (!L) return;
    try { const d = await api('PATCH', `/api/projects/${encodeURIComponent(pid)}/lead`, { paused: !L.paused }); leadKeepPending(pid, d); LEAD.data[pid] = d; LEAD.at[pid] = Date.now(); toast(d.lead.paused ? 'Lead paused: it won\'t start new agents' : 'Lead resumed'); render(true); } catch (e) { fail(e); }
  },
  async leadStopMember(el) {
    const pid = el.dataset.pid;
    if (!await confirmBox(`Stop ${el.dataset.name}?`, 'Ends its process and frees a slot for the lead. Its conversation and worktree are kept; the lead is told you stopped it.', 'Stop agent', true)) return;
    try { const d = await api('POST', `/api/projects/${encodeURIComponent(pid)}/lead/team/stop`, { sessionId: el.dataset.sid || undefined, runId: el.dataset.run || undefined }); leadKeepPending(pid, d); LEAD.data[pid] = d; toast('Agent stopped'); setTimeout(() => leadRefresh(pid), 1200); } catch (e) { fail(e); }
  },
  leadDismiss(el) {
    const pid = el.dataset.pid; const L = LEAD.data[pid]?.lead; if (!L) return;
    const n = L.used;
    modal(`<h3>Dismiss the lead?</h3><p class="muted">${esc(L.name)} stops being the project lead: its team tools stop working and it is no longer told about its team. By default nothing is stopped.</p>
      <div class="form" id="leadDis" data-pid="${esc(pid)}">
        <label class="chk"><input type="checkbox" name="stopTeam" ${n ? '' : 'disabled'}> Also stop its ${n ? n + ' running team agent' + (n === 1 ? '' : 's') : 'team agents (none running)'}</label>
        <label class="chk"><input type="checkbox" name="stopLead" ${L.alive ? '' : 'disabled'}> Also stop the lead agent itself</label>
        <div class="acts"><button type="button" class="btn" data-act="closeModal">Cancel</button><button type="button" class="btn danger" data-act="leadDismissGo">Dismiss lead</button></div></div>`);
  },
  async leadDismissGo() {
    const f = $('#leadDis'); const pid = f.dataset.pid;
    clearTimeout(LEAD.maxT[pid]); delete LEAD.maxPending[pid]; // a pending +/- must not reach a dismissed lead
    try { const d = await api('POST', `/api/projects/${encodeURIComponent(pid)}/lead/dismiss`, { stopTeam: f.querySelector('[name=stopTeam]').checked, stopLead: f.querySelector('[name=stopLead]').checked }); leadKeepPending(pid, d); LEAD.data[pid] = d; LEAD.at[pid] = Date.now(); closeModal(); toast('Lead dismissed'); render(true); } catch (e) { fail(e); }
  },
});

document.addEventListener('change', e => {
  const el = e.target;
  if (el.dataset && el.dataset.leadAcc !== undefined) leadAccSync();
  else if (el.dataset && el.dataset.leadKeep) {
    const pid = el.dataset.leadKeep;
    api('PATCH', `/api/projects/${encodeURIComponent(pid)}/lead`, { keepBusy: el.checked }).then(d => { leadKeepPending(pid, d); LEAD.data[pid] = d; LEAD.at[pid] = Date.now(); toast(el.checked ? 'The lead will look for work when idle' : 'Keep busy off'); poll(); }).catch(fail);
  } else if (el.dataset && el.dataset.leadFresh) {
    const pid = el.dataset.leadFresh;
    api('PATCH', `/api/projects/${encodeURIComponent(pid)}/lead`, { autoFresh: el.checked }).then(d => { leadKeepPending(pid, d); LEAD.data[pid] = d; LEAD.at[pid] = Date.now(); toast(el.checked ? 'Heavy agents will continue in fresh sessions' : 'Automatic refresh off'); render(true); }).catch(fail);
  } else if (el.dataset && el.dataset.leadMin) {
    const pid = el.dataset.leadMin;
    api('PATCH', `/api/projects/${encodeURIComponent(pid)}/lead`, { prodMinutes: Number(el.value) }).then(d => { leadKeepPending(pid, d); LEAD.data[pid] = d; LEAD.at[pid] = Date.now(); el.blur(); render(true); }).catch(fail);
  }
});
