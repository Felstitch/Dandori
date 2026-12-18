// Renders the application icons from the dandori mark (scripts/mark.svg, made by build-brand.js):
//   electron/icon.png  512px tile for the executable, installer, taskbar and phone app
//   electron/tray.png  64px bare mark for the system tray
// Run: npx electron scripts/make-icon.js   (then: npx electron scripts/make-pwa-icons.js)
const { app, BrowserWindow } = require('electron');
const fs = require('fs'); const path = require('path');
const mark = fs.readFileSync(path.join(__dirname, 'mark.svg'), 'utf8').replace(/<svg[^>]*>|<\/svg>/g, '');
const tile = `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
  <rect x="16" y="16" width="480" height="480" rx="40" fill="#161816"/><rect x="16.5" y="16.5" width="479" height="479" rx="40" fill="none" stroke="#30342F" stroke-width="3"/>
  <g transform="translate(112 112) scale(12)" fill="#BD503B">${mark}</g></svg>`;
const bare = `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 24 24" fill="#BD503B">${mark}</svg>`;
app.disableHardwareAcceleration();
async function render(svg, w, out) {
  const win = new BrowserWindow({ width: w, height: w, show: false, frame: false, transparent: true, useContentSize: true, webPreferences: { offscreen: true } });
  await win.loadURL('data:text/html,' + encodeURIComponent(`<html><body style="margin:0;background:transparent;overflow:hidden">${svg.replace(/width="\d+" height="\d+"/, `width="${w}" height="${w}"`)}</body></html>`));
  await new Promise(r => setTimeout(r, 300));
  fs.writeFileSync(out, (await win.webContents.capturePage({ x: 0, y: 0, width: w, height: w })).resize({ width: w, height: w }).toPNG());
  win.destroy();
}
app.on('window-all-closed', () => {});
app.whenReady().then(async () => {
  await render(tile, 512, path.join(__dirname, '..', 'electron', 'icon.png'));
  await render(bare, 64, path.join(__dirname, '..', 'electron', 'tray.png'));
  app.quit();
});
