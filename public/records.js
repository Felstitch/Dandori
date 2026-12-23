/* Project records: the Directives, Systems, Commits and Activity tabs (D25 sections 9, 10, 15 and 16).
   app.js calls pDirectives, pSystems, pCommits and pActivity from viewProject(); afterRender() calls recAfter().
   Controls here use data-r (actions), data-rf (filter fields) and data-keep (scroll areas whose position survives
   a redraw), handled by the listeners at the end of this file, so they stay out of app.js's ACT table. */

// ---------------- shared ----------------
const REC = { keep: {}, limit: {} };
// Redraw after a filter change: keep the page and pane scroll, the focused field and its cursor.
function recRender() {
  const a = document.activeElement, key = a && a.dataset ? a.dataset.rf : null; let sel = null; try { sel = key && a.selectionStart != null ? [a.selectionStart, a.selectionEnd] : null; } catch {}
  const vw = $('#view'), se = document.scrollingElement, y1 = vw.scrollTop, y2 = se.scrollTop;
  render(true); vw.scrollTop = y1; se.scrollTop = y2;
  if (key) { const el = $(`[data-rf="${CSS.escape(key)}"]`); if (el) { el.focus({ preventScroll: true }); if (sel) try { el.setSelectionRange(sel[0], sel[1]); } catch {} } }
}
function recAfter() {
  for (const el of $$('#view [data-keep]')) { const y = REC.keep[el.dataset.keep]; if (y) el.scrollTop = y; }
  if ($('#sgraph')) sgAttach();
}
document.addEventListener('scroll', e => { const k = e.target && e.target.dataset && e.target.dataset.keep; if (k) REC.keep[k] = e.target.scrollTop; }, true);
const agentNameOf = sid => !sid ? '' : (S.state.agents.find(a => a.sessionId === sid) || {}).name || (S.state.labels || {})[sid] || ((S.state.runs || []).find(r => r.sessionId === sid) || {}).name || sid.slice(0, 8);
const itemBtn = (id, text, title = '') => `<button type="button" class="tag lnkb" data-act="editItem" data-id="${esc(id)}" title="${esc(title || 'Open ' + id)}">${esc(text || id)}</button>`;
const recOpt = (list, sel) => list.map(([v, l]) => `<option value="${esc(v)}" ${String(sel) === String(v) ? 'selected' : ''}>${esc(l)}</option>`).join('');
const recSearch = (key, val, ph) => `<input type="search" class="recq" data-rf="${key}" value="${esc(val)}" placeholder="${esc(ph)}" aria-label="${esc(ph)}"><button type="button" class="btn recf" data-r="recFilters" aria-expanded="${recFOpen}">${ic('filter', 15)}Filters</button>`;
let recFOpen = false; // phones keep the filters behind this button
const recSel = (key, val, label, list) => `<select data-rf="${key}" aria-label="${esc(label)}" title="${esc(label)}">${recOpt(list, val)}</select>`;
const recDay = t => { const d = new Date(t), n = new Date(); d.setHours(0, 0, 0, 0); n.setHours(0, 0, 0, 0); const k = Math.round((n - d) / 86400000); return k === 0 ? 'Today' : k === 1 ? 'Yesterday' : d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }); };
const recDate = v => { if (!v) return null; const [y, m, d] = v.split('-').map(Number); return new Date(y, m - 1, d).getTime(); };
const recMore = (key, shown, total) => total > shown ? `<div class="recmore"><button type="button" class="btn sm" data-r="more" data-key="${key}">Show more <span class="faint">${total - shown} left</span></button></div>` : '';

// Requirement ids in a text ("CHAT-01", and lists such as "CHAT-01/02").
function reqIds(text) {
  const out = new Set();
  for (const m of String(text || '').matchAll(/\b([A-Z]{2,6})-(\d{1,3})((?:\/\d{1,3})*)\b/g)) { out.add(m[1] + '-' + m[2]); for (const n of m[3].split('/').filter(Boolean)) out.add(m[1] + '-' + n); }
  return out;
}
const taskText = t => [t.title, t.description, t.notes].filter(Boolean).join('\n');

// Line diff (longest common subsequence after trimming the shared start and end).
function lineDiff(a, b) {
  const A = String(a || '').split('\n'), B = String(b || '').split('\n'); let s = 0, ea = A.length, eb = B.length;
  while (s < ea && s < eb && A[s] === B[s]) s++; while (ea > s && eb > s && A[ea - 1] === B[eb - 1]) { ea--; eb--; }
  const x = A.slice(s, ea), y = B.slice(s, eb); const mid = [];
  if (x.length * y.length > 6e6) { for (const l of x) mid.push(['-', l]); for (const l of y) mid.push(['+', l]); }
  else {
    const n = x.length, m = y.length, T = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) T[i][j] = x[i] === y[j] ? T[i + 1][j + 1] + 1 : Math.max(T[i + 1][j], T[i][j + 1]);
    let i = 0, j = 0; while (i < n || j < m) { if (i < n && j < m && x[i] === y[j]) { mid.push([' ', x[i]]); i++; j++; } else if (i < n && (j >= m || T[i + 1][j] >= T[i][j + 1])) mid.push(['-', x[i++]]); else mid.push(['+', y[j++]]); }
  }
  return [...A.slice(0, s).map(l => [' ', l]), ...mid, ...A.slice(ea).map(l => [' ', l])];
}
const diffRow = (k, l) => `<div class="${k === '+' ? 'add' : k === '-' ? 'rem' : k === '@' ? 'hunk' : ''}"><i>${k === ' ' ? '&nbsp;' : k}</i>${esc(l) || '&nbsp;'}</div>`;
function diffHtml(rows, ctx = 3) {
  const keep = new Set(); rows.forEach(([k], i) => { if (k !== ' ') for (let j = i - ctx; j <= i + ctx; j++) keep.add(j); });
  if (!keep.size) return '<div class="faint small">No differences.</div>';
  let out = '', gap = 0; rows.forEach(([k, l], i) => { if (!keep.has(i)) { gap++; return; } if (gap) out += diffRow('@', `${gap} unchanged line${gap > 1 ? 's' : ''}`); gap = 0; out += diffRow(k, l); });
  if (gap) out += diffRow('@', `${gap} unchanged line${gap > 1 ? 's' : ''}`);
  return `<div class="diffv">${out}</div>`;
}
// git's header lines are dropped up to the first hunk; a file with none (binary, rename, mode change) shows what git says
const patchHtml = p => {
  const ls = p.replace(/\r?\n$/, '').split(/\r?\n/); const at = ls.findIndex(l => l.startsWith('@@'));
  if (at < 0) return `<div class="diffv">${ls.filter(l => l && !/^(diff --git|index )/.test(l)).map(l => diffRow(' ', l)).join('') || diffRow(' ', 'No text changes')}</div>`;
  return `<div class="diffv">${ls.slice(at).map(l => l.startsWith('@@') ? diffRow('@', l.replace(/^@@ (.*?) @@/, '$1')) : l[0] === '\\' ? diffRow(' ', l.slice(2)) : diffRow(l[0] === '+' || l[0] === '-' ? l[0] : ' ', l.slice(1))).join('')}</div>`;
};

// ================= DIRECTIVES (DIR-01, DIR-02) =================
const RD = { q: '', sel: {}, shut: new Set(), tab: 'doc', page: 'list', detail: false, ver: {}, cmp: null };
const DSTAT = { active: ['Active', 'var(--status-info)'], paused: ['Paused', 'var(--status-attention)'], done: ['Done', 'var(--status-success)'], superseded: ['Superseded', 'var(--status-idle)'] };
const dStat = s => { const [l, c] = DSTAT[s] || [s || 'Unknown', 'var(--status-idle)']; return `<span class="tag c" style="--c:${c}">${esc(l)}</span>`; };

// The parts of a directive that ask for something: headings that carry an id, and acceptance criteria. Picked out by
// heading and wording only, so the page always says the full text is what counts.
function dirReqs(x) {
  const out = []; let cur = null, prose = 0; const own = /^\s*(?:[\d.]+\s+)?([A-Z]{2,6}-\d{1,3})\b[\s—–:-]*(.*)$/.exec(x.title || '');
  if (own) { cur = { id: own[1], title: own[2] || x.title, items: [] }; out.push(cur); }
  for (const l of String(x.body || '').split('\n')) {
    const h = /^#{1,6}\s+(.*)$/.exec(l);
    if (h) { const m = /^([A-Z]{2,6}-\d{1,3})\b[\s—–:-]*(.*)$/.exec(h[1].replace(/\*\*/g, '')); cur = m ? { id: m[1], title: m[2], items: [] } : /acceptance|criteria|definition of done|requirements?\b/i.test(h[1]) ? { id: null, title: h[1], items: [] } : null; if (cur) out.push(cur); continue; }
    const li = /^\s*(?:[-*]|\d+\.)\s+(.*)$/.exec(l); const text = li ? li[1] : l.trim(); if (!text) continue;
    const must = /\b(must|shall|never|required|do not|don't|cannot)\b/i.test(text);
    if (cur && li) cur.items.push({ text, must }); else if (must && !/^\|/.test(text)) { if (cur) cur.items.push({ text, must }); else { let g = out.find(r => r.loose); if (!g) out.push(g = { id: null, loose: true, title: 'Other mandatory wording', items: [] }); g.items.push({ text, must }); } } else prose++;
  }
  return { reqs: out.filter(r => r.id || r.items.length), prose };
}
// Everything linked to a directive: systems that serve it (or its subdirectives), their tasks, and tasks naming its id.
function dirLinks(b, x) {
  const subs = b.directives.filter(y => y.parentId === x.id); const ids = new Set([x.id, ...subs.map(y => y.id)]);
  const systems = b.systems.filter(s => ids.has(s.directiveId)); const sids = new Set(systems.map(s => s.id));
  const names = new RegExp(`\\b(${[...ids].join('|')})\\b`);
  const tasks = b.tasks.filter(t => sids.has(t.systemId) || names.test(taskText(t)));
  const tids = new Set(tasks.map(t => t.id));
  const issues = b.issues.filter(i => sids.has(i.systemId) || tids.has(i.taskId) || names.test(`${i.title}\n${i.body || ''}`));
  return { subs, systems, tasks, issues };
}
const dirProgress = (d, L) => L.systems.length ? L.systems.reduce((a, s) => a + d.metrics.systems[s.id].completion, 0) / L.systems.length : null;
// Active directives whose titles nearly match: shown as candidates to check, never as confirmed conflicts.
function dirOverlaps(b) {
  const words = t => new Set(String(t).toLowerCase().replace(/[^a-z0-9]+/g, ' ').split(' ').filter(w => w.length > 2));
  const list = b.directives.filter(x => (x.status || 'active') === 'active' && !x.parentId).map(x => ({ x, w: words(x.title) })); const out = [];
  for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) { const A = list[i].w, B = list[j].w; const n = [...A].filter(w => B.has(w)).length; const u = A.size + B.size - n; if (n >= 2 && n / u >= .6) out.push([list[i].x, list[j].x]); }
  return out;
}
function dirCoverage(b) {
  const text = new Set(); for (const t of b.tasks) for (const r of reqIds(taskText(t))) text.add(r);
  const live = b.directives.filter(x => !['superseded', 'done'].includes(x.status));
  const reqs = live.flatMap(x => dirReqs(x).reqs.filter(r => r.id).map(r => ({ ...r, dir: x })));
  const sysDir = Object.fromEntries(b.systems.map(s => [s.id, s.directiveId]));
  return { reqs, missing: reqs.filter(r => !text.has(r.id)),
    bare: live.filter(x => { const L = dirLinks(b, x); return !L.systems.length && !L.tasks.length && !(x.parentId && b.systems.some(s => s.directiveId === x.parentId)); }),
    loose: b.tasks.filter(t => !sysDir[t.systemId] && !/\bD\d+\b/.test(taskText(t)) && !reqIds(taskText(t)).size) };
}

