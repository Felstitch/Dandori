// Dandori desktop app. Runs the same local server as `node server.js` inside Electron's main
// process and shows it in a native window, with a tray icon, desktop notifications and an
// optional launch-at-startup. Agents live in the detached agent host, so quitting the app never
// stops them. Behaviour is configured on the dashboard's Settings page (stored in ~/.dandori).
const { app, BrowserWindow, Menu, Tray, Notification, nativeImage, shell, dialog, ipcMain } = require('electron');
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { createSeen, processFeed } = require('./feed');
const { writeJsonAtomic } = require('../lib/persist');

const PORT = Number(process.env.PORT) || 4317;
const URL_BASE = `http://localhost:${PORT}`;
// ~/.dandori, or the older ~/.dandori if that's where an existing install keeps its data
const DATA_DIR = (process.env.DANDORI_DIR || process.env.DEVBOARD_DIR || (fs.existsSync(path.join(os.homedir(), '.devboard')) && !fs.existsSync(path.join(os.homedir(), '.dandori')) ? path.join(os.homedir(), '.devboard') : path.join(os.homedir(), '.dandori')));
const STATE_FILE = path.join(DATA_DIR, 'window.json');
const ICON = path.join(__dirname, 'icon.png');
const startedHidden = process.argv.includes('--hidden');

// Windows only shows toasts for an app id that matches a Start-menu shortcut; the installer creates
// one for the appId, while a dev run (electron .) is identified by its executable path.
app.setAppUserModelId(app.isPackaged ? 'com.dandori.app' : process.execPath);
// A custom data folder (DEVBOARD_DIR) is a separate Dandori: give it its own browser profile and
// single-instance lock so it can run next to the normal one.
if (process.env.DANDORI_DIR || process.env.DEVBOARD_DIR) app.setPath('userData', path.join(DATA_DIR, 'app-profile'));
if (!app.requestSingleInstanceLock()) { app.quit(); return; }

let win = null, tray = null, quitting = false;
let settings = null;            // latest app settings from the server
let feed = null;                // latest /api/notify-feed
app.on('second-instance', () => showWindow());

// ---------------- server ----------------
function getJson(p, timeout = 4000) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port: PORT, path: p, timeout }, res => {
      let d = ''; res.on('data', c => d += c);
      res.on('end', () => { try { resolve(JSON.parse(d)); } catch (e) { reject(e); } });
    });
    req.on('error', reject); req.on('timeout', () => { req.destroy(); reject(new Error('timeout')); });
  });
}
// Is a Dandori server (e.g. a `node server.js` in a terminal) already answering on our port?
const probe = () => getJson('/api/agents', 1500).then(j => Array.isArray(j.agents), () => false);
async function startServer() {
  if (await probe()) return 'attached';
  try { await require('../server').ready; return 'own'; }
  catch (e) {
    if (e.code === 'EADDRINUSE' && await probe()) return 'attached'; // lost a race with another start
    throw e.code === 'EADDRINUSE' ? new Error(`Port ${PORT} is used by another program. Close it, or start Dandori with a different PORT.`) : e;
  }
}

