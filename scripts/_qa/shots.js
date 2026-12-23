// QA screenshots of a running sandbox: npx electron scripts/_qa/shots.js <outdir> <port>
// SHOTS_PROJECT=<id>: use that project where shots.json names gis-game (the D25 mock has e.g. harbor-ledger).
// SHOTS_ONLY=a,b: take only the named shots.
const { app, BrowserWindow } = require('electron'); const fs = require('fs'); const path = require('path');
app.on('window-all-closed', () => {});
const [outDir, port] = process.argv.slice(-2);
app.setPath('userData', path.join(__dirname, 'profile'));
const wait = ms => new Promise(r => setTimeout(r, ms));
const LOG = path.join(outDir, 'log.txt');
app.whenReady().then(async () => {
  fs.mkdirSync(outDir, { recursive: true }); fs.writeFileSync(LOG, '');
  const only = process.env.SHOTS_ONLY ? process.env.SHOTS_ONLY.split(',') : null; const proj = process.env.SHOTS_PROJECT;
  const list = JSON.parse(fs.readFileSync(path.join(__dirname, 'shots.json'), 'utf8')).filter(s => !only || only.includes(s.name))
    .map(s => proj ? { ...s, hash: (s.hash || '').replace(/gis-game/g, proj) } : s);
  for (const s of list) {
    const win = new BrowserWindow({ width: s.w || 1440, height: s.h || 900, show: false, webPreferences: { offscreen: true } });
    try {
      await win.loadURL(`http://localhost:${port}/${s.hash || ''}`); await wait(2500);
      if (s.js) await win.webContents.executeJavaScript(s.js).catch(e => fs.appendFileSync(LOG, s.name + ' js error ' + e.message + '\n'));
      await wait(s.wait || 3500);
      const errs = await win.webContents.executeJavaScript('window.__errs ? window.__errs.join(" | ") : ""').catch(() => '');
      fs.writeFileSync(path.join(outDir, s.name + '.png'), (await win.webContents.capturePage()).toPNG());
      fs.appendFileSync(LOG, s.name + ' ok ' + errs + '\n');
    } catch (e) { fs.appendFileSync(LOG, s.name + ' FAIL ' + e.message + '\n'); }
    win.destroy();
  }
  app.quit();
});
