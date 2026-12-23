/* Dandori workspace (IDE mode): explorer, Monaco editor groups, terminal / search / output panel, agents panel.
   Loaded after app.js; does nothing until the router calls WS.mount(viewEl, { projectId }). Monaco and xterm
   are loaded lazily the first time the workspace opens. Server side: lib/ide.js (/api/ide/:pid/...). */
(function () {
  'use strict';
  const LS = { layout: 'db_ws_layout', last: 'db_ws_last', prefs: 'db_ws_prefs', unsaved: 'db_ws_unsaved', pane: 'db_ws_pane', tabs: pid => 'db_ws_tabs_' + pid, exp: pid => 'db_ws_exp_' + pid };
  const DEF_LAYOUT = { explorer: 260, agents: 260, bottom: 240, explorerOpen: true, agentsOpen: true, bottomOpen: true, split: 0.5, bottomTab: 'terminal', bottomMax: false };
  const DEF_PREFS = { minimap: true, autoSave: false, showIgnored: false, wrap: false };
  // Width classes (DESIGN_SYSTEM.md "Responsive layout"), by viewport width, never by device:
  //   compact (< 840): one pane at a time (Files, Editor, Terminal, Agents) with a switcher at the bottom
  //   tablet (840-1199): explorer and editor side by side; the agents panel opens over the editor
  //   desktop (1200+): the full three-column workspace
  // The same workspace object adapts live when the width class changes (a foldable folding or unfolding).
  const MQC = (typeof MQ_MOBILE !== 'undefined' && MQ_MOBILE) || matchMedia('(max-width: 839.98px)');
  const MQT = matchMedia('(min-width: 840px) and (max-width: 1199.98px)');
  // the phone shell also covers an unfolded foldable in landscape (800+ wide): there the IDE uses its two-pane mode
  const MQW = matchMedia('(min-width: 800px)');
  const modeNow = () => MQC.matches ? (MQW.matches ? 'tab' : 'cmp') : MQT.matches ? 'tab' : 'dsk';
  const PANES = ['files', 'editor', 'terminal', 'agents'];
  const cmp = () => !!W && W.mode === 'cmp';
  const lsGet = (k, d) => { try { const v = JSON.parse(localStorage.getItem(k)); return v == null ? d : v; } catch { return d; } };
  const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };
  const IS_MAC = /Mac/.test(navigator.platform);
  const KEYS = s => s.replace(/Ctrl/g, IS_MAC ? '⌘' : 'Ctrl');
  const kbd = s => KEYS(s).split('+').map(k => `<kbd>${esc(k)}</kbd>`).join('');
  const base = p => p.slice(p.lastIndexOf('/') + 1);
  const dirOf = p => p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '';
  const join = (d, n) => d ? d + '/' + n : n;
  const cssv = (n, d) => (getComputedStyle(document.documentElement).getPropertyValue(n).trim() || d);
  const reduceMotion = () => document.documentElement.classList.contains('reduce-motion') || matchMedia('(prefers-reduced-motion: reduce)').matches;
  const stateOf = st => (typeof STATE !== 'undefined' && STATE[st]) || [st || 'Unknown', 'var(--status-idle)'];

  let W = null;                 // the mounted workspace
  // pid -> { path: { text, mtime, keepMine } }: unsaved edits kept across unmounts, reloads and restarts so nothing is
  // lost. `mtime` is the disk version the edits were made against: if the file changed since, the restored edits are
  // flagged as conflicting instead of silently replacing what is on disk now.
  const stash = lsGet(LS.unsaved, {});
  let pendingOpen = null;       // WS.openFile() called before the workspace was mounted
  let prefs = { ...DEF_PREFS, ...lsGet(LS.prefs, {}) };
  const savePrefs = () => lsSet(LS.prefs, prefs);

  // ---------------- lazy libraries ----------------
  let libChain = Promise.resolve(), monacoP = null, xtermP = null;
  const loadScript = src => new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => rej(new Error('Could not load ' + src)); document.head.appendChild(s); });
  const loadCss = href => { if (document.querySelector(`link[href="${href}"]`)) return; const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = href; document.head.appendChild(l); };
  // the two loaders run one after the other: xterm's UMD wrapper must not see Monaco's AMD `define`
  const serial = fn => (libChain = libChain.then(fn, fn));
  function loadXterm() {
    return xtermP ||= serial(async () => {
      loadCss('/vendor/xterm/css/xterm.css');
      // hide only `define.amd` (what the UMD wrapper checks): Monaco may be loading language modules through `define` meanwhile
      const d = typeof window.define === 'function' ? window.define : null; const amd = d && d.amd; if (d) d.amd = undefined;
      try { if (!window.Terminal) await loadScript('/vendor/xterm/lib/xterm.js'); if (!window.FitAddon) await loadScript('/vendor/xterm-fit/lib/addon-fit.js'); }
      finally { if (d) d.amd = amd; }
      return { Terminal: window.Terminal, FitAddon: window.FitAddon.FitAddon };
    }).catch(e => { xtermP = null; throw e; });
  }
  function loadMonaco() {
    return monacoP ||= serial(async () => {
      if (!(window.require && window.require.config)) await loadScript('/vendor/monaco/vs/loader.js');
      window.require.config({ paths: { vs: '/vendor/monaco/vs' } });
      // editor.main installs its own MonacoEnvironment (blob workers that importScripts /vendor/monaco/vs/assets/*.worker-*.js)
      await new Promise((res, rej) => window.require(['vs/editor/editor.main'], res, rej));
      try { await document.fonts.load('13px "IBM Plex Mono"'); } catch {}
      defineTheme(window.monaco);
      quietTypeScript(window.monaco);
      return window.monaco;
    }).catch(e => { monacoP = null; throw e; });
  }
  // Only the files open in the workspace exist as models, so the TypeScript worker can't see the rest of the project
  // and would mark every relative import "Cannot find module". Keep syntax errors, drop the semantic (type) checks.
  function quietTypeScript(monaco) {
    const ts = monaco.typescript && monaco.typescript.typescriptDefaults ? monaco.typescript : monaco.languages.typescript;
    if (!ts || !ts.typescriptDefaults) return;
    for (const dflt of [ts.typescriptDefaults, ts.javascriptDefaults]) {
      try { dflt.setDiagnosticsOptions({ ...dflt.getDiagnosticsOptions(), noSemanticValidation: true, noSyntaxValidation: false }); } catch {}
    }
  }
  // Colours come from tokens.css (read at runtime); syntax and ANSI hues are the status hues, lifted toward
  // --text-primary where they need more contrast on the dark editor background.
  const hex = n => { const v = cssv(n, '').replace('#', ''); return /^[0-9a-f]{6}/i.test(v) ? v.slice(0, 6) : '888888'; };
  // mix two colours (token names or RRGGBB) a fraction t of the way from a to b
  const mix = (a, b, t) => { const A = a.startsWith('--') ? hex(a) : a, B = b.startsWith('--') ? hex(b) : b; let o = ''; for (let i = 0; i < 6; i += 2) { const x = parseInt(A.slice(i, i + 2), 16), y = parseInt(B.slice(i, i + 2), 16); o += Math.round(x + (y - x) * t).toString(16).padStart(2, '0'); } return o.toUpperCase(); };
  function syntaxColors() {
    const lift = (n, t) => mix(n, '--text-primary', t);
    return { comment: hex('--text-tertiary'), keyword: hex('--status-blocked-text'), string: lift('--status-success', 0.3), escape: lift('--status-success', 0.5),
      type: lift('--status-info', 0.25), number: hex('--status-working'), annotation: hex('--status-working'), delimiter: hex('--text-tertiary'), operator: hex('--text-secondary') };
  }
  function defineTheme(monaco) {
    const c = n => hex(n);
    const A = (n, a) => '#' + c(n) + a;
    const S = syntaxColors();
    monaco.editor.defineTheme('dandori', {
      base: 'vs-dark', inherit: true,
      rules: [
        { token: '', foreground: c('--text-primary') },
        { token: 'comment', foreground: S.comment, fontStyle: 'italic' }, { token: 'comment.doc', foreground: S.comment, fontStyle: 'italic' },
        { token: 'keyword', foreground: S.keyword }, { token: 'keyword.flow', foreground: S.keyword }, { token: 'storage', foreground: S.keyword },
        { token: 'string', foreground: S.string }, { token: 'string.escape', foreground: S.escape }, { token: 'string.key.json', foreground: S.type }, { token: 'string.value.json', foreground: S.string },
        { token: 'number', foreground: S.number }, { token: 'constant', foreground: S.number }, { token: 'regexp', foreground: S.number },
        { token: 'type', foreground: S.type }, { token: 'type.identifier', foreground: S.type }, { token: 'namespace', foreground: S.type },
        { token: 'tag', foreground: S.keyword }, { token: 'metatag', foreground: S.keyword }, { token: 'attribute.name', foreground: S.type }, { token: 'attribute.value', foreground: S.string },
        { token: 'delimiter', foreground: S.delimiter }, { token: 'operator', foreground: S.operator }, { token: 'annotation', foreground: S.annotation }, { token: 'variable.predefined', foreground: S.number },
        { token: 'keyword.md', foreground: S.keyword }, { token: 'markup.heading', foreground: S.keyword, fontStyle: 'bold' }, { token: 'emphasis', fontStyle: 'italic' }, { token: 'strong', fontStyle: 'bold' },
      ],
      colors: {
        'editor.background': A('--bg-primary', ''), 'editor.foreground': A('--text-primary', ''), 'editorGutter.background': A('--bg-recessed', ''),
        'editorCursor.foreground': A('--text-primary', ''), 'editor.lineHighlightBackground': A('--bg-secondary', ''), 'editor.lineHighlightBorder': A('--bg-primary', '00'),
        'editor.selectionBackground': A('--accent-primary', '4D'), 'editor.inactiveSelectionBackground': A('--accent-primary', '26'), 'editor.selectionHighlightBackground': A('--accent-primary', '1F'),
        'editor.wordHighlightBackground': A('--text-primary', '0F'), 'editor.wordHighlightStrongBackground': A('--text-primary', '14'), 'editor.findMatchBackground': A('--status-working', '66'), 'editor.findMatchHighlightBackground': A('--status-working', '2E'),
        'editorLineNumber.foreground': A('--text-disabled', ''), 'editorLineNumber.activeForeground': A('--text-secondary', ''),
        'editorIndentGuide.background1': A('--border-subtle', ''), 'editorIndentGuide.activeBackground1': A('--border-strong', ''), 'editorWhitespace.foreground': A('--border-default', ''),
        'editorBracketMatch.background': A('--text-primary', '10'), 'editorBracketMatch.border': A('--border-strong', ''), 'editorRuler.foreground': A('--border-subtle', ''),
        'editorWidget.background': A('--bg-secondary', ''), 'editorWidget.border': A('--border-default', ''), 'editorHoverWidget.background': A('--bg-secondary', ''), 'editorHoverWidget.border': A('--border-default', ''),
        'editorSuggestWidget.background': A('--bg-secondary', ''), 'editorSuggestWidget.border': A('--border-default', ''), 'editorSuggestWidget.selectedBackground': A('--bg-selected', ''), 'editorSuggestWidget.highlightForeground': A('--accent-text', ''),
        'input.background': A('--bg-recessed', ''), 'input.border': A('--border-default', ''), 'focusBorder': A('--accent-primary', ''), 'inputOption.activeBorder': A('--accent-primary', ''), 'inputOption.activeBackground': A('--accent-primary', '33'),
        'list.hoverBackground': A('--bg-hover', ''), 'list.activeSelectionBackground': A('--bg-selected', ''), 'list.focusBackground': A('--bg-selected', ''), 'list.highlightForeground': A('--accent-text', ''), 'list.inactiveSelectionBackground': A('--bg-selected', ''),
        'quickInput.background': A('--bg-secondary', ''), 'pickerGroup.foreground': A('--text-tertiary', ''), 'widget.shadow': A('--bg-recessed', '00'),
        'menu.background': A('--bg-secondary', ''), 'menu.foreground': A('--text-primary', ''), 'menu.selectionBackground': A('--bg-hover', ''), 'menu.selectionForeground': A('--text-primary', ''), 'menu.border': A('--border-default', ''), 'menu.separatorBackground': A('--border-subtle', ''),
        'scrollbarSlider.background': A('--border-default', 'AA'), 'scrollbarSlider.hoverBackground': A('--border-strong', 'AA'), 'scrollbarSlider.activeBackground': A('--border-strong', ''), 'scrollbar.shadow': A('--bg-recessed', '00'),
        'minimap.background': A('--bg-primary', ''), 'minimapSlider.background': A('--text-primary', '10'), 'minimapSlider.hoverBackground': A('--text-primary', '18'), 'editorOverviewRuler.border': A('--bg-primary', '00'),
        'diffEditor.insertedTextBackground': A('--status-success', '33'), 'diffEditor.removedTextBackground': A('--status-error', '33'), 'diffEditor.insertedLineBackground': A('--status-success', '14'), 'diffEditor.removedLineBackground': A('--status-error', '14'),
        'diffEditor.diagonalFill': A('--border-subtle', ''), 'editorError.foreground': A('--status-error', ''), 'editorWarning.foreground': A('--status-attention', ''), 'editorInfo.foreground': A('--status-info', ''),
        'editorStickyScroll.background': A('--bg-primary', ''), 'editorStickyScrollHover.background': A('--bg-hover', ''), 'peekViewEditor.background': A('--bg-recessed', ''), 'peekViewResult.background': A('--bg-secondary', ''),
      },
    });
  }
  function termTheme() {
    const t = n => '#' + hex(n), lift = (n, k) => '#' + mix(n, '--text-primary', k);
    const magenta = mix('--status-error', '--status-info', 0.55); // no status hue of its own: between error red and info blue
    return { background: t('--bg-recessed'), foreground: t('--text-primary'), cursor: t('--text-primary'), cursorAccent: t('--bg-recessed'),
      selectionBackground: t('--accent-primary') + '59',
      black: t('--border-default'), red: t('--status-error'), green: t('--status-success'), yellow: t('--status-working'), blue: t('--status-info'), magenta: '#' + magenta, cyan: t('--status-verified'), white: lift('--text-secondary', 0.5),
      brightBlack: t('--status-idle'), brightRed: t('--status-error-text'), brightGreen: lift('--status-success', 0.2), brightYellow: t('--status-attention'), brightBlue: lift('--status-info', 0.25), brightMagenta: lift(magenta, 0.25), brightCyan: lift('--status-verified', 0.25), brightWhite: t('--text-primary') };
  }

  // ---------------- small UI helpers ----------------
  // cls: ws-nocmp (hidden on compact widths), ws-cmp-only (only on compact widths), ws-edonly / ws-noed (compact top bar, by pane)
  const ib = (w, icon, title, extra = '', cls = '') => `<button class="iconbtn ws-ib ${cls}" data-w="${w}" title="${esc(title)}" aria-label="${esc(title.replace(/\s*\(.*\)$/, ''))}" ${extra}>${ic(icon, 15)}</button>`;
  function log(msg, err) {
    if (!W) return; W.out.push({ at: Date.now(), msg, err: !!err }); if (W.out.length > 500) W.out.shift();
    if (W.layout.bottomTab === 'output') renderOutput();
  }
  // A context menu at (x, y); on compact widths the same items open as a bottom sheet (app.js openSheet).
  function ctxMenu(x, y, items, title) {
    if (cmp() && typeof openSheet === 'function') return sheetMenu(title || 'Actions', items);
    closeMenu();
    const m = document.createElement('div'); m.className = 'ws-menu'; m.setAttribute('role', 'menu');
    m.innerHTML = items.map((it, i) => it.sep ? '<div class="sep"></div>' : `<button role="menuitem" data-i="${i}" class="${it.danger ? 'danger' : ''}" ${it.disabled ? 'disabled' : ''}>${it.icon ? ic(it.icon, 14) : '<i></i>'}<span>${esc(it.label)}</span>${it.keys ? `<em>${esc(KEYS(it.keys))}</em>` : ''}</button>`).join('');
    document.body.appendChild(m);
    const r = m.getBoundingClientRect();
    m.style.left = Math.max(4, Math.min(x, innerWidth - r.width - 4)) + 'px'; m.style.top = Math.max(4, Math.min(y, innerHeight - r.height - 4)) + 'px';
    m.addEventListener('click', e => { const b = e.target.closest('button[data-i]'); if (!b) return; closeMenu(); items[+b.dataset.i].run(); });
    m.addEventListener('keydown', e => {
      const bs = [...m.querySelectorAll('button:not([disabled])')]; const i = bs.indexOf(document.activeElement);
      if (e.key === 'ArrowDown') { e.preventDefault(); bs[(i + 1) % bs.length].focus(); } else if (e.key === 'ArrowUp') { e.preventDefault(); bs[(i - 1 + bs.length) % bs.length].focus(); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeMenu(); }
    });
    const first = m.querySelector('button:not([disabled])'); first && first.focus();
    setTimeout(() => document.addEventListener('mousedown', menuAway, true), 0);
    ctxMenu.el = m;
  }
  function menuAway(e) { if (ctxMenu.el && !ctxMenu.el.contains(e.target)) closeMenu(); }
  function closeMenu() { if (ctxMenu.el) { ctxMenu.el.remove(); ctxMenu.el = null; } document.removeEventListener('mousedown', menuAway, true); }
  // menu items as sheet rows; separators only between groups (none leading, trailing or doubled)
  let sheetItems = null;
  function sheetMenu(title, items) {
    closeMenu();
    const list = items.filter((it, i, a) => !it.sep || (i > 0 && i < a.length - 1 && !a[i - 1].sep));
    sheetItems = list;
    openSheet(title, list.map((it, i) => it.sep ? '<div class="ws-msep" role="separator"></div>'
      : `<button type="button" class="srow ${it.danger ? 'danger' : ''}" data-wsm="${i}" ${it.disabled ? 'disabled' : ''}>${it.icon ? ic(it.icon, 18) : '<i class="ws-mi"></i>'}<span>${esc(it.label)}</span></button>`).join(''));
  }
  // capture phase: runs before app.js's own sheet handler (which only handles links and [data-act])
  document.addEventListener('click', e => {
    const b = e.target.closest && e.target.closest('#sheet [data-wsm]'); if (!b || !sheetItems) return;
    e.preventDefault(); e.stopPropagation();
    const it = sheetItems[+b.dataset.wsm]; sheetItems = null;
    if (it && !it.disabled) closeSheet(false, () => it.run()); else closeSheet();
  }, true);
  // Long-press (touch and pen) runs fn(target, x, y) for elements matching sel inside el, standing in for right-click.
  // Android also fires contextmenu on a long press: whichever comes first wins, the other is swallowed, and so is
  // the click that ends the press.
  function longPress(el, sel, fn) {
    let t = 0, sx = 0, sy = 0, at = 0;
    const cancel = () => { clearTimeout(t); t = 0; };
    el.addEventListener('pointerdown', e => {
      if (e.pointerType === 'mouse') return; const tg = e.target.closest(sel); if (!tg || !el.contains(tg)) return;
      cancel(); sx = e.clientX; sy = e.clientY;
      t = setTimeout(() => { t = 0; at = Date.now(); try { navigator.vibrate && navigator.vibrate(8); } catch {} fn(tg, sx, sy); }, 480);
    });
    el.addEventListener('pointermove', e => { if (t && Math.hypot(e.clientX - sx, e.clientY - sy) > 10) cancel(); });
    for (const k of ['pointerup', 'pointercancel', 'pointerleave']) el.addEventListener(k, cancel);
    el.addEventListener('scroll', cancel, true);
    el.addEventListener('contextmenu', e => {
      if (t) { cancel(); at = Date.now(); return; } // the browser's long-press menu event came first: let the normal handler open it
      if (Date.now() - at < 1000) { e.preventDefault(); e.stopImmediatePropagation(); }
    }, true);
    el.addEventListener('click', e => { if (Date.now() - at < 700) { e.preventDefault(); e.stopImmediatePropagation(); } }, true);
  }
  // three-way choice in the app's modal
  function choose(title, html, buttons) {
    return new Promise(res => {
      modal(`<h3>${esc(title)}</h3><p class="muted">${html}</p><div class="form"><div class="acts">${buttons.map((b, i) => `<button class="btn ${b.cls || ''} ${i === 0 ? 'left' : ''}" data-ch="${esc(b.value)}">${esc(b.label)}</button>`).join('')}</div></div>`);
      const box = $('#modal'); box.querySelectorAll('[data-ch]').forEach(b => b.onclick = () => { closeModal(); res(b.dataset.ch); });
      const pri = box.querySelector('.btn.pri'); pri && pri.focus();
      const obs = new MutationObserver(() => { if (box.hidden) { obs.disconnect(); res('cancel'); } }); obs.observe(box, { attributes: true, attributeFilter: ['hidden'] });
    });
  }

  // ---------------- unsaved edits: stash + persistence ----------------
  // the unsaved documents of a workspace, in stash form
  function dirtyDocs(w) {
    const o = {};
    for (const d of w.docs.values()) if (!d.deleted && isDirty(d)) o[d.path] = { text: d.model.getValue(), mtime: d.mtime, keepMine: !!d.keepMine };
    return o;
  }
  // write the stash (plus the still-open unsaved documents of `live`, if given) to storage
  function persistStash(live) {
    for (const pid of Object.keys(stash)) if (!Object.keys(stash[pid]).length) delete stash[pid];
    const all = { ...stash };
    if (live) { const o = dirtyDocs(live); if (Object.keys(o).length) all[live.pid] = { ...(all[live.pid] || {}), ...o }; }
    // localStorage is shared with the rest of the app: keep each buffer under 1 MB and the total under 3 MB (larger ones stay in memory)
    let total = 0; for (const pid of Object.keys(all)) { const e = {}; for (const [p, v] of Object.entries(all[pid])) { const n = ((v && v.text) || '').length; if (n <= 1e6 && total + n <= 3e6) { e[p] = v; total += n; } } if (Object.keys(e).length) all[pid] = e; else delete all[pid]; }
    try {
      if (Object.keys(all).length) localStorage.setItem(LS.unsaved, JSON.stringify(all)); else localStorage.removeItem(LS.unsaved);
    } catch (e) { console.warn('Dandori workspace: could not store unsaved edits', e); } // quota: they stay in memory
  }
  // A reload (Ctrl+R), quit or window close: write unsaved edits to storage so the next start restores them.
  // In a browser also ask first. Electron cancels the unload without asking when a page objects, so there we only save.
  const IS_ELECTRON = /\bElectron\//.test(navigator.userAgent);
  function onUnload(e) {
    if (!W) return;
    persistStash(W);
    if (e.type === 'beforeunload' && !IS_ELECTRON && [...W.docs.values()].some(d => !d.deleted && isDirty(d))) { e.preventDefault(); e.returnValue = ''; }
  }
  window.addEventListener('beforeunload', onUnload);
  window.addEventListener('pagehide', onUnload);

  // ---------------- mount / unmount ----------------
  function mount(view, opts = {}) {
    registerPalette();
    const st = typeof S !== 'undefined' ? S.state : null;
    if (st && st.app && st.app.ideMode === false) {
      if (W) stop();
      view.classList.add('ws-full');
      view.innerHTML = `<div class="ws-blank"><div class="empty"><b>IDE mode is off</b>Turn it on in <a href="#/settings">Settings</a> to use the workspace.</div></div>`; return null;
    }
    const projects = (st && st.projects || []).filter(p => p.root);
    let pid = opts.projectId || (pendingOpen && pendingOpen.pid) || (W && W.view === view && W.pid);
    if (!pid) { const last = localStorage.getItem(LS.last); if (last && projects.some(p => p.id === last)) pid = last; }
    // already showing this project in this element (e.g. #/workspace → #/workspace/<same id>): keep everything as is
    if (W && W.view === view && W.pid === pid && view.contains(W.root)) {
      if (pendingOpen && pendingOpen.pid === pid && W.root.classList.contains('ready')) { const po = pendingOpen; pendingOpen = null; openFile(po.path, { line: po.line }).catch(fail); }
      return pid;
    }
    if (W) stop();
    view.classList.add('ws-full');
    if (!pid || (st && !projects.some(p => p.id === pid))) { picker(view, projects, pid); return null; }
    start(view, pid);
    return pid; // the project actually shown, so the router can tell #/workspace and #/workspace/<pid> apart
  }
  function picker(view, projects, missing) {
    view.innerHTML = `<div class="ws-blank"><div class="ws-pick">
      <h2>Open a project in the workspace</h2>
      ${missing ? `<div class="note">Project “${esc(missing)}” wasn't found or has no folder.</div>` : ''}
      ${projects.length ? `<div class="plist">${projects.map(p => `<button class="ws-prow" data-pid="${esc(p.id)}"><i class="sq" style="--c:${esc(p.color || 'var(--status-idle)')}"></i><span class="nm">${esc(p.name)}</span><span class="path">${esc(p.root)}</span>${ic('chevron-right', 14)}</button>`).join('')}</div>`
        : `<div class="empty"><b>No projects with a folder yet</b>Add a project first.</div>`}
    </div></div>`;
    view.querySelectorAll('[data-pid]').forEach(b => b.onclick = () => goProject(view, b.dataset.pid));
    const f = view.querySelector('[data-pid]'); f && f.focus();
  }
  function unmount() { if (W) stop(); closeMenu(); }

  function start(view, pid) {
    if (W) stop();
    localStorage.setItem(LS.last, pid);
    const layout = { ...DEF_LAYOUT, ...lsGet(LS.layout, {}) };
    W = { pid, view, layout, docs: new Map(), groups: [], ag: 0, out: [], timers: [], ro: [], disposers: [], info: null,
      tree: { children: new Map(), expanded: new Set(lsGet(LS.exp(pid), [])), sel: null, mode: 'files', pending: null, renaming: null, error: null },
      git: { files: {}, branch: null, on: false }, presence: { touched: {}, claims: {} }, files: null, filesAt: 0,
      term: { ws: null, list: [], active: null, seq: 0, queue: [] }, search: { q: '', case: false, word: false, regex: false, results: null, busy: false, collapsed: new Set() },
      dismissed: new Set(), allowed: new Set(), agentSig: '', mode: modeNow(), pane: PANES.includes(lsGet(LS.pane, '')) ? lsGet(LS.pane, '') : 'files', prevPane: null, layer: null, tabAgt: false };
    view.classList.add('ws-full');
    view.innerHTML = shell();
    W.root = view.querySelector('.ws');
    const mine = W; // every async step below checks it is still this workspace (not just the same project id)
    W.root.classList.toggle('cmp', W.mode === 'cmp'); W.root.classList.toggle('tab', W.mode === 'tab'); W.root.dataset.mp = W.pane;
    applyLayout();
    bindShell();
    renderSeg();
    if (window.visualViewport) { const vv = window.visualViewport; vv.addEventListener('resize', fitViewport); W.disposers.push(() => vv.removeEventListener('resize', fitViewport)); }
    fitViewport();
    renderAgents(); renderStatus(); renderPanel(); renderTop();
    log('Workspace opened: ' + pid);
    api('GET', `/api/ide/${pid}/info`).then(info => { if (W !== mine) return; W.info = info; W.git.branch = info.branch; W.git.on = info.git; renderTop(); renderStatus(); renderExplorerHead(); })
      .catch(e => { if (W === mine) log(e.message, true); });
    loadDir('').catch(() => {}).then(() => Promise.all([...mine.tree.expanded].map(d => loadDir(d).catch(e => { if (W === mine && isGone(e)) mine.tree.expanded.delete(d); }))))
      .then(() => { if (W === mine) renderTree(); }).catch(() => {});
    refreshGit(); refreshPresence();
    W.timers.push(setInterval(checkDisk, 3000), setInterval(() => { if (document.visibilityState === 'visible') { refreshGit(); refreshPresence(); refreshTree(); } }, 5000),
      setInterval(() => { renderAgents(); }, 2500));
    W.keyHandler = onKey; window.addEventListener('keydown', onKey, true);
    // editor groups come up once Monaco is ready
    const g0 = newGroup();
    loadMonaco().then(() => {
      if (W !== mine) return;
      W.root.classList.add('ready');
      initGroup(g0);
      const saved = lsGet(LS.tabs(pid), null);
      const restore = async () => {
        if (saved && saved.groups) {
          for (let gi = 0; gi < Math.min(2, saved.groups.length); gi++) {
            const sg = saved.groups[gi]; if (!sg.tabs || !sg.tabs.length) continue;
            const g = gi === 0 || W.mode === 'cmp' ? g0 : splitEditor(true); // no split on compact widths: one group holds all
            for (const p of sg.tabs) { await openFile(p, { group: g, background: true, quiet: true }).catch(() => {}); if (W !== mine) return; }
            const act = g.tabs.find(t => t.key === sg.active) || g.tabs[0]; if (act && (gi === 0 || W.mode !== 'cmp')) showTab(g, act.key);
          }
          W.ag = Math.min(saved.activeGroup || 0, W.groups.length - 1);
        }
        // unsaved edits of files that had no open tab (e.g. kept from a reload) come back as tabs too
        const lost = [];
        for (const p of Object.keys(stash[pid] || {})) { await openFile(p, { group: grp(), background: true, quiet: true }).catch(e => lost.push(p + ' (' + e.message + ')')); if (W !== mine) return; }
        if (lost.length) { log(`Unsaved edits could not be reopened for: ${lost.join(', ')}. They are kept; restore or recreate the file to get them back.`, true); toast(`Unsaved edits for ${lost.length} file${lost.length > 1 ? 's' : ''} could not be reopened. See the Output panel.`, true); }
        if (pendingOpen && pendingOpen.pid === pid) { const po = pendingOpen; pendingOpen = null; await openFile(po.path, { line: po.line }).catch(fail); }
        if (W !== mine) return;
        const g = grp(); if (g && !g.active && g.tabs.length) showTab(g, g.tabs[0].key);
        renderGroups();
      };
      restore();
    }).catch(e => { log(e.message, true); toast('The editor could not load: ' + e.message, true); });
    // a terminal starts with the workspace where one is on screen: the desktop panel, or the compact Terminal pane
    const termShown = W.mode === 'cmp' ? W.pane === 'terminal' && layout.bottomTab !== 'output' : layout.bottomOpen && layout.bottomTab === 'terminal';
    if (termShown) setTimeout(() => { if (W === mine) ensureTerminal(); }, 50);
  }
  function stop() {
    const w = W; if (!w) return;
    // keep unsaved edits (with the disk version they were made against) so leaving the page, switching project or
    // reloading never loses work
    const dirty = dirtyDocs(w); if (Object.keys(dirty).length) stash[w.pid] = { ...(stash[w.pid] || {}), ...dirty };
    persistStash();
    persistTabs();
    w.timers.forEach(clearInterval); w.ro.forEach(r => r.disconnect()); w.disposers.forEach(f => { try { f(); } catch {} });
    window.removeEventListener('keydown', w.keyHandler, true);
    for (const t of w.term.list) { try { t.term.dispose(); } catch {} }
    if (w.term.ws) { try { w.term.ws.onclose = null; w.term.ws.close(); } catch {} }
    for (const g of w.groups) { try { g.editor && g.editor.dispose(); } catch {} try { g.diff && g.diff.dispose(); } catch {} for (const t of g.tabs) if (t.original) try { t.original.dispose(); } catch {} }
    for (const d of w.docs.values()) { try { d.model.dispose(); } catch {} }
    w.layer = null; // leaving the page: its history entries stay as they are (going back must not re-enter it)
    closeMenu(); closeQuickOpen();
    W = null;
    if (w.view) { w.view.innerHTML = ''; w.view.classList.remove('ws-full'); }
  }

  function shell() {
    return `<div class="ws" tabindex="-1">
      <div class="ws-top"></div>
      <div class="ws-main">
        <section class="ws-side ws-explorer" aria-label="Explorer">
          <div class="ws-hd"><span class="lbl">Explorer</span><span class="ws-hacts"></span></div>
          <div class="ws-tree" role="tree" tabindex="0"></div>
        </section>
        <div class="ws-sp" data-sp="explorer" title="Drag to resize. Double-click to reset" role="separator" aria-orientation="vertical"></div>
        <section class="ws-center">
          <div class="ws-editors"></div>
          <div class="ws-sp h" data-sp="bottom" title="Drag to resize. Double-click to reset" role="separator" aria-orientation="horizontal"></div>
          <section class="ws-panel" aria-label="Panel">
            <div class="ws-ptabs" role="tablist"></div>
            <div class="ws-pbody">
              <div class="ws-pane" data-pane="terminal"><div class="ws-termhost"></div></div>
              <div class="ws-pane" data-pane="search"></div>
              <div class="ws-pane" data-pane="output"><div class="ws-output"></div></div>
            </div>
          </section>
        </section>
        <div class="ws-sp" data-sp="agents" title="Drag to resize. Double-click to reset" role="separator" aria-orientation="vertical"></div>
        <section class="ws-side ws-agents" aria-label="Agents">
          <div class="ws-hd"><span class="lbl">Agents</span><span class="cnt"></span><span class="ws-hacts">${ib('newAgent', 'plus', 'Start a new agent in this project')}${ib('toggleAgents', 'panel-right-close', 'Hide agents (Ctrl+Alt+B)', '', 'ws-nocmp')}</span></div>
          <div class="ws-alist"></div>
        </section>
      </div>
      <footer class="ws-status" role="status"></footer>
      <nav class="ws-seg" role="tablist" aria-label="Workspace views"></nav>
    </div>`;
  }
  // The persisted layout (W.layout) is the desktop one. Compact widths show one pane (W.pane) and ignore it; tablet
  // widths keep it except the agents panel, which opens over the editor on demand (W.tabAgt) instead.
  function applyLayout() {
    const L = W.layout, r = W.root, c = W.mode === 'cmp';
    r.style.setProperty('--ws-exp', L.explorer + 'px'); r.style.setProperty('--ws-agt', L.agents + 'px'); r.style.setProperty('--ws-bot', L.bottom + 'px');
    r.classList.toggle('no-exp', !c && !L.explorerOpen); r.classList.toggle('no-agt', !c && !(W.mode === 'tab' ? W.tabAgt : L.agentsOpen));
    r.classList.toggle('no-bot', !c && !L.bottomOpen); r.classList.toggle('bot-max', !c && L.bottomOpen && L.bottomMax);
    lsSet(LS.layout, L);
    renderTop();
  }
  // ---------------- width classes, compact panes and layers ----------------
  function applyMode() {
    if (!W) return; const was = W.mode, m = modeNow(); if (m === was) return;
    W.mode = m; const r = W.root;
    r.classList.toggle('cmp', m === 'cmp'); r.classList.toggle('tab', m === 'tab');
    closeMenu();
    if (m === 'cmp' && W.groups.length > 1) joinGroups(true); // no split editors on compact widths
    if (was === 'cmp' && W.pane === 'search') { W.layout.bottomTab = 'search'; } // the search carries on in the desktop panel
    if (was === 'cmp') { const l = W.layer; W.layer = null; if (l && history.state && history.state.wsLayer === l) history.back(); }
    if (m === 'cmp' && W.pane === 'search') W.pane = W.prevPane || 'editor';
    r.dataset.mp = W.pane;
    applyLayout(); updateEditorOptions(); renderExplorerHead(); renderTree(); renderPanel(); renderGroups(); renderSeg(); fitViewport();
    W.agentSig = ''; renderAgents();
    for (const t of W.term.list) { try { t.term.options.fontSize = termFont(); } catch {} }
    if (m === 'cmp' && W.pane === 'terminal') ensureTerminal(); else fitTerms();
    if (QO) QO.input.focus();
  }
  MQC.addEventListener('change', applyMode); MQT.addEventListener('change', applyMode); MQW.addEventListener('change', applyMode);
  // Compact panes. Switching keeps everything alive (editors, models, terminals): panes are only hidden.
  function setPane(p, o = {}) {
    if (!W) return; const from = W.pane; if (p === from && !o.force) return;
    if (from === 'editor') saveViews();
    if (from === 'search' && p !== 'search') leaveLayer('search');
    if (p === 'search' && from !== 'search') W.prevPane = from;
    W.pane = p; W.root.dataset.mp = p; if (p !== 'search') lsSet(LS.pane, p);
    renderSeg(); renderStatus();
    if (p === 'editor') requestAnimationFrame(() => { if (!W || W.pane !== 'editor') return; restoreViews(); });
    if (p === 'terminal' || p === 'search') { renderPanel(); if (p === 'terminal' && ptab() === 'terminal' && !o.noEnsure) ensureTerminal(); fitTerms(); }
    if (p === 'files') { const s = W.tree.sel && W.root.querySelector(`.ws-tree .ws-row[data-path="${CSS.escape(W.tree.sel)}"]`); s && s.scrollIntoView({ block: 'nearest' }); }
  }
  // cursor and scroll of what each group shows, kept while the editor pane is hidden
  function saveViews() { for (const g of W.groups) { const t = g.tabs.find(x => x.key === g.active); if (t && t.kind === 'file' && g.editor && g.editor.getModel()) g.views[t.key] = g.editor.saveViewState(); } }
  function restoreViews() { for (const g of W.groups) { const t = g.tabs.find(x => x.key === g.active); if (!g.editor) continue; g.editor.layout(); if (t && t.kind === 'file' && g.views[t.key] && g.editor.getModel()) g.editor.restoreViewState(g.views[t.key]); if (g.diff && t && t.kind === 'diff') g.diff.layout(); } }
  function renderSeg() {
    if (!W || W.mode !== 'cmp') return; const el = W.root.querySelector('.ws-seg'); if (!el) return; // hidden on wider screens: applyMode renders it on entry
    const n = liveAgents().length, dirty = [...W.docs.values()].some(d => !d.deleted && isDirty(d)), tn = W.term.list.length;
    const items = [['files', 'folder', 'Files', ''], ['editor', 'file-code', 'Editor', dirty ? '<i class="ws-segdot" title="Unsaved changes"></i><span class="ws-sr">, unsaved changes</span>' : ''],
      ['terminal', 'terminal', 'Terminal', tn > 1 ? `<b class="ws-segn">${tn}</b>` : ''], ['agents', 'bot', 'Agents', n ? `<b class="ws-segn" title="${n} live agent${n === 1 ? '' : 's'}">${n}</b>` : '']];
    const cur = W.pane === 'search' ? W.prevPane : W.pane;
    const h = items.map(([k, icon, label, extra]) => `<button type="button" class="ws-segb ${cur === k ? 'on' : ''}" role="tab" aria-selected="${cur === k}" data-w="pane" data-pane="${k}">${ic(icon, 20)}<span>${label}</span>${extra}</button>`).join('');
    if (W.segHtml !== h) { W.segHtml = h; el.innerHTML = h; }
  }
  // Full-screen layers on compact widths (search, go to file) get a history entry, so Back and the back gesture close them.
  function pushLayer(name) {
    if (W.layer === name) return;
    if (W.layer && history.state && history.state.wsLayer) history.replaceState({ ...history.state, wsLayer: name }, ''); else history.pushState({ wsLayer: name }, '');
    W.layer = name;
  }
  function leaveLayer(name) { if (!W || W.layer !== name) return; W.layer = null; if (history.state && history.state.wsLayer === name) history.back(); }
  window.addEventListener('popstate', () => {
    if (!W || !W.layer || (history.state && history.state.wsLayer === W.layer)) return;
    const l = W.layer; W.layer = null;
    if (l === 'search' && W.pane === 'search') setPane(W.prevPane || 'editor'); else if (l === 'qo') closeQuickOpen();
  });
  // On phones the software keyboard shrinks the visual viewport: size the workspace to what is visible, and give the
  // editor the room the pane switcher took while the keyboard is up.
  function fitViewport() {
    if (!W) return; const r = W.root, vv = window.visualViewport, bar = document.getElementById('mbar');
    if (W.mode !== 'cmp' || !vv || !bar || !bar.offsetHeight) { r.style.removeProperty('--ws-h'); r.classList.remove('kb'); return; }
    r.style.setProperty('--ws-h', Math.max(200, Math.round(vv.height - bar.offsetHeight)) + 'px');
    r.classList.toggle('kb', vv.height < window.innerHeight * 0.78 && !!document.activeElement && !!document.activeElement.closest('.ws'));
  }
  const ptab = () => !cmp() ? W.layout.bottomTab : W.pane === 'search' ? 'search' : W.layout.bottomTab === 'search' ? 'terminal' : W.layout.bottomTab;
  function toggle(which, on) {
    if (W.mode === 'cmp') { // panes stand in for the panels
      const target = { explorer: 'files', bottom: 'terminal', agents: 'agents' }[which];
      const show = on == null ? W.pane !== target : on;
      if (show) setPane(target); else if (W.pane === target) setPane('editor');
      if (show && which === 'explorer') W.root.querySelector('.ws-tree').focus({ preventScroll: true });
      return;
    }
    if (which === 'agents' && W.mode === 'tab') { W.tabAgt = on == null ? !W.tabAgt : on; applyLayout(); return; }
    const k = which + 'Open'; W.layout[k] = on == null ? !W.layout[k] : on; applyLayout();
    if (which === 'bottom' && W.layout.bottomOpen) { renderPanel(); if (W.layout.bottomTab === 'terminal') ensureTerminal(); }
    if (which === 'bottom' && !W.layout.bottomOpen) focusEditor();
    if (which === 'explorer' && W.layout.explorerOpen) W.root.querySelector('.ws-tree').focus();
  }

  // ---------------- top bar ----------------
  function renderTop() {
    if (!W) return; const el = W.root.querySelector('.ws-top'); const p = typeof projById === 'function' ? projById(W.pid) : null; const L = W.layout;
    const agtOpen = W.mode === 'tab' ? W.tabAgt : L.agentsOpen;
    // compact widths: Go to file, search (outside the editor) or undo / redo / save (in the editor), and More
    el.innerHTML = `<button class="ws-proj" data-w="projMenu" title="Switch project">${p ? `<i class="sq" style="--c:${esc(p.color || 'var(--status-idle)')}"></i>` : ''}<b>${esc(p ? p.name : W.pid)}</b>${ic('chevron-down', 13)}</button>
      <button class="ws-scope" data-w="scope" title="${esc(W.info ? `You are editing the main folder, ${W.info.root}. Show worktrees` : 'Show worktrees')}">${ic('folder', 13)}<span>Main folder</span>${W.git.branch ? `<span class="mono">${esc(W.git.branch)}</span>` : ''}${ic('chevron-down', 12)}</button>
      <span class="ws-root mono ws-nocmp" title="${esc(W.info ? W.info.root : '')}">${esc(W.info ? W.info.root : '')}</span>
      <button class="ws-goto ws-nocmp" data-w="quickOpen" title="Go to a file by name (Ctrl+P)">${ic('search', 13)}<span>Go to file</span>${kbd('Ctrl+P')}</button>
      <span class="grow"></span>
      ${ib('quickOpen', 'search', 'Go to file', '', 'ws-cmp-only')}
      ${ib('search', 'text-search', 'Search in files (Ctrl+Shift+F)', '', 'ws-noed')}
      ${ib('undo', 'undo-2', 'Undo', '', 'ws-cmp-only ws-edonly')}${ib('redo', 'redo-2', 'Redo', '', 'ws-cmp-only ws-edonly')}${ib('save', 'save', 'Save', '', 'ws-cmp-only ws-edonly')}
      ${ib('split', 'columns-2', W.groups.length > 1 ? 'Join editors' : 'Split editor (Ctrl+\\)', W.groups.length > 1 ? 'aria-pressed="true"' : '', 'ws-nocmp')}
      <span class="ws-vsep ws-nocmp"></span>
      ${ib('toggleExplorer', L.explorerOpen ? 'panel-left' : 'panel-left-open', (L.explorerOpen ? 'Hide' : 'Show') + ' explorer (Ctrl+B)', `aria-pressed="${L.explorerOpen}"`, 'ws-nocmp')}
      ${ib('toggleBottom', 'panel-bottom', (L.bottomOpen ? 'Hide' : 'Show') + ' panel (Ctrl+J)', `aria-pressed="${L.bottomOpen}"`, 'ws-nocmp')}
      ${ib('toggleAgents', 'panel-right', (agtOpen ? 'Hide' : 'Show') + ' agents (Ctrl+Alt+B)', `aria-pressed="${agtOpen}"`, 'ws-nocmp')}
      ${ib('wsMenu', 'ellipsis', 'More workspace options')}`;
    renderSaveState();
  }
  // the compact Save button: enabled only with unsaved changes in the shown file
  function renderSaveState() {
    const b = W && W.mode === 'cmp' && W.root.querySelector('.ws-top [data-w=save]'); if (!b) return; // compact only (renderTop runs on entry)
    const d = activeDoc(); const on = !!d && !d.deleted && isDirty(d);
    b.disabled = !on; b.title = on ? 'Save' : 'Saved'; b.setAttribute('aria-label', on ? 'Save' : 'No unsaved changes');
    for (const u of W.root.querySelectorAll('.ws-top [data-w=undo], .ws-top [data-w=redo]')) u.disabled = !d || !!d.deleted;
  }

  // ---------------- event wiring ----------------
  function bindShell() {
    const r = W.root;
    r.addEventListener('click', e => {
      const b = e.target.closest('[data-w]'); if (!b || !r.contains(b)) return;
      const fn = UI[b.dataset.w]; if (fn) { e.preventDefault(); fn(b, e); }
    });
    // splitters
    r.querySelectorAll('.ws-sp[data-sp]').forEach(sp => {
      const which = sp.dataset.sp;
      sp.addEventListener('dblclick', () => { W.layout[which] = DEF_LAYOUT[which]; applyLayout(); });
      sp.addEventListener('pointerdown', e => {
        if (e.button !== 0) return; e.preventDefault(); sp.setPointerCapture(e.pointerId); sp.classList.add('drag'); r.classList.add('dragging', which === 'bottom' ? 'rs-row' : 'rs-col');
        const startX = e.clientX, startY = e.clientY, start = W.layout[which];
        const main = r.querySelector('.ws-main').getBoundingClientRect(), center = r.querySelector('.ws-center').getBoundingClientRect();
        const move = ev => {
          let v;
          if (which === 'explorer') v = start + ev.clientX - startX; else if (which === 'agents') v = start - (ev.clientX - startX); else v = start - (ev.clientY - startY);
          const max = which === 'bottom' ? center.height - 80 : main.width * 0.45;
          if (v < 90) { if (W.layout[which + 'Open']) { W.layout[which + 'Open'] = false; applyLayout(); } return; }
          if (!W.layout[which + 'Open']) W.layout[which + 'Open'] = true;
          W.layout[which] = Math.round(Math.max(which === 'bottom' ? 100 : 160, Math.min(max, v))); applyLayout();
        };
        const up = () => { sp.removeEventListener('pointermove', move); sp.removeEventListener('pointerup', up); sp.classList.remove('drag'); r.classList.remove('dragging', 'rs-row', 'rs-col'); if (which === 'bottom') fitTerms(); if (W.layout.bottomOpen && which === 'bottom') renderPanel(); };
        sp.addEventListener('pointermove', move); sp.addEventListener('pointerup', up);
      });
      sp.tabIndex = 0;
      sp.addEventListener('keydown', e => {
        const d = { ArrowLeft: -16, ArrowRight: 16, ArrowUp: 16, ArrowDown: -16 }[e.key]; if (!d) return; e.preventDefault();
        const sign = which === 'explorer' ? 1 : which === 'agents' ? -1 : 1; const dd = which === 'bottom' ? (e.key === 'ArrowUp' ? 16 : e.key === 'ArrowDown' ? -16 : 0) : d * sign;
        W.layout[which] = Math.max(100, W.layout[which] + dd); applyLayout();
      });
    });
    // explorer interactions
    const tree = r.querySelector('.ws-tree');
    tree.addEventListener('click', e => {
      const row = e.target.closest('.ws-row'); if (!row || e.target.closest('input')) return;
      const p = row.dataset.path; W.tree.sel = p; tree.focus({ preventScroll: true });
      if (row.dataset.kind === 'change') { openDiff(p); return; }
      if (row.dataset.dir === '1') toggleDir(p); else openFile(p).catch(fail);
      renderTreeSel();
    });
    tree.addEventListener('dblclick', e => { const row = e.target.closest('.ws-row'); if (row && row.dataset.kind === 'change' && !W.git.files[row.dataset.path]?.startsWith('D')) openFile(row.dataset.path).catch(fail); });
    tree.addEventListener('contextmenu', e => { e.preventDefault(); const row = e.target.closest('.ws-row'); treeMenu(row ? row.dataset.path : '', row ? row.dataset.dir === '1' : true, e.clientX, e.clientY); });
    longPress(tree, '.ws-row[data-path]', (row, x, y) => treeMenu(row.dataset.path, row.dataset.dir === '1', x, y));
    tree.addEventListener('keydown', treeKey);
    tree.addEventListener('dragstart', e => { const row = e.target.closest('.ws-row[data-path]'); if (!row) return; e.dataTransfer.setData('text/x-ws-path', row.dataset.path); e.dataTransfer.effectAllowed = 'move'; });
    tree.addEventListener('dragover', e => {
      if (![...e.dataTransfer.types].includes('text/x-ws-path')) return; e.preventDefault();
      tree.querySelectorAll('.drop').forEach(x => x.classList.remove('drop'));
      const row = e.target.closest('.ws-row'); const target = row ? (row.dataset.dir === '1' ? row : tree.querySelector(`.ws-row[data-path="${CSS.escape(dirOf(row.dataset.path))}"]`)) : null;
      (target || tree).classList.add('drop');
    });
    tree.addEventListener('dragleave', e => { if (!tree.contains(e.relatedTarget)) tree.querySelectorAll('.drop').forEach(x => x.classList.remove('drop')), tree.classList.remove('drop'); });
    tree.addEventListener('drop', e => {
      const src = e.dataTransfer.getData('text/x-ws-path'); tree.querySelectorAll('.drop').forEach(x => x.classList.remove('drop')); tree.classList.remove('drop');
      if (!src) return; e.preventDefault();
      const row = e.target.closest('.ws-row'); const dest = row ? (row.dataset.dir === '1' ? row.dataset.path : dirOf(row.dataset.path)) : '';
      if (dest === dirOf(src) || dest === src || dest.startsWith(src + '/')) return;
      movePath(src, join(dest, base(src)));
    });
    // agents panel
    r.querySelector('.ws-alist').addEventListener('click', e => {
      const f = e.target.closest('[data-open]'); if (f) { openFile(f.dataset.open).catch(fail); return; }
    });
    renderExplorerHead();
    // resize observer for terminals
    const ro = new ResizeObserver(() => fitTerms()); ro.observe(r.querySelector('.ws-termhost')); W.ro.push(ro);
  }
  const UI = {
    projMenu(b) {
      const r = b.getBoundingClientRect(); const ps = (S.state && S.state.projects || []).filter(p => p.root);
      ctxMenu(r.left, r.bottom + 2, ps.map(p => ({ label: p.name + (p.id === W.pid ? '  (current)' : ''), icon: 'folder', disabled: p.id === W.pid, run: () => switchProject(p.id) })), 'Switch project');
    },
    scope() { worktreesModal(); }, allowWt(b) { W.allowed.add(b.dataset.wt); renderGroups(); },
    quickOpen() { quickOpen(); }, search() { openSearch(); }, split() { W.groups.length > 1 ? joinGroups() : splitEditor(); },
    toggleExplorer() { toggle('explorer'); }, toggleBottom() { toggle('bottom'); }, toggleAgents() { toggle('agents'); },
    wsMenu(b) { const r = b.getBoundingClientRect(); ctxMenu(r.right - 240, r.bottom + 2, wsMenuItems(), 'Workspace'); },
    // compact widths
    pane(b) { setPane(b.dataset.pane); },
    paneFiles() { setPane('files'); },
    undo() { edCmd('undo'); }, redo() { edCmd('redo'); }, save() { const d = activeDoc(); d && saveDoc(d); },
    explorerMore() { ctxMenu(0, 0, explorerItems(), W.tree.mode === 'changes' ? 'Changes' : 'Files'); },
    closeSearch() { setPane(W.prevPane || 'editor'); },
    closeQO() { closeQuickOpen(); },
    newFile() { startCreate(targetDir(), false); }, newFolder() { startCreate(targetDir(), true); },
    refresh() { refreshTree(true); refreshGit(); W.files = null; },
    collapse() { W.tree.expanded.clear(); persistExp(); renderTree(); },
    changes() { W.tree.mode = W.tree.mode === 'changes' ? 'files' : 'changes'; renderExplorerHead(); renderTree(); },
    hidden() { prefs.showIgnored = !prefs.showIgnored; savePrefs(); W.tree.children.clear(); renderExplorerHead(); refreshTree(true); },
    newAgent() { launchFor(''); },
    ptab(b) { showPanelTab(b.dataset.tab); },
    newTerm() { newTerminal(); }, killTerm() { killTerminal(W.term.active); },
    term(b) { activateTerminal(b.dataset.id); },
    termClose(b, e) { e.stopPropagation(); killTerminal(b.dataset.id); },
    maxPanel() { W.layout.bottomMax = !W.layout.bottomMax; applyLayout(); renderPanel(); fitTerms(); },
    closePanel() { toggle('bottom', false); },
    clearOutput() { W.out = []; renderOutput(); },
    sopt(b) { W.search[b.dataset.opt] = !W.search[b.dataset.opt]; renderSearch(); runSearch(); },
    sfile(b) { const f = b.dataset.file; W.search.collapsed.has(f) ? W.search.collapsed.delete(f) : W.search.collapsed.add(f); renderSearchResults(); },
    shit(b) { openFile(b.dataset.file, { line: +b.dataset.line, col: +b.dataset.col + 1, len: +b.dataset.len }).catch(fail); },
    gotoLine() { const g = grp(); g && g.editor && (g.editor.focus(), g.editor.trigger('ws', 'editor.action.gotoLine')); },
    eol() { const d = activeDoc(); if (!d) return; const m = window.monaco; d.model.setEOL(d.model.getEOL() === '\r\n' ? m.editor.EndOfLineSequence.LF : m.editor.EndOfLineSequence.CRLF); renderStatus(); renderGroups(); },
    autoSave() { prefs.autoSave = !prefs.autoSave; savePrefs(); renderStatus(); toast('Auto save ' + (prefs.autoSave ? 'on' : 'off')); },
    minimap() { toggleMinimap(); },
    branch() { W.tree.mode = 'changes'; toggle('explorer', true); renderExplorerHead(); renderTree(); },
    fileAgents() { toggle('agents', true); },
    tabClose(b, e) { e.stopPropagation(); const g = W.groups[+b.dataset.g]; closeTab(g, b.dataset.key); },
    tab(b) { const g = W.groups[+b.dataset.g]; W.ag = +b.dataset.g; showTab(g, b.dataset.key); focusEditor(); },
    bannerChat(b) { location.hash = '#/chat/' + b.dataset.sid; },
    bannerMsg(b) { if (typeof messageModal === 'function') messageModal(b.dataset.sid); },
    bannerHide(b) { W.dismissed.add(b.dataset.key); renderGroups(); },
    reloadDisk(b) { const d = W.docs.get(b.dataset.path); d && reloadDoc(d, true); },
    keepMine(b) { const d = W.docs.get(b.dataset.path); if (d) { d.diskChanged = false; d.keepMine = true; renderGroups(); } },
    diffDisk(b) { openDiff(b.dataset.path); },
    agentMsg(b) { if (typeof messageModal === 'function') messageModal(b.dataset.sid); },
    agentSend(b) { sendSelection({ sid: b.dataset.sid }); },
    sendSel() { sendSelection(); }, explain() { sendSelection({ explain: true }); },
    openPick() { quickOpen(); },
    startSearch() { openSearch(); }, startTerm() { toggle('bottom', true); showPanelTab('terminal'); },
  };

  // run a Monaco command on the editor that is showing (undo, redo, find…)
  function edCmd(id) {
    const ed = activeEditor(); if (!ed) return toast('Open a file first', true);
    const quiet = id === 'undo' || id === 'redo';
    if (!quiet && W.mode === 'cmp' && W.pane !== 'editor') { setPane('editor'); requestAnimationFrame(() => { ed.layout(); ed.focus(); ed.trigger('ws', id, null); }); return; }
    if (!quiet) ed.focus(); ed.trigger('ws', id, null); renderSaveState();
  }
  // the explorer's secondary actions (compact widths: in a sheet behind the header's More button)
  function explorerItems() {
    const files = W.tree.mode === 'files';
    return [
      ...(files ? [{ label: 'New file…', icon: 'file-plus', run: () => startCreate(targetDir(), false) }, { label: 'New folder…', icon: 'folder-plus', run: () => startCreate(targetDir(), true) }, { sep: 1 }] : []),
      { label: 'Refresh', icon: 'refresh-cw', run: () => UI.refresh() },
      ...(files ? [{ label: 'Collapse folders', icon: 'chevrons-down-up', run: () => UI.collapse() }, { label: (prefs.showIgnored ? 'Hide' : 'Show') + ' .git and node_modules', icon: prefs.showIgnored ? 'eye-off' : 'eye', run: () => UI.hidden() }] : []),
      ...(W.git.on ? [{ sep: 1 }, { label: files ? 'Show changed files' : 'Show all files', icon: files ? 'git-compare' : 'list-tree', run: () => UI.changes() }] : []),
    ];
  }

  // ---------------- explorer ----------------
  function renderExplorerHead() {
    if (!W) return; const h = W.root.querySelector('.ws-explorer .ws-hacts'); const n = Object.keys(W.git.files).length;
    h.innerHTML = (W.tree.mode === 'files' ? ib('newFile', 'file-plus', 'New file') + ib('newFolder', 'folder-plus', 'New folder') + ib('refresh', 'refresh-cw', 'Refresh', '', 'ws-nocmp') + ib('collapse', 'chevrons-down-up', 'Collapse folders', '', 'ws-nocmp')
      + ib('hidden', prefs.showIgnored ? 'eye' : 'eye-off', prefs.showIgnored ? 'Hide .git and node_modules' : 'Show .git and node_modules', '', 'ws-nocmp') : ib('refresh', 'refresh-cw', 'Refresh'))
      + (W.git.on ? `<button class="iconbtn ws-ib ${W.tree.mode === 'changes' ? 'on' : ''}" data-w="changes" title="${W.tree.mode === 'changes' ? 'Back to all files' : 'Show changed files (git)'}" aria-label="${W.tree.mode === 'changes' ? 'Back to all files' : 'Show changed files'}" aria-pressed="${W.tree.mode === 'changes'}">${ic('git-compare', 15)}${n ? `<b class="ws-badge">${n > 99 ? '99+' : n}</b>` : ''}</button>` : '')
      + ib('toggleExplorer', 'panel-left-close', 'Hide explorer (Ctrl+B)', '', 'ws-nocmp') + ib('explorerMore', 'ellipsis', 'More file actions', '', 'ws-cmp-only');
    W.root.querySelector('.ws-explorer .lbl').textContent = W.tree.mode === 'changes' ? 'Changes' : 'Explorer';
  }
  // results land only in the workspace that asked (a project switch while the request runs drops them)
  async function loadDir(dir) {
    const mine = W; if (!mine) throw new Error('Workspace closed');
    let r;
    try { r = await api('GET', `/api/ide/${mine.pid}/tree?path=${encodeURIComponent(dir)}${prefs.showIgnored ? '&all=1' : ''}`); }
    catch (e) { if (W === mine && dir === '') mine.tree.error = e.message; throw e; }
    if (W !== mine) throw new Error('Workspace closed');
    if (dir === '') mine.tree.error = null;
    mine.tree.children.set(dir, r.entries); return r.entries;
  }
  // only "this folder is gone" removes a folder from the tree; a network error, a restart or a refusal keeps it
  const isGone = e => /^Folder not found|^That is a folder|ENOTDIR/.test(e && e.message || '');
  async function toggleDir(p, open) {
    const mine = W, T = W.tree; const isOpen = T.expanded.has(p);
    if (open === false || (open == null && isOpen)) { T.expanded.delete(p); persistExp(); renderTree(); return; }
    T.expanded.add(p); persistExp();
    if (!T.children.has(p)) { try { await loadDir(p); } catch (e) { if (W !== mine) return; T.expanded.delete(p); fail(e); } }
    if (W === mine) renderTree();
  }
  const persistExp = () => W && lsSet(LS.exp(W.pid), [...W.tree.expanded].slice(0, 200));
  async function refreshTree(force) {
    if (!W || W.tree.pending || W.tree.renaming) return;
    const dirs = ['', ...[...W.tree.expanded].filter(d => !d.split('/').some((_, i, a) => !W.tree.expanded.has(a.slice(0, i).join('/')) && i > 0))].slice(0, 60);
    const mine = W; const errBefore = W.tree.error;
    const before = JSON.stringify([...W.tree.children.entries()]);
    await Promise.all(dirs.map(d => loadDir(d).catch(e => { if (W === mine && d && isGone(e)) { mine.tree.children.delete(d); mine.tree.expanded.delete(d); } })));
    if (W !== mine) return;
    if (force || W.tree.error !== errBefore || JSON.stringify([...W.tree.children.entries()]) !== before) { renderTree(); W.files = null; }
  }
  function rowsFor() {
    const T = W.tree, out = [];
    const walk = (dir, depth) => {
      const ents = T.children.get(dir);
      if (T.pending && T.pending.parent === dir) out.push({ pending: true, dir: T.pending.dir, depth });
      if (!ents) { if (dir && T.expanded.has(dir)) out.push({ loading: true, depth }); return; }
      for (const e of ents) { out.push({ ...e, depth }); if (e.dir && T.expanded.has(e.path)) walk(e.path, depth + 1); }
    };
    walk('', 0); return out;
  }
  const GIT_LABEL = { M: 'Modified', A: 'Added', D: 'Deleted', U: 'Untracked', R: 'Renamed', C: 'Conflict' };
  function rollups() {
    const gd = new Map(), pd = new Set();
    for (const [f, c] of Object.entries(W.git.files)) { let d = dirOf(f); while (d) { if (!gd.has(d) || c === 'C') gd.set(d, c); d = dirOf(d); } }
    for (const f of Object.keys(W.presence.touched)) { let d = dirOf(f); while (d) { pd.add(d); d = dirOf(d); } }
    return { gd, pd };
  }
  function decor(path, dir, roll) {
    let h = '';
    const t = W.presence.touched[path], c = W.presence.claims[path];
    if (t && t.length) { const live = t.some(x => x.state === 'working'); h += `<i class="ws-pres ${live ? 'ws-live' : ''}" title="${esc(t.map(x => `${x.name} (${stateOf(x.state)[0].toLowerCase()}) edited this recently${x.worktree ? ' in its worktree' : ''}`).join('\n'))}"></i>`; }
    else if (dir && roll.pd.has(path)) h += `<i class="ws-pres dim" title="An agent edited files in here recently"></i>`;
    if (c) h += `<span class="ws-lock ${c.live ? '' : 'stale'}" title="${esc(`Claimed by ${c.name}${c.note ? ': ' + c.note : ''}${c.live ? '' : ' (agent no longer running)'}`)}">${ic('lock', 11)}</span>`;
    const g = dir ? roll.gd.get(path) : W.git.files[path];
    if (g) h += dir ? `<i class="ws-gdot g-${g}" title="Contains changes"></i>` : `<span class="ws-g g-${g}" title="${GIT_LABEL[g] || g}">${g}</span>`;
    return h;
  }
  function fileIcon(name) { return /\.(png|jpe?g|gif|svg|ico|webp|bmp)$/i.test(name) ? 'image' : /\.(md|txt|rst)$/i.test(name) ? 'file-text' : /\.[a-z0-9]+$/i.test(name) ? 'file-code' : 'file'; }
  function renderTree() {
    if (!W) return; const el = W.root.querySelector('.ws-tree'); const T = W.tree; const roll = rollups();
    const activePath = (activeDoc() || {}).path;
    if (T.mode === 'changes') {
      const files = Object.entries(W.git.files).sort((a, b) => a[0].localeCompare(b[0]));
      el.innerHTML = files.length ? files.map(([f, c]) => `<div class="ws-row ${f === T.sel ? 'sel' : ''} ${f === activePath ? 'on' : ''}" role="treeitem" tabindex="-1" data-path="${esc(f)}" data-kind="change" title="${esc(f)}\nClick: compare with HEAD · Double-click: open">
          <span class="ws-ri">${ic(fileIcon(f), 14)}</span><span class="nm g-${c}">${esc(base(f))}</span><span class="ws-dir">${esc(dirOf(f))}</span><span class="ws-dec">${decor(f, false, roll)}</span></div>`).join('')
        : `<div class="ws-hint">No uncommitted changes${W.git.branch ? ` on <b>${esc(W.git.branch)}</b>` : ''}.<br><span class="faint">Committing from the workspace is coming next; for now use the terminal or an agent.</span></div>`;
      return;
    }
    const rows = rowsFor();
    const err = T.error ? `<div class="ws-hint err">${esc(T.error)}</div>` : '';
    if (!T.children.has('')) { el.innerHTML = err || `<div class="ws-hint faint">Loading…</div>`; return; }
    if (!rows.length) { el.innerHTML = err + `<div class="ws-hint">This folder is empty.<br><button class="btn sm" data-w="newFile">${ic('file-plus', 13)} New file</button></div>`; return; }
    el.innerHTML = err + rows.map(r => {
      const pad = `style="--d:${r.depth}"`;
      if (r.pending) return `<div class="ws-row edit" ${pad}><span class="ws-ri">${ic(r.dir ? 'folder' : 'file', 14)}</span><input class="ws-inline" data-inline="create" spellcheck="false" aria-label="${r.dir ? 'Folder' : 'File'} name" placeholder="${r.dir ? 'folder name' : 'file name (folders with /)'}"></div>`;
      if (r.loading) return `<div class="ws-row faint" ${pad}><span class="ws-ri"></span><span class="nm">Loading…</span></div>`;
      const open = r.dir && T.expanded.has(r.path);
      const name = T.renaming === r.path ? `<input class="ws-inline" data-inline="rename" spellcheck="false" aria-label="New name" value="${esc(r.name)}">` : `<span class="nm ${W.git.files[r.path] ? 'g-' + W.git.files[r.path] : ''}">${esc(r.name)}</span>`;
      return `<div class="ws-row ${r.path === T.sel ? 'sel' : ''} ${r.path === activePath ? 'on' : ''}" role="treeitem" ${r.dir ? `aria-expanded="${open}"` : ''} tabindex="-1" draggable="${W.mode !== 'cmp'}" data-path="${esc(r.path)}" data-dir="${r.dir ? 1 : 0}" ${pad} title="${esc(r.path)}">
        <span class="ws-chev">${r.dir ? ic(open ? 'chevron-down' : 'chevron-right', 13) : ''}</span><span class="ws-ri ${r.dir ? 'ws-fold' : ''}">${ic(r.dir ? (open ? 'folder-open' : 'folder') : fileIcon(r.name), 14)}</span>${name}<span class="ws-dec">${decor(r.path, r.dir, roll)}</span></div>`;
    }).join('');
    const inp = el.querySelector('.ws-inline');
    if (inp) {
      inp.focus(); if (inp.dataset.inline === 'rename') { const dot = inp.value.lastIndexOf('.'); inp.setSelectionRange(0, dot > 0 ? dot : inp.value.length); }
      let done = false;
      const commit = ok => { if (done) return; done = true; const v = inp.value.trim(); if (inp.dataset.inline === 'create') finishCreate(ok ? v : ''); else finishRename(ok ? v : ''); };
      inp.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Enter') { e.preventDefault(); commit(true); } else if (e.key === 'Escape') { e.preventDefault(); commit(false); } });
      inp.addEventListener('blur', () => commit(true));
    }
  }
  function renderTreeSel() { if (!W) return; W.root.querySelectorAll('.ws-tree .ws-row').forEach(r => r.classList.toggle('sel', r.dataset.path === W.tree.sel)); }
  function targetDir() { const s = W.tree.sel; if (!s) return ''; const row = W.root.querySelector(`.ws-tree .ws-row[data-path="${CSS.escape(s)}"]`); return row && row.dataset.dir === '1' ? s : dirOf(s); }
  function treeKey(e) {
    if (e.target.closest('input')) return;
    const rows = [...W.root.querySelectorAll('.ws-tree .ws-row[data-path]')]; if (!rows.length) return;
    let i = rows.findIndex(r => r.dataset.path === W.tree.sel); const cur = rows[i];
    const go = j => { j = Math.max(0, Math.min(rows.length - 1, j)); W.tree.sel = rows[j].dataset.path; renderTreeSel(); rows[j].scrollIntoView({ block: 'nearest' }); };
    if (e.key === 'ArrowDown') { e.preventDefault(); go(i + 1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); go(i < 0 ? 0 : i - 1); }
    else if (e.key === 'Home') { e.preventDefault(); go(0); } else if (e.key === 'End') { e.preventDefault(); go(rows.length - 1); }
    else if (!cur) return;
    else if (e.key === 'ArrowRight' && cur.dataset.dir === '1') { e.preventDefault(); if (!W.tree.expanded.has(cur.dataset.path)) toggleDir(cur.dataset.path, true); else go(i + 1); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); if (cur.dataset.dir === '1' && W.tree.expanded.has(cur.dataset.path)) toggleDir(cur.dataset.path, false); else { const pi = rows.findIndex(r => r.dataset.path === dirOf(cur.dataset.path)); if (pi >= 0) go(pi); } }
    else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); cur.click(); }
    else if (e.key === 'F2') { e.preventDefault(); startRename(cur.dataset.path); }
    else if (e.key === 'Delete') { e.preventDefault(); deletePath(cur.dataset.path, cur.dataset.dir === '1'); }
  }
  function treeMenu(p, isDir, x, y) {
    if (W.tree.mode === 'changes') {
      if (!p) return;
      return ctxMenu(x, y, [{ label: 'Compare with HEAD', icon: 'git-compare', run: () => openDiff(p) }, { label: 'Open file', icon: 'file', disabled: W.git.files[p] === 'D', run: () => openFile(p).catch(fail) },
        { sep: 1 }, { label: 'Copy relative path', icon: 'copy', run: () => copy(p) }], base(p));
    }
    W.tree.sel = p || null; renderTreeSel();
    const dir = isDir ? p : dirOf(p); const c = cmp();
    const items = [{ label: 'New file…', icon: 'file-plus', run: () => startCreate(dir, false) }, { label: 'New folder…', icon: 'folder-plus', run: () => startCreate(dir, true) }];
    if (p) {
      // no "Open to the side" on compact widths (no split editors there)
      if (!isDir) items.unshift({ label: 'Open', icon: 'file', run: () => openFile(p).catch(fail) }, ...(c ? [] : [{ label: 'Open to the side', icon: 'columns-2', run: () => openFile(p, { side: true }).catch(fail) }]), ...(W.git.files[p] ? [{ label: 'Compare with HEAD', icon: 'git-compare', run: () => openDiff(p) }] : []), { sep: 1 });
      items.push({ sep: 1 }, { label: 'Rename…', icon: 'pencil', keys: 'F2', run: () => startRename(p) },
        // touch has no drag and drop: moving gets its own dialog
        ...(c ? [{ label: 'Move to folder…', icon: 'folder-input', run: () => moveDialog(p) }] : []),
        { label: 'Delete', icon: 'trash-2', keys: 'Delete', danger: true, run: () => deletePath(p, isDir) },
        { sep: 1 }, { label: 'Copy relative path', icon: 'copy', run: () => copy(p) }, { label: 'Copy full path', icon: 'copy', run: () => copy(fullPath(p)) });
      if (isDir) items.push({ label: 'Open terminal here', icon: 'terminal', run: () => newTerminal(p) });
    } else items.push({ sep: 1 }, { label: 'Refresh', icon: 'refresh-cw', run: () => refreshTree(true) });
    ctxMenu(x, y, items, p ? base(p) : 'Files');
  }
  function moveDialog(p) {
    modal(`<h3>Move ${esc(base(p))}</h3><div class="form">
      <label>Destination folder<input id="wsMoveTo" value="${esc(dirOf(p))}" placeholder="Project root" spellcheck="false" autocapitalize="off" autocomplete="off"></label>
      <div class="hint">A folder inside the project, for example <span class="mono">src/lib</span>. Leave it empty for the project root. Missing folders are not created.</div>
      <div class="acts"><button type="button" class="btn" id="wsMvCancel">Cancel</button><button type="button" class="btn pri" id="wsMvGo">Move</button></div></div>`);
    const inp = $('#wsMoveTo'); inp.select();
    $('#wsMvCancel').onclick = closeModal;
    const go = () => {
      const dest = inp.value.trim().replace(/\\/g, '/').replace(/^\.?\/+|\/+$/g, '');
      if (/(^|\/)\.\.(\/|$)/.test(dest) || /^[a-z]:/i.test(dest)) { toast('Use a folder inside this project', true); return inp.focus(); }
      closeModal(); if (dest === dirOf(p) || dest === p || dest.startsWith(p + '/')) return;
      movePath(p, join(dest, base(p)));
    };
    $('#wsMvGo').onclick = go; inp.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); go(); } });
  }
  const fullPath = p => W.info ? W.info.root + (W.info.sep || '/') + p.split('/').join(W.info.sep || '/') : p;
  const copy = t => navigator.clipboard.writeText(t).then(() => toast('Copied'), () => toast('Could not copy', true));
  async function startCreate(dir, isDir) {
    toggle('explorer', true); W.tree.mode = 'files'; renderExplorerHead();
    const mine = W;
    if (dir) { const parts = dir.split('/'); for (let i = 1; i <= parts.length; i++) { const d = parts.slice(0, i).join('/'); W.tree.expanded.add(d); if (!W.tree.children.has(d)) await loadDir(d).catch(() => {}); if (W !== mine) return; } persistExp(); }
    W.tree.pending = { parent: dir, dir: isDir }; renderTree();
  }
  async function finishCreate(name) {
    const pend = W.tree.pending; W.tree.pending = null;
    if (!name) return renderTree();
    if (/(^|[\\/])\.\.([\\/]|$)/.test(name) || /^[\\/]|^[a-z]:/i.test(name)) { toast('Use a plain name inside this folder', true); return renderTree(); }
    const p = join(pend.parent, name.replace(/\\/g, '/').replace(/\/+$/, ''));
    try {
      const mine = W; await api('POST', `/api/ide/${W.pid}/create`, { path: p, dir: pend.dir }); log(`Created ${p}`);
      if (W !== mine) return; await refreshTree(true); if (W !== mine) return; W.tree.sel = p; renderTreeSel(); W.files = null;
      if (!pend.dir) openFile(p).catch(fail);
    } catch (e) { fail(e); renderTree(); }
  }
  function startRename(p) { toggle('explorer', true); W.tree.renaming = p; renderTree(); }
  async function finishRename(name) {
    const p = W.tree.renaming; W.tree.renaming = null;
    if (!name || name === base(p)) return renderTree();
    if (/[\\/]/.test(name)) { toast('Drag the file onto a folder to move it', true); return renderTree(); }
    await movePath(p, join(dirOf(p), name));
  }
  async function movePath(from, to) {
    const mine = W;
    try {
      await api('POST', `/api/ide/${W.pid}/rename`, { from, to }); if (W !== mine) return; log(`Moved ${from} → ${to}`);
      // carry open documents along: each gets a new model at the new path (models are keyed by a path URI, and the
      // language follows the file name), so the old path is free for a new file right away
      const mapP = p => p === from || p.startsWith(from + '/') ? to + p.slice(from.length) : p;
      for (const [k, d] of [...W.docs.entries()]) if (!k.startsWith('\0') && mapP(k) !== k) { W.docs.delete(k); d.path = mapP(k); W.docs.set(d.path, d); rebindModel(d); }
      const st = stash[W.pid]; if (st) { for (const k of Object.keys(st)) if (mapP(k) !== k) { st[mapP(k)] = st[k]; delete st[k]; } persistStash(); }
      for (const g of W.groups) for (const t of g.tabs) {
        if (t.path.startsWith('\0')) continue;
        const np = mapP(t.path); if (np === t.path) continue;
        const nk = (t.kind === 'diff' ? 'diff:' : '') + np; if (g.active === t.key) g.active = nk;
        if (g.views[t.key]) { g.views[nk] = g.views[t.key]; delete g.views[t.key]; }
        t.path = np; t.key = nk; if (t.label) t.label = np;
        if (t.original) window.monaco.editor.setModelLanguage(t.original, langFor(np));
      }
      if (W.tree.expanded.has(from)) { W.tree.expanded.delete(from); W.tree.expanded.add(to); persistExp(); }
      W.tree.sel = to; W.tree.children.delete(from); await refreshTree(true); renderGroups(); persistTabs(); W.files = null;
    } catch (e) { fail(e); renderTree(); }
  }
  async function deletePath(p, isDir) {
    const dirty = [...W.docs.values()].filter(d => (d.path === p || d.path.startsWith(p + '/')) && isDirty(d));
    const ok = await confirmBox(`Delete ${base(p)}?`, `${isDir ? 'The folder <b>' + esc(p) + '</b> and everything in it' : '<b>' + esc(p) + '</b>'} will be deleted from disk. This can't be undone from Dandori${W.git.on ? ' (git can restore committed files)' : ''}.${dirty.length ? '<br><br>Unsaved changes in open files will be lost.' : ''}`, 'Delete', true);
    if (!ok) return;
    try {
      await api('POST', `/api/ide/${W.pid}/delete`, { path: p }); log(`Deleted ${p}`);
      for (const g of W.groups) for (const t of [...g.tabs]) if (t.path === p || t.path.startsWith(p + '/')) closeTab(g, t.key, true);
      await refreshTree(true); W.files = null; refreshGit();
    } catch (e) { fail(e); }
  }

  // ---------------- git + presence ----------------
  async function refreshGit() {
    if (!W) return; const mine = W, pid = W.pid;
    try {
      const r = await api('GET', `/api/ide/${pid}/git/status`); if (W !== mine) return;
      const sig = JSON.stringify(r);
      if (sig !== W.git.sig) { W.git = { files: r.files || {}, branch: r.branch, on: r.git, sig }; renderExplorerHead(); renderTree(); renderStatus(); renderTop(); }
    } catch (e) { /* not fatal */ }
  }
  async function refreshPresence() {
    if (!W) return; const mine = W, pid = W.pid;
    try {
      const r = await api('GET', `/api/ide/${pid}/presence`); if (W !== mine) return;
      const sig = JSON.stringify(r); if (sig === W.presence.sig) return;
      W.presence = { ...r, sig }; renderTree(); renderGroups(); renderStatus(); W.agentSig = ''; renderAgents();
    } catch {}
  }

  // ---------------- editor groups ----------------
  function newGroup() {
    const host = W.root.querySelector('.ws-editors');
    const i = W.groups.length;
    if (i) { const sp = document.createElement('div'); sp.className = 'ws-sp'; sp.dataset.gsp = '1'; sp.title = 'Drag to resize'; host.appendChild(sp); bindGroupSplitter(sp); }
    const el = document.createElement('div'); el.className = 'ws-group';
    el.innerHTML = `<div class="ws-tabs" role="tablist"></div><div class="ws-banners"></div><div class="ws-edwrap"><div class="ws-ed"></div><div class="ws-diff" hidden></div><div class="ws-watermark"></div></div>`;
    host.appendChild(el);
    const g = { el, tabs: [], active: null, editor: null, diff: null, views: {} };
    W.groups.push(g);
    el.addEventListener('mousedown', () => { W.ag = W.groups.indexOf(g); markActiveGroup(); }, true);
    const tabs = el.querySelector('.ws-tabs');
    tabs.addEventListener('auxclick', e => { if (e.button !== 1) return; const t = e.target.closest('.ws-tab'); if (t) { e.preventDefault(); closeTab(g, t.dataset.key); } });
    tabs.addEventListener('mousedown', e => { if (e.button === 1) e.preventDefault(); });
    tabs.addEventListener('wheel', e => { if (e.deltaY && !e.deltaX) { tabs.scrollLeft += e.deltaY; e.preventDefault(); } }, { passive: false });
    tabs.addEventListener('contextmenu', e => { const t = e.target.closest('.ws-tab'); if (!t) return; e.preventDefault(); tabMenu(g, t.dataset.key, e.clientX, e.clientY); });
    longPress(tabs, '.ws-tab', (t, x, y) => tabMenu(g, t.dataset.key, x, y));
    renderGroupSizes();
    if (window.monaco && W.root.classList.contains('ready')) initGroup(g);
    return g;
  }
  function bindGroupSplitter(sp) {
    sp.addEventListener('dblclick', () => { W.layout.split = 0.5; applyLayout(); renderGroupSizes(); });
    sp.addEventListener('pointerdown', e => {
      e.preventDefault(); sp.setPointerCapture(e.pointerId); sp.classList.add('drag'); W.root.classList.add('dragging', 'rs-col');
      const host = W.root.querySelector('.ws-editors').getBoundingClientRect();
      const move = ev => { W.layout.split = Math.max(0.15, Math.min(0.85, (ev.clientX - host.left) / host.width)); renderGroupSizes(); };
      const up = () => { sp.removeEventListener('pointermove', move); sp.removeEventListener('pointerup', up); sp.classList.remove('drag'); W.root.classList.remove('dragging', 'rs-col'); applyLayout(); };
      sp.addEventListener('pointermove', move); sp.addEventListener('pointerup', up);
    });
  }
  function renderGroupSizes() { if (W.groups.length > 1) { W.groups[0].el.style.flexGrow = W.layout.split; W.groups[1].el.style.flexGrow = 1 - W.layout.split; } else if (W.groups[0]) W.groups[0].el.style.flexGrow = 1; }
  const edOpts = () => ({ theme: 'dandori', fontFamily: '"IBM Plex Mono", "Cascadia Code", Consolas, monospace', fontSize: 13, lineHeight: 20, automaticLayout: true,
    scrollBeyondLastLine: false, smoothScrolling: !reduceMotion(), cursorSmoothCaretAnimation: 'off', renderLineHighlight: 'all', fontLigatures: false, padding: { top: 6 }, fixedOverflowWidgets: true,
    mouseWheelZoom: false, bracketPairColorization: { enabled: false }, guides: { indentation: true }, scrollbar: { verticalScrollbarSize: 10, horizontalScrollbarSize: 10, useShadows: false },
    renderWhitespace: 'selection', unicodeHighlight: { ambiguousCharacters: false }, contextmenu: true, 'semanticHighlighting.enabled': false, ...modeOpts() });
  // the options that follow the width class and the word wrap setting; compact widths give the code the gutter's room
  // (no minimap, folding, glyph margin or sticky scroll there; the desktop values are Monaco's defaults plus ours)
  const modeOpts = () => { const c = !!W && W.mode === 'cmp'; return { minimap: { enabled: prefs.minimap && !c, renderCharacters: false, scale: 1 }, stickyScroll: { enabled: !c },
    wordWrap: prefs.wrap ? 'on' : 'off', folding: !c, glyphMargin: !c, lineNumbersMinChars: c ? 3 : 5, lineDecorationsWidth: c ? 6 : 10 }; };
  function updateEditorOptions() {
    if (!W) return; const o = modeOpts(), c = W.mode === 'cmp';
    for (const g of W.groups) {
      try { g.editor && g.editor.updateOptions(o); } catch {}
      // compact widths show a comparison inline (one column), wide ones side by side
      try { g.diff && g.diff.updateOptions({ ...o, minimap: { enabled: false }, renderSideBySide: !c }); } catch {}
    }
  }
  function toggleWrap() { prefs.wrap = !prefs.wrap; savePrefs(); updateEditorOptions(); toast('Word wrap ' + (prefs.wrap ? 'on' : 'off')); }
  function initGroup(g) {
    if (g.editor) return; const monaco = window.monaco;
    g.editor = monaco.editor.create(g.el.querySelector('.ws-ed'), { ...edOpts(), model: null });
    addActions(g.editor, g);
    g.editor.onDidChangeCursorPosition(() => { if (W && W.groups[W.ag] === g) renderStatus(); });
    g.editor.onDidChangeCursorSelection(() => { if (W && W.groups[W.ag] === g) renderStatus(); });
    g.editor.onDidFocusEditorText(() => { W.ag = W.groups.indexOf(g); markActiveGroup(); renderStatus(); renderTree(); });
    renderTabs(g); renderWatermark(g);
  }
  function addActions(ed, g) {
    // no Monaco keybinding: Ctrl+Alt+A is handled in onKey by character, so AltGr+A (ą) still types
    ed.addAction({ id: 'dandori.send', label: KEYS('Send selection to agent… (Ctrl+Alt+A)'), contextMenuGroupId: '0_dandori', contextMenuOrder: 1, run: () => { W.ag = W.groups.indexOf(g); sendSelection(); } });
    ed.addAction({ id: 'dandori.explain', label: 'Ask an agent to explain this', contextMenuGroupId: '0_dandori', contextMenuOrder: 2, run: () => { W.ag = W.groups.indexOf(g); sendSelection({ explain: true }); } });
    ed.addAction({ id: 'dandori.diff', label: 'Compare with HEAD', contextMenuGroupId: '0_dandori', contextMenuOrder: 3, run: () => { const d = activeDoc(); d && openDiff(d.path); } });
    ed.addAction({ id: 'dandori.minimap', label: 'Toggle minimap', run: () => toggleMinimap() });
  }
  function ensureDiff(g) {
    if (g.diff) return g.diff; const monaco = window.monaco;
    g.diff = monaco.editor.createDiffEditor(g.el.querySelector('.ws-diff'), { ...edOpts(), renderSideBySide: W.mode !== 'cmp', originalEditable: false, readOnly: false, enableSplitViewResizing: true, renderOverviewRuler: true, ignoreTrimWhitespace: false, minimap: { enabled: false } });
    const me = g.diff.getModifiedEditor(); addActions(me, g);
    me.onDidChangeCursorPosition(() => renderStatus()); me.onDidFocusEditorText(() => { W.ag = W.groups.indexOf(g); markActiveGroup(); renderStatus(); });
    return g.diff;
  }
  function markActiveGroup() { W.groups.forEach((g, i) => g.el.classList.toggle('active', i === W.ag && W.groups.length > 1)); }
  const grp = () => W && (W.groups[W.ag] || W.groups[0]);
  function activeTab() { const g = grp(); return g && g.tabs.find(t => t.key === g.active); }
  function activeDoc() { const t = activeTab(); return t ? W.docs.get(t.path) : null; }
  function activeEditor() { const g = grp(); const t = activeTab(); if (!g || !t) return null; return t.kind === 'diff' ? g.diff && g.diff.getModifiedEditor() : g.editor; }
  function focusEditor() { const e = activeEditor(); e && e.focus(); }
  const isDirty = d => d && d.model && !d.model.isDisposed() && d.model.getAlternativeVersionId() !== d.savedAlt;
  function langFor(path) {
    const monaco = window.monaco; const name = base(path).toLowerCase(); const ext = name.includes('.') ? name.slice(name.lastIndexOf('.')) : '';
    for (const l of monaco.languages.getLanguages()) {
      if ((l.filenames || []).some(f => f.toLowerCase() === name)) return l.id;
      if (ext && (l.extensions || []).some(x => x.toLowerCase() === ext)) return l.id;
    }
    if (/^(dockerfile|makefile)$/.test(name)) return name; return 'plaintext';
  }
  const langName = id => { const l = window.monaco && window.monaco.languages.getLanguages().find(x => x.id === id); return l && l.aliases && l.aliases[0] || id; };

  const modelUri = (pid, p) => window.monaco.Uri.file('/' + pid + '/' + p);
  async function getDoc(p) {
    let d = W.docs.get(p); if (d) return d;
    const mine = W, pid = W.pid;
    const r = await api('GET', `/api/ide/${pid}/file?path=${encodeURIComponent(p)}`);
    if (W !== mine) throw new Error('Workspace closed');
    if (r.tooLarge) throw new Error(`${base(p)} is too large to open here (${Math.round(r.size / 1048576)} MB).`);
    if (r.binary) throw new Error(`${base(p)} looks like a binary file, so it isn't opened in the editor.`);
    if (W.docs.has(p)) return W.docs.get(p); // opened meanwhile
    const monaco = window.monaco;
    const model = monaco.editor.createModel(r.content, langFor(p), modelUri(pid, p));
    model.setEOL(r.eol === 'crlf' ? monaco.editor.EndOfLineSequence.CRLF : monaco.editor.EndOfLineSequence.LF);
    d = { path: p, model, savedAlt: model.getAlternativeVersionId(), mtime: r.mtime, bom: !!r.bom, diskChanged: false };
    W.docs.set(p, d);
    const st = stash[pid] && stash[pid][p];
    if (st != null) {
      delete stash[pid][p]; persistStash();
      const text = typeof st === 'string' ? st : st.text;
      if (text !== r.content.replace(/\r?\n/g, model.getEOL())) {
        model.pushEditOperations([], [{ range: model.getFullModelRange(), text }], () => null);
        // The edits were made against the version on disk at the time. If the file changed since (an agent, git…),
        // keep that old mtime so saving asks before overwriting, and show the "changed on disk" choice right away.
        if (st.mtime != null && Math.abs(st.mtime - r.mtime) > 1) {
          d.mtime = st.mtime; d.keepMine = !!st.keepMine; d.diskChanged = !st.keepMine;
          log(`Restored unsaved changes in ${p}, but the file changed on disk since you made them`, true);
        } else log(`Restored unsaved changes in ${p}`);
      }
    }
    watchDoc(d);
    return d;
  }
  function watchDoc(d) {
    let t = null; const m = d.model;
    m.onDidChangeContent(() => {
      if (!W || d.model !== m) return; scheduleTabs();
      if (prefs.autoSave) { clearTimeout(t); t = setTimeout(() => { if (d.model === m && isDirty(d)) saveDoc(d, { quiet: true }); }, 1000); }
    });
  }
  // after a rename/move: a new model at the new path (URI and language), same text and unsaved state, shown in place
  function rebindModel(d) {
    const monaco = window.monaco; const old = d.model; if (!monaco || !old || old.isDisposed()) return;
    const dirty = isDirty(d);
    const clash = monaco.editor.getModel(modelUri(W.pid, d.path)); if (clash && clash !== old) clash.dispose();
    const m = monaco.editor.createModel(old.getValue(), langFor(d.path), modelUri(W.pid, d.path));
    m.setEOL(old.getEOL() === '\r\n' ? monaco.editor.EndOfLineSequence.CRLF : monaco.editor.EndOfLineSequence.LF);
    for (const g of W.groups) {
      if (g.editor && g.editor.getModel() === old) { const vs = g.editor.saveViewState(); g.editor.setModel(m); if (vs) g.editor.restoreViewState(vs); }
      const dm = g.diff && g.diff.getModel(); if (dm && dm.modified === old) g.diff.setModel({ original: dm.original, modified: m });
    }
    d.model = m; d.savedAlt = dirty ? -1 : m.getAlternativeVersionId();
    watchDoc(d); old.dispose();
  }
  let tabsRaf = 0; function scheduleTabs() { if (tabsRaf) return; tabsRaf = requestAnimationFrame(() => { tabsRaf = 0; if (W) { W.groups.forEach(renderTabs); renderStatus(); } }); }

  async function openFile(p, o = {}) {
    if (!W) return; const mine = W;
    if (!window.monaco) await loadMonaco();
    if (W !== mine) return;
    let g = o.group || (o.side && W.mode !== 'cmp' ? (W.groups[1] || splitEditor(true)) : grp());
    if (!g.editor) initGroup(g);
    const d = await getDoc(p).catch(e => { if (!o.quiet && W === mine) throw e; });
    if (!d || W !== mine || !W.groups.includes(g)) return;
    if (!g.tabs.some(t => t.key === p)) {
      const ai = g.tabs.findIndex(t => t.key === g.active);
      g.tabs.splice(ai >= 0 ? ai + 1 : g.tabs.length, 0, { key: p, path: p, kind: 'file' });
    }
    W.ag = W.groups.indexOf(g);
    if (!o.background) showTab(g, p);
    if (!o.background && W.mode === 'cmp') setPane('editor'); // compact widths: opening a file shows the editor pane
    if (o.line) {
      const ed = g.editor; const line = Math.min(o.line, d.model.getLineCount()); const col = o.col || 1;
      ed.setSelection(new window.monaco.Selection(line, col, line, col + (o.len || 0))); ed.revealLineInCenter(line);
      if (W.mode === 'cmp') { delete g.views[p]; requestAnimationFrame(() => { ed.layout(); ed.revealLineInCenter(line); }); } else ed.focus();
    } else if (!o.background && !o.quiet && W.mode !== 'cmp') g.editor.focus(); // on a phone, focusing would raise the keyboard
    persistTabs();
    return d;
  }
  async function openDiff(p, o = {}) {
    if (!W) return; const mine = W; if (!window.monaco) await loadMonaco();
    if (W !== mine) return;
    const g = grp(); if (!g.editor) initGroup(g);
    const key = 'diff:' + p; const monaco = window.monaco;
    let head;
    try { head = await api('GET', `/api/ide/${W.pid}/git/head?path=${encodeURIComponent(p)}`); } catch (e) { return W === mine && fail(e); }
    if (W !== mine || !W.groups.includes(g)) return;
    if (head.binary) return toast('Binary file: no text diff', true);
    let d = null;
    try { d = await getDoc(p); } catch (e) {
      if (W !== mine) return;
      if (!/not found/i.test(e.message)) return fail(e);
      // deleted on disk: compare HEAD with an empty, read-only document
      d = W.docs.get('\0deleted:' + p);
      if (!d) { d = { path: p, model: monaco.editor.createModel('', langFor(p)), deleted: true, savedAlt: 1, mtime: 0 }; d.savedAlt = d.model.getAlternativeVersionId(); W.docs.set('\0deleted:' + p, d); }
    }
    let t = g.tabs.find(x => x.key === key);
    if (!t) { t = { key, path: d.deleted ? '\0deleted:' + p : p, kind: 'diff', label: p }; g.tabs.push(t); }
    if (t.original) t.original.dispose();
    t.original = monaco.editor.createModel(head.content || '', d.model.getLanguageId());
    t.headExists = head.exists;
    showTab(g, key);
    if (W.mode === 'cmp') setPane('editor');
    if (!o.quiet) log(`Compare ${p} with HEAD${head.exists ? '' : ' (new file: not in HEAD)'}`);
  }
  function showTab(g, key) {
    const t = g.tabs.find(x => x.key === key); if (!t) return;
    const prev = g.tabs.find(x => x.key === g.active);
    if (prev && prev.kind === 'file' && g.editor && g.editor.getModel()) g.views[prev.key] = g.editor.saveViewState();
    g.active = key;
    const d = W.docs.get(t.path); if (!d) return;
    const ed = g.el.querySelector('.ws-ed'), df = g.el.querySelector('.ws-diff');
    if (t.kind === 'diff') {
      const diff = ensureDiff(g); ed.hidden = true; df.hidden = false;
      diff.setModel({ original: t.original, modified: d.model }); diff.getModifiedEditor().updateOptions({ readOnly: !!d.deleted });
    } else {
      df.hidden = true; ed.hidden = false;
      if (g.diff) g.diff.setModel(null);
      g.editor.setModel(d.model); if (g.views[key]) g.editor.restoreViewState(g.views[key]);
    }
    renderTabs(g); renderBanner(g); renderWatermark(g); renderStatus(); renderTree();
    const tabEl = g.el.querySelector(`.ws-tab[data-key="${CSS.escape(key)}"]`); tabEl && tabEl.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    persistTabs();
  }
  async function closeTab(g, key, force) {
    const t = g.tabs.find(x => x.key === key); if (!t) return;
    const mine = W; const d = W.docs.get(t.path);
    const usedElsewhere = W.groups.some(gg => gg.tabs.some(x => x !== t && x.path === t.path));
    if (!force && d && !usedElsewhere && isDirty(d) && !d.deleted) {
      const c = await choose(`Save changes to ${base(t.path)}?`, 'Your changes will be lost if you don\'t save them.', [{ label: 'Don\'t save', value: 'discard', cls: 'ghost danger' }, { label: 'Cancel', value: 'cancel' }, { label: 'Save', value: 'save', cls: 'pri' }]);
      if (c === 'cancel') return; if (c === 'save' && !await saveDoc(d)) return;
    }
    if (W !== mine || !g.tabs.includes(t)) return;
    const i = g.tabs.indexOf(t); g.tabs.splice(i, 1); delete g.views[key];
    if (t.original) { if (g.diff && g.active === key) g.diff.setModel(null); t.original.dispose(); }
    if (g.active === key) {
      const next = g.tabs[i] || g.tabs[i - 1];
      if (next) showTab(g, next.key); else { g.active = null; if (g.editor) g.editor.setModel(null); if (g.diff) g.diff.setModel(null); g.el.querySelector('.ws-diff').hidden = true; g.el.querySelector('.ws-ed').hidden = false; }
    }
    if (d && !W.groups.some(gg => gg.tabs.some(x => x.path === t.path))) { W.docs.delete(t.path); if (g.editor && g.editor.getModel() === d.model) g.editor.setModel(null); d.model.dispose(); }
    // an empty second group folds back into the first
    if (W.groups.length > 1 && !g.tabs.length) removeGroup(g);
    renderGroups(); persistTabs();
  }
  function tabMenu(g, key, x, y) {
    const t = g.tabs.find(k => k.key === key); if (!t) return;
    const real = t.path.startsWith('\0') ? null : t.path;
    ctxMenu(x, y, [
      { label: 'Close', icon: 'x', keys: 'Ctrl+W', run: () => closeTab(g, key) },
      { label: 'Close others', run: async () => { for (const o of g.tabs.filter(o => o.key !== key)) await closeTab(g, o.key); } },
      { label: 'Close all', run: async () => { for (const o of [...g.tabs]) await closeTab(g, o.key); } },
      { sep: 1 },
      { label: 'Compare with HEAD', icon: 'git-compare', disabled: !W.git.on || !real, run: () => openDiff(real) },
      ...(W.mode === 'cmp' ? [] : [{ label: W.groups.length > 1 ? 'Move to other group' : 'Open to the side', icon: 'columns-2', disabled: !real, run: () => moveToOther(g, t) }]),
      { label: 'Reveal in explorer', icon: 'list-tree', disabled: !real, run: () => reveal(real) },
      { label: 'Copy relative path', icon: 'copy', disabled: !real, run: () => copy(real) },
    ], base(t.label || t.path));
  }
  async function moveToOther(g, t) {
    const other = W.groups.find(x => x !== g) || splitEditor(true);
    await openFile(t.path, { group: other });
    if (W.groups.includes(g) && g.tabs.length > 1) closeTab(g, t.key, true);
  }
  async function reveal(p) {
    toggle('explorer', true); W.tree.mode = 'files'; renderExplorerHead();
    const parts = dirOf(p).split('/').filter(Boolean);
    const mine = W;
    for (let i = 1; i <= parts.length; i++) { const d = parts.slice(0, i).join('/'); W.tree.expanded.add(d); if (!W.tree.children.has(d)) await loadDir(d).catch(() => {}); if (W !== mine) return; }
    persistExp(); W.tree.sel = p; renderTree();
    const row = W.root.querySelector(`.ws-tree .ws-row[data-path="${CSS.escape(p)}"]`); row && row.scrollIntoView({ block: 'center' });
  }
  function splitEditor(silent) {
    if (W.mode === 'cmp') { if (!silent) toast('Split editors need a wider window'); return grp(); }
    if (W.groups.length > 1) { const g = W.groups[1]; if (!silent) { W.ag = 1; focusEditor(); } return g; }
    const src = grp(); const t = activeTab();
    const g = newGroup(); renderTop();
    if (!silent && t && t.kind === 'file') openFile(t.path, { group: g }).catch(fail);
    else if (!silent) { W.ag = 1; markActiveGroup(); }
    renderGroups(); void src; return g;
  }
  // keepActive: the tab the second group showed stays the one on screen (folding a phone with the right side active)
  function joinGroups(keepActive) {
    if (W.groups.length < 2) return; const [a, b] = W.groups;
    const shown = keepActive && W.ag === 1 ? b.active : null;
    // carry cursor and scroll positions over with the tabs
    const bt = b.tabs.find(x => x.key === b.active); if (bt && bt.kind === 'file' && b.editor && b.editor.getModel()) b.views[bt.key] = b.editor.saveViewState();
    // detach the second group's diff editor first: its HEAD models are moved or disposed below
    if (b.diff) b.diff.setModel(null);
    // every tab moves over, Compare-with-HEAD tabs too (their right side is the live, editable document)
    for (const t of b.tabs) {
      if (!a.tabs.some(x => x.key === t.key)) { a.tabs.push({ ...t }); if (b.views[t.key] && !a.views[t.key]) a.views[t.key] = b.views[t.key]; }
      else if (t.original) t.original.dispose(); // the same comparison is already open on the left
    }
    b.tabs = []; removeGroup(b);
    if (shown && a.tabs.some(x => x.key === shown)) showTab(a, shown);
    renderGroups(); persistTabs();
  }
  function removeGroup(g) {
    const i = W.groups.indexOf(g); if (i <= 0) return;
    try { g.editor && g.editor.dispose(); } catch {} try { g.diff && g.diff.dispose(); } catch {}
    const sp = g.el.previousElementSibling; if (sp && sp.dataset.gsp) sp.remove(); g.el.remove();
    W.groups.splice(i, 1); W.ag = 0; renderGroupSizes(); markActiveGroup(); renderTop();
  }
  function renderGroups() { if (!W) return; W.groups.forEach(g => { renderTabs(g); renderBanner(g); renderWatermark(g); }); markActiveGroup(); renderStatus(); }
  function renderTabs(g) {
    const el = g.el.querySelector('.ws-tabs'); const gi = W.groups.indexOf(g);
    const names = {}; for (const t of g.tabs) { const n = base(t.label || t.path); names[n] = (names[n] || 0) + 1; }
    el.innerHTML = g.tabs.map(t => {
      const p = t.label || t.path; const d = W.docs.get(t.path); const dirty = t.kind === 'file' && isDirty(d);
      const pres = W.presence.touched[p] || []; const live = pres.some(x => x.state === 'working') || (W.presence.claims[p] && W.presence.claims[p].live);
      return `<div class="ws-tab ${g.active === t.key ? 'on' : ''} ${dirty ? 'dirty' : ''} ${t.kind}" role="tab" aria-selected="${g.active === t.key}" tabindex="0" data-w="tab" data-g="${gi}" data-key="${esc(t.key)}" title="${esc(p)}${t.kind === 'diff' ? ' — compared with HEAD' : ''}${dirty ? ' (unsaved)' : ''}">
        <span class="ws-ri">${ic(t.kind === 'diff' ? 'git-compare' : fileIcon(p), 13)}</span><span class="nm">${esc(base(p))}${t.kind === 'diff' ? ' <em>↔ HEAD</em>' : ''}</span>${names[base(p)] > 1 ? `<span class="ws-dir">${esc(dirOf(p))}</span>` : ''}
        ${live ? `<i class="ws-pres ws-live" title="An agent is working on this file"></i>` : ''}${d && d.diskChanged ? `<i class="ws-pres warn" title="Changed on disk"></i>` : ''}
        <button class="ws-x" data-w="tabClose" data-g="${gi}" data-key="${esc(t.key)}" title="Close (Ctrl+W)" aria-label="Close">${ic('x', 13)}</button></div>`;
    }).join('');
    el.querySelectorAll('.ws-tab').forEach(t => t.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); t.click(); } }));
  }
  function renderWatermark(g) {
    const wm = g.el.querySelector('.ws-watermark'); const empty = !g.tabs.length;
    wm.hidden = !empty; g.el.classList.toggle('ws-empty', empty);
    if (!empty) return;
    if (!window.monaco && !W.root.classList.contains('ready')) { wm.innerHTML = `<div class="ws-wm"><span class="faint">Loading editor…</span></div>`; return; }
    if (W.groups.indexOf(g) > 0) { wm.innerHTML = `<div class="ws-wm"><span class="faint">Open a file here, or drag the splitter</span></div>`; return; }
    if (W.mode === 'cmp') { // touch: actions to start from, no shortcut list
      const acts = [['Go to file', 'search', 'openPick'], ['Browse files', 'folder', 'paneFiles'], ['Search in files', 'text-search', 'startSearch'], ['Open the terminal', 'terminal', 'startTerm']];
      wm.innerHTML = `<div class="ws-wm"><span class="faint">No file open</span><div class="ws-wmk">${acts.map(([l, i, w]) => `<button class="ws-wmr" data-w="${w}"><span>${ic(i, 16)} ${l}</span></button>`).join('')}</div></div>`; return;
    }
    const rows = [['Go to file', 'Ctrl+P', 'openPick'], ['Search in files', 'Ctrl+Shift+F', 'startSearch'], ['Open the terminal', 'Ctrl+`', 'startTerm'], ['See worktrees and their agents', '', 'scope']];
    wm.innerHTML = `<div class="ws-wm"><div class="ws-wmk">${rows.map(([l, k, w]) => `<${w ? `button class="ws-wmr" data-w="${w}"` : 'div class="ws-wmr"'}><span>${l}</span><span>${k ? k.split(' · ').map(kbd).join('<i>·</i>') : ''}</span></${w ? 'button' : 'div'}>`).join('')}</div></div>`;
  }
  // ---------------- worktrees: which copy is being edited, and whose it is ----------------
  const slash = p => String(p || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  const agentsAt = dir => { const d = slash(dir); return liveAgents().filter(a => { const c = slash(a.cwd); return c === d || c.startsWith(d + '/'); }); };
  // a file inside a worktree where an agent is running opens read only until the user allows editing it
  function wtGuard(p) {
    const m = /^(\.claude\/worktrees\/([^/]+))\//.exec(p || ''); if (!m || !W.info) return null;
    const who = agentsAt(W.info.root + '/' + m[1]); return who.length ? { wt: m[2], agent: who[0], open: W.allowed.has(m[2]) } : null;
  }
  async function worktreesModal() {
    if (typeof modal !== 'function') return; const mine = W, root = slash(W.info && W.info.root);
    modal(`<h3>Worktrees</h3><p class="muted">The workspace edits the main folder${W.info ? `, <span class="mono">${esc(W.info.root)}</span>` : ''}. Agents usually work in their own copies, listed here.</p><input type="search" class="ws-wtq" placeholder="Filter by branch, folder or agent" aria-label="Filter worktrees"><div class="ws-wts"><div class="faint">Reading worktrees</div></div><div class="form"><div class="acts"><button class="btn" data-wtclose>Close</button></div></div>`, true);
    const box = document.querySelector('#modal .ws-wts'), q = document.querySelector('#modal .ws-wtq'); let list = null, err = '';
    const draw = () => {
      if (!box.isConnected) return; if (err) { box.innerHTML = `<div class="ws-hint">${esc(err)}</div>`; return; } if (!list) return;
      const f = q.value.trim().toLowerCase(); const rows = list.map(w => ({ ...w, who: agentsAt(w.path), main: slash(w.path) === root })).map(w => w.main ? { ...w, who: liveAgents().filter(a => slash(a.cwd) === root) } : w)
        .filter(w => !f || [w.branch, w.path, ...w.who.map(a => a.name)].some(x => String(x || '').toLowerCase().includes(f)));
      const row = w => { const inside = !w.main && slash(w.path).startsWith(root + '/.claude/worktrees/'); return `<div class="ws-wt"><div class="ws-wtm"><b class="mono">${esc(w.branch || (w.detached ? 'detached' : 'unknown branch'))}</b>${w.main ? '<span class="tag">Open here</span>' : ''}${w.prunable ? '<span class="tag">Folder missing</span>' : ''}<div class="faint mono">${esc(w.path)}</div>
        ${w.who.map(a => `<a href="#/chat/${esc(a.sessionId)}"><span class="state" style="--c:${stateOf(a.state)[1]}">${esc(stateOf(a.state)[0])}</span> ${esc(a.name)}</a>`).join('')}</div>${inside && !w.prunable ? `<button class="btn sm" data-wtgo="${esc(w.path.replace(/\\/g, '/').slice(root.length + 1))}">${ic('folder-open', 13)} Browse files</button>` : ''}</div>`; };
      const sec = (t, l) => l.length ? `<h3 class="ws-wth">${t} <span class="faint">${l.length}</span></h3>${l.map(row).join('')}` : '';
      box.innerHTML = sec('Main folder', rows.filter(w => w.main)) + sec('With a running agent', rows.filter(w => !w.main && w.who.length)) + sec('No running agent', rows.filter(w => !w.main && !w.who.length)) || `<div class="ws-hint">${f ? 'Nothing matches.' : 'No worktrees.'}</div>`;
    };
    q.addEventListener('input', draw); document.querySelector('#modal [data-wtclose]').onclick = () => closeModal();
    box.addEventListener('click', e => { if (e.target.closest('a')) { closeModal(); return; } const b = e.target.closest('[data-wtgo]'); if (!b || W !== mine) return; closeModal(); reveal(b.dataset.wtgo + '/x').catch(fail); if (W.mode === 'cmp') setPane('files'); });
    try { const d = await api('GET', `/api/projects/${mine.pid}`); if (d.git && !d.git.error) { list = d.git.worktrees; mine.wts = list; mine.wtsAt = Date.now(); } else err = d.git && d.git.error ? 'Git could not be read: ' + d.git.error : 'Git is still being read. Try again in a moment.'; } catch (e) { err = e.message; }
    draw();
  }
  function renderBanner(g) {
    const el = g.el.querySelector('.ws-banners'); const t = g.tabs.find(x => x.key === g.active);
    if (!t) { el.innerHTML = ''; return; }
    const p = t.label || t.path; const d = W.docs.get(t.path); let h = '';
    const gd = wtGuard(t.path), ro = !!(gd && !gd.open);
    if (g.editor && t.kind === 'file') g.editor.updateOptions({ readOnly: ro, readOnlyMessage: { value: 'An agent is working in this worktree. Choose Allow editing above the editor first.' } }); else if (g.diff && t.kind === 'diff') g.diff.getModifiedEditor().updateOptions({ readOnly: ro || !!(d && d.deleted) });
    if (gd) h += `<div class="ws-banner agent"><i class="led" style="--c:${stateOf(gd.agent.state)[1]}"></i><span class="ws-bmsg"><b>${esc(gd.agent.name)}</b> is running in this worktree, <span class="mono">${esc(gd.wt)}</span>. ${ro ? 'Files here are read only until you allow editing.' : 'You allowed editing: your changes land in its copy.'}</span><span class="acts">
      <button class="btn sm ghost" data-w="bannerChat" data-sid="${esc(gd.agent.sessionId)}">${ic('message-square-text', 13)} Open chat</button>${ro ? `<button class="btn sm" data-w="allowWt" data-wt="${esc(gd.wt)}">Allow editing</button>` : ''}</span></div>`;
    if (d && d.diskChanged && isDirty(d)) h += `<div class="ws-banner warn">${ic('triangle-alert', 14)}<span class="ws-bmsg"><b>${esc(base(p))}</b> changed on disk while you had unsaved edits.</span><span class="acts">
      <button class="btn sm ghost" data-w="diffDisk" data-path="${esc(p)}" title="Compare your version with HEAD">Compare</button><button class="btn sm" data-w="keepMine" data-path="${esc(p)}">Keep mine</button><button class="btn sm pri" data-w="reloadDisk" data-path="${esc(p)}">Reload from disk</button></span></div>`;
    if (d && d.unreadable) h += `<div class="ws-banner warn">${ic('triangle-alert', 14)}<span class="ws-bmsg"><b>${esc(base(p))}</b> changed on disk and is now ${esc(d.unreadable.why)}. This tab still shows the last text version.</span></div>`;
    const who = [];
    for (const a of W.presence.touched[p] || []) if (a.state === 'working' || a.rank === 0) who.push({ sid: a.sid, name: a.name, state: a.state, why: a.state === 'working' ? 'is working on this file' : 'edited this file last' });
    const c = W.presence.claims[p]; if (c && c.live && !who.some(w => w.sid === c.sid)) who.push({ sid: c.sid, name: c.name, state: 'working', why: 'has claimed this file' + (c.note ? ` (${c.note})` : '') });
    const shown = who.filter(w => w.state === 'working' || w.why.startsWith('has claimed'));
    const key = p + '|' + shown.map(w => w.sid).join(',');
    if (shown.length && !W.dismissed.has(key)) {
      const w = shown[0];
      h += `<div class="ws-banner agent"><i class="led" style="--c:${stateOf(w.state)[1]}"></i><span class="ws-bmsg"><b>${esc(w.name)}</b> ${esc(w.why)}${shown.length > 1 ? ` (and ${shown.length - 1} more)` : ''} — your edits may conflict.</span><span class="acts">
        <button class="btn sm ghost" data-w="bannerMsg" data-sid="${esc(w.sid)}" title="Send this agent a message">${ic('mail', 13)} Message</button><button class="btn sm ghost" data-w="bannerChat" data-sid="${esc(w.sid)}" title="Open its conversation">${ic('message-square-text', 13)} Open chat</button>
        <button class="iconbtn" data-w="bannerHide" data-key="${esc(key)}" title="Dismiss">${ic('x', 13)}</button></span></div>`;
    }
    if (t.kind === 'diff' && t.headExists === false) h += `<div class="ws-banner info">${ic('info', 14)}<span class="ws-bmsg">Not in HEAD yet: the whole file is new.</span></div>`;
    el.innerHTML = h;
  }

  // ---------------- saving / disk changes ----------------
  async function saveDoc(d, o = {}) {
    if (!d || d.deleted || !W) return false;
    const mine = W, pid = W.pid; const alt = d.model.getAlternativeVersionId();
    try {
      const r = await api('PUT', `/api/ide/${pid}/file`, { path: d.path, content: d.model.getValue(), eol: d.model.getEOL() === '\r\n' ? 'crlf' : 'lf', bom: d.bom, expectMtime: o.force ? undefined : d.mtime });
      if (W !== mine) return true;
      d.savedAlt = alt; d.mtime = r.mtime; d.diskChanged = false; d.keepMine = false; d.unreadable = null;
      if (!o.quiet) log(`Saved ${d.path}`); scheduleTabs(); renderGroups(); setTimeout(refreshGit, 300);
      try { persistStash(W); } catch {} // a saved file must not come back as 'unsaved' after a crash
      return true;
    } catch (e) {
      if (W !== mine) return false;
      if (/^CHANGED_ON_DISK/.test(e.message)) {
        const c = await choose(`${base(d.path)} changed on disk`, `Someone (probably an agent) changed <b>${esc(d.path)}</b> after you opened it. Overwrite it with your version, or reload the file from disk and lose your edits?`,
          [{ label: 'Reload from disk', value: 'reload', cls: 'ghost danger' }, { label: 'Cancel', value: 'cancel' }, { label: 'Overwrite', value: 'overwrite', cls: 'pri' }]);
        if (W !== mine) return false;
        if (c === 'overwrite') return saveDoc(d, { ...o, force: true });
        if (c === 'reload') { await reloadDoc(d, true); return false; }
        return false;
      }
      fail(e); log(`Save failed: ${d.path}: ${e.message}`, true); return false;
    }
  }
  async function reloadDoc(d, force) {
    if (!W) return; const mine = W, pid = W.pid;
    try {
      const r = await api('GET', `/api/ide/${pid}/file?path=${encodeURIComponent(d.path)}`);
      if (W !== mine || d.model.isDisposed()) return;
      if (r.content == null) {
        // now binary or too large: remember which disk version that was, so the 3 s poll doesn't fetch it again and
        // again; d.mtime stays as it was, so saving this tab over it still asks first
        const why = r.tooLarge ? 'too large to open' : 'a binary file';
        if (!d.unreadable || d.unreadable.why !== why) log(`${d.path} changed on disk and is now ${why}; the tab keeps the last text version`, true);
        d.unreadable = { mtime: r.mtime, why }; renderGroups();
        if (force) toast(`${base(d.path)} is now ${why}, so it can't be reloaded`, true);
        return;
      }
      if (!force && isDirty(d)) return;
      const m = d.model;
      if (m.getValue() !== r.content.replace(/\r?\n/g, m.getEOL())) {
        // keep the cursor/scroll of every editor showing it, and keep undo history
        const views = W.groups.map(g => g.editor && g.editor.getModel() === m ? g.editor.saveViewState() : null);
        m.pushEditOperations([], [{ range: m.getFullModelRange(), text: r.content }], () => null);
        W.groups.forEach((g, i) => views[i] && g.editor.restoreViewState(views[i]));
      }
      d.savedAlt = m.getAlternativeVersionId(); d.mtime = r.mtime; d.diskChanged = false; d.keepMine = false; d.unreadable = null;
      log(`Reloaded ${d.path} (changed on disk)`); renderGroups();
    } catch (e) { if (W === mine) log(`Reload failed: ${d.path}: ${e.message}`, true); }
  }
  async function checkDisk() {
    if (!W || document.visibilityState !== 'visible') return;
    const docs = [...W.docs.values()].filter(d => !d.deleted); if (!docs.length) return;
    const mine = W, pid = W.pid;
    try {
      const r = await api('POST', `/api/ide/${pid}/stat`, { paths: docs.map(d => d.path) }); if (W !== mine) return;
      for (const d of docs) {
        const m = r.mtimes[d.path];
        if (m == null) { if (!d.gone) { d.gone = true; log(`${d.path} was deleted on disk`, true); } continue; }
        d.gone = false;
        if (Math.abs(m - d.mtime) <= 1) continue;
        if (d.unreadable && Math.abs(m - d.unreadable.mtime) <= 1) continue; // already known to be binary / too large
        if (!isDirty(d)) reloadDoc(d);                   // clean: quietly follow the file on disk (agents edit a lot)
        else if (!d.diskChanged && !d.keepMine) { d.diskChanged = true; renderGroups(); log(`${d.path} changed on disk while you have unsaved edits`, true); }
      }
    } catch {}
  }
  function persistTabs() {
    if (!W) return;
    lsSet(LS.tabs(W.pid), { activeGroup: W.ag, groups: W.groups.map(g => ({ tabs: g.tabs.filter(t => t.kind === 'file').map(t => t.path), active: g.active && !g.active.startsWith('diff:') ? g.active : null })) });
  }
  function toggleMinimap() { prefs.minimap = !prefs.minimap; savePrefs(); W.groups.forEach(g => g.editor && g.editor.updateOptions({ minimap: { enabled: prefs.minimap && W.mode !== 'cmp' } })); toast('Minimap ' + (prefs.minimap ? 'on' : 'off') + (W.mode === 'cmp' ? ' (shown on wider screens)' : '')); }

  // ---------------- status bar ----------------
  function renderStatus() {
    if (!W) return; const el = W.root.querySelector('.ws-status'); const d = activeDoc(); const ed = activeEditor();
    const n = Object.keys(W.git.files).length;
    let h = W.git.on ? `<button class="ws-si" data-w="branch" title="Branch ${esc(W.git.branch || '')}: ${n} changed file${n === 1 ? '' : 's'}. Click to list changes">${ic('git-branch', 13)}<span>${esc(W.git.branch || 'detached')}</span>${n ? `<span class="faint">${n}Δ</span>` : ''}</button>` : `<span class="ws-si faint" title="Not a git repository">no git</span>`;
    const live = liveAgents();
    h += `<button class="ws-si ws-sx" data-w="fileAgents" title="Live agents in this project">${ic('bot', 13)}<span>${live.length}</span></button>`;
    if (d) {
      const on = (W.presence.touched[d.path] || []).filter(a => a.state === 'working').length + (W.presence.claims[d.path] && W.presence.claims[d.path].live ? 1 : 0);
      if (on) h += `<button class="ws-si ws-attn" data-w="fileAgents" title="Agents working on or claiming this file">${ic('users', 13)}<span>${on} on this file</span></button>`;
    }
    h += `<span class="grow"></span>`;
    if (d && ed) {
      const pos = ed.getPosition() || { lineNumber: 1, column: 1 }; const sel = ed.getSelection(); const selLen = sel && !sel.isEmpty() ? d.model.getValueInRange(sel).length : 0;
      const o = d.model.getOptions();
      h += `<button class="ws-si" data-w="gotoLine" title="Go to line (Ctrl+G)">Ln ${pos.lineNumber}, Col ${pos.column}${selLen ? ` <span class="faint ws-sx">(${selLen} selected)</span>` : ''}</button>
        <span class="ws-si ws-sx" title="Indentation (detected from the file)">${o.insertSpaces ? 'Spaces' : 'Tab size'}: ${o.tabSize}</span>
        <span class="ws-si ws-sx" title="File encoding">${d.bom ? 'UTF-8 BOM' : 'UTF-8'}</span>
        <button class="ws-si" data-w="eol" title="Line endings. Click to switch">${d.model.getEOL() === '\r\n' ? 'CRLF' : 'LF'}</button>
        <span class="ws-si ws-sx" title="Language">${esc(langName(d.model.getLanguageId()))}</span>`;
    }
    // ws-sx: left out on compact widths (auto save and word wrap are in the More sheet there)
    h += `<button class="ws-si ws-sx ${prefs.autoSave ? 'on' : ''}" data-w="autoSave" title="Save automatically a second after you stop typing">${ic('save', 13)}<span>Auto save: ${prefs.autoSave ? 'on' : 'off'}</span></button>`;
    el.innerHTML = h;
    renderSaveState(); renderSeg();
  }
  const liveAgents = () => ((typeof S !== 'undefined' && S.state && S.state.agents) || []).filter(a => W && a.projectId === W.pid && a.state !== 'asleep' && !a.replacedBy);

  // ---------------- agents panel ----------------
  // the open project's worktrees, from the board data when the page has it, otherwise read once a minute
  function wtList() {
    const d = typeof S !== 'undefined' && S.proj && S.proj[W.pid]; if (d && d.git && d.git.worktrees) return d.git.worktrees;
    if (W.pid && (!W.wtsAt || Date.now() - W.wtsAt > 60000)) { const mine = W; mine.wtsAt = Date.now(); api('GET', `/api/projects/${mine.pid}`).then(r => { if (r.git && r.git.worktrees) mine.wts = r.git.worktrees; }).catch(() => {}); }
    return W.wts || [];
  }
  function relOf(abs) {
    if (!W.info || !abs) return null; const root = W.info.root.replace(/\\/g, '/').toLowerCase(); let f = abs.replace(/\\/g, '/');
    // the project's worktree list is authoritative: worktrees may live in .claude/worktrees or elsewhere (B30)
    const fl = slash(f), wt = wtList().map(w => slash(w.path)).filter(p => p && p !== root && fl.startsWith(p + '/')).sort((a, b) => b.length - a.length)[0];
    if (wt) return f.slice(wt.length + 1);
    const old = /\/\.claude\/worktrees\/[^/]+\/(.+)$/.exec(f); if (old) return old[1]; // until the list has loaded
    if (f.toLowerCase().startsWith(root + '/')) return f.slice(root.length + 1); return null;
  }
  function renderAgents() {
    if (!W) return; const list = liveAgents(); const cur = activeDoc();
    const sig = JSON.stringify(list.map(a => [a.sessionId, a.state, a.name, a.lastTool && [a.lastTool.name, a.lastTool.detail, a.lastTool.done], a.filesTouched, a.lastActivity && Math.floor((Date.now() - a.lastActivity) / 60000)])) + (cur && cur.path) + !!W.info;
    if (sig === W.agentSig) return; W.agentSig = sig;
    W.root.querySelector('.ws-agents .cnt').textContent = list.length || ''; renderSeg();
    const el = W.root.querySelector('.ws-alist');
    if (!list.length) { el.innerHTML = `<div class="ws-hint">No agents are running in this project.<br><button class="btn sm" data-w="newAgent">${ic('plus', 13)} New agent</button><div class="faint" style="margin-top:8px">${W.mode === 'cmp' ? 'Select code in the editor, then choose Send selection to an agent from the More menu.' : `Select code and press ${kbd('Ctrl+Alt+A')} to hand it to an agent.`}</div></div>`; return; }
    el.innerHTML = list.map(a => {
      const [label, color] = stateOf(a.state);
      const files = (a.filesTouched || []).map(f => ({ abs: f, rel: relOf(f) })).filter(f => f.rel).slice(0, 6);
      const onCur = cur && files.some(f => f.rel === cur.path);
      const tool = a.lastTool ? `<div class="ws-atool mono" title="${esc(a.lastTool.name + ' ' + (a.lastTool.detail || ''))}">${a.lastTool.done ? '' : '<i class="led" style="--c:var(--status-working)"></i>'}<b>${esc(a.lastTool.name)}</b> ${esc(a.lastTool.detail || '')}</div>` : '';
      return `<div class="ws-agent ${onCur ? 'oncur' : ''}">
        <div class="ws-ahd"><i class="led" style="--c:${color}"></i><b title="${esc(a.name)}">${esc(a.name)}</b><span class="state" style="--c:${color}">${esc(label)}</span></div>
        <div class="ws-ameta faint">${esc(a.worktree ? (a.branch || a.worktree) + ' worktree' : a.branch || a.folder || '')}${a.lastActivity ? ' · ' + ago(a.lastActivity) : ''}${onCur ? ' · <span class="oncur-t">on this file</span>' : ''}</div>
        ${tool}
        ${files.length ? `<div class="ws-afiles">${files.map(f => `<button class="ws-afile ${cur && f.rel === cur.path ? 'cur' : ''}" data-open="${esc(f.rel)}" title="Open ${esc(f.rel)}">${ic('file', 12)}<span>${esc(base(f.rel))}</span><em>${esc(dirOf(f.rel))}</em></button>`).join('')}</div>` : ''}
        <div class="ws-aacts"><a class="btn sm ghost" href="#/chat/${esc(a.sessionId)}" title="Open the conversation">${ic('message-square-text', 13)} Chat</a><button class="btn sm ghost" data-w="agentMsg" data-sid="${esc(a.sessionId)}" title="Send a message">${ic('mail', 13)} Message</button><button class="btn sm ghost" data-w="agentSend" data-sid="${esc(a.sessionId)}" title="Send the editor selection to this agent">${ic('send', 13)}</button></div>
      </div>`;
    }).join('');
  }

  // ---------------- select-and-delegate ----------------
  function selectionInfo() {
    const ed = activeEditor(); const d = activeDoc(); if (!ed || !d || d.deleted) return null;
    let sel = ed.getSelection(); const m = d.model;
    if (!sel || sel.isEmpty()) { const ln = (ed.getPosition() || { lineNumber: 1 }).lineNumber; sel = new window.monaco.Selection(ln, 1, ln, m.getLineMaxColumn(ln)); }
    let a = sel.startLineNumber, b = sel.endLineNumber; if (b > a && sel.endColumn === 1) b--;
    const code = m.getValueInRange(new window.monaco.Range(a, 1, b, m.getLineMaxColumn(b))).replace(/\r\n/g, '\n');
    return { path: d.path, a, b, code, lang: m.getLanguageId() };
  }
  function delegateText(instr, s) {
    const fence = s.code.includes('```') ? '````' : '```';
    return `${instr.trim()}\n\nFile: ${s.path} lines ${s.a}–${s.b}\n${fence}${s.lang === 'plaintext' ? '' : s.lang}\n${s.code}\n${fence}`;
  }
  function sendSelection(o = {}) {
    const s = selectionInfo(); if (!s) return toast('Open a file and select some code first', true);
    const list = liveAgents(); const preset = o.sid || (list[0] && list[0].sessionId) || '__new';
    const instr = o.explain ? `Explain what this code does, how it fits into the project, and anything risky or surprising about it. Don't change any files.` : '';
    modal(`<h3>${ic('send', 16)} ${o.explain ? 'Ask an agent to explain this' : 'Send selection to an agent'}</h3>
      <div class="form">
        <div class="ws-snip"><div class="ws-sniph mono">${esc(s.path)} · lines ${s.a}–${s.b}</div><pre>${esc(s.code.length > 4000 ? s.code.slice(0, 4000) + '\n…' : s.code)}</pre></div>
        <label>Agent<div class="ws-apick" role="radiogroup">
          ${list.map(a => { const [l, c] = stateOf(a.state); return `<label class="ws-aopt"><input type="radio" name="wsAgent" value="${esc(a.sessionId)}" ${a.sessionId === preset ? 'checked' : ''}><i class="led" style="--c:${c}"></i><b>${esc(a.name)}</b><span class="faint">${esc(l)}${a.lastTool ? ' · ' + esc(a.lastTool.name) : ''}</span></label>`; }).join('')}
          <label class="ws-aopt"><input type="radio" name="wsAgent" value="__new" ${preset === '__new' ? 'checked' : ''}>${ic('plus', 13)}<b>Start a new agent</b><span class="faint">opens the launcher with this as its instructions</span></label>
        </div></label>
        <label>Instruction<textarea id="wsInstr" placeholder="e.g. Refactor this into a pure function and add a unit test">${esc(instr)}</textarea></label>
        <div class="hint">The agent receives your instruction followed by the file path, line numbers and the code. ${kbd('Ctrl+Enter')} to send.</div>
        <div class="acts"><button type="button" class="btn" id="wsCancel">Cancel</button><button class="btn pri" id="wsSend">${ic('send', 13)} Send</button></div>
      </div>`, true);
    const ta = $('#wsInstr'); ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length);
    $('#wsCancel').onclick = closeModal;
    const go = async () => {
      const text = ta.value.trim(); const sid = ($('#modal input[name=wsAgent]:checked') || {}).value;
      if (!text) { ta.focus(); return toast('Write an instruction first', true); }
      const msg = delegateText(text, s);
      if (sid === '__new' || !sid) { closeModal(); launchFor(msg, `${o.explain ? 'Explain' : 'Edit'} ${base(s.path)}`); return; }
      const btn = $('#wsSend'); btn.disabled = true;
      try { const r = await api('POST', `/api/sessions/${sid}/message`, { text: msg }); closeModal(); const a = list.find(x => x.sessionId === sid);
        toast(`Sent to ${a ? a.name : 'agent'}${r && r.delivered === 'resumed' ? ' (resumed)' : ''}`); log(`Sent ${s.path}:${s.a}-${s.b} to ${a ? a.name : sid}`); }
      catch (e) { btn.disabled = false; fail(e); }
    };
    $('#wsSend').onclick = go;
    ta.addEventListener('keydown', e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); go(); } });
  }
  async function launchFor(prompt, name) {
    try {
      if (typeof launchModal === 'function') await launchModal({ projectId: W.pid, name: name || '' });
      else if (typeof ACT !== 'undefined' && ACT.launch) ACT.launch({ dataset: { project: W.pid } });
      if (prompt) { const t = $('#modal textarea[name=prompt]'); if (t) { t.value = prompt; } }
    } catch (e) { fail(e); }
  }

  // ---------------- quick open ----------------
  async function fileList() {
    const mine = W; if (!mine) return [];
    if (mine.files && Date.now() - mine.filesAt < 30000) return mine.files;
    const r = await api('GET', `/api/ide/${mine.pid}/files`);
    if (W !== mine) throw new Error('Workspace closed'); // never cache another project's list
    mine.files = r.files; mine.filesAt = Date.now(); return mine.files;
  }
  function fuzzy(q, s) {
    const b = s.lastIndexOf('/') + 1;
    // prefer a match entirely inside the file name, then fall back to the whole path
    if (b > 0 && !q.includes('/')) { const m = fuzzyFrom(q, s, b); if (m) { m.score += 8; return m; } }
    return fuzzyFrom(q, s, 0);
  }
  function fuzzyFrom(q, s, from) {
    const sl = s.toLowerCase(); const b = sl.lastIndexOf('/') + 1; let qi = 0, score = 0, last = -2; const pos = [];
    for (let i = from; i < sl.length && qi < q.length; i++) {
      if (sl[i] !== q[qi]) continue;
      let sc = 1; if (i === last + 1) sc += 5; if (i >= b) sc += 2; if (i === b || '/._- '.includes(s[i - 1] || '/')) sc += 4; if (s[i] !== sl[i] && s[i - 1] && s[i - 1] === s[i - 1].toLowerCase()) sc += 2;
      score += sc; pos.push(i); last = i; qi++;
    }
    if (qi < q.length) return null;
    return { score: score - s.length * 0.02 - (pos[0] < b ? 2 : 0), pos };
  }
  const hl = (s, pos) => { const set = new Set(pos); let h = ''; for (let i = 0; i < s.length; i++) h += set.has(i) ? `<b>${esc(s[i])}</b>` : esc(s[i]); return h; };
  let QO = null;
  function quickOpen() {
    if (!W) return; if (QO) { QO.input.focus(); QO.input.select(); return; }
    const box = document.createElement('div'); box.className = 'ws-qo'; box.setAttribute('role', 'dialog'); box.setAttribute('aria-label', 'Go to file');
    box.innerHTML = `<div class="ws-qoin"><button type="button" class="iconbtn ws-ib ws-cmp-only" data-w="closeQO" title="Close" aria-label="Close">${ic('arrow-left', 18)}</button>${ic('search', 14)}<input placeholder="${W.mode === 'cmp' ? 'File name, or name:line' : 'Search files by name (append :line to jump)'}" spellcheck="false" autocapitalize="off" autocomplete="off" aria-label="File name"><span class="faint small ws-nocmp">${kbd('Enter')} open · ${kbd('Ctrl+Enter')} to the side</span></div><div class="ws-qol" role="listbox"><div class="ws-hint">Loading files…</div></div>`;
    W.root.appendChild(box);
    if (W.mode === 'cmp') pushLayer('qo'); // full screen on compact widths: Back closes it
    const input = box.querySelector('input'), listEl = box.querySelector('.ws-qol');
    QO = { box, input, sel: 0, items: [] };
    const recent = () => { const o = []; for (const g of W.groups) for (const t of g.tabs) if (t.kind === 'file' && !o.includes(t.path)) o.push(t.path); return o; };
    const draw = files => {
      let q = input.value.trim(); const lm = /:(\d+)$/.exec(q); if (lm) q = q.slice(0, lm.index);
      const qq = q.replace(/\s+/g, '').replace(/\\/g, '/').toLowerCase();
      let items;
      if (!qq) { const r = recent(); items = [...r, ...files.filter(f => !r.includes(f)).slice(0, 40)].slice(0, 50).map(f => ({ f, pos: [], recent: r.includes(f) })); }
      else { items = []; for (const f of files) { const m = fuzzy(qq, f); if (m) items.push({ f, ...m }); } items.sort((a, b) => b.score - a.score); items = items.slice(0, 60); }
      QO.items = items; QO.line = lm ? +lm[1] : 0; QO.sel = Math.min(QO.sel, Math.max(0, items.length - 1));
      listEl.innerHTML = items.length ? items.map((it, i) => { const b = it.f.lastIndexOf('/') + 1; return `<div class="ws-qoi ${i === QO.sel ? 'sel' : ''}" role="option" aria-selected="${i === QO.sel}" data-i="${i}">${ic(fileIcon(it.f), 14)}<span class="nm">${hl(it.f.slice(b), it.pos.filter(p => p >= b).map(p => p - b))}</span><span class="ws-dir">${hl(it.f.slice(0, Math.max(0, b - 1)), it.pos.filter(p => p < b))}</span>${it.recent ? '<em>open</em>' : ''}</div>`; }).join('')
        : `<div class="ws-hint">No matching files</div>`;
      const s = listEl.querySelector('.sel'); s && s.scrollIntoView({ block: 'nearest' });
    };
    let files = [];
    fileList().then(f => { files = f; if (QO && QO.box === box) draw(files); }).catch(e => { if (QO && QO.box === box) listEl.innerHTML = `<div class="ws-hint err">${esc(e.message)}</div>`; });
    const pick = (i, side) => { const it = QO.items[i]; if (!it) return; const line = QO.line; closeQuickOpen(); openFile(it.f, { line: line || undefined, side }).catch(fail); };
    input.addEventListener('input', () => { QO.sel = 0; draw(files); });
    input.addEventListener('keydown', e => {
      if (e.key === 'ArrowDown') { e.preventDefault(); QO.sel = Math.min(QO.items.length - 1, QO.sel + 1); draw(files); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); QO.sel = Math.max(0, QO.sel - 1); draw(files); }
      else if (e.key === 'Enter') { e.preventDefault(); pick(QO.sel, e.ctrlKey || e.metaKey); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeQuickOpen(); focusEditor(); }
    });
    listEl.addEventListener('mousedown', e => { const r = e.target.closest('.ws-qoi'); if (r) { e.preventDefault(); pick(+r.dataset.i, e.ctrlKey); } });
    // full screen on compact widths stays until closed (the keyboard going down blurs the field)
    input.addEventListener('blur', () => setTimeout(() => { if (QO && QO.box === box && !cmp() && !box.contains(document.activeElement)) closeQuickOpen(); }, 120));
    input.focus();
  }
  function closeQuickOpen() { if (QO) { QO.box.remove(); QO = null; } leaveLayer('qo'); }

  // ---------------- bottom panel: terminal / search / output ----------------
  function showPanelTab(tab) {
    if (W.mode === 'cmp') { // the panel is the Terminal pane (terminal, output); search is its own full-screen layer
      if (tab === 'search') { setPane('search'); pushLayer('search'); renderPanel(); }
      else { W.layout.bottomTab = tab; lsSet(LS.layout, W.layout); if (W.pane !== 'terminal') setPane('terminal'); else { renderPanel(); if (tab === 'terminal') ensureTerminal(); } }
    } else { W.layout.bottomTab = tab; if (!W.layout.bottomOpen) W.layout.bottomOpen = true; applyLayout(); renderPanel(); }
    if (tab === 'terminal') { ensureTerminal(); if (W.mode !== 'cmp') setTimeout(() => { const t = W && W.term.list.find(x => x.id === W.term.active); t && t.term.focus(); }, 30); }
    if (tab === 'search') setTimeout(() => { const i = W && W.root.querySelector('.ws-sin'); i && i.focus(); }, 0);
    if (tab === 'output') renderOutput();
  }
  function renderPanel() {
    if (!W) return; const L = W.layout; const T = W.term; const cur = ptab();
    const tabs = [['terminal', 'Terminal'], ['search', 'Search'], ['output', 'Output']];
    let right = '';
    if (cur === 'terminal') {
      // the chips scroll on their own on compact widths, so New and Kill stay on screen (display: contents elsewhere)
      right = `<span class="ws-tchips">${T.list.map((t, i) => `<button class="ws-tchip ${t.id === T.active ? 'on' : ''} ${t.alive ? '' : 'dead'}" data-w="term" data-id="${t.id}" title="${esc(t.cwd || '')}${t.alive ? '' : ' (exited)'}">${ic('terminal', 12)}<span>${i + 1}: ${esc(t.name)}</span><span class="ws-x" data-w="termClose" data-id="${t.id}" title="Kill terminal" role="button" aria-label="Kill terminal">${ic('x', 12)}</span></button>`).join('')}</span>`
        + ib('newTerm', 'plus', 'New terminal (Ctrl+Shift+`)') + (T.active ? ib('killTerm', 'trash-2', 'Kill terminal') : '');
    } else if (cur === 'output') right = ib('clearOutput', 'trash-2', 'Clear output');
    // compact widths: no Search tab (it has its own layer), no maximize or hide (the pane is the whole screen)
    W.root.querySelector('.ws-ptabs').innerHTML = tabs.map(([k, l]) => `<button class="ws-ptab ${cur === k ? 'on' : ''} ${k === 'search' ? 'ws-nocmp' : ''}" role="tab" aria-selected="${cur === k}" data-w="ptab" data-tab="${k}">${l}${k === 'search' && W.search.results ? ` <b>${W.search.results.length}${W.search.truncated ? '+' : ''}</b>` : ''}</button>`).join('')
      + `<span class="grow"></span><span class="ws-pacts">${right}<span class="ws-vsep ws-nocmp"></span>${ib('maxPanel', L.bottomMax ? 'minimize-2' : 'maximize-2', L.bottomMax ? 'Restore panel size' : 'Maximize panel', '', 'ws-nocmp')}${ib('closePanel', 'x', 'Hide panel (Ctrl+J)', '', 'ws-nocmp')}</span>`;
    W.root.querySelectorAll('.ws-pane').forEach(p => p.hidden = p.dataset.pane !== cur);
    if (cur === 'search' && !W.root.querySelector('.ws-sin')) renderSearch();
  }
  // --- terminal
  function termSocket() {
    const T = W.term; if (T.ws && T.ws.readyState <= 1) return T.ws;
    const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/ide/term?pid=${encodeURIComponent(W.pid)}`);
    T.ws = ws; const mine = W;
    ws.onopen = () => { const q = T.queue; T.queue = []; q.forEach(m => ws.send(m)); };
    ws.onmessage = ev => {
      if (W !== mine) return; let m; try { m = JSON.parse(ev.data); } catch { return; }
      const t = T.list.find(x => x.id === m.id); if (!t) return;
      if (m.t === 'out') t.term.write(m.d);
      else if (m.t === 'opened') { t.name = m.shell || t.name; t.cwd = m.cwd; t.alive = true; renderPanel(); }
      else if (m.t === 'exit') { t.alive = false; t.term.write(`\r\n\x1b[90m[process exited${m.code != null ? ' with code ' + m.code : ''}${m.error ? ': ' + m.error : ''}]\x1b[0m\r\n`); renderPanel(); }
    };
    ws.onclose = ev => {
      if (W !== mine) return; T.ws = null;
      for (const t of T.list) if (t.alive) { t.alive = false; t.term.write('\r\n\x1b[90m[connection to Dandori closed]\x1b[0m\r\n'); }
      if (ev.code === 1006 && !T.warned) { T.warned = true; log('Terminal connection was refused or lost (terminals only work on this PC with IDE mode on).', true); }
      renderPanel();
    };
    return ws;
  }
  function tsend(o) { const ws = termSocket(); const s = JSON.stringify(o); if (ws.readyState === 1) ws.send(s); else W.term.queue.push(s); }
  // the first terminal, once: several callers may ask while xterm is still loading
  function ensureTerminal() { if (W && !W.term.list.length && !W.term.creating) newTerminal(); else fitTerms(); }
  const termFont = () => W && W.mode === 'cmp' ? 13 : 12.5;
  async function newTerminal(cwd) {
    if (!W) return; const mine = W;
    if (W.mode === 'cmp') { if (W.layout.bottomTab !== 'terminal') { W.layout.bottomTab = 'terminal'; lsSet(LS.layout, W.layout); } if (W.pane !== 'terminal') setPane('terminal', { noEnsure: true }); else renderPanel(); }
    else if (!W.layout.bottomOpen || W.layout.bottomTab !== 'terminal') { W.layout.bottomOpen = true; W.layout.bottomTab = 'terminal'; applyLayout(); }
    let lib; W.term.creating = true;
    try { lib = await loadXterm(); } catch (e) { mine.term.creating = false; return fail(e); }
    mine.term.creating = false;
    if (W !== mine) return;
    const id = 't' + (++W.term.seq) + '_' + Date.now().toString(36);
    const el = document.createElement('div'); el.className = 'ws-term'; W.root.querySelector('.ws-termhost').appendChild(el);
    const term = new lib.Terminal({ fontFamily: '"IBM Plex Mono", "Cascadia Code", Consolas, monospace', fontSize: termFont(), lineHeight: 1.15, theme: termTheme(), cursorBlink: !reduceMotion(), scrollback: 5000, allowProposedApi: false, macOptionIsMeta: true });
    const fit = new lib.FitAddon(); term.loadAddon(fit); term.open(el);
    term.attachCustomKeyEventHandler(e => {
      if (e.type !== 'keydown') return true;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c' && term.hasSelection()) { navigator.clipboard.writeText(term.getSelection()); term.clearSelection(); return false; }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'v') return false; // let the browser paste
      return true;
    });
    const t = { id, term, fit, el, name: W.info ? W.info.shell : 'shell', alive: false, cwd: '' };
    W.term.list.push(t);
    term.onData(d => tsend({ t: 'in', id, d }));
    term.onResize(({ cols, rows }) => tsend({ t: 'resize', id, cols, rows }));
    activateTerminal(id);
    try { fit.fit(); } catch {}
    tsend({ t: 'open', id, cols: term.cols, rows: term.rows, cwd: cwd || '' });
    renderPanel(); renderSeg(); if (W.mode !== 'cmp') term.focus(); // on a phone a tap on the terminal brings up the keyboard
  }
  function activateTerminal(id) {
    W.term.active = id; W.term.list.forEach(t => t.el.hidden = t.id !== id); renderPanel();
    const t = W.term.list.find(x => x.id === id); if (t) { fitTerms(); if (W.mode !== 'cmp') t.term.focus(); }
  }
  function killTerminal(id) {
    const T = W.term; const i = T.list.findIndex(x => x.id === id); if (i < 0) return;
    const t = T.list[i]; if (t.alive) tsend({ t: 'kill', id }); try { t.term.dispose(); } catch {} t.el.remove(); T.list.splice(i, 1);
    if (T.active === id) { T.active = null; const n = T.list[i] || T.list[i - 1]; if (n) activateTerminal(n.id); }
    renderPanel(); renderSeg();
  }
  let fitRaf = 0;
  function fitTerms() {
    if (fitRaf) return; fitRaf = requestAnimationFrame(() => { fitRaf = 0; if (!W) return; const t = W.term.list.find(x => x.id === W.term.active); if (t && t.el.offsetWidth > 0 && t.el.offsetHeight > 0) { try { t.fit.fit(); } catch {} } });
  }
  // --- search
  function openSearch() {
    if (!W) return; const s = selectionInfo(); const ed = activeEditor();
    if (ed && s && !ed.getSelection().isEmpty() && s.a === s.b) W.search.q = ed.getModel().getValueInRange(ed.getSelection());
    showPanelTab('search'); renderSearch();
    const i = W.root.querySelector('.ws-sin'); if (i) { i.focus(); i.select(); }
    if (W.search.q) runSearch();
  }
  function renderSearch() {
    const S2 = W.search; const pane = W.root.querySelector('[data-pane=search]');
    const opt = (k, icon, t) => `<button class="iconbtn ws-opt ${S2[k] ? 'on' : ''}" data-w="sopt" data-opt="${k}" title="${t}" aria-pressed="${S2[k]}">${ic(icon, 15)}</button>`;
    pane.innerHTML = `<div class="ws-sbar"><button type="button" class="iconbtn ws-ib ws-cmp-only" data-w="closeSearch" title="Close search" aria-label="Close search">${ic('arrow-left', 18)}</button><div class="ws-sfield">${ic('search', 14)}<input class="ws-sin" placeholder="Search in files" spellcheck="false" autocapitalize="off" autocomplete="off" aria-label="Search text" value="${esc(S2.q)}">${opt('case', 'case-sensitive', 'Match case')}${opt('word', 'whole-word', 'Whole word')}${opt('regex', 'regex', 'Regular expression')}</div><span class="ws-ssum faint small"></span></div><div class="ws-sres"></div>`;
    const inp = pane.querySelector('.ws-sin'); let t;
    inp.addEventListener('input', () => { S2.q = inp.value; clearTimeout(t); t = setTimeout(() => { if (W && W.search === S2) runSearch(); }, 350); });
    inp.addEventListener('keydown', e => { if (e.key === 'Enter') { clearTimeout(t); runSearch(); } if (e.key === 'Escape') { e.stopPropagation(); if (W.mode === 'cmp') UI.closeSearch(); else focusEditor(); } if (e.key === 'ArrowDown') { const f = pane.querySelector('.ws-shit'); if (f) { e.preventDefault(); f.focus(); } } });
    renderSearchResults();
  }
  let searchSeq = 0;
  async function runSearch() {
    if (!W) return; const mine = W;
    const S2 = W.search; const q = S2.q.trim(); const pid = W.pid; const seq = ++searchSeq;
    if (!q) { S2.results = null; renderSearchResults(); renderPanel(); return; }
    S2.busy = true; renderSearchResults();
    try {
      const r = await api('GET', `/api/ide/${pid}/search?q=${encodeURIComponent(q)}&case=${S2.case ? 1 : 0}&regex=${S2.regex ? 1 : 0}&word=${S2.word ? 1 : 0}`);
      if (W !== mine || seq !== searchSeq) return;
      S2.results = r.results; S2.truncated = r.truncated; S2.timedOut = !!r.timedOut; S2.error = null;
    } catch (e) { if (W !== mine || seq !== searchSeq) return; S2.results = []; S2.error = e.message; }
    S2.busy = false; renderSearchResults(); renderPanel();
  }
  function renderSearchResults() {
    const S2 = W.search; const pane = W.root.querySelector('[data-pane=search]'); const el = pane.querySelector('.ws-sres'); const sum = pane.querySelector('.ws-ssum'); if (!el) return;
    if (S2.busy) { sum.textContent = 'Searching…'; return; }
    if (S2.error) { sum.textContent = ''; el.innerHTML = `<div class="ws-hint err">${esc(S2.error)}</div>`; return; }
    if (!S2.results) { sum.textContent = ''; el.innerHTML = `<div class="ws-hint">Type to search the contents of every file in the project${W.git.on ? ' (uses git grep; respects .gitignore)' : ''}.</div>`; return; }
    const by = new Map(); for (const r of S2.results) { if (!by.has(r.file)) by.set(r.file, []); by.get(r.file).push(r); }
    sum.textContent = S2.results.length ? `${S2.results.length}${S2.truncated ? '+' : ''} result${S2.results.length === 1 ? '' : 's'} in ${by.size} file${by.size === 1 ? '' : 's'}${S2.timedOut ? ' (the search took too long and was stopped; try a simpler pattern)' : S2.truncated ? ' (showing the first ones)' : ''}` : S2.timedOut ? 'The search took too long and was stopped. Try a simpler pattern.' : 'No results';
    el.innerHTML = [...by.entries()].map(([f, rs]) => {
      const closed = S2.collapsed.has(f);
      return `<div class="ws-sfile"><button class="ws-sfh" data-w="sfile" data-file="${esc(f)}" aria-expanded="${!closed}">${ic(closed ? 'chevron-right' : 'chevron-down', 13)}${ic(fileIcon(f), 13)}<span class="nm">${esc(base(f))}</span><span class="ws-dir">${esc(dirOf(f))}</span><b class="cnt">${rs.length}</b></button>
        ${closed ? '' : rs.map(r => {
          // r.col is the column in the full line (where the editor opens); r.text may be a snippet starting at r.textStart
          const t = r.text, c = Math.max(0, r.col - (r.textStart || 0)); const s0 = Math.max(0, c - 60);
          return `<button class="ws-shit" data-w="shit" data-file="${esc(f)}" data-line="${r.line}" data-col="${r.col}" data-len="${r.len}"><span class="ln">${r.line}</span><span class="tx">${s0 || r.textStart ? '…' : ''}${esc(t.slice(s0, c))}<mark>${esc(t.slice(c, c + r.len))}</mark>${esc(t.slice(c + r.len, c + r.len + 200))}</span></button>`; }).join('')}</div>`;
    }).join('');
    el.onkeydown = e => {
      const items = [...el.querySelectorAll('.ws-sfh, .ws-shit')]; const i = items.indexOf(document.activeElement); if (i < 0) return;
      if (e.key === 'ArrowDown') { e.preventDefault(); items[Math.min(items.length - 1, i + 1)].focus(); }
      if (e.key === 'ArrowUp') { e.preventDefault(); i === 0 ? pane.querySelector('.ws-sin').focus() : items[i - 1].focus(); }
    };
  }
  // --- output
  function renderOutput() {
    if (!W) return; const el = W.root.querySelector('.ws-output');
    const atEnd = el.scrollTop + el.clientHeight >= el.scrollHeight - 4;
    el.innerHTML = W.out.length ? W.out.map(o => `<div class="${o.err ? 'err' : ''}"><span class="t">${new Date(o.at).toLocaleTimeString()}</span>${esc(o.msg)}</div>`).join('') : '<div class="faint">Workspace activity (saves, reloads, messages to agents) shows up here.</div>';
    if (atEnd) el.scrollTop = el.scrollHeight;
  }

  // ---------------- keyboard ----------------
  function onKey(e) {
    if (!W || !document.body.contains(W.root)) return;
    if (!$('#modal').hidden || (document.getElementById('palette') && !document.getElementById('palette').hidden)) return;
    // AltGr arrives as Ctrl+Alt on Windows: a character typed with it (\ on German/Swiss/French/Spanish layouts, ą on
    // Polish…) must reach the editor, so every shortcut below that doesn't use Alt requires !e.altKey, and the Alt ones
    // match the character produced
    const mod = e.ctrlKey || e.metaKey; const k = e.key.toLowerCase(); const inTerm = !!(e.target.closest && e.target.closest('.ws-term'));
    // in the terminal, Ctrl+P / Ctrl+J / Ctrl+S / Ctrl+\ belong to the shell (history, newline, XOFF, SIGQUIT);
    // on a Mac the Cmd versions still work there
    const cmd = inTerm ? (IS_MAC && e.metaKey) : mod;
    let fn = null;
    if (mod && e.shiftKey && !e.altKey && k === 'p' && window.PALETTE && window.PALETTE.open) fn = () => window.PALETTE.open(); // not Monaco's own command list
    else if (cmd && !e.shiftKey && !e.altKey && k === 'p') fn = quickOpen;
    else if (mod && e.shiftKey && !e.altKey && k === 'f') fn = openSearch;
    else if (cmd && !e.shiftKey && !e.altKey && k === 's') fn = () => { const d = activeDoc(); if (d) saveDoc(d); };
    else if (mod && e.shiftKey && !e.altKey && k === 's') fn = null;
    else if (mod && !e.shiftKey && !e.altKey && k === 'w' && !inTerm) fn = () => { const g = grp(); g && g.active && closeTab(g, g.active); };
    else if (mod && !e.shiftKey && !e.altKey && k === 'b' && !inTerm) fn = () => toggle('explorer');
    else if (mod && e.altKey && k === 'b') fn = () => toggle('agents');
    else if (cmd && !e.shiftKey && !e.altKey && k === 'j') fn = () => toggle('bottom');
    else if (mod && !e.shiftKey && !e.altKey && (e.code === 'Backquote' || k === '`')) fn = () => { if (W.layout.bottomOpen && W.layout.bottomTab === 'terminal' && inTerm) toggle('bottom', false); else showPanelTab('terminal'); };
    else if (mod && e.shiftKey && !e.altKey && (e.code === 'Backquote' || k === '~' || k === '`')) fn = () => newTerminal();
    else if (cmd && !e.shiftKey && !e.altKey && (e.code === 'Backslash' || k === '\\')) fn = () => W.groups.length > 1 ? (W.ag = W.ag ? 0 : 1, markActiveGroup(), focusEditor()) : splitEditor();
    else if (mod && !e.altKey && (k === 'pagedown' || k === 'pageup') && !inTerm) fn = () => { const g = grp(); if (!g || !g.tabs.length) return; const i = g.tabs.findIndex(t => t.key === g.active); const n = g.tabs[(i + (k === 'pagedown' ? 1 : -1) + g.tabs.length) % g.tabs.length]; showTab(g, n.key); focusEditor(); };
    // matched on the character, not the key position: AltGr+A types ą on Polish layouts and must not trigger this
    else if (mod && e.altKey && !e.shiftKey && (k === 'a' || (IS_MAC && e.code === 'KeyA'))) fn = () => sendSelection();
    if (!fn) return;
    e.preventDefault(); e.stopPropagation(); closeMenu(); fn();
  }

  // ---------------- project switching / public API ----------------
  // with the app's router present, changing the hash remounts us (keeps its route state in sync); without it, switch in place
  function goProject(view, pid) {
    if (typeof window.renderWorkspace === 'function' && location.hash !== '#/workspace/' + pid) { location.hash = '#/workspace/' + pid; return; }
    history.replaceState(null, '', '#/workspace/' + pid); start(view, pid);
  }
  function switchProject(pid) { goProject(W.view, pid); }
  function openFileApi(projectId, relPath, line) {
    if (W && W.pid === projectId) return openFile(relPath, { line }).catch(fail);
    pendingOpen = { pid: projectId, path: relPath, line };
    if (W) { switchProject(projectId); return; }
    location.hash = '#/workspace/' + projectId;
  }
  // the editor actions a keyboard reaches by shortcut; on compact widths they are in the More sheet
  function editorItems() {
    const d = activeDoc(), t = activeTab(); if (!d || !t) return [];
    const real = t.path.startsWith('\0') ? null : t.path;
    return [
      { label: 'Save', icon: 'save', disabled: d.deleted || !isDirty(d), run: () => saveDoc(d) },
      { label: 'Find…', icon: 'search', run: () => edCmd('actions.find') },
      { label: 'Replace…', icon: 'arrow-right-left', disabled: !!d.deleted, run: () => edCmd('editor.action.startFindReplaceAction') },
      { label: 'Go to line…', icon: 'list', run: () => edCmd('editor.action.gotoLine') },
      { label: 'Send selection to an agent…', icon: 'send', run: () => sendSelection() },
      { label: 'Ask an agent to explain this', icon: 'message-circle-question', run: () => sendSelection({ explain: true }) },
      { label: 'Compare with HEAD', icon: 'git-compare', disabled: !W.git.on || !real, run: () => openDiff(real) },
      { label: 'Close file', icon: 'x', run: () => { const g = grp(); g && g.active && closeTab(g, g.active); } },
    ];
  }
  function wsMenuItems() {
    const c = W.mode === 'cmp';
    return [
      ...(c && window.PALETTE ? [{ label: 'All commands…', icon: 'command', run: () => window.PALETTE.open() }] : []),
      { label: 'Go to file…', icon: 'search', keys: 'Ctrl+P', run: quickOpen },
      { label: 'Search in files', icon: 'text-search', keys: 'Ctrl+Shift+F', run: openSearch },
      { label: 'New terminal', icon: 'terminal', keys: 'Ctrl+Shift+`', run: () => newTerminal() },
      ...(c && W.pane === 'editor' && activeDoc() ? [{ sep: 1 }, ...editorItems()] : []),
      { sep: 1 },
      { label: 'Word wrap: ' + (prefs.wrap ? 'on' : 'off'), icon: 'wrap-text', run: toggleWrap },
      ...(c ? [] : [{ label: (prefs.minimap ? 'Hide' : 'Show') + ' minimap', icon: 'map', run: toggleMinimap }]),
      { label: 'Auto save: ' + (prefs.autoSave ? 'on' : 'off'), icon: 'save', run: () => UI.autoSave() },
      { label: (prefs.showIgnored ? 'Hide' : 'Show') + ' .git and node_modules', icon: prefs.showIgnored ? 'eye-off' : 'eye', run: () => UI.hidden() },
      { sep: 1 },
      ...(c ? [] : [{ label: 'Reset layout', icon: 'layout-grid', run: () => { W.layout = { ...DEF_LAYOUT }; applyLayout(); renderGroupSizes(); renderPanel(); } }]),
      { label: 'Open another project…', icon: 'folder', run: () => { const r = W.root.querySelector('[data-w=projMenu]').getBoundingClientRect(); UI.projMenu({ getBoundingClientRect: () => r }); } },
    ];
  }
  function commands() {
    if (!W) return [];
    const c = (id, title, keys, run, icon) => ({ id: 'ws.' + id, title, group: 'Workspace', keys, run, icon });
    const cm = W.mode === 'cmp';
    return [
      c('open', 'Open file…', 'Ctrl+P', quickOpen), c('search', 'Search in files', 'Ctrl+Shift+F', openSearch), c('term', 'New terminal', 'Ctrl+Shift+`', () => newTerminal()),
      // compact widths: the panes; wider: the panels
      ...(cm ? [c('pane.files', 'Show files', '', () => setPane('files'), 'folder'), c('pane.editor', 'Show editor', '', () => setPane('editor'), 'file-code'),
        c('pane.terminal', 'Show terminal', '', () => setPane('terminal'), 'terminal'), c('pane.agents', 'Show agents', '', () => setPane('agents'), 'bot')]
        : [c('explorer', 'Toggle explorer', 'Ctrl+B', () => toggle('explorer')), c('agents', 'Toggle agents panel', 'Ctrl+Alt+B', () => toggle('agents')), c('bottom', 'Toggle bottom panel', 'Ctrl+J', () => toggle('bottom')),
          c('split', 'Split editor', 'Ctrl+\\', () => splitEditor())]),
      c('diff', 'Compare with HEAD', '', () => { const d = activeDoc(); d ? openDiff(d.path) : toast('Open a file first', true); }),
      c('send', 'Send selection to agent…', 'Ctrl+Alt+A', () => sendSelection()), c('explain', 'Ask an agent to explain this', '', () => sendSelection({ explain: true })),
      c('save', 'Save', 'Ctrl+S', () => { const d = activeDoc(); d && saveDoc(d); }), c('saveAll', 'Save all', '', () => { for (const d of W.docs.values()) if (isDirty(d)) saveDoc(d); }),
      // editor commands, so nothing needs a keyboard shortcut
      c('undo', 'Undo', 'Ctrl+Z', () => edCmd('undo'), 'undo-2'), c('redo', 'Redo', 'Ctrl+Y', () => edCmd('redo'), 'redo-2'),
      c('find', 'Find in file', 'Ctrl+F', () => edCmd('actions.find'), 'search'), c('replace', 'Replace in file', 'Ctrl+H', () => edCmd('editor.action.startFindReplaceAction'), 'arrow-right-left'),
      c('gotoLine', 'Go to line…', 'Ctrl+G', () => edCmd('editor.action.gotoLine'), 'list'), c('comment', 'Toggle line comment', 'Ctrl+/', () => edCmd('editor.action.commentLine'), 'code'),
      c('format', 'Format document', 'Shift+Alt+F', () => edCmd('editor.action.formatDocument'), 'sliders-horizontal'), c('selectAll', 'Select all', 'Ctrl+A', () => edCmd('editor.action.selectAll')),
      c('close', 'Close file', 'Ctrl+W', () => { const g = grp(); g && g.active ? closeTab(g, g.active) : toast('No file is open', true); }, 'x'),
      c('reveal', 'Reveal file in explorer', '', () => { const t = activeTab(); t && !t.path.startsWith('\0') ? reveal(t.path) : toast('Open a file first', true); }, 'list-tree'),
      c('copyPath', 'Copy relative path of file', '', () => { const t = activeTab(); t && !t.path.startsWith('\0') ? copy(t.path) : toast('Open a file first', true); }, 'copy'),
      c('wrap', 'Toggle word wrap', '', toggleWrap, 'wrap-text'),
      c('minimap', 'Toggle minimap', '', toggleMinimap), c('autosave', 'Toggle auto save', '', () => UI.autoSave()), c('changes', 'Show changed files', '', () => UI.branch()),
    ];
  }
  let paletteDone = false;
  function registerPalette() {
    if (paletteDone || !window.PALETTE || typeof window.PALETTE.register !== 'function') return;
    paletteDone = true; try { window.PALETTE.register(() => commands()); } catch { paletteDone = false; }
  }
  window.addEventListener('load', registerPalette);
  setTimeout(registerPalette, 0);

  window.WS = { mount, unmount, quickOpen: () => quickOpen(), openFile: openFileApi };
})();