// ---------------- window ----------------
function loadState() { try { return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')); } catch { return {}; } }
function saveState(patch) { try { fs.mkdirSync(DATA_DIR, { recursive: true }); writeJsonAtomic(STATE_FILE, { ...loadState(), ...patch }, { indent: 0 }); } catch {} }
const saveBounds = () => { if (win && !win.isDestroyed()) saveState({ ...win.getNormalBounds(), maximized: win.isMaximized() }); };
const isOurs = u => { try { const x = new URL(u); return (x.hostname === 'localhost' || x.hostname === '127.0.0.1') && Number(x.port) === PORT; } catch { return false; } };

function createWindow(show) {
  const b = loadState();
  win = new BrowserWindow({
    width: b.width || 1440, height: b.height || 900, x: b.x, y: b.y, minWidth: 900, minHeight: 600,
    title: 'Dandori', backgroundColor: '#101110', show: false, autoHideMenuBar: true, icon: ICON,
    // the page draws its own top bar; native window controls sit at its right edge in matching colours
    titleBarStyle: 'hidden', titleBarOverlay: { color: '#191C18', symbolColor: '#B4BAAE', height: 36 },
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: true, preload: path.join(__dirname, 'preload.js') },
  });
  if (b.maximized) win.maximize();
  if (show) win.once('ready-to-show', () => win.show());
  // Links to anything outside the dashboard open in the default browser, never inside the app.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isOurs(url)) return { action: 'allow' };
    if (/^https?:/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => { if (!isOurs(url)) { e.preventDefault(); if (/^https?:/i.test(url)) shell.openExternal(url); } });
  win.on('close', e => {
    saveBounds();
    if (quitting || !(settings && settings.closeToTray)) return;
    e.preventDefault(); win.hide(); // keep running in the tray
    if (!loadState().trayHintShown) { saveState({ trayHintShown: true }); notify('Dandori is still running', 'It lives in the tray now. Right-click the tray icon to quit, or change this in Settings.'); }
  });
  win.on('focus', () => win.flashFrame(false));
  win.on('closed', () => { win = null; });
  win.loadURL(URL_BASE);
}
// the page tells us its theme colours so the native window buttons match (electron/preload.js)
ipcMain.on('dandori:titlebar', (e, color, symbolColor) => {
  const ok = c => typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c);
  if (win && !win.isDestroyed() && ok(color) && ok(symbolColor)) try { win.setTitleBarOverlay({ color, symbolColor }); } catch {}
});
function showWindow(hash) {
  if (!win) createWindow(true);
  else { if (win.isMinimized()) win.restore(); win.show(); win.focus(); }
  if (hash) {
    const go = () => win.webContents.executeJavaScript(`location.hash = ${JSON.stringify(hash)}`).catch(() => {});
    win.webContents.isLoading() ? win.webContents.once('did-finish-load', go) : go();
  }
}
function quitApp() { quitting = true; app.quit(); }

// ---------------- tray ----------------
function createTray() {
  tray = new Tray(nativeImage.createFromPath(path.join(__dirname, 'tray.png')).resize({ width: 32, height: 32 }));
  tray.setToolTip('Dandori');
  tray.on('click', () => (win && win.isVisible() && win.isFocused() ? win.hide() : showWindow()));
  updateTray();
}
const fmtReset = t => !t ? '' : new Date(t).toLocaleString(undefined, { weekday: t - Date.now() > 86400000 ? 'short' : undefined, hour: 'numeric', minute: '2-digit' });
let trayKey = null;
function updateTray() {
  if (!tray) return;
  const need = feed ? feed.attention.length : 0;
  const limits = (feed && feed.usage && feed.usage.limits || []).filter(l => l.group === 'session' || l.key === 'weekly_all');
  tray.setToolTip(['Dandori', need ? `${need} need${need === 1 ? 's' : ''} you` : '', ...limits.map(l => `${l.label} ${Math.round(l.percent)}%`)].filter(Boolean).join(' · '));
  const s = settings || {}; const n = s.notify || {};
  // the feed is polled every few seconds; rebuild the native menu only when what it shows changed
  const key = JSON.stringify([need, limits.map(l => [l.label, Math.round(l.percent), l.resetsAt]), n.enabled !== false, !!s.launchAtStartup]);
  if (key === trayKey) return; trayKey = key;
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Open Dandori', click: () => showWindow() },
    ...(need ? [{ label: `${need} item${need === 1 ? '' : 's'} need you`, click: () => showWindow('#/') }] : []),
    ...(limits.length ? [{ type: 'separator' }, ...limits.map(l => ({ label: `${l.label}: ${Math.round(l.percent)}% used${l.resetsAt ? ` · resets ${fmtReset(l.resetsAt)}` : ''}`, enabled: false }))] : []),
    { type: 'separator' },
    { label: 'Notifications', type: 'checkbox', checked: n.enabled !== false, click: i => saveSettings({ notify: { enabled: i.checked } }) },
    { label: 'Launch at startup', type: 'checkbox', checked: !!s.launchAtStartup, click: i => saveSettings({ launchAtStartup: i.checked }) },
    { label: 'Settings…', click: () => showWindow('#/settings') },
    { type: 'separator' },
    { label: 'Quit Dandori', click: quitApp },
  ]));
}
function saveSettings(patch) {
  const data = JSON.stringify(patch);
  const req = http.request({ host: '127.0.0.1', port: PORT, path: '/api/app-settings', method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } }, res => {
    let d = ''; res.on('data', c => d += c); res.on('end', () => { try { applySettings(JSON.parse(d)); } catch {} });
  });
  req.on('error', () => {}); req.end(data);
}

