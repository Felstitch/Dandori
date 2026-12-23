// Voice input, transcribed on this PC: whisper.cpp (MIT, https://github.com/ggml-org/whisper.cpp) and one of its
// ggml models, downloaded once into <data>/whisper and checked against their published SHA-256 before use.
// The browser records 16 kHz mono WAV and uploads it; whisper-cli turns it into text. Nothing leaves the PC.
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { execFile, spawn } = require('child_process');

const MODELS = {
  'base.en': { file: 'ggml-base.en.bin', label: 'Base, English (148 MB, fast)' },
  'small.en': { file: 'ggml-small.en.bin', label: 'Small, English (488 MB, more accurate, slower)' },
  'base': { file: 'ggml-base.bin', label: 'Base, any language (148 MB)' },
};
const RELEASES = 'https://api.github.com/repos/ggml-org/whisper.cpp/releases?per_page=15';
const ASSET = 'whisper-bin-x64.zip'; // the plain CPU build: runs on any 64-bit Windows PC
const MODEL_URL = f => `https://huggingface.co/ggerganov/whisper.cpp/resolve/main/${f}`;

let DIR = null; const dir = () => DIR;
const state = { installing: null }; // { step, received, total, error }

function init(dataDir) { DIR = path.join(dataDir, 'whisper'); fs.mkdirSync(DIR, { recursive: true }); }
function settings() { try { return JSON.parse(fs.readFileSync(path.join(DIR, 'settings.json'), 'utf8')); } catch { return {}; } }
function saveSettings(s) { fs.writeFileSync(path.join(DIR, 'settings.json'), JSON.stringify(s, null, 2)); }
function findExe(root) {
  const want = process.platform === 'win32' ? ['whisper-cli.exe', 'main.exe'] : ['whisper-cli', 'main'];
  const walk = d => { let es; try { es = fs.readdirSync(d, { withFileTypes: true }); } catch { return null; }
    for (const n of want) if (es.some(e => e.isFile() && e.name === n)) return path.join(d, n);
    for (const e of es) if (e.isDirectory()) { const r = walk(path.join(d, e.name)); if (r) return r; } return null; };
  return walk(root);
}
function status() {
  const s = settings(); const model = MODELS[s.model] ? s.model : 'base.en';
  const exe = findExe(path.join(DIR, 'bin')); const mfile = path.join(DIR, MODELS[model].file);
  return { platform: process.platform, supported: process.platform === 'win32', installed: !!exe && fs.existsSync(mfile), exe: !!exe, model, modelReady: fs.existsSync(mfile),
    models: Object.entries(MODELS).map(([id, m]) => ({ id, label: m.label, ready: fs.existsSync(path.join(DIR, m.file)) })), installing: state.installing, version: s.version || null };
}

// download to a file, following redirects, hashing as it goes; resolves the hex sha256
async function download(url, dest, onProgress) {
  const r = await fetch(url, { headers: { 'User-Agent': 'Dandori' }, redirect: 'follow' });
  if (!r.ok) throw new Error(`Download failed (${r.status}) for ${url}`);
  const total = Number(r.headers.get('content-length')) || 0; let got = 0;
  const h = crypto.createHash('sha256'); const out = fs.createWriteStream(dest);
  for await (const chunk of r.body) { h.update(chunk); out.write(chunk); got += chunk.length; onProgress && onProgress(got, total); }
  await new Promise((res, rej) => out.end(err => err ? rej(err) : res()));
  return h.digest('hex');
}

