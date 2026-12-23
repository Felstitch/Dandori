/* Dandori front-end. Vanilla JS, no build step. */
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const STAGES = ['todo', 'in_progress', 'implemented', 'tested', 'validated'];
const STAGE_LABEL = { todo: 'To do', in_progress: 'In progress', implemented: 'Implemented', tested: 'Tested', validated: 'Validated' };
// agent display states → [label, status colour token]. Waiting means the agent needs the user.
// background: the turn is over but a background task it started (a build, a test run, a long command) is still running
const STATE = { working: ['Working', 'var(--status-working)'], background: ['In background', 'var(--status-info)'], waiting: ['Awaiting input', 'var(--status-attention)'], idle: ['Idle', 'var(--status-idle)'], asleep: ['Asleep', 'var(--status-idle)'], stopped: ['Stopped', 'var(--text-disabled)'] };
const stateOf = a => (a.permRequests || []).length ? ['Awaiting approval', 'var(--status-attention)'] : STATE[a.state] || STATE.idle;
// permission modes: [short label, what it means]. Only bypassPermissions runs every action unasked; it is flagged wherever an agent is shown.
const PERM_MODE = { bypassPermissions: ['No permission checks', 'Runs every action without asking'], auto: ['Auto', 'Approves safe actions, asks about the rest'], acceptEdits: ['Edit files', 'Edits files freely, asks before commands'], plan: ['Plan only', 'Reads and plans, changes nothing'], default: ['Asks first', 'Asks before edits and commands'] };
const permLabel = m => m ? (PERM_MODE[m] || [m])[0] : 'Unknown';
const isBypass = a => !!a && a.permissionMode === 'bypassPermissions';
const permFlag = (a, short) => isBypass(a) ? `<span class="riskflag" title="${a.readOnly ? 'Runs every action without asking; file-editing tools are off' : 'This agent runs every action without asking'}">${ic('shield-alert', 12)}${short ? 'No checks' : 'No permission checks'}</span>` : '';
const S = { expanded: new Set(), state: null, proj: {}, route: { view: 'overview' }, compact: localStorage.db_compact === '1', agentFilter: ({ waiting: 'attention' })[localStorage.db_af] || (['all', 'attention', 'working', 'idle', 'asleep'].includes(localStorage.db_af) ? localStorage.db_af : 'all'), issueFilter: 'open', histProject: '' };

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
// Claude ids read as "Opus 5.5"; other providers' ids are shown as they are
const modelName = m => !m ? '' : !/^(claude-|opus|sonnet|haiku|fable)/i.test(m) ? m : m.replace(/^claude-/, '').replace(/-(\d+)-(\d+).*$/, ' $1.$2').replace(/^./, c => c.toUpperCase());
const projById = id => S.state?.projects.find(p => p.id === id);
const pcolor = id => projById(id)?.color || 'var(--faint)';

function ring(v, color, size = 54) {
  const r = size / 2 - 5, c = 2 * Math.PI * r;
  return `<svg class="ring" width="${size}" height="${size}"><circle cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" style="stroke:var(--border-default)" stroke-width="4"/>
    <circle cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" stroke="${color}" stroke-width="4" stroke-linecap="butt" stroke-dasharray="${c * (v || 0)} ${c}" transform="rotate(-90 ${size / 2} ${size / 2})"/>
    <text x="50%" y="50%" text-anchor="middle" dominant-baseline="central">${Math.round((v || 0) * 100)}%</text></svg>`;
}
function stageBar(counts) {
  const total = STAGES.reduce((a, s) => a + (counts?.[s] || 0), 0);
  if (!total) return `<div class="sbar"></div>`;
  return `<div class="sbar" title="${STAGES.map(s => `${STAGE_LABEL[s]}: ${counts[s] || 0}`).join(' · ')}">${STAGES.map(s => counts[s] ? `<span style="width:${counts[s] / total * 100}%;background:var(--s-${s})"></span>` : '').join('')}</div>`;
}
const legend = () => `<div class="legend">${STAGES.map(s => `<span><i style="background:var(--s-${s})"></i>${STAGE_LABEL[s]}</span>`).join('')}</div>`;
const stageTag = s => `<span class="tag c" style="--c:var(--stage-${s})">${STAGE_LABEL[s]}</span>`;

// ---------------- routing ----------------
function parseRoute() {
  const h = location.hash.replace(/^#\/?/, '').split('/');
  if (h[0] === 'p' && h[1]) return { view: 'project', id: h[1], tab: h[2] || 'overview' };
  if (h[0] === 'chat' && h[1]) return { view: 'chat', sid: h[1] };
  if (h[0] === 'run' && h[1]) return { view: 'run', id: h[1] };
  if (h[0] === 'assistant') return { view: 'assistant', sid: h[1] || null };
  if (h[0] === 'workspace') return { view: 'workspace', id: h[1] || null };
  if (h[0] === 'settings') return { view: 'settings', cat: h[1] || null };
  if (h[0] === 'integrations') return { view: 'setup' };
  return { view: h[0] || 'overview' };
}
// ---------------- app shell: one scroller, a navigation stack and remembered scroll positions ----------------
// Below 840px the phone shell (top bar + bottom tabs) is used and the document scrolls; above it #view scrolls.
// The phone shell is on for every layout profile but desktop (public/layout.js). MQ_MOBILE keeps the shape of a
// MediaQueryList (matches, change events) because the IDE listens to it too.
const MQ_MOBILE = (() => {
  const ls = new Set(); const m = () => document.documentElement.classList.contains('shell-phone');
  let last = m();
  if (window.LAYOUT) LAYOUT.on(() => { const now = m(); if (now !== last) { last = now; for (const f of ls) try { f({ matches: now }); } catch (e) { console.error(e); } } });
  return { get matches() { return m(); }, addEventListener: (t, f) => { if (t === 'change') ls.add(f); }, removeEventListener: (t, f) => ls.delete(f) };
})();
const isMobile = () => MQ_MOBILE.matches;
const scroller = () => isMobile() ? document.scrollingElement : $('#view');
const getScroll = () => scroller().scrollTop;
const setScroll = y => { const el = scroller(); el.scrollTop = y; if (isMobile()) window.scrollTo(0, y); };
// which bottom tab a route belongs to
const TAB_OF = { overview: 'overview', agents: 'agents', chat: 'agents', run: 'agents', projects: 'projects', project: 'projects', workspace: 'projects', pipeline: 'projects', history: 'history', more: 'more', settings: 'more', setup: 'more', assistant: 'more', device: 'more' };
const TAB_ROOT = { overview: '#/', agents: '#/agents', projects: '#/projects', history: '#/history', more: '#/more' };
const tabOf = r => TAB_OF[r.view] || 'more';
const curHash = () => location.hash || '#/';
S.nav = { stack: [curHash()], scroll: {}, tabs: {}, restore: null, tstack: {}, up: false };
window.addEventListener('hashchange', e => {
  document.body.classList.remove('navopen');
  const from = e.oldURL ? (e.oldURL.split('#')[1] ? '#' + e.oldURL.split('#')[1] : '#/') : null; const to = curHash();
  if (from) { S.nav.scroll[from] = getScroll(); const ft = TAB_OF[S.route.view] || 'more'; S.nav.tabs[ft] = { hash: from, y: S.nav.scroll[from] }; }
  // going back to the previous entry restores where the user was; a new page starts at the top
  const st = S.nav.stack; let y = 0;
  if (st.length > 1 && st[st.length - 2] === to) { st.pop(); y = S.nav.scroll[to] || 0; } else { st.push(to); if (st.length > 60) st.shift(); }
  if (S.nav.restore != null) { y = S.nav.restore; S.nav.restore = null; }
  S.route = parseRoute();
  // each tab keeps its own trail, so Back in the top bar goes up within the section
  const ts = S.nav.tstack[tabOf(S.route)] ||= [];
  if (S.nav.up) S.nav.up = false; else if (ts[ts.length - 1] !== to) { ts.push(to); if (ts.length > 40) ts.shift(); } if (!isChatView()) closeChat(); render(true);
  setScroll(y); requestAnimationFrame(() => setScroll(y));
});
// Bottom tabs: switching returns to where that tab was left; tapping the current tab goes to its top level.
function tabGo(tab) {
  const cur = tabOf(S.route);
  if (tab === cur) { if (curHash() === TAB_ROOT[tab]) { scroller().scrollTo({ top: 0, behavior: 'smooth' }); return; } location.hash = TAB_ROOT[tab]; return; }
  S.nav.tabs[cur] = { hash: curHash(), y: getScroll() };
  const saved = S.nav.tabs[tab];
  const target = saved ? saved.hash : TAB_ROOT[tab];
  if (target === curHash()) return;
  S.nav.restore = saved ? saved.y : 0; location.hash = target;
}
// Back in the top bar: the previous page if there is one, otherwise the section's top level.
function goBack() {
  const tab = tabOf(S.route), ts = S.nav.tstack[tab] ||= [];
  if (ts[ts.length - 1] === curHash()) ts.pop();
  const prev = ts[ts.length - 1] || (S.route.view === 'project' && S.route.tab !== 'overview' ? '#/p/' + S.route.id : TAB_ROOT[tab]);
  if (prev === curHash()) return;
  S.nav.up = true; S.nav.restore = S.nav.scroll[prev] || 0; location.hash = prev;
}
// The visible area shrinks when the software keyboard opens; full-height views follow it.
if (window.visualViewport) {
  const vv = window.visualViewport, root = document.documentElement;
  const sync = () => {
    root.style.setProperty('--vvh', vv.height + 'px'); root.style.setProperty('--vvtop', vv.offsetTop + 'px');
    const mb = document.getElementById('mbar'); if (mb) root.style.setProperty('--mbarvis', (mb.offsetHeight ? Math.max(0, mb.getBoundingClientRect().bottom - vv.offsetTop) : 0) + 'px');
    document.body.classList.toggle('kbd', window.innerHeight - vv.height > 120);
    const f = document.querySelector('.cfoot'); if (f) root.style.setProperty('--cfoot-h', f.offsetHeight + 'px');
  };
  vv.addEventListener('resize', sync); vv.addEventListener('scroll', sync); sync();
  document.addEventListener('focusin', () => setTimeout(sync, 50));
}
// While the composer has focus (the software keyboard is usually up), the conversation gives it the room.
const isComposer = el => !!(el && el.matches && el.matches('form[data-form=chat] textarea'));
document.addEventListener('focusin', e => { if (isComposer(e.target)) document.body.classList.add('composing'); });
document.addEventListener('focusout', e => { if (isComposer(e.target)) setTimeout(() => { if (!isComposer(document.activeElement)) document.body.classList.remove('composing'); }, 0); });
if (window.LAYOUT) LAYOUT.on(() => { if (S.state) render(true); });
// Folding or unfolding a phone crosses the 840px line: keep the page and the scroll position, just re-render.
MQ_MOBILE.addEventListener('change', () => { const y = (isMobile() ? $('#view') : document.scrollingElement).scrollTop; render(true); requestAnimationFrame(() => setScroll(y)); });
// The Assistant's conversation lives on the Assistant page; the chat engine serves both.
const asTarget = () => S.route.view !== 'assistant' || S.route.sid === 'new' ? null : (S.route.sid || (S.state && S.state.assistantCurrent) || null);
const isChatView = () => S.route.view === 'chat' || !!asTarget();
const chatSid = () => S.route.view === 'chat' ? S.route.sid : asTarget();

// ---------------- connection: offline marking (this device lost the server; agents keep running) ----------------
function markOffline() {
  if (!S.lostAt) S.lostAt = Date.now(); document.body.classList.add('offline');
  const rc = $('#rConn'); rc.hidden = false; rc.innerHTML = ic('wifi-off', 16); rc.title = 'Offline'; rc.setAttribute('aria-label', 'Offline');
  const m = $('#mConn'); m.hidden = false; m.innerHTML = ic('wifi-off', 14) + '<span>Offline</span>'; m.title = `Can't reach the Dandori server since ${new Date(S.lostAt).toLocaleTimeString()}. Agents keep running; showing what was last loaded. Retrying.`;
  renderStale();
}
// a strip while any account is paused by the usage budget
function renderBudgetBar() {
  const b = S.state && S.state.budget; let el = $('#budgetbar');
  // paused limit groups: an account, or one of its groups (Antigravity: Gemini, Claude & GPT)
  const paused = b ? (b.pausedRows || Object.values(b.accounts || {}).filter(a => a.paused).map(a => ({ label: (a.rows[0] && a.rows[0].label) || a.accountId, liftAt: a.liftAt }))) : [];
  if (!paused.length) { if (el) el.remove(); document.body.classList.remove('budgetpaused'); return; }
  if (!el) { el = document.createElement('div'); el.id = 'budgetbar'; el.setAttribute('role', 'status'); document.body.appendChild(el); }
  document.body.classList.add('budgetpaused');
  const names = paused.map(p => esc(p.label)).join(', ');
  const msg = `Usage budget: ${names} paused until ${esc(fmtWhen(Math.max(...paused.map(a => a.liftAt || 0))))}.`;
  const html = `${ic('pause', 14)}<span title="${msg}">${msg}</span><a class="btn sm" href="#/settings/usage">Details</a>`;
  if (el.innerHTML !== html) el.innerHTML = html;
}
function renderStale() {
  let el = $('#stale');
  if (!S.lostAt) { if (el) el.remove(); document.documentElement.style.removeProperty('--stale-h'); return; }
  if (!el) { el = document.createElement('div'); el.id = 'stale'; el.setAttribute('role', 'status'); document.body.appendChild(el); }
  const t = new Date(S.lostAt).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  const html = `${ic('wifi-off', 14)}<span>This device can't reach Dandori since ${t}. What you see is from then; agents keep running on the PC. Retrying.</span>`;
  if (el.innerHTML !== html) el.innerHTML = html;
  document.documentElement.style.setProperty('--stale-h', el.offsetHeight + 'px');
}
window.addEventListener('resize', () => { const el = $('#stale'); if (el) document.documentElement.style.setProperty('--stale-h', el.offsetHeight + 'px'); });

// ---------------- polling ----------------
async function poll() {
  try {
    const res = await fetch('/api/state'); const j = await res.json().catch(() => ({}));
    if (!res.ok || j.error) throw new Error(j.error || res.statusText);
    S.state = j;
    // served by the service worker from this device's last copy: show it, but as stale
    if (res.headers.get('x-dandori-cache')) { markOffline(); render(); return; }
    $('#live').classList.remove('down'); $('#live span').textContent = 'Service operational'; $('#live').title = 'Connected to the Dandori server';
    const was = S.lostAt; S.lostAt = null; $('#mConn').hidden = true; $('#rConn').hidden = true; document.body.classList.remove('offline'); if (was) { renderStale(); if (isChatView()) chatFetch(false); }
    webNotify(S.state);
    if (S.route.view === 'project') await loadProject(S.route.id);
    if (S.route.view === 'pipeline' && pipePid()) await loadProject(pipePid());
    render();
  } catch (e) {
    // the phone shows that this device lost the server, which is not the same as agents stopping
    markOffline();
    $('#live').classList.add('down'); $('#live span').textContent = 'Disconnected'; $('#live').title = 'Cannot reach the Dandori server. Retrying every few seconds.'; }
}
async function loadProject(id, force) {
  try { const prev = S.proj[id]; const next = await api('GET', `/api/projects/${id}${force ? '?git=force' : ''}`); S.proj[id] = next; trackBoardChanges(id, prev, next); } catch (e) { S.proj[id] = { error: e.message }; }
}

let lastHtml = '';
function render(force) {
  if (!S.state) return;
  renderNav();
  // don't clobber what the user is typing or selecting
  if (S.route.view === 'workspace') return renderWorkspace(); // before the focus guard: Monaco/xterm keep focus
  if (!force && (document.activeElement?.closest('#view') && /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName))) return;
  if (!force && window.getSelection().toString()) return;
  if (!force && document.querySelector('.dragging')) return;
  if (S.route.view === 'chat' && (S.state.assistant || []).includes(S.route.sid)) { location.replace(`#/assistant/${S.route.sid}`); return; }
  const v = S.route.view;
  if (v === 'workspace') return renderWorkspace();
  if (wsMounted) unmountWorkspace();
  const html = v === 'chat' ? viewChat() : v === 'run' ? viewRun() : v === 'pipeline' ? viewPipeline() : v === 'agents' ? viewAgents() : v === 'project' ? viewProject() : v === 'history' ? viewHistory() : v === 'setup' ? viewSetup() : v === 'attention' && window.viewAttention ? window.viewAttention() : v === 'settings' ? viewSettings() : v === 'assistant' ? viewAssistant() : v === 'projects' ? viewProjects() : v === 'more' ? viewMore() : v === 'device' ? (window.DEVICE ? DEVICE.view() : '<div class="muted">Loading…</div>') : viewOverview();
  if (html !== lastHtml || force) { const vw = $('#view'); const y = vw.scrollTop; vw.innerHTML = html; lastHtml = html; if (!force) vw.scrollTop = y; afterRender(); }
}
// IDE mode: the workspace owns #view while its route is active (public/workspace.js).
let wsMounted = null;
function renderWorkspace() {
  const vw = $('#view'); const pid = S.route.id || null;
  if (!S.state.app?.ideMode || !window.WS) {
    if (wsMounted) unmountWorkspace();
    const html = `<div class="head"><div><h1>Workspace</h1><div class="sub">IDE mode</div></div></div><div class="empty"><b>${window.WS ? 'IDE mode is off' : 'The workspace is not available'}</b>${window.WS ? 'IDE mode adds a code editor, file explorer, terminal and search that are aware of your agents. Turn it on when you want it; everything else stays the same.' : 'This build does not include the workspace.'}
      ${window.WS ? '<div style="margin-top:12px"><button class="btn pri" data-act="enableIde">Turn on IDE mode</button></div>' : ''}</div>`;
    if (html !== lastHtml) { vw.innerHTML = html; lastHtml = html; }
    return;
  }
  if (wsMounted && (wsMounted.pid === pid || !pid || (wsMounted.resolved && wsMounted.resolved === pid))) { if (pid) wsMounted.resolved = pid; return; } // same project: keep editors and terminals
  if (wsMounted) unmountWorkspace();
  vw.innerHTML = ''; lastHtml = ''; vw.classList.add('ws-full');
  wsMounted = { pid, resolved: pid }; try { const r = WS.mount(vw, { projectId: pid }); if (r && typeof r === 'string') wsMounted.resolved = r; } catch (e) { fail(e); }
}
function unmountWorkspace() { try { window.WS && WS.unmount(); } catch {} wsMounted = null; $('#view').classList.remove('ws-full'); $('#view').innerHTML = ''; lastHtml = ''; }

// ---------------- shell ----------------
const APPEAR_DEFAULT = { collapsed: false, density: 'normal', motion: 'system', accent: 'normal', theme: 'iron', grid: 'normal', scale: 100, board: 'expanded', sidebar: 0 };
const appearance = () => ({ ...APPEAR_DEFAULT, ...(JSON.parse(localStorage.db_appearance || '{}')) });
function setAppearance(patch) {
  const a = { ...appearance(), ...patch }; localStorage.db_appearance = JSON.stringify(a); const h = document.documentElement;
  h.classList.toggle('nav-collapsed', !!a.collapsed); h.classList.toggle('density-compact', a.density === 'compact'); h.classList.toggle('density-comfortable', a.density === 'comfortable');
  if (a.sidebar) h.style.setProperty('--sidebar-w', a.sidebar + 'px'); else h.style.removeProperty('--sidebar-w');
  h.classList.toggle('reduce-motion', a.motion === 'reduce'); h.classList.toggle('accent-low', a.accent === 'low'); h.classList.toggle('theme-graphite', a.theme === 'graphite');
  h.classList.remove('grid-dense', 'grid-wide'); if (a.grid !== 'normal') h.classList.add('grid-' + a.grid);
  h.style.zoom = a.scale && a.scale !== 100 ? a.scale / 100 : ''; h.style.setProperty('--zoom', (a.scale || 100) / 100);
  if (window.refreshCollapseIcon) refreshCollapseIcon();
  syncTitleBar();
  return a;
}
// desktop app: native window buttons follow the theme (electron/preload.js)
function syncTitleBar() {
  if (!window.dandoriApp) return;
  const cs = getComputedStyle(document.documentElement); const v = n => cs.getPropertyValue(n).trim();
  try { dandoriApp.setTitleBarColors(v('--bg-secondary'), v('--text-secondary')); } catch {}
}
const navClosed = () => JSON.parse(localStorage.db_navsec || '{}');
function initShell() {
  for (const a of $$('#mainNav a[data-ic]')) a.insertAdjacentHTML('afterbegin', ic(a.dataset.ic, 16));
  $('#brandMark').innerHTML = BRAND.mark(18); $('#addProj').innerHTML = ic('plus', 14); $('#gear').innerHTML = ic('settings', 16);
  $('#launchBtn').insertAdjacentHTML('afterbegin', ic('plus', 15)); $('#launchBtn').title = 'New agent (Ctrl+Alt+N)'; $('#mAssist').innerHTML = ic('message-square-text', 20);
  $('#mtitle').innerHTML = BRAND.mark(16) + '<span>dandori</span>';
  const setCollapseIcon = () => { const c = document.documentElement.classList.contains('nav-collapsed'); $('#collapseBtn').innerHTML = ic(c ? 'panel-left-open' : 'panel-left-close', 16); $('#collapseBtn').title = c ? 'Expand sidebar' : 'Collapse sidebar'; };
  setCollapseIcon(); window.refreshCollapseIcon = setCollapseIcon;
  $('#collapseBtn').addEventListener('click', () => { setAppearance({ collapsed: !appearance().collapsed }); setCollapseIcon(); });
  for (const sec of $$('.navsec[data-sec]')) {
    const btn = sec.querySelector('.nst'); btn.insertAdjacentHTML('afterbegin', ic('chevron-down', 12, 'chev'));
    const apply = () => { const closed = !!navClosed()[sec.dataset.sec]; btn.setAttribute('aria-expanded', !closed); sec.classList.toggle('closed', closed); sec.nextElementSibling.hidden = closed; };
    apply();
    sec.addEventListener('click', e => { if (e.target.closest('button:not(.nst)')) return; const n = navClosed(); n[sec.dataset.sec] = !n[sec.dataset.sec]; localStorage.db_navsec = JSON.stringify(n); apply(); });
  }
  $('#navFilterBox').insertAdjacentHTML('afterbegin', ic('search', 14));
  $('#navFilter').addEventListener('input', () => S.state && renderNav());
  $('#navFilter').addEventListener('keydown', e => { if (e.key === 'Escape' && e.target.value) { e.stopPropagation(); e.target.value = ''; renderNav(); } else if (e.key === 'Enter') { const a = $('#projNav a, #agentNav a'); if (a) location.hash = a.getAttribute('href'); } });
  $('#nestBtn').addEventListener('click', () => { localStorage.db_navnest = navNested() ? '0' : '1'; renderNav(); });
  $('#usageHd').addEventListener('click', () => { const n = navClosed(); n.usage = !n.usage; localStorage.db_navsec = JSON.stringify(n); renderUsageNav(); });
  initNavResize();
  $('#cmdk').addEventListener('click', () => window.PALETTE && PALETTE.open());
  for (const a of $$('#tabbar a[data-ic]')) { a.insertAdjacentHTML('afterbegin', ic(a.dataset.ic, 20)); a.addEventListener('click', e => { e.preventDefault(); tabGo(a.dataset.tab); }); }
  $('#mBack').innerHTML = ic('arrow-left', 22); $('#mBack').addEventListener('click', goBack);
  // the edge rail's top group mirrors the top bar (shown instead of it in rail profiles)
  $('#rBack').innerHTML = ic('arrow-left', 20); $('#rBack').addEventListener('click', goBack);
  $('#rAssist').innerHTML = ic('message-square-text', 20); $('#rLaunch').innerHTML = ic('plus', 20); $('#rLaunch').addEventListener('click', () => ACT.launch && ACT.launch({ dataset: {} }));
  $('#mLaunch').innerHTML = ic('plus', 22); $('#mLaunch').addEventListener('click', () => ACT.launch && ACT.launch({ dataset: {} }));
}
// the sidebar's right edge: drag, or arrow keys when focused; the width is kept on this device
function initNavResize() {
  const el = $('#navResize'), root = document.documentElement; const clamp = w => Math.round(Math.max(200, Math.min(420, w)));
  const width = () => Math.round(parseFloat(getComputedStyle(root).getPropertyValue('--sidebar-w')) || 248);
  const show = w => { root.style.setProperty('--sidebar-w', w + 'px'); el.setAttribute('aria-valuenow', w); };
  el.setAttribute('aria-valuenow', width());
  el.addEventListener('pointerdown', e => {
    e.preventDefault(); el.setPointerCapture(e.pointerId); const x0 = e.clientX, w0 = width(), z = (appearance().scale || 100) / 100; let w = w0;
    root.classList.add('nav-resizing'); el.classList.add('on');
    const move = ev => { w = clamp(w0 + (ev.clientX - x0) / z); show(w); };
    const up = () => { el.removeEventListener('pointermove', move); root.classList.remove('nav-resizing'); el.classList.remove('on'); if (w !== w0) setAppearance({ sidebar: w }); };
    el.addEventListener('pointermove', move); el.addEventListener('lostpointercapture', up, { once: true });
  });
  el.addEventListener('dblclick', () => { setAppearance({ sidebar: 0 }); el.setAttribute('aria-valuenow', width()); });
  el.addEventListener('keydown', e => {
    const d = { ArrowLeft: -16, ArrowRight: 16 }[e.key]; if (!d && e.key !== 'Home') return; e.preventDefault();
    if (e.key === 'Home') setAppearance({ sidebar: 0 }); else setAppearance({ sidebar: clamp(width() + d) }); el.setAttribute('aria-valuenow', width());
  });
}
// ---------- agents peek (phones): a tab on the left edge slides out the sidebar's agent list ----------
function renderPeek(ah, list) {
  const btn = $('#peekBtn'); if (!btn) return;
  const need = list.filter(x => x.perm || x.state === 'waiting').length, work = list.filter(x => x.state === 'working').length;
  // the agents panel (a quick switcher that slides in from the edge); the robot icon stays for the Agents section
  const bh = ic(document.documentElement.classList.contains('rail-left') ? 'panel-left-open' : 'panel-right-open', 18) + (need ? `<b class="pk attn">${need}</b>` : work ? `<b class="pk">${work}</b>` : '');
  if (btn.innerHTML !== bh) btn.innerHTML = bh;
  // the same control as a dedicated button in the edge rail (rail profiles)
  const rb = $('#rPeek'); if (rb) { if (rb.innerHTML !== bh) rb.innerHTML = bh; rb.title = btn.title; rb.setAttribute('aria-label', btn.title); }
  btn.title = `Agents: ${work} working${need ? `, ${need} need you` : ''}`; btn.setAttribute('aria-label', btn.title);
  S.peekHtml = ah; const box = $('#peek .peekl'); if (box && box.innerHTML !== ah) box.innerHTML = ah;
}
function openPeek() {
  const el = $('#peek');
  el.innerHTML = `<div class="pbk" data-peek-close></div><aside class="ppanel" role="dialog" aria-modal="true" aria-label="Agents">
    <div class="phead"><b>Agents</b><a class="btn sm ghost" href="#/agents">All agents</a><button type="button" class="iconbtn" data-peek-close title="Close" aria-label="Close">${ic('x', 18)}</button></div>
    <nav class="agentnav peekl">${S.peekHtml || ''}</nav></aside>`;
  el.hidden = false; document.body.classList.add('peekopen');
  if (!history.state || !history.state.peek) history.pushState({ peek: 1 }, '');
  requestAnimationFrame(() => el.classList.add('on'));
}
function closePeek(fromPop) {
  const el = $('#peek'); if (el.hidden) return;
  el.classList.remove('on'); el.hidden = true; el.innerHTML = ''; document.body.classList.remove('peekopen');
  if (!fromPop && history.state && history.state.peek) history.back();
}
$('#peekBtn').addEventListener('click', openPeek); $('#rPeek').addEventListener('click', openPeek);
window.addEventListener('popstate', () => { if (!$('#peek').hidden) closePeek(true); });
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('#peek').hidden) closePeek(); });
$('#peek').addEventListener('click', e => {
  if (e.target.closest('[data-peek-close]')) { closePeek(); return; }
  const a = e.target.closest('a[href^="#"]'); if (!a) return;
  // leave the panel's history entry, then open the agent, so Back returns to the page underneath
  e.preventDefault(); const href = a.getAttribute('href'); closePeek(true); location.replace(href);
});

