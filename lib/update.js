// Update check: asks GitHub for the latest Dandori release and, in the desktop app, can install it on request.
// Nothing is ever installed without the user pressing Update. The request carries no personal data.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

const REPO = process.env.DANDORI_UPDATE_REPO || 'Felstitch/Dandori'; // env override is for testing only
const API = `https://api.github.com/repos/${REPO}/releases/latest`;
const EVERY = 6 * 3600 * 1000;

let state = { checkedAt: 0, latest: null, error: null, checking: null, install: null };

// "0.10.2" > "0.9.9"; pre-release tags ("1.0.0-beta") sort below their release
function newer(a, b) {
  const p = v => String(v || '').replace(/^v/i, '').split('-');
  const [ma, pa] = p(a), [mb, pb] = p(b);
  const na = ma.split('.').map(n => parseInt(n, 10) || 0), nb = mb.split('.').map(n => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(na.length, nb.length); i++) { const d = (na[i] || 0) - (nb[i] || 0); if (d) return d > 0; }
  return !pa && !!pb;
}

async function check(current) {
  if (state.checking) return state.checking;
  state.checking = (async () => {
    try {
      const r = await fetch(API, { headers: { 'User-Agent': 'Dandori-update-check', Accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(15000) });
      if (r.status === 404) throw new Error('No public release found. Update checks need the repository to be public.');
      if (r.status === 403) throw new Error('GitHub rate limit reached; will try again later.');
      if (!r.ok) throw new Error(`GitHub replied ${r.status}.`);
      const j = await r.json();
      const asset = (j.assets || []).find(a => /^Dandori-Setup-.*\.exe$/i.test(a.name));
      state.latest = {
        version: String(j.tag_name || '').replace(/^v/i, ''), name: j.name || j.tag_name, url: j.html_url, notes: String(j.body || '').slice(0, 4000), published: j.published_at,
        asset: asset ? { name: asset.name, url: asset.browser_download_url, size: asset.size, digest: asset.digest || null } : null,
      };
      state.error = null;
    } catch (e) { state.error = e.name === 'TimeoutError' ? 'Could not reach GitHub.' : e.message; }
    state.checkedAt = Date.now(); state.checking = null;
  })();
  return state.checking;
}

function status(current, enabled) {
  if (enabled && Date.now() - state.checkedAt > EVERY && !state.checking) check(current).catch(() => {});
  const L = state.latest;
  return {
    current, enabled, checkedAt: state.checkedAt || null, error: state.error,
    available: !!(L && newer(L.version, current)), latest: L ? { version: L.version, name: L.name, url: L.url, notes: L.notes, published: L.published, canInstall: !!(L.asset && canInstall()) } : null,
    install: state.install,
  };
}

// Only the Windows desktop app installs updates itself (it can close and relaunch); elsewhere the release page is offered.
const canInstall = () => !!process.versions.electron && process.platform === 'win32';

async function install(current) {
  if (!canInstall()) throw new Error('Updates install from the Dandori desktop app. Download the new version from the release page instead.');
  const L = state.latest; if (!L || !newer(L.version, current)) throw new Error('No newer version to install.');
  if (!L.asset) throw new Error('This release has no installer attached.');
  if (state.install && state.install.phase !== 'error') return state.install;
  state.install = { phase: 'downloading', version: L.version, received: 0, total: L.asset.size || 0 };
  (async () => {
    try {
      const dir = path.join(os.tmpdir(), 'dandori-update'); fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, L.asset.name.replace(/[^\w.-]/g, '_'));
      const r = await fetch(L.asset.url, { headers: { 'User-Agent': 'Dandori-update-check' }, redirect: 'follow' });
      if (!r.ok || !r.body) throw new Error(`Download failed (${r.status}).`);
      const out = fs.createWriteStream(file); const sha256 = crypto.createHash('sha256');
      for await (const chunk of r.body) { out.write(chunk); sha256.update(chunk); state.install.received += chunk.length; }
      await new Promise((res, rej) => out.end(err => err ? rej(err) : res()));
      // integrity: the size GitHub reports, and its sha256 digest when the API provides one
      if (L.asset.size && fs.statSync(file).size !== L.asset.size) throw new Error('The download was incomplete. Try again.');
      const digest = sha256.digest('hex');
      if (L.asset.digest && /^sha256:/i.test(L.asset.digest) && L.asset.digest.slice(7).toLowerCase() !== digest) throw new Error('The download did not match its published checksum, so it was not installed.');
      state.install = { phase: 'installing', version: L.version };
      // silent install, then the installer starts the new Dandori; the agent host (and its agents) is a separate process and keeps running
      const child = spawn(file, ['/S', '--force-run'], { detached: true, stdio: 'ignore', windowsHide: true });
      child.unref();
      setTimeout(() => { try { require('electron').app.quit(); } catch { process.exit(0); } }, 1500);
    } catch (e) { state.install = { phase: 'error', version: L.version, error: e.message }; }
  })();
  return state.install;
}

module.exports = { check, status, install, newer };
