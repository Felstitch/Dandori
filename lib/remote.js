// Remote access: using Dandori from your phone through Tailscale.
//
// `tailscale serve` publishes https://<this-pc>.<tailnet>.ts.net/ to your own Tailscale devices only and
// forwards those requests to Dandori on 127.0.0.1. Dandori treats any request that didn't come
// straight from this PC as remote, and a remote request must carry the key of a paired device.
// Devices are paired from the PC with a one-time code (shown as a QR code) and can be revoked.
// Pairing and remote-access settings can only be changed from the PC.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const store = require('./store');

const COOKIE = 'db_device';
const PAIR_TTL = 10 * 60 * 1000;
const sha = s => crypto.createHash('sha256').update(String(s)).digest('hex');
const R = () => { const g = store.global; g.remote ||= {}; g.remote.devices ||= []; return g.remote; };

// ---------- who is asking ----------
const isLocalHost = h => /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(h || '');
// Local = addressed to localhost with no proxy headers. Anything forwarded (Tailscale serve adds
// X-Forwarded-For and Tailscale-User-* headers) or addressed to another name is remote.
function classify(req) {
  const h = req.headers;
  const forwarded = h['x-forwarded-for'] || h['x-forwarded-host'] || h['tailscale-user-login'] || h['forwarded'];
  if (!forwarded && isLocalHost(h.host)) return { local: true };
  const host = String(h['x-forwarded-host'] || h.host || '').split(',')[0].trim().toLowerCase();
  return { local: false, host };
}
function cookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) { const i = part.indexOf('='); if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim()); }
  return out;
}
// The paired device making this request, or null.
function deviceFor(req) {
  const tok = cookies(req)[COOKIE]; if (!tok) return null;
  const d = R().devices.find(x => x.tokenHash === sha(tok)); if (!d) return null;
  if (Date.now() - (d.lastSeen || 0) > 60000) { d.lastSeen = Date.now(); store.saveGlobal(); }
  return d;
}
// Remote requests are only accepted on a Tailscale name, with a same-origin Origin header if any.
function remoteAllowed(req, cls) {
  if (!R().enabled) return { ok: false, code: 403, why: 'Remote access is turned off. Turn it on in Dandori Settings on your PC.' };
  if (!/\.ts\.net$/.test(cls.host)) return { ok: false, code: 403, why: 'Not a Tailscale address.' };
  const origin = req.headers.origin;
  if (origin && origin !== `https://${cls.host}`) return { ok: false, code: 403, why: 'Cross-site request refused.' };
  return { ok: true };
}

// ---------- pairing ----------
const ALPHA = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no 0/O/1/I/L
function startPairing() {
  const code = Array.from(crypto.randomBytes(8), b => ALPHA[b % ALPHA.length]).join('');
  R().pair = { codeHash: sha(code), expires: Date.now() + PAIR_TTL, attempts: 0 }; store.saveGlobal();
  return { code, expires: R().pair.expires };
}
function deviceName(ua) {
  ua = String(ua || '');
  const kind = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? ((ua.match(/Android[^;]*;\s*([^;)]+)/) || [])[1] || 'Android phone').replace(/ Build.*/, '') : /Windows/.test(ua) ? 'Windows PC' : /Mac OS X/.test(ua) ? 'Mac' : 'Device';
  const browser = /EdgA?\//.test(ua) ? 'Edge' : /CriOS|Chrome\//.test(ua) ? 'Chrome' : /FxiOS|Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : '';
  return browser ? `${kind} · ${browser}` : kind;
}
// Returns a new device token (to set as a cookie) or throws.
function redeem(code, req) {
  const p = R().pair;
  if (!p || Date.now() > p.expires) throw new Error('This pairing code has expired. Make a new one on your PC.');
  if (p.attempts >= 8) { delete R().pair; store.saveGlobal(); throw new Error('Too many wrong codes. Make a new one on your PC.'); }
  if (sha(String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '')) !== p.codeHash) { p.attempts++; store.saveGlobal(); throw new Error('That code is not right.'); }
  delete R().pair; // one use only
  const token = crypto.randomBytes(32).toString('base64url');
  R().devices.push({ id: crypto.randomBytes(6).toString('hex'), name: deviceName(req.headers['user-agent']), tokenHash: sha(token), createdAt: Date.now(), lastSeen: Date.now(), tailscaleUser: req.headers['tailscale-user-login'] || null });
  store.saveGlobal();
  return token;
}
const cookieHeader = token => `${COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${400 * 86400}`;
const devices = () => R().devices.map(({ tokenHash, ...d }) => d);
function revoke(id) { const r = R(); const n = r.devices.length; r.devices = r.devices.filter(d => d.id !== id); store.saveGlobal(); if (r.devices.length === n) throw new Error('No such device'); }