// The phone shell: top bar title and back button, tab selection and badges, and an offline marker.
const TOP_LEVEL = new Set(['overview', 'agents', 'projects', 'history', 'more']);
function renderMobileShell() {
  const st = S.state, r = S.route, tab = tabOf(r);
  for (const a of $$('#tabbar a')) { const on = a.dataset.tab === tab; a.classList.toggle('on', on); if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); }
  const top = TOP_LEVEL.has(r.view);
  $('#mBack').hidden = top; $('#rBack').hidden = top;
  let title = CRUMB[r.view] || r.view;
  if (r.view === 'project') title = projById(r.id)?.name || 'Project';
  else if (r.view === 'chat') { const a = st.agents.find(x => x.sessionId === r.sid); title = a ? a.name : (st.labels || {})[r.sid] || 'Conversation'; }
  else if (r.view === 'workspace') title = (r.id && projById(r.id)?.name) || 'Workspace';
  const th = top ? BRAND.mark(16) + '<span>dandori</span>' : `<span>${esc(title)}</span>`;
  if ($('#mtitle').innerHTML !== th) $('#mtitle').innerHTML = th;
  $('#mtitle').setAttribute('href', TAB_ROOT[tab]);
  const high = st.attention.filter(a => a.level === 'high').length;
  const waiting = st.agents.filter(a => a.state === 'waiting' || (a.permRequests || []).length).length;
  const su = st.setup; const setupBad = !su.hookInstalled || !su.mcpInstalled || su.claude.auth.ok === false || !su.claude.bin;
  $('#tAttn').textContent = high || ''; $('#tAttn').title = high ? `${high} need attention` : '';
  $('#tAgents').textContent = waiting || ''; $('#tAgents').title = waiting ? `${waiting} awaiting you` : '';
  $('#tMore').textContent = setupBad ? '!' : ''; $('#tMore').title = setupBad ? 'Integrations need attention' : '';
  // full-screen tasks (a conversation, the IDE) hide the tabs to give the screen to the work
  document.body.classList.toggle('immersive', r.view === 'chat' || r.view === 'run' || r.view === 'workspace' || (r.view === 'assistant' && !!asTarget()));
}
// ---------- update banner: shown only when a newer release exists; never forced ----------
function renderUpdateBar() {
  const el = $('#updbar'); const u = S.state.update; let html = '';
  const inst = u && u.install;
  if (inst && inst.phase === 'downloading') html = `<span>${ic('refresh-cw', 13)}Downloading v${esc(inst.version)}${inst.total ? ` · ${Math.round(inst.received / inst.total * 100)}%` : ''}</span>`;
  else if (inst && inst.phase === 'installing') html = `<span>${ic('refresh-cw', 13)}Installing v${esc(inst.version)}. Dandori will reopen; your agents keep running.</span>`;
  else if (u && u.enabled && u.available && u.latest && localStorage.db_upd_dismissed !== u.latest.version) {
    const canInstall = u.latest.canInstall && !S.state.client?.remote;
    html = `<span>${inst && inst.phase === 'error' ? `Update failed: ${esc(inst.error)}` : `A newer version is available: <b>v${esc(u.latest.version)}</b>`}</span>
      ${canInstall ? `<button class="btn sm pri" data-act="updateInstall" title="Download and install v${esc(u.latest.version)}; Dandori restarts, agents keep running">${inst && inst.phase === 'error' ? 'Try again' : 'Update'}</button>` : `<a class="btn sm" href="${esc(u.latest.url)}" target="_blank" rel="noopener">Download</a>`}
      <a class="btn sm ghost" href="${esc(u.latest.url)}" target="_blank" rel="noopener">What's new</a>
      <button class="iconbtn" data-act="updateDismiss" data-v="${esc(u.latest.version)}" title="Hide until the next version">${ic('x', 14)}</button>`;
  }
  if (el.innerHTML !== html) el.innerHTML = html;
  el.hidden = !html;
}
const CRUMB = { device: 'Device info', projects: 'Projects', more: 'More', overview: 'Overview', assistant: 'Assistant', agents: 'Agents', pipeline: 'Pipeline', history: 'History', setup: 'Integrations', attention: 'Attention', settings: 'Settings', workspace: 'Workspace', chat: 'Agents', run: 'Agents' };
function renderCrumbs() {
  // [label, link]; the last one is where you are
  const r = S.route; const parts = [['dandori', '#/']];
  if (r.view === 'project') { const p = projById(r.id); parts.push([p ? p.name : r.id, `#/p/${r.id}`], [r.tab === 'settings' ? 'Project settings' : (TABS.find(t => t[0] === r.tab) || [0, 'Overview'])[1]]); }
  else if (r.view === 'chat') { const a = S.state.agents.find(x => x.sessionId === r.sid), p = a && projById(a.projectId); parts.push(['Agents', '#/agents']); if (p) parts.push([p.name, `#/p/${p.id}`]); parts.push([a ? a.name : (S.state.labels || {})[r.sid] || 'Conversation']); }
  else if (r.view === 'settings') { const c = SET_CATS.find(x => x[0] === r.cat); parts.push(['Settings', '#/settings']); if (c) parts.push([c[1]]); }
  else parts.push([CRUMB[r.view] || r.view]);
  const html = parts.map(([p, h], i) => i === parts.length - 1 ? `<b title="${esc(p)}">${esc(p)}</b>` : `<a href="${esc(h)}">${esc(p)}</a>`).join(ic('chevron-right', 12));
  if ($('#crumbs').innerHTML !== html) $('#crumbs').innerHTML = html;
}
// which sidebar groups are open, kept on this device
const navOpen = (key, dflt) => { const v = JSON.parse(localStorage.db_navopen || '{}')[key]; return v === undefined ? dflt : v; };
const navNested = () => localStorage.db_navnest === '1';
function renderNav() {
  const st = S.state;
  const navV = S.route.view === 'chat' && (st.assistant || []).includes(S.route.sid) ? 'assistant' : S.route.view;
  $$('#nav nav a[data-v]').forEach(a => a.classList.toggle('on', a.dataset.v === navV));
  $('#gear').classList.toggle('on', S.route.view === 'settings');
  const ide = !!st.app?.ideMode; $('#navWorkspace').hidden = !ide; $('#idebadge').hidden = !ide;
  if (st.version) $('#ver').textContent = 'v' + st.version.replace(/\.0$/, '');
  renderUsageNav(); renderCrumbs(); renderUpdateBar(); renderMobileShell(); renderBudgetBar();
  const high = st.attention.filter(a => a.level === 'high').length;
  // the Attention page has its own entry (and takes the badge) once this build includes it
  const hasAttn = typeof window.viewAttention === 'function'; $('#navAttention').hidden = !hasAttn; $('#navAttn').textContent = hasAttn ? '' : high || ''; $('#navAttn2').textContent = high || ''; $('#navAttn').title = $('#navAttn2').title = high ? `${high} urgent` : '';
  const risky = st.agents.filter(isBypass); const rb = $('#riskbadge'); rb.hidden = !risky.length;
  if (risky.length) { const h = ic('shield-alert', 14) + `${risky.length} without permission checks`; if (rb.innerHTML !== h) rb.innerHTML = h; rb.title = 'Runs every action without asking: ' + risky.map(a => a.name).join(', '); }
  const busy = st.agents.filter(a => a.state === 'working').length; const waiting = st.agents.filter(a => a.state === 'waiting').length;
  $('#navBusy').textContent = busy || ''; $('#navBusy').title = `${busy} working, ${waiting} awaiting input`;
  const su = st.setup; $('#navSetup').textContent = (!su.hookInstalled || !su.mcpInstalled || su.claude.auth.ok === false || !su.claude.bin) ? '!' : '';
  const q = ($('#navFilter').value || '').trim().toLowerCase(), hit = t => !q || String(t || '').toLowerCase().includes(q); const nest = navNested();
  const grpBtn = (key, label, n, dflt) => `<button type="button" class="navgrp" data-act="navGroup" data-key="${esc(key)}" data-open="${q || navOpen(key, dflt) ? 1 : 0}" aria-expanded="${!!(q || navOpen(key, dflt))}">${ic('chevron-down', 12, 'chev')}<span class="nm">${esc(label)}</span><span class="cnt">${n}</span></button>`;
  const projRow = p => `<a href="#/p/${p.id}" class="proj ${S.route.view === 'project' && S.route.id === p.id ? 'on' : ''}" style="--c:${p.color}" title="${esc(p.name)} · ${pct(p.metrics.completion)} complete"><i class="sq"></i><span class="nm">${esc(p.name)}</span><span class="pinb ${p.pinned ? 'on' : ''}" role="button" tabindex="0" data-act="pinProject" data-id="${p.id}" title="${p.pinned ? 'Unpin' : 'Pin to the top'}" aria-label="${p.pinned ? 'Unpin' : 'Pin to the top'} ${esc(p.name)}">${ic('pin', 12)}</span><span class="pc">${pct(p.metrics.completion)}</span><span class="pbar"><i style="width:${Math.round(p.metrics.completion * 100)}%"></i></span></a>`;
  const live = st.agents.map(a => ({ sid: a.sessionId, name: a.name, work: a.work, state: a.state, at: Math.max(a.lastActivity || 0, a.statusSince || 0), perm: (a.permRequests || []).length, pc: a.projectId, role: a.role, bypass: isBypass(a) }));
  const seen = new Set(live.map(x => x.sid));
  const stopped = (st.runs || []).filter(r => !r.alive && r.sessionId && !seen.has(r.sessionId) && (seen.add(r.sessionId) || true))
    .map(r => ({ sid: r.sessionId, name: (st.labels || {})[r.sessionId] || r.name, state: 'stopped', at: r.endedAt || r.startedAt || 0, pc: r.projectId }));
  // those needing the user first, then working, then the rest by recency
  const rank = x => x.perm || x.state === 'waiting' ? 0 : x.state === 'working' ? 1 : x.state === 'background' ? 1.5 : x.state === 'idle' ? 2 : 3;
  // pinned agents keep a fixed place at the top, in the order they were pinned; the rest sort by what needs you
  const pins = st.pins || {};
  const list = live.concat(stopped).sort((x, y) => (pins[x.sid] ? 0 : 1) - (pins[y.sid] ? 0 : 1) || (pins[x.sid] && pins[y.sid] ? pins[x.sid] - pins[y.sid] : rank(x) - rank(y) || y.at - x.at));
  const agentRow = x => `<a href="#/chat/${x.sid}" class="${S.route.view === 'chat' && S.route.sid === x.sid ? 'on' : ''} st-${x.perm ? 'waiting' : x.state}" title="${esc(x.name)}: ${x.perm ? 'awaiting approval' : (STATE[x.state] || STATE.idle)[0].toLowerCase()}${x.pc ? ' · ' + esc(projById(x.pc)?.name || '') : ''}${x.work ? ' · working on ' + esc(x.work.taskId + ' ' + x.work.title) : ''}">
      <i class="led" style="--c:${x.perm ? 'var(--status-attention)' : (STATE[x.state] || STATE.idle)[1]}"></i><span class="nm">${esc(x.name)}</span><span class="pinb ${pins[x.sid] ? 'on' : ''}" role="button" tabindex="0" data-act="pinAgent" data-sid="${x.sid}" title="${pins[x.sid] ? 'Unpin' : 'Pin to the top'}" aria-label="${pins[x.sid] ? 'Unpin' : 'Pin to the top'} ${esc(x.name)}">${ic('pin', 12)}</span>${x.bypass ? `<span class="navrisk" role="img" title="No permission checks: runs every action without asking" aria-label="No permission checks">${ic('shield-alert', 13)}</span>` : ''}${x.role === 'lead' ? '<span class="flag" style="color:var(--status-info)" title="Project lead">LEAD</span>' : ''}${x.perm ? '<span class="flag">APPROVE</span>' : x.state === 'waiting' ? '<span class="flag">INPUT</span>' : `<span class="pc">${ago(x.at)}</span>`}</a>`;
  // pinned, then everything that is running, then two groups that start closed: asleep and stopped
  const pname = x => projById(x.pc)?.name || '';
  const agentList = (l, empty) => {
    const pin = l.filter(x => pins[x.sid]), rest = l.filter(x => !pins[x.sid]); const quiet = x => !x.perm && (x.state === 'asleep' || x.state === 'stopped');
    const grp = (k, label) => { const g = rest.filter(x => quiet(x) && x.state === k); return g.length ? grpBtn(k, label, g.length, false) + (q || navOpen(k, false) ? g.map(agentRow).join('') : '') : ''; };
    const main = rest.filter(x => !quiet(x)).map(agentRow).join('') + grp('asleep', 'Asleep') + grp('stopped', 'Stopped');
    return (pin.map(agentRow).join('') + (pin.length && main ? '<div class="navsep" role="separator"></div>' : '') + main) || `<div class="navempty">${empty}</div>`;
  };
  const shown = list.filter(x => hit(x.name) || hit(pname(x)));
  const nested = x => nest && x.pc && projById(x.pc) && !pins[x.sid] && x.state !== 'stopped';
  const kids = p => shown.filter(x => nested(x) && x.pc === p.id);
  const projBlock = p => { const k = kids(p); return projRow(p) + (k.length ? grpBtn('p:' + p.id, 'Agents', k.length, true) + (q || navOpen('p:' + p.id, true) ? `<div class="navnest">${k.map(agentRow).join('')}</div>` : '') : ''); };
  const ps = st.projects.filter(p => hit(p.name) || hit(p.group) || kids(p).length);
  const pinnedP = ps.filter(p => p.pinned).sort((x, y) => x.pinned - y.pinned), restP = ps.filter(p => !p.pinned);
  const groups = [...new Set(restP.map(p => p.group).filter(Boolean))].sort((x, y) => x.localeCompare(y)), loose = restP.filter(p => !p.group);
  const html = (pinnedP.map(projBlock).join('') + (pinnedP.length && restP.length ? '<div class="navsep" role="separator"></div>' : '')
    + groups.map(g => { const m = restP.filter(p => p.group === g); return grpBtn('g:' + g, g, m.length, true) + (q || navOpen('g:' + g, true) ? m.map(projBlock).join('') : ''); }).join('')
    + (groups.length && loose.length ? '<div class="navsep" role="separator"></div>' : '') + loose.map(projBlock).join('')) || `<div class="navempty">${st.projects.length ? 'No projects match' : 'No projects yet'}</div>`;
  if ($('#projNav').innerHTML !== html) $('#projNav').innerHTML = html;
  const ah = agentList(shown.filter(x => !nested(x)), q ? 'No agents match' : nest && list.length ? 'All agents are under their projects' : 'No agents');
  if ($('#agentNav').innerHTML !== ah) $('#agentNav').innerHTML = ah;
  const nb = $('#nestBtn'); nb.setAttribute('aria-pressed', nest); nb.title = nest ? 'List agents separately' : 'Show agents under their projects'; nb.setAttribute('aria-label', nb.title); const ni = ic(nest ? 'rows-3' : 'workflow', 14); if (nb.innerHTML !== ni) nb.innerHTML = ni;
  renderPeek(nest || q ? list.map(agentRow).join('') || '<div class="navempty">No agents</div>' : ah, list);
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
  const needYou = ag.filter(a => a.state === 'waiting' || (a.permRequests || []).length).length;
  const heavy = ag.filter(a => a.health?.suggestFresh && a.state !== 'asleep' && !a.replacedBy).length;
  if (!discoverCache) { discoverCache = []; api('GET', '/api/discover').then(d => { discoverCache = d; render(true); }).catch(() => {}); }
  return `<div class="head"><div><h1>Overview</h1><div class="sub">${st.projects.length} projects · ${ag.length} agents · ${st.attentionTotal ?? st.attention.length} items need attention${st.cpu && st.cpu.on && st.cpu.cpu != null ? ` · agents using ${Math.round(st.cpu.cpu)}% CPU (limit ${st.cpu.limit}%)` : ''}</div></div><div class="grow"></div>
    <button class="btn" data-act="addProject">${ic('plus', 14)}Project</button></div>
  <div class="kpis">
    <div class="kpi"><div class="l">Working</div><div class="v ${cnt('working') ? 'work' : ''}">${cnt('working')}</div><div class="s">${cnt('background') ? cnt('background') + ' in background · ' : ''}${cnt('idle')} idle · ${cnt('asleep')} asleep</div></div>
    <div class="kpi"><div class="l">Need you</div><div class="v ${needYou ? 'attn' : ''}">${needYou}</div><div class="s">approvals and questions</div></div>
    <div class="kpi"><div class="l">Handovers due</div><div class="v">${heavy}</div><div class="s">sessions getting heavy</div></div>
    <div class="kpi"><div class="l">Work left</div><div class="v">${hrs(totalRemaining)}</div><div class="s">estimated, all projects</div></div>
    <div class="kpi"><div class="l">Open bugs</div><div class="v ${bugs ? 'alert' : ''}">${bugs}</div><div class="s">${st.projects.reduce((a, p) => a + p.metrics.openDebt, 0)} debt items</div></div>
    <div class="kpi"><div class="l">Conflicts</div><div class="v ${conflicts ? 'alert' : ''}">${conflicts}</div><div class="s">between branches</div></div>
  </div>
  <div class="ov2">
    <div><h2>Projects <span class="cnt">${st.projects.length}</span></h2>
      ${st.projects.length ? `<div class="plist">${st.projects.map(projectCard).join('')}</div>` : `<div class="empty"><b>No projects yet</b>Add one with Project. A project is a repo (plus any other folders) that agents work in.</div>`}</div>
    <div><h2>Agents <span class="cnt">${ag.length}</span><a class="act btn sm ghost" href="#/agents">Monitoring${ic('arrow-right', 13)}</a></h2>
      ${ag.length ? `<div class="tiles">${ag.slice().sort((x, y) => agentRank(x) - agentRank(y)).map(agentTile).join('')}</div>` : `<div class="empty"><b>No agents running</b>Start one with New agent.</div>`}
      ${st.app?.usage.show && S.acct.rows && S.acct.rows.length ? `<h2>Usage</h2><div class="panel">${usageMeter({ wide: true })}</div>` : st.usage && st.usage.limits && st.usage.limits.length ? `<h2>Plan usage <span class="note2">measured</span></h2><div class="panel col">${st.usage.limits.map(gauge).join('')}</div>` : ''}</div>
  </div>
  <h2>Needs attention <span class="cnt">${(st.attentionTotal ?? st.attention.length) || ''}</span></h2>
  ${st.attention.length ? `<div class="attn">${st.attention.slice(0, 14).map(attnItem).join('')}</div>` : `<div class="empty small"><b>All clear</b>Nothing needs you right now.</div>`}
  ${discoverCache.length ? `<h2>Folders your agents have worked in</h2><div class="grid sm">${discoverCache.slice(0, 9).map(d => `<div class="panel col"><div class="row"><b style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:500">${esc(d.root.split(/[\\/]/).pop())}</b>${d.git ? '<span class="tag">git</span>' : ''}</div>
     <div class="faint mono" style="word-break:break-all">${esc(d.root)}</div><div class="muted small">${d.sessions} session${d.sessions > 1 ? 's' : ''} · last ${ago(d.lastAt)} ago</div>
     <div><button class="btn sm" data-act="addProject" data-root="${esc(d.root)}">Add as project</button></div></div>`).join('')}</div>` : ''}`;
}
// agents needing the user sort first, then working, idle, asleep
const agentRank = a => (a.permRequests || []).length || a.state === 'waiting' ? 0 : a.state === 'working' ? 1 : a.state === 'background' ? 1.5 : a.state === 'idle' ? 2 : 3;
function nowText(a) {
  const t = a.lastTool;
  if ((a.permRequests || []).length) return `Waiting for approval: ${a.permRequests[0].tool} ${a.permRequests[0].description || ''}`;
  if (a.state === 'working') return t ? `${t.name} · ${t.detail}` : 'Thinking';
  if (a.state === 'waiting') return 'Waiting for your answer';
  if (a.state === 'background') { const b = a.background || []; return `Running in background: ${b[0] ? b[0].label : 'a task'}${b.length > 1 ? ` (+${b.length - 1} more)` : ''}`; }
  if (a.state === 'asleep') return `Asleep ${ago(Math.max(a.statusSince || 0, a.lastActivity || 0))}`;
  return t ? `Last: ${t.name} · ${t.detail}` : 'Idle';
}
// Small agent panel for the overview grid
function agentTile(a) {
  const [label, color] = stateOf(a);
  const ctx = Math.min(1, (a.context || 0) / 1e6);
  return `<div class="tile ${a.state}" style="--c:${color};--pc:${a.projectId ? pcolor(a.projectId) : 'transparent'}" data-href="#/chat/${a.sessionId}" title="${esc(a.name)}: ${label}. Click to open the conversation">
    <i class="pcol"></i><div class="tn"><span>${esc(a.name)}</span><span class="state" style="--c:${color}">${label}</span></div>
    <div class="td">${esc(nowText(a))}</div>
    <div class="tb"><span title="Context in use (estimated against a 1M-token window)">Ctx</span><span class="tl2"><b style="width:${Math.round(ctx * 100)}%;background:${ctx > .5 ? 'var(--status-error)' : ctx > .25 ? 'var(--status-attention)' : 'var(--text-tertiary)'}"></b></span><span>${a.context ? K(a.context) : '—'}</span></div>${permFlag(a, true)}
  </div>`;
}
function attnItem(a) {
  const r = a.ref || {}; let acts = '';
  if (r.session) {
    acts += `<button class="btn sm ghost" data-act="message" data-sid="${r.session}" title="Send a message">${ic('mail', 14)}</button>`;
    if (r.action === 'handoff') acts += `<button class="btn sm" data-act="handoff" data-sid="${r.session}">${ic('rotate-ccw', 13)}Fresh session</button>`;
    if (r.action === 'chat') acts += `<a class="btn sm" href="#/chat/${r.session}">Open chat</a>`;
    if (r.action === 'perm') acts = `<button class="btn sm danger" data-act="attnPerm" data-kind="deny" data-run="${r.run}" data-req="${esc(r.req)}">Deny</button>${r.always ? `<button class="btn sm" data-act="attnPerm" data-kind="always" data-run="${r.run}" data-req="${esc(r.req)}">Always allow this command</button>` : ''}${r.mode !== 'auto' && r.mode !== 'bypassPermissions' ? `<button class="btn sm" data-act="attnPerm" data-kind="auto" data-run="${r.run}" data-req="${esc(r.req)}" title="Restart this agent in Auto mode so safe actions stop asking">Switch to Auto</button>` : ''}<button class="btn sm warnb" data-act="attnPerm" data-kind="once" data-run="${r.run}" data-req="${esc(r.req)}">Allow</button><a class="btn sm ghost" href="#/chat/${r.session}" title="Open chat">${ic('external-link', 13)}</a>`;
  }
  if (r.project) acts += `<a class="btn sm" href="#/p/${r.project}/${r.tab || 'overview'}">Open</a>`;
  if (r.view) acts += `<a class="btn sm" href="#/${r.view}">Open</a>`;
  acts += `<button class="btn sm ghost" data-act="dismiss" data-key="${esc(a.key)}" title="Dismiss">${ic('x', 14)}</button>`;
  return `<div class="it"><span class="lv ${a.level}">${{ high: 'Urgent', med: 'Review', low: 'Note' }[a.level] || a.level}</span><div class="tx">${esc(a.text)}</div><div class="acts">${acts}</div></div>`;
}
function projectCard(p) {
  const m = p.metrics; const ag = S.state.agents.filter(a => a.projectId === p.id);
  return `<div class="prow" style="--c:${p.color}" data-href="#/p/${p.id}">
    <i class="sq"></i><div style="min-width:0"><div class="nm">${esc(p.name)}</div><div class="path" title="${esc(p.root || '')}">${esc(p.root || 'no folder')}</div></div><div class="pv">${pct(m.completion)}</div>
    ${stageBar(m.counts)}
    <div class="facts"><span><b>${p.counts.tasks}</b> tasks</span><span><b>${hrs(m.remaining)}</b> left</span><span>ETA <b>${m.etaDays == null ? '—' : Math.ceil(m.etaDays) + ' d'}</b></span>
      <span class="${m.openBugs ? 'alert' : ''}"><b>${m.openBugs}</b> bugs</span><span><b>${m.openDebt}</b> debt</span>
      ${p.git?.conflicts ? `<span class="alert"><b>${p.git.conflicts}</b> conflicts</span>` : ''}${p.git?.error ? `<span class="faint" title="${esc(p.git.error)}">git unavailable</span>` : ''}</div>
    ${ag.length ? `<div class="avatars">${ag.map(a => `<span class="av" title="${esc(a.name)}: ${stateOf(a)[0]}"><i style="background:${stateOf(a)[1]}"></i><span>${esc(a.name)}</span>${agentRank(a) === 0 ? `<span class="flag">${(a.permRequests || []).length ? 'approve' : 'input'}</span>` : ''}</span>`).join('')}</div>` : ''}
  </div>`;
}

// ================= PROJECTS (phone tab; also reachable on desktop) =================
function viewProjects() {
  const ps = S.state.projects;
  return `<div class="head"><div><h1>Projects</h1><div class="sub">${ps.length} project${ps.length === 1 ? '' : 's'}</div></div><div class="grow"></div>
    <button class="btn" data-act="addProject">${ic('plus', 14)}Project</button></div>
  ${ps.length ? `<div class="plist">${ps.map(projectCard).join('')}</div>` : `<div class="empty"><b>No projects yet</b>Add one with Project. A project is a repo (plus any other folders) that agents work in.</div>`}
  ${S.state.app?.ideMode && ps.length ? `<h2>Workspace</h2><div class="mlist">${ps.filter(p => p.root).map(p => `<a class="mrow" href="#/workspace/${p.id}" style="--c:${p.color}"><i class="sq"></i><span class="t">${esc(p.name)}</span><span class="d">Open in the IDE</span>${ic('chevron-right', 16)}</a>`).join('')}</div>` : ''}`;
}

// ================= MORE (phone tab: everything outside the four main sections) =================
function viewMore() {
  const st = S.state, su = st.setup, u = st.usage;
  const setupBad = !su.hookInstalled || !su.mcpInstalled || su.claude.auth.ok === false || !su.claude.bin;
  const row = (href, icon, t, d, extra = '') => `<a class="mrow" href="${href}">${ic(icon, 18)}<span class="t">${t}</span><span class="d">${d}</span>${extra}${ic('chevron-right', 16)}</a>`;
  const ls = mainLimits(u);
  return `<div class="head"><div><h1>More</h1><div class="sub">Dandori ${st.version ? 'v' + esc(st.version) : ''} · ${S.lostAt ? 'offline' : 'connected'}${st.client?.device ? ' · ' + esc(st.client.device) : ''}</div></div></div>
  <div class="mlist">
    ${row('#/assistant', 'message-square-text', 'Assistant', 'Ask about your projects and agents')}
    ${row('#/pipeline', 'workflow', 'Pipeline', 'Tasks across stages')}
    ${st.app?.ideMode ? row('#/workspace', 'code', 'Workspace', 'IDE mode') : ''}
  </div>
  ${st.app?.usage.show && S.acct.rows && S.acct.rows.length ? `<h2>Usage</h2><div class="panel">${usageMeter({ wide: true })}</div>` : st.app?.usage.show && u ? `<h2>Plan usage</h2><div class="panel col">${ls.length ? ls.map(gauge).join('') : `<div class="muted small">Usage unavailable: ${esc(u.error || 'no data')}</div>`}${u.stale ? '<div class="muted small">Last refresh failed; showing earlier figures</div>' : ''}</div>` : ''}
  <h2>App</h2>
  <div class="mlist">
    ${row('#/settings', 'settings', 'Settings', 'Appearance, notifications, phone access, usage')}
    ${row('#/device', 'smartphone', 'Device info', 'Screen, layout and fold measurements')}
    ${st.agents.some(isBypass) ? row('#/settings/security', 'shield-alert', 'Permissions', `${st.agents.filter(isBypass).length} without permission checks`, '<b class="pill warn">!</b>') : ''}
    ${row('#/setup', 'plug', 'Integrations', setupBad ? 'Needs attention' : 'Claude Code, hook and board tools', setupBad ? '<b class="pill warn">!</b>' : '')}
  </div>`;
}

// ================= AGENTS: monitoring =================
function viewAgents() {
  const ag = S.state.agents; const f = S.agentFilter; const ap = appearance();
  const match = a => f === 'all' || (f === 'attention' ? agentRank(a) === 0 : f === 'working' ? a.state === 'working' || a.state === 'background' : a.state === f);
  const list = ag.filter(match).sort((x, y) => agentRank(x) - agentRank(y) || (y.lastActivity || 0) - (x.lastActivity || 0));
  const active = ag.filter(a => a.state === 'working' || a.state === 'waiting').length;
  const byProject = localStorage.db_groupAgents !== '0';
  const idx = new Map(ag.slice().sort((x, y) => (x.startedAt || 0) - (y.startedAt || 0)).map((a, i) => [a.sessionId, i + 1]));
  const panels = arr => `<div class="mongrid ${S.compact ? 'compact' : ''}">${arr.map(a => agentCard(a, idx.get(a.sessionId))).join('')}</div>`;
  let body;
  if (!list.length) body = `<div class="empty"><b>${ag.length ? 'Nothing here' : 'No agents running'}</b>${ag.length ? 'No agents match this filter.' : 'Start one with New agent, or open a session in the Claude app.'}</div>`;
  else if (byProject) {
    const groups = new Map(); for (const a of list) { const k = a.projectId || ''; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(a); }
    const order = [...S.state.projects.map(p => p.id).filter(id => groups.has(id)), ...(groups.has('') ? [''] : [])];
    body = order.map(k => { const p = projById(k); return `<div class="group"><div class="gh"><i class="sq" style="--c:${p ? p.color : 'var(--text-tertiary)'}"></i>${p ? `<a href="#/p/${p.id}">${esc(p.name)}</a>` : 'Not in a project'}<span class="cnt">${groups.get(k).length}</span></div>${panels(groups.get(k))}</div>`; }).join('');
  } else body = panels(list);
  const filters = [['all', 'All'], ['attention', 'Need you'], ['working', 'Working'], ['idle', 'Idle'], ['asleep', 'Asleep']];
  return `<div class="head"><div><h1>Agents</h1><div class="sub caps">${active} active / ${ag.length} total</div></div></div>
  <div class="monhead">
    <div class="seg" role="group" aria-label="Filter by status">${filters.map(([k, l]) => `<button class="btn sm ${f === k ? 'on' : ''}" data-act="agentFilter" data-f="${k}">${l}${k !== 'all' ? ` <span class="num faint">${ag.filter(a => k === 'attention' ? agentRank(a) === 0 : a.state === k).length}</span>` : ''}</button>`).join('')}</div>
    <div class="grow"></div>
    <label class="chk"><input type="checkbox" data-act-change="groupAgents" ${byProject ? 'checked' : ''}> Group by project</label>
    <div class="seg" role="group" aria-label="Panel density" title="Panel density">${[['dense', 'rows-3', 'Dense'], ['normal', 'layout-grid', 'Normal'], ['wide', 'columns-2', 'Wide']].map(([k, i, l]) => `<button class="btn sm ${ap.grid === k ? 'on' : ''}" data-act="gridDensity" data-g="${k}" title="${l} panels">${ic(i, 14)}</button>`).join('')}</div>
    <button class="btn sm ghost" data-act="compact" title="Show or hide messages, plans and details">${S.compact ? 'Show details' : 'Hide details'}</button>
  </div>
  ${body}${stoppedRuns()}`;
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
  return `<h2>Stopped Dandori agents <span class="note2">message one to resume its conversation</span></h2>
    <div class="attn">${runs.map(r => `<div class="it" style="cursor:pointer" data-href="#/chat/${r.sessionId}"><span class="lv" style="color:var(--text-tertiary)">Stopped</span><div class="tx"><b style="font-weight:500">${esc((S.state.labels || {})[r.sessionId] || r.name)}</b>
      <span class="faint mono" style="margin-left:8px">${r.projectId ? esc(projById(r.projectId)?.name || r.projectId) + ' · ' : ''}${ago(r.endedAt)} ago${r.cost != null ? ' · $' + r.cost.toFixed(2) : ''}</span></div><div class="acts"><span class="btn sm">Open chat</span><button class="btn sm ghost danger" data-act="forgetRun" data-run="${r.id}" data-name="${esc(r.name)}" title="Remove from Dandori (the conversation stays on disk)">${ic('x', 14)}</button></div></div>`).join('')}</div>`;
}
// Control-room panel for one agent: identity, state, objective, current action, measurements, flags, actions.
function agentCard(a, n) {
  const [label, color] = stateOf(a); const t = a.lastTool;
  const attn = agentRank(a) === 0;
  const pj = projById(a.projectId);
  const w = a.work; // from the board: the task it holds now (agents move between tasks; the name stays)
  const objective = w ? `<b>${esc(w.taskId)}</b>${esc(w.title)} <span class="tag c" style="--c:var(--stage-${w.stage})">${STAGE_LABEL[w.stage] || w.stage}</span>` : a.lastPrompt ? esc(a.lastPrompt) : '<span class="faint">No assignment recorded</span>';
  const objTitle = w ? `${w.taskId}: ${w.title} (${STAGE_LABEL[w.stage] || w.stage})` : a.lastPrompt || '';
  const assignLbl = w ? 'Working on' : a.lastPrompt ? 'Last instruction' : 'Assignment';
  let nowLine;
  if ((a.permRequests || []).length) nowLine = `<span class="tool">Approve</span><span class="det">${esc(a.permRequests[0].tool)} · ${esc(a.permRequests[0].description || '')}</span>`;
  else if (a.state === 'working' && t) nowLine = `<span class="tool">${esc(t.name)}</span><span class="det">${esc(t.detail)}</span><span class="ago">${ago(t.at)}</span>`;
  else if (a.state === 'working') nowLine = `<span class="tool">Thinking</span><span class="det"></span>`;
  else if (a.state === 'background') { const bg = a.background || []; nowLine = `<span class="tool">Running</span><span class="det">${esc(bg[0] ? bg[0].label : 'a background task')}${bg.length > 1 ? ` (+${bg.length - 1} more)` : ''}</span><span class="ago">${bg[0] && bg[0].at ? ago(Date.parse(bg[0].at)) : ''}</span>`; }
  else if (a.state === 'waiting') nowLine = `<span class="tool">Waiting</span><span class="det">for your answer</span><span class="ago">${ago(a.statusSince || a.lastActivity)}</span>`;
  else nowLine = `<span class="tool">${label}</span><span class="det">${t ? 'last: ' + esc(t.name) + ' · ' + esc(t.detail) : 'no recent tool use'}</span><span class="ago">${ago(Math.max(a.statusSince || 0, a.lastActivity || 0))}</span>`;
  let plan = '';
  if (a.plan && a.plan.length) {
    const ci = a.plan.findIndex(p => p.status === 'in_progress'); const done = a.plan.filter(p => p.status === 'completed').length;
    plan = `<div class="plan"><div class="bar">${a.plan.map(p => `<span class="${p.status}"></span>`).join('')}</div>
      <div class="step"><span class="num faint">${ci >= 0 ? ci + 1 : done}/${a.plan.length}</span>${ci >= 0 ? `<b>${esc(a.plan[ci].content)}</b>` : done === a.plan.length ? 'All steps done' : 'Plan'}</div></div>`;
  }
  const ctx = Math.min(1, (a.context || 0) / 1e6); const ctxCls = a.context > 500000 ? 'high' : a.context > 250000 ? 'med' : '';
  const chips = [];
  if (isBypass(a)) chips.push(permFlag(a)); else if (a.readOnly) chips.push(`<span class="hchip" title="File-editing tools are off for this agent">${ic('eye', 12)}Read-only</span>`);
  if (a.role === 'lead') chips.push(`<span class="hchip info" title="Project lead: assigns work and manages other agents">${ic('user-cog', 12)}Lead</span>`);
  if (a.compactions) chips.push(`<span class="hchip ${a.compactions >= 3 ? 'med' : ''}" title="Times the conversation was compacted">compacted ${a.compactions}×</span>`);
  if (a.recentErrors >= 6) chips.push(`<span class="hchip med">${a.recentErrors}/20 tool errors</span>`);
  if (a.subagents) chips.push(`<span class="hchip">${a.subagents} subagent${a.subagents > 1 ? 's' : ''}</span>`);
  if (a.worktree || a.branch) chips.push(`<span class="hchip" title="${esc(a.cwd)}">${ic('git-branch', 12)}${esc(a.branch || a.worktree)}</span>`);
  if (a.inbox) chips.push(`<span class="hchip info" title="Messages waiting for it">${ic('mail', 12)}${a.inbox}</span>`);
  if (a.replacedBy) chips.unshift(`<a class="hchip info" href="#/chat/${a.replacedBy}">${ic('arrow-right', 12)}replaced by ${esc(a.replacedByName || 'a fresh session')}</a>`);
  const perm = (a.permRequests || []).length ? `<a class="flagrow perm" href="#/chat/${a.sessionId}"><b>Approval</b><span>${esc(a.permRequests[0].tool)} · ${esc(a.permRequests[0].description || '')}</span>${ic('arrow-right', 13)}</a>` : '';
  const fresh = a.health.suggestFresh && a.state !== 'asleep' && !a.replacedBy ? `<div class="flagrow fresh" title="${esc(a.health.tips.map(x => x.text).join(' '))}"><b>Handover</b><span>Session is heavy; a fresh session would be cheaper</span><button class="btn sm" data-act="handoff" data-sid="${a.sessionId}">Fresh session</button></div>` : '';
  return `<article class="apanel ${a.state} ${attn ? 'attn' : ''}" style="--c:${color}">
    <div class="ah"><span class="ix">Agent ${String(n || 0).padStart(2, '0')}</span><span class="state" style="--c:${color}">${label}</span></div>
    <div><a class="an" href="#/chat/${a.sessionId}" title="${a.label && a.origName && a.origName !== a.label ? esc('Open the conversation (originally ' + a.origName + ')') : 'Open the conversation'}">${esc(a.name)}</a><div class="ap" title="${esc(a.cwd)}">${pj ? esc(pj.name) + ' / ' : ''}${esc(a.folder)}</div></div>
    <div class="body2"><div class="main">
    <div class="assign"><div class="al">${assignLbl}</div><div class="obj ${S.expanded.has('o:' + a.sessionId) ? 'open' : ''}" data-act="expandTxt" data-key="o:${a.sessionId}" title="${esc(objTitle)}">${objective}</div></div>
    <div class="now">${nowLine}</div>
    ${plan}
    ${a.lastText ? `<div class="msg ${S.expanded.has('m:' + a.sessionId) ? 'open' : ''}" data-act="expandTxt" data-key="m:${a.sessionId}" title="Click to ${S.expanded.has('m:' + a.sessionId) ? 'collapse' : 'expand'}">${esc(a.lastText)}</div>` : ''}
    </div><div class="side">
    <div class="amet">
      <div title="Context in use, estimated against a 1M-token window"><span>Context</span><b>${a.context ? K(a.context) : '—'}</b><div class="cbar ${ctxCls}"><i style="width:${Math.round(ctx * 100)}%"></i></div></div>
      <div><span>Session</span><b>${a.startedAt ? ago(a.startedAt) : '—'}</b></div>
      <div><span>Last activity</span><b>${a.lastActivity ? ago(a.lastActivity) : '—'}</b></div>
      <div title="${esc(a.model || 'unknown')}"><span>Model</span><b>${a.model ? esc(modelName(a.model)) : '—'}</b></div>
    </div>
    ${chips.length ? `<div class="health">${chips.join('')}</div>` : ''}
    ${perm}${fresh}
    </div></div>
    <div class="afoot">${a.cost != null ? `<span>$${a.cost.toFixed(2)}</span>` : ''}${a.linesAdded || a.linesRemoved ? `<span><span class="add">+${a.linesAdded}</span> <span class="rem">-${a.linesRemoved}</span></span>` : ''}
      <span>${a.turns} prompt${a.turns === 1 ? '' : 's'}</span>${a.managed ? '<span title="Run by Dandori">managed</span>' : '<span title="Running in the Claude app">app</span>'}
      ${prodControl(a.sessionId, a.managed)}
      <span class="acts"><button class="iconbtn" data-act="message" data-sid="${a.sessionId}" title="Send a message">${ic('mail', 15)}</button>
      <button class="iconbtn" data-act="renameAgent" data-sid="${a.sessionId}" title="Rename">${ic('pencil', 15)}</button>
      <button class="iconbtn" data-act="move" data-sid="${a.sessionId}" title="Assign to a project">${ic('arrow-right-left', 15)}</button>
      <a class="iconbtn" href="#/chat/${a.sessionId}" title="Open the conversation">${ic('maximize-2', 15)}</a>
      <button class="iconbtn" data-act="handoff" data-sid="${a.sessionId}" title="Fresh session from a handover brief">${ic('rotate-ccw', 15)}</button>
      <button class="iconbtn danger" data-act="shutdown" data-sid="${a.sessionId}" title="Shut down">${ic('power', 15)}</button></span></div>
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
    ${S.state.app?.ideMode && meta.root ? `<a class="btn sec" href="#/workspace/${id}" title="Open this project in the workspace">${ic('code', 14)}Workspace</a>` : ''}<button class="btn sec" data-act="newItem" data-kind="task">${ic('plus', 14)}Task</button><button class="btn sec" data-act="newItem" data-kind="issue">${ic('bug', 14)}Bug / debt</button>
    <button class="btn pri" data-act="launch" data-project="${id}">${ic('plus', 14)}Agent</button>${moreBtn('Project actions')}</div>
  <div class="tabs">${TABS.map(([k, l]) => `<a href="#/p/${id}/${k}" class="${tab === k ? 'on' : ''}">${l}${counts[k] ? `<b>${counts[k]}</b>` : ''}</a>`).join('')}</div>
  ${body(d, meta)}`;
}

function pOverview(d, meta) {
  const m = d.metrics; const b = d.board;
  const masters = b.directives.filter(x => !x.parentId);
  return `<div class="kpis">
    <div class="kpi"><div class="l">Complete</div><div class="v">${pct(m.completion)}</div><div class="s">weighted by estimate</div></div>
    <div class="kpi"><div class="l">Work left</div><div class="v">${hrs(m.remaining)}</div><div class="s">${m.velocityPerDay ? hrs(m.velocityPerDay) + '/day lately' : 'no velocity yet'}</div></div>
    <div class="kpi"><div class="l">At current pace</div><div class="v">${m.etaDays == null ? '—' : Math.ceil(m.etaDays) + ' d'}</div><div class="s">based on last 14 days</div></div>
    <div class="kpi"><div class="l">Open bugs</div><div class="v ${m.openBugs ? 'alert' : ''}">${m.openBugs}</div><div class="s">${m.openDebt} debt items</div></div>
    <div class="kpi"><div class="l">Merge conflicts</div><div class="v ${d.git?.conflicts?.length ? 'alert' : ''}">${d.git?.conflicts?.length ?? '—'}</div><div class="s">${d.git?.worktrees?.length ?? 0} worktrees</div></div>
  </div>
  ${typeof leadPanel === 'function' ? leadPanel(meta.id) : ''}
  <h2>Feature pipeline</h2>
  <div class="panel col">${stageBar(m.counts)}${legend()}<div class="row wrap small muted">${STAGES.map(s => `<span><b class="num" style="color:var(--text-primary);font-weight:500">${m.counts[s]}</b> ${STAGE_LABEL[s].toLowerCase()}</span>`).join(' · ')}</div></div>
  <div class="split">
    <div><h2>Systems <a class="act btn sm ghost" href="#/p/${meta.id}/systems">All${ic('arrow-right', 13)}</a></h2>
      ${b.systems.length ? `<div class="panel col">${b.systems.map(s => sysRow(s, m)).join('')}</div>` : emptyBoard(meta)}
      <h2>Directives <a class="act btn sm ghost" href="#/p/${meta.id}/directives">All${ic('arrow-right', 13)}</a></h2>
      ${masters.length ? `<div class="panel col">${masters.map(x => `<div class="row"><span class="id">${x.id}</span><span style="flex:1;font-weight:500">${esc(x.title)}</span><span class="faint small">${b.directives.filter(y => y.parentId === x.id).length} sub</span></div>`).join('')}</div>` : `<div class="empty small">No directives yet.</div>`}
    </div>
    <div><h2>Agents here <span class="cnt">${d.agents.length}</span></h2>${d.agents.length ? `<div class="attn">${d.agents.map(a => `<div class="it"><i class="led" style="--c:${stateOf(a)[1]}"></i><div class="tx" style="min-width:0"><a href="#/chat/${a.sessionId}" style="text-decoration:none;font-weight:500">${esc(a.name)}</a>${a.role === 'lead' ? ' <span class="tag c" style="--c:var(--status-info)">Lead</span>' : ''}<div class="faint mono" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${a.worktree || a.branch ? esc(a.branch || a.worktree) : esc(a.folder)} · ${stateOf(a)[0]}${a.taskId ? ' · ' + esc(a.taskId) : ''}</div></div>
      <div class="acts"><a class="btn sm" href="#/chat/${a.sessionId}">Open chat</a><button class="iconbtn" data-act="message" data-sid="${a.sessionId}" title="Quick message">${ic('mail', 15)}</button><button class="iconbtn danger" data-act="shutdown" data-sid="${a.sessionId}" title="Shut down">${ic('power', 15)}</button></div></div>`).join('')}</div>` : `<div class="empty small">No agents in this project right now.</div>`}
      <h2>Recent activity</h2><div class="panel">${timeline(d.board.events.slice(-12).reverse())}</div></div>
  </div>`;
}
function emptyBoard(meta) {
  return `<div class="empty"><b>The board is empty</b>Import directives from your docs, add systems by hand, or have an agent survey the repo and fill it in.
    <div class="row" style="justify-content:center;margin-top:12px"><button class="btn" data-act="import">Import docs</button><button class="btn pri" data-act="bootstrap" data-project="${meta.id}">Have an agent map the project</button></div></div>`;
}
function sysRow(s, m) {
  const x = m.systems[s.id];
  return `<div class="sysrow" data-act="editItem" data-id="${s.id}"><span class="id">${s.id}</span><span class="nm">${esc(s.name)}${x.blockedBy.length ? ' <span class="tag c" style="--c:var(--status-blocked)">blocked</span>' : ''}</span>
    ${stageBar(x.counts)}<span class="pv">${pct(x.completion)}</span></div>`;
}