function pDirectives(d, meta) {
  const b = d.board; if (!b.directives.length) return `<div class="recbar ${recFOpen ? 'fopen' : ''}"><span class="grow"></span><button class="btn" data-act="import">Import from docs</button><button class="btn pri" data-act="newItem" data-kind="directive">${ic('plus', 14)}Master directive</button></div>${emptyBoard(meta)}`;
  const q = RD.q.trim().toLowerCase(); const hit = x => !q || [x.id, x.title, x.body].some(v => String(v || '').toLowerCase().includes(q));
  const roots = b.directives.filter(x => !x.parentId || !b.directives.some(y => y.id === x.parentId));
  const shown = roots.filter(x => hit(x) || b.directives.some(y => y.parentId === x.id && hit(y)));
  let sel = b.directives.find(x => x.id === RD.sel[meta.id]) || shown.find(x => (x.status || 'active') === 'active') || shown[0] || roots[0];
  const cov = dirCoverage(b); const gaps = cov.missing.length + cov.bare.length + cov.loose.length;
  const bar = `<div class="recbar ${recFOpen ? 'fopen' : ''}"><div class="seg" role="group" aria-label="Directives view"><button class="btn sm ${RD.page === 'list' ? 'on' : ''}" data-r="dirPage" data-v="list" aria-pressed="${RD.page === 'list'}">Directives</button><button class="btn sm ${RD.page === 'cov' ? 'on' : ''}" data-r="dirPage" data-v="cov" aria-pressed="${RD.page === 'cov'}">Coverage <span class="num faint">${gaps}</span></button></div>
    ${RD.page === 'list' ? recSearch('dq', RD.q, 'Search titles, text and ids') : ''}<span class="grow"></span>
    <button class="btn" data-act="import">Import from docs</button><button class="btn pri" data-act="newItem" data-kind="directive">${ic('plus', 14)}Master directive</button></div>`;
  if (RD.page === 'cov') return bar + dirCoverageHtml(b, cov);
  const row = (x, sub, parent) => { const st = x.status || 'active'; const same = sub && st === (parent.status || 'active');
    return `<button type="button" class="dirrow ${sub ? 'sub' : ''} ${sel && sel.id === x.id ? 'on' : ''} ${st === 'superseded' ? 'old' : ''}" data-r="dirSel" data-id="${x.id}" aria-current="${!!(sel && sel.id === x.id)}"><span class="id">${x.id}</span><span class="t">${esc(x.title)}</span>${same ? '' : dStat(st)}</button>`; };
  const tree = shown.map(x => {
    const subs = b.directives.filter(y => y.parentId === x.id); const vis = q && !hit(x) ? subs.filter(hit) : subs; const open = q ? true : !RD.shut.has(x.id);
    const odd = subs.filter(y => (y.status || 'active') !== (x.status || 'active')).length;
    return `<div class="dirgrp"><div class="dirhd">${subs.length ? `<button type="button" class="iconbtn" data-r="dirFold" data-id="${x.id}" aria-expanded="${open}" title="${open ? 'Collapse' : 'Expand'} subdirectives">${ic(open ? 'chevron-down' : 'chevron-right', 14)}</button>` : '<span class="nofold"></span>'}${row(x, false)}</div>
      ${subs.length && !open ? `<div class="dirsum">${subs.length} subdirective${subs.length > 1 ? 's' : ''}${odd ? `, ${odd} with another status` : ''}</div>` : ''}${open ? vis.map(y => row(y, true, x)).join('') : ''}</div>`;
  }).join('');
  return bar + `<div class="dirs ${RD.detail ? 'detail' : ''}"><div class="dirlist" data-keep="dirlist" role="navigation" aria-label="Directives">${tree || `<div class="empty small"><b>No directives match</b>Try another word or id.</div>`}</div>
    <article class="dirview" data-keep="dir:${sel ? sel.id : ''}:${RD.tab}">${sel ? dirDetail(d, meta, sel) : ''}</article></div>`;
}
function dirDetail(d, meta, x) {
  const b = d.board; const L = dirLinks(b, x); const comp = dirProgress(d, L); const par = b.directives.find(y => y.id === x.parentId); const R = dirReqs(x);
  const by = x.supersededBy && b.directives.find(y => y.id === x.supersededBy); const replaces = b.directives.filter(y => y.supersededBy === x.id);
  const over = dirOverlaps(b).filter(p => p.includes(x)).map(p => p[0] === x ? p[1] : p[0]);
  const dl = (id, t) => `<button type="button" class="lnkb" data-r="dirSel" data-id="${id}">${id} ${esc(t)}</button>`;
  const tabs = [['doc', 'Document'], ['req', `Requirements ${R.reqs.length || ''}`], ['links', `Linked work ${L.systems.length + L.tasks.length + L.issues.length || ''}`], ['ver', 'Versions']];
  const body = RD.tab === 'req' ? dirReqHtml(b, R) : RD.tab === 'links' ? dirLinksHtml(d, L) : RD.tab === 'ver' ? dirVersions(meta.id, x) : dirDoc(x, L);
  return `<nav class="crumbs2" aria-label="Breadcrumb"><button type="button" class="btn sm ghost dirback" data-r="dirBack">${ic('arrow-left', 14)}All directives</button>${par ? `${dl(par.id, par.title)}<span aria-hidden="true">/</span>` : '<span>Master directive</span><span aria-hidden="true">/</span>'}<span class="id">${x.id}</span></nav>
    <div class="dirtop"><h2 class="dirt">${esc(x.title)}</h2>${dStat(x.status || 'active')}<span class="grow"></span>
      ${!x.parentId ? `<button class="btn sm" data-act="newItem" data-kind="directive" data-parent="${x.id}">${ic('plus', 13)}Subdirective</button>` : ''}<button class="btn sm" data-act="editItem" data-id="${x.id}">${ic('pencil', 13)}Edit</button></div>
    ${x.status === 'superseded' ? `<div class="note">Superseded${by ? ` by ${dl(by.id, by.title)}` : '. No replacement is recorded'}.</div>` : ''}
    ${replaces.length ? `<div class="note">Replaces ${replaces.map(y => dl(y.id, y.title)).join(', ')}.</div>` : ''}
    ${over.length ? `<div class="note">Possible overlap, not confirmed: its title is close to ${over.map(y => dl(y.id, y.title)).join(', ')}. If one replaces the other, mark it as superseded.</div>` : ''}
    <div class="dirmeta"><span><b>${comp == null ? '—' : pct(comp)}</b> ${comp == null ? 'no linked systems' : 'average of linked systems'}</span><span><b>${L.systems.length}</b> system${L.systems.length === 1 ? '' : 's'}</span><span><b>${L.tasks.length}</b> task${L.tasks.length === 1 ? '' : 's'}</span><span><b>${L.issues.filter(i => i.status === 'open').length}</b> open bugs and debt</span></div>
    <div class="seg dirtabs" role="group" aria-label="Directive section">${tabs.map(([k, l]) => `<button type="button" class="btn sm ${RD.tab === k ? 'on' : ''}" data-r="dirTab" data-v="${k}" aria-pressed="${RD.tab === k}">${l.trim()}</button>`).join('')}</div>${body}`;
}
function dirDoc(x, L) {
  return `<div class="ma dirbody">${x.body ? md(x.body) : '<p class="faint">This directive has no text yet.</p>'}</div>
    ${L.subs.length ? `<h3 class="rech">Subdirectives</h3><div class="linkl">${L.subs.map(y => `<button type="button" class="lrow" data-r="dirSel" data-id="${y.id}"><span class="id">${y.id}</span><span class="t">${esc(y.title)}</span>${(y.status || 'active') !== (x.status || 'active') ? dStat(y.status) : ''}</button>`).join('')}</div>` : ''}`;
}
function dirReqHtml(b, R) {
  if (!R.reqs.length) return '<div class="empty small"><b>No requirements found</b>None of its headings has a requirement id or names acceptance criteria. Read the document for what it asks.</div>';
  return `<p class="faint small">Picked out by heading and wording. ${R.prose ? `${R.prose} line${R.prose > 1 ? 's' : ''} of explanation left out. ` : ''}The document is authoritative.</p>
    ${R.reqs.map(r => { const ts = r.id ? b.tasks.filter(t => reqIds(taskText(t)).has(r.id)) : []; const is = r.id ? b.issues.filter(i => reqIds(i.title + '\n' + (i.body || '')).has(r.id)) : [];
      return `<section class="reqs"><h3 class="rech">${r.id ? `<span class="id">${r.id}</span> ` : ''}${esc(r.title)}</h3>
        ${r.items.length ? `<ul>${r.items.map(i => `<li>${i.must ? '<span class="tag">Mandatory</span> ' : ''}${md(i.text).replace(/^<p>|<\/p>$/g, '')}</li>`).join('')}</ul>` : ''}
        ${r.id ? `<div class="reqlinks">${ts.length || is.length ? 'Named in ' + ts.map(t => itemBtn(t.id, `${t.id} ${STAGE_LABEL[t.stage]}`, t.title)).join(' ') + ' ' + is.map(i => itemBtn(i.id, i.id, i.title)).join(' ') : '<span class="gap">No task names this requirement</span>'}</div>` : ''}</section>`; }).join('')}`;
}
function dirLinksHtml(d, L) {
  const m = d.metrics; if (!L.systems.length && !L.tasks.length && !L.issues.length) return '<div class="empty small"><b>Nothing linked yet</b>Set a system\'s directive, or name this directive\'s id in a task.</div>';
  const sec = (t, n, h) => n ? `<h3 class="rech">${t} <span class="cnt">${n}</span></h3><div class="linkl">${h}</div>` : '';
  return sec('Systems', L.systems.length, L.systems.map(s => `<button type="button" class="lrow" data-r="gotoSys" data-id="${s.id}"><span class="id">${s.id}</span><span class="t">${esc(s.name)}</span>${stageBar(m.systems[s.id].counts)}<span class="num">${pct(m.systems[s.id].completion)}</span></button>`).join(''))
    + sec('Tasks', L.tasks.length, L.tasks.map(t => `<button type="button" class="lrow" data-act="editItem" data-id="${t.id}"><span class="id">${t.id}</span><span class="t">${esc(t.title)}</span>${(d.commitsByTask[t.id] || []).length ? `<span class="faint small">${d.commitsByTask[t.id].length} commit${d.commitsByTask[t.id].length > 1 ? 's' : ''}</span>` : ''}${stageTag(t.stage)}</button>`).join(''))
    + sec('Bugs and debt', L.issues.length, L.issues.map(i => `<button type="button" class="lrow" data-act="editItem" data-id="${i.id}"><span class="id">${i.id}</span><span class="t">${esc(i.title)}</span><span class="tag">${esc(i.kind === 'debt' ? 'Debt' : 'Bug')}, ${esc(i.status)}</span></button>`).join(''));
}
function dirVersions(pid, x) {
  const k = pid + ':' + x.id + ':' + x.updated; const v = RD.ver[k];
  if (!v) { RD.ver[k] = { load: true }; api('GET', `/api/projects/${pid}/directives/${x.id}/versions`).then(r => { RD.ver[k] = r; recRender(); }).catch(e => { RD.ver[k] = { error: e.message }; recRender(); }); }
  if (!v || v.load) return '<div class="muted small">Loading versions</div>';
  if (v.error) return `<div class="empty small"><b>Couldn't load versions</b>${esc(v.error)}</div>`;
  const rows = [...v.edits.map(r => ({ id: r.id, at: r.at, label: `Wording before the edit by ${r.by}` })), ...v.copies.map(c => ({ id: c.id, at: c.at, label: `Imported document ${c.name}${c.current ? ' (this directive)' : ''}`, file: true }))].sort((a, b) => b.at - a.at);
  if (!rows.length) return '<div class="empty small"><b>No earlier versions</b>Edits made from now on keep the wording they replace.</div>';
  const c = RD.cmp && RD.cmp.key === k ? RD.cmp : null;
  return `<p class="faint small">Edits are compared with the current text. Imported documents are the complete files, compared with the import before them.</p><div class="linkl">${rows.map(r => `<button type="button" class="lrow ${c && c.id === r.id ? 'on' : ''}" data-r="dirCmp" data-id="${esc(r.id)}" data-key="${esc(k)}" data-dir="${x.id}"><span class="mono small">${fmtDate(r.at)}</span><span class="t">${esc(r.label)}</span></button>`).join('')}</div>${c ? `<h3 class="rech">${esc(c.title)}</h3>${c.html}` : ''}`;
}
async function dirCompare(id, key, did) {
  const pid = S.route.id; const v = RD.ver[key]; const x = S.proj[pid].board.directives.find(y => y.id === did); let title, html;
  const file = i => api('GET', `/api/projects/${pid}/directives/${did}/versions?file=${encodeURIComponent(i.slice(5))}`).then(r => r.text.replace(/\r/g, ''));
  if (id.startsWith('rev:')) { const r = v.edits.find(e => e.id === id); title = 'Changes from this wording to the current text'; html = (r.title !== x.title ? `<p class="small">Title was “${esc(r.title)}”.</p>` : '') + diffHtml(lineDiff(r.body, x.body)); }
  else { const i = v.copies.findIndex(c => c.id === id); const now = await file(id); if (i > 0) { title = `Changes from the import of ${fmtDate(v.copies[i - 1].at)}`; html = diffHtml(lineDiff(await file(v.copies[i - 1].id), now)); } else { title = 'Complete imported document'; html = `<div class="ma dirbody">${md(now)}</div>`; } }
  RD.cmp = { key, id, title, html }; recRender();
}
function dirCoverageHtml(b, c) {
  const over = dirOverlaps(b);
  const sec = (t, sub, list, row, ok) => `<section class="panel covs"><h3 class="rech">${t} <span class="cnt">${list.length}</span></h3><p class="faint small">${sub}</p>${list.length ? `<div class="linkl">${list.slice(0, 100).map(row).join('')}${list.length > 100 ? `<div class="faint small">and ${list.length - 100} more</div>` : ''}</div>` : `<div class="faint small">${ok}</div>`}</section>`;
  return `<div class="covg">${sec('Requirements no task names', `${c.reqs.length} requirement ids found in active and paused directives. A task counts when its title, description or notes contain the id.`, c.missing, r => `<button type="button" class="lrow" data-r="dirSel" data-id="${r.dir.id}" data-tab="req"><span class="id">${r.id}</span><span class="t">${esc(r.title)}</span><span class="faint small">${r.dir.id}</span></button>`, c.reqs.length ? 'Every requirement id is named by a task.' : 'No requirement ids found.')}
    ${sec('Directives without linked work', 'No system serves them and no task names them.', c.bare, x => `<button type="button" class="lrow" data-r="dirSel" data-id="${x.id}"><span class="id">${x.id}</span><span class="t">${esc(x.title)}</span></button>`, 'Every directive has linked work.')}
    ${sec('Tasks without a directive', 'Their system serves no directive, and the task names no directive or requirement.', c.loose, t => `<button type="button" class="lrow" data-act="editItem" data-id="${t.id}"><span class="id">${t.id}</span><span class="t">${esc(t.title)}</span>${stageTag(t.stage)}</button>`, 'Every task traces to a directive.')}
    ${sec('Possible overlaps', 'Active master directives with nearly the same title. Candidates to check, not confirmed conflicts.', over, ([x, y]) => `<button type="button" class="lrow" data-r="dirSel" data-id="${x.id}"><span class="id">${x.id}</span><span class="t">${esc(x.title)}</span><span class="faint small">and ${y.id}</span></button>`, 'None found.')}</div>`;
}

