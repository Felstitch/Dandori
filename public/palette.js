/* Dandori command palette: Ctrl+Shift+P (or Ctrl+K). Everything in Dandori, searchable from the keyboard.
   Other modules add commands with PALETTE.register(() => [{ id, title, group, hint, keys, run }]). */
(function () {
  const providers = [];
  let items = [], sel = 0, open = false, lastFocus = null;
  const recent = () => { try { return JSON.parse(localStorage.db_palette_recent || '[]'); } catch { return []; } };
  const remember = id => localStorage.db_palette_recent = JSON.stringify([id, ...recent().filter(x => x !== id)].slice(0, 8));
  const go = hash => () => { location.hash = hash; };
  const act = (name, dataset = {}) => () => ACT[name] && ACT[name]({ dataset, closest: () => null, classList: { add() {}, remove() {} } }, { stopPropagation() {}, preventDefault() {} });

  function builtins() {
    const st = S.state; if (!st) return [];
    const ide = !!st.app?.ideMode; const out = [];
    const nav = [['overview', 'Overview', '#/', 'layout-dashboard'], ['attention', 'Attention', '#/attention', 'bell'], ['validation', 'Validation queue', '#/validation', 'list-checks'], ['assistant', 'Assistant', '#/assistant', 'message-square-text'], ['agents', 'Agents', '#/agents', 'bot'], ['pipeline', 'Pipeline', '#/pipeline', 'workflow'], ['history', 'History', '#/history', 'history'], ['setup', 'Integrations', '#/setup', 'plug'], ['settings', 'Settings', '#/settings', 'settings']];
    if (ide) nav.splice(5, 0, ['workspace', 'Workspace', '#/workspace', 'code']);
    for (const [id, t, h, i] of nav) out.push({ id: 'go:' + id, title: `Go to ${t}`, group: 'Navigate', icon: i, run: go(h) });
    if (typeof SET_CATS !== 'undefined') for (const [id, t] of SET_CATS) out.push({ id: 'set:' + id, title: `Settings: ${t}`, group: 'Settings', icon: 'settings', run: go('#/settings/' + id) });
    out.push({ id: 'agent:killswitch', title: 'Stop everything (kill switch)', group: 'Agents', icon: 'octagon-x', run: () => killSwitch() });
    out.push({ id: 'agent:new', title: 'Create agent', group: 'Agents', icon: 'plus', keys: 'Ctrl+Alt+N', run: () => launchModal({}).catch(fail) });
    out.push({ id: 'assistant:ask', title: 'Ask the Assistant', group: 'Agents', icon: 'message-square-text', run: go('#/assistant/new') });
    out.push({ id: 'project:add', title: 'Add project', group: 'Projects', icon: 'folder-plus', run: () => projectModal() });
    for (const p of st.projects) {
      out.push({ id: 'p:' + p.id, title: `Switch project: ${p.name}`, group: 'Projects', icon: 'folder', hint: pct(p.metrics.completion), run: go(`#/p/${p.id}`) });
      out.push({ id: 'p:tasks:' + p.id, title: `Open board: ${p.name}`, group: 'Projects', icon: 'kanban', run: go(`#/p/${p.id}/tasks`) });
      out.push({ id: 'p:pipe:' + p.id, title: `Open pipeline: ${p.name}`, group: 'Projects', icon: 'workflow', run: go(`#/p/${p.id}/pipeline`) });
      out.push({ id: 'p:git:' + p.id, title: `Show conflicts and worktrees: ${p.name}`, group: 'Projects', icon: 'git-merge', hint: p.git?.conflicts ? `${p.git.conflicts} conflicts` : '', run: go(`#/p/${p.id}/git`) });
      out.push({ id: 'p:issue:' + p.id, title: `Report bug or debt: ${p.name}`, group: 'Projects', icon: 'bug', run: () => { location.hash = `#/p/${p.id}/issues`; setTimeout(() => ACT.newItem({ dataset: { kind: 'issue' } }), 400); } });
      out.push({ id: 'p:task:' + p.id, title: `New task: ${p.name}`, group: 'Projects', icon: 'plus', run: () => { location.hash = `#/p/${p.id}/tasks`; setTimeout(() => ACT.newItem({ dataset: { kind: 'task' } }), 400); } });
      out.push({ id: 'p:agent:' + p.id, title: `Create agent in ${p.name}`, group: 'Agents', icon: 'bot', run: () => launchModal({ projectId: p.id }).catch(fail) });
      out.push({ id: 'p:audit:' + p.id, title: `Audit branch changes: ${p.name}`, group: 'Agents', icon: 'git-compare', hint: 'agent-assisted review', run: async () => {
        await launchModal({ projectId: p.id, permissionMode: 'plan' }).catch(fail);
        const ta = document.querySelector('#modal textarea[name=prompt]'); if (ta) ta.value = 'Audit the changes on this branch against the base branch: correctness bugs, risky changes, missing tests and unfinished work. Report findings with file and line references; do not change any files.';
      } });
      if (ide && p.root) out.push({ id: 'ws:' + p.id, title: `Open workspace: ${p.name}`, group: 'Workspace', icon: 'code', run: go(`#/workspace/${p.id}`) });
    }
    for (const a of st.agents) {
      const [label] = (typeof stateOf === 'function' ? stateOf(a) : [a.state]);
      out.push({ id: 'a:' + a.sessionId, title: `Open agent: ${a.name}`, group: 'Agents', icon: 'bot', hint: label.toLowerCase(), run: go(`#/chat/${a.sessionId}`) });
      out.push({ id: 'a:msg:' + a.sessionId, title: `Message agent: ${a.name}`, group: 'Agents', icon: 'mail', run: () => messageModal(a.sessionId) });
      out.push({ id: 'a:handoff:' + a.sessionId, title: `Create handover: ${a.name}`, group: 'Agents', icon: 'rotate-ccw', hint: 'fresh session from a brief', run: act('handoff', { sid: a.sessionId }) });
    }
    const attn = st.attention.filter(x => x.level === 'high').length;
    out.push({ id: 'attn', title: 'Show what needs attention', group: 'Navigate', icon: 'bell', hint: attn ? `${attn} urgent` : '', run: () => { location.hash = '#/attention'; } });
    out.push({ id: 'ui:sidebar', title: 'Toggle sidebar', group: 'View', icon: 'panel-left', keys: '', run: () => { setAppearance({ collapsed: !appearance().collapsed }); window.refreshCollapseIcon && refreshCollapseIcon(); } });
    out.push({ id: 'ui:density', title: appearance().density === 'compact' ? 'Use normal density' : 'Use compact density', group: 'View', icon: 'rows-3', run: () => { setAppearance({ density: appearance().density === 'compact' ? 'normal' : 'compact' }); render(true); } });
    out.push({ id: 'ui:ide', title: ide ? 'Turn off IDE mode' : 'Turn on IDE mode', group: 'View', icon: 'code', hint: 'workspace with editor and terminal', run: () => saveSetting('ideMode', !ide) });
    out.push({ id: 'ui:usage', title: 'Refresh Claude usage', group: 'View', icon: 'gauge', run: () => api('GET', '/api/usage').then(u => { S.state.usage = u; render(true); toast('Usage refreshed'); }).catch(fail) });
    return out;
  }

  function all() {
    const list = builtins();
    for (const p of providers) { try { list.push(...(p() || [])); } catch (e) { console.warn('palette provider failed', e); } }
    return list;
  }
  // subsequence match with bonuses for word starts and contiguous runs
  function score(q, t) {
    if (!q) return 1; q = q.toLowerCase(); const s = t.toLowerCase();
    if (s.includes(q)) return 1000 - s.indexOf(q);
    let i = 0, sc = 0, run = 0;
    for (let k = 0; k < s.length && i < q.length; k++) {
      if (s[k] === q[i]) { run++; sc += 1 + run * 2 + (k === 0 || /[\s:/._-]/.test(s[k - 1]) ? 6 : 0); i++; } else run = 0;
    }
    return i === q.length ? sc : 0;
  }
  function filter(q) {
    const r = recent(); const list = all();
    if (!q) {
      const byId = Object.fromEntries(list.map(x => [x.id, x]));
      const rec = r.map(id => byId[id]).filter(Boolean).map(x => ({ ...x, group: 'Recent' }));
      return rec.concat(list.filter(x => !r.includes(x.id) && (x.group === 'Navigate' || x.group === 'Agents' && /^Create|^Ask/.test(x.title) || x.group === 'View')));
    }
    return list.map(x => ({ x, s: score(q, x.title + ' ' + (x.hint || '')) })).filter(o => o.s > 0).sort((a, b) => b.s - a.s).slice(0, 60).map(o => o.x);
  }
  function draw() {
    const el = document.getElementById('palette'); const box = el.querySelector('.plist2');
    const searching = !!(el.querySelector('#palIn') && el.querySelector('#palIn').value.trim());
    let html = '', g = null;
    items.forEach((x, i) => {
      // browsing: grouped under headings; searching: ranked by relevance, group shown as a label
      if (!searching && x.group !== g) { g = x.group; html += `<div class="pgrp">${esc(g)}</div>`; }
      html += `<div class="pi ${i === sel ? 'on' : ''}" data-i="${i}" role="option" aria-selected="${i === sel}">${ic(x.icon || 'chevron-right', 15)}<span class="pl">${esc(x.title)}${x.hint ? `<em>${esc(x.hint)}</em>` : ''}</span>${x.keys ? `<span class="pk kbdhint">${esc(x.keys)}</span>` : searching ? `<span class="pk">${esc(x.group)}</span>` : ''}</div>`;
    });
    box.innerHTML = html || '<div class="pgrp" style="text-transform:none;letter-spacing:0;padding:16px">No matching commands</div>';
    const on = box.querySelector('.pi.on'); if (on) on.scrollIntoView({ block: 'nearest' });
  }
  function show(prefill = '') {
    if (!S.state) return;
    const el = document.getElementById('palette'); lastFocus = document.activeElement;
    el.innerHTML = `<div class="pbox" role="dialog" aria-label="Command palette"><input id="palIn" placeholder="Find a project, agent, task, directive or command…" autocomplete="off" spellcheck="false" aria-label="Command">
      <div class="plist2" role="listbox"></div><div class="pfoot kbdhint"><span><kbd>↑</kbd> <kbd>↓</kbd> to move</span><span><kbd>Enter</kbd> to run</span><span><kbd>Esc</kbd> to close</span></div></div>`;
    el.hidden = false; open = true;
    const inp = el.querySelector('#palIn'); inp.value = prefill;
    // boards are searched on the server; results join the list when they arrive, below nothing the user already picked
    let asked = 0, timer = null;
    const boards = q => { const n = ++asked; clearTimeout(timer); if (q.length < 2) return; timer = setTimeout(() => api('GET', '/api/search?q=' + encodeURIComponent(q)).then(r => {
      if (n !== asked || !open) return; const keep = items[sel];
      const KIND = { task: ['Task', 'kanban', 'tasks'], directive: ['Directive', 'file-text', 'directives'], system: ['System', 'workflow', 'systems'], issue: ['Bug or debt', 'bug', 'issues'] };
      const found = r.items.map(x => ({ id: `i:${x.projectId}:${x.id}`, title: `${x.id} ${x.title}`, hint: x.project + (x.state ? ' · ' + (STAGE_LABEL[x.state] || x.state) : ''), group: KIND[x.kind][0], icon: KIND[x.kind][1],
        run: async () => { location.hash = `#/p/${x.projectId}/${KIND[x.kind][2]}`; await loadProject(x.projectId); setTimeout(() => ACT.editItem({ dataset: { kind: x.kind, id: x.id } }), 100); } }));
      const base = filter(q); items = [...found.filter(x => x.title.toLowerCase().includes(q.toLowerCase())), ...base]; sel = Math.max(0, sel ? items.findIndex(x => keep && x.id === keep.id) : 0); draw();
    }).catch(() => {}), 140); };
    const refresh = () => { const q = inp.value.trim(); items = filter(q); sel = 0; draw(); boards(q); };
    inp.addEventListener('input', refresh);
    inp.addEventListener('keydown', e => {
      if (e.key === 'ArrowDown') { sel = Math.min(items.length - 1, sel + 1); draw(); e.preventDefault(); }
      else if (e.key === 'ArrowUp') { sel = Math.max(0, sel - 1); draw(); e.preventDefault(); }
      else if (e.key === 'Enter') { e.preventDefault(); runItem(items[sel]); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); hide(); }
    });
    el.addEventListener('mousedown', e => { if (e.target === el) hide(); });
    el.querySelector('.plist2').addEventListener('click', e => { const p = e.target.closest('.pi'); if (p) runItem(items[+p.dataset.i]); });
    refresh(); inp.focus();
  }
  function hide() { const el = document.getElementById('palette'); el.hidden = true; el.innerHTML = ''; open = false; if (lastFocus && lastFocus.focus) try { lastFocus.focus(); } catch {} }
  function runItem(x) { if (!x) return; hide(); remember(x.id); try { const r = x.run(); if (r && r.catch) r.catch(fail); } catch (e) { fail(e); } }

  document.addEventListener('keydown', e => {
    const k = e.key.toLowerCase(); const mod = e.ctrlKey || e.metaKey;
    if (mod && e.shiftKey && k === 'p') { e.preventDefault(); open ? hide() : show(); }
    else if (mod && !e.shiftKey && k === 'k') { e.preventDefault(); open ? hide() : show(); }
    else if (mod && !e.shiftKey && k === 'p') {
      // quick open: files in IDE mode, otherwise go-to anything
      e.preventDefault();
      if (S.state?.app?.ideMode && window.WS && WS.quickOpen && S.route.view === 'workspace') WS.quickOpen(); else show();
    }
  });

  window.PALETTE = { open: () => show(), close: hide, register: fn => { if (typeof fn === 'function') providers.push(fn); } };
})();