// ---------- Tailscale ----------
function tsBin() {
  const cands = [process.env.TAILSCALE_BIN, 'C:\\Program Files\\Tailscale\\tailscale.exe', 'C:\\Program Files (x86)\\Tailscale\\tailscale.exe', '/usr/bin/tailscale', '/usr/local/bin/tailscale', '/Applications/Tailscale.app/Contents/MacOS/Tailscale'].filter(Boolean);
  return cands.find(p => { try { return fs.existsSync(p); } catch { return false; } }) || 'tailscale';
}
function ts(args, timeout = 15000) {
  return new Promise(resolve => execFile(tsBin(), args, { windowsHide: true, timeout }, (err, stdout, stderr) =>
    resolve({ ok: !err, code: err ? err.code : 0, out: String(stdout || ''), err: String(stderr || '') + (err && !stderr ? err.message : '') })));
}
async function tailscaleStatus(port) {
  // test hook: DEVBOARD_FAKE_TAILSCALE=<name>.ts.net pretends Tailscale is up and serving
  if (process.env.DEVBOARD_FAKE_TAILSCALE) { const n = process.env.DEVBOARD_FAKE_TAILSCALE; return { installed: true, running: true, loggedIn: true, state: 'Running', dnsName: n, url: `https://${n}/`, serving: !!R().enabled, peers: [{ name: 'test-phone', os: 'iOS', online: true }] }; }
  const st = await ts(['status', '--json']);
  if (!st.ok && /ENOENT|not recognized|not found/i.test(st.err)) return { installed: false };
  let j = null; try { j = JSON.parse(st.out); } catch {}
  if (!j) return { installed: true, running: false, error: (st.err || st.out).trim().slice(0, 300) };
  const dnsName = ((j.Self && j.Self.DNSName) || '').replace(/\.$/, '');
  const out = { installed: true, running: true, state: j.BackendState, loggedIn: j.BackendState === 'Running', dnsName, user: (j.User && j.Self && j.User[j.Self.UserID] || {}).LoginName || null,
    peers: Object.values(j.Peer || {}).map(p => ({ name: (p.HostName || '').slice(0, 40), os: p.OS, online: !!p.Online })), authUrl: j.AuthURL || null };
  const sv = await ts(['serve', 'status', '--json']);
  let s = null; try { s = JSON.parse(sv.out || '{}'); } catch {}
  const target = `127.0.0.1:${port}`;
  out.serving = !!(s && s.Web && Object.values(s.Web).some(w => w && w.Handlers && Object.values(w.Handlers).some(h => String(h.Proxy || '').includes(target) || String(h.Proxy || '').includes(`localhost:${port}`))));
  out.url = dnsName ? `https://${dnsName}/` : null;
  return out;
}
async function setServe(on, port) {
  if (process.env.DEVBOARD_FAKE_TAILSCALE) return { ok: true, message: 'fake', enableUrl: null };
  const r = on ? await ts(['serve', '--bg', String(port)], 30000) : await ts(['serve', '--https=443', 'off'], 15000);
  const text = (r.out + '\n' + r.err).trim();
  const enableUrl = (text.match(/https:\/\/login\.tailscale\.com\/\S+/) || [])[0] || null;
  return { ok: r.ok, message: text.slice(0, 600), enableUrl };
}

module.exports = { classify, deviceFor, remoteAllowed, startPairing, redeem, cookieHeader, devices, revoke, tailscaleStatus, setServe, tsBin, settings: R, COOKIE };