// ---------------- settings ----------------
let appliedLogin = null;
function applySettings(s) {
  settings = s;
  const want = !!s.launchAtStartup;
  if (want !== appliedLogin) {
    appliedLogin = want;
    // dev runs (electron .) need the app folder on the command line; the installed exe doesn't
    const args = app.isPackaged ? ['--hidden'] : [app.getAppPath(), '--hidden'];
    try { app.setLoginItemSettings({ openAtLogin: want, path: process.execPath, args }); } catch {}
  }
  updateTray();
}

// ---------------- notifications ----------------
// shown notifications are kept referenced until they close: one that is garbage-collected loses its click handler
const shown = new Set();
function notify(title, body, hash) {
  if (!Notification.isSupported()) return;
  const n = new Notification({ title, body, icon: ICON, silent: !(settings && settings.notify && settings.notify.sound) });
  shown.add(n); const done = () => shown.delete(n);
  n.on('click', () => { done(); showWindow(hash); }); n.on('close', done); n.on('failed', done);
  n.show();
}
const seen = createSeen(); // what earlier feeds showed (electron/feed.js decides what is news)
function onFeed(f) {
  const away = !win || !win.isVisible() || !win.isFocused();
  const { notes, flash } = processFeed(seen, f, (settings && settings.notify) || {}, away, fmtReset);
  for (const x of notes) notify(x.title, x.body, x.hash);
  if (flash && win) win.flashFrame(true);
}
// one request at a time: the next poll is scheduled when this one has finished (a slow server never stacks them)
const FEED_EVERY = 5000;
async function pollFeed() {
  try {
    feed = await getJson('/api/notify-feed', 8000);
    applySettings(feed.settings);
    onFeed(feed);
  } catch {}
  updateTray();
  setTimeout(pollFeed, FEED_EVERY);
}

// ---------------- menu ----------------
function buildMenu() {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'File', submenu: [
      { label: 'Settings…', accelerator: 'CmdOrCtrl+,', click: () => showWindow('#/settings') },
      { label: 'Open in Browser', click: () => shell.openExternal(URL_BASE) },
      { label: 'Open Data Folder', click: () => shell.openPath(DATA_DIR) },
      { type: 'separator' }, { label: 'Quit Dandori', accelerator: 'CmdOrCtrl+Q', click: quitApp },
    ] },
    { role: 'editMenu' },
    { label: 'View', submenu: [
      { role: 'reload' }, { role: 'forceReload' }, { role: 'toggleDevTools' }, { type: 'separator' },
      { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' },
    ] },
    // no Ctrl+W here: in the workspace it closes the editor tab, not the window
    { label: 'Window', submenu: [{ role: 'minimize' }, { label: 'Maximize', click: () => win && (win.isMaximized() ? win.unmaximize() : win.maximize()) }, { type: 'separator' }, { label: 'Close window', click: () => win && win.close() }] },
  ]));
}

app.whenReady().then(async () => {
  try { await startServer(); }
  catch (e) { dialog.showErrorBox('Dandori could not start', e.message); app.quit(); return; }
  try { applySettings(await getJson('/api/app-settings')); } catch { settings = { closeToTray: true, notify: { enabled: true } }; }
  buildMenu();
  createTray();
  createWindow(!(startedHidden && settings.startHidden));
  pollFeed();
  app.on('activate', () => showWindow()); // macOS dock click
});
app.on('before-quit', () => { quitting = true; });
// With close-to-tray off, closing the window quits. Agents keep running in the agent host either way.
app.on('window-all-closed', () => { if (!(settings && settings.closeToTray)) app.quit(); });