// ================= SYSTEMS (SYS-01, SYS-02) =================
const SG = { view: {}, mode: ['dep', 'flow'].includes(localStorage.db_sgMode) ? localStorage.db_sgMode : 'dep', layout: ['lr', 'tb', 'dir'].includes(localStorage.db_sgLayout) ? localStorage.db_sgLayout : 'lr', sel: {}, full: false, crit: false, q: '', show: 'all', sort: 'id', dir: 1, open: new Set() };
const NW = 216, NH = 72;
// Two lines at most, broken at words; the full name is always in the tooltip and the detail panel.
function sgLines(name, max = 25) {
  const out = ['']; for (const w of String(name).split(/\s+/)) { const c = out[out.length - 1]; if (!c) out[out.length - 1] = w; else if ((c + ' ' + w).length <= max) out[out.length - 1] = c + ' ' + w; else out.push(w); }
  const l = out.slice(0, 2).map(s => s.length > max ? s.slice(0, max - 1) + '…' : s); if (out.length > 2) l[1] = l[1].slice(0, max - 1).replace(/…$/, '') + '…'; return l;
}
function sgReach(start, next) { const seen = new Map(); let front = next(start), depth = 1; while (front.length) { const nx = []; for (const id of front) if (id !== start && !seen.has(id)) { seen.set(id, depth); nx.push(...next(id)); } front = nx; depth++; } return seen; }
function sgModel(b, m) {
  const sys = b.systems, by = Object.fromEntries(sys.map(s => [s.id, s])); const deps = id => (by[id].dependsOn || []).filter(x => by[x]);
  const users = {}; for (const s of sys) for (const x of deps(s.id)) (users[x] ||= []).push(s.id); const used = id => users[id] || [];
  const cyc = new Set(sys.filter(s => { let hit = false; const seen = new Set(); const st = deps(s.id).slice(); while (st.length && !hit) { const n = st.pop(); if (n === s.id) hit = true; else if (!seen.has(n)) { seen.add(n); st.push(...deps(n)); } } return hit; }).map(s => s.id));
  const layer = {}; const L = (id, path) => { if (layer[id] != null) return layer[id]; const ds = deps(id).filter(x => !path.has(x)); const p2 = new Set(path).add(id); const v = ds.length ? Math.max(...ds.map(x => L(x, p2))) + 1 : 0; if (!path.size || !cyc.has(id)) layer[id] = v; return v; };
  for (const s of sys) L(s.id, new Set());
  // longest chain of remaining hours through dependencies; systems in a cycle have no order, so they are left out
  const dist = {}, prev = {}; const D = id => { if (dist[id] != null) return dist[id]; let best = 0, p = null; for (const x of deps(id)) if (!cyc.has(x)) { const v = D(x); if (v > best) { best = v; p = x; } } prev[id] = p; return dist[id] = best + (m.systems[id].remaining || 0); };
  let end = null; for (const s of sys) if (!cyc.has(s.id)) { D(s.id); if (end == null || dist[s.id] > dist[end]) end = s.id; }
  const crit = []; for (let c = end; c; c = prev[c]) crit.unshift(c);
  const noEst = sys.filter(s => { const ts = b.tasks.filter(t => t.systemId === s.id); return !ts.length || ts.every(t => !t.estimate); }).map(s => s.id);
  return { by, deps, used, cyc, layer, crit: crit.length > 1 && dist[end] > 0 ? crit : [], critH: end ? dist[end] : 0, noEst };
}
function sgLayout(b, M) {
  const pos = {}, heads = []; const sys = b.systems;
  if (SG.layout === 'dir') {
    const g = new Map(); for (const s of sys) { const k = s.directiveId && b.directives.some(x => x.id === s.directiveId) ? s.directiveId : ''; if (!g.has(k)) g.set(k, []); g.get(k).push(s.id); }
    let i = 0; for (const [k, ids] of [...g].sort((a, z) => (a[0] === '') - (z[0] === ''))) { const x = 20 + i++ * (NW + 90); heads.push({ x, y: 8, t: k ? `${k} ${b.directives.find(y => y.id === k).title}` : 'No directive' }); ids.sort((a, z) => M.layer[a] - M.layer[z]).forEach((id, j) => pos[id] = { x, y: 34 + j * (NH + 26) }); }
  } else {
    const cols = []; for (const s of sys) (cols[M.layer[s.id]] ||= []).push(s.id); const C = cols.filter(Boolean);
    // order each layer by the average position of its neighbours, to cut down on crossing arrows
    const at = {}; C.forEach(c => c.forEach((id, i) => at[id] = i)); const mean = (id, near) => { const n = near(id).filter(x => at[x] != null); return n.length ? n.reduce((a, x) => a + at[x], 0) / n.length : at[id]; };
    for (let r = 0; r < 3; r++) { for (const c of C) { const k = new Map(c.map(id => [id, mean(id, M.deps)])); c.sort((a, z) => k.get(a) - k.get(z)).forEach((id, i) => at[id] = i); } for (const c of C.slice().reverse()) { const k = new Map(c.map(id => [id, mean(id, M.used)])); c.sort((a, z) => k.get(a) - k.get(z)).forEach((id, i) => at[id] = i); } }
    const big = Math.max(...C.map(c => c.length)); const lr = SG.layout === 'lr';
    C.forEach((c, i) => { const n = SG.mode === 'dep' ? C.length - 1 - i : i; c.forEach((id, j) => { const off = (big - c.length) / 2; pos[id] = lr ? { x: 20 + n * (NW + 90), y: 20 + (j + off) * (NH + 26) } : { x: 20 + (j + off) * (NW + 30), y: 20 + n * (NH + 70) }; }); });
  }
  const xs = Object.values(pos); return { pos, heads, w: Math.max(...xs.map(p => p.x)) + NW + 20, h: Math.max(...xs.map(p => p.y)) + NH + 20 };
}
function sgEdge(a, z) {
  if (SG.layout === 'tb' && Math.abs(a.y - z.y) > NH) { const dn = z.y > a.y; const x1 = a.x + NW / 2, y1 = a.y + (dn ? NH : 0), x2 = z.x + NW / 2, y2 = z.y + (dn ? 0 : NH), my = (y1 + y2) / 2; return `M${x1},${y1} C${x1},${my} ${x2},${my} ${x2},${y2}`; }
  if (Math.abs(a.x - z.x) < NW) { const x = Math.max(a.x, z.x) + NW; return `M${a.x + NW},${a.y + NH / 2} C${x + 46},${a.y + NH / 2} ${x + 46},${z.y + NH / 2} ${z.x + NW},${z.y + NH / 2}`; }
  const rt = z.x > a.x; const x1 = a.x + (rt ? NW : 0), x2 = z.x + (rt ? 0 : NW), y1 = a.y + NH / 2, y2 = z.y + NH / 2, mx = (x1 + x2) / 2; return `M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}`;
}
function sgSvg(b, m, M, pid) {
  const G = sgLayout(b, M); SG.size = { w: G.w, h: G.h }; SG.pos = G.pos; const sel = M.by[SG.sel[pid]] ? SG.sel[pid] : null; const up = sel ? sgReach(sel, M.deps) : null, dn = sel ? sgReach(sel, M.used) : null;
  const crit = SG.crit ? new Set(M.crit) : null; const inSel = id => !sel || id === sel || up.has(id) || dn.has(id);
  const critEdge = (s, x) => crit && crit.has(s) && crit.has(x) && M.crit.indexOf(s) === M.crit.indexOf(x) + 1;
  let edges = '', nodes = '';
  for (const s of b.systems) for (const x of M.deps(s.id)) {
    const blk = m.systems[s.id].blockedBy.includes(x); const ce = critEdge(s.id, x);
    const isUp = sel && (s.id === sel || up.has(s.id)) && up.has(x), isDn = sel && (x === sel || dn.has(x)) && dn.has(s.id);
    const kind = blk ? 'blk' : ce ? 'crit' : isUp ? 'up' : isDn ? 'dn' : ''; const [f, t] = SG.mode === 'dep' ? [s.id, x] : [x, s.id];
    edges += `<path class="gedge ${kind} ${(sel && !isUp && !isDn) || (crit && !sel && !ce) ? 'dim' : ''}" d="${sgEdge(G.pos[f], G.pos[t])}" marker-end="url(#ar-${kind || 'n'})"><title>${esc(M.by[s.id].name)} depends on ${esc(M.by[x].name)}${blk ? ' (blocked: none of its tasks is implemented yet)' : ''}</title></path>`;
  }
  for (const s of b.systems) {
    const p = G.pos[s.id], x = m.systems[s.id], c = x.completion, blk = x.blockedBy.length; const ln = sgLines(s.name);
    const rel = !sel ? '' : s.id === sel ? 'Selected' : up.has(s.id) ? (up.get(s.id) === 1 ? 'Needed directly' : 'Needed indirectly') : dn.has(s.id) ? (dn.get(s.id) === 1 ? 'Depends on it' : 'Depends indirectly') : '';
    const cls = [s.id === sel ? 'sel' : sel && up.has(s.id) ? 'up' : sel && dn.has(s.id) ? 'dn' : '', blk ? 'blk' : '', !inSel(s.id) || (crit && !sel && !crit.has(s.id)) ? 'dim' : '', crit && crit.has(s.id) ? 'crit' : ''].join(' ');
    const foot = rel || (blk ? 'Blocked' : M.cyc.has(s.id) ? 'In a cycle' : `${x.taskCount} task${x.taskCount === 1 ? '' : 's'}${x.openBugs ? `, ${x.openBugs} bug${x.openBugs > 1 ? 's' : ''}` : ''}`);
    nodes += `<g class="gnode ${cls}" data-r="sysSel" data-id="${s.id}" tabindex="0" role="button" aria-pressed="${s.id === sel}" aria-label="${esc(`${s.id} ${s.name}, ${pct(c)}${blk ? ', blocked' : ''}${rel ? ', ' + rel : ''}`)}" transform="translate(${p.x},${p.y})"><title>${esc(s.name)}${s.description ? '\n' + esc(s.description) : ''}</title>
      <rect class="bg" width="${NW}" height="${NH}" rx="2"/>${ln.map((l, i) => `<text class="gn" x="12" y="${ln.length > 1 ? 19 + i * 15 : 26}">${esc(l)}</text>`).join('')}<text class="gp" x="${NW - 10}" y="19" text-anchor="end">${pct(c)}</text>
      <rect class="gt" x="12" y="43" width="${NW - 24}" height="4"/><rect x="12" y="43" width="${(NW - 24) * c}" height="4" style="fill:${c >= .999 ? 'var(--stage-validated)' : c >= .6 ? 'var(--stage-implemented)' : 'var(--stage-in_progress)'}"/><text class="gf" x="12" y="62">${s.id} · ${foot}</text></g>`;
  }
  const mk = (id, c) => `<marker id="ar-${id}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="9" markerHeight="9" markerUnits="userSpaceOnUse" orient="auto"><path d="M0,0 L10,5 L0,10 z" style="fill:${c}"/></marker>`;
  const v = SG.view[pid] || { x: 0, y: 0, k: 1 };
  return `<svg id="sgraph" data-pid="${esc(pid)}" class="sgraph" role="group" aria-label="System dependency graph"><defs>${mk('n', 'var(--text-tertiary)')}${mk('blk', 'var(--status-blocked)')}${mk('up', 'var(--status-info)')}${mk('dn', 'var(--status-verified)')}${mk('crit', 'var(--text-primary)')}</defs>
    <g id="sgroot" transform="translate(${v.x},${v.y}) scale(${v.k})">${G.heads.map(h => `<text class="gh2" x="${h.x}" y="${h.y + 12}">${esc(clipTxt(h.t, 30))}<title>${esc(h.t)}</title></text>`).join('')}${edges}${nodes}</g></svg>`;
}
const sgApply = () => { const s = $('#sgraph'), g = $('#sgroot'); if (!s || !g) return; const v = SG.view[s.dataset.pid]; g.setAttribute('transform', `translate(${v.x},${v.y}) scale(${v.k})`); const z = $('#sgzoom'); if (z) z.textContent = Math.round(v.k * 100) + '%'; };
function sgFit(min = .2) { const s = $('#sgraph'); if (!s || !s.clientWidth) return; const { w, h } = SG.size; const k = Math.max(min, Math.min(1.25, s.clientWidth / w, s.clientHeight / h)); SG.view[s.dataset.pid] = { k, x: Math.max(0, (s.clientWidth - w * k) / 2), y: Math.max(0, (s.clientHeight - h * k) / 2) }; sgApply(); }
function sgZoom(f, cx, cy) { const s = $('#sgraph'); if (!s) return; const v = SG.view[s.dataset.pid]; const k = Math.max(.2, Math.min(3, v.k * f)); if (cx == null) { cx = s.clientWidth / 2; cy = s.clientHeight / 2; } v.x = cx - (cx - v.x) * k / v.k; v.y = cy - (cy - v.y) * k / v.k; v.k = k; sgApply(); }
// Opening the details narrows the graph: move a newly selected system back into view, once.
function sgReveal() {
  const s = $('#sgraph'); if (!s || !s.clientWidth) return; const pid = s.dataset.pid, id = SG.sel[pid] || null; if (SG.seen === pid + id) return; SG.seen = pid + id;
  const p = id && SG.pos[id]; if (!p) return; const v = SG.view[pid], m = 16; const shift = (at, len, max) => at < m ? m - at : at + len > max - m ? Math.max(m - at, max - m - at - len) : 0;
  v.x += shift(p.x * v.k + v.x, NW * v.k, s.clientWidth); v.y += shift(p.y * v.k + v.y, NH * v.k, s.clientHeight); sgApply();
}
// Wire the graph after each redraw: drag to pan, Ctrl+wheel to zoom (plain wheel too in full screen).
function sgAttach() {
  const s = $('#sgraph'); if (s.dataset.on) return; s.dataset.on = 1; if (!SG.view[s.dataset.pid]) sgFit(.6); else sgApply(); sgReveal();
  s.addEventListener('wheel', e => { if (!e.ctrlKey && !SG.full) return; e.preventDefault(); const r = s.getBoundingClientRect(); sgZoom(e.deltaY < 0 ? 1.15 : 1 / 1.15, e.clientX - r.left, e.clientY - r.top); }, { passive: false });
  s.addEventListener('pointerdown', e => {
    if (e.button) return; const v = SG.view[s.dataset.pid], x0 = e.clientX, y0 = e.clientY, ox = v.x, oy = v.y; let moved = false;
    const mv = ev => { if (!moved && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 5) return; if (!moved) { moved = true; s.classList.add('dragging'); } v.x = ox + ev.clientX - x0; v.y = oy + ev.clientY - y0; sgApply(); };
    const up = () => { document.removeEventListener('pointermove', mv); document.removeEventListener('pointerup', up); document.removeEventListener('pointercancel', up); s.classList.remove('dragging'); if (moved) { SG.dragged = true; setTimeout(() => SG.dragged = false, 0); } };
    document.addEventListener('pointermove', mv); document.addEventListener('pointerup', up); document.addEventListener('pointercancel', up);
  });
}
function sysDetail(d, meta, M, id) {
  const b = d.board, m = d.metrics, s = M.by[id], x = m.systems[id]; const dir = b.directives.find(y => y.id === s.directiveId); const ts = b.tasks.filter(t => t.systemId === id), is = b.issues.filter(i => i.systemId === id && i.status === 'open');
  const ags = d.agents.filter(a => ts.some(t => t.assignee === a.sessionId)); const sb = (y, extra = '') => `<button type="button" class="lrow" data-r="sysSel" data-id="${y}"><span class="id">${y}</span><span class="t">${esc(M.by[y].name)}</span>${extra}</button>`;
  const up = [...sgReach(id, M.deps)], dn = [...sgReach(id, M.used)]; const sec = (t, n, h) => n ? `<h3 class="rech">${t} <span class="cnt">${n}</span></h3><div class="linkl">${h}</div>` : '';
  return `<aside class="sysd" data-keep="sys:${id}" aria-label="System details"><div class="dirtop"><h2 class="dirt"><span class="id">${id}</span> ${esc(s.name)}</h2><span class="grow"></span><button class="btn sm" data-act="editItem" data-id="${id}">${ic('pencil', 13)}Edit</button><button class="iconbtn" data-r="sysSel" data-id="" title="Close details">${ic('x', 14)}</button></div>
    ${s.description ? `<p class="sysdesc">${esc(s.description)}</p>` : '<p class="faint small">No description.</p>'}<div class="dirmeta"><span><b>${pct(x.completion)}</b> complete</span><span><b>${hrs(x.remaining)}</b> left</span></div>${stageBar(x.counts)}
    ${dir ? `<h3 class="rech">Directive</h3><div class="linkl"><button type="button" class="lrow" data-r="gotoDir" data-id="${dir.id}"><span class="id">${dir.id}</span><span class="t">${esc(dir.title)}</span></button></div>` : ''}
    ${x.blockedBy.length ? `<div class="blkbox"><b>${ic('lock', 13)}Blocked by ${x.blockedBy.length} prerequisite${x.blockedBy.length > 1 ? 's' : ''}</b>${x.blockedBy.map(y => { const bt = b.tasks.filter(t => t.systemId === y); const root = m.systems[y].blockedBy; return `<div>${sb(y)}<p class="small">None of its ${bt.length} task${bt.length > 1 ? 's' : ''} is implemented yet${root.length ? `; it is itself blocked by ${root.map(r => esc(M.by[r].name)).join(', ')}` : ''}. ${bt.slice(0, 4).map(t => itemBtn(t.id, `${t.id} ${STAGE_LABEL[t.stage]}`, t.title)).join(' ')}</p></div>`; }).join('')}</div>` : ''}
    ${M.cyc.has(id) ? '<div class="note">This system is part of a dependency cycle, so no order can be worked out for it.</div>' : ''}
    ${sec('Needs', up.length, up.map(([y, n]) => sb(y, `<span class="faint small">${n === 1 ? 'direct' : 'indirect'}</span>`)).join(''))}${sec('Needed by', dn.length, dn.map(([y, n]) => sb(y, `<span class="faint small">${n === 1 ? 'direct' : 'indirect'}</span>`)).join(''))}
    ${sec('Tasks', ts.length, ts.map(t => `<button type="button" class="lrow" data-act="editItem" data-id="${t.id}"><span class="id">${t.id}</span><span class="t">${esc(t.title)}</span>${stageTag(t.stage)}</button>`).join(''))}${sec('Open bugs and debt', is.length, is.map(i => `<button type="button" class="lrow" data-act="editItem" data-id="${i.id}"><span class="id">${i.id}</span><span class="t">${esc(i.title)}</span><span class="tag">${i.kind === 'debt' ? 'Debt' : 'Bug'}, ${esc(i.severity)}</span></button>`).join(''))}
    ${sec('Agents', ags.length, ags.map(a => `<a class="lrow" href="#/chat/${a.sessionId}"><span class="t">${esc(a.name)}</span><span class="state" style="--c:${stateOf(a)[1]}">${stateOf(a)[0]}</span></a>`).join(''))}</aside>`;
}
function pSystems(d, meta) {
  const b = d.board, m = d.metrics; if (!b.systems.length) return emptyBoard(meta);
  const M = sgModel(b, m); const sel = M.by[SG.sel[meta.id]] ? SG.sel[meta.id] : null; const seg = (key, cur, list, label) => `<div class="seg" role="group" aria-label="${label}">${list.map(([k, l]) => `<button class="btn sm ${cur === k ? 'on' : ''}" data-r="${key}" data-v="${k}" aria-pressed="${cur === k}">${l}</button>`).join('')}</div>`;
  const legend2 = `<span><i style="background:var(--status-blocked)"></i>Blocked</span>${sel ? '<span><i style="background:var(--status-info)"></i>Needed by the selected system</span><span><i style="background:var(--status-verified)"></i>Depends on it</span>' : ''}${SG.crit && M.crit.length ? '<span><i style="background:var(--text-primary)"></i>Critical path</span>' : ''}`;
  const graph = `<div class="sgwrap ${SG.full ? 'full' : ''}"><div class="sgbar">${seg('sgMode', SG.mode, [['dep', 'Dependencies'], ['flow', 'Execution order']], 'Arrow direction')}${recSel('sgLayout', SG.layout, 'Graph layout', [['lr', 'Left to right'], ['tb', 'Top to bottom'], ['dir', 'By directive']])}
      ${M.crit.length ? `<label class="chk"><input type="checkbox" data-rf="sgCrit" ${SG.crit ? 'checked' : ''}> Critical path (estimated)</label>` : ''}<span class="grow"></span>
      <button class="iconbtn" data-r="sgOut" title="Zoom out">${ic('zoom-out', 15)}</button><span class="num small" id="sgzoom" aria-live="polite">100%</span><button class="iconbtn" data-r="sgIn" title="Zoom in">${ic('zoom-in', 15)}</button><button class="btn sm" data-r="sgFit" title="Show the whole graph">Fit</button><button class="btn sm" data-r="sgFull" title="${SG.full ? 'Leave full screen (Esc)' : 'Full screen'}">${ic(SG.full ? 'minimize-2' : 'maximize-2', 13)}${SG.full ? 'Close' : 'Full screen'}</button></div>
    <div class="sgmain ${sel ? 'has' : ''}">${sgSvg(b, m, M, meta.id)}${sel ? sysDetail(d, meta, M, sel) : ''}</div>
    <div class="legend sglegend"><span class="muted">${SG.mode === 'dep' ? 'Arrows point from a system to what it needs.' : 'Arrows point from a prerequisite to what can follow it.'} Drag to move, ${SG.full ? 'scroll' : 'Ctrl+scroll'} to zoom.</span>${legend2}</div>
    ${SG.crit && M.crit.length ? `<div class="note">Estimated critical path: ${M.crit.map(i => esc(M.by[i].name)).join(' → ')}, ${hrs(M.critH)} of remaining work. It adds up task estimates (2 h when nobody set one) as if each system were finished before the next starts.${M.noEst.length ? ` ${M.noEst.length} system${M.noEst.length > 1 ? 's have' : ' has'} no estimated tasks and count${M.noEst.length > 1 ? '' : 's'} as 0 h.` : ''}${M.cyc.size ? ` ${M.cyc.size} systems in a dependency cycle are left out.` : ''}</div>` : M.cyc.size ? `<div class="note">Dependency cycle: ${[...M.cyc].map(i => esc(M.by[i].name)).join(', ')} depend on each other.</div>` : ''}</div>`;
  return `<div class="recbar ${recFOpen ? 'fopen' : ''}"><span class="muted">Select a system to see what it needs and what depends on it.</span><span class="grow"></span><button class="btn pri" data-act="newItem" data-kind="system">${ic('plus', 14)}System</button></div>${graph}${sysTable(d, meta, M)}`;
}
function sysTable(d, meta, M) {
  const b = d.board, m = d.metrics; const q = SG.q.trim().toLowerCase(); const dirOf = s => b.directives.find(y => y.id === s.directiveId); const num = id => Number(id.slice(1));
  const key = { id: s => num(s.id), name: s => s.name.toLowerCase(), dir: s => (dirOf(s) || {}).title || '\uffff', done: s => m.systems[s.id].completion, left: s => m.systems[s.id].remaining, bugs: s => m.systems[s.id].openBugs * 1000 + m.systems[s.id].openDebt }[SG.sort];
  const list = b.systems.filter(s => (!q || [s.id, s.name, s.description, (dirOf(s) || {}).title].some(v => String(v || '').toLowerCase().includes(q))) && (SG.show === 'all' || (SG.show === 'blocked' ? m.systems[s.id].blockedBy.length : SG.show === 'open' ? m.systems[s.id].completion < .999 : m.systems[s.id].openBugs + m.systems[s.id].openDebt)))
    .sort((a, z) => { const x = key(a), y = key(z); return (x < y ? -1 : x > y ? 1 : num(a.id) - num(z.id)) * SG.dir; });
  const th = (k, l, c = '') => `<th class="${c}" aria-sort="${SG.sort === k ? (SG.dir > 0 ? 'ascending' : 'descending') : 'none'}"><button type="button" class="thb" data-r="sysSort" data-v="${k}">${l}${SG.sort === k ? ic(SG.dir > 0 ? 'chevron-down' : 'chevron-right', 11) : ''}</button></th>`;
  return `<h2>All systems <span class="cnt">${list.length === b.systems.length ? list.length : `${list.length} of ${b.systems.length}`}</span></h2><div class="recbar ${recFOpen ? 'fopen' : ''}">${recSearch('sq', SG.q, 'Search systems')}${recSel('sshow', SG.show, 'Show', [['all', 'All systems'], ['blocked', 'Blocked'], ['open', 'Unfinished'], ['bugs', 'With open bugs or debt']])}</div>
  <div class="panel rectab"><table class="t systab"><thead><tr>${th('id', 'Id')}${th('name', 'System')}${th('dir', 'Directive')}${th('done', 'Progress', 'n')}${th('left', 'Left', 'n')}<th>Depends on</th>${th('bugs', 'Bugs / debt', 'n')}<th>Agents</th></tr></thead><tbody>
  ${list.map(s => { const x = m.systems[s.id], dir = dirOf(s), open = SG.open.has(s.id), long = (s.description || '').length > 110; const ags = d.agents.filter(a => b.tasks.some(t => t.systemId === s.id && t.assignee === a.sessionId));
    return `<tr class="${SG.sel[meta.id] === s.id ? 'on' : ''}"><td><span class="id">${s.id}</span></td><td class="wide"><button type="button" class="lnkb" data-r="sysSel" data-id="${s.id}" title="Show in the graph"><b>${esc(s.name)}</b></button>${x.blockedBy.length ? ' <span class="tag c" style="--c:var(--status-blocked-text)">Blocked</span>' : ''}${s.description ? `<div class="faint small sysdsc ${open ? 'open' : ''}">${esc(s.description)}</div>${long ? `<button type="button" class="lnkb small" data-r="sysOpen" data-id="${s.id}" aria-expanded="${open}">${open ? 'Show less' : 'Show all'}</button>` : ''}` : ''}</td>
      <td class="small">${dir ? `<button type="button" class="lnkb" data-r="gotoDir" data-id="${dir.id}">${esc(dir.title)}</button>` : '—'}</td><td class="n"><div class="num">${pct(x.completion)}</div>${stageBar(x.counts)}<div class="small faint">${x.taskCount} task${x.taskCount === 1 ? '' : 's'}</div></td><td class="n num">${hrs(x.remaining)}</td>
      <td class="small">${M.deps(s.id).map(y => { const bl = x.blockedBy.includes(y); return `<button type="button" class="tag lnkb ${bl ? 'c' : ''}" ${bl ? 'style="--c:var(--status-blocked-text)"' : ''} data-r="sysSel" data-id="${y}" title="${bl ? 'Blocking: none of its tasks is implemented yet' : 'Show this system'}">${bl ? ic('lock', 11) : ''}${esc(M.by[y].name)}</button>`; }).join(' ') || '—'}</td>
      <td class="n num">${x.openBugs} / ${x.openDebt}</td><td class="small">${ags.map(a => `<a href="#/chat/${a.sessionId}">${esc(a.name)}</a>`).join(', ') || '—'}</td></tr>`; }).join('')}</tbody></table>${list.length ? '' : '<div class="empty small"><b>No systems match</b>Change the search or the filter.</div>'}</div>`;
}

