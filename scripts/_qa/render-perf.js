// Front-end timings on a running sandbox (use the mock: scripts/_qa/mock/run.js), for before/after comparisons.
//   npx electron scripts/_qa/render-perf.js <out.json> <port> [seconds per page]
// For each page: navigation time (hash change to the view drawn), the time of every render() call while the page
// sits idle, how many of those rebuilt the view's DOM, and the requests the page made, by path.
const { app, BrowserWindow } = require('electron'); const fs = require('fs'); const path = require('path');
app.on('window-all-closed', () => {});
const [out, port, secs = '20'] = process.argv.slice(process.argv.findIndex(a => /render-perf\.js$/.test(a)) + 1);
app.setPath('userData', path.join(__dirname, 'profile-perf'));
const wait = ms => new Promise(r => setTimeout(r, ms));
const PAGES = [['overview', '#/'], ['attention', '#/attention'], ['agents', '#/agents'], ['project', '#/p/harbor-ledger'], ['tasks', '#/p/harbor-ledger/tasks'],
  ['pipeline', '#/pipeline'], ['history', '#/history'], ['settings', '#/settings'], ['setup', '#/setup'], ['chat', '#/chat/7e20860d-f1a4-4fe9-957f-636fac5a29e7']];
const PROBE = `(() => {
  if (window.__perf) return; const P = window.__perf = { renders: [], nav: [], req: {}, rebuilds: 0 };
  const r0 = window.render; window.render = function (f) { const t = performance.now(); const x = r0.apply(this, arguments); P.renders.push(performance.now() - t); return x; };
  const n0 = window.renderNav; if (n0) window.renderNav = function () { const t = performance.now(); const x = n0.apply(this, arguments); P.nav.push(performance.now() - t); return x; };
  const f0 = window.fetch; window.fetch = function (u) { const k = String(u && u.url || u).replace(location.origin, '').replace(/\\?.*/, ''); P.req[k] = (P.req[k] || 0) + 1; return f0.apply(this, arguments); };
  new MutationObserver(m => { if (m.some(x => x.target.id === 'view')) P.rebuilds++; }).observe(document.getElementById('view'), { childList: true });
  P.navRb = 0; new MutationObserver(m => { P.navRb += m.length; }).observe(document.getElementById('agentNav'), { childList: true });
})()`;
const stats = a => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); const q = p => +s[Math.min(s.length - 1, Math.floor(p * s.length))].toFixed(2); return { n: a.length, median: q(0.5), p90: q(0.9), max: +s[s.length - 1].toFixed(2), total: +a.reduce((x, y) => x + y, 0).toFixed(1) }; };
app.whenReady().then(async () => {
  const result = { at: new Date().toISOString(), port, seconds: +secs, pages: {} };
  for (const w of [[1440, 900, 'desktop'], [390, 844, 'phone']]) {
    const win = new BrowserWindow({ width: w[0], height: w[1], show: false, webPreferences: { offscreen: true, backgroundThrottling: false } });
    await win.loadURL(`http://localhost:${port}/#/`); await wait(3000);
    await win.webContents.executeJavaScript(PROBE);
    for (const [name, hash] of PAGES) {
      // navigation: hash change until the view has been redrawn and two frames have passed
      const nav = await win.webContents.executeJavaScript(`new Promise(res => { const t = performance.now(); location.hash = ${JSON.stringify(hash)};
        const done = () => requestAnimationFrame(() => requestAnimationFrame(() => res(performance.now() - t)));
        const until = () => (document.querySelector('#view').children.length ? done() : setTimeout(until, 10)); setTimeout(until, 0); })`);
      await wait(2500); // let project and history data arrive
      await win.webContents.executeJavaScript(`(() => { const P = window.__perf; P.renders = []; P.nav = []; P.req = {}; P.rebuilds = 0; P.navRb = 0; P.t0 = performance.now(); })()`);
      await wait(+secs * 1000);
      const p = await win.webContents.executeJavaScript(`(() => { const P = window.__perf; return { renders: P.renders, nav: P.nav, req: P.req, rebuilds: P.rebuilds, navRb: P.navRb, ms: performance.now() - P.t0, errs: (window.__errs || []).join(' | ') }; })()`);
      result.pages[w[2] + ':' + name] = { navMs: +nav.toFixed(1), render: stats(p.renders), renderNav: stats(p.nav), viewRebuilds: p.rebuilds, sidebarRebuilds: p.navRb, renderMsPerMin: +(p.renders.reduce((x, y) => x + y, 0) * 60000 / p.ms).toFixed(1), requestsPerMin: Object.fromEntries(Object.entries(p.req).map(([k, v]) => [k, +(v * 60000 / p.ms).toFixed(1)])), errs: p.errs };
      console.log(w[2], name, JSON.stringify(result.pages[w[2] + ':' + name]));
    }
    win.destroy();
  }
  fs.writeFileSync(out, JSON.stringify(result, null, 1)); app.quit();
});
