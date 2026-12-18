// Renders electron/icon.png (512x512) from an inline SVG. Run: npx electron scripts/make-icon.js
const { app, BrowserWindow } = require('electron');
const fs = require('fs'); const path = require('path');
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#1b1f2a"/><stop offset="1" stop-color="#0d0f14"/></linearGradient></defs>
<rect x="16" y="16" width="480" height="480" rx="108" fill="url(#g)" stroke="#333a4b" stroke-width="8"/>
<rect x="96" y="120" width="88" height="272" rx="22" fill="#d97757"/>
<rect x="212" y="120" width="88" height="190" rx="22" fill="#e0a060"/>
<rect x="328" y="120" width="88" height="120" rx="22" fill="#6fbf8f"/>
</svg>`;
app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  const w = new BrowserWindow({ width: 512, height: 512, show: false, frame: false, transparent: true, useContentSize: true, webPreferences: { offscreen: true } });
  await w.loadURL('data:text/html,' + encodeURIComponent(`<html><body style="margin:0;background:transparent">${svg}</body></html>`));
  await new Promise(r => setTimeout(r, 300));
  const img = await w.webContents.capturePage({ x: 0, y: 0, width: 512, height: 512 });
  fs.writeFileSync(path.join(__dirname, '..', 'electron', 'icon.png'), img.resize({ width: 512, height: 512 }).toPNG());
  app.quit();
});