// ================= COMMITS (COM-01) =================
const RC = { log: {}, det: {}, patch: {}, open: new Set(), tasks: new Set(), view: 'all', q: '', task: '', agent: '', branch: '', type: '', from: '', to: '' };
const CTYPE = { merge: ['Merge', 'var(--status-verified)', 'git-merge'], impl: ['Task work', 'var(--status-info)', 'git-commit-horizontal'], other: ['Other', 'var(--status-idle)', 'git-commit-horizontal'] };
function commitLoad(pid) {
  const c = RC.log[pid]; if (c && (c.load || Date.now() - c.at < 30000)) return c;
  const n = RC.log[pid] = { ...(c || {}), load: true, at: Date.now() };
  api('GET', `/api/projects/${pid}/commits`).then(r => { RC.log[pid] = { ...r, at: Date.now() }; if (S.route.tab === 'commits' || S.route.tab === 'activity') render(!c); }).catch(e => { RC.log[pid] = { ...(c || {}), at: Date.now(), error: e.message }; render(!c); });
  return n;
}
// Tasks a commit belongs to: ids in its subject, or its hash recorded on the task.
function commitTasks(b, commits) {
  const has = new Set(b.tasks.map(t => t.id)); const map = new Map(commits.map(c => [c.hash, new Set(c.tasks.filter(t => has.has(t)))]));
  for (const t of b.tasks) for (const h of t.commits || []) { const c = h.length >= 7 && commits.find(x => x.hash.startsWith(h)); if (c) map.get(c.hash).add(t.id); }
  return map;
}
function pCommits(d, meta) {
  const L = commitLoad(meta.id); if (!L.commits) return L.error ? `<div class="empty"><b>${/not a git repository|No repository folder/.test(L.error) ? 'No commit history' : 'Couldn\'t read the commits'}</b>${esc(L.error)}</div>` : '<div class="muted">Loading commits</div>';
  const b = d.board, tt = Object.fromEntries(b.tasks.map(t => [t.id, t])); const links = commitTasks(b, L.commits); const typeOf = c => c.merge ? 'merge' : links.get(c.hash).size ? 'impl' : 'other';
  const q = RC.q.trim().toLowerCase(), from = recDate(RC.from), to = recDate(RC.to); const at = c => Date.parse(c.at);
  const list = L.commits.filter(c => { const ts = [...links.get(c.hash)]; return (!q || [c.hash, c.subject, c.author, c.branch, ...ts].some(v => String(v || '').toLowerCase().includes(q))) && (!RC.task || ts.includes(RC.task)) && (!RC.agent || ts.some(t => tt[t].assignee === RC.agent)) && (!RC.branch || c.branch === RC.branch) && (!RC.type || typeOf(c) === RC.type) && (!from || at(c) >= from) && (!to || at(c) < to + 86400000); });
  const branches = [...new Set(L.commits.map(c => c.branch).filter(Boolean))].sort(); const linkedTasks = b.tasks.filter(t => [...links.values()].some(s => s.has(t.id))); const assignees = [...new Set(linkedTasks.map(t => t.assignee).filter(Boolean))];
  const uniq = L.commits.filter(c => !c.merge && !c.copyOf); const nLinked = uniq.filter(c => links.get(c.hash).size).length; const on = RC.q || RC.task || RC.agent || RC.branch || RC.type || RC.from || RC.to;
  const row = c => { const open = RC.open.has(c.hash); const [l, col, icn] = CTYPE[typeOf(c)]; const ts = [...links.get(c.hash)]; const bugs = c.issues.filter(i => b.issues.some(x => x.id === i));
    return `<div class="crow2 ${open ? 'open' : ''}"><div class="cr1"><button type="button" class="iconbtn" data-r="cOpen" data-id="${c.hash}" aria-expanded="${open}" title="${open ? 'Hide' : 'Show'} message and files">${ic(open ? 'chevron-down' : 'chevron-right', 14)}</button>
      <button type="button" class="hash" data-r="copy" data-v="${c.hash}" title="Copy ${c.hash}">${esc(c.short)}${ic('copy', 11)}</button><span class="cs"><button type="button" class="lnkb csub" data-r="cOpen" data-id="${c.hash}">${esc(c.subject)}</button>
      <span class="cmeta"><span class="tag c" style="--c:${col}">${ic(icn, 11)}${l}</span>${ts.map(t => itemBtn(t, t, tt[t].title)).join('')}${bugs.map(i => itemBtn(i, i, b.issues.find(x => x.id === i).title)).join('')}${c.branch ? `<span class="faint">${ic('git-branch', 11)}${esc(c.branch)}</span>` : ''}${c.copyOf ? `<span class="faint" title="Same author, time and subject: rebased or cherry-picked">copy of ${esc(c.copyOf)}</span>` : ''}</span></span>
      <span class="cw"><span>${esc(c.author)}</span><time datetime="${esc(c.at)}" title="${esc(new Date(c.at).toLocaleString())}">${ago(c.at)} ago</time></span></div>${open ? commitDetail(meta.id, c, b, tt, ts) : ''}</div>`; };
  let body;
  if (!list.length) body = `<div class="empty small"><b>No commits match</b>${on ? 'Change or clear the filters.' : `Nothing in the last ${L.days} days.`}</div>`;
  else if (RC.view === 'task') {
    const g = b.tasks.map(t => [t, list.filter(c => links.get(c.hash).has(t.id))]).filter(x => x[1].length).sort((x, y) => at(y[1][0]) - at(x[1][0])); const loose = list.filter(c => !links.get(c.hash).size && !c.merge).length;
    body = g.length ? g.map(([t, cs]) => { const open = RC.tasks.has(t.id); const real = cs.filter(c => !c.merge && !c.copyOf).length; return `<div class="panel ctask"><div class="cthd"><button type="button" class="iconbtn" data-r="ctOpen" data-id="${t.id}" aria-expanded="${open}" title="${open ? 'Collapse' : 'Expand'}">${ic(open ? 'chevron-down' : 'chevron-right', 14)}</button>${itemBtn(t.id, t.id, t.title)}<b class="t">${esc(t.title)}</b><span class="faint small">${real} commit${real === 1 ? '' : 's'}${cs.length > real ? `, ${cs.length - real} merge or copy` : ''}</span>${stageTag(t.stage)}</div>${open ? cs.map(row).join('') : ''}</div>`; }).join('') + `<p class="faint small">A commit that names several tasks is listed under each, but counted once above. ${loose} commit${loose === 1 ? ' is' : 's are'} not linked to a task.</p>`
      : `<div class="empty small"><b>No commits linked yet</b>A commit whose message names a task id, such as <span class="mono">T4: …</span>, links automatically. Agents can also record hashes on a task.</div>`;
  } else { const lim = REC.limit.com || 80; let day = ''; body = `<div class="panel clist">${list.slice(0, lim).map(c => { const k = recDay(at(c)); const h = k !== day ? `<div class="hsday">${k}</div>` : ''; day = k; return h + row(c); }).join('')}</div>${recMore('com', lim, list.length)}`; }
  return `<div class="recbar ${recFOpen ? 'fopen' : ''}"><div class="seg" role="group" aria-label="Commits view">${[['all', 'All commits'], ['task', 'By task']].map(([k, l]) => `<button class="btn sm ${RC.view === k ? 'on' : ''}" data-r="cView" data-v="${k}" aria-pressed="${RC.view === k}">${l}</button>`).join('')}</div>${recSearch('cq', RC.q, 'Search message, hash, author, branch')}
    ${recSel('ctask', RC.task, 'Task', [['', 'Any task'], ...linkedTasks.map(t => [t.id, clipTxt(`${t.id} ${t.title}`, 50)])])}${recSel('cagent', RC.agent, 'Agent assigned to the linked task', [['', 'Any task agent'], ...assignees.map(a => [a, agentNameOf(a)])])}${recSel('cbranch', RC.branch, 'Branch', [['', 'Any branch'], ...branches.map(x => [x, x])])}${recSel('ctype', RC.type, 'Kind of commit', [['', 'Any kind'], ...Object.entries(CTYPE).map(([k, v]) => [k, v[0]])])}
    <label class="recd">From<input type="date" data-rf="cfrom" value="${RC.from}"></label><label class="recd">To<input type="date" data-rf="cto" value="${RC.to}"></label>${on ? '<button class="btn sm ghost" data-r="cClear">Clear</button>' : ''}</div>
    <p class="faint small recnote">${on ? `${list.length} shown. ` : ''}${uniq.length} commit${uniq.length === 1 ? '' : 's'} in the last ${L.days} days across all branches, ${nLinked} linked to a task. Merges and rebased copies are listed but not counted.${L.truncated ? ` Only the newest ${L.max} are read.` : ''} The author is the git identity, which agents may share; the agent filter uses the linked task's assignee.</p>${body}`;
}
function commitDetail(pid, c, b, tt, ts) {
  const k = pid + c.hash, x = RC.det[k];
  if (!x) { RC.det[k] = { load: true }; api('GET', `/api/projects/${pid}/commits/${c.hash}`).then(r => { RC.det[k] = r; recRender(); }).catch(e => { RC.det[k] = { error: e.message }; recRender(); }); }
  if (!x || x.load) return '<div class="cdet muted small">Loading</div>'; if (x.error) return `<div class="cdet small">Couldn't load this commit: ${esc(x.error)}</div>`;
  const bugs = b.issues.filter(i => ts.includes(i.taskId) || new RegExp(`\\b${c.short}`).test(`${i.body || ''} ${i.notes || ''}`)); const ide = S.state.app?.ideMode; const add = x.files.reduce((a, f) => a + (f.added || 0), 0), rem = x.files.reduce((a, f) => a + (f.removed || 0), 0);
  return `<div class="cdet"><dl class="cdl"><dt>Commit</dt><dd class="mono"><button type="button" class="hash" data-r="copy" data-v="${x.hash}" title="Copy the full hash">${x.hash}${ic('copy', 11)}</button></dd><dt>Author</dt><dd>${esc(x.author)}, ${esc(new Date(x.at).toLocaleString())}</dd>${x.committer !== x.author || x.committed !== x.at ? `<dt>Committed</dt><dd>${esc(x.committer)}, ${esc(new Date(x.committed).toLocaleString())}</dd>` : ''}<dt>In branches</dt><dd>${x.branches.map(y => `<span class="tag">${esc(y)}</span>`).join(' ') || '—'}</dd>
    ${ts.length ? `<dt>Tasks</dt><dd>${ts.map(t => `${itemBtn(t, `${t} ${tt[t].title}`)} ${stageTag(tt[t].stage)}${tt[t].assignee ? ` <a href="#/chat/${tt[t].assignee}" title="Agent assigned to the task">${esc(agentNameOf(tt[t].assignee))}</a>` : ''}`).join('<br>')}</dd>` : ''}${bugs.length ? `<dt>Related bugs</dt><dd>${bugs.map(i => itemBtn(i.id, `${i.id} ${i.title}`)).join(' ')}</dd>` : ''}</dl>
    <pre class="cmsg">${esc(x.message)}</pre><h3 class="rech">Files <span class="cnt">${x.files.length}</span> <span class="add">+${add}</span> <span class="rem">-${rem}</span>${x.parents.length > 1 ? ' <span class="note2">compared with the branch it was merged into</span>' : ''}</h3>
    ${x.files.slice(0, 200).map(f => { const pk = c.hash + ':' + f.path, open = RC.open.has(pk), p = RC.patch[pk]; return `<div class="cfile"><button type="button" class="lrow" data-r="cPatch" data-h="${c.hash}" data-f="${esc(f.path)}" aria-expanded="${open}">${ic(open ? 'chevron-down' : 'chevron-right', 12)}<span class="t mono">${esc(f.path)}</span>${f.added == null ? '<span class="faint small">binary</span>' : `<span class="num small"><span class="add">+${f.added}</span> <span class="rem">-${f.removed}</span></span>`}</button>${ide && !/ => /.test(f.path) ? `<button type="button" class="iconbtn" data-r="cFile" data-f="${esc(f.path)}" title="Open the current file in the workspace">${ic('file-code', 13)}</button>` : ''}</div>${open ? (!p ? '<div class="muted small">Loading</div>' : p.error ? `<div class="small">${esc(p.error)}</div>` : (p.patch ? patchHtml(p.patch) : '<div class="faint small">No text changes to show.</div>') + (p.truncated ? '<div class="faint small">Diff cut at 200 KB.</div>' : '')) : ''}`; }).join('')}</div>`;
}