function pDirectives(d, meta) {
  const b = d.board; const masters = b.directives.filter(x => !x.parentId);
  const orphans = b.directives.filter(x => x.parentId && !b.directives.some(y => y.id === x.parentId));
  return `<div class="row" style="margin-bottom:14px"><span class="muted">Master directives set the goals; subdirectives break them down. Systems link to the directive they serve.</span><div class="grow" style="flex:1"></div>
    <button class="btn" data-act="import">Import from docs</button><button class="btn pri" data-act="newItem" data-kind="directive">${ic('plus', 14)}Master directive</button></div>
  ${masters.length ? `<div class="dtree">${masters.concat(orphans).map(x => {
    const subs = b.directives.filter(y => y.parentId === x.id);
    const sys = b.systems.filter(s => s.directiveId === x.id || subs.some(y => y.id === s.directiveId));
    const comp = sys.length ? sys.reduce((a, s) => a + d.metrics.systems[s.id].completion, 0) / sys.length : null;
    return `<div class="dir"><div class="dh" data-act="toggleDir" data-id="${x.id}"><span class="id">${x.id}</span><span class="t">${esc(x.title)}</span>
      ${comp != null ? `<span class="small muted">${pct(comp)} · ${sys.length} system${sys.length > 1 ? 's' : ''}</span>` : ''}<span class="tag">${esc(x.status)}</span>
      <button class="btn sm ghost" data-act="newItem" data-kind="directive" data-parent="${x.id}" title="Add a subdirective">${ic('plus', 13)}Sub</button><button class="btn sm ghost" data-act="editItem" data-id="${x.id}">Edit</button></div>
      ${openDirs.has(x.id) && x.body ? `<div class="body">${esc(x.body)}</div>` : ''}
      ${subs.length ? `<div class="subs">${subs.map(y => `<div class="sub" data-act="editItem" data-id="${y.id}"><span class="id">${y.id}</span><span class="t">${esc(y.title)}</span>
        <span class="small faint">${b.systems.filter(s => s.directiveId === y.id).length || ''}</span><span class="tag">${esc(y.status)}</span></div>`).join('')}</div>` : ''}</div>`;
  }).join('')}</div>` : emptyBoard(meta)}`;
}
const openDirs = new Set();

function pSystems(d, meta) {
  const b = d.board; const m = d.metrics;
  if (!b.systems.length) return emptyBoard(meta);
  return `<div class="row" style="margin-bottom:12px"><span class="muted">Arrows point from a system to what it depends on. Copper = blocked by an unfinished dependency.</span><div style="flex:1"></div><button class="btn pri" data-act="newItem" data-kind="system">${ic('plus', 14)}System</button></div>
  <div class="graph">${depGraph(b, m)}</div>
  <h2>All systems</h2>
  <div class="panel" style="padding:4px 8px"><table class="t"><tr><th>System</th><th>Directive</th><th style="width:170px">Progress</th><th>Left</th><th>Depends on</th><th>Bugs / debt</th><th>Agents</th></tr>
  ${b.systems.map(s => { const x = m.systems[s.id]; const dir = b.directives.find(y => y.id === s.directiveId);
    const ags = d.agents.filter(a => b.tasks.some(t => t.systemId === s.id && t.assignee === a.sessionId));
    return `<tr class="click" data-act="editItem" data-id="${s.id}"><td><span class="id">${s.id}</span> <b>${esc(s.name)}</b>${x.blockedBy.length ? ' <span class="tag c" style="--c:var(--status-blocked)">blocked</span>' : ''}<div class="faint small">${esc(s.description || '').slice(0, 120)}</div></td>
    <td class="small muted">${dir ? esc(dir.title) : '—'}</td><td>${stageBar(x.counts)}<div class="small faint" style="margin-top:4px">${pct(x.completion)} · ${x.taskCount} tasks</div></td><td class="small">${hrs(x.remaining)}</td>
    <td class="small">${(s.dependsOn || []).map(dd => `<span class="tag" style="${x.blockedBy.includes(dd) ? 'color:var(--status-blocked)' : ''}">${esc(b.systems.find(y => y.id === dd)?.name || dd)}</span>`).join(' ') || '—'}</td>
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
    edges += `<path d="M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}" fill="none" style="stroke:${blocked ? 'var(--status-blocked)' : 'var(--border-strong)'}" stroke-width="1.25" marker-end="url(#arr${blocked ? 'b' : ''})"/>`;
  }
  for (const s of sys) {
    const p = pos[s.id]; const x = m.systems[s.id]; const blocked = x.blockedBy.length; const c = x.completion;
    const col = c >= .999 ? 'var(--s-validated)' : c >= .6 ? 'var(--s-implemented)' : c > 0 ? 'var(--s-in_progress)' : 'var(--border-strong)';
    nodes += `<g class="gnode" data-act="editItem" data-id="${s.id}" transform="translate(${p.x},${p.y})"><rect class="bg" width="${W}" height="${H}" rx="2" style="fill:var(--bg-secondary);stroke:${blocked ? 'var(--status-blocked)' : 'var(--border-default)'}" stroke-width="1"/>
      <text x="12" y="22" style="fill:var(--text-primary)" font-size="13" font-weight="500">${esc(s.name.length > 24 ? s.name.slice(0, 23) + '…' : s.name)}</text>
      <text x="${W - 12}" y="22" style="fill:var(--text-secondary);font-family:var(--font-mono)" font-size="11" text-anchor="end">${pct(c)}</text>
      <rect x="12" y="34" width="${W - 24}" height="3" style="fill:var(--border-subtle)"/><rect x="12" y="34" width="${(W - 24) * c}" height="3" style="fill:${col}"/>
      <text x="12" y="52" style="fill:var(--text-tertiary);font-family:var(--font-mono)" font-size="10">${s.id} · ${x.taskCount} tasks${x.openBugs ? ` · ${x.openBugs} bugs` : ''}</text></g>`;
  }
  return `<svg width="${width}" height="${height}"><defs><marker id="arr" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0,0 L10,5 L0,10 z" style="fill:var(--border-strong)"/></marker>
    <marker id="arrb" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0,0 L10,5 L0,10 z" style="fill:var(--status-blocked)"/></marker></defs>${edges}${nodes}</svg>`;
}

