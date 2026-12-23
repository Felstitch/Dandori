// HTTP plumbing for server.js: JSON replies and bodies, the /api router, the page's static files and the bundled
// front-end libraries. No access policy here: server.js decides who may call what before dispatching.
'use strict';
const fs = require('fs');
const path = require('path');

const MAX_BODY = 60e6; // uploads (images, recordings) arrive as base64 JSON
// pages served by this PC's own Dandori (blocks other websites from driving the agents)
const LOCAL_ORIGIN = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;
const MIME = { '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.json': 'application/json', '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };

function send(res, code, obj) { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(obj)); }
function readBody(req) {
  return new Promise((resolve, reject) => {
    let d = ''; req.on('data', c => { d += c; if (d.length > MAX_BODY) req.destroy(); });
    req.on('end', () => { try { resolve(d ? JSON.parse(d) : {}); } catch (e) { reject(new Error('Bad JSON')); } });
  });
}

// route(method, '/api/x/:id', (params, body, url, req) => result | Promise): result is sent as JSON (null: { ok: true });
// a thrown error becomes { error } with its status (default 400).
function createRouter() {
  const routes = [];
  const route = (method, pattern, fn) => routes.push({ method, re: new RegExp('^' + pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'), fn });
  async function dispatch(req, res, url) {
    for (const r of routes) {
      if (r.method !== req.method) continue;
      const m = r.re.exec(url.pathname); if (!m) continue;
      try {
        const b = ['POST', 'PATCH', 'PUT'].includes(req.method) ? await readBody(req) : {};
        const params = Object.fromEntries(Object.entries(m.groups || {}).map(([k, v]) => [k, decodeURIComponent(v)]));
        const out = await r.fn(params, b, url, req);
        return send(res, 200, out ?? { ok: true });
      } catch (e) {
        // errors meant for the user carry a status or are plain Errors; a TypeError and the like is a bug: log it
        // (method, path and stack only; never the request body, which can hold keys or messages)
        if (!e.status && e instanceof Error && e.constructor !== Error) console.error(`${req.method} ${url.pathname} failed:`, e.stack || e.message);
        return send(res, e.status || 400, { error: e.message });
      }
    }
    return send(res, 404, { error: 'Not found' });
  }
  return { route, dispatch };
}

// A small self-contained page (pairing, refusals) for devices that do not have the app.
function htmlPage(res, code, title, body, extra = '') {
  res.writeHead(code, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><meta name="theme-color" content="#0d0f14">
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0d0f14;color:#e6e8ee;font:16px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}main{width:min(420px,90vw);text-align:center}
h1{font-size:22px;margin:14px 0 6px}p{color:#9aa3b5}input{width:100%;box-sizing:border-box;font:600 22px/1 ui-monospace,monospace;letter-spacing:4px;text-align:center;text-transform:uppercase;padding:14px;border-radius:12px;border:1px solid #333a4b;background:#151821;color:#fff;margin:14px 0}
button{width:100%;padding:14px;border:0;border-radius:12px;background:#d97757;color:#1a0f0a;font:650 16px system-ui}.err{color:#e5736b}.logo{width:56px;height:56px;border-radius:14px}</style></head>
<body><main><img class="logo" src="/icons/icon-192.png" alt=""><h1>${title}</h1>${body}${extra}</main></body></html>`);
}

// Bundled third-party front-end libraries (fonts, editor, terminal), read-only from node_modules. node_modules is
// found through qrcode's package.json: monaco-editor's exports do not allow resolving its own package.json.
const VENDOR = { fontsource: '@fontsource', monaco: 'monaco-editor/min', xterm: '@xterm/xterm', 'xterm-fit': '@xterm/addon-fit' };
let modulesDir = null;
function serveVendor(req, res, url) {
  const vend = /^\/vendor\/(fontsource|monaco|xterm|xterm-fit)\/(.+)$/.exec(url.pathname); if (!vend) return false;
  modulesDir ||= path.join(path.dirname(require.resolve('qrcode/package.json')), '..');
  const root = path.join(modulesDir, ...VENDOR[vend[1]].split('/'));
  let rel; try { rel = decodeURIComponent(vend[2]); } catch { res.writeHead(400); res.end(); return true; }
  const vf = path.normalize(path.join(root, rel));
  if (!vf.startsWith(root + path.sep) || !fs.existsSync(vf) || fs.statSync(vf).isDirectory()) { res.writeHead(404); res.end(); return true; }
  // file names aren't versioned, so revalidate (cheap: 304 when unchanged after an update)
  const mtime = fs.statSync(vf).mtime.toUTCString();
  if (req.headers['if-modified-since'] === mtime) { res.writeHead(304); res.end(); return true; }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(vf)] || 'application/octet-stream', 'Cache-Control': 'no-cache', 'Last-Modified': mtime });
  fs.createReadStream(vf).pipe(res); return true;
}

// The page's own files; any path without an extension is the app page (client-side routes).
function servePublic(res, url, publicDir) {
  let f = path.normalize(path.join(publicDir, url.pathname === '/' ? 'index.html' : url.pathname));
  if (!f.startsWith(publicDir) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) {
    if (path.extname(url.pathname)) { res.writeHead(404); return res.end(); } // a missing asset is a 404, not the app page
    f = path.join(publicDir, 'index.html');
  }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
  fs.createReadStream(f).pipe(res);
}

module.exports = { send, readBody, createRouter, htmlPage, serveVendor, servePublic, LOCAL_ORIGIN, MIME };