// ================= ACTIVITY (ACT-01) =================
const RA = { q: '', cat: '', by: '', sev: '', from: '', to: '', raw: false, open: new Set(), memo: null };
const ACAT = { milestone: ['Milestone', 'check', 'var(--status-success)'], decision: ['Your decision', 'user-cog', 'var(--accent-text)'], agent: ['Agent', 'bot', 'var(--status-working)'], lead: ['Lead', 'users', 'var(--status-info)'], task: ['Task', 'list-checks', 'var(--status-info)'], issue: ['Bug or debt', 'bug', 'var(--status-error-text)'], test: ['Tests', 'activity', 'var(--status-verified)'], board: ['Board', 'kanban', 'var(--status-idle)'] };
const ASEV = { error: ['Error', 'var(--status-error-text)'], warn: ['Warning', 'var(--status-attention)'] };
// One recorded event as a title, a category and the full record. The title only rephrases what was recorded.
function actEvent(b, e, i) {
  // old or hand-made records can lack text (an agent once logged an empty line) or carry a non-string; never let one break the page
  if (typeof e.text !== 'string') e = { ...e, text: e.text == null ? '' : String(e.text) };
  const k = e.kind, you = e.by === 'you'; const body = e.text.replace(new RegExp(`^${e.ref || '\u0000'}\\s+`), ''); const arrow = body.lastIndexOf(' → '); const name = arrow >= 0 ? body.slice(0, arrow) : body, val = arrow >= 0 ? body.slice(arrow + 3) : '';
  const o = { i, e, at: e.at, by: e.by, ref: e.ref, cat: 'board', sev: '', title: e.text, sub: '' };
  if (k === 'task.stage') {
    const h = ((b.tasks.find(t => t.id === e.ref) || {}).history || []); const n = h.findIndex(x => x.stage === val && Math.abs(x.at - e.at) < 1000); const prev = n > 0 ? h[n - 1].stage : null; const back = prev && STAGES.indexOf(val) < STAGES.indexOf(prev); const L = (STAGE_LABEL[val] || val).toLowerCase();
    o.sub = name; if (back) { o.title = `${e.ref} moved back from ${STAGE_LABEL[prev].toLowerCase()} to ${L}`; o.cat = you ? 'decision' : 'task'; o.sev = 'warn'; }
    else if (val === 'validated') { o.title = you ? `You validated ${e.ref}` : `${e.ref} marked validated`; o.cat = you ? 'decision' : 'milestone'; } else if (val === 'implemented' || val === 'tested') { o.title = `${e.ref} ${val}`; o.cat = 'milestone'; } else { o.title = val === 'in_progress' ? `Work started on ${e.ref}` : `${e.ref} moved to ${L}`; o.cat = 'task'; }
  } else if (k === 'task.assign') { o.cat = 'task'; o.title = val === 'unassigned' ? `${e.ref} unassigned` : `${e.ref} assigned to ${agentNameOf(val)}`; o.sub = name; }
  else if (k === 'task.created') { o.cat = 'task'; o.title = `New task ${e.ref}`; o.sub = body; }
  else if (k === 'issue.created') { const it = b.issues.find(x => x.id === e.ref); o.cat = 'issue'; o.title = `${it && it.kind === 'debt' ? 'Debt' : 'Bug'} ${e.ref} reported`; o.sub = body; if (it && it.kind !== 'debt' && /critical|high/.test(it.severity)) o.sev = 'warn'; }
  else if (k === 'issue.status') { o.cat = 'issue'; o.title = val === 'open' ? `${e.ref} reopened` : val === 'fixed' ? `${e.ref} fixed` : `${e.ref} closed without a fix`; o.sub = name; if (val === 'open') o.sev = 'warn'; }
  else if (/\.deleted$/.test(k)) { o.title = `${e.ref} deleted`; o.sub = body; o.sev = 'warn'; } else if (/\.created$/.test(k)) { o.title = `New ${k.split('.')[0]} ${e.ref}`; o.sub = body; }
  else if (k === 'tests') { o.cat = 'test'; if (/FAILED/.test(e.text)) o.sev = 'error'; } else if (k === 'agent.started') { o.cat = 'agent'; o.title = e.ref ? `Agent dispatched on ${e.ref}` : 'Agent started'; o.sub = e.text; }
  else if (/^agent/.test(k) || k === 'lead') { o.cat = k === 'lead' ? 'lead' : 'agent'; const t = e.text.replace(/\s+/g, ' ').trim(); if (k === 'agent.log' || t.length > 110) { const s = /^(.{20,110}?[.!?:;])\s/.exec(t); o.title = s ? s[1].replace(/[:;]$/, '') : clipTxt(t, 110); o.full = o.title.length < t.length; } o.report = k === 'agent.log'; }
  if (!o.title) o.title = 'Log entry with no text';
  return o;
}
function actList(d, meta) {
  const L = commitLoad(meta.id), ev = d.board.events, key = [meta.id, ev.length, ev.length && ev[ev.length - 1].at, (L.commits || []).length].join(); if (RA.memo && RA.memo.key === key) return RA.memo.list;
  // a record without a valid time cannot be placed on the timeline
  const list = ev.map((e, i) => actEvent(d.board, e, i)).filter(o => Number.isFinite(o.at)); const first = ev.length ? ev[0].at : 0;
  // merges come from git, not from the event log
  for (const c of L.commits || []) if (c.merge && Date.parse(c.committed || c.at) >= first) list.push({ i: 'g' + c.hash, at: Date.parse(c.committed || c.at), by: c.author, ref: c.tasks[0] || null, cat: 'milestone', sev: '', title: c.tasks.length ? `${c.tasks.join(', ')} merged` : 'Branches merged', sub: c.subject, git: c, e: { at: Date.parse(c.at), kind: 'git merge', text: `${c.hash} ${c.subject}`, by: c.author, ref: c.tasks[0] || null } });
  list.sort((x, y) => y.at - x.at); RA.memo = { key, list }; return list;
}
function pActivity(d, meta) {
  const all = actList(d, meta), b = d.board; const q = RA.q.trim().toLowerCase(), from = recDate(RA.from), to = recDate(RA.to);
  const list = all.filter(o => (!q || [o.title, o.sub, o.e.text, o.e.kind, o.by, o.ref].some(v => String(v || '').toLowerCase().includes(q))) && (!RA.cat || o.cat === RA.cat) && (!RA.by || o.by === RA.by) && (!RA.sev || (RA.sev === 'any' ? o.sev : o.sev === RA.sev)) && (!from || o.at >= from) && (!to || o.at < to + 86400000));
  const actors = [...new Set(all.map(o => o.by))].sort(); const on = RA.q || RA.cat || RA.by || RA.sev || RA.from || RA.to; const lim = REC.limit.act || 120;
  const bar = `<div class="recbar ${recFOpen ? 'fopen' : ''}"><div class="seg" role="group" aria-label="Activity view"><button class="btn sm ${RA.raw ? '' : 'on'}" data-r="aRaw" data-v="" aria-pressed="${!RA.raw}">Timeline</button><button class="btn sm ${RA.raw ? 'on' : ''}" data-r="aRaw" data-v="1" aria-pressed="${RA.raw}">Audit log</button></div>${recSearch('aq', RA.q, 'Search activity')}
    ${recSel('aproj', meta.id, 'Project', S.state.projects.map(p => [p.id, p.name]))}${recSel('acat', RA.cat, 'Category', [['', 'All categories'], ...Object.entries(ACAT).map(([k, v]) => [k, v[0]])])}${recSel('aby', RA.by, 'Who', [['', 'Anyone'], ...actors.map(a => [a, a === 'you' ? 'You' : a])])}${recSel('asev', RA.sev, 'Severity', [['', 'Any severity'], ['any', 'Warnings and errors'], ['error', 'Errors only']])}
    <label class="recd">From<input type="date" data-rf="afrom" value="${RA.from}"></label><label class="recd">To<input type="date" data-rf="ato" value="${RA.to}"></label>${on ? '<button class="btn sm ghost" data-r="aClear">Clear</button>' : ''}</div>`;
  if (!all.length) return bar + '<div class="empty"><b>No activity yet</b>Changes to the board, agents and tests appear here.</div>'; if (!list.length) return bar + '<div class="empty small"><b>Nothing matches</b>Change or clear the filters.</div>';
  const note = `<p class="faint small recnote">${list.length === all.length ? `${all.length} records` : `${list.length} of ${all.length} records`}, oldest ${fmtDate(all[all.length - 1].at)}. ${b.events.length >= 2000 ? 'Dandori keeps the latest 2,000 per project. ' : ''}${RA.raw ? 'Records exactly as stored; merges are read from git.' : 'Titles are short forms of the records; the audit log has the exact text.'} Times are in this device's time zone.</p>`;
  if (RA.raw) return bar + note + `<div class="panel rectab"><table class="t auditt"><thead><tr><th>Time</th><th>Type</th><th>Who</th><th>Item</th><th>Record</th></tr></thead><tbody>${list.slice(0, lim).map(o => `<tr><td class="mono small" title="${new Date(o.at).toISOString()}">${esc(new Date(o.at).toLocaleString())}</td><td class="mono small">${esc(o.e.kind)}</td><td class="small">${esc(o.by)}</td><td>${o.ref ? itemBtn(o.ref) : '—'}</td><td class="wide raw">${esc(o.e.text)}</td></tr>`).join('')}</tbody></table></div>${recMore('act', lim, list.length)}`;
  // three or more of the same kind by the same actor in a row, each within 30 minutes of the next, fold into one row
  const groups = []; for (const o of list) { const g = groups[groups.length - 1], l = g && g[g.length - 1]; const kind = x => x.e.kind + (x.e.kind === 'task.stage' ? x.title.replace(/[TB]\d+/g, '') : ''); if (l && !o.sev && !l.sev && !o.full && !l.full && kind(l) === kind(o) && l.by === o.by && l.at - o.at < 1800000 && recDay(l.at) === recDay(o.at)) g.push(o); else groups.push([o]); }
  const rows = groups.flatMap(g => g.length >= 3 ? [g] : g.map(o => [o])); let day = '';
  const ref = o => o.ref && b.tasks.concat(b.issues, b.systems, b.directives).some(x => x.id === o.ref) ? itemBtn(o.ref) : '';
  const ev = (o, inner) => { const [cl, ci, cc] = ACAT[o.cat]; const open = RA.open.has(o.i); return `<div class="ev ${o.sev} ${inner ? 'in' : ''}"><time datetime="${new Date(o.at).toISOString()}" title="${esc(new Date(o.at).toLocaleString())}">${new Date(o.at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}</time><span class="ec" style="--c:${cc}">${ic(ci, 13)}<span>${cl}</span></span>
      <div class="eb"><div class="et">${o.sev ? `<span class="tag c" style="--c:${ASEV[o.sev][1]}">${ASEV[o.sev][0]}</span> ` : ''}<b>${esc(o.title)}</b> ${ref(o)}${o.report ? ' <span class="faint small">agent\'s own report</span>' : ''}</div>${o.sub && o.sub !== o.title ? `<div class="es">${esc(o.sub)}</div>` : ''}${o.full ? `<button type="button" class="lnkb small" data-r="aOpen" data-id="${o.i}" aria-expanded="${open}">${open ? 'Hide full text' : 'Show full text'}</button>${open ? `<div class="efull">${esc(o.e.text)}</div>` : ''}` : ''}</div><span class="ew">${esc(o.by === 'you' ? 'You' : o.by)}</span></div>`; };
  return bar + note + `<div class="panel evs">${rows.slice(0, lim).map(g => { const o = g[0], k = recDay(o.at); const h = k !== day ? `<div class="hsday">${k}</div>` : ''; day = k; if (g.length === 1) return h + ev(o);
    const id = 'g' + o.i, open = RA.open.has(id); const [cl, ci, cc] = ACAT[o.cat]; const refs = [...new Set(g.map(x => x.ref).filter(Boolean))]; return h + `<div class="ev grp"><time>${new Date(o.at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}</time><span class="ec" style="--c:${cc}">${ic(ci, 13)}<span>${cl}</span></span><div class="eb"><button type="button" class="lnkb et" data-r="aOpen" data-id="${id}" aria-expanded="${open}">${ic(open ? 'chevron-down' : 'chevron-right', 13)}<b>${g.length} similar records</b></button><div class="es">${esc(o.title)}${refs.length > 1 ? `, and ${refs.slice(1, 6).join(', ')}${refs.length > 6 ? ` and ${refs.length - 6} more` : ''}` : ''}</div></div><span class="ew">${esc(o.by === 'you' ? 'You' : o.by)}</span></div>${open ? g.map(x => ev(x, true)).join('') : ''}`; }).join('')}</div>${recMore('act', lim, rows.length)}`;
}

// ================= listeners =================
const flip = (set, k) => set.has(k) ? set.delete(k) : set.add(k);
const RACT = {
  recFilters: () => { recFOpen = !recFOpen; },
  more: el => { const k = el.dataset.key; REC.limit[k] = (REC.limit[k] || (k === 'com' ? 80 : 120)) + 120; },
  copy: el => { navigator.clipboard.writeText(el.dataset.v).then(() => toast('Copied ' + el.dataset.v.slice(0, 10)), fail); return false; },
  dirPage: el => { RD.page = el.dataset.v; }, dirTab: el => { RD.tab = el.dataset.v; }, dirFold: el => { flip(RD.shut, el.dataset.id); }, dirBack: () => { RD.detail = false; },
  dirSel: el => { RD.sel[S.route.id] = el.dataset.id; RD.detail = true; RD.page = 'list'; if (el.dataset.tab) RD.tab = el.dataset.tab; const p = S.proj[S.route.id].board.directives.find(x => x.id === el.dataset.id); if (p && p.parentId) RD.shut.delete(p.parentId); },
  dirCmp: el => { dirCompare(el.dataset.id, el.dataset.key, el.dataset.dir).catch(fail); return false; },
  gotoDir: el => { RD.sel[S.route.id] = el.dataset.id; RD.page = 'list'; RD.detail = true; SG.full = false; location.hash = `#/p/${S.route.id}/directives`; return false; },
  gotoSys: el => { SG.sel[S.route.id] = el.dataset.id; location.hash = `#/p/${S.route.id}/systems`; return false; },
  sysSel: el => { if (SG.dragged) return false; const id = el.dataset.id || null; const row = !!el.closest('table'); SG.sel[S.route.id] = SG.sel[S.route.id] === id && !row ? null : id; if (row) setTimeout(() => $('.sgwrap')?.scrollIntoView({ block: 'nearest' }), 0); },
  sysOpen: el => { flip(SG.open, el.dataset.id); }, sysSort: el => { const v = el.dataset.v; SG.dir = SG.sort === v ? -SG.dir : 1; SG.sort = v; },
  sgMode: el => { SG.mode = localStorage.db_sgMode = el.dataset.v; delete SG.view[S.route.id]; }, sgIn: () => { sgZoom(1.25); return false; }, sgOut: () => { sgZoom(.8); return false; }, sgFit: () => { sgFit(); return false; }, sgFull: () => { SG.full = !SG.full; delete SG.view[S.route.id]; },
  cView: el => { RC.view = el.dataset.v; }, cOpen: el => { flip(RC.open, el.dataset.id); }, ctOpen: el => { flip(RC.tasks, el.dataset.id); }, cClear: () => { Object.assign(RC, { q: '', task: '', agent: '', branch: '', type: '', from: '', to: '' }); },
  cPatch: el => { const { h, f } = el.dataset, k = h + ':' + f; flip(RC.open, k); if (!RC.patch[k]) api('GET', `/api/projects/${S.route.id}/commits/${h}?file=${encodeURIComponent(f)}`).then(r => { RC.patch[k] = r; }).catch(e => { RC.patch[k] = { error: e.message }; }).then(recRender); },
  cFile: el => { const pid = S.route.id; if (window.WS) WS.openFile(pid, el.dataset.f); if (S.route.view !== 'workspace') location.hash = `#/workspace/${pid}`; return false; },
  aRaw: el => { RA.raw = !!el.dataset.v; }, aOpen: el => { const id = el.dataset.id; flip(RA.open, /^\d+$/.test(id) ? Number(id) : id); }, aClear: () => { Object.assign(RA, { q: '', cat: '', by: '', sev: '', from: '', to: '' }); },
};
const RFIELD = { dq: v => { RD.q = v; }, sq: v => { SG.q = v; }, sshow: v => { SG.show = v; }, sgLayout: v => { SG.layout = localStorage.db_sgLayout = v; delete SG.view[S.route.id]; }, sgCrit: (v, el) => { SG.crit = el.checked; }, cq: v => { RC.q = v; }, ctask: v => { RC.task = v; }, cagent: v => { RC.agent = v; }, cbranch: v => { RC.branch = v; }, ctype: v => { RC.type = v; }, cfrom: v => { RC.from = v; }, cto: v => { RC.to = v; },
  aq: v => { RA.q = v; }, acat: v => { RA.cat = v; }, aby: v => { RA.by = v; }, asev: v => { RA.sev = v; }, afrom: v => { RA.from = v; }, ato: v => { RA.to = v; }, aproj: v => { location.hash = `#/p/${v}/activity`; return false; } };
document.addEventListener('click', e => { const el = e.target.closest && e.target.closest('[data-r]'); if (!el || !RACT[el.dataset.r]) return; if (RACT[el.dataset.r](el, e) !== false) recRender(); });
document.addEventListener('input', e => { const f = e.target.dataset && e.target.dataset.rf; if (!f || !RFIELD[f] || e.target.type !== 'search') return; clearTimeout(REC.t); REC.t = setTimeout(() => { RFIELD[f](e.target.value, e.target); recRender(); }, 120); });
document.addEventListener('change', e => { const f = e.target.dataset && e.target.dataset.rf; if (!f || !RFIELD[f] || e.target.type === 'search') return; if (RFIELD[f](e.target.value, e.target) !== false) recRender(); });
// SVG nodes have no click(), so the graph handles its own keys (before app.js's role=button handler)
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && SG.full && $('#modal').hidden) { SG.full = false; delete SG.view[S.route.id]; recRender(); return; }
  const n = e.target.closest && e.target.closest('.gnode'); if (!n || (e.key !== 'Enter' && e.key !== ' ')) return;
  e.preventDefault(); e.stopImmediatePropagation(); const id = n.dataset.id; RACT.sysSel(n); recRender(); const g = $(`.gnode[data-id="${CSS.escape(id)}"]`); if (g) g.focus({ preventScroll: true });
}, true);
window.addEventListener('hashchange', () => { SG.full = false; });
// the Agents page (crew.js) shares these listeners
Object.assign(RACT, { agView: el => { AF.view = localStorage.db_agentView = el.dataset.v; }, agClear: () => { Object.assign(AF, { q: '', project: '', role: '', model: '' }); S.agentFilter = localStorage.db_af = 'all'; },
  stFold: () => { AF.stoppedOpen = !AF.stoppedOpen; localStorage.db_stoppedOpen = AF.stoppedOpen ? '1' : '0'; }, stMore: () => { AF.stoppedLimit += 30; }, orgOff: el => { flip(S.expanded, el.dataset.key); } });
Object.assign(RFIELD, { agq: v => { AF.q = v; }, agproj: v => { AF.project = v; }, agrole: v => { AF.role = v; }, agmodel: v => { AF.model = v; }, agsort: v => { AF.sort = localStorage.db_agentSort = v; }, stq: v => { AF.stoppedQ = v; } });