function pTasks(d, meta) {
  const b = d.board; const sysName = id => b.systems.find(s => s.id === id)?.name;
  const agentName = sid => S.state.agents.find(a => a.sessionId === sid)?.name;
  const filt = S.taskSystem || ''; const af = S.taskAgent || ''; const dense = appearance().board === 'compact';
  const tasks = b.tasks.filter(t => (!filt || t.systemId === filt) && (!af || (af === '-' ? !t.assignee : t.assignee === af)));
  const blockedSys = new Set(Object.entries(d.metrics.systems).filter(([, x]) => x.blockedBy.length).map(([k]) => k));
  const assignees = [...new Set(b.tasks.map(t => t.assignee).filter(Boolean))];
  return `<div class="boardbar"><select data-act="taskSystem" title="Filter by system"><option value="">All systems</option>${b.systems.map(s => `<option value="${s.id}" ${filt === s.id ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select>
    <select data-act="taskAgent" title="Filter by agent"><option value="">All agents</option><option value="-" ${af === '-' ? 'selected' : ''}>Unassigned</option>${assignees.map(sid => `<option value="${esc(sid)}" ${af === sid ? 'selected' : ''}>${esc(agentName(sid) || sid.slice(0, 8))}</option>`).join('')}</select>
    <span class="muted small draghint">Drag cards between lanes. Implemented = code in · Tested = tests pass · Validated = you've checked it.</span><div style="flex:1"></div>
    <div class="seg" title="Card density"><button class="btn sm ${dense ? '' : 'on'}" data-act="boardDensity" data-d="expanded">Expanded</button><button class="btn sm ${dense ? 'on' : ''}" data-act="boardDensity" data-d="compact">Compact</button></div>
    <button class="btn pri" data-act="newItem" data-kind="task">${ic('plus', 14)}Task</button></div>
  <div class="kanban ${dense ? 'board-compact' : ''}">${STAGES.map(st => {
    const col = tasks.filter(t => t.stage === st);
    return `<div class="kcol" data-stage="${st}" style="--sc:var(--s-${st})"><div class="kh">${STAGE_LABEL[st]}<span class="n">${col.length}${col.length ? ' · ' + hrs(col.reduce((a, t) => a + (t.estimate || 0), 0)) : ''}</span></div><div class="kcards">
      ${col.map(t => { const commits = d.commitsByTask[t.id] || []; const live = t.assignee && S.state.agents.find(a => a.sessionId === t.assignee);
        const blocked = t.systemId && blockedSys.has(t.systemId) && st !== 'validated'; const needsYou = st === 'tested'; const bug = b.issues.some(i => i.taskId === t.id && i.status === 'open');
        return `<div class="task ${blocked ? 'blocked' : ''} ${needsYou ? 'needsyou' : ''} ${S.flash === t.id ? 'flash' : (S.flashes && S.flashes[t.id] > Date.now()) ? 'aflash' : ''}" draggable="true" data-task="${t.id}" data-act="editItem" data-id="${t.id}">
        <div class="t">${esc(t.title)}</div>
        ${blocked ? `<div class="flagline" title="Its system depends on unfinished work">Blocked by dependency</div>` : needsYou ? '<div class="flagline">Needs your validation</div>' : ''}
        <div class="meta"><span class="id">${t.id}</span>${t.assignee ? `<span class="av" title="${live ? 'running' : 'not running'}"><i style="background:${live ? stateOf(live)[1] : 'var(--text-disabled)'}"></i><span>${esc(agentName(t.assignee) || t.assignee.slice(0, 8))}</span></span>` : '<span class="faint">unassigned</span>'}
          ${t.systemId ? `<span class="tag" title="${esc(sysName(t.systemId) || t.systemId)}">${esc(sysName(t.systemId) || t.systemId)}</span>` : ''}<span class="est">${hrs(t.estimate)}</span>
          ${commits.length ? `<span title="${esc(commits.map(c => c.short + ' ' + c.subject).join('\n'))}">${ic('git-commit-horizontal', 13)}${commits.length}</span>` : ''}
          ${bug ? `<span style="color:var(--status-error)" title="Has an open bug">${ic('bug', 13)}bug</span>` : ''}</div>
        ${st === 'todo' || (st === 'in_progress' && !live) ? `<div class="tacts"><button class="btn sm" data-act="dispatch" data-task="${t.id}">${ic('play', 12)}Dispatch agent</button></div>` : ''}
        ${st === 'tested' ? `<div class="tacts"><button class="btn sm" data-act="validate" data-task="${t.id}">${ic('check', 13)}Validate</button></div>` : ''}</div>`; }).join('')}
    </div></div>`;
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
    <span class="muted small">Agents with the Dandori tools report these as they find them.</span><div style="flex:1"></div><button class="btn pri" data-act="newItem" data-kind="issue">${ic('plus', 14)}Report</button></div>
  <h2>Known bugs</h2>${table('bug')}<h2>Technical debt</h2>${table('debt')}`;
}

function pGit(d, meta) {
  const g = d.git;
  if (!g || g.error) return `<div class="empty"><b>No git data</b>${esc(g?.error || 'Loading…')}<div style="margin-top:10px"><a class="btn sm" href="#/p/${meta.id}/settings">Project settings</a></div></div>`;
  const agentsIn = wt => S.state.agents.filter(a => a.cwd && a.cwd.toLowerCase().replace(/[\\/]+$/, '') === wt.path.toLowerCase().replace(/[\\/]+$/, ''));
  const claims = Object.entries(d.fileClaims || {});
  return `<div class="row" style="margin-bottom:12px"><span class="muted">${g.worktrees.length} worktrees · base <b>${esc(g.base)}</b> · checked ${ago(g.at)} ago</span><div style="flex:1"></div>
    <button class="btn" data-act="refreshGit">${ic('refresh-cw', 14)}Re-check</button><button class="btn pri" data-act="launch" data-project="${meta.id}" data-worktree="new">${ic('git-branch', 14)}Agent in new worktree</button></div>
  <h2>Integration conflicts</h2>
  ${g.conflicts.length ? `<div class="col">${g.conflicts.map(c => `<div class="panel" style="border-left:2px solid var(--status-error)"><div class="row"><b style="color:var(--status-error);font-weight:500">${ic('git-merge', 14)} ${esc(c.b)}</b><span class="muted">won't merge cleanly into</span><b>${esc(c.a)}</b></div>
    <div class="mono faint" style="margin-top:6px">${c.files.map(esc).join('<br>')}</div></div>`).join('')}</div>` : `<div class="panel muted">${ic('check', 14)} Every branch merges cleanly into ${esc(g.base)} and with each other.</div>`}
  ${g.overlaps.length ? `<h2>Overlapping work <span class="faint" style="text-transform:none;letter-spacing:0;font-weight:400">same file changed in several worktrees — likely future conflicts</span></h2>
    <div class="panel" style="padding:4px 8px"><table class="t"><tr><th>File</th><th>Changed in</th></tr>${g.overlaps.slice(0, 40).map(o => `<tr><td class="mono">${esc(o.file)}</td><td>${o.worktrees.map(w => `<span class="tag">${esc(w)}</span>`).join(' ')}</td></tr>`).join('')}</table></div>` : ''}
  <h2>Worktrees &amp; agents</h2>
  <div class="panel" style="padding:4px 8px"><table class="t"><tr><th>Branch / folder</th><th>Agents</th><th>vs ${esc(g.base)}</th><th>Uncommitted</th><th>Last commit</th><th>Tests</th></tr>
  ${g.worktrees.map(w => { const ags = agentsIn(w); const tr = d.tests[w.path];
    return `<tr><td><b>${esc(w.branch || (w.detached ? 'detached' : '?'))}</b>${w.prunable ? ' <span class="tag">missing</span>' : ''}<div class="faint small mono">${esc(w.path)}</div></td>
    <td>${ags.map(a => `<span class="av ${a.state === 'working' ? 'busy' : ''}"><i style="background:${STATE[a.state][1]}"></i><span>${esc(a.name)}</span></span>`).join(' ') || '<span class="faint small">none</span>'}</td>
    <td class="small">${w.branch === g.base ? '<span class="faint">base</span>' : `<span class="add">↑${w.ahead}</span> <span class="${w.behind > 20 ? 'rem' : 'faint'}">↓${w.behind}</span>`}<div class="faint small">${w.changed.length} files changed</div></td>
    <td class="small">${w.dirty.length ? `<span style="color:var(--status-attention)" title="${esc(w.dirty.slice(0, 30).map(x => x.code + ' ' + x.file).join('\n'))}">${w.dirty.length} files</span>` : '<span class="faint">clean</span>'}</td>
    <td class="small">${w.lastCommit ? `<span class="mono">${esc(w.lastCommit.hash)}</span> ${esc(w.lastCommit.subject.slice(0, 60))}<div class="faint">${ago(w.lastCommit.at)} ago</div>` : ''}</td>
    <td class="small">${tr ? (tr.running ? '<span style="color:var(--status-working)">running…</span>' : `<span style="color:${tr.code === 0 ? 'var(--status-success)' : 'var(--status-error)'};cursor:pointer" data-act="testOut" data-path="${esc(w.path)}" title="Show output">${tr.code === 0 ? 'passed' : 'failed'}</span> <span class="faint">${ago(tr.ended)} ago</span>`) : ''}
      ${meta.testCommand ? ` <button class="btn sm ghost" data-act="runTests" data-path="${esc(w.path)}" title="Run the test command here">${ic('play', 12)}Run</button>` : ''}</td></tr>`; }).join('')}</table></div>
  ${!meta.testCommand ? `<div class="faint small" style="margin-top:8px">Set a test command in <a href="#/p/${meta.id}/settings">Settings</a> to run tests per worktree from here.</div>` : ''}
  <h2>File claims <span class="faint" style="text-transform:none;letter-spacing:0;font-weight:400">agents reserve files before editing so they don't collide</span></h2>
  ${claims.length ? `<div class="panel" style="padding:4px 8px"><table class="t"><tr><th>File</th><th>Claimed by</th><th>Note</th><th></th></tr>${claims.map(([f, c]) => `<tr><td class="mono">${esc(f)}</td><td>${esc(c.name)} <span class="faint small">${ago(c.at)} ago</span></td><td class="small muted">${esc(c.note)}</td><td><button class="btn sm ghost" data-act="releaseClaim" data-file="${esc(f)}">Release</button></td></tr>`).join('')}</table></div>` : `<div class="faint small">No files claimed.</div>`}`;
}

function pCommits(d, meta) {
  const g = d.git; if (!g || g.error) return `<div class="empty">${esc(g?.error || 'No git data')}</div>`;
  const b = d.board; const tt = id => b.tasks.find(t => t.id === id);
  const linked = Object.entries(d.commitsByTask).filter(([id]) => tt(id));
  return `<div class="split"><div><h2>Recent commits <span class="faint" style="text-transform:none;letter-spacing:0;font-weight:400">all branches</span></h2>
    <div class="panel" style="padding:4px 8px"><table class="t">${g.commits.slice(0, 150).map(c => `<tr><td class="mono faint" style="width:70px;white-space:nowrap">${esc(c.short)}</td><td>${esc(c.subject)}${c.refs ? ` <span class="tag">${esc(c.refs.replace('HEAD -> ', '').split(',')[0])}</span>` : ''}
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

// Edits are kept as a draft until saved or discarded, so a refresh or a look at another tab never loses them.
S.projDraft = {}; S.projCheck = {};
const projValues = m => ({ name: m.name || '', root: m.root || '', extraRoots: (m.extraRoots || []).join('\n'), baseBranch: m.baseBranch || '', color: m.color || '', group: m.group || '', testCommand: m.testCommand || '' });
function projDirty(meta) { const d = S.projDraft[meta.id], v = projValues(meta); return !!d && Object.keys(v).some(k => d[k] !== undefined && d[k] !== v[k]); }
function folderNote(id) {
  const c = S.projCheck[id]; if (!c) return '<span class="fieldok">Checking the folder…</span>';
  return ['ok', 'none', 'notgit'].includes(c.status) ? `<span class="fieldok">${ic(c.status === 'ok' ? 'check' : 'circle-alert', 13)}${esc(c.message)}</span>` : `<span class="fielderr" role="alert">${ic('circle-alert', 13)}${esc(c.message)}</span>`;
}
function checkFolder(id, v) {
  const key = v.root + '|' + v.baseBranch; const cur = S.projCheck[id]; if (cur && cur.key === key || S.projChecking === id + key) return; S.projChecking = id + key;
  api('POST', '/api/check-folder', { root: v.root, baseBranch: v.baseBranch }).then(r => ({ ...r, key }), e => ({ status: 'error', message: 'Could not check this folder: ' + e.message, key })).then(r => {
    if (S.projChecking !== id + key) return; S.projChecking = null; S.projCheck[id] = r;
    const n = $('#folderNote'); if (n && curProject() === id) { n.innerHTML = folderNote(id); projMarks(id); }
  });
}
function projMarks(id) {
  const f = $('form[data-form=projectSettings]'); const meta = projById(id); if (!f || !meta) return; const c = S.projCheck[id] || {};
  f.root.setAttribute('aria-invalid', ['missing', 'denied', 'file', 'relative'].includes(c.status)); f.baseBranch.setAttribute('aria-invalid', c.status === 'nobranch'); f.name.setAttribute('aria-invalid', !f.name.value.trim());
  const dirty = projDirty(meta); $('#unsaved').hidden = !dirty; $('#discardBtn').hidden = !dirty; f.querySelector('.btn.pri').disabled = !dirty;
}
document.addEventListener('input', e => { const f = e.target.closest && e.target.closest('form[data-form=projectSettings]'); if (!f) return; const id = curProject(); S.projDraft[id] = formData(f); projMarks(id); });
document.addEventListener('change', e => { if (e.target.closest && e.target.closest('form[data-form=projectSettings]') && /^(root|baseBranch)$/.test(e.target.name)) { const id = curProject(); checkFolder(id, S.projDraft[id] || projValues(projById(id))); } });
window.addEventListener('beforeunload', e => { if (S.state && S.state.projects.some(projDirty)) e.preventDefault(); });
function pSettings(d, meta) {
  const v = { ...projValues(meta), ...(S.projDraft[meta.id] || {}) }, dirty = projDirty(meta); checkFolder(meta.id, v);
  const groups = [...new Set(S.state.projects.map(p => p.group).filter(Boolean))];
  const running = S.state.agents.filter(a => a.projectId === meta.id).length;
  return `<div style="max-width:720px"><p class="setdesc">These apply to ${esc(meta.name)} only. Settings for all of Dandori are under <a href="#/settings">Settings</a>.</p><div class="panel"><form class="form" data-form="projectSettings" novalidate>
    <label>Name<input name="name" value="${esc(v.name)}" required></label>
    <label>Repository folder <span class="hint">the main checkout; its worktrees are found automatically</span><input name="root" value="${esc(v.root)}" placeholder="D:\\My Project" spellcheck="false" aria-describedby="folderNote"></label>
    <div id="folderNote" aria-live="polite">${folderNote(meta.id)}</div>
    <label>Base branch <span class="hint">what worktrees are compared with; blank means Dandori detects it (main, master, trunk or develop, then the current branch)</span><input name="baseBranch" value="${esc(v.baseBranch)}" placeholder="${esc((S.projCheck[meta.id] || {}).auto || 'detected automatically')}" spellcheck="false" aria-describedby="folderNote"></label>
    <label>Other folders that belong to this project <span class="hint">one per line; agents working there are grouped here (e.g. a game install the code targets)</span><textarea name="extraRoots" style="min-height:60px" spellcheck="false">${esc(v.extraRoots)}</textarea></label>
    <div class="two"><label>Sidebar group <span class="hint">optional; projects with the same group are listed together</span><input name="group" list="projGroups" maxlength="40" value="${esc(v.group)}"><datalist id="projGroups">${groups.map(g => `<option value="${esc(g)}">`).join('')}</datalist></label>
    <label>Colour <span class="hint">identifies the project everywhere</span><input name="color" type="color" value="${esc(v.color)}"></label></div>
    <label>Test command <span class="hint">run from the dashboard in any worktree, e.g. <span class="mono">cargo test</span> or <span class="mono">dotnet test</span></span><input name="testCommand" value="${esc(v.testCommand)}" spellcheck="false"></label>
    <div class="acts"><span class="unsaved" id="unsaved" role="status" ${dirty ? '' : 'hidden'}>${ic('circle-alert', 13)}Unsaved changes</span><button type="button" class="btn ghost" id="discardBtn" data-act="projDiscard" ${dirty ? '' : 'hidden'}>Discard</button><button class="btn pri" ${dirty ? '' : 'disabled'}>Save</button></div>
  </form></div>
  <h2>Documents</h2><div class="panel row"><div class="grow muted">Turn Markdown files from the repository into directives, systems and tasks.</div><button type="button" class="btn" data-act="import">Import docs</button></div>
  <h2>Remove from Dandori</h2><div class="panel danger-zone row wrap"><div class="grow" style="flex:1 1 300px"><div class="muted">Takes ${esc(meta.name)} and its board out of Dandori. The board is kept as an archived file in the data folder, but there is no button to bring it back. Your repository, branches and worktrees are not touched.${running ? ` <b>${running} running agent${running === 1 ? ' keeps' : 's keep'} running</b>, no longer in a project.` : ''}</div></div><button type="button" class="btn danger" data-act="deleteProject">${ic('circle-alert', 14)}Remove project</button></div></div>`;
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
    const chips = col.slice(0, 7).map(t => { const sy = sysOf(t.systemId); return `<div class="pchip" data-goto="${meta.id}" data-id="${t.id}" title="${esc(t.title)}${sy ? ' · ' + esc(sy.name) : ''}"><i style="background:var(--s-${s})"></i>${esc(t.title)}</div>`; }).join('');
    return `<div class="station ${s} ${s === bottleneck && wip(s) > 0 ? 'neck' : ''}" style="--sc:var(--s-${s})">
      ${s === bottleneck && wip(s) > 0 ? '<div class="necktag">Bottleneck</div>' : ''}
      <div class="sh"><span>${STAGE_LABEL[s]}</span><b>${col.length}</b></div>
      <div class="sm"><span>${hrs(col.reduce((a, t) => a + (t.estimate || 0), 0))} of work</span><span title="Average time tasks spend here">${ic('clock', 11)} ${dur(st.avgDwell[s])}</span></div>
      ${agents.length ? `<div class="sag">${agents.map(a => `<span class="av ${a.state === 'working' ? 'busy' : ''}"><i style="background:${STATE[a.state][1]}"></i><span>${esc(a.name)}</span></span>`).join('')}</div>` : ''}
      <div class="chips">${chips || '<span class="faint small">empty</span>'}${col.length > 7 ? `<span class="faint small">+${col.length - 7} more</span>` : ''}</div>
    </div>${i < STAGES.length - 1 ? `<div class="pipe ${S.state.agents.some(a => a.projectId === meta.id && a.state === 'working') ? 'flow' : ''}"><span></span></div>` : ''}`;
  }).join('');
  // funnel band: share of tasks that ever reached each stage
  const W = 1000, H = 54; const xs = STAGES.map((_, i) => i * (W / (STAGES.length - 1)));
  const hgt = i => Math.max(3, (st.reached[i] / total) * (H - 6));
  const top = xs.map((x, i) => `${x},${H / 2 - hgt(i) / 2}`).join(' '); const bot = xs.slice().reverse().map((x, j) => { const i = STAGES.length - 1 - j; return `${x},${H / 2 + hgt(i) / 2}`; }).join(' ');
  const funnel = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" class="funnel"><defs><linearGradient id="fg" x1="0" x2="1">${STAGES.map((s, i) => `<stop offset="${i / (STAGES.length - 1)}" stop-color="${getComputedStyle(document.documentElement).getPropertyValue('--s-' + s).trim() || '#888'}"/>`).join('')}</linearGradient></defs><polygon points="${top} ${bot}" fill="url(#fg)" opacity=".35"/></svg>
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
      <div class="kpi"><div class="l">Waiting on you</div><div class="v ${tasks.filter(t => t.stage === 'tested').length ? 'attn' : ''}">${tasks.filter(t => t.stage === 'tested').length}</div><div class="s">tested, needs validation</div></div>
      <div class="kpi"><div class="l">Blocked systems</div><div class="v" style="color:${Object.values(d.metrics.systems).filter(x => x.blockedBy.length).length ? 'var(--status-blocked)' : 'inherit'}">${Object.values(d.metrics.systems).filter(x => x.blockedBy.length).length}</div><div class="s">waiting on dependencies</div></div>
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
      ${meta.testCommand ? `<button class="btn sm ghost" data-act="runTests" data-project="${meta.id}" data-path="${esc(w.path)}" title="Run tests here">${ic('play', 12)}Tests</button>` : ''}</span>${s1}${s2}${s3}${s4}${s5}${s6}${s7}</div>`;
  }).join('')}</div>`;
}

// ================= CHAT =================
// A full conversation view for any session, read from its transcript. Dashboard-launched agents
// can be driven from here; Claude app sessions get messages through the hook.
const C = { attach: [], sid: null, items: [], start: 0, end: 0, results: {}, open: new Set(), pending: [], data: null, timer: null, busyFetch: false };

function md(src) {
  // small, safe markdown: everything is escaped first
  const blocks = []; let text = String(src || '').replace(/\r/g, '');
  text = text.replace(/```(\w*)\n?([\s\S]*?)```/g, (_, lang, code) => { blocks.push(`<pre class="code">${esc(code.replace(/\n$/, ''))}${copyBtn()}</pre>`); return `\u0000${blocks.length - 1}\u0000`; });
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
    <button type="button" class="cjump" id="cjump" data-act="chatJump" hidden title="Jump to the latest message" aria-label="Jump to the latest message"></button>
    <div class="cfoot"><div id="cperms"></div><div id="cplan"></div><div class="cstatus" id="cstatus"></div><div class="csug" id="csug"></div>
      <form class="cin" data-form="chat"><div class="catt" id="catt"></div><textarea name="text" rows="1" placeholder="Enter instruction…" aria-label="Instruction"></textarea>
      <input type="file" id="cfile" accept="image/*" multiple hidden>
      <div class="cbtns" id="cbtns"></div></form><div class="cnote" id="cnote"></div></div></div>`;
}

// Unsent text survives leaving the page, switching conversations and restarting (per conversation, this device).
const DRAFT_TTL = 14 * 86400000;
const draftGet = key => { try { const d = JSON.parse(localStorage['db_draft:' + key] || 'null'); return d && Date.now() - d.at < DRAFT_TTL ? d.text : ''; } catch { return ''; } };
const draftSet = (key, text) => { if (text && text.trim()) localStorage['db_draft:' + key] = JSON.stringify({ text, at: Date.now() }); else localStorage.removeItem('db_draft:' + key); };
function restoreChatDraft() {
  const ta = $('form[data-form=chat] textarea'); if (!ta || !C.sid || ta.value) return;
  const d = draftGet(C.sid); if (!d) return;
  ta.value = d; ta.style.height = 'auto'; ta.style.height = Math.min(220, ta.scrollHeight) + 'px';
}
async function openChat(sid) {
  if (C.sid !== sid) Object.assign(C, { sug: null, sugKey: null, sid, items: [], start: 0, end: 0, results: {}, open: new Set(), pending: [], data: null });
  restoreChatDraft();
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
  } catch (e) {
    if (initial && !C.data && !C.items.length) $('#clog') && ($('#clog').innerHTML = `<div class="empty"><b>Can't open this conversation</b>${esc(e.message)}</div>`);
  }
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

const hms = t => t ? new Date(t).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }) : '';
const durTxt = ms => ms == null || ms < 0 ? '' : ms < 1000 ? ms + 'ms' : ms < 60000 ? (ms / 1000).toFixed(1) + 's' : Math.round(ms / 60000) + 'm';
function toolLine(t) {
  const r = C.results[t.id]; const open = C.open.has(t.id);
  const st = !r ? 'run' : r.error ? 'err' : 'ok';
  const d = r && r.at && t.at ? durTxt(r.at - t.at) : '';
  return `<div class="tline ${st} ${open ? 'open' : ''}" data-act="toggleTool" data-id="${t.id}"><div class="th"><i></i><b>${esc(t.name)}</b><span title="${esc(t.detail)}">${esc(t.detail)}</span><em>${d}</em><em class="st">${st === 'run' ? 'running' : st === 'err' ? 'error' : ''}</em></div>${r && r.images && r.images.length ? imgs(r.images, 'tim') : ''}
    ${open ? `<div class="xbody"><div class="tl3">Input</div><pre>${esc(t.input)}${copyBtn()}</pre>${r ? `<div class="tl3">${r.error ? 'Error' : 'Output'}</div><pre class="${r.error ? 'e' : ''}">${esc(r.text || '(empty)')}${copyBtn()}</pre>` : '<div class="tl3">Running</div>'}</div>` : ''}</div>`;
}
const copyBtn = () => `<button type="button" class="iconbtn copybtn" data-act="copyPre" title="Copy">${ic('copy', 13)}</button>`;
// A group of consecutive tool runs is one execution panel; long groups collapse to the latest steps.
function xpanel(g) {
  const res = g.map(t => C.results[t.id]); const running = res.some(r => !r); const errs = res.filter(r => r && r.error).length;
  const st = running ? 'run' : errs ? 'err' : 'ok';
  const label = running ? 'Executing' : errs ? `${errs} error${errs > 1 ? 's' : ''}` : 'Completed';
  const key = 'g:' + g[0].id;
  // completed groups fold to their header; running ones show the latest steps; failures stay open (and lead with the failures)
  const showAll = st === 'err' ? !C.open.has(key + ':fold') : C.open.has(key);
  const failed = g.filter(t => C.results[t.id] && C.results[t.id].error);
  const shown = showAll ? g : st === 'ok' ? [] : st === 'err' ? failed : g.slice(-3);
  return `<div class="je"><div class="jm"><span class="jw">EXEC</span><span class="jt">${hms(g[0].at)}</span></div><div class="xpanel">
    <div class="xhead" data-act="toggleTool" data-id="${st === 'err' ? key + ':fold' : key}" role="button" aria-expanded="${showAll}" title="${showAll ? 'Collapse' : 'Show all steps'}">${ic(showAll ? 'chevron-down' : 'chevron-right', 13)}${ic('terminal', 13)}<span>${g.length} step${g.length > 1 ? 's' : ''}</span><span class="xs ${st}">${label}</span></div>
    ${!showAll && shown.length && shown.length < g.length ? `<div class="xmore" data-act="toggleTool" data-id="${key}">${ic('chevron-right', 12)} ${g.length - shown.length} other step${g.length - shown.length > 1 ? 's' : ''}</div>` : ''}${shown.map(toolLine).join('')}</div></div>`;
}

function drawChatLog(scrollToEnd) {
  const log = $('#clog'); if (!log) return;
  const atBottom = scrollToEnd || log.scrollHeight - log.scrollTop - log.clientHeight < 80;
  const html = []; let group = [];
  const flush = () => { if (group.length) { html.push(xpanel(group)); group = []; } };
  const who = S.route.view === 'assistant' ? 'ASSIST' : 'AGENT';
  if (C.start > 0) html.push(`<div class="cearly"><button class="btn sm ghost" data-act="chatEarlier">Load earlier entries</button></div>`);
  for (const it of C.items) {
    if (it.kind === 'tool') { group.push(it); continue; }
    if (it.kind === 'plan') continue;
    flush();
    if (it.kind === 'user') html.push(`<div class="je user"><div class="jm"><span class="jw">YOU</span><span class="jt">${hms(it.at)}</span></div><div>${it.text ? `<div class="jb">${esc(it.text)}</div>` : ''}${imgs(it.images)}</div></div>`);
    else if (it.kind === 'assistant') html.push(`<div class="je"><div class="jm"><span class="jw">${who}</span><span class="jt">${hms(it.at)}</span></div><div class="ma">${md(it.text)}${imgs(it.images)}</div></div>`);
    else if (it.kind === 'divider') html.push(`<div class="cdiv"><span>${esc(it.text)}</span></div>`);
  }
  flush();
  for (const p of C.pending) html.push(`<div class="je user pending"><div class="jm"><span class="jw">YOU</span><span class="jt">${p.how === 'inbox' ? (p.delivered ? 'delivered' : 'queued') : p.queued ? 'queued' : 'sending'}</span></div><div>${p.text ? `<div class="jb">${esc(p.text)}</div>` : ''}${imgs(p.images)}${p.how === 'inbox' && !p.delivered ? '<div class="faint small" style="margin-top:4px">Queued: delivered at its next step</div>' : ''}</div></div>`);
  if (!C.items.length && !C.pending.length) html.push(`<div class="empty small"><b>No entries yet</b>Send an instruction to begin.</div>`);
  const before = log.childElementCount;
  log.innerHTML = html.join('');
  // entries off screen are laid out lazily (content-visibility), so heights settle over a few frames: stay pinned
  if (atBottom) { const pin = n => { log.scrollTop = log.scrollHeight; if (n) requestAnimationFrame(() => pin(n - 1)); else syncJump(); }; pin(4); C.unseen = 0; }
  else if (!scrollToEnd && log.childElementCount > before) C.unseen = (C.unseen || 0) + (log.childElementCount - before);
  syncJump();
}
// Reading earlier messages never gets interrupted; a button offers the way back to the latest.
function syncJump() {
  const log = $('#clog'), b = $('#cjump'); if (!log || !b) return;
  const away = log.scrollHeight - log.scrollTop - log.clientHeight > 160;
  if (!away) C.unseen = 0;
  b.hidden = !away;
  const f = document.querySelector('.cfoot'); if (f) b.style.bottom = (f.offsetHeight + 12) + 'px';
  b.innerHTML = ic('arrow-down', 15) + (C.unseen ? `<span>${C.unseen} new</span>` : '<span>Latest</span>');
}
document.addEventListener('scroll', e => { if (e.target && e.target.id === 'clog') syncJump(); }, true);

// "Resume after limit": when this agent runs out of usage, Dandori tells it to carry on once the limit resets.
function refillBtn(sid) {
  const rf = (S.state.refill || {})[sid]; const on = !!(rf && rf.on);
  const t = !on ? 'Resume after limit: off. Turn on to continue this agent automatically when its usage limit resets'
    : rf.limitedAt ? 'Resume after limit: on, waiting for the usage limit to reset' : 'Resume after limit: on. This agent continues automatically when its usage limit resets';
  return `<button type="button" class="iconbtn sec ${on ? 'on' : ''}" data-act="refillToggle" data-sid="${esc(sid)}" data-on="${on ? '0' : '1'}" aria-pressed="${on}" data-label="${on ? (rf.limitedAt ? 'Resume after limit: on, waiting' : 'Resume after limit: on') : 'Resume after limit: off'}" title="${esc(t)}">${ic('rotate-ccw', 14)}</button>`;
}
function drawChatChrome() {
  const d = C.data; if (!d || !$('#chead')) return;
  const a = d.agent; const run = d.run; const managed = !!run;
  const state = a ? a.state : run && run.alive ? (run.busy ? 'working' : 'idle') : 'stopped';
  const [label, color] = STATE[state] || ['Stopped', 'var(--faint)'];
  const name = a?.name || (S.state.labels || {})[C.sid] || run?.name || 'Session';
  const pid = a?.projectId || run?.projectId;
  const isAs = S.route.view === 'assistant';
  const conv = isAs ? (asList || []).find(c => c.sessionId === C.sid) : null;
  const perms0 = managed && run.alive ? (run.pending || []) : [];
  const [lbl, col] = perms0.length ? ['Awaiting approval', 'var(--status-attention)'] : [label, color];
  const meta = [pid && !isAs ? `<a href="#/p/${pid}">${esc(projById(pid)?.name || pid)}</a>` : '', isAs ? esc(conv ? conv.title : 'Conversation') : `<span title="${esc(a?.cwd || run?.cwd || '')}">${esc(a?.cwd || run?.cwd || '')}</span>`,
    a?.work ? `working on ${esc(a.work.taskId)}` : '', run && run.provider && run.provider !== 'claude' ? esc(provLabel(run.provider)) : '', a?.model ? esc(modelName(a.model)) : run?.model ? esc(modelName(run.model)) : '', a?.context ? K(a.context) + ' context' : '', (a?.cost ?? run?.cost) != null ? '$' + (a?.cost ?? run?.cost).toFixed(2) : ''].filter(Boolean).join(' · ');
  const row = isAs ? `<div class="crow"><span class="aicon">${ic('message-square-text', 15)}</span><div class="ct"><b>Assistant</b><span>${meta}</span></div><span class="state" style="--c:${col}">${lbl}</span>
      <select id="ashist" title="Earlier conversations"><option value="">History…</option>${(asList || []).map(c => `<option value="${c.sessionId}" ${c.sessionId === C.sid ? 'disabled' : ''}>${esc(c.title)} · ${ago(c.lastActivity)}</option>`).join('')}</select>
      <button type="button" class="btn sm pri" data-act="asNew">${ic('plus', 13)}New chat</button></div>`
    : `<div class="crow"><a class="iconbtn" href="#/agents" title="Back to agents">${ic('arrow-left', 16)}</a><div class="ct"><b>${esc(name)}</b><span>${meta}</span></div><button type="button" class="iconbtn sec" data-act="renameAgent" data-sid="${C.sid}" title="Rename">${ic('pencil', 14)}</button>${refillBtn(C.sid)}${(() => { const p = !!(S.state.pins || {})[C.sid]; return `<button type="button" class="iconbtn sec ${p ? 'on' : ''}" data-act="pinAgent" data-sid="${C.sid}" aria-pressed="${p}" data-label="${p ? 'Unpin from the agents list' : 'Pin to the agents list'}" title="${p ? 'Unpin from the top of the agents list' : 'Pin to the top of the agents list'}">${ic(p ? 'pin-off' : 'pin', 14)}</button>`; })()}
      ${a && a.role === 'lead' ? `<span class="tag c" style="--c:var(--status-info)">${ic('user-cog', 12)}Lead</span>` : ''}<span class="state" style="--c:${col}">${lbl}</span>
      ${a && a.health.suggestFresh ? `<button class="btn sm sec" data-act="handoff" data-sid="${C.sid}" title="Start a fresh session from a handover brief">${ic('rotate-ccw', 13)}Fresh session</button>` : ''}
      ${a ? `<button class="iconbtn danger sec" data-act="shutdown" data-sid="${C.sid}" title="Shut down this agent">${ic('power', 16)}</button>` : managed && !run.alive ? `<button class="btn sm ghost danger sec" data-act="forgetRun" data-run="${run.id}" data-name="${esc(run.name)}" title="Remove from Dandori">${ic('x', 13)}Forget</button>` : ''}${managed && run.alive ? `<button type="button" class="btn danger msec" data-act="chatStop" title="End the agent's process (the conversation is kept)">${ic('square', 14)}Stop the agent</button>` : ''}${moreBtn('Agent actions')}</div>`;
  const PERM = Object.fromEntries(Object.entries(PERM_MODE).map(([k, v]) => [k, v[0]]));
  const strip = managed ? `<div class="strip">
      ${!isAs ? `<span class="sl">Permissions</span><select id="cperm" class="${run.permissionMode === 'bypassPermissions' ? 'danger-mode' : ''}" title="Changing permissions restarts the agent; the conversation is kept">${['acceptEdits', 'auto', 'plan', 'bypassPermissions'].map(m => `<option value="${m}" ${run.permissionMode === m ? 'selected' : ''}>${PERM[m]}</option>`).join('')}</select>
      ${run.permissionMode === 'bypassPermissions' ? `<span class="riskflag" title="This agent runs every action without asking">${ic('shield-alert', 12)}No permission checks</span>` : ''}
      <label class="chk" title="Can read and use board tools, but file-editing tools are disabled"><input type="checkbox" id="cro" ${run.readOnly ? 'checked' : ''}>Read-only</label><span class="sep"></span>` : ''}
      <span class="sl">Model</span><select id="cmodel" title="${esc(provLabel(run.provider))} model; applies from the next message">${modelOpts(modelsCached(run.accountId), run.model || '')}</select>
      <span class="sl">Effort</span><select id="ceffort" title="Reasoning effort for this model">${effortOptsFor(modelsCached(run.accountId), run.model, run.effort)}</select>
      <label class="chk" ${run.provider && run.provider !== 'claude' && run.provider !== 'openrouter' ? 'hidden' : ''} title="${esc(run.applied && !run.applied.ultracodeAvailable ? 'Ultracode is not available on this model.' : ULTRA_HINT)}"><input type="checkbox" id="cultra" ${run.ultracode ? 'checked' : ''} ${run.applied && !run.applied.ultracodeAvailable && !run.ultracode ? 'disabled' : ''}>Ultracode</label>
      ${!isAs ? `<span class="sep"></span>${prodControl(C.sid, managed)}<button class="btn sm ghost" data-act="addFolder" title="${esc((run.addDirs || []).length ? 'Extra folders: ' + run.addDirs.join(', ') : 'Give this agent access to another folder')}">${ic('folder-plus', 13)}Folder${(run.addDirs || []).length ? ` (${run.addDirs.length})` : ''}</button>` : ''}
    </div>` : (!isAs && a ? `<div class="strip"><span class="sl">Claude app session</span><span class="faint small">Settings are controlled in the Claude app.</span><span class="sep"></span>${prodControl(C.sid, false)}</div>` : '');
  // phones: a one-line summary of the settings opens them in a sheet (the strip is for wide screens)
  const sumBits = managed ? [run.provider && run.provider !== 'claude' ? provLabel(run.provider) : '', a?.model || run.model ? modelName(a?.model || run.model) : '', !isAs ? PERM[run.permissionMode] || run.permissionMode : '', run.effort ? (EFFORT_LABEL[run.effort] || run.effort) + ' effort' : 'Default effort', run.readOnly && !isAs ? 'Read-only' : '', run.ultracode ? 'Ultracode' : ''].filter(Boolean) : ['Settings in the Claude app'];
  const csum = (managed || (!isAs && a)) ? `<div class="csum"><span>${esc(sumBits.join(' · '))}</span><button type="button" class="btn sm" data-act="chatSettings" title="${esc('Configure: ' + sumBits.join(' · '))}" aria-label="Configure this agent">${ic('sliders-horizontal', 14)}Configure</button></div>` : '';
  const head = row + strip + csum;
  if (!$('#chead').contains(document.activeElement) && $('#chead').innerHTML !== head) $('#chead').innerHTML = head;
  refreshChatSettings();
  if (isAs) { const ta = $('.cin textarea'); if (ta && !ta.dataset.as) { ta.dataset.as = 1; ta.placeholder = 'Ask anything…'; } }

  // status line
  const t = a?.lastTool;
  let status = '';
  const nPerm = managed && run.alive ? (run.pending || []).length : 0;
  if (nPerm) status = `<i style="background:var(--info)"></i>Waiting for your permission (${nPerm})`;
  else if (state === 'working') status = `<i class="spin"></i>${t && !t.done ? `${esc(t.name)} · ${esc(t.detail)} <span class="faint">${ago(t.at)}</span>` : 'Thinking…'}`;
  else if (state === 'waiting') status = `<i style="background:var(--info)"></i>Waiting for your answer`;
  else if (state === 'stopped') status = managed ? `<i style="background:var(--faint)"></i>Stopped — send a message to resume this conversation` : `<i style="background:var(--faint)"></i>Not running`;
  else status = `<i style="background:${color}"></i>${label}${a?.statusSince ? ' · ' + ago(a.statusSince) : ''}`;
  const rf = (S.state.refill || {})[C.sid];
  if (rf && rf.limitedAt) status += ` <span class="faint">· out of usage: resumes when the limit resets</span>`;
  $('#cstatus').innerHTML = status;
  // pinned plan
  const plan = currentPlan(C.items);
  const icon = { completed: ic('check', 12), in_progress: ic('chevron-right', 12), pending: ic('circle', 9) };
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
  const btns = `<span class="lead"><button type="button" class="iconbtn" data-act="chatAttach" title="Attach images (or paste / drop them)">${ic('paperclip', 15)}</button><button type="button" class="iconbtn" data-act="chatExpand" title="Expand the composer for long instructions">${ic('maximize-2', 14)}</button></span><span class="hint kbdhint">Enter to send · Shift+Enter new line</span>${managed && run.alive && run.busy ? `<button type="button" class="btn sm warnb" data-act="chatInterrupt" title="Stop the current step; the agent waits for your next instruction">${ic('pause', 13)}Interrupt</button>` : ''}${managed && run.alive ? `<button type="button" class="btn sm ghost danger cstop" data-act="chatStop" title="End the agent's process (the conversation is kept)">${ic('square', 12)}Stop</button>` : ''}<button type="button" class="iconbtn cmic" data-act="voiceToggle" title="Speak instead of typing" aria-label="Speak instead of typing">${ic('mic', 16)}</button><button class="btn sm pri csend" id="csend">${ic('send', 13)}Send</button>`;
  if ($('#cbtns').innerHTML !== btns) $('#cbtns').innerHTML = btns;
  syncSendBtn();
  $('#cnote').innerHTML = managed ? '' : !a ? 'Not running anywhere. Send a message to continue this conversation here; it runs in the Dandori agent host with its original folder and permission mode.' : `Claude app session — ${d.hookInstalled ? (state === 'working' ? 'messages reach it at its next step.' : 'messages wait until it next runs; prompt it in the Claude app to wake it.') : 'install the message hook in Integrations so messages reach it.'}${d.inbox ? ` <b>${d.inbox} waiting.</b>` : ''}${state !== 'working' ? ` <button type="button" class="btn sm" data-act="takeOver" title="Continue this conversation in Dandori instead of the Claude app">Move to Dandori${d.inbox ? ' and deliver' : ''}</button>` : ''}`;
}

// The agent's settings as a vertical form (phones open it in a sheet). Same control ids as the wide strip;
// the change handlers look them up inside whichever container the control is in.
function chatSettingsForm() {
  const d = C.data; if (!d) return '';
  const a = d.agent, run = d.run, managed = !!run, isAs = S.route.view === 'assistant';
  const PERM = { acceptEdits: 'Edit files: asks before commands', auto: 'Auto: approves safe actions', plan: 'Plan only: no changes', bypassPermissions: 'No permission checks: runs everything' };
  const f = (label, control, help = '') => `<div class="ff"><span class="fl">${label}</span>${control}${help ? `<span class="fh">${help}</span>` : ''}</div>`;
  const tg = (label, control, help) => `<label class="ft">${control}<span><b>${label}</b>${help ? `<span class="fh">${help}</span>` : ''}</span></label>`;
  const cwd = a?.cwd || run?.cwd || '';
  if (!managed) return `<div class="csform">
    <div class="note">This is a Claude app session: model, permissions and effort are set in the Claude app.</div>
    ${f('Working directory', `<span class="fv mono">${esc(cwd || '—')}</span>`)}
    ${!isAs && a ? f('Automatic prompting', prodControl(C.sid, false), 'Only agents launched from Dandori can be woken.') : ''}</div>`;
  return `<div class="csform">
    ${f('Account', `<span class="fv">${esc(acctById(run.accountId || 'claude')?.label || run.accountId || 'This computer')} · ${esc(provLabel(run.provider))}</span>`)}
    ${f('Model', `<select id="cmodel">${modelOpts(modelsCached(run.accountId), run.model || '')}</select>`, (a?.model ? 'Now running: ' + esc(modelName(a.model)) + '. ' : '') + 'Changes apply from the next message.')}
    ${!isAs ? f('Permissions', `<select id="cperm" class="${run.permissionMode === 'bypassPermissions' ? 'danger-mode' : ''}">${['acceptEdits', 'auto', 'plan', 'bypassPermissions'].map(m => `<option value="${m}" ${run.permissionMode === m ? 'selected' : ''}>${PERM[m]}</option>`).join('')}</select>`,
      (run.permissionMode === 'bypassPermissions' ? `<span class="riskflag">${ic('shield-alert', 12)}No permission checks: every action runs without asking.</span> ` : '') + 'Controls which actions need your approval. Changing it restarts the agent after you confirm; the conversation is kept.') : ''}
    ${f('Effort', `<select id="ceffort">${effortOptsFor(modelsCached(run.accountId), run.model, run.effort)}</select>`, 'Reasoning effort for this model.')}
    <div class="fgroup">
    ${!isAs ? tg('Read-only', `<input type="checkbox" id="cro" ${run.readOnly ? 'checked' : ''}>`, 'Can read and use board tools; file-editing tools are off. Changing it restarts the agent after you confirm.') : ''}
    ${run.provider && run.provider !== 'claude' && run.provider !== 'openrouter' ? '' : tg('Ultracode', `<input type="checkbox" id="cultra" ${run.ultracode ? 'checked' : ''} ${run.applied && !run.applied.ultracodeAvailable && !run.ultracode ? 'disabled' : ''}>`, esc(run.applied && !run.applied.ultracodeAvailable ? 'Not available on this model.' : ULTRA_HINT))}
    </div>
    ${!isAs ? f('Automatic prompting', prodControl(C.sid, true), 'When the agent has been idle this many minutes, nudge it to check the board for work.') : ''}
    ${f('Working directory', `<span class="fv mono">${esc(cwd || '—')}</span>${(run.addDirs || []).length ? `<span class="fv mono">${run.addDirs.map(esc).join('<br>')}</span>` : ''}`)}
    ${!isAs ? `<button type="button" class="btn" data-act="addFolder">${ic('folder-plus', 14)}Add a folder</button>` : ''}
  </div>`;
}
function refreshChatSettings(force) {
  const sh = $('#sheet'); if (sh.hidden || sh.dataset.kind !== 'chatset') return;
  if (!force && sh.contains(document.activeElement) && /SELECT|INPUT/.test(document.activeElement.tagName)) return;
  const box = sh.querySelector('.sitems'); const html = chatSettingsForm(); if (box && box.innerHTML !== html) box.innerHTML = html;
}
function chatSettingsOpen() { openSheet('Agent settings', chatSettingsForm()); $('#sheet').dataset.kind = 'chatset'; }

// Whether a message goes straight in, or waits for the agent to finish its current step.
function chatQueues() {
  const d = C.data; if (!d) return false; const run = d.run;
  if (run) return !!(run.alive && run.busy);
  return !!d.agent && d.agent.state === 'working';
}
// ---------- voice input: speak into the composer ----------
// Two engines, chosen per device (Settings > Agent behaviour > Voice input, or tap the engine name while recording):
//   browser: the browser's own speech recognition (Safari on iPhone, Chrome, Edge); live words as you speak
//   local:   recorded here, transcribed on the PC by whisper.cpp (lib/voice.js); works everywhere, incl. the desktop app
// The waveform comes from the microphone stream in both cases. Text lands at the cursor, never sent automatically.
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
const browserVoiceOk = () => !!SR && !IS_APP; // the desktop app's Chromium has no speech service behind it
const voicePref = () => ['browser', 'local'].includes(localStorage.db_voice) ? localStorage.db_voice : 'auto';
const voiceEngine = () => { const p = voicePref(); return p === 'auto' ? (browserVoiceOk() ? 'browser' : 'local') : p === 'browser' && !browserVoiceOk() ? 'local' : p; };
const V = { on: false };
function voiceInsert(text) {
  const ta = $('form[data-form=chat] textarea'); if (!ta || !text) return;
  const s0 = ta.selectionStart ?? ta.value.length, e0 = ta.selectionEnd ?? ta.value.length;
  const before = ta.value.slice(0, s0), after = ta.value.slice(e0);
  const add = (before && !/\s$/.test(before) ? ' ' : '') + text.trim() + (after && !/^\s/.test(after) ? ' ' : '');
  ta.value = before + add + after; const c = (before + add).length; ta.setSelectionRange(c, c);
  ta.dispatchEvent(new Event('input', { bubbles: true }));
}
function voiceBar() {
  let bar = $('#cvoice'); const form = $('form[data-form=chat]'); if (!form) return null;
  if (!bar) { bar = document.createElement('div'); bar.id = 'cvoice'; bar.className = 'cvoice'; form.insertBefore(bar, $('#cbtns'));
    bar.innerHTML = `<button type="button" class="iconbtn" data-act="voiceCancel" title="Cancel recording" aria-label="Cancel recording">${ic('x', 16)}</button>
      <canvas class="cvw" aria-hidden="true"></canvas><span class="cvt mono">0:00</span>
      <button type="button" class="btn sm ghost cve" data-act="voiceSwap" title="Switch between the browser's speech recognition and transcription on the PC"></button>
      <button type="button" class="iconbtn cvd" data-act="voiceDone" title="Finish and insert the text" aria-label="Finish and insert the text">${ic('check', 16)}</button><div class="cvi" aria-live="polite"></div>`; }
  bar.querySelector('.cve').textContent = V.engine === 'browser' ? 'Browser' : 'This PC';
  return bar;
}
async function voiceStart() {
  if (V.on) return; const engine = voiceEngine();
  Object.assign(V, { on: true, engine, chunks: [], levels: [], interim: '', final: '', t0: Date.now(), busy: false });
  const form = $('form[data-form=chat]'); form && form.classList.add('recording'); voiceBar();
  try { V.stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } }); }
  catch (e) { if (engine === 'local') { voiceStop(true); return fail(new Error('Dandori could not use the microphone: ' + (e.message || e.name) + '. Allow microphone access for this site.')); } }
  if (V.stream) {
    const AC = window.AudioContext || window.webkitAudioContext; V.ctx = new AC();
    const src = V.ctx.createMediaStreamSource(V.stream); V.an = V.ctx.createAnalyser(); V.an.fftSize = 1024; src.connect(V.an);
    if (engine === 'local') { V.proc = V.ctx.createScriptProcessor(4096, 1, 1); V.proc.onaudioprocess = ev => { if (V.on) V.chunks.push(new Float32Array(ev.inputBuffer.getChannelData(0))); }; src.connect(V.proc); V.proc.connect(V.ctx.destination); }
  }
  if (engine === 'browser') {
    const r = V.rec = new SR(); r.continuous = true; r.interimResults = true; r.lang = navigator.language || 'en-US';
    r.onresult = ev => { let interim = ''; for (let i = ev.resultIndex; i < ev.results.length; i++) { const t = ev.results[i][0].transcript; if (ev.results[i].isFinal) V.final += t + ' '; else interim += t; } V.interim = interim; const el = $('#cvoice .cvi'); if (el) el.textContent = (V.final + interim).trim(); };
    r.onerror = ev => { if (ev.error === 'no-speech' || ev.error === 'aborted') return; toast('Speech recognition: ' + ev.error + (ev.error === 'not-allowed' ? ' (allow the microphone for this site)' : ev.error === 'network' ? ' (switch to This PC)' : ''), true); };
    r.onend = () => { if (V.on && V.engine === 'browser' && !V.stopping) { try { r.start(); } catch {} } }; // browsers end sessions on pauses; keep listening
    try { r.start(); } catch (e) { voiceStop(true); return fail(e); }
  }
  voiceDraw();
}
function voiceDraw() {
  if (!V.on) return; const cv = $('#cvoice .cvw'); const tEl = $('#cvoice .cvt');
  const secs = Math.floor((Date.now() - V.t0) / 1000); if (tEl) tEl.textContent = Math.floor(secs / 60) + ':' + String(secs % 60).padStart(2, '0');
  if (secs >= 600) { voiceDoneNow(); return; } // ten minutes at most
  if (cv) {
    const dpr = window.devicePixelRatio || 1, w = cv.clientWidth, h = cv.clientHeight;
    if (cv.width !== Math.round(w * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
    let lvl = 0; if (V.an) { const d = new Uint8Array(V.an.fftSize); V.an.getByteTimeDomainData(d); let sum = 0; for (const x of d) sum += (x - 128) ** 2; lvl = Math.min(1, Math.sqrt(sum / d.length) / 40); } else lvl = 0.15 + 0.1 * Math.sin(Date.now() / 180);
    V.levels.push(lvl); const n = Math.max(8, Math.floor(w / 4)); if (V.levels.length > n) V.levels.splice(0, V.levels.length - n);
    const g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, h);
    g.fillStyle = getComputedStyle(cv).color;
    V.levels.forEach((l, i) => { const bh = Math.max(2, l * (h - 2)); g.fillRect(w - (V.levels.length - i) * 4, (h - bh) / 2, 2, bh); });
  }
  V.raf = requestAnimationFrame(voiceDraw);
}
function voiceStop(cancel) {
  V.on = false; V.stopping = true; cancelAnimationFrame(V.raf);
  try { V.rec && V.rec.stop(); } catch {} try { V.proc && V.proc.disconnect(); } catch {}
  try { V.stream && V.stream.getTracks().forEach(t => t.stop()); } catch {} try { V.ctx && V.ctx.close(); } catch {}
  const form = $('form[data-form=chat]'); form && form.classList.remove('recording'); const bar = $('#cvoice'); if (bar) bar.remove();
  const rec = V.rec; V.rec = null; V.stream = null; V.proc = null; V.an = null; V.ctx && (V.rate = V.ctx.sampleRate); V.ctx = null; V.stopping = false;
  if (cancel) { V.chunks = []; return; }
  return rec;
}
// downsample the recording to 16 kHz mono and wrap it as 16-bit WAV (what whisper.cpp reads)
function voiceWav(chunks, rate) {
  const len = chunks.reduce((a, c) => a + c.length, 0); const all = new Float32Array(len); let o = 0; for (const c of chunks) { all.set(c, o); o += c.length; }
  const ratio = rate / 16000, n = Math.floor(len / ratio), pcm = new Int16Array(n);
  for (let i = 0; i < n; i++) { const a = Math.floor(i * ratio), b = Math.min(len, Math.floor((i + 1) * ratio)); let s = 0; for (let j = a; j < b; j++) s += all[j]; const v = Math.max(-1, Math.min(1, s / Math.max(1, b - a))); pcm[i] = v < 0 ? v * 0x8000 : v * 0x7fff; }
  const buf = new ArrayBuffer(44 + pcm.length * 2), dv = new DataView(buf); const str = (p, t) => { for (let i = 0; i < t.length; i++) dv.setUint8(p + i, t.charCodeAt(i)); };
  str(0, 'RIFF'); dv.setUint32(4, 36 + pcm.length * 2, true); str(8, 'WAVE'); str(12, 'fmt '); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
  dv.setUint32(24, 16000, true); dv.setUint32(28, 32000, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true); str(36, 'data'); dv.setUint32(40, pcm.length * 2, true);
  new Int16Array(buf, 44).set(pcm); return new Uint8Array(buf);
}
async function voiceDoneNow() {
  const engine = V.engine; const chunks = V.chunks || []; const text0 = (V.final + ' ' + (V.interim || '')).trim();
  voiceStop(false);
  if (engine === 'browser') { voiceInsert(text0); return; }
  if (!chunks.length) return;
  const wav = voiceWav(chunks, V.rate || 48000); let bin = ''; for (let i = 0; i < wav.length; i += 0x8000) bin += String.fromCharCode.apply(null, wav.subarray(i, i + 0x8000));
  toast('Transcribing on the PC…');
  try { const r = await api('POST', '/api/transcribe', { audio: btoa(bin) }); if (r.text) voiceInsert(r.text); else toast('Nothing was heard', true); }
  catch (e) { fail(/not set up/.test(e.message) ? new Error('Transcription on the PC is not set up yet. Settings > Agent behaviour > Voice input > Set up.') : e); }
}

async function chatSend(text, images = []) {
  const d = C.data; const managed = !!d?.run;
  if (C.sending) return; C.sending = true; syncSendBtn();
  const clientId = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  C.pending.push({ text, images: images.map(i => i.url), at: Date.now(), how: managed || !d?.agent ? 'run' : 'inbox', queued: chatQueues() }); drawChatLog(true);
  // one retry on a dropped connection; the client id lets the server ignore the copy if the first got through
  const body = { text, clientId, images: images.map(({ name, type, data }) => ({ name, type, data })) };
  try {
    try {
      try { await api('POST', `/api/sessions/${C.sid}/message`, body); }
      catch (e) { if (!isBudgetErr(e)) throw e; if (!await overBudgetOk(e)) throw new Error('Not sent: the account is over its usage budget. Your text is back in the box.'); body.overBudget = true; await api('POST', `/api/sessions/${C.sid}/message`, body); }
    }
    catch (e) { if (!/fetch|network|Failed/i.test(e.message)) throw e; await new Promise(r => setTimeout(r, 1500)); await api('POST', `/api/sessions/${C.sid}/message`, body); }
    setTimeout(() => chatFetch(false), 600);
  }
  catch (e) {
    C.pending = C.pending.filter(p => p.text !== text); drawChatLog(); fail(e);
    // give the text back so nothing is lost
    const ta = $('form[data-form=chat] textarea'); if (ta && !ta.value && text) { ta.value = text; draftSet(C.sid, text); }
  }
  finally { C.sending = false; syncSendBtn(); }
}
function syncSendBtn() {
  const b = $('#csend'); if (!b) return;
  const q = chatQueues();
  b.disabled = !!C.sending;
  const html = C.sending ? `${ic('loader', 13)}Sending` : `${ic('send', 13)}${q ? 'Queue' : 'Send'}`;
  if (b.innerHTML !== html) b.innerHTML = html;
  b.title = q ? 'The agent is mid-step: your message is delivered when the step finishes' : 'Send now';
}

function imgs(list, cls = 'cim') { return list && list.length ? `<div class="${cls}">${list.map(u => `<img src="${esc(u)}" data-act="viewImg" alt="image">`).join('')}</div>` : ''; }
function drawAttach() {
  const el = $('#catt'); if (!el) return;
  el.innerHTML = C.attach.map((a, i) => `<span class="att"><img src="${a.url}"><button type="button" data-act="unattach" data-i="${i}" title="Remove">${ic('x', 11)}</button></span>`).join('');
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
document.addEventListener('change', async e => {
  if (e.target.id !== 'importFile' || !e.target.files || !e.target.files[0]) return;
  const file = e.target.files[0]; const pid = curProject(); e.target.value = '';
  if (file.size > 2 * 1024 * 1024) return toast('That file is over 2 MB', true);
  try {
    const text = await file.text();
    const r = await api('POST', `/api/projects/${pid}/import-upload`, { name: file.name, text });
    closeModal(); toast(`Imported "${r.master.title}" with ${r.subs} subdirective${r.subs === 1 ? '' : 's'}; Dandori kept a copy`);
    await loadProject(pid); render(true);
  } catch (err) { fail(err); }
});
document.addEventListener('change', e => { if (e.target.id === 'cfile') { addImages([...e.target.files]); e.target.value = ''; } });
document.addEventListener('dragover', e => { if (e.target.closest('.chat') && [...(e.dataTransfer?.items || [])].some(i => i.kind === 'file')) { e.preventDefault(); $('.chat').classList.add('dropping'); } });
document.addEventListener('dragleave', e => { if (e.target.classList?.contains('chat')) e.target.classList.remove('dropping'); });
document.addEventListener('drop', e => { const c = e.target.closest('.chat'); if (!c || !e.dataTransfer?.files?.length) return; e.preventDefault(); c.classList.remove('dropping'); addImages([...e.dataTransfer.files]); });
document.addEventListener('keydown', e => {
  const ta = e.target.closest?.('form[data-form=chat] textarea'); if (!ta) return;
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); ta.form.requestSubmit(); }
  if (e.key === 'Tab' && !e.shiftKey && !ta.value && C.sug && C.sug.next) { e.preventDefault(); ta.value = C.sug.next; ta.dispatchEvent(new Event('input', { bubbles: true })); }
});
document.addEventListener('input', e => {
  const ta = e.target.closest?.('form[data-form=chat] textarea'); if (ta) { ta.style.height = 'auto'; ta.style.height = Math.min(220, ta.scrollHeight) + 'px'; if (C.sid) draftSet(C.sid, ta.value); }
  if (e.target.id === 'asText') draftSet('assistant:new', e.target.value);
});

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
  ta.placeholder = s && s.next ? `${s.next}   (Tab to fill)` : (S.route.view === 'assistant' ? 'Ask anything…' : 'Enter instruction…');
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
// One filter row (range, project) scopes everything on the page. Spend is only what Claude Code
// recorded for a session (its cost record); a session without one shows "—" and is never estimated.
// Interactions here use their own data-h* attributes and listeners, so they stay out of ACT.
let histCache = null, histAt = 0, histErr = null;
const DAY = 86400000;
const HS = { range: ['7', '30', '90', 'all'].includes(localStorage.db_histRange) ? localStorage.db_histRange : '30',
  sort: ['spend', 'activity', 'commits', 'sessions'].includes(localStorage.db_histSort) ? localStorage.db_histSort : 'activity',
  measure: 'turns', ssort: 'recent', q: '', group: localStorage.db_histGroup !== '0', table: false, open: new Set(), sel: null, day: null, limit: 40 };
const H_RANGES = [['7', '7 days'], ['30', '30 days'], ['90', '90 days'], ['all', 'All time']];
const H_SORTS = [['activity', 'Activity'], ['spend', 'Spend'], ['commits', 'Commits'], ['sessions', 'Sessions']];
const H_MEASURES = { turns: ['Prompts', 'prompt', 'prompts'], tools: ['Tool calls', 'tool call', 'tool calls'], commits: ['Commits', 'commit', 'commits'] };
const hDay = t => { const d = new Date(t); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()); };
const hKey = t => new Date(t).toISOString().slice(0, 10);
const hDate = (t, y) => new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC', ...(y ? { year: 'numeric' } : {}) });
const hNum = n => n == null ? '—' : Math.round(n).toLocaleString();
const hMoney = v => v == null ? '—' : '$' + (v >= 1000 ? Math.round(v).toLocaleString() : v.toFixed(2));
const hUnit = (m, n) => `${hNum(n)} ${n === 1 ? H_MEASURES[m][1] : H_MEASURES[m][2]}`;
const hPname = pid => pid === '-' ? 'Not in a project' : pid === '+' ? 'Other projects' : projById(pid)?.name || histCache?.projects.find(p => p.id === pid)?.name || pid;
const hPcolor = pid => pid === '-' || pid === '+' ? 'var(--text-tertiary)' : pcolor(pid);
// plot width available to the chart and heat map: measured once drawn, estimated before that
function hWidth() {
  const el = $('#hplotw'); if (el && el.clientWidth) return el.clientWidth;
  const vw = $('#view'); const w = vw ? vw.clientWidth : innerWidth;
  return Math.max(200, w - (isMobile() ? (innerWidth < 600 ? 24 : 32) : 48) - 34 - 40);
}
// the width the last render laid out for; a later render measures again and redraws if it moved
let histUsedW = 0;
function histCheckWidth() { if (S.route.view === 'history' && histCache && Math.abs(hWidth() - histUsedW) >= 14) histRerender(); }

// Everything the page shows, for the current range and project, computed once per render.
function histModel(h) {
  const pf = S.histProject; const inP = pid => !pf || (pf === '-' ? !pid : pid === pf);
  const today = hDay(Date.now()); const end = today + DAY;
  let start;
  if (HS.range === 'all') { let first = today; for (const s of h.sessions) if (inP(s.projectId) && s.firstAt) first = Math.min(first, hDay(s.firstAt));
    for (const [pid, cs] of Object.entries(h.commits || {})) if (inP(pid)) for (const c of cs) first = Math.min(first, hDay(c.at)); start = first; }
  else start = today - (Number(HS.range) - 1) * DAY;
  const sk = hKey(start);
  const sessions = [];
  for (const s of h.sessions) {
    if (!inP(s.projectId) || !s.lastAt || s.lastAt < start) continue;
    let turns = 0, tools = 0; const days = {};
    for (const [k, v] of Object.entries(s.days || {})) if (k >= sk) { turns += v.turns; tools += v.tools; days[k] = v; }
    sessions.push({ ...s, pid: s.projectId || '-', rTurns: turns, rTools: tools, rDays: days });
  }
  // commits: git reads a limited window, so a project without a snapshot is unknown, not zero
  const gitKnown = pid => pid !== '-' && !!(h.commits && h.commits[pid]);
  const commits = [];
  for (const [pid, cs] of Object.entries(h.commits || {})) if (inP(pid)) for (const c of cs) if (c.at >= start && c.at < end) commits.push({ ...c, pid });
  const commitsKnown = pf ? gitKnown(pf) : Object.keys(h.commits || {}).length > 0;
  const commitWindow = h.commitDays || 120;
  const commitsPartial = commitsKnown && (end - start) / DAY > commitWindow;
  // per day, per project
  const daily = {};
  const dayOf = k => daily[k] ||= { turns: {}, tools: {}, commits: {}, sessions: new Set() };
  for (const s of sessions) for (const [k, v] of Object.entries(s.rDays)) { const d = dayOf(k); d.turns[s.pid] = (d.turns[s.pid] || 0) + v.turns; d.tools[s.pid] = (d.tools[s.pid] || 0) + v.tools; d.sessions.add(s.sessionId); }
  for (const c of commits) { const d = dayOf(hKey(c.at)); d.commits[c.pid] = (d.commits[c.pid] || 0) + 1; }
  // per project
  const proj = {};
  const P = pid => proj[pid] ||= { pid, sessions: 0, turns: 0, tools: 0, cost: 0, costN: 0, commits: gitKnown(pid) ? 0 : null, lastAt: 0, names: {} };
  for (const s of sessions) { const p = P(s.pid); p.sessions++; p.turns += s.rTurns; p.tools += s.rTools; if (s.cost != null) { p.cost += s.cost; p.costN++; } p.lastAt = Math.max(p.lastAt, s.lastAt);
    const n = (s.title || '').trim(); if (n) p.names[n] = (p.names[n] || 0) + 1; }
  for (const c of commits) { const p = P(c.pid); p.commits = (p.commits || 0) + 1; p.lastAt = Math.max(p.lastAt, c.at); }
  const costN = sessions.filter(s => s.cost != null).length;
  return { pf, start, end, today, sessions, commits, commitsKnown, commitsPartial, commitWindow, daily, proj: Object.values(proj),
    turns: sessions.reduce((a, s) => a + s.rTurns, 0), tools: sessions.reduce((a, s) => a + s.rTools, 0),
    cost: costN ? sessions.reduce((a, s) => a + (s.cost || 0), 0) : null, costN, activeDays: Object.values(daily).filter(d => d.sessions.size).length };
}