async function install(modelId) {
  if (state.installing && !state.installing.error && !state.installing.done) throw new Error('Already setting up.');
  if (process.platform !== 'win32') throw new Error('Automatic setup is for Windows. Install whisper.cpp yourself and put whisper-cli in <data>/whisper/bin.');
  const model = MODELS[modelId] ? modelId : 'base.en';
  state.installing = { step: 'Finding the latest whisper.cpp build', received: 0, total: 0 };
  (async () => {
    try {
      const s = settings();
      if (!findExe(path.join(DIR, 'bin'))) {
        const rels = await (await fetch(RELEASES, { headers: { 'User-Agent': 'Dandori', Accept: 'application/vnd.github+json' } })).json();
        const rel = (Array.isArray(rels) ? rels : []).find(r => (r.assets || []).some(a => a.name === ASSET));
        if (!rel) throw new Error('No whisper.cpp release with a Windows build was found.');
        const a = rel.assets.find(x => x.name === ASSET);
        state.installing = { step: `Downloading whisper.cpp ${rel.tag_name}`, received: 0, total: a.size };
        const zip = path.join(DIR, ASSET);
        const sha = await download(a.browser_download_url, zip, (g, t) => Object.assign(state.installing, { received: g, total: t || a.size }));
        if (a.digest && a.digest !== 'sha256:' + sha) { fs.rmSync(zip, { force: true }); throw new Error('The whisper.cpp download did not match its published checksum, so it was not used.'); }
        state.installing = { step: 'Unpacking whisper.cpp', received: 0, total: 0 };
        const bin = path.join(DIR, 'bin'); fs.rmSync(bin, { recursive: true, force: true }); fs.mkdirSync(bin, { recursive: true });
        // Windows' own tar (bsdtar) reads zip files; a tar from Git or MSYS on PATH would read "C:" as a host name
        const tar = process.env.SystemRoot ? path.join(process.env.SystemRoot, 'System32', 'tar.exe') : 'tar';
        await new Promise((res, rej) => execFile(tar, ['-xf', zip, '-C', bin], { windowsHide: true }, e => e ? rej(new Error('Could not unpack whisper.cpp: ' + e.message)) : res()));
        fs.rmSync(zip, { force: true });
        if (!findExe(bin)) throw new Error('whisper-cli was not found in the download.');
        s.version = rel.tag_name;
      }
      const mfile = path.join(DIR, MODELS[model].file);
      if (!fs.existsSync(mfile)) {
        // Hugging Face reports the SHA-256 of large files in X-Linked-ETag
        const head = await fetch(MODEL_URL(MODELS[model].file), { method: 'HEAD', redirect: 'manual', headers: { 'User-Agent': 'Dandori' } });
        const want = (head.headers.get('x-linked-etag') || '').replace(/"/g, '');
        const size = Number(head.headers.get('x-linked-size')) || 0;
        state.installing = { step: `Downloading the ${MODELS[model].label} model`, received: 0, total: size };
        const tmp = mfile + '.part';
        const sha = await download(MODEL_URL(MODELS[model].file), tmp, (g, t) => Object.assign(state.installing, { received: g, total: t || size }));
        if (want && /^[0-9a-f]{64}$/.test(want) && want !== sha) { fs.rmSync(tmp, { force: true }); throw new Error('The model download did not match its published checksum, so it was not used.'); }
        fs.renameSync(tmp, mfile);
      }
      s.model = model; saveSettings(s);
      state.installing = { step: 'Ready', done: true };
    } catch (e) { state.installing = { step: 'Failed', error: e.message }; }
  })();
  return status();
}

function setModel(modelId) { if (!MODELS[modelId]) throw new Error('Unknown model'); const s = settings(); s.model = modelId; saveSettings(s); return status(); }

// one transcription at a time; the PC's cores are shared with the agents
let queue = Promise.resolve();
function transcribe(wav, { language } = {}) {
  const job = queue.then(() => new Promise((resolve, reject) => {
    const st = status(); if (!st.installed) return reject(new Error('Transcription on this PC is not set up yet: Settings > Agent behaviour > Voice input.'));
    const exe = findExe(path.join(DIR, 'bin')); const mfile = path.join(DIR, MODELS[st.model].file);
    const tmp = path.join(os.tmpdir(), `dandori-voice-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.wav`);
    fs.writeFileSync(tmp, wav);
    const lang = /\.en$/.test(st.model) ? 'en' : (language && /^[a-z]{2}$/.test(language) ? language : 'auto');
    const threads = String(Math.max(1, Math.min(8, Math.floor((os.cpus() || []).length / 2) || 4)));
    const p = spawn(exe, ['-m', mfile, '-f', tmp, '-nt', '-np', '-l', lang, '-t', threads], { windowsHide: true });
    let out = '', err = ''; const kill = setTimeout(() => { try { p.kill(); } catch {} }, 180000);
    p.stdout.on('data', d => { out += d; }); p.stderr.on('data', d => { err += d; });
    p.on('error', e => { clearTimeout(kill); fs.rmSync(tmp, { force: true }); reject(e); });
    p.on('close', code => {
      clearTimeout(kill); fs.rmSync(tmp, { force: true });
      if (code !== 0) return reject(new Error('Transcription failed: ' + (err.trim().split('\n').pop() || 'exit ' + code)));
      // whisper marks silence and noise in brackets ([BLANK_AUDIO], (music)); drop those
      const text = out.replace(/\[[^\]]*\]|\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim();
      resolve({ text });
    });
  }));
  queue = job.catch(() => {});
  return job;
}

module.exports = { init, status, install, setModel, transcribe, MODELS, dir };
