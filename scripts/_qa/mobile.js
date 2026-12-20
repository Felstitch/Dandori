// Responsive QA of a running sandbox: screenshots every page in shots.json at several widths and
// reports horizontal page overflow and the elements that cause it.
//   npx electron scripts/_qa/mobile.js <outdir> <port> [widths, default 320,360,390,430,600,768,1024,1440] [page names | all] [html classes]
// Writes <outdir>/<page>-<width>.png and <outdir>/report.json; prints a summary.
const { app, BrowserWindow } = require('electron'); const fs = require('fs'); const path = require('path');
app.on('window-all-closed', () => {});
const args = process.argv.slice(process.argv.findIndex(a => /mobile\.js$/.test(a)) + 1);
const [outDir, port] = args;
// sizes: widths (height picked per width) or WxH, e.g. 382x580; LAYOUT=tablet etc. sets the layout override
const sizes = (args[2] || '320,360,390,430,600,768,1024,1440').split(',').map(v => { const [w, h] = v.split('x').map(Number); return { w, h: h || (w < 600 ? 844 : w < 1200 ? 1000 : 900), label: h ? `${w}x${h}` : String(w) }; });
// LAYOUT=<auto|phone|foldable|tablet|desktop> sets the device-local layout override first (touch emulation
// hangs offscreen windows, so a touch screen's profile is reached through the override instead)
const LAYOUT = process.env.LAYOUT || '';
const only = args[3] && args[3] !== 'all' ? args[3].split(',') : null;
const extraClasses = args[4] ? args[4].split(',') : []; // e.g. density-compact,nav-collapsed,reduce-motion
app.setPath('userData', path.join(__dirname, 'profile'));
const wait = ms => new Promise(r => setTimeout(r, ms));

// Runs in the page: elements wider than the viewport that are not inside an intentional scroller.
const PROBE = `(() => {
  const W = document.documentElement.clientWidth, out = [];
  const scroller = el => { for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) { const o = getComputedStyle(p).overflowX; if (o === 'auto' || o === 'scroll' || o === 'hidden' || o === 'clip') return true; } return false; };
  for (const el of document.body.querySelectorAll('*')) {
    const r = el.getBoundingClientRect(); if (!r.width || !r.height) continue;
    const cs = getComputedStyle(el); if (cs.visibility === 'hidden' || cs.display === 'none' || cs.position === 'fixed' && r.right <= W + 1) continue;
    if ((r.right > W + 1 || r.left < -1) && !scroller(el)) out.push({ el: el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + (el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\\s+/).slice(0, 3).join('.') : ''), left: Math.round(r.left), right: Math.round(r.right), w: Math.round(r.width) });
  }
  // keep the outermost offenders: drop any whose parent is also listed
  const se = document.scrollingElement;
  const tb = document.getElementById('tabbar'); const tr = tb && tb.getBoundingClientRect();
  return { innerHeight, tabbar: tr && tr.height ? [Math.round(tr.top), Math.round(tr.bottom)] : null, viewport: W, pageWidth: se.scrollWidth, overflow: se.scrollWidth > W + 1, offenders: out.slice(0, 400) };
})()`;

app.whenReady().then(async () => {
  fs.mkdirSync(outDir, { recursive: true });
  const list = JSON.parse(fs.readFileSync(path.join(__dirname, 'shots.json'), 'utf8')).filter(s => !s.w && (!only || only.includes(s.name)));
  const report = [];
  for (const s of list) for (const { w, h, label } of sizes) {
    const win = new BrowserWindow({ width: w, height: h, useContentSize: true, show: false, webPreferences: { offscreen: true } });
    const rec = { page: s.name, width: w, size: label };
    try {
      // the QA profile keeps localStorage between runs: always set (or clear) the layout override first
      await win.loadURL(`http://localhost:${port}/`); await win.webContents.executeJavaScript(LAYOUT ? `localStorage.db_layout = ${JSON.stringify(LAYOUT)}; window.LAYOUT && LAYOUT.refresh()` : `delete localStorage.db_layout; window.LAYOUT && LAYOUT.refresh()`);
      await win.loadURL(`http://localhost:${port}/${s.hash || ''}`); await wait(2000);
      // a phone or browser never has the desktop app's title bar
      await win.webContents.executeJavaScript("document.documentElement.classList.remove('app-chrome');" + extraClasses.map(c => `document.documentElement.classList.add(${JSON.stringify(c)});`).join('')).catch(() => {});
      if (s.js) await win.webContents.executeJavaScript(s.js).catch(e => { rec.jsError = e.message; });
      await wait(s.wait ? Math.min(s.wait, 6000) : 2500);
      Object.assign(rec, await win.webContents.executeJavaScript(PROBE));
      rec.errors = await win.webContents.executeJavaScript('window.__errs ? window.__errs.join(" | ") : ""').catch(() => '');
      rec.profile = await win.webContents.executeJavaScript("window.LAYOUT ? LAYOUT.current.profile : ''").catch(() => '');
      fs.writeFileSync(path.join(outDir, `${s.name}-${label}.png`), (await win.webContents.capturePage()).toPNG());
    } catch (e) { rec.fail = e.message; }
    win.destroy(); report.push(rec);
    console.log(`${s.name.padEnd(12)} ${label.padStart(8)} ${(rec.profile || '').padEnd(13)}  ${rec.fail ? 'FAIL ' + rec.fail : rec.overflow ? `OVERFLOW page ${rec.pageWidth}px` : 'ok'}  offenders ${rec.offenders ? rec.offenders.length : '-'}${rec.tabbar ? ` tabbar ${rec.tabbar} / ${rec.innerHeight}` : ''}${rec.errors ? '  errors: ' + rec.errors.slice(0, 120) : ''}`);
  }
  fs.writeFileSync(path.join(outDir, 'report.json'), JSON.stringify(report, null, 1));
  app.quit();
});