// Bins for the column chart: days when they fit, otherwise weeks, otherwise months.
function histBins(m) {
  const days = Math.round((m.end - m.start) / DAY); const w = hWidth();
  const unit = w / days >= 10 ? 'day' : w / Math.ceil(days / 7) >= 10 ? 'week' : 'month';
  const bins = [];
  if (unit === 'day') for (let t = m.start; t < m.end; t += DAY) bins.push({ a: t, b: t + DAY });
  else if (unit === 'week') for (let b = m.end; b > m.start; b -= 7 * DAY) bins.unshift({ a: Math.max(m.start, b - 7 * DAY), b });
  else { const d = new Date(m.start); let t = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
    while (t < m.end) { const n = new Date(t); const nx = Date.UTC(n.getUTCFullYear(), n.getUTCMonth() + 1, 1); bins.push({ a: Math.max(t, m.start), b: Math.min(nx, m.end) }); t = nx; } }
  for (const bin of bins) {
    bin.turns = {}; bin.tools = {}; bin.commits = {}; bin.sessions = new Set();
    for (let t = bin.a; t < bin.b; t += DAY) { const d = m.daily[hKey(t)]; if (!d) continue;
      for (const k of ['turns', 'tools', 'commits']) for (const [pid, v] of Object.entries(d[k])) bin[k][pid] = (bin[k][pid] || 0) + v;
      for (const s of d.sessions) bin.sessions.add(s); }
    bin.label = unit === 'day' ? hDate(bin.a) : unit === 'week' ? `${hDate(bin.a)} – ${hDate(bin.b - DAY)}` : new Date(bin.a).toLocaleDateString(undefined, { month: 'short', year: 'numeric', timeZone: 'UTC' });
    bin.short = unit === 'month' ? new Date(bin.a).toLocaleDateString(undefined, { month: 'short', timeZone: 'UTC' }) : hDate(bin.a);
  }
  return { unit, bins };
}
const hSum = o => Object.values(o).reduce((a, v) => a + v, 0);
// axis maximum whose half is a whole number too
const hNice = v => { if (v <= 10) return Math.max(2, Math.ceil(v / 2) * 2); const p = 10 ** Math.floor(Math.log10(v)); const f = v / p; return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 4 ? 4 : f <= 5 ? 5 : f <= 6 ? 6 : f <= 8 ? 8 : 10) * p; };
const hAxis = n => n >= 10000 ? Math.round(n / 1000) + 'K' : n.toLocaleString();

function viewHistory() {
  // refresh once a minute; after a failure wait 15 s, so an error screen never turns into a request loop
  if ((!histCache && !histErr) || Date.now() - histAt > (histErr ? 15000 : 60000)) {
    histAt = Date.now();
    api('GET', '/api/history').then(h => { histCache = h; histErr = null; render(true); }).catch(e => { histErr = e.message || String(e); if (!histCache) render(true); else fail(e); });
  }
  const head = sub => `<div class="head"><div><h1>History</h1><div class="sub">${sub}</div></div></div>`;
  if (!histCache && histErr) return `${head('—')}<div class="empty"><b>Couldn't load history</b>${esc(histErr)}<div style="margin-top:12px"><button class="btn" data-hretry>Try again</button></div></div>`;
  if (!histCache) return `${head('Loading…')}<div class="empty"><b>Loading history</b>Reading session transcripts and git logs.</div>`;
  const h = histCache; const m = histModel(h); const pf = m.pf;
  histUsedW = hWidth(); requestAnimationFrame(histCheckWidth);
  const pfName = pf ? hPname(pf) : 'All projects';
  const filters = `<div class="hfilters" role="group" aria-label="History filters">
    <div class="seg" role="group" aria-label="Range">${H_RANGES.map(([k, l]) => `<button type="button" class="btn sm ${HS.range === k ? 'on' : ''}" data-hrange="${k}" aria-pressed="${HS.range === k}">${l}</button>`).join('')}</div>
    <select data-hproj aria-label="Project"><option value="">All projects</option>${h.projects.map(p => `<option value="${esc(p.id)}" ${pf === p.id ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}<option value="-" ${pf === '-' ? 'selected' : ''}>Not in a project</option></select></div>`;
  const kpis = `<div class="kpis hkpis">
    <div class="kpi"><div class="l">Sessions</div><div class="v">${hNum(m.sessions.length)}</div><div class="s">${m.activeDays} active ${m.activeDays === 1 ? 'day' : 'days'}</div></div>
    <div class="kpi"><div class="l">Prompts</div><div class="v">${hNum(m.turns)}</div><div class="s">${hNum(m.tools)} tool calls</div></div>
    <div class="kpi"><div class="l">Commits</div><div class="v">${m.commitsKnown ? hNum(m.commits.length) : '—'}</div><div class="s">${!m.commitsKnown ? (pf === '-' ? 'not tracked outside projects' : 'no git data') : m.commitsPartial ? `last ${m.commitWindow} days only` : 'all branches'}</div></div>
    <div class="kpi"><div class="l">Recorded spend</div><div class="v">${hMoney(m.cost)}</div><div class="s">${m.sessions.length ? `recorded for ${m.costN} of ${m.sessions.length}` : 'no sessions'}</div></div></div>`;
  const rangeTxt = `${hDate(m.start, true)} – ${hDate(m.today, true)}`;
  if (!m.sessions.length && !m.commits.length) return `${head(`${rangeTxt} · ${esc(pfName)}`)}${filters}${kpis}
    <div class="empty" style="margin-top:var(--s6)"><b>No activity in this range</b>${HS.range === 'all' ? 'No sessions have been recorded for this filter.' : 'Try a longer range or another project.'}</div>`;
  const sessHtml = histSessions(m);
  return `${head(`${rangeTxt} · ${esc(pfName)}`)}${filters}${kpis}
    ${histChart(m)}
    ${histUsage(m)}
    ${histHeat(h, m)}
    ${histProjects(m)}
    <h2>Sessions <span class="cnt" id="hscnt">${histSessions.cnt}</span></h2>
    <div class="hsbar"><input type="search" data-hq value="${esc(HS.q)}" placeholder="Filter by name, prompt or folder" aria-label="Filter sessions">
      <select data-hss aria-label="Sort sessions">${[['recent', 'Most recent'], ['spend', 'Recorded spend'], ['turns', 'Most prompts']].map(([k, l]) => `<option value="${k}" ${HS.ssort === k ? 'selected' : ''}>${l}</option>`).join('')}</select>
      <label class="chk"><input type="checkbox" data-hgroup ${HS.group ? 'checked' : ''}> Group repeated names</label></div>
    <div class="panel hsess" id="hsess">${sessHtml}</div>
    <div class="note hnote">Spend is the cost Claude Code recorded in each session's transcript, counted in full for every session active in the range. Sessions without a cost record show — and are not estimated. Commits come from git (all branches, last ${m.commitWindow} days).</div>`;
}

// ---- plan usage per account: share of the weekly limit used each day, and each week's peak (T61) ----
// From the samples Dandori records every 5 minutes (GET /api/usage/history); nothing before sampling began.
const HU = { data: null, at: 0, days: 0, sel: null, err: null };
function histUsage(m) {
  const days = HS.range === 'all' ? 180 : Number(HS.range);
  if ((!HU.data && !HU.err) || HU.days !== days || Date.now() - HU.at > 5 * 60000) {
    HU.days = days; HU.at = Date.now();
    api('GET', `/api/usage/history?days=${days}&tz=${new Date().getTimezoneOffset()}`).then(d => { HU.data = d; HU.err = null; render(true); }).catch(e => { HU.err = e.message; render(true); });
  }
  const title = '<h2>Plan usage <span class="note2">share of each weekly limit used per day</span></h2>';
  if (HU.err && !HU.data) return title + `<div class="empty small"><b>Usage history unavailable</b>${esc(HU.err)}</div>`;
  if (!HU.data) return title + '<div class="empty small"><b>Loading usage history</b></div>';
  const d = HU.data, share = d.settings ? d.settings.daily : 100 / 7;
  const rows = (d.rows || []).filter(r => r.weeks.length);
  if (!rows.length) return title + `<div class="empty small"><b>No usage recorded yet</b>Dandori records each account's limits every 5 minutes from now on; charts fill in as it does.</div>`;
  const dayList = []; for (let t = m.start; t <= m.today; t += 86400000) { const dt = new Date(t); dayList.push(`${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`); }
  const shown = dayList.slice(-Math.min(dayList.length, 90));
  const body = rows.map(r => {
    const by = Object.fromEntries(r.days.map(x => [x.day, x.used]));
    const top = Math.max(share * 2, ...shown.map(k => by[k] || 0));
    const bars = shown.map(k => { const v = by[k]; const id = r.row + '|' + k; const on = HU.sel === id;
      return `<button type="button" class="hub ${v > share ? 'over' : ''} ${on ? 'on' : ''}" data-husel="${esc(id)}" aria-label="${esc(r.label)}, ${k}: ${v == null ? 'nothing recorded' : v + '% of the week'}" style="--h:${v ? Math.max(2, v / top * 100) : 0}%"></button>`; }).join('');
    const sel = HU.sel && HU.sel.startsWith(r.row + '|') ? HU.sel.split('|')[1] : null;
    const read = sel ? `<b>${esc(sel)}</b>: ${by[sel] == null ? 'nothing recorded' : by[sel] + '% of the weekly limit'} (pace ${Math.round(share * 10) / 10}% a day)` : `Recorded since ${d.since ? fmtDate(d.since) : '—'}. Tap a day for its value.`;
    const weeks = r.weeks.slice(-6).map(w => `<span class="huw" title="Week ending ${w.end ? fmtDate(w.end) : 'unknown'}: peak ${w.peak}%"><span class="hut"><i style="width:${Math.min(100, w.peak)}%"></i></span><b>${w.peak}%</b><em>${w.end ? fmtDay(w.end - 1) : '—'}</em></span>`).join('');
    return `<div class="hurow"><div class="hun">${esc(r.label)}</div>
      <div class="hubars" style="--pace:${share / top * 100}%">${bars}<i class="hupace" title="Daily pace: ${Math.round(share * 10) / 10}% of the week"></i></div>
      <div class="hured" aria-live="polite">${read}</div><div class="huweeks"><span class="huwl">Weekly peak</span>${weeks}</div></div>`;
  }).join('');
  return title + `<div class="panel hus">${body}</div>`;
}
document.addEventListener('click', e => { const b = e.target.closest('[data-husel]'); if (!b) return; HU.sel = HU.sel === b.dataset.husel ? null : b.dataset.husel; render(true); });

// ---- column chart: one measure, stacked by project, one axis; tap a column for its exact values ----
function histChart(m) {
  const me = HS.measure; const { unit, bins } = histBins(m);
  const tot = {}; for (const b of bins) for (const [pid, v] of Object.entries(b[me])) tot[pid] = (tot[pid] || 0) + v;
  // at most six named projects; the rest fold into one "Other" series
  const ranked = Object.entries(tot).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]).map(([pid]) => pid);
  const named = ranked.filter(p => p !== '-').slice(0, 6); const rest = ranked.filter(p => !named.includes(p));
  const restKey = rest.length ? (rest.every(p => p === '-') ? '-' : '+') : null;
  const series = restKey ? [...named, restKey] : named; const fold = pid => named.includes(pid) ? pid : restKey;
  for (const b of bins) { b.ser = {}; for (const [pid, v] of Object.entries(b[me])) if (v) { const k = fold(pid); b.ser[k] = (b.ser[k] || 0) + v; } b.total = hSum(b[me]); }
  const max = hNice(Math.max(1, ...bins.map(b => b.total)));
  if (HS.sel == null || HS.sel >= bins.length) HS.sel = bins.length - 1;
  histChart.last = { bins, series, me, unit, ck: m.commitsKnown };
  const unitTxt = { day: 'per day', week: 'per week', month: 'per month' }[unit];
  const mBtns = Object.entries(H_MEASURES).map(([k, [l]]) => { const off = k === 'commits' && !m.commitsKnown;
    return `<button type="button" class="btn sm ${me === k ? 'on' : ''}" data-hmeasure="${k}" aria-pressed="${me === k}" ${off ? 'disabled title="No git data for this filter"' : ''}>${l}</button>`; }).join('');
  const legend = series.length > 1 ? `<div class="legend hlegend">${series.map(pid => `<span><i style="background:${hPcolor(pid)}"></i>${esc(hPname(pid))}</span>`).join('')}</div>` : '';
  const head = `<h2 class="hh">${H_MEASURES[me][0]} ${unitTxt}<span class="act"><span class="seg" role="group" aria-label="Measure">${mBtns}</span>
    <button type="button" class="btn sm ghost" data-htable aria-pressed="${HS.table}" title="${HS.table ? 'Show the chart' : 'Show the values as a table'}">${ic(HS.table ? 'activity' : 'list', 14)}${HS.table ? 'Chart' : 'Table'}</button></span></h2>`;
  if (HS.table) return `${head}<div class="panel hpad0"><table class="t htab"><tr><th>${unit === 'day' ? 'Day' : unit === 'week' ? 'Week' : 'Month'}</th><th class="n">Prompts</th><th class="n">Tool calls</th><th class="n">Commits</th><th class="n">Sessions</th></tr>
    ${bins.slice().reverse().map(b => `<tr><td>${esc(b.label)}</td><td class="n">${hNum(hSum(b.turns))}</td><td class="n">${hNum(hSum(b.tools))}</td><td class="n">${m.commitsKnown ? hNum(hSum(b.commits)) : '—'}</td><td class="n">${b.sessions.size}</td></tr>`).join('')}</table></div>`;
  const every = Math.max(1, Math.ceil(bins.length / Math.max(2, Math.floor(hWidth() / 64))));
  const cols = bins.map((b, i) => {
    const segs = series.filter(pid => b.ser[pid]).map(pid => `<i style="flex-grow:${b.ser[pid]};background:${hPcolor(pid)}"></i>`).join('');
    return `<button type="button" class="hcol ${i === HS.sel ? 'on' : ''}" data-hbin="${i}" tabindex="${i === HS.sel ? 0 : -1}" aria-label="${esc(b.label)}: ${esc(hUnit(me, b.total))}"><span class="stk" style="height:${b.total / max * 100}%">${segs}</span></button>`;
  }).join('');
  // labels counted back from the newest bin, so the latest period is always named
  const xl = bins.map((b, i) => (bins.length - 1 - i) % every === 0 ? `<span style="grid-column:${i + 1}" class="${i === 0 ? 'first' : i === bins.length - 1 ? 'last' : ''}">${esc(b.short)}</span>` : '').join('');
  return `${head}<div class="panel hchartp">${legend}
    <div class="hchart"><div class="hy" aria-hidden="true"><span style="bottom:100%">${hAxis(max)}</span><span style="bottom:50%">${hAxis(max / 2)}</span><span style="bottom:0">0</span></div>
      <div class="hplot" id="hplotw"><i class="hg" style="bottom:50%"></i><i class="hg" style="bottom:100%"></i>
        <div class="hcols" role="group" aria-label="${H_MEASURES[me][0]} ${unitTxt}" style="grid-template-columns:repeat(${bins.length},minmax(0,1fr))">${cols}</div></div>
      <div></div><div class="hx" aria-hidden="true" style="grid-template-columns:repeat(${bins.length},minmax(0,1fr))">${xl}</div></div>
    <div class="hread" id="hread" aria-live="polite">${histReadout()}</div></div>`;
}
function histReadout() {
  const L = histChart.last; if (!L) return ''; const b = L.bins[HS.sel]; if (!b) return '';
  const parts = L.series.filter(pid => b.ser[pid]).map(pid => `<span><i style="background:${hPcolor(pid)}"></i><b>${hNum(b.ser[pid])}</b> ${esc(hPname(pid))}</span>`).join('');
  const other = Object.keys(H_MEASURES).filter(k => k !== L.me).map(k => k === 'commits' && !L.ck ? '' : hUnit(k, hSum(b[k]))).filter(Boolean);
  return `<div class="hrv"><b>${hNum(b.total)}</b> ${b.total === 1 ? H_MEASURES[L.me][1] : H_MEASURES[L.me][2]}<span class="faint"> · ${esc(b.label)}</span></div>
    <div class="hrs faint">${[...other, `${b.sessions.size} ${b.sessions.size === 1 ? 'session' : 'sessions'}`].join(' · ')}</div>
    ${L.series.length > 1 && parts ? `<div class="legend hrp">${parts}</div>` : ''}`;
}
function histSelect(i, focus) {
  const L = histChart.last; if (!L || i < 0 || i >= L.bins.length) return; HS.sel = i;
  for (const c of $$('#view .hcol')) { const on = Number(c.dataset.hbin) === i; c.classList.toggle('on', on); c.tabIndex = on ? 0 : -1; if (on && focus) c.focus(); }
  const r = $('#hread'); if (r) r.innerHTML = histReadout();
}

// ---- heat map: as many weeks as fit the width (up to a year), one cell per day ----
function histHeat(h, m) {
  const me = HS.measure; const cell = isMobile() ? 14 : 12, gap = 2;
  const weeks = Math.max(4, Math.min(53, Math.floor((hWidth() + 40 - 30 + gap) / (cell + gap))));
  const pf = m.pf; const inP = pid => !pf || (pf === '-' ? !pid : pid === pf);
  // the heat map covers its own span (not the range), so it reads the raw data
  const val = {};
  if (me === 'commits') { for (const [pid, cs] of Object.entries(h.commits || {})) if (inP(pid)) for (const c of cs) { const k = hKey(c.at); val[k] = (val[k] || 0) + 1; } }
  else for (const s of h.sessions) if (inP(s.projectId)) for (const [k, v] of Object.entries(s.days || {})) val[k] = (val[k] || 0) + v[me];
  const wd = (new Date(m.today).getUTCDay() + 6) % 7; // Monday = 0
  const first = m.today - (wd + 7 * (weeks - 1)) * DAY;
  let max = 0; for (let t = first; t <= m.today; t += DAY) max = Math.max(max, val[hKey(t)] || 0);
  // five steps on a square-root scale, so a few busy days don't wash out the rest
  const th = [1, .25, .5, .75].map((f, i) => i === 0 ? 1 : Math.max(2, Math.ceil(max * f * f)));
  const lvl = v => !v ? 0 : v >= th[3] ? 4 : v >= th[2] ? 3 : v >= th[1] ? 2 : 1;
  let cells = '', months = '';
  for (let w = 0; w < weeks; w++) {
    const ws = first + w * 7 * DAY; const d = new Date(ws);
    if (d.getUTCDate() <= 7 && w > 0 || w === 0) months += `<span style="grid-column:${w + 1}">${w === 0 && d.getUTCDate() > 14 ? '' : d.toLocaleDateString(undefined, { month: 'short', timeZone: 'UTC' })}</span>`;
    for (let i = 0; i < 7; i++) { const t = ws + i * DAY; if (t > m.today) { cells += '<i class="fut"></i>'; continue; } const k = hKey(t); const v = val[k] || 0;
      cells += `<i class="l${lvl(v)} ${HS.day === k ? 'on' : ''}" data-hday="${k}" data-v="${v}"></i>`; }
  }
  const sel = HS.day && HS.day >= hKey(first) ? HS.day : null;
  const unitTxt = H_MEASURES[me][2];
  const rng = n => `${hNum(n[0])}${n[1] > n[0] ? '–' + hNum(n[1]) : ''}`;
  const keyRows = max ? [[0, 0], [1, th[1] - 1], [th[1], th[2] - 1], [th[2], th[3] - 1], [th[3], max]].map((r, i) => r[1] < r[0] && i ? '' : `<span><i class="l${i}"></i>${i ? rng(r) : '0'}</span>`).join('') : '';
  return `<h2>Daily ${unitTxt}, last ${weeks} weeks</h2><div class="panel hheatp">
    <div class="hheat" style="--cell:${cell}px;--weeks:${weeks}">
      <div class="hmon" aria-hidden="true">${months}</div>
      <div class="hwd" aria-hidden="true"><span>Mon</span><span></span><span>Wed</span><span></span><span>Fri</span><span></span><span></span></div>
      <div class="hcells" role="img" aria-label="Daily ${unitTxt} for the last ${weeks} weeks; the table view and the session list carry the values">${cells}</div></div>
    <div class="hheatf"><div class="hday" id="hday" aria-live="polite">${sel ? histDayTxt(sel, val[sel] || 0) : `<span class="faint">${isMobile() ? 'Tap' : 'Select'} a day for its value</span>`}</div>
      ${keyRows ? `<div class="legend hkey" aria-label="Scale">${keyRows}</div>` : ''}</div></div>`;
}
const histDayTxt = (k, v) => `<b>${hNum(v)}</b> ${v === 1 ? H_MEASURES[HS.measure][1] : H_MEASURES[HS.measure][2]}<span class="faint"> · ${new Date(k + 'T00:00:00Z').toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })}</span>`;

// ---- projects: expandable rows, sortable ----
function histProjects(m) {
  if (!m.proj.length) return '';
  const key = { spend: p => p.costN ? p.cost : -1, activity: p => p.turns, commits: p => p.commits ?? -1, sessions: p => p.sessions }[HS.sort];
  const rows = m.proj.slice().sort((a, b) => key(b) - key(a) || b.lastAt - a.lastAt);
  const cell = (k, label, v) => `<span class="hm ${HS.sort === k ? 'on' : ''}"><span class="hml">${label}</span>${v}</span>`;
  return `<h2 class="hh">Projects <span class="cnt">${rows.length}</span><span class="act"><span class="seg" role="group" aria-label="Sort projects by">${H_SORTS.map(([k, l]) => `<button type="button" class="btn sm ${HS.sort === k ? 'on' : ''}" data-hsort="${k}" aria-pressed="${HS.sort === k}">${l}</button>`).join('')}</span></span></h2>
  <div class="panel hprojs">${rows.map(p => {
    const open = HS.open.has('p:' + p.pid);
    const names = Object.entries(p.names).sort((a, b) => b[1] - a[1]).slice(0, 6);
    const meta = projById(p.pid);
    return `<div class="hprow ${open ? 'open' : ''}"><button type="button" class="hph" data-hopen="p:${esc(p.pid)}" aria-expanded="${open}">
      <span class="sq" style="--c:${hPcolor(p.pid)}"></span><span class="hpn">${esc(hPname(p.pid))}</span>
      ${cell('activity', 'Prompts', hNum(p.turns))}${cell('sessions', 'Sessions', hNum(p.sessions))}${cell('commits', 'Commits', hNum(p.commits))}${cell('spend', 'Spend', p.costN ? hMoney(p.cost) : '—')}
      ${ic('chevron-down', 16)}</button>
      ${open ? `<div class="hpd"><dl class="hdl">
        <div><dt>Sessions</dt><dd>${hNum(p.sessions)}</dd></div><div><dt>Prompts</dt><dd>${hNum(p.turns)}</dd></div><div><dt>Tool calls</dt><dd>${hNum(p.tools)}</dd></div>
        <div><dt>Commits</dt><dd>${hNum(p.commits)}</dd></div><div><dt>Recorded spend</dt><dd>${p.costN ? hMoney(p.cost) : '—'}</dd></div><div><dt>Cost records</dt><dd>${p.costN} of ${p.sessions}</dd></div>
        <div><dt>Last active</dt><dd>${p.lastAt ? fmtDate(p.lastAt) : '—'}</dd></div></dl>
        ${names.length ? `<div class="hpnames"><span class="faint">Most used session names</span> ${names.map(([n, c]) => `<span class="tag">${esc(n)}${c > 1 ? ` <span class="num">×${c}</span>` : ''}</span>`).join(' ')}</div>` : ''}
        <div class="hpacts">${meta ? `<a class="btn sm" href="#/p/${esc(p.pid)}">${ic('folder-open', 14)}Open project</a>` : ''}<button type="button" class="btn sm ghost" data-hfocus="${esc(p.pid)}">${ic('filter', 14)}Show only this</button></div></div>` : ''}</div>`;
  }).join('')}</div>`;
}

// ---- sessions: a filterable chronological list; repeated names fold into one expandable row ----
function histSessions(m) {
  const q = HS.q.trim().toLowerCase();
  let list = m.sessions;
  if (q) list = list.filter(s => [s.title, s.firstPrompt, s.cwd, hPname(s.pid), s.branch].some(x => x && String(x).toLowerCase().includes(q)));
  // group by name within a project; untitled sessions stay on their own
  let rows = [];
  if (HS.group) { const g = new Map();
    for (const s of list) { const n = (s.title || '').trim(); const k = n ? s.pid + '|' + n : s.sessionId; if (!g.has(k)) { const r = { key: k, items: [] }; g.set(k, r); rows.push(r); } g.get(k).items.push(s); } }
  else rows = list.map(s => ({ key: s.sessionId, items: [s] }));
  for (const r of rows) { const it = r.items; r.lastAt = Math.max(...it.map(s => s.lastAt)); r.firstAt = Math.min(...it.map(s => s.firstAt || s.lastAt)); r.turns = it.reduce((a, s) => a + s.rTurns, 0);
    r.costN = it.filter(s => s.cost != null).length; r.cost = r.costN ? it.reduce((a, s) => a + (s.cost || 0), 0) : null; }
  const k = { recent: r => r.lastAt, spend: r => r.cost ?? -1, turns: r => r.turns }[HS.ssort];
  rows.sort((a, b) => k(b) - k(a) || b.lastAt - a.lastAt);
  const cnt = `${list.length}${rows.length !== list.length ? ` in ${rows.length} rows` : ''}`; histSessions.cnt = cnt; const c = $('#hscnt'); if (c) c.textContent = cnt;
  if (!rows.length) return `<div class="empty small"><b>No sessions match</b>${q ? 'Try another word, or clear the filter.' : 'No sessions in this range.'}</div>`;
  const shown = rows.slice(0, HS.limit); let lastDay = null;
  const sub = s => `${s.cwd ? `<span class="mono">${esc(s.cwd.split(/[\\/]/).filter(Boolean).pop())}</span> · ` : ''}${fmtDate(s.firstAt)} – ${fmtDate(s.lastAt)}`;
  const one = (s, inner) => `<a class="hsr ${inner ? 'in' : ''}" href="#/chat/${esc(s.sessionId)}">
      <span class="hst">${inner ? '' : `<span class="sq" style="--c:${hPcolor(s.pid)}"></span>`}<b>${esc(s.title || clipTxt(s.firstPrompt, 70) || s.sessionId.slice(0, 8))}</b></span>
      <span class="hsv"><span>${hUnit('turns', s.rTurns)}</span><span class="hcost" ${s.cost == null ? 'title="No cost record"' : ''}><span class="hcl">spend </span>${hMoney(s.cost)}</span></span>
      <span class="hss">${inner ? '' : `${esc(hPname(s.pid))} · `}${sub(s)}</span>
      ${s.title && s.firstPrompt && !inner ? `<span class="hsp">${esc(clipTxt(s.firstPrompt, 160))}</span>` : ''}</a>`;
  return shown.map(r => {
    let day = '';
    // the list shows local times, so it groups by local day
    if (HS.ssort === 'recent') { const d = new Date(r.lastAt).toDateString(); if (d !== lastDay) { lastDay = d; const t0 = new Date(); t0.setHours(0, 0, 0, 0); const t1 = new Date(r.lastAt); t1.setHours(0, 0, 0, 0); const dd = Math.round((t0 - t1) / DAY);
      day = `<div class="hsday">${dd === 0 ? 'Today' : dd === 1 ? 'Yesterday' : t1.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })}</div>`; } }
    if (r.items.length === 1) return day + one(r.items[0]);
    const s0 = r.items[0]; const open = HS.open.has('s:' + r.key);
    return `${day}<div class="hsg ${open ? 'open' : ''}"><button type="button" class="hsr" data-hopen="s:${esc(r.key)}" aria-expanded="${open}">
      <span class="hst"><span class="sq" style="--c:${hPcolor(s0.pid)}"></span><b>${esc(s0.title)}</b><span class="tag">${r.items.length} sessions</span></span>
      <span class="hsv"><span>${hUnit('turns', r.turns)}</span><span class="hcost" ${r.cost == null ? 'title="No cost record"' : ''}><span class="hcl">spend </span>${hMoney(r.cost)}</span>${ic('chevron-down', 16)}</span>
      <span class="hss">${esc(hPname(s0.pid))} · ${fmtDate(r.firstAt)} – ${fmtDate(r.lastAt)}${r.cost != null && r.costN < r.items.length ? ` · cost recorded for ${r.costN} of ${r.items.length}` : ''}</span></button>
      ${open ? `<div class="hsgi">${r.items.map(s => one(s, true)).join('')}</div>` : ''}</div>`;
  }).join('') + (rows.length > shown.length ? `<div class="hsmore"><button type="button" class="btn" data-hmore>Show ${Math.min(40, rows.length - shown.length)} more <span class="faint">of ${rows.length - shown.length}</span></button></div>` : '');
}

// re-render keeping the scroll position (the phone scrolls the page, the desktop scrolls #view)
function histRerender() {
  const vw = $('#view'), se = document.scrollingElement; const a = vw.scrollTop, b = se.scrollTop;
  render(true); vw.scrollTop = a; se.scrollTop = b;
}
document.addEventListener('click', e => {
  if (S.route.view !== 'history') return;
  const t = e.target.closest('[data-hrange],[data-hsort],[data-hmeasure],[data-hopen],[data-hbin],[data-hday],[data-hmore],[data-htable],[data-hretry],[data-hfocus]'); if (!t) return;
  const d = t.dataset;
  if (d.hbin != null) return histSelect(Number(d.hbin));
  if (d.hday != null) { HS.day = d.hday; for (const c of $$('#view .hcells i.on')) c.classList.remove('on'); t.classList.add('on'); const el = $('#hday'); if (el) el.innerHTML = histDayTxt(d.hday, Number(d.v) || 0); return; }
  if (d.hrange) { HS.range = d.hrange; localStorage.db_histRange = d.hrange; HS.sel = null; HS.limit = 40; }
  else if (d.hsort) { HS.sort = d.hsort; localStorage.db_histSort = d.hsort; }
  else if (d.hmeasure) HS.measure = d.hmeasure;
  else if (d.htable != null) HS.table = !HS.table;
  else if (d.hopen) { if (HS.open.has(d.hopen)) HS.open.delete(d.hopen); else HS.open.add(d.hopen); }
  else if (d.hmore != null) HS.limit += 40;
  else if (d.hfocus) { S.histProject = d.hfocus; HS.sel = null; }
  else if (d.hretry != null) { histAt = 0; histErr = null; }
  histRerender();
});
document.addEventListener('change', e => {
  if (S.route.view !== 'history') return; const el = e.target;
  if (el.matches('[data-hproj]')) { S.histProject = el.value; HS.sel = null; HS.limit = 40; histRerender(); }
  else if (el.matches('[data-hss]')) { HS.ssort = el.value; histRerender(); }
  else if (el.matches('[data-hgroup]')) { HS.group = el.checked; localStorage.db_histGroup = el.checked ? '1' : '0'; histRerender(); }
});
// typing filters the list in place, so the field keeps focus
document.addEventListener('input', e => {
  if (S.route.view !== 'history' || !e.target.matches('[data-hq]') || !histCache) return;
  HS.q = e.target.value; HS.limit = 40; const box = $('#hsess'); if (box) box.innerHTML = histSessions(histModel(histCache));
});
// arrow keys move along the chart's columns (one tab stop for the whole chart)
document.addEventListener('keydown', e => {
  const c = e.target.closest && e.target.closest('.hcol'); if (!c || !histChart.last) return;
  const n = histChart.last.bins.length; const i = Number(c.dataset.hbin);
  const j = e.key === 'ArrowLeft' ? i - 1 : e.key === 'ArrowRight' ? i + 1 : e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : null;
  if (j == null) return; e.preventDefault(); histSelect(Math.max(0, Math.min(n - 1, j)), true);
});
// the chart's bins and the heat map's weeks follow the width
{ let raf = 0; new ResizeObserver(() => { cancelAnimationFrame(raf); raf = requestAnimationFrame(histCheckWidth); }).observe($('#view')); }
const clipTxt = (s, n) => !s ? '' : s.length > n ? s.slice(0, n - 1) + '…' : s;

// ================= SETUP =================
// ---------- Setup: use Dandori on your phone (Tailscale), in plain steps anyone can follow ----------
// Ticks come from the same status as Settings > Phone & remote access (Tailscale on this PC, phone access on,
// phones paired). The detailed guide with troubleshooting is docs/TAILSCALE.md.
function phoneSetup() {
  const remote = !!S.state.client?.remote;
  if (!remote) loadRemote();
  const t = (rs && rs.tailscale) || {}; const known = !!rs && !rs.error;
  const paired = known ? (rs.devices || []).length : 0;
  // the phone's own steps can't be seen from here; a phone on this Tailscale network (or a paired one) proves them
  const phoneOn = known && (paired > 0 || (t.peers || []).some(p => /ios|android/i.test(p.os || '')));
  const tick = (ok, n, title, body) => `<div class="step"><div class="st ${ok ? 'ok' : 'no'}">${ok ? ic('check', 12) : `<b class="stn">${n}</b>`}</div><div style="flex:1"><b>${title}</b><div class="muted small" style="margin-top:4px">${body}</div></div></div>`;
  const settingsLink = '<a class="btn sm" href="#/settings/remote">Open Settings</a>';
  return `<h2>Use Dandori on your phone <span class="note2">about 10 minutes, once</span></h2>
  <div class="panel setup">
    <div class="muted small" style="margin-bottom:var(--s2)">Your phone becomes a remote control for this computer. It uses <b>Tailscale</b>, a free app that links your own devices together privately. Nobody else can see Dandori.</div>
    ${tick(known && t.installed, 1, 'Put Tailscale on this computer', 'Go to <a href="https://tailscale.com/download" target="_blank" rel="noopener">tailscale.com/download</a>, press the Windows download button, and open the file you downloaded. Click <b>Next</b> or <b>Install</b> until it finishes.')}
    ${tick(known && t.loggedIn, 2, 'Sign in to Tailscale on this computer', 'Find the Tailscale icon near the clock at the bottom right of your screen (you may need to click the little arrow <b>^</b> first). Click it and choose <b>Log in</b>. A web page opens: pick <b>Google</b> (or another account you have). <b>Remember which account you picked.</b>')}
    ${tick(phoneOn, 3, 'Put Tailscale on your phone', 'On your phone, open the <b>App Store</b> (iPhone) or <b>Google Play</b> (Android). Search for <b>Tailscale</b> and install it.')}
    ${tick(phoneOn, 4, 'Sign in on your phone with the same account', 'Open Tailscale on the phone and log in with the <b>same account</b> you used on the computer. When the phone asks to add a VPN, press <b>Allow</b>. Then make sure the switch at the top is on and says <b>Connected</b>.')}
    ${tick(known && !!rs.enabled, 5, 'Turn on phone access in Dandori', `On this computer, in Dandori, go to <b>Settings</b>, find <b>Phone &amp; remote access</b>, and turn on <b>Allow access from my phone</b>. If a message says Tailscale needs HTTPS, click the link in it, press <b>Approve</b> on the web page, then press <b>Try again</b> in Dandori.${remote ? '' : '<div class="row" style="margin-top:6px">' + settingsLink + '</div>'}`)}
    ${tick(paired > 0, 6, 'Pair your phone', 'In the same place in Settings, press <b>Pair a phone</b>. A square black-and-white code appears. On your phone, open the <b>Camera</b>, point it at the square, and tap the link that pops up. On the page that opens, press <b>Pair this device</b>. That is it: Dandori opens on your phone.' + (paired ? ` <b>${paired} device${paired === 1 ? '' : 's'} paired.</b>` : ''))}
    ${tick(false, 7, 'Make it an app on your phone (optional)', 'iPhone: in Safari, tap the <b>Share</b> button (a square with an arrow), then <b>Add to Home Screen</b>. Android: in Chrome, tap the <b>three dots</b> in the corner, then <b>Install app</b>. Now Dandori has its own icon.')}
    <div class="muted small" style="margin-top:var(--s2)">To use it later, keep this computer on with Dandori running, and keep Tailscale <b>Connected</b> on the phone. Stuck? The <a href="https://github.com/Felstitch/Dandori/blob/main/docs/TAILSCALE.md" target="_blank" rel="noopener">full guide</a> has fixes for common problems.</div>
  </div>`;
}

