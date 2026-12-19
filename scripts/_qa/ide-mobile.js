// Interaction QA of the responsive workspace (IDE mode) on a running sandbox: single pane on compact widths, long-press
// menus, full-screen search and go to file, state kept across pane switches and across fold/unfold.
//   npx electron scripts/_qa/ide-mobile.js <outdir> <port> <projectId> <file in project> <search text>
// Needs IDE mode on and a project with a folder. Never point it at the live Dandori (4317).
// Prints one line per check and exits with code 1 if any failed; screenshots go to <outdir>.
const { app, BrowserWindow } = require('electron'); const fs = require('fs'); const path = require('path');
app.on('window-all-closed', () => {});
const args = process.argv.slice(process.argv.findIndex(a => /ide-mobile\.js$/.test(a)) + 1);
const [outDir, port, pid, file, needle] = args;
app.setPath('userData', path.join(__dirname, 'profile-ide'));
const wait = ms => new Promise(r => setTimeout(r, ms));
let failed = 0;
const check = (name, ok, info) => { if (!ok) failed++; console.log(`${ok ? 'pass' : 'FAIL'}  ${name}${info !== undefined ? '  ' + JSON.stringify(info) : ''}`); };

app.whenReady().then(async () => {
  fs.mkdirSync(outDir, { recursive: true });
  const win = new BrowserWindow({ width: 360, height: 780, useContentSize: true, show: false, webPreferences: { offscreen: true } });
  const js = s => win.webContents.executeJavaScript(s);
  const shot = async name => fs.writeFileSync(path.join(outDir, name + '.png'), (await win.webContents.capturePage()).toPNG());
  const until = async (expr, ms = 8000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await js(expr).catch(() => false)) return true; await wait(150); } return false; };
  const resize = async (w, h) => { win.setContentSize(w, h); await wait(700); };
  const mp = () => js(`document.querySelector('.ws') && document.querySelector('.ws').dataset.mp`);
  const ed = `(window.monaco && monaco.editor.getEditors().find(e => e.getModel() && e.getDomNode() && e.getDomNode().closest('.ws-ed')))`;
  try {
    // a clean start: no saved pane, layout or tabs
    await win.loadURL(`http://localhost:${port}/`); await js('localStorage.clear()');
    await win.loadURL(`http://localhost:${port}/#/workspace/${pid}`);
    await js("document.documentElement.classList.remove('app-chrome')").catch(() => {});
    check('workspace mounts in compact mode', await until(`!!document.querySelector('.ws.cmp.ready')`, 15000));
    check('starts on the Files pane', await mp() === 'files');
    check('workspace fills the screen under the top bar', await js(`(() => { const r = document.querySelector('.ws').getBoundingClientRect(); return Math.abs(r.bottom - innerHeight) <= 2 && document.scrollingElement.scrollHeight <= innerHeight + 1; })()`));
    check('no horizontal page overflow', await js('document.scrollingElement.scrollWidth <= document.documentElement.clientWidth + 1'));
    check('only one pane on screen', await js(`['.ws-explorer', '.ws-center', '.ws-agents'].filter(s => document.querySelector(s).offsetWidth > 0).length === 1`));
    check('pane switcher shows four views', await js(`[...document.querySelectorAll('.ws-segb')].map(b => b.textContent.trim()).join(',')`) === 'Files,Editor,Terminal,Agents');
    await until(`!!document.querySelector('.ws-row[data-path="${file}"]')`);
    await shot('01-files');
    await js(`document.querySelector('.ws-segb[data-pane=editor]').click()`); await wait(300);
    check('empty editor offers touch actions, not shortcuts', await js(`(() => { const b = [...document.querySelectorAll('.ws-watermark button.ws-wmr')].map(x => x.textContent.trim()); return b.includes('Browse files') && b.includes('Go to file') && !document.querySelector('.ws-watermark kbd'); })()`));
    await shot('01b-editor-empty');
    await js(`document.querySelector('.ws-segb[data-pane=files]').click()`); await wait(200);

    // open a file: the editor pane, full width
    await js(`document.querySelector('.ws-row[data-path="${file}"]').click()`);
    check('opening a file shows the editor pane', await until(`document.querySelector('.ws').dataset.mp === 'editor' && !!${ed}`));
    await wait(400);
    check('editor fills the width', await js(`(() => { const r = document.querySelector('.ws-edwrap').getBoundingClientRect(); return r.width >= innerWidth - 2 && r.height > 300; })()`));
    check('no minimap on compact widths', await js(`${ed}.getOption(monaco.editor.EditorOption.minimap).enabled === false`));
    await js(`(() => { const e = ${ed}; e.setPosition({ lineNumber: 40, column: 7 }); e.revealLineInCenter(40); })()`);
    await shot('02-editor');

    // terminal pane: created once, kept across switches
    await js(`document.querySelector('.ws-segb[data-pane=terminal]').click()`);
    check('terminal pane opens a terminal', await until(`document.querySelectorAll('.ws-term .xterm').length === 1 && document.querySelector('.ws-term').offsetHeight > 100`));
    await until(`document.querySelector('.ws-term .xterm-rows') && document.querySelector('.ws-term .xterm-rows').textContent.trim().length > 0`, 8000);
    const termText = await js(`document.querySelector('.ws-term .xterm-rows').textContent.trim()`);
    check('New and Kill terminal stay on screen', await js(`['newTerm', 'killTerm'].every(w => { const r = document.querySelector('.ws-ptabs [data-w=' + w + ']').getBoundingClientRect(); return r.width > 0 && r.right <= innerWidth + 1; })`));
    await shot('03-terminal');
    await js(`document.querySelector('.ws-segb[data-pane=agents]').click()`);
    check('agents pane', await mp() === 'agents' && await js(`document.querySelector('.ws-agents').offsetWidth >= innerWidth - 2`));
    await shot('04-agents');
    await js(`document.querySelector('.ws-segb[data-pane=terminal]').click()`); await wait(300);
    check('terminal kept across pane switches', await js(`document.querySelectorAll('.ws-term').length === 1 && document.querySelector('.ws-term .xterm-rows').textContent.trim() === ${JSON.stringify(termText)}`));
    await js(`document.querySelector('.ws-segb[data-pane=editor]').click()`); await wait(400);
    check('cursor kept across pane switches', await js(`${ed}.getPosition().lineNumber === 40 && ${ed}.getPosition().column === 7`), await js(`${ed}.getPosition()`));

    // long-press on a file: the file actions sheet
    await js(`document.querySelector('.ws-segb[data-pane=files]').click()`); await wait(200);
    await js(`(() => { const r = document.querySelector('.ws-row[data-path="${file}"]'); const b = r.getBoundingClientRect(); r.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch', clientX: b.left + 40, clientY: b.top + 10 })); })()`);
    await wait(650);
    check('long-press opens file actions in a sheet', await js(`!document.getElementById('sheet').hidden && [...document.querySelectorAll('#sheet [data-wsm]')].some(b => /Rename/.test(b.textContent))`));
    check('sheet has Move to folder and no Open to the side', await js(`(() => { const t = [...document.querySelectorAll('#sheet [data-wsm]')].map(b => b.textContent); return t.some(x => /Move to folder/.test(x)) && !t.some(x => /to the side/.test(x)); })()`));
    await js(`document.querySelector('.ws-row[data-path="${file}"]').dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerType: 'touch' }))`);
    await shot('05-longpress-sheet');
    check('click after the long-press does not open the file', await js(`(() => { document.querySelector('.ws-row[data-path="${file}"]').click(); return document.querySelector('.ws').dataset.mp === 'files'; })()`));
    await js(`document.querySelector('#sheet [data-sheet-close]').click()`); await wait(300);
    check('sheet closes', await js(`document.getElementById('sheet').hidden`));

    // full-screen search with Back
    await js(`document.querySelector('.ws-top [data-w=search]').click()`); await wait(300);
    check('search is full screen', await mp() === 'search' && await js(`document.querySelector('.ws-seg').offsetHeight === 0 && document.querySelector('.ws-top').offsetHeight === 0 && document.activeElement && document.activeElement.classList.contains('ws-sin')`));
    await js(`(() => { const i = document.querySelector('.ws-sin'); i.value = ${JSON.stringify(needle)}; i.dispatchEvent(new Event('input', { bubbles: true })); i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()`);
    check('search finds results', await until(`document.querySelectorAll('.ws-shit').length > 0`, 10000));
    await shot('06-search');
    await js('history.back()'); await wait(400);
    check('Back closes search, returning to the previous pane', await mp() === 'files');
    await js(`document.querySelector('.ws-top [data-w=search]').click()`); await wait(300);
    await until(`document.querySelectorAll('.ws-shit').length > 0`, 10000);
    await js(`document.querySelector('.ws-shit').click()`);
    check('a search result opens in the editor', await until(`document.querySelector('.ws').dataset.mp === 'editor'`));
    await wait(400);
    check('search layer left history', await js('!(history.state && history.state.wsLayer)'));

    // go to file, full screen
    await js(`document.querySelector('.ws-top [data-w=quickOpen]').click()`); await wait(300);
    check('go to file is full screen', await js(`(() => { const r = document.querySelector('.ws-qo').getBoundingClientRect(); return r.width >= innerWidth - 2 && r.top <= document.querySelector('.ws').getBoundingClientRect().top + 1; })()`));
    await shot('07-goto');
    await js('history.back()'); await wait(300);
    check('Back closes go to file', await js(`!document.querySelector('.ws-qo')`));

    // More sheet: word wrap
    await js(`document.querySelector('.ws-top [data-w=wsMenu]').click()`); await wait(300);
    check('More sheet has editor commands', await js(`(() => { const t = [...document.querySelectorAll('#sheet [data-wsm]')].map(b => b.textContent); return ['Find', 'Go to line', 'Send selection', 'Word wrap: off', 'All commands'].every(k => t.some(x => x.includes(k))); })()`));
    await shot('08-more');
    await js(`[...document.querySelectorAll('#sheet [data-wsm]')].find(b => b.textContent.includes('Word wrap')).click()`); await wait(500);
    check('word wrap turns on', await js(`${ed}.getRawOptions().wordWrap === 'on'`));
    check('palette has editor commands', await js(`(() => { PALETTE.open(); const i = document.querySelector('#palette input'); i.value = 'word wrap'; i.dispatchEvent(new Event('input', { bubbles: true })); const ok = /Toggle word wrap/.test(document.getElementById('palette').textContent); PALETTE.close(); return ok; })()`));
    await shot('09-wrapped');

    // unfold to tablet and desktop, fold back: same editors, cursor and terminal
    const pos = await js(`JSON.stringify(${ed}.getPosition())`);
    await resize(1024, 900);
    check('tablet: explorer and editor, agents closed', await js(`document.querySelector('.ws.tab') && document.querySelector('.ws-explorer').offsetWidth > 0 && document.querySelector('.ws-agents').offsetWidth === 0`));
    await shot('10-tablet');
    await js(`document.querySelector('.ws-top [data-w=toggleAgents]').click()`); await wait(300);
    check('tablet: agents open over the editor', await js(`getComputedStyle(document.querySelector('.ws-agents')).position === 'absolute' && document.querySelector('.ws-agents').offsetWidth > 0`));
    await shot('11-tablet-agents');
    await resize(1440, 900);
    check('desktop layout back', await js(`!document.querySelector('.ws.cmp') && !document.querySelector('.ws.tab') && ['.ws-explorer', '.ws-center', '.ws-agents'].every(s => document.querySelector(s).offsetWidth > 0)`));
    check('desktop keeps cursor after unfold', await js(`JSON.stringify(${ed}.getPosition())`) === pos);
    check('desktop keeps the terminal', await js(`document.querySelectorAll('.ws-term').length === 1`));
    await js(`document.querySelector('.ws-top [data-w=split]').click()`); await wait(600);
    check('desktop can split', await js(`document.querySelectorAll('.ws-group').length === 2`));
    await shot('12-desktop-split');
    await resize(360, 780);
    check('fold joins the split into one editor', await js(`document.querySelectorAll('.ws-group').length === 1 && document.querySelector('.ws.cmp')`));
    check('fold keeps the pane', await mp() === 'editor');
    check('fold keeps open tabs', await js(`document.querySelectorAll('.ws-tab').length >= 1`));
    check('no page overflow after fold', await js('document.scrollingElement.scrollWidth <= document.documentElement.clientWidth + 1'));
    await shot('13-folded');
    // appearance variants at phone width
    await js(`document.documentElement.classList.add('density-compact', 'nav-collapsed', 'reduce-motion')`); await wait(300);
    check('variants: no overflow', await js('document.scrollingElement.scrollWidth <= document.documentElement.clientWidth + 1'));
    await shot('14-variants');
    await resize(320, 640);
    check('320px: no overflow', await js('document.scrollingElement.scrollWidth <= document.documentElement.clientWidth + 1'));
    check('320px: top bar fits', await js(`(() => { const t = document.querySelector('.ws-top'); return t.scrollWidth <= t.clientWidth + 1; })()`));
    await shot('15-320');
    await resize(780, 360); // phone landscape
    check('landscape: compact, no overflow', await js(`!!document.querySelector('.ws.cmp') && document.scrollingElement.scrollWidth <= document.documentElement.clientWidth + 1`));
    await shot('16-landscape');
    const errs = await js('window.__errs ? window.__errs.join(" | ") : ""').catch(() => '');
    check('no page errors', !errs, errs || undefined);
  } catch (e) { failed++; console.log('FAIL  script error: ' + e.message); }
  win.destroy();
  console.log(failed ? `${failed} failed` : 'all passed');
  app.exit(failed ? 1 : 0);
});