// ---------- Setup: other providers (Codex, Antigravity, OpenRouter, more Claude accounts) ----------
function providerSetup() {
  const d = S.accounts; if (!d) { loadAccounts().then(() => render(true)); return '<h2>Other providers</h2><div class="panel muted">Loading…</div>'; }
  const P = id => (d.providers || []).find(p => p.id === id) || {};
  const accts = p => (d.accounts || []).filter(a => a.provider === p);
  const signedIn = p => accts(p).some(a => { const c = S.acctStatus[a.id]; if (!c) loadAcctStatus(a.id); return c && c.r && c.r.loggedIn; });
  const step = (ok, title, body) => `<div class="step"><div class="st ${ok ? 'ok' : 'no'}">${ok ? ic('check', 12) : ic('circle-alert', 12)}</div><div style="flex:1"><b>${title}</b><div class="muted small" style="margin-top:4px">${body}</div></div></div>`;
  const acctLine = p => accts(p).length ? accts(p).map(a => `${esc(a.label)}: ${signInText(a)}`).join('<br>') : 'No account added yet.';
  const add = `<a class="btn sm" href="#/settings/providers" data-act="acctAdd">Add account</a>`;
  const remote = !!S.state.client?.remote;
  const cx = P('codex'), ag = P('antigravity');
  return `<h2>Other providers <span class="note2">optional: run agents on Codex, Antigravity or OpenRouter, or a second Claude account</span></h2><div class="panel setup">
    ${step(cx.installed !== false && signedIn('codex'), 'OpenAI Codex', `1. Install the Codex app from OpenAI (Dandori finds its command-line tool inside it), or put <span class="mono">codex</span> on your PATH. ${cx.installed === false ? '<b>Not found on this PC.</b>' : cx.installed ? 'Found.' : ''}<br>
      2. Add an account: Settings > Model providers > Add account > OpenAI Codex, folder <span class="mono">C:\\Users\\you\\.codex</span> (your existing Codex sign-in lives there; a new folder means a separate sign-in).<br>
      3. Press <b>Sign in</b> on the account: a PowerShell window runs <span class="mono">codex login</span> and a browser page opens to sign in with ChatGPT. Then press <b>Check</b>.<br>${acctLine('codex')}<div class="row" style="margin-top:6px">${add}</div>`)}
    ${step(ag.installed !== false && signedIn('antigravity'), 'Google Antigravity', `1. Install Google's command-line tool, <span class="mono">agy</span>: open PowerShell and run this command (it downloads and runs Google's installer):<pre class="cmdline">irm https://antigravity.google/cli/install.ps1 | iex${copyBtn()}</pre>${remote ? '' : '<button type="button" class="btn sm" data-act="agyInstall">Open PowerShell and run it</button> '}${ag.installed ? '<b>Found on this PC.</b>' : ag.installed === false ? '<b>Not found on this PC yet.</b>' : ''} Then open a new PowerShell window so <span class="mono">agy</span> is on the path.<br>
      2. Add an account: Settings > Model providers > Add account > Antigravity (one per PC).<br>
      3. Press <b>Sign in</b>: a PowerShell window runs <span class="mono">agy login</span> and a browser page opens to sign in with Google. Then press <b>Check</b>.<br>
      Antigravity can't ask for approvals while it works, so its agents start with fixed permissions (edits inside their folders and commands allowed by default).<br>${acctLine('antigravity')}<div class="row" style="margin-top:6px">${add}</div>`)}
    ${step(accts('openrouter').some(a => a.hasKey), 'OpenRouter', `1. Create a key at <a href="https://openrouter.ai/keys" target="_blank" rel="noopener">openrouter.ai/keys</a> (pay per use; no plan limits).<br>
      2. Settings > Model providers > Add account > OpenRouter, and paste the key (on the PC only; it is stored encrypted and never shown again). Agents on it run through Claude Code.<br>${acctLine('openrouter')}<div class="row" style="margin-top:6px">${add}</div>`)}
    ${step(accts('claude').length > 1 && accts('claude').filter(a => !a.builtIn).every(a => { const c = S.acctStatus[a.id]; return c && c.r && c.r.loggedIn; }), 'Another Claude account', `For example a business account next to your own. Settings > Model providers > Add account > Claude, with its own folder (for example <span class="mono">C:\\Users\\you\\.claude-work</span>), then <b>Sign in</b> runs <span class="mono">claude auth login</span> for that folder.<br>${accts('claude').filter(a => !a.builtIn).map(a => `${esc(a.label)}: ${signInText(a)}`).join('<br>') || 'No second Claude account.'}<div class="row" style="margin-top:6px">${add}</div>`)}
    <div class="muted small" style="margin-top:var(--s2)">Dandori does not support Grok or xAI models.</div></div>`;
}

function viewSetup() {
  const su = S.state.setup; const bin = su.claude.bin; const q = s => `"${s}"`;
  const hookCfg = JSON.stringify({ hooks: Object.fromEntries(['PostToolUse', 'UserPromptSubmit', 'Stop'].map(e => [e, [{ hooks: [{ type: 'command', command: su.hookCommand || `"${su.node}" "${su.hookPath}"` }] }]])) }, null, 2);
  const step = (ok, title, body) => `<div class="step"><div class="st ${ok ? 'ok' : 'no'}">${ok ? ic('check', 12) : ic('circle-alert', 12)}</div><div style="flex:1"><b>${title}</b><div class="muted small" style="margin-top:4px">${body}</div></div></div>`;
  return `<div class="head"><div><h1>Integrations</h1><div class="sub">Claude Code, your phone and other model providers. Each one is optional and unlocks more control.</div></div></div>
  <div class="panel setup">
  ${step(!!bin && su.claude.auth.ok !== false, 'Launch agents from the dashboard', bin ? `Using the Claude Code CLI at <span class="mono">${esc(bin)}</span>.
     ${su.claude.auth.ok === false ? `<br><b style="color:var(--warn)">It isn't logged in yet.</b> Run it once in a terminal and use <span class="mono">/login</span>:<pre>& ${esc(q(bin))}</pre>` : su.claude.auth.ok ? ' Logged in and working.' : ' Login is checked the first time you launch an agent. If it says "Not logged in", run it once in a terminal and use /login.'}`
    : `Claude Code CLI not found. Install it, or set the CLAUDE_BIN environment variable to its path before starting Dandori.`)}
  ${step(su.mcpInstalled, 'Give your Claude app sessions the board tools', `Agents launched from here get them automatically. To give your existing Claude app sessions the same tools (read the board, claim tasks, report bugs, link commits, read their inbox), register the MCP server once:
     <pre>${esc(bin ? q(bin) : 'claude')} mcp add --scope user dandori${esc(Object.entries(su.nodeEnv || {}).map(([k, v]) => ` -e ${k}=${v}`).join(''))} -- ${esc(q(su.node))} ${esc(q(su.mcpPath))}</pre>New sessions pick it up; running ones need a restart.`)}
  ${step(su.hookInstalled, 'Message running Claude app sessions', `Lets messages you send from the dashboard reach a Claude app session mid-task (after its next tool call, or when it tries to finish). Add this to <span class="mono">~/.claude/settings.json</span> (merge with any hooks you already have):
     <pre>${esc(hookCfg)}</pre>Without it, messages wait in the agent's inbox until it checks with the dandori inbox tool. Sessions that are idle only see messages once they next run.`)}
  </div>
  ${phoneSetup()}
  ${providerSetup()}
  <h2>Agent host</h2><div class="panel row"><div style="flex:1"><b style="font-weight:500">${su.claude.host && su.claude.host.up ? 'Running' : 'Not running'}</b>${su.claude.host && su.claude.host.pid ? ` <span class="faint small">pid ${su.claude.host.pid} · v${su.claude.host.version}</span>` : ''}
    <div class="muted small">Dashboard-launched agents run in this separate background process, so restarting the dashboard doesn't interrupt them. It starts automatically.${su.claude.host && su.claude.host.version && su.claude.host.version < su.claude.host.latest ? ' <b style="color:var(--warn)">An update is ready: restart the host when no agents are running.</b>' : ''}</div></div>
    ${su.claude.host && su.claude.host.version < su.claude.host.latest ? hostRestartControls(su) : ''}</div>
  ${hostRestartStatus(su)}
  <h2>About</h2><div class="panel muted small">Board data lives in <span class="mono">${esc(su.dataDir)}</span>. Everything stays on this machine; the server only accepts requests from localhost.</div>`;
}

// Restarting the host ends running agents, so it is offered now (none running) or when they are all idle.
function hostRestartControls(su) {
  const hr = su.hostRestart || {}; const running = (S.state.runs || []).filter(r => r.alive).length;
  if (hr.armed) return `<button class="btn" data-act="restartIdle" data-on="0" title="Stop waiting; nothing is restarted">Cancel restart</button>`;
  return `<span class="row" style="gap:var(--s2);flex-wrap:wrap;justify-content:flex-end">${running ? '' : '<button class="btn" data-act="restartHost">Restart host</button>'}<button class="btn ${running ? 'pri' : ''}" data-act="restartIdle" data-on="1" title="Wait until every Dandori agent has finished its current step, then stop them, restart the host and tell each one to carry on">Restart when idle</button></span>`;
}
function hostRestartStatus(su) {
  const hr = su.hostRestart; if (!hr) return '';
  if (hr.phase === 'restarting') return '<div class="note">Restarting the agent host now. Agents resume in a moment.</div>';
  if (hr.armed) return `<div class="note">Waiting to restart the agent host${hr.waiting && hr.waiting.length ? `: ${hr.waiting.length} agent${hr.waiting.length > 1 ? 's are' : ' is'} mid-step or waiting on you (${hr.waiting.map(esc).join(', ')})` : ': checking that every agent is idle'}. Started ${ago(hr.since)} ago.</div>`;
  if (hr.error) return `<div class="note">The agent host was not restarted: ${esc(hr.error)}</div>`;
  if (hr.last && Date.now() - hr.last.at < 3600000) return `<div class="note">Agent host restarted ${ago(hr.last.at)} ago (now version ${esc(hr.last.version || '—')}); ${hr.last.resumed} of ${hr.last.of} agents were told to carry on.</div>`;
  return '';
}

// ---------- effort & ultracode ----------
const EFFORT_LABEL = { '': 'Default effort', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Max' };
const effortOpts = v => Object.entries(EFFORT_LABEL).map(([k, l]) => `<option value="${k}" ${(v || '') === k ? 'selected' : ''}>${l}</option>`).join('');
// ---------- models and effort per provider ----------
// GET /api/accounts/:id/models → { models: [{ id, label, efforts, default }], efforts, source }. Until the
// server offers it (older versions), Claude-based accounts fall back to Claude's own list and others to
// the provider's default model only. Nothing here invents a model a provider does not list.
const CLAUDE_MODELS = { models: [{ id: '', label: 'Default' }, { id: 'opus', label: 'Opus' }, { id: 'sonnet', label: 'Sonnet' }, { id: 'haiku', label: 'Haiku' }, { id: 'fable', label: 'Fable' }], efforts: ['', 'low', 'medium', 'high', 'xhigh', 'max'], source: 'fallback' };
S.models = {}; // accountId -> { at, data }
const acctById = id => (S.accounts?.accounts || []).find(a => a.id === id);
const providerOf = id => acctById(id || 'claude')?.provider || 'claude';
function modelsCached(accountId) {
  const id = accountId || 'claude'; const c = S.models[id];
  if (!c || Date.now() - c.at > 600000) loadModels(id);
  if (c && c.data) return c.data;
  const p = providerOf(id);
  return p === 'claude' || p === 'openrouter' ? CLAUDE_MODELS : { models: [{ id: '', label: 'Default' }], efforts: [''], source: 'fallback' };
}
async function loadModels(id) {
  if (S.models[id] && S.models[id].loading) return; S.models[id] = { ...(S.models[id] || {}), loading: true, at: S.models[id]?.at || 0 };
  try { const d = await api('GET', `/api/accounts/${encodeURIComponent(id)}/models`); const has = d.models.some(m => m.id === ''); S.models[id] = { at: Date.now(), data: { ...d, models: has ? d.models : [{ id: '', label: 'Default' }, ...d.models] } }; }
  catch { S.models[id] = { at: Date.now(), data: null }; }
  document.dispatchEvent(new CustomEvent('dandori:models', { detail: id }));
}
const provLabel = p => ({ claude: 'Claude', openrouter: 'OpenRouter', codex: 'OpenAI Codex', antigravity: 'Antigravity' })[p || 'claude'] || p;
const EFFORT_NAME = { '': 'Default effort', minimal: 'Minimal', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Max', ultra: 'Ultra', persistent: 'Persistent' };
function modelOpts(cat, v) { const list = cat.models.slice(); if (v && !list.some(m => m.id === v)) list.push({ id: v, label: v }); return list.map(m => `<option value="${esc(m.id)}" ${(v || '') === m.id ? 'selected' : ''}>${esc(m.label || m.id)}</option>`).join(''); }
function effortOptsFor(cat, model, v, offeredOnly) {
  const m = cat.models.find(x => x.id === (model || '')); const list = ['', ...((m && m.efforts) || cat.efforts || []).filter(e => e)];
  if (v && !list.includes(v)) { if (offeredOnly) v = ''; else list.push(v); }
  return list.map(k => `<option value="${esc(k)}" ${(v || '') === k ? 'selected' : ''}>${esc(EFFORT_NAME[k] || k)}</option>`).join('');
}
// non-Claude providers need agent host 9 or later; say so before a launch fails
function hostNote(accountId) {
  const h = S.state?.setup?.claude?.host || {}; const p = providerOf(accountId);
  const need = p === 'claude' && (accountId || 'claude') === 'claude' ? 0 : p === 'codex' || p === 'antigravity' ? 9 : 8;
  return need && (h.version || 0) < need ? `<div class="note">This account needs the newer agent host (yours is version ${h.version || 'unknown'}). Restart it on the <a href="#/setup" data-act="closeModal">Setup</a> page when no Dandori agents are running; that stops running agents.</div>` : '';
}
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
  const draft = $('#asText') ? $('#asText').value : draftGet('assistant:new');
  const st = { working: 'var(--status-working)', waiting: 'var(--status-attention)', idle: 'var(--status-idle)', asleep: 'var(--status-idle)', stopped: 'var(--text-disabled)' };
  const conv = asList || [];
  return `<div class="assist">
    <div class="ahead"><div class="aicon">${ic('message-square-text', 16)}</div><h1>Assistant</h1><div class="sub">A regular Claude chat that can see all of Dandori: every project, agent, task, bug and your usage. Ask about your work or anything else.</div></div>
    <form class="acompose" data-form="assistant">
      <textarea id="asText" name="text" rows="3" placeholder="Ask anything… e.g. “What are my agents doing right now?” or “Which project is closest to done?”">${esc(draft)}</textarea>
      <div class="arow"><select name="model" title="Model"><option value="">Default model</option><option value="opus">Opus</option><option value="sonnet">Sonnet</option><option value="haiku">Haiku</option></select><select name="effort" title="Reasoning effort">${effortOpts(agentDefaults().effort)}</select><label class="chk small" title="${esc(ULTRA_HINT)}"><input type="checkbox" name="ultracode" ${agentDefaults().ultracode ? 'checked' : ''}> Ultracode</label><span class="faint small kbdhint">Enter to send · Shift+Enter for a new line</span><button class="btn pri">Ask</button></div>
    </form>
    <div class="achips">${['Summarize what all my agents are doing', 'What needs my attention today?', 'Which project is closest to done, and what\'s left?', 'How much Claude usage do I have left this week?'].map(q => `<button type="button" class="chip" data-act="asAsk" data-q="${esc(q)}">${esc(q)}</button>`).join('')}</div>
    ${conv.length ? `<h2>Earlier conversations</h2><div class="alist">${conv.map(c => `<div class="aconv" data-href="#/assistant/${c.sessionId}"><i style="background:${st[c.state] || 'var(--faint)'}"></i><span class="t">${esc(c.title)}</span><span class="faint small">${c.state === 'stopped' ? '' : c.state + ' · '}${ago(c.lastActivity)}</span><button type="button" class="btn sm ghost" data-act="asForget" data-sid="${c.sessionId}" title="Remove from this list (the conversation stays in History)" aria-label="Remove from this list">${ic('x', 13)}</button></div>`).join('')}</div>` : ''}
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
// ---------- multi-account usage meter ----------
// One row per account: name on the left, then the 5-hour and weekly bars side by side. Pay-per-use
// accounts (OpenRouter) show what they spent in the last 5 hours, the last week, and in total instead.
// Data: GET /api/usage/accounts, refreshed every minute; unknown values show as an em dash.
S.acct = { rows: null, at: 0, err: null };
async function loadAcctUsage() {
  try { const r = await api('GET', '/api/usage/accounts'); S.acct = { rows: r.accounts || [], at: Date.now(), err: null }; }
  catch (e) { S.acct = { ...S.acct, err: e.message }; }
}
loadAcctUsage(); setInterval(loadAcctUsage, 60000);
// accounts and providers (Settings > Model providers, the New agent account picker)
S.accounts = null;
async function loadAccounts() { try { S.accounts = await api('GET', '/api/accounts'); } catch (e) { S.accounts = { error: e.message, accounts: [], providers: [] }; } return S.accounts; }
loadAccounts();
const money = v => v == null || isNaN(v) ? '—' : v >= 100 ? '$' + Math.round(v) : '$' + v.toFixed(2);
function meterLevel(p) { const m = S.state?.app?.usage || {}; return p == null ? '' : p >= (m.critical || 90) ? 'critical' : p >= (m.warning || 75) ? 'warning' : ''; }
function meterBar(l, which) {
  if (!l || l.percent == null) return `<span class="mc unknown" title="${which}: unknown">—</span>`;
  const p = Math.round(l.percent);
  return `<span class="mc ${meterLevel(l.percent)}" title="${which}: ${p}% used${l.resetsAt ? ' · ' + resetIn(l.resetsAt) : ''}"><span class="mt"><i style="width:${Math.min(100, p)}%"></i></span><b>${p}%</b></span>`;
}
// Tapping an account shows its exact figures (nothing depends on hover).
function acctDetail(el) {
  const r = (S.acct.rows || []).find(x => x.accountId === el.dataset.id); if (!r) return;
  const f = (l, v) => `<div class="ff"><span class="fl">${l}</span><span class="fv">${v}</span></div>`;
  const lim = k => { const l = (r.limits || []).find(x => x.key === k); return !l || l.percent == null ? 'unknown' : `${Math.round(l.percent)}% used${l.resetsAt ? ' · ' + resetIn(l.resetsAt) : ''}`; };
  const sp = r.spend || {};
  openSheet(r.label, `<div class="csform">${f('Provider', esc(({ claude: 'Claude', openrouter: 'OpenRouter', codex: 'OpenAI Codex', antigravity: 'Antigravity' })[r.provider] || r.provider))}
    ${r.kind === 'spend' ? f('Last 5 hours', money(sp.last5h) + (sp.since5h ? '' : ' (needs 5 hours of samples)')) + f('Last week', money(sp.week)) + f('Total spent', money(sp.total)) + '<span class="fh">Pay per use; no plan limits.</span>'
      : f('5-hour window', lim('5h')) + f('Weekly', lim('week'))}
    ${r.error ? `<div class="note">${esc(r.error)}</div>` : ''}${r.stale ? '<div class="note">The last refresh failed; these are earlier figures.</div>' : ''}
    <span class="fh">Updated ${r.at ? ago(r.at) + ' ago' : 'unknown'}.</span></div>`);
}
function usageMeter(opts = {}) {
  const rows = S.acct.rows;
  if (!rows) return S.acct.err ? `<div class="uerr">Usage unavailable: ${esc(S.acct.err)}</div>` : '';
  if (!rows.length) return '<div class="uerr">No accounts yet</div>';
  const body = rows.map(r => {
    const name = `<button type="button" class="mn" data-act="acctDetail" data-id="${esc(r.accountId)}" title="${esc(r.label)}${r.error ? ' · ' + esc(r.error) : ''}${r.stale ? ' · showing earlier figures' : ''}"><span>${esc(r.label)}</span>${r.stale || r.error ? `<em aria-label="${esc(r.error || 'showing earlier figures')}">!</em>` : ''}</button>`;
    if (r.kind === 'spend') {
      const sp = r.spend || {};
      return `<div class="mrow2 spend">${name}<span class="ms" title="Pay per use, no plan limits. Spend in the last 5 hours${sp.since5h ? '' : ' (unknown until 5 hours of samples)'}, the last week, and in total."><span><b>${money(sp.last5h)}</b> 5h</span><span><b>${money(sp.week)}</b> wk</span><span><b>${money(sp.total)}</b> total</span></span></div>`;
    }
    const L = k => (r.limits || []).find(l => l.key === k);
    return `<div class="mrow2">${name}${meterBar(L('5h'), '5-hour')}${meterBar(L('week'), 'Week')}</div>`;
  }).join('');
  return `<div class="meter${opts.wide ? ' wide' : ''}"><div class="mrow2 mhd"><span></span><span>5 hours</span><span>Week</span></div>${body}</div>`;
}
// The sidebar shows the 5-hour window and the all-models week; model-specific weekly caps are on the Settings page.
const mainLimits = u => (u?.limits || []).filter(l => l.group === 'session' || l.key === 'weekly_all');
// compact rectangular gauge: label · bar · measured percent, reset time beneath
const gauge = l => `<div class="gauge ${l.level}" title="${esc(l.label)}: ${Math.round(l.percent)}% used (measured by Anthropic)${l.resetsAt ? ' · resets ' + fmtDate(l.resetsAt) : ''}"><span>${esc(l.label)}</span><span class="gt"><i style="width:${Math.min(100, l.percent)}%"></i></span><span class="gv">${Math.round(l.percent)}%</span>${l.resetsAt ? `<span class="gr">${resetIn(l.resetsAt)}</span>` : ''}</div>`;
function renderUsageNav() {
  const el = $('#usage'); const st = S.state; const u = st.usage; const hd = $('#usageHd'), closed = !!navClosed().usage;
  hd.hidden = !st.app?.usage.show || !u; hd.setAttribute('aria-expanded', !closed);
  if (hd.hidden) { el.hidden = true; return; }
  // closed: the highest figure stays in view
  const top = Math.max(...(S.acct.rows || []).flatMap(r => (r.limits || []).map(l => l.percent)).concat((u.limits || []).map(l => l.percent)).filter(p => p != null), -1);
  const hh = `${ic('chevron-down', 12, 'chev')}<span>Usage</span>${closed ? `<span class="cnt" title="The highest limit in use">${top < 0 ? '—' : `highest ${Math.round(top)}%`}</span>` : ''}`; if (hd.innerHTML !== hh) hd.innerHTML = hh;
  if (closed) { el.hidden = true; return; }
  if (S.acct.rows && S.acct.rows.length) { const h = usageMeter(); if (el.innerHTML !== h) el.innerHTML = h; el.hidden = false; return; }
  const ls = mainLimits(u);
  const html = ls.length ? ls.map(gauge).join('') + (u.stale ? `<div class="uerr" title="${esc(u.stale)}">Last refresh failed; showing earlier figures</div>` : '')
    : `<div class="uerr">Usage unavailable: ${esc(u.error || 'no data')}</div>`;
  if (el.innerHTML !== html) el.innerHTML = html;
  el.hidden = false;
}
const sw = (key, on, extra = '') => `<label class="switch"><input type="checkbox" data-set="${key}" ${on ? 'checked' : ''} ${extra}><i></i></label>`;
const srow = (title, desc, control, cls = '') => `<div class="srow ${cls}"><div class="lbl"><b>${title}</b>${desc ? `<div class="muted small">${desc}</div>` : ''}</div>${control}</div>`;
// Only shown when there is a choice: accounts that can run agents (Claude folders, OpenRouter).
function accountPicker(sel) {
  const list = (S.accounts?.accounts || []).filter(a => a.canRun);
  if (list.length < 2) return '';
  return `<label>Account <span class="hint">the provider and sign-in the agent uses</span><select name="accountId" data-act="launchAcct">${list.map(a => `<option value="${esc(a.id)}" ${a.id === (sel || 'claude') ? 'selected' : ''}>${esc(a.label)} · ${esc(a.providerLabel)}</option>`).join('')}</select></label>`;
}
// redraw the Model and Effort lists for the chosen account (and when its catalog arrives)
function launchModelSync() {
  const f = $('#modal form[data-form=launch]'); if (!f) return;
  const acct = f.accountId ? f.accountId.value : 'claude'; const cat = modelsCached(acct);
  const mv = f.model.value; f.model.innerHTML = modelOpts(cat, cat.models.some(m => m.id === mv) ? mv : '');
  const ev = f.effort.value; f.effort.innerHTML = effortOptsFor(cat, f.model.value, ev, true);
  const p = providerOf(acct); const u = f.querySelector('[name=ultracode]'); if (u) { u.disabled = p !== 'claude' && p !== 'openrouter'; if (u.disabled) u.checked = false; }
  const n = f.querySelector('[data-hostnote]'); if (n) n.innerHTML = hostNote(acct);
}
document.addEventListener('dandori:models', () => { launchModelSync(); refreshChatSettings(); });
// ---------- Settings > Agent behaviour > Voice input ----------
S.voice = null; let voiceTimer = null;
function loadVoice() { return api('GET', '/api/voice').then(v => { S.voice = v; return v; }).catch(e => { S.voice = { error: e.message }; }); }
function voicePoll() { clearInterval(voiceTimer); voiceTimer = setInterval(async () => { const v = await loadVoice(); render(true); if (!v || !v.installing || v.installing.done || v.installing.error) clearInterval(voiceTimer); }, 1500); }
function voicePanel() {
  if (!S.voice) { loadVoice().then(() => render(true)); return '<div class="panel muted">Loading…</div>'; }
  const v = S.voice; const pref = voicePref(); const inst = v.installing;
  const engineSel = `<select id="voicePref" aria-label="Voice engine on this device">${[['auto', 'Automatic'], ['browser', 'Browser speech recognition'], ['local', 'Transcribe on this PC']].map(([k, l]) => `<option value="${k}" ${pref === k ? 'selected' : ''}>${l}</option>`).join('')}</select>`;
  const now = voiceEngine() === 'browser' ? 'the browser\'s speech recognition' : 'transcription on this PC';
  const prog = inst && !inst.done ? (inst.error ? `<span style="color:var(--status-error-text)">${esc(inst.error)}</span>` : `${esc(inst.step)}${inst.total ? ` · ${Math.round(inst.received / inst.total * 100)}%` : ''}`) : '';
  const local = v.error ? `<span class="muted small">${esc(v.error)}</span>` : !v.supported ? '<span class="muted small">Automatic setup is for Windows.</span>'
    : v.installed ? `<b style="color:var(--status-success)">ready</b> · whisper.cpp ${esc(v.version || '')} · ${esc((v.models.find(m => m.id === v.model) || {}).label || v.model)}`
    : prog || 'not set up yet';
  const models = v.models ? `<select id="voiceModel" aria-label="Transcription model">${v.models.map(m => `<option value="${m.id}" ${v.model === m.id ? 'selected' : ''}>${esc(m.label)}${m.ready ? ' (downloaded)' : ''}</option>`).join('')}</select>` : '';
  const busy = inst && !inst.done && !inst.error;
  return `<div class="panel">
    ${srow('Voice engine on this device', `The mic button next to Send. Now using ${now}. Browser recognition shows words as you speak (Safari on iPhone, Chrome, Edge; not in the desktop app). On this PC, your recording is transcribed by the PC, privately, and works everywhere. Tap the engine name while recording to swap.`, engineSel)}
    ${srow('Transcription on this PC', `${local}${prog && v.installed ? ' · ' + prog : ''}<br><span class="muted small">Uses whisper.cpp; downloads about 160 MB once (more for the larger model), checked against its published checksums. Nothing leaves the PC.</span>`,
      `<span class="row vsetup" style="gap:6px;flex-wrap:wrap;max-width:100%;min-width:0">${models}<button type="button" class="btn sm ${v.installed ? '' : 'pri'}" data-act="voiceSetup" ${busy ? 'disabled' : ''}>${busy ? 'Setting up…' : v.installed ? 'Download model' : 'Set up'}</button></span>`)}
  </div>`;
}

// ---------- signing accounts in ----------
// Status comes from the provider's own CLI (GET /api/accounts/:id/status); Sign in opens its sign-in in a
// PowerShell window on the PC (POST /api/accounts/:id/signin). OpenRouter uses a key instead.
S.acctStatus = {};
function loadAcctStatus(id, force) {
  const c = S.acctStatus[id]; if (c && (c.loading || (!force && Date.now() - c.at < 60000))) return;
  S.acctStatus[id] = { ...(c || {}), loading: true, at: Date.now() };
  api('GET', `/api/accounts/${encodeURIComponent(id)}/status`).then(r => { S.acctStatus[id] = { at: Date.now(), r }; render(true); })
    .catch(e => { S.acctStatus[id] = { at: Date.now(), r: { loggedIn: null, message: e.message } }; render(true); });
}
function signInText(a) {
  if (a.provider === 'openrouter') return a.hasKey ? '<b style="color:var(--status-success)">key saved</b>' : '<b style="color:var(--status-attention)">no key</b>';
  loadAcctStatus(a.id); const c = S.acctStatus[a.id];
  if (!c || !c.r) return '<span class="faint">checking sign-in…</span>';
  const r = c.r; return r.loggedIn ? `<b style="color:var(--status-success)">signed in</b>${r.plan ? ' · ' + esc(r.plan) : ''}` : r.loggedIn === false ? '<b style="color:var(--status-attention)">not signed in</b>' : `<span class="faint">sign-in unknown: ${esc(r.message || '')}</span>`;
}
function signInBtns(a) {
  if (a.provider === 'openrouter') return '';
  const c = S.acctStatus[a.id]; const ok = c && c.r && c.r.loggedIn;
  return (S.state.client?.remote ? '' : `<button type="button" class="btn sm ${ok ? '' : 'pri'}" data-act="acctSignIn" data-id="${esc(a.id)}" title="Open the provider's sign-in in a PowerShell window on this PC">${ok ? 'Sign in again' : 'Sign in'}</button>`)
    + `<button type="button" class="btn sm ghost" data-act="acctCheck" data-id="${esc(a.id)}" title="Ask the provider whether this account is signed in">Check</button>`;
}

function accountsPanel() {
  const d = S.accounts; if (!d) { loadAccounts().then(() => render(true)); return '<div class="panel"><div class="muted">Loading…</div></div>'; }
  if (d.error) return `<div class="panel"><div class="note">Couldn't load accounts: ${esc(d.error)}</div></div>`;
  const usage = Object.fromEntries((S.acct.rows || []).map(r => [r.accountId, r]));
  const rows = d.accounts.map(a => {
    const u = usage[a.id];
    const facts = [signInText(a), esc(a.providerLabel), a.folder ? `<span class="mono">${esc(a.folder)}</span>` : '', a.hasKey ? 'key stored' : '', a.canRun ? 'runs agents' : 'usage only', u && u.error ? `<span style="color:var(--status-attention)">${esc(u.error)}</span>` : ''].filter(Boolean).join(' · ');
    return srow(esc(a.label) + (a.builtIn ? ' <span class="tag">this computer</span>' : ''), facts,
      `<span class="row" style="gap:4px;flex-wrap:wrap">${signInBtns(a)}<button type="button" class="btn sm" data-act="acctRename" data-id="${esc(a.id)}" data-label="${esc(a.label)}">Rename</button>${a.builtIn ? '' : `<button type="button" class="btn sm ghost danger" data-act="acctRemove" data-id="${esc(a.id)}" data-label="${esc(a.label)}" title="Remove this account from Dandori (nothing is deleted on disk)">Remove</button>`}</span>`);
  }).join('');
  return `<div class="panel">${rows}<div class="srow"><div class="lbl"><b>Add an account</b><div class="muted small">Another Claude sign-in (for example a business account), OpenRouter, Codex or Antigravity. Dandori does not support Grok or xAI.</div></div><button type="button" class="btn" data-act="acctAdd">${ic('plus', 14)}Add account</button></div></div>`;
}
function acctAddModal() {
  const ps = (S.accounts?.providers || []);
  modal(`<h3>Add an account</h3><form class="form" data-form="acctAdd">
    <label>Provider<select name="provider" data-act="acctProv">${ps.map(p => `<option value="${esc(p.id)}" ${p.installed === false ? '' : ''}>${esc(p.label)}${p.canRun ? '' : ' (usage only for now)'}</option>`).join('')}</select></label>
    <label>Name<input name="label" placeholder="e.g. Claude business" maxlength="60"></label>
    <label data-f="configDir">Folder <span class="hint" data-h="configDir"></span><input name="configDir" placeholder="C:\\Users\\you\\.claude-work"></label>
    <label data-f="apiKey">API key <span class="hint">stored encrypted on this PC; never shown again</span><input name="apiKey" type="password" autocomplete="off" placeholder="sk-or-…"></label>
    <div class="note" data-note></div>
    <div class="acts"><button type="button" class="btn" data-act="closeModal">Cancel</button><button class="btn pri">Add</button></div></form>`);
  acctProvSync();
}
function acctProvSync() {
  const f = $('#modal form[data-form=acctAdd]'); if (!f) return;
  const p = (S.accounts?.providers || []).find(x => x.id === f.provider.value) || {};
  f.querySelector('[data-f=configDir]').hidden = !p.configDir || p.id === 'openrouter';
  f.querySelector('[data-f=apiKey]').hidden = !p.needsKey;
  if (S.state.client?.remote && p.needsKey) f.querySelector('[data-f=apiKey]').innerHTML = '<span class="muted">API keys can only be entered on the PC.</span>';
  f.querySelector('[data-h=configDir]').textContent = p.id === 'claude' ? 'Give this account its own folder. Then sign in to it once: in PowerShell run $env:CLAUDE_CONFIG_DIR="<folder>"; claude and use /login' : p.id === 'codex' ? 'Its CODEX_HOME folder (the default is your .codex folder).' : '';
  const note = f.querySelector('[data-note]'); note.textContent = p.note || ''; note.hidden = !p.note;
}

// ---------- usage budget (lib/budget.js on the server) ----------
const fmtWhen = t => t ? new Date(t).toLocaleString(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit' }) : '—';
function budgetPanel() {
  const b = S.state.budget; if (!b) return '<div class="panel muted">Unavailable on this server version.</div>';
  const c = b.settings; const accts = Object.values(b.accounts || {});
  const rowsHtml = accts.length ? accts.map(a => {
    const r = a.rows.filter(x => x.known);
    const stat = !r.length ? 'pace unknown' : a.bypassed ? 'bypassed until ' + esc(fmtWhen(c.bypass[a.accountId])) : a.paused ? `<b style="color:var(--status-attention)">paused</b> until ${esc(fmtWhen(a.liftAt))}` : a.partly ? 'partly paused (see the groups above)' : a.over ? 'over pace (budget off)' : 'on pace';
    // one line per limit group, each with its own state: Antigravity's Gemini and Claude & GPT groups pause separately
    const figs = r.map(x => `${esc(x.label)}: ${x.used}% used, ${x.allowed}% allowed on day ${x.day}${x.paused ? ` · <b style="color:var(--status-attention)">paused</b> until ${esc(fmtWhen(x.liftAt))}` : x.over && !a.bypassed && c.enabled ? '' : ''}`).join('<br>') || 'No weekly figure';
    const btn = a.bypassed ? `<button type="button" class="btn sm" data-act="budgetBypass" data-id="${esc(a.accountId)}" data-on="0">End bypass</button>`
      : r.length ? `<button type="button" class="btn sm" data-act="budgetBypass" data-id="${esc(a.accountId)}" data-on="1" title="Ignore the pace for this account until its weekly limit resets">Bypass until reset</button>` : '';
    return srow(esc((a.rows[0] && a.rows[0].label || a.accountId).split(' · ')[0]), `<span class="small">${figs}</span><br><span class="small">${stat}</span>`, btn);
  }).join('') : '<div class="muted small">No account reports a weekly limit yet.</div>';
  return `<div class="panel">
    ${srow('Pace weekly usage', 'When an account has used more of its weekly limit than the pace allows for the day, Dandori stops starting turns on it (launches, prods, leads, resume notes) until a later day covers it. Your own messages ask before going ahead. No model is involved.', `<label class="switch"><input type="checkbox" id="bgEnabled" ${c.enabled ? 'checked' : ''}><i></i></label>`)}
    ${srow('Daily share of the week', 'Allowed by the end of each day of the weekly window, cumulative. 14.3% = an even 7th; unused days carry forward.', `<span class="row" style="gap:4px;flex-wrap:nowrap"><input type="number" id="bgDaily" min="1" max="100" step="0.1" value="${Math.round(c.daily * 10) / 10}" style="width:80px">%</span>`, c.enabled ? '' : 'off')}
    ${srow('Buffer', 'Extra allowance on top of the line, so a busy first day can run a little ahead. Day 7 always allows 100%.', `<span class="row" style="gap:4px;flex-wrap:nowrap"><input type="number" id="bgBuffer" min="0" max="50" step="1" value="${c.buffer}" style="width:80px">%</span>`, c.enabled ? '' : 'off')}
    ${srow('Interrupt running agents', 'Off: an agent mid-turn finishes that turn, then waits. On: it is interrupted as soon as the account goes over pace and told to carry on when the pause lifts.', `<label class="switch"><input type="checkbox" id="bgInterrupt" ${c.interrupt ? 'checked' : ''}><i></i></label>`, c.enabled ? '' : 'off')}
    ${rowsHtml}</div>`;
}
const isBudgetErr = e => /^Usage budget:/.test(e && e.message || '');
async function overBudgetOk(e) { return confirmBox('Over the usage budget', esc(e.message) + '<br><br>Go ahead anyway, just this once?', 'Go ahead'); }

// Settings categories: [id, label, what is in it]. The route is #/settings/<id>.
const SET_CATS = [
  ['general', 'General and appearance', 'How Dandori looks on this device, how the desktop app starts, and updates.'],
  ['agents', 'Agent behaviour', 'What new agents start with, and how you talk to them.'],
  ['providers', 'Model providers', 'The accounts agents can run on.'],
  ['usage', 'Usage and budgets', 'Plan usage, and pausing agents that use it too fast.'],
  ['hardware', 'Hardware and performance', 'How much of this PC agents may use.'],
  ['security', 'Permissions and security', 'What agents may do without asking, and what can reach Dandori.'],
  ['remote', 'Phone and remote access', 'Use Dandori from your phone, and manage paired devices.'],
  ['connectors', 'Integrations and connectors', 'Other apps that can use Dandori.'],
  ['notifications', 'Notifications', 'What Dandori tells you about, and when.'],
  ['data', 'Data management', 'Where boards and preferences are kept.'],
  ['diagnostics', 'Diagnostics', 'Versions and connections, for finding out what is wrong.'],
];
const settingsCat = () => SET_CATS.some(x => x[0] === S.route.cat) ? S.route.cat : 'general';
// Search works on the rendered rows, so it covers whatever each panel shows; it runs again after every render.
function filterSettings() {
  const box = $('.settings'); if (!box) return; const q = (S.setQ || '').trim().toLowerCase(), cat = settingsCat(); let any = false;
  for (const s of $$('.setsec', box)) {
    const title = $('h2', s).textContent.toLowerCase().includes(q), rows = $$('.srow', s); let n = 0;
    for (const r of rows) { const ok = !q || title || r.textContent.toLowerCase().includes(q); r.hidden = !ok; if (ok) n++; }
    s.hidden = q ? !(title || n || (!rows.length && s.textContent.toLowerCase().includes(q))) : s.dataset.cat !== cat; if (!s.hidden) any = true;
  }
  for (const n of $$('.note[data-cat]', box)) n.hidden = !!q || n.dataset.cat !== cat;
  $('.setdesc', box).hidden = !!q; $('#setNone').hidden = !q || any;
}
document.addEventListener('input', e => { if (e.target.id === 'setSearch') { S.setQ = e.target.value; filterSettings(); } });
window.addEventListener('hashchange', () => { S.setQ = ''; });
function permissionsPanel() {
  const ag = S.state.agents; const order = ['bypassPermissions', 'auto', 'acceptEdits', 'default', 'plan'];
  const rank = a => { const i = order.indexOf(a.permissionMode); return i < 0 ? 9 : i; };
  return `<div class="panel"><div class="srow"><div class="lbl"><b>${ag.filter(isBypass).length ? `${ag.filter(isBypass).length} of ${ag.length} agents run without permission checks` : ag.length ? 'Every running agent has permission checks' : 'No agents running'}</b>
      <div>Change an agent's permissions from its chat page. Changing them restarts the agent and keeps its conversation.</div></div></div>
    ${ag.slice().sort((x, y) => rank(x) - rank(y)).map(a => `<div class="permrow"><a href="#/chat/${a.sessionId}">${esc(a.name)}</a>${isBypass(a) ? permFlag(a) : `<span class="tag" title="${esc((PERM_MODE[a.permissionMode] || [0, 'This session has not reported its permission mode'])[1])}">${esc(permLabel(a.permissionMode))}</span>`}${a.readOnly ? '<span class="tag">Read-only</span>' : ''}</div>`).join('')}</div>
  <div class="panel" style="margin-top:var(--s3)">${order.map(k => srow(PERM_MODE[k][0], PERM_MODE[k][1] + '.', '')).join('')}${srow('Read-only', "An extra switch on any mode: the agent's file-editing tools are off. It can still run commands that its mode allows.", '')}</div>`;
}
function exposurePanel() {
  if (S.state.client?.remote) return '<div class="panel"><div class="srow muted small">Shown on the PC only.</div></div>';
  loadRemote(); loadConnector();
  const st = (on, yes, no) => on == null ? '<span class="tag">Unknown</span>' : on ? `<span class="tag c" style="--c:var(--status-attention)">${yes}</span>` : `<span class="tag">${no}</span>`;
  const n = rs && rs.devices ? rs.devices.length : null;
  return `<div class="panel">
    ${srow('This PC', 'Dandori itself only answers requests from this computer.', '<span class="tag">Always</span>')}
    ${srow('Paired devices', `Your own phones and tablets over Tailscale. ${n == null ? 'Checking…' : `${n} paired.`} <a href="#/settings/remote">Manage devices</a>`, st(rs && !rs.error ? !!rs.enabled : null, 'On', 'Off'))}
    ${srow('Claude connector', 'A secret internet address with a short list of tools. <a href="#/settings/connectors">Manage the connector</a>', st(cs && !cs.error ? !!cs.enabled : null, 'On', 'Off'))}</div>`;
}
function hostPanel() {
  const h = S.state.setup.claude.host || {};
  return `<div class="panel">${srow(h.up ? 'Running' : 'Not running', `Runs the agents you start here, separately from the dashboard, so restarting the dashboard doesn't interrupt them.${h.version && h.version < h.latest ? ' <b>An update is ready and takes effect when the host restarts.</b>' : ''}`, '<a class="btn sm" href="#/setup">Host controls</a>')}</div>`;
}
function dataPanel() {
  return `<div class="panel">${srow('Data folder', `Boards, settings and logs. Everything stays on the PC. <span class="mono">${esc(S.state.setup.dataDir || '')}</span>`, '')}
    ${srow('Repositories', 'Dandori reads your repositories where they are. It keeps no copy of them.', '')}
    ${srow('Removed projects', "Removing a project keeps its board as an archived file in the data folder's <span class=\"mono\">projects</span> folder.", '')}</div>`;
}
function devicePanel() {
  return `<div class="panel">${srow('Reset the layout of this device', 'Puts appearance, sidebar width, open groups and view choices back to their defaults here. Boards, agents, drafts and other devices are not affected.', `<button class="btn sm warnb" data-act="resetDevice">Reset layout</button>`)}</div>`;
}
// plain facts only: no addresses, tokens, paths or conversation text, so it is safe to paste into a bug report
function diagText() {
  const st = S.state, h = st.setup.claude.host || {}, u = st.update || {};
  return [`Dandori ${st.version || 'unknown'} (${IS_APP ? 'desktop app' : 'browser'})`, `Agent host: ${h.up ? 'running' : 'not running'}, version ${h.version || 'unknown'} (latest ${h.latest || 'unknown'})`,
    `Claude Code: ${st.setup.claude.bin ? 'found' : 'not found'}; board tools ${st.setup.mcpInstalled ? 'installed' : 'not installed'}; message hook ${st.setup.hookInstalled ? 'installed' : 'not installed'}`,
    `Projects: ${st.projects.length}; agents: ${st.agents.length}; project folders with errors: ${st.projects.filter(p => p.git?.error && p.root).length}`,
    `Update check: ${u.error ? 'failed' : u.checkedAt ? (u.available ? 'newer version available' : 'up to date') : 'not checked'}`,
    `Screen: ${innerWidth}x${innerHeight}, scale ${appearance().scale}%, density ${appearance().density}, layout ${window.LAYOUT ? LAYOUT.current.profile : 'unknown'}`, `Page errors since it opened: ${(window.__errs || []).length}`].join('\n');
}
function diagPanel() {
  return `<div class="panel">${diagText().split('\n').map(l => `<div class="srow"><div class="lbl">${esc(l)}</div></div>`).join('')}
    ${srow('Copy these details', 'For a bug report. They contain no addresses, paths, names or conversation text.', `<button class="btn sm" data-act="copyDiag">${ic('copy', 13)}Copy</button>`)}
    ${srow('Device info', 'Screen, layout and fold measurements for this device.', '<a class="btn sm" href="#/device">Open device info</a>')}</div>`;
}

function viewSettings() {
  const a = S.state.app; const n = a.notify; const u = S.state.usage;
  const appOnly = IS_APP ? '' : 'off';
  const nOff = !n.enabled || (!IS_APP && !webNotifyOn()) ? 'off' : '';
  const perm = 'Notification' in window ? Notification.permission : 'unsupported';
  const webDesc = perm === 'granted' ? 'System notifications while Dandori is in the background, and banners while you are looking at it. Each opens the agent it is about.'
    : perm === 'denied' ? 'System notifications are blocked in this browser\'s settings; banners still appear while Dandori is open.'
    : perm === 'unsupported' ? 'This browser can\'t show system notifications, so banners appear while Dandori is open. On iPhone, add Dandori to the Home Screen first.'
    : 'Turning this on asks the browser for permission. Banners appear while Dandori is open either way.';
  // [category, title, html, note]. An empty html leaves the section out.
  const secs = [
    ['general', 'Appearance', `<div class="panel">
    ${srow('Interface scale', 'Scales the whole interface. Your system display scaling still applies.', `<select data-appear="scale">${[85, 90, 100, 110, 125, 150].map(v => `<option value="${v}" ${appearance().scale === v ? 'selected' : ''}>${v}%</option>`).join('')}</select>`)}
    ${srow('Density', 'Compact fits more on screen; Comfortable has larger text, controls and spacing. Nothing is hidden in any of them.', `<select data-appear="density"><option value="normal" ${appearance().density === 'normal' ? 'selected' : ''}>Standard</option><option value="compact" ${appearance().density === 'compact' ? 'selected' : ''}>Compact</option><option value="comfortable" ${appearance().density === 'comfortable' ? 'selected' : ''}>Comfortable</option></select>`)}
    ${srow('Theme', 'Iron is the standard warm dark palette; Graphite is a cooler neutral variant.', `<select data-appear="theme"><option value="iron" ${appearance().theme !== 'graphite' ? 'selected' : ''}>Iron</option><option value="graphite" ${appearance().theme === 'graphite' ? 'selected' : ''}>Graphite</option></select>`)}
    ${srow('Accent intensity', 'How strong the vermilion accent is.', `<select data-appear="accent"><option value="normal" ${appearance().accent !== 'low' ? 'selected' : ''}>Standard</option><option value="low" ${appearance().accent === 'low' ? 'selected' : ''}>Subdued</option></select>`)}
    ${srow('Motion', 'Follow the system setting, or turn interface animation off.', `<select data-appear="motion"><option value="system" ${appearance().motion !== 'reduce' ? 'selected' : ''}>Follow system</option><option value="reduce" ${appearance().motion === 'reduce' ? 'selected' : ''}>Reduced</option></select>`)}
    ${srow('Agent grid density', 'Panel size on the Agents page.', `<select data-appear="grid">${[['dense', 'Dense'], ['normal', 'Normal'], ['wide', 'Wide']].map(([k, l]) => `<option value="${k}" ${appearance().grid === k ? 'selected' : ''}>${l}</option>`).join('')}</select>`)}
    ${srow('Board cards', 'Expanded cards show system, actions and flags; compact cards show title, agent and estimate.', `<select data-appear="board"><option value="expanded" ${appearance().board !== 'compact' ? 'selected' : ''}>Expanded</option><option value="compact" ${appearance().board === 'compact' ? 'selected' : ''}>Compact</option></select>`)}
    ${srow('Sidebar', 'Collapse the sidebar to icons. Also available from the button beside the logo.', `<select data-appear="collapsed"><option value="0" ${!appearance().collapsed ? 'selected' : ''}>Expanded</option><option value="1" ${appearance().collapsed ? 'selected' : ''}>Icons only</option></select>`)}
  </div>`, 'this device'],
    ['general', 'Desktop app', `<div class="panel">
    ${srow('Keep running in the tray when closed', 'Closing the window hides Dandori to the system tray, so notifications keep arriving. Quit from the tray icon. When off, closing the window quits. Agents keep running either way.', sw('closeToTray', a.closeToTray), appOnly)}
    ${srow('Launch when Windows starts', 'Opens Dandori when you sign in to Windows.', sw('launchAtStartup', a.launchAtStartup), appOnly)}
    ${srow('Start in the tray', 'When launched at startup, start in the tray without opening a window.', sw('startHidden', a.startHidden), 'sub ' + (IS_APP && a.launchAtStartup ? '' : 'off'))}
  </div>`],
    ['general', 'Updates', `<div class="panel">
    ${srow('Check for updates', 'Looks for a newer Dandori release on GitHub at start-up and every 6 hours, and shows a banner at the top when one exists. Updates are never installed unless you press Update.', sw('updateCheck', a.updateCheck !== false))}
    ${(() => { const u = S.state.update || {}; return srow(`Version ${esc(S.state.version || '')}`, u.error ? esc(u.error) : u.available ? `v${esc(u.latest.version)} is available.` : u.checkedAt ? `Up to date. Checked ${ago(u.checkedAt)} ago.` : 'Not checked yet.', `<button class="btn sm" data-act="updateCheckNow">Check now</button>${u.available && u.latest ? ` <a class="btn sm" href="${esc(u.latest.url)}" target="_blank" rel="noopener">What's new</a>` : ''}`); })()}
  </div>`],
    ['general', 'About', `<div class="panel"><div class="about">${BRAND.mark(28)}<div style="flex:1"><div style="font-weight:500;font-size:15px">Dandori <span class="num faint" style="font-size:12px">v${esc(S.state.version || '')}</span></div><div class="muted small">A control room for supervising a team of Claude Code agents.</div><div class="faint small" style="margin-top:4px">Free software under the GNU Affero General Public License v3.0 · <a href="https://github.com/Felstitch/Dandori" target="_blank" rel="noopener">source</a></div></div>${BRAND.kanji(26, 'var(--text-secondary)')}</div></div>`],
    ['agents', 'New agents', `<div class="panel">
    ${srow('Default effort', 'Reasoning effort that new agents and Assistant chats start with. Higher effort is more thorough and uses more of your plan. You can change it per agent from its chat page.', `<select data-set="agentDefaults.effort">${effortOpts(a.agentDefaults.effort)}</select>`)}
    ${srow('Ultracode by default', esc(ULTRA_HINT), sw('agentDefaults.ultracode', a.agentDefaults.ultracode))}
  </div>`],
    ['agents', 'Chat', `<div class="panel">
    ${srow('Reply suggestions', 'Clickable answers when an agent asks you something, and a Tab-to-fill prediction in the message box. Made by a quick Haiku call each time an agent finishes a turn (about $0.001 each).', sw('suggestions', S.state.settings?.suggestions !== false))}
  </div>`],
    ['agents', 'Workspace', `<div class="panel">
    ${srow('IDE mode', 'Adds a Workspace: code editor (Monaco), file explorer with git status and agent presence, terminals, search and quick open, and sending code to an agent. Off by default; turning it off hides it again and changes nothing else.', sw('ideMode', !!a.ideMode))}
  </div>`],
    ['agents', 'Voice input', `${voicePanel()}`],
    ['providers', 'Accounts', `${accountsPanel()}`],
    ['providers', 'Provider set-up', `<div class="panel">${srow('Integrations page', 'Step-by-step set-up for Claude Code, Codex, Antigravity and OpenRouter.', '<a class="btn sm" href="#/setup">Open Integrations</a>')}</div>`],
    ['usage', 'Usage budget', `${budgetPanel()}`],
    ['usage', 'Claude usage', `<div class="panel">
    ${srow('Show usage in the sidebar', 'Your 5-hour and weekly plan usage, read from the Claude account Claude Code is logged in with.', sw('usage.show', a.usage.show))}
    ${srow('Refresh every', '', `<select data-set="usage.refreshMin" data-num="1" ${a.usage.show ? '' : 'disabled'}>${[1, 2, 5, 10, 15, 30].map(m => `<option value="${m}" ${a.usage.refreshMin === m ? 'selected' : ''}>${m} min</option>`).join('')}</select>`, 'sub ' + (a.usage.show ? '' : 'off'))}
    ${a.usage.show ? `<div class="ubig">${u && u.limits.length ? u.limits.map(l => `<div class="gauge ${l.level}"><div class="top"><span>${esc(l.label)}</span><span class="gv">${Math.round(l.percent)}%</span></div><span class="gt"><i style="width:${Math.min(100, l.percent)}%"></i></span><span class="gr">${l.resetsAt ? resetIn(l.resetsAt) + ' · ' + fmtDate(l.resetsAt) : ''}</span></div>`).join('') : `<div class="muted small">${esc(u?.error || 'Loading…')}</div>`}</div>
      <div class="srow"><div class="lbl faint small">${u ? `Updated ${ago(u.at)} ago${u.plan ? ' · ' + esc(u.plan) + ' plan' : ''}${u.stale ? ' · last refresh failed: ' + esc(u.stale) : ''}` : ''}</div><button class="btn sm" data-act="refreshUsage">Refresh now</button></div>` : ''}
  </div>`],
    ['remote', 'Phone &amp; remote access', `${remotePanel()}`],
    ['connectors', 'Claude connector', `${connectorPanel()}`],
    ['notifications', 'Notifications', `<div class="panel">
    ${IS_APP ? '' : srow('Notifications on this device', webDesc, `<label class="switch"><input type="checkbox" id="webnotify" ${webNotifyOn() ? 'checked' : ''}><i></i></label>`)}
    ${srow('Desktop notifications', 'Windows notifications from Dandori. Clicking one opens the agent or item it is about.', sw('notify.enabled', n.enabled), appOnly)}
    ${srow('An agent needs you', 'Permission prompts, questions, and agents waiting on your answer.', sw('notify.needsYou', n.needsYou), 'sub ' + nOff)}
    ${srow('An agent finishes', 'An agent finished working and is idle.', sw('notify.finished', n.finished), 'sub ' + nOff)}
    ${srow('Problems', 'Merge conflicts, stuck agents, and new critical bugs.', sw('notify.problems', n.problems), 'sub ' + nOff)}
    ${srow('Usage warnings', `When the 5-hour or weekly usage passes ${u?.meter?.warning ?? 75}% and ${u?.meter?.critical ?? 90}%.`, sw('notify.usage', n.usage), 'sub ' + nOff)}
    ${srow('Only when Dandori is in the background', "Skip notifications while you're looking at the Dandori window. The taskbar button still flashes.", sw('notify.onlyWhenAway', n.onlyWhenAway), 'sub ' + nOff)}
    ${srow('Play a sound', '', sw('notify.sound', n.sound), 'sub ' + nOff)}
  </div>`],
    ['hardware', 'Agent CPU limit', cpuPanel()],
    ['hardware', 'Agent host', hostPanel()],
    ['security', 'Agents and their permissions', permissionsPanel()],
    ['security', 'What can reach Dandori', exposurePanel()],
    ['connectors', 'Other integrations', `<div class="panel">${srow('Board tools and message delivery', 'How Claude app sessions get the board tools and receive messages from Dandori.', '<a class="btn sm" href="#/setup">Open Integrations</a>')}</div>`],
    ['data', 'Where your data is', dataPanel()],
    ['data', 'This device', devicePanel()],
    ['diagnostics', 'Diagnostics', diagPanel()],
  ].filter(x => x[2]);
  const cat = settingsCat(); const c = SET_CATS.find(x => x[0] === cat);
  return `<div class="head"><div><h1>Settings</h1><div class="sub">For all of Dandori. A project's own settings are on its Settings tab.</div></div></div>
  <div class="setwrap"><nav class="setnav" aria-label="Settings categories"><input id="setSearch" type="search" placeholder="Search settings" aria-label="Search settings" autocomplete="off" value="${esc(S.setQ || '')}">
    ${isMobile() ? `<select id="setCat" aria-label="Settings category">${SET_CATS.map(x => `<option value="${x[0]}" ${x[0] === cat ? 'selected' : ''}>${x[1]}</option>`).join('')}</select>` : SET_CATS.map(x => `<a href="#/settings/${x[0]}" class="${x[0] === cat ? 'on' : ''}" ${x[0] === cat ? 'aria-current="page"' : ''}>${x[1]}</a>`).join('')}</nav>
  <div class="settings"><p class="setdesc">${c[2]}</p>
  ${IS_APP ? '' : `<div class="note" data-cat="general">You're viewing Dandori in a browser. Tray, startup and desktop notification options take effect in the Dandori desktop app (<span class="mono">Start Dandori App.cmd</span>); you can still change them here.</div>`}
  ${secs.map(([k, t, html, note]) => `<section class="setsec" data-cat="${k}" ${k === cat ? '' : 'hidden'}><h2>${t}${note ? ` <span class="note2">${note}</span>` : ''}</h2>${html}</section>`).join('')}
  <div class="empty" id="setNone" hidden><b>No settings match</b>Try another word, or clear the search.</div>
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
    <div class="srow"><div class="lbl"><b>Setup guide</b><div>Step-by-step instructions for Tailscale, pairing and troubleshooting.</div></div><a class="btn sm" href="https://github.com/Felstitch/Dandori/blob/main/docs/TAILSCALE.md" target="_blank" rel="noopener">${ic('external-link', 13)}Open guide</a></div>
    ${step}
    ${t.loggedIn ? srow('Allow access from my phone', `Publishes Dandori at <span class="mono">${esc(t.url || '')}</span> to your Tailscale devices only. Each phone also has to be paired below.${phones.length ? ` Phones on your Tailscale: ${phones.map(p => `${esc(p.name)} (${p.online ? 'online' : 'offline'})`).join(', ')}.` : ' No phone on your Tailscale yet: install Tailscale on it and sign in with the same account.'}`,
      `<label class="switch"><input type="checkbox" data-act-change="remoteToggle" ${rs.enabled ? 'checked' : ''}><i></i></label>`) : ''}
    ${rs.serveNote ? `<div class="note">${rs.serveNote}</div>` : ''}
    ${t.loggedIn && rs.enabled && !t.serving ? `<div class="note">Tailscale isn't publishing Dandori yet. <button class="btn sm" data-act="remoteServe">Try again</button></div>` : ''}
    ${rs.enabled && t.serving ? srow('Pair a phone', 'Shows a QR code. Scan it with the phone (with Tailscale on), tap Pair, then use Share → Add to Home Screen to get the app icon. The code works once and expires in 10 minutes.', '<button class="btn pri" data-act="remotePair">Pair a phone</button>') : ''}
    ${rs.devices.length ? `<div class="srow"><div class="lbl"><b>Paired devices</b>${rs.devices.map(d => `<div class="devrow"><span>${esc(d.name)}</span><span class="faint small">paired ${fmtDate(d.createdAt)} · ${d.lastSeen ? `last used ${ago(d.lastSeen)} ago` : 'not used yet'} · id ${esc(String(d.id).slice(0, 6))}</span><button class="btn sm ghost danger" data-act="remoteRevoke" data-id="${d.id}">Revoke</button></div>`).join('')}</div></div>` : ''}
  </div>`;
}
// ---------- agent CPU limit (lib/cpulimit.js; Windows only, hidden elsewhere) ----------
function cpuPanel() {
  const c = S.state.cpu; if (!c || !c.supported) return '';
  const now = c.inactive ? 'Not active in this copy of Dandori: only the main one (port 4317) limits agents.' : !c.on ? 'Off: agents and their tests can use the whole PC.'
    : c.cpu != null ? `Agents are using ${Math.round(c.cpu)}% of the PC now, across ${c.processes} process${c.processes === 1 ? '' : 'es'}.`
    : c.running ? 'Measuring…' : 'No agents running.';
  return `<div class="panel">
    ${srow('Limit agents\' CPU use', 'All agents together, with everything they start (tests, builds, game runs), get at most this share of the PC, and run at lower priority than your own programs. Windows enforces it, so a runaway test slows down instead of freezing the PC.', `<label class="switch"><input type="checkbox" data-act-change="cpuToggle" ${c.on ? 'checked' : ''} aria-label="Limit agents' CPU use"><i></i></label>`)}
    ${c.on ? srow(`Limit: <span class="num">${c.limit}%</span> of the PC`, esc(now) + (c.groups > 1 ? ' The limit is split between agents started by different programs, so the total stays under it.' : '') + (c.failed ? ` ${c.failed} process${c.failed === 1 ? '' : 'es'} could not be limited.` : ''),
      `<input type="range" min="10" max="90" step="5" value="${c.limit}" data-act-change="cpuLimit" aria-label="CPU limit in percent" style="width:180px">`) : srow('Now', esc(now), '')}
    ${c.error && c.on ? `<div class="note">The limiter reported: <span class="mono small">${esc(c.error)}</span></div>` : ''}
  </div>`;
}
// ---------- Claude connector: Claude chats and voice calls use Dandori (lib/connector.js; PC only) ----------
// The status never contains the secret address. csUrl holds it only between Reveal and Hide (a minute at most).
let cs = null, csAt = 0, csBusy = false, csUrl = null, csHide = null;
function connectorHide() { clearTimeout(csHide); csHide = null; if (csUrl) { csUrl = null; if (S.route.view === 'settings') render(true); } }
window.addEventListener('hashchange', connectorHide); document.addEventListener('visibilitychange', () => { if (document.hidden) connectorHide(); });
function loadConnector(force) {
  if (S.state.client?.remote || csBusy || (!force && Date.now() - csAt < 8000)) return;
  csBusy = true; csAt = Date.now();
  api('GET', '/api/remote/connector').then(r => { cs = { ...r, note: cs && cs.note, enableUrl: cs && cs.enableUrl }; render(true); }).catch(e => { cs = { error: e.message }; render(true); }).finally(() => { csBusy = false; });
}
const CONNECTOR_TOOL = { dandori_state: 'Read the dashboard', read_agent: "Read an agent's conversation", overview: 'Read a board', list_tasks: 'List tasks', get_item: 'Read a task or bug', message_lead: 'Message a lead', create_task: 'Add a task', add_directive: 'Add a directive', report_issue: 'Report a bug', log: 'Write to the log' };
function connectorPanel() {
  if (S.state.client?.remote) return `<div class="panel"><div class="srow"><div class="lbl"><b>Managed on the PC</b><div class="muted small">The Claude connector can only be changed on the PC itself.</div></div></div></div>`;
  loadConnector();
  if (!cs) return '<div class="panel"><div class="srow muted small">Checking…</div></div>';
  if (cs.error) return `<div class="panel"><div class="srow muted small">${esc(cs.error)}</div></div>`;
  const live = cs.enabled && cs.funnel && cs.listening;
  return `<div class="panel">
    ${srow('Let Claude use Dandori', `Claude chats and voice calls, on your phone too, can see what your agents are doing, add tasks and pass instructions to project leads. Turning this on publishes one secret address to the internet through Tailscale Funnel (port ${cs.funnelPort}); Dandori's own pages stay private. It cannot stop agents, change their permissions or read your files.`,
      `<label class="switch"><input type="checkbox" data-act-change="connectorToggle" ${cs.enabled ? 'checked' : ''} aria-label="Let Claude use Dandori"><i></i></label>`)}
    ${!cs.tailscaleRunning ? '<div class="note">Tailscale isn\'t running on this PC. Set it up under Phone &amp; remote access first.</div>' : ''}
    ${cs.note ? `<div class="note">Tailscale said: <span class="mono small">${esc(cs.note)}</span>${cs.enableUrl ? `<br>Funnel has to be allowed for this PC once: <a href="${esc(cs.enableUrl)}" target="_blank" rel="noopener">allow it in Tailscale</a>, then turn this off and on again.` : ''}</div>` : ''}
    ${cs.enabled && !live && !cs.note ? '<div class="note">Not reachable yet: Tailscale Funnel is off for this address. Turn the switch off and on again.</div>' : ''}
    ${cs.enabled && cs.maskedUrl ? `<div class="srow"><div class="lbl"><b>Connector address</b><div>This is a secret, like a password: anyone who has the full address can use the tools below. In Claude, open Settings → Connectors → Add custom connector, name it Dandori and paste it.</div>
        <div class="secret"><span class="small muted">Public host (not secret on its own): <span class="mono">${esc(cs.host)}</span></span><code ${csUrl ? '' : 'aria-label="Connector address, secret part hidden"'}>${esc(csUrl || cs.maskedUrl)}</code>${csUrl ? '<span class="small" style="color:var(--status-attention)">Visible on screen now, including in screenshots and screen sharing. It hides again after a minute.</span>' : ''}</div>
        <div class="row wrap" style="margin-top:var(--s2)"><button class="btn sm" data-act="connectorCopy" title="Copy the full address without showing it">${ic('copy', 13)}Copy address</button><button class="btn sm ghost" data-act="connectorReveal" aria-pressed="${!!csUrl}">${ic('eye', 13)}${csUrl ? 'Hide' : 'Reveal'}</button></div></div></div>
      ${srow('Replace the address', `Do this if the address was ever shown to someone, or appeared in a screenshot or a log. The current one stops working at once, and you paste the new one into Claude.${cs.rotatedAt ? ` Last replaced ${fmtDate(cs.rotatedAt)}.` : ''}`, `<button class="btn sm warnb" data-act="connectorRotate">${ic('refresh-cw', 13)}New address</button>`)}` : ''}
    ${cs.enabled ? srow('What Claude can do', esc(cs.tools.map(t => CONNECTOR_TOOL[t] || t).join(' · ')), '') : ''}
    ${cs.enabled || (cs.log || []).length ? `<div class="srow"><div class="lbl"><b>Recent calls</b>${(cs.log || []).length ? cs.log.map(l => `<div class="devrow"><span>${esc(CONNECTOR_TOOL[l.tool] || l.tool)}${l.project ? ' · ' + esc(l.project) : ''}${l.text ? ` <span class="faint">${esc(l.text.slice(0, 90))}</span>` : ''}</span>${l.ok ? '' : `<span class="state" style="--c:var(--status-error)" title="${esc(l.error || '')}">Failed</span>`}<span class="faint small">${ago(l.at)} ago</span></div>`).join('') : '<div class="muted small">None yet.</div>'}</div></div>` : ''}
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
const permChangeText = b => `This restarts the agent with <b>${esc(permLabel(b.permissionMode))}${b.readOnly ? ', read-only' : ''}</b>. Its conversation is kept; anything it is doing right now stops.${b.permissionMode === 'bypassPermissions' ? '<br><br><b>It will run every command and edit without asking you.</b>' : ''}`;
function confirmBox(title, text, okLabel = 'Confirm', danger) {
  return new Promise(res => {
    modal(`<h3>${esc(title)}</h3><p class="muted">${text}</p><div class="form"><div class="acts"><button class="btn" id="cNo">Cancel</button><button class="btn ${danger ? 'destroy' : 'pri'}" id="cYes">${esc(okLabel)}</button></div></div>`);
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
      ${kind === 'task' && !isNew ? `<button type="button" class="btn" data-act="dispatch" data-task="${item.id}">${ic('play', 13)}Dispatch agent</button>` : ''}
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
    ${accountPicker()}<div data-hostnote></div>
    <div class="two"><label>Model<select name="model"><option value="">Default</option><option value="opus">Opus</option><option value="sonnet">Sonnet</option><option value="haiku">Haiku</option><option value="fable">Fable</option></select></label>
    <label>Permissions<select name="permissionMode"><option value="auto">Auto (approves safe actions, like the Claude app)</option><option value="acceptEdits">Edit files; asks you for other actions</option><option value="plan">Plan only (no board tools, no edits)</option><option value="bypassPermissions">No permission checks (risky)</option></select></label></div>
    <div class="note" id="launchRisk" style="--c:var(--status-error);border-left-color:var(--status-error)" role="status" hidden><b>${ic('shield-alert', 13)} No permission checks.</b> This agent will run every command and edit without asking you. It is marked everywhere in Dandori while it runs.</div>
    <div class="two"><label>Effort<select name="effort">${effortOpts(agentDefaults().effort)}</select></label>
    <label class="chk" style="align-self:end;padding-bottom:8px" title="${esc(ULTRA_HINT)}"><input type="checkbox" name="ultracode" ${agentDefaults().ultracode ? 'checked' : ''}> Ultracode <span class="hint">multi-agent workflows on big tasks; uses much more usage</span></label></div>
    <label class="chk"><input type="checkbox" name="readOnly"> Read-only: can read the repo and use the board tools, but can't change files</label>
    <div class="acts"><button type="button" class="btn" data-act="closeModal">Cancel</button><button class="btn pri">Launch</button></div></form>`, true);
  setTimeout(() => { const n = $('#launchRisk'), s = $('#modal select[name=permissionMode]'); if (n && s) n.hidden = s.value !== 'bypassPermissions'; }, 0);
  $('#modal select[name=permissionMode]').value = ['auto', 'acceptEdits', 'plan', 'bypassPermissions'].includes(opts.permissionMode) ? opts.permissionMode : 'auto';
  launchModelSync();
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
  modal(`<h3>Import directives</h3><p class="muted small">The file's title becomes a master directive and each <span class="mono">##</span> section becomes a subdirective. Dandori keeps its own copy of the file, so the directive stays even if the original moves or changes.</p>
    <div class="row" style="margin:var(--s2) 0 var(--s3)"><button type="button" class="btn pri" data-act="importPick">${ic('folder-open', 14)}Choose a file…</button><input type="file" id="importFile" accept=".md,.markdown,.txt,text/markdown,text/plain" hidden><span class="faint small">Markdown or text, up to 2 MB</span></div>
    <h2 style="margin-top:var(--s4)">Or pick from this project's docs</h2><div class="col" id="docList"><span class="muted">Looking for markdown files…</span></div>`, true);
  api('GET', `/api/projects/${pid}/docs`).then(docs => {
    $('#docList').innerHTML = docs.length ? docs.slice(0, 60).map(d => `<div class="row"><span class="mono" style="flex:1">${esc(d.rel)}</span>${d.directive ? '<span class="tag c" style="--c:var(--status-info)">likely</span>' : ''}<span class="faint small">${Math.round(d.size / 1024)} KB</span><button class="btn sm" data-act="doImport" data-file="${esc(d.path)}">Import</button></div>`).join('') : '<span class="muted">No markdown files found in the project folder.</span>';
  }).catch(fail);
}

// ---------------- drawer (managed agent conversation) ----------------
let drawerRun = null, drawerTimer = null;
async function openDrawer(id) {
  drawerRun = id; $('#drawer').hidden = false;
  $('#drawer').innerHTML = `<div class="dh"><span class="t">Agent</span><select id="dperm" title="Permissions — changing them restarts the agent; the conversation is kept"><option value="auto">Auto (approves safe actions, like the Claude app)</option><option value="acceptEdits">Edit files; asks you for other actions</option><option value="plan">Plan only (no board tools, no edits)</option><option value="bypassPermissions">No permission checks (risky)</option></select>
    <label class="chk small" title="Can't change files"><input type="checkbox" id="dro"> read-only</label><button class="btn sm" data-act="interrupt">Interrupt</button><button class="btn sm danger" data-act="stopRun">Stop</button><button class="btn sm ghost" data-act="closeDrawer" title="Close" aria-label="Close">${ic('x', 14)}</button></div>
    <div class="log" id="dlog"></div><form class="send" data-form="runMsg"><textarea name="text" placeholder="Reply…"></textarea><button class="btn pri">Send</button></form>`;
  clearInterval(drawerTimer); await refreshDrawer(); drawerTimer = setInterval(refreshDrawer, 1500);
}
async function refreshDrawer() {
  if (!drawerRun) return;
  try {
    const r = await api('GET', `/api/runs/${drawerRun}`);
    if (!$('#dperm').matches(':focus')) { $('#dperm').value = r.permissionMode; $('#dro').checked = !!r.readOnly; }
    $('#drawer .t').innerHTML = `${esc(r.name)} <span class="faint small" style="font-weight:400">${r.alive ? (r.busy ? 'working' : 'idle') : 'ended'} · ${esc(r.cwd)}</span>`;
    const log = $('#dlog'); const atBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 40;
    log.innerHTML = r.log.map(l => `<div class="l ${l.kind}">${esc(l.kind === 'tool' ? '> ' + l.text : l.text)}</div>`).join('');
    if (atBottom) log.scrollTop = log.scrollHeight;
  } catch (e) { clearInterval(drawerTimer); }
}
function closeDrawer() { drawerRun = null; clearInterval(drawerTimer); $('#drawer').hidden = true; }

// ---------------- actions ----------------
// ---------- bottom sheet: contextual actions on phones (a small menu on desktop) ----------
// openSheet(title, html): html holds ordinary links and [data-act] buttons, so the usual handlers run them.
// The sheet adds a history entry, so the phone's back gesture closes it instead of leaving the page.
function openSheet(title, html) {
  const el = $('#sheet');
  el.innerHTML = `<div class="sbk" data-sheet-close></div><div class="sbox" role="dialog" aria-modal="true" aria-label="${esc(title)}"><div class="sgrab"></div>
    <div class="shead"><b>${esc(title)}</b><button type="button" class="iconbtn" data-sheet-close title="Close" aria-label="Close">${ic('x', 18)}</button></div>
    <div class="sitems">${html}</div></div>`;
  el.hidden = false; el.dataset.kind = ''; document.body.classList.add('sheetopen');
  if (!history.state || !history.state.sheet) history.pushState({ sheet: 1 }, '');
  requestAnimationFrame(() => { el.classList.add('on'); const f = el.querySelector('.sitems a, .sitems button, .sitems input, .sitems select'); if (f) f.focus({ preventScroll: true }); });
}
function closeSheet(fromPop, then) {
  const el = $('#sheet'); if (el.hidden) { if (then) then(); return; }
  el.classList.remove('on'); el.hidden = true; document.body.classList.remove('sheetopen');
  // leave the sheet's history entry first, then act, so a navigation lands on top of the page, not the sheet
  if (!fromPop && history.state && history.state.sheet) { S.afterSheet = then || null; history.back(); }
  else if (then) then();
}
window.addEventListener('popstate', () => { const f = S.afterSheet; S.afterSheet = null; if (!$('#sheet').hidden) closeSheet(true); if (f) setTimeout(f, 0); });
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('#sheet').hidden) closeSheet(); });
// an action inside the sheet closes it, then runs: links navigate, [data-act] buttons run their handler
$('#sheet').addEventListener('click', e => {
  if (e.target.closest('[data-sheet-close]')) { closeSheet(); return; }
  const it = e.target.closest('a[href], [data-act], [data-href]'); if (!it || it.hasAttribute('data-keep')) return;
  e.preventDefault(); e.stopPropagation();
  const href = it.getAttribute('href') || it.dataset.href;
  closeSheet(false, () => {
    if (it.dataset.act && ACT[it.dataset.act]) ACT[it.dataset.act](it, e);
    else if (href && href.startsWith('#')) location.hash = href;
    else if (href) window.open(href, it.target || '_self', 'noopener');
  });
});
// "More actions" in a page header: the header's secondary actions, in a sheet
function headMore(el) {
  const head = el.closest('.head, .chead, [data-more-scope]'); if (!head) return;
  const items = [...head.querySelectorAll('.sec, .msec')].map(x => { const c = x.cloneNode(true); c.classList.remove('sec', 'msec', 'sm', 'ghost', 'iconbtn'); c.classList.add('shrow'); if ((c.dataset.label || c.title) && !c.textContent.trim()) c.insertAdjacentText('beforeend', c.dataset.label || c.title); return c.outerHTML; }).join('');
  openSheet(el.dataset.title || 'Actions', items);
}
const moreBtn = (title = 'More actions') => `<button type="button" class="iconbtn moreb" data-act="headMore" data-title="${esc(title)}" title="${esc(title)}" aria-label="${esc(title)}">${ic('ellipsis', 18)}</button>`;

const ACT = {
  copyDiag() { navigator.clipboard.writeText(diagText()).then(() => toast('Details copied'), fail); },
  async resetDevice() { if (!await confirmBox('Reset the layout of this device?', 'Appearance, sidebar and view choices go back to their defaults on this device. Nothing else changes.', 'Reset layout')) return; for (const k of ['db_navsec', 'db_navopen', 'db_navnest', 'db_groupAgents', 'db_af', 'db_compact', 'db_layout_prefs']) delete localStorage[k]; delete localStorage.db_appearance; setAppearance({}); location.reload(); },
  projDiscard() { delete S.projDraft[curProject()]; render(true); },
  navGroup(el) { const o = JSON.parse(localStorage.db_navopen || '{}'); o[el.dataset.key] = el.dataset.open !== '1'; localStorage.db_navopen = JSON.stringify(o); renderNav(); },
  async pinProject(el, e) { if (e) { e.preventDefault(); e.stopPropagation(); } const p = projById(el.dataset.id); if (!p) return; try { const r = await api('PATCH', `/api/projects/${p.id}`, { pinned: !p.pinned }); p.pinned = r.pinned; renderNav(); } catch (err) { fail(err); } },
  // pin an agent to a fixed place at the top of the sidebar list (stored on the PC, so every device sees it)
  async pinAgent(el, e) { if (e) { e.preventDefault(); e.stopPropagation(); } const sid = el.dataset.sid; const on = !(S.state.pins || {})[sid];
    try { await api('POST', `/api/sessions/${sid}/meta`, { pinned: on ? Date.now() : null }); await poll(); toast(on ? 'Pinned to the top of the agents list' : 'Unpinned'); if (isChatView()) drawChatChrome(); } catch (err) { fail(err); } },
  voiceToggle() { if (V.on) voiceDoneNow(); else voiceStart(); },
  voiceDone() { voiceDoneNow(); },
  voiceCancel() { voiceStop(true); },
  voiceSwap() { const next = V.engine === 'browser' ? 'local' : 'browser'; if (next === 'browser' && !browserVoiceOk()) return toast(IS_APP ? "The desktop app has no browser speech recognition; This PC is used instead." : "This browser has no speech recognition; This PC is used instead.", true); localStorage.db_voice = next; voiceStop(true); voiceStart(); toast(next === 'browser' ? 'Voice: the browser\'s speech recognition' : 'Voice: transcribed on this PC'); },
  async voiceSetup() { try { await api('POST', '/api/voice/install', { model: ($('#voiceModel') || {}).value || 'base.en' }); toast('Setting up transcription on the PC…'); voicePoll(); } catch (e) { fail(e); } },
  async acctSignIn(el) {
    try { const r = await api('POST', `/api/accounts/${encodeURIComponent(el.dataset.id)}/signin`);
      if (r.opened) toast('A PowerShell window opened: finish signing in there (a browser page may open), then press Check');
      else modal(`<h3>Sign in</h3><p class="muted">Run this in a terminal on this computer, then press Check:</p><pre class="mono" style="white-space:pre-wrap">${esc(r.command)}</pre><div class="acts"><button class="btn" data-act="closeModal">Close</button></div>`);
    } catch (e) { fail(e); } },
  acctCheck(el) { loadAcctStatus(el.dataset.id, true); toast('Checking…'); },
  async agyInstall() { try { const r = await api('POST', '/api/providers/antigravity/install'); toast(r.opened ? 'A PowerShell window opened with Google\'s installer. When it finishes, press Sign in on the Antigravity account.' : 'Run: ' + r.command); } catch (e) { fail(e); } },
  async budgetBypass(el) { try { await api('POST', '/api/budget/bypass', { accountId: el.dataset.id, on: el.dataset.on === '1' }); toast(el.dataset.on === '1' ? 'Budget bypassed for this account until its weekly reset' : 'Budget bypass ended'); poll(); } catch (e) { fail(e); } },
  async refillToggle(el) { try { await api('POST', `/api/sessions/${el.dataset.sid}/refill`, { on: el.dataset.on === '1' }); toast(el.dataset.on === '1' ? 'This agent will resume when its usage limit resets' : 'Resume after limit is off'); await poll(); drawChatChrome(); } catch (e) { fail(e); } },
  headMore, acctDetail,
  acctAdd() { (S.accounts ? Promise.resolve() : loadAccounts()).then(acctAddModal); },
  acctRename(el) { modal(`<h3>Rename account</h3><form class="form" data-form="acctRename" data-id="${esc(el.dataset.id)}"><label>Name<input name="label" value="${esc(el.dataset.label)}" maxlength="60" required></label><div class="acts"><button type="button" class="btn" data-act="closeModal">Cancel</button><button class="btn pri">Rename</button></div></form>`); },
  async acctRemove(el) { if (!await confirmBox('Remove this account?', `<b>${esc(el.dataset.label)}</b> is removed from Dandori. Its folder and sign-in stay on disk; a stored key is deleted.`, 'Remove')) return; try { await api('DELETE', `/api/accounts/${el.dataset.id}`); await loadAccounts(); await loadAcctUsage(); render(true); toast('Removed'); } catch (e) { fail(e); } }, chatSettings: chatSettingsOpen,
  async addProject(el) { projectModal(el.dataset.root); },
  closeModal, closeDrawer,
  launch(el) { launchModal({ projectId: el.dataset.project, worktree: el.dataset.worktree }).catch(fail); },
  message(el) { messageModal(el.dataset.sid); },
  move(el) { moveModal(el.dataset.sid); },
  runlog(el) { openDrawer(el.dataset.run); },
  permAllow(el) { permAnswer(el, { allow: true }); },
  async restartIdle(el) { try { await api('POST', '/api/host/restart-when-idle', { on: el.dataset.on === '1' }); toast(el.dataset.on === '1' ? 'The host restarts once every agent is idle' : 'Restart cancelled'); poll(); } catch (e) { fail(e); } },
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
  async connectorCopy() { try { await navigator.clipboard.writeText((await api('POST', '/api/remote/connector/reveal')).url); toast('Address copied. Paste it only into Claude.'); } catch (e) { fail(e); } },
  async connectorReveal() { if (csUrl) return connectorHide(); try { csUrl = (await api('POST', '/api/remote/connector/reveal')).url; clearTimeout(csHide); csHide = setTimeout(connectorHide, 60000); render(true); } catch (e) { fail(e); } },
  async connectorRotate() { if (!await confirmBox('Make a new connector address?', 'The current address stops working at once. You will need to paste the new one into Claude\'s connector settings.', 'New address', true)) return; try { const r = await api('POST', '/api/remote/connector/rotate'); if (!r.rotated) throw new Error('This Dandori version did not confirm the change.'); connectorHide(); cs = { ...r, note: null }; toast('New address made. The old one no longer works.'); render(true); } catch (e) { fail(new Error('The address was not replaced: ' + e.message)); } },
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
  viewImg(el) { modal(`<img src="${el.getAttribute('src')}" style="max-width:100%;border-radius:var(--radius-medium)"><div class="form"><div class="acts"><button class="btn" data-act="closeModal">Close</button></div></div>`, true); },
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
  renameAgent(el, e) {
    if (e) e.stopPropagation(); const sid = el.dataset.sid; const a = S.state.agents.find(x => x.sessionId === sid);
    const cur = (a && a.label) || (S.state.labels || {})[sid] || (a && a.name) || '';
    modal(`<h3>${ic('pencil', 16)}Rename agent</h3><form class="form" data-form="renameAgent" data-sid="${esc(sid)}">
      <label>Name<input name="label" value="${esc(cur)}" maxlength="48" required></label>
      <div class="hint small">A stable name for this agent. What it is working on is shown separately and follows the board, so don't name it after a task.${a && a.origName && a.origName !== cur ? ` Originally <b>${esc(a.origName)}</b>.` : ''}</div>
      <div class="acts">${a && a.label ? '<button type="button" class="btn left" data-act="renameReset" data-sid="' + esc(sid) + '">Use original name</button>' : ''}<button type="button" class="btn" data-act="closeModal">Cancel</button><button class="btn pri">Save</button></div></form>`);
    const i = document.querySelector('#modal input[name=label]'); if (i) i.select();
  },
  async renameReset(el) { try { await api('POST', `/api/sessions/${el.dataset.sid}/meta`, { label: '' }); closeModal(); toast('Original name restored'); await poll(); } catch (e) { fail(e); } },
  async updateInstall() {
    const u = S.state.update; if (!u || !u.latest) return;
    if (!await confirmBox(`Update to v${esc(u.latest.version)}?`, 'Dandori downloads the new version, checks it, installs it and reopens. Your agents keep running in the background while it restarts. Unsaved text in an open editor tab should be saved first.', 'Update now')) return;
    try { S.state.update.install = await api('POST', '/api/update/install'); renderUpdateBar(); } catch (e) { fail(e); }
  },
  updateDismiss(el) { localStorage.db_upd_dismissed = el.dataset.v; renderUpdateBar(); },
  async updateCheckNow(el) { el.disabled = true; el.textContent = 'Checking…'; try { S.state.update = await api('POST', '/api/update/check'); toast(S.state.update.available ? `v${S.state.update.latest.version} is available` : S.state.update.error ? S.state.update.error : 'Dandori is up to date'); } catch (e) { fail(e); } render(true); },
  expandTxt(el, e) { if (window.getSelection().toString()) return; const k = el.dataset.key; S.expanded.has(k) ? S.expanded.delete(k) : S.expanded.add(k); el.classList.toggle('open', S.expanded.has(k)); },
  gridDensity(el) { setAppearance({ grid: el.dataset.g }); render(true); },
  boardDensity(el) { setAppearance({ board: el.dataset.d }); render(true); },
  async enableIde() { await saveSetting('ideMode', true); wsMounted = null; render(true); },
  chatJump() { const log = $('#clog'); if (!log) return; C.unseen = 0; const pin = n => { log.scrollTop = log.scrollHeight; if (n) requestAnimationFrame(() => pin(n - 1)); else syncJump(); }; pin(6); },
  chatExpand() { const f = $('.cin'); if (f) { f.classList.toggle('expanded'); f.querySelector('textarea').focus(); } },
  copyPre(el, e) { e.stopPropagation(); const pre = el.closest('pre'); const txt = [...pre.childNodes].filter(n => n !== el).map(n => n.textContent).join(''); navigator.clipboard.writeText(txt).then(() => toast('Copied'), fail); },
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
  importPick() { const i = $('#importFile'); if (i) i.click(); },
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
  async deleteProject() {
    const pid = curProject(), p = projById(pid); if (!p) return;
    const ask = confirmBox(`Remove ${p.name}?`, `Its ${p.counts.tasks} task${p.counts.tasks === 1 ? '' : 's'}, directives, systems and bugs leave Dandori. The board is archived in the data folder; the repository is not touched.<br><br><label>Type <b>${esc(p.name)}</b> to confirm<br><input id="rmName" autocomplete="off" style="width:100%;margin-top:4px"></label>`, 'Remove project', true);
    const yes = $('#cYes'), inp = $('#rmName'); yes.disabled = true; inp.addEventListener('input', () => { yes.disabled = inp.value.trim() !== p.name; }); inp.focus();
    if (!await ask) return; try { await api('DELETE', `/api/projects/${pid}`); delete S.projDraft[pid]; toast(`${p.name} removed`); location.hash = '#/'; poll(); } catch (e) { fail(e); }
  },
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
  if (el.name === 'permissionMode' && $('#launchRisk')) $('#launchRisk').hidden = el.value !== 'bypassPermissions';
  if (el.id === 'setCat') { location.hash = '#/settings/' + el.value; return; }
  if (el.dataset.set) return saveSetting(el.dataset.set, el.type === 'checkbox' ? el.checked : el.dataset.num ? Number(el.value) : el.value);
  if (el.dataset.act === 'taskSystem') { S.taskSystem = el.value; render(true); }
  if (el.dataset.act === 'taskAgent') { S.taskAgent = el.value; render(true); }
  if (el.dataset.actChange === 'groupAgents') { localStorage.db_groupAgents = el.checked ? '1' : '0'; render(true); }
  if (el.dataset.appear) { const k = el.dataset.appear; setAppearance({ [k]: k === 'scale' ? Number(el.value) : k === 'collapsed' ? el.value === '1' : el.value }); toast('Appearance updated'); render(true); return; }
  if (el.dataset.prod) { api('POST', `/api/sessions/${el.dataset.prod}/prod`, { enabled: el.checked }).then(() => { toast(el.checked ? 'Auto-prod on' : 'Auto-prod off'); poll(); }).catch(fail); }
  if (el.dataset.prodmin) { api('POST', `/api/sessions/${el.dataset.prodmin}/prod`, { minutes: el.value }).then(() => { toast(`Interval set to ${el.value} min`); poll(); }).catch(fail); }
  if (el.dataset.actChange === 'cpuToggle' || el.dataset.actChange === 'cpuLimit') {
    const patch = el.dataset.actChange === 'cpuToggle' ? { on: el.checked } : { limit: Number(el.value) };
    api('POST', '/api/app-settings', { cpu: patch }).then(a => { S.state.app = a; S.state.cpu = { ...S.state.cpu, ...a.cpu }; toast(patch.on === false ? 'CPU limit off' : `Agents limited to ${a.cpu.limit}% of the PC`); render(true); }).catch(e => { fail(e); render(true); });
    return;
  }
  if (el.dataset.actChange === 'connectorToggle') {
    el.disabled = true;
    api('POST', '/api/remote/connector/enable', { on: el.checked }).then(r => { cs = r; toast(r.enabled ? 'Claude connector on' : 'Claude connector off'); connectorHide(); render(true); }).catch(e => { fail(e); loadConnector(true); });
    return;
  }
  if (el.dataset.actChange === 'remoteToggle') {
    el.disabled = true;
    api('POST', '/api/remote/enable', { on: el.checked }).then(r => { rs = { ...rs, enabled: r.enabled, tailscale: r.tailscale, serveNote: r.enabled ? serveNote(r.serve) : '' }; toast(r.enabled ? 'Remote access on' : 'Remote access off'); render(true); }).catch(e => { fail(e); loadRemote(true); });
    return;
  }
  if (el.id === 'ashist' && el.value) { location.hash = `#/assistant/${el.value}`; return; }
  if (el.id === 'cmodel') {
    const run = C.data?.run; if (!run) return;
    api('POST', `/api/runs/${run.id}/flags`, { model: el.value }).then(r => {
      // only a server that echoes the model has changed it; older ones ignore the field
      if (!r || r.model === undefined) throw new Error('This Dandori version cannot change the model of a running agent yet.');
      toast(`Model: ${el.selectedOptions[0]?.textContent || el.value || 'Default'} (from the next message)`); chatFetch(false); })
      .catch(e => { fail(/effort|ultracode|unknown|host/i.test(e.message) ? e : new Error('This Dandori version cannot change the model of a running agent yet.')); chatFetch(false); });
    return;
  }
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
    const box = el.closest('.strip, .csform') || document;
    const body = { permissionMode: box.querySelector('#cperm').value, readOnly: box.querySelector('#cro').checked };
    confirmBox('Change permissions?', permChangeText(body), body.permissionMode === 'bypassPermissions' ? 'Restart without checks' : 'Restart with these', body.permissionMode === 'bypassPermissions').then(ok => {
      if (!ok) { drawChatChrome(); refreshChatSettings(true); return; }
      api('POST', `/api/runs/${run.id}/reconfigure`, body).then(() => { toast('Permissions changed — send a message to continue'); chatFetch(false); }).catch(fail);
    });
  }
  if (el.id === 'dperm' || el.id === 'dro') {
    const body = { permissionMode: $('#dperm').value, readOnly: $('#dro').checked };
    confirmBox('Change permissions?', permChangeText(body), body.permissionMode === 'bypassPermissions' ? 'Restart without checks' : 'Restart with these', body.permissionMode === 'bypassPermissions').then(ok => {
      if (!ok) return refreshDrawer();
      api('POST', `/api/runs/${drawerRun}/reconfigure`, body).then(() => { toast('Permissions changed — send a message to continue'); refreshDrawer(); }).catch(fail);
    });
  }
  if (el.dataset.act === 'acctProv') { acctProvSync(); return; }
  if (el.dataset.act === 'launchAcct' || (el.name === 'model' && el.closest('form[data-form=launch]'))) { launchModelSync(); return; }
  if (el.id === 'webnotify') { webNotifyEnable(el.checked); return; }
  if (el.id === 'voicePref') { localStorage.db_voice = el.value; toast('Voice engine saved for this device'); render(true); return; }
  if (el.id === 'voiceModel') { const m = el.value; const ready = S.voice && S.voice.models && S.voice.models.find(x => x.id === m && x.ready); if (ready) api('POST', '/api/voice/model', { model: m }).then(v => { S.voice = v; toast('Model switched'); render(true); }).catch(fail); return; }
  if (['bgEnabled', 'bgInterrupt', 'bgDaily', 'bgBuffer'].includes(el.id)) { const k = { bgEnabled: 'enabled', bgInterrupt: 'interrupt', bgDaily: 'daily', bgBuffer: 'buffer' }[el.id]; api('POST', '/api/budget', { [k]: el.type === 'checkbox' ? el.checked : Number(el.value) }).then(() => { toast('Usage budget saved'); poll(); }).catch(fail); return; }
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
        try { const r = await api('POST', '/api/assistant', { text: v.text, model: v.model, effort: v.effort || '', ultracode: v.ultracode === 'on' }); f.reset(); draftSet('assistant:new', ''); asAt = 0; if (r.sessionId) { S.state.assistantCurrent = r.sessionId; S.state.assistant = [...(S.state.assistant || []), r.sessionId]; location.hash = `#/assistant/${r.sessionId}`; } else location.hash = `#/run/${r.id}`; setTimeout(poll, 1500); }
        finally { btn.disabled = false; btn.textContent = 'Ask'; }
        break;
      }
      case 'addProject': { const p = await api('POST', '/api/projects', v); closeModal(); discoverCache = null; await poll(); location.hash = `#/p/${p.id}`; toast('Project added'); break; }
      case 'projectSettings': await api('PATCH', `/api/projects/${pid}`, { ...v, extraRoots: v.extraRoots.split(/\r?\n/).map(s => s.trim()).filter(Boolean) }); delete S.projDraft[pid]; delete S.projCheck[pid]; toast('Saved'); await loadProject(pid, true); await poll(); render(true); break;
      case 'item': {
        const kind = f.dataset.kind; const id = f.dataset.id;
        if (kind === 'system') v.dependsOn = [...f.querySelector('[name=dependsOn]').selectedOptions].map(o => o.value);
        if (kind === 'task') { v.commits = v.commits.split(/[\s,]+/).filter(Boolean); v.estimate = Number(v.estimate); }
        for (const k of ['parentId', 'systemId', 'directiveId', 'assignee']) if (k in v && v[k] === '') v[k] = null;
        if (id) await api('PATCH', `/api/projects/${pid}/items/${id}`, v); else { const it = await api('POST', `/api/projects/${pid}/items`, kind === 'issue' ? { ...v, itemType: 'issue', kind: v.kind || 'bug' } : { ...v, kind }); S.flash = it.id; }
        closeModal(); await refreshProject(); break;
      }
      case 'launch': {
        const body = { addDirs: (v.addDirs || '').split(/\r?\n/).map(x => x.trim()).filter(Boolean), projectId: v.projectId || null, name: v.name, taskId: v.taskId || null, prompt: v.prompt, model: v.model, effort: v.effort || '', ultracode: v.ultracode === 'on', permissionMode: v.permissionMode, readOnly: v.readOnly === 'on', handoffFrom: v.handoffFrom || null };
        if (v.where === 'new') body.worktree = 'new'; else body.cwd = v.where === 'custom' ? v.cwd : v.where;
        if (v.accountId) body.accountId = v.accountId;
        const btn = f.querySelector('.btn.pri'); btn.disabled = true; btn.textContent = 'Launching…';
        let r; try { r = await api('POST', '/api/runs', body); } catch (e) { if (!isBudgetErr(e) || !await overBudgetOk(e)) throw e; r = await api('POST', '/api/runs', { ...body, overBudget: true }); }
        closeModal(); toast(`Launched in ${r.cwd}`); location.hash = `#/run/${r.id}`; setTimeout(poll, 1500); break;
      }
      case 'acctRename': { await api('PATCH', `/api/accounts/${f.dataset.id}`, { label: v.label }); closeModal(); toast('Renamed'); await loadAccounts(); await loadAcctUsage(); render(true); break; }
      case 'acctAdd': {
        const body = { provider: v.provider, label: v.label || undefined };
        if (v.configDir && !f.querySelector('[data-f=configDir]').hidden) body.configDir = v.configDir;
        if (v.apiKey) body.apiKey = v.apiKey;
        await api('POST', '/api/accounts', body); closeModal(); toast('Account added'); await loadAccounts(); await loadAcctUsage(); render(true); break;
      }
      case 'renameAgent': { await api('POST', `/api/sessions/${f.dataset.sid}/meta`, { label: v.label }); closeModal(); toast('Renamed'); await poll(); break; }
      case 'message': { const r = await api('POST', `/api/sessions/${f.dataset.sid}/message`, v); closeModal(); toast(r.delivered === 'now' ? 'Sent' : 'Queued for delivery'); poll(); break; }
      case 'move': await api('POST', `/api/sessions/${f.dataset.sid}/project`, v); closeModal(); toast('Updated'); poll(); break;
      case 'addFolder': {
        const run = C.data?.run; const dir = v.dir.trim(); if (!run || !dir) return;
        await api('POST', `/api/runs/${run.id}/reconfigure`, { addDirs: [...(run.addDirs || []), dir], text: `You now have access to ${dir}. Continue where you left off.` });
        closeModal(); toast('Folder added — agent restarted with access'); chatFetch(false); break;
      }
      case 'chat': {
        const text = v.text.trim(); const imgs = C.attach.slice();
        if ((!text && !imgs.length) || C.sending) return;
        f.reset(); C.attach = []; drawAttach(); f.querySelector('textarea').style.height = ''; draftSet(C.sid, '');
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
function afterRender() { if (S.route.view === 'settings') filterSettings(); if (S.flash) setTimeout(() => S.flash = null, 1700); syncAnimations(); const tabs = $('#view .tabs'), onTab = tabs && tabs.querySelector('a.on'); if (onTab) { const r = onTab.getBoundingClientRect(), tr = tabs.getBoundingClientRect(); if (r.right > tr.right || r.left < tr.left) tabs.scrollLeft += r.left - tr.left - 12; } if (isChatView()) openChat(chatSid()); }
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

// ---------- interaction layer: keyboard access, accessible names, tooltips, shortcuts ----------
// Clickable non-button elements (cards, rows) become focusable and respond to Enter/Space;
// icon-only controls get an accessible name from their title.
function a11yPass(root = document) {
  for (const el of root.querySelectorAll('[data-href]:not(a):not(button), [data-act]:not(a):not(button):not(input):not(select):not(textarea):not(label):not(form)')) {
    if (!el.hasAttribute('tabindex')) el.tabIndex = 0;
    if (!el.hasAttribute('role')) el.setAttribute('role', el.dataset.href ? 'link' : 'button');
  }
  for (const el of root.querySelectorAll('button[title]:not([aria-label]), a[title]:not([aria-label])')) if (!el.textContent.trim()) el.setAttribute('aria-label', el.title);
}
let a11yQueued = null; // batch: one pass per burst of DOM changes, over the changed containers only
new MutationObserver(muts => {
  a11yQueued = a11yQueued || new Set(); for (const m of muts) if (m.addedNodes.length && m.target.nodeType === 1) a11yQueued.add(m.target);
  if (a11yQueued.size === 1 && !a11yPass.pending) { a11yPass.pending = true; queueMicrotask(() => { const set = a11yQueued; a11yQueued = null; a11yPass.pending = false; for (const el of set) if (el.isConnected && ![...set].some(o => o !== el && o.contains(el))) a11yPass(el); }); }
}).observe(document.body, { childList: true, subtree: true });
document.addEventListener('keydown', e => {
  if ((e.key === 'Enter' || e.key === ' ') && e.target.matches && e.target.matches('[role="button"], [role="link"]') && !/INPUT|TEXTAREA|SELECT/.test(e.target.tagName)) { e.preventDefault(); e.target.click(); }
  // New agent from anywhere
  if (e.ctrlKey && e.altKey && !e.shiftKey && e.key.toLowerCase() === 'n') { e.preventDefault(); launchModal({}).catch(fail); }
});
// Tooltips: fast, legible, for icon controls and truncated text (native titles stay as the source of truth)
(function tooltips() {
  const tip = document.createElement('div'); tip.id = 'tip'; tip.setAttribute('role', 'tooltip'); document.body.appendChild(tip);
  let cur = null, timer = null;
  const hide = () => { clearTimeout(timer); tip.classList.remove('on'); if (cur && cur.dataset.tip != null) { cur.title = cur.dataset.tip; delete cur.dataset.tip; } cur = null; };
  document.addEventListener('mouseover', e => {
    const el = e.target.closest('.iconbtn, .gear, .mini, .btn, .hchip, .tag, .state, .obj, .msg, nav a, .gauge, .kpi, .av, [data-tipme]');
    if (el === cur) return; hide();
    if (!el || !el.title) return;
    cur = el; el.dataset.tip = el.title; el.title = '';
    timer = setTimeout(() => {
      if (cur !== el) return; tip.textContent = el.dataset.tip; tip.classList.add('on');
      const r = el.getBoundingClientRect(); const tr = tip.getBoundingClientRect(); const z = parseFloat(getComputedStyle(document.documentElement).zoom) || 1;
      let x = r.left + r.width / 2 - tr.width / 2, y = r.bottom + 6; if (y + tr.height > innerHeight / z) y = r.top - tr.height - 6;
      tip.style.left = Math.max(6, Math.min(innerWidth / z - tr.width - 6, x)) + 'px'; tip.style.top = Math.max(6, y) + 'px';
    }, 280);
  });
  document.addEventListener('mouseout', e => { if (cur && !cur.contains(e.relatedTarget)) hide(); });
  document.addEventListener('mousedown', hide, true); window.addEventListener('blur', hide);
})();

// ---------------- notifications in a browser or on a phone (the desktop app has its own, in electron/main.js) ----------------
// Same rules and settings as the desktop app: things that need you, agents that finished, agents that
// stopped with an error. In view: a banner with Open. Away (tab hidden): a system notification if this
// device allowed them. Each one opens the agent it is about.
const WN = { attn: null, agents: new Map(), idleOnce: new Set(), runs: new Map() };
const webNotifyOn = () => localStorage.db_webnotify === 'on';
function notifyOut(title, body, hash) {
  if (document.hidden && 'Notification' in window && Notification.permission === 'granted') {
    const opts = { body, icon: '/icons/icon-192.png', tag: hash, data: { hash } };
    if (navigator.serviceWorker && navigator.serviceWorker.controller) navigator.serviceWorker.ready.then(r => r.showNotification(title, opts)).catch(() => {});
    else { try { const n = new Notification(title, opts); n.onclick = () => { window.focus(); location.hash = hash; n.close(); }; } catch {} }
    return;
  }
  if (!document.hidden) banner(title, body, hash);
}
function banner(title, body, hash) {
  let el = $('#notice'); if (!el) { el = document.createElement('div'); el.id = 'notice'; el.setAttribute('role', 'status'); el.setAttribute('aria-live', 'polite'); document.body.appendChild(el); }
  el.innerHTML = `<div class="nt"><b>${esc(title)}</b><span>${esc(body)}</span></div><a class="btn sm pri" href="${esc(hash)}">Open</a><button type="button" class="iconbtn" title="Dismiss" aria-label="Dismiss">${ic('x', 15)}</button>`;
  el.className = 'on'; clearTimeout(el._h); el._h = setTimeout(() => el.className = '', 9000);
  el.querySelector('a').onclick = () => { el.className = ''; }; el.querySelector('button').onclick = () => { el.className = ''; };
}
function webNotify(st) {
  if (IS_APP || !st) return;
  const n = (st.app && st.app.notify) || {}; const on = n.enabled !== false && webNotifyOn();
  const first = WN.attn === null; const keys = new Set(st.attention.filter(a => a.level === 'high').map(a => a.key));
  if (!first && on) for (const a of st.attention.filter(a => a.level === 'high')) {
    if (WN.attn.has(a.key)) continue;
    const needsYou = /^(perm|needs):/.test(a.key); if (needsYou ? !n.needsYou : !n.problems) continue;
    const hash = a.ref && a.ref.session ? `#/chat/${a.ref.session}` : a.ref && a.ref.project ? `#/p/${a.ref.project}/${a.ref.tab || ''}` : a.ref && a.ref.view ? `#/${a.ref.view}` : '#/';
    notifyOut(needsYou ? 'An agent needs you' : 'Dandori', a.text, hash);
  }
  WN.attn = keys;
  for (const a of st.agents) {
    const prev = WN.agents.get(a.sessionId);
    if (a.state === 'idle' && (prev === 'working' || prev === 'background' || WN.idleOnce.has(a.sessionId))) {
      if (WN.idleOnce.has(a.sessionId)) { WN.idleOnce.delete(a.sessionId); if (on && n.finished && !(S.route.view === 'chat' && S.route.sid === a.sessionId && !document.hidden)) notifyOut(`${a.name} finished`, 'It is idle and ready for its next message.', `#/chat/${a.sessionId}`); }
      else { WN.idleOnce.add(a.sessionId); continue; }
    } else WN.idleOnce.delete(a.sessionId);
    WN.agents.set(a.sessionId, a.state);
  }
  // a Dandori agent whose process ended on an error
  for (const r of st.runs || []) {
    const failed = !r.alive && ((r.exitCode != null && r.exitCode !== 0) || (r.lastLog && r.lastLog.kind === 'error'));
    const was = WN.runs.get(r.id); WN.runs.set(r.id, failed);
    if (was === false && failed && on && n.problems && r.sessionId) notifyOut(`${(st.labels || {})[r.sessionId] || r.name} stopped with an error`, (r.lastLog && r.lastLog.text || '').slice(0, 140), `#/chat/${r.sessionId}`);
  }
}
async function webNotifyEnable(on) {
  if (on && 'Notification' in window && Notification.permission === 'default') { try { await Notification.requestPermission(); } catch {} }
  localStorage.db_webnotify = on ? 'on' : 'off'; render(true);
}
// offline copy and notification clicks (secure origins only: the Tailscale address or localhost)
if (!IS_APP && 'serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
  navigator.serviceWorker.register('/sw.js').catch(() => {});
  navigator.serviceWorker.addEventListener('message', e => { if (e.data && e.data.type === 'goto') location.hash = e.data.hash; });
}

S.route = parseRoute();
initShell(); a11yPass(); syncTitleBar();
poll(); setInterval(poll, 2500);
setInterval(() => { if (S.state) render(); }, 1000);

// typing in an open item window marks it as edited, so agent updates don't overwrite it
document.addEventListener('input', e => { if (S.openItem && e.target.closest('#modal form[data-form=item]')) S.openItem.dirty = true; });
document.addEventListener('change', e => { if (S.openItem && e.target.closest('#modal form[data-form=item]')) S.openItem.dirty = true; });

// (the phone shell uses bottom tabs; the sidebar drawer only closes now)
document.getElementById('navback').addEventListener('click', () => document.body.classList.remove('navopen'));
document.getElementById('nav').addEventListener('click', e => { if (e.target.closest('a[href], #launchBtn')) document.body.classList.remove('navopen'); });

// the pin toggle inside a sidebar row is a span (a link can't hold a button): give it Enter and Space
document.addEventListener('keydown', e => { const p = e.target.closest && e.target.closest('.pinb'); if (p && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); ACT.pinAgent(p, e); } });

// what to tell the user after asking Tailscale to publish Dandori
function serveNote(r) {
  if (!r || r.ok) return '';
  if (r.enableUrl) return `Tailscale needs HTTPS turned on for your network first (one time). <a href="${esc(r.enableUrl)}" target="_blank" rel="noopener">Turn it on here</a>, then press Try again.`;
  return 'Tailscale said: <span class="mono small">' + esc(r.message || 'unknown error') + '</span>';
}
