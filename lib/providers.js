// Model providers Dandori knows about. See docs/plans/providers.md (Findings) for how each one runs
// and what usage data it exposes. Grok / xAI is refused everywhere (host/provider-guard.js).
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync, execFile } = require('child_process');
const guard = require('../host/provider-guard');

// client: the program that runs the agent. usage: 'limits' (5-hour and weekly bars) or 'spend'.
// canRun: Dandori can launch agents with it today. configDir: the env var that gives each
// account its own folder (null where several accounts are not supported or not known to work).
const PROVIDERS = {
  claude: { id: 'claude', label: 'Claude', client: 'claude', usage: 'limits', canRun: true, configDir: 'CLAUDE_CONFIG_DIR', needsKey: false, multiAccount: true },
  openrouter: { id: 'openrouter', label: 'OpenRouter', client: 'claude', usage: 'spend', canRun: true, configDir: 'CLAUDE_CONFIG_DIR', needsKey: true, multiAccount: true,
    note: 'Runs through Claude Code with an OpenRouter key. Pay per use, no plan limits.' },
  codex: { id: 'codex', label: 'OpenAI Codex', client: 'codex', usage: 'limits', canRun: true, configDir: 'CODEX_HOME', needsKey: false, multiAccount: true,
    note: 'Runs through codex app-server. Each account has its own CODEX_HOME folder; sign it in with codex login.' },
  antigravity: { id: 'antigravity', label: 'Antigravity', client: 'agy', usage: 'limits', canRun: true, configDir: null, needsKey: false, multiAccount: false,
    note: 'Needs the Antigravity CLI (agy). Several accounts side by side are not supported by agy.' },
};

// OpenRouter's Anthropic-compatible endpoint for Claude Code (not /api/v1: Claude Code adds /v1/messages).
const OPENROUTER_ANTHROPIC_URL = 'https://openrouter.ai/api';
const OPENROUTER_API = 'https://openrouter.ai/api/v1';

function get(id) {
  guard.assertAllowed({ provider: id });
  const p = PROVIDERS[id];
  if (!p) throw new Error(`Unknown provider "${id}". Dandori supports ${Object.values(PROVIDERS).map(x => x.label).join(', ')}.`);
  return p;
}
const list = () => Object.values(PROVIDERS).map(p => ({ ...p, installed: installed(p.id) }));

// ---------- default folders ----------
const defaultClaudeDir = () => process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
const defaultCodexHome = () => process.env.CODEX_HOME || path.join(os.homedir(), '.codex');

// ---------- Antigravity CLI ----------
let agyCache = { at: 0, bin: null };
function findAgy(force) {
  if (!force && Date.now() - agyCache.at < 60000) return agyCache.bin;
  let bin = null;
  if (process.env.AGY_BIN && fs.existsSync(process.env.AGY_BIN)) bin = process.env.AGY_BIN;
  if (!bin) try { bin = execFileSync(process.platform === 'win32' ? 'where' : 'which', ['agy'], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).split(/\r?\n/)[0].trim() || null; } catch {}
  if (!bin) {
    const exe = process.platform === 'win32' ? 'agy.exe' : 'agy';
    const cands = [path.join(os.homedir(), '.local', 'bin', exe)];
    if (process.env.LOCALAPPDATA) cands.unshift(path.join(process.env.LOCALAPPDATA, 'agy', 'bin', exe));
    bin = cands.find(f => fs.existsSync(f)) || null;
  }
  agyCache = { at: Date.now(), bin };
  return bin;
}

// ---------- Codex CLI ----------
// The Codex desktop app ships codex.exe inside its Windows app package, whose folder name changes
// with every update, so the path is looked up each time (cached briefly), in this order:
// a path set in Dandori, CODEX_BIN, PATH (a native codex, or the binary inside an npm install),
// then the newest installed OpenAI.Codex package.
const SETTINGS_FILE = () => path.join(require('./store').DATA_DIR, 'provider-settings.json');
function settings() { try { return JSON.parse(fs.readFileSync(SETTINGS_FILE(), 'utf8')) || {}; } catch { return {}; } }
function saveSettings(s) { fs.writeFileSync(SETTINGS_FILE(), JSON.stringify(s, null, 2)); }
const run = (cmd, args, timeout = 15000) => new Promise(res => execFile(cmd, args, { windowsHide: true, timeout, encoding: 'utf8' }, (e, out) => res(e ? null : String(out))));
const isFile = f => { try { return fs.statSync(f).isFile(); } catch { return false; } };
function nativeIn(dir, depth = 0) { // codex.exe somewhere inside an npm package folder
  if (depth > 6) return null;
  let ents; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return null; }
  for (const e of ents) if (e.isFile() && e.name === (process.platform === 'win32' ? 'codex.exe' : 'codex') && depth > 0) return path.join(dir, e.name);
  for (const e of ents) if (e.isDirectory()) { const f = nativeIn(path.join(dir, e.name), depth + 1); if (f) return f; }
  return null;
}
async function fromPath() {
  const out = await run(process.platform === 'win32' ? 'where' : 'which', ['codex'], 5000); if (!out) return null;
  for (const f of out.split(/\r?\n/).map(x => x.trim()).filter(Boolean)) {
    if (process.platform !== 'win32' || /\.exe$/i.test(f)) { if (isFile(f)) return f; continue; }
    const pkg = path.join(path.dirname(f), 'node_modules', '@openai', 'codex'); // npm shim (codex.cmd)
    const exe = fs.existsSync(pkg) && nativeIn(pkg); if (exe) return exe;
  }
  return null;
}
async function fromAppPackage() {
  if (process.platform !== 'win32') return null;
  const out = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', "Get-AppxPackage -Name 'OpenAI.Codex' | ForEach-Object { $_.Version.ToString() + '|' + $_.InstallLocation }"], 20000);
  if (!out) return null;
  const pkgs = out.split(/\r?\n/).map(l => l.trim().split('|')).filter(x => x.length === 2 && x[1]);
  const v = s => s.split('.').map(Number);
  pkgs.sort((a, b) => { const x = v(a[0]), y = v(b[0]); for (let i = 0; i < 4; i++) if ((x[i] || 0) !== (y[i] || 0)) return (y[i] || 0) - (x[i] || 0); return 0; });
  for (const [, dir] of pkgs) { const f = path.join(dir, 'app', 'resources', 'codex.exe'); if (isFile(f)) return f; }
  return null;
}
let codexCache = { at: 0, found: null };
// -> { bin, source } or { bin: null, error }
async function findCodex(force) {
  const c = codexCache.found;
  if (!force && c && Date.now() - codexCache.at < 5 * 60000 && (!c.bin || isFile(c.bin))) return c;
  let found = null;
  const set = settings().codex && settings().codex.bin;
  if (set) found = isFile(set) ? { bin: set, source: 'set in Dandori' } : { bin: null, error: `The Codex path set in Dandori no longer exists: ${set}` };
  if (!found && process.env.CODEX_BIN && isFile(process.env.CODEX_BIN)) found = { bin: process.env.CODEX_BIN, source: 'CODEX_BIN' };
  if (!found) { const f = await fromPath(); if (f) found = { bin: f, source: 'PATH' }; }
  if (!found) { const f = await fromAppPackage(); if (f) found = { bin: f, source: 'Codex app' }; }
  if (!found) found = { bin: null, error: 'Codex CLI not found. Install the Codex app or the Codex CLI (npm i -g @openai/codex), or set the path to codex.exe in Dandori.' };
  codexCache = { at: Date.now(), found };
  return found;
}
function setCodexPath(p) {
  const s = settings();
  if (!p) { delete s.codex; saveSettings(s); codexCache.at = 0; return findCodex(true); }
  const f = path.resolve(String(p).trim());
  if (!path.isAbsolute(String(p).trim()) || !isFile(f)) throw new Error('No file at that path.');
  if (!/^codex(\.exe)?$/i.test(path.basename(f))) throw new Error('Point to codex.exe (or codex).');
  s.codex = { bin: f }; saveSettings(s); codexCache.at = 0;
  return findCodex(true);
}
async function codexVersion(bin) { const out = bin && await run(bin, ['--version'], 15000); return out ? out.trim() : null; }

// ---------- model and effort catalog ----------
// { models: [{ id, label, efforts, default }], efforts, source: 'cli'|'api'|'fallback', error? }
// Read from each provider where it can be (Codex model/list, agy models, OpenRouter /models).
// Claude has no list command, so it is a maintained list marked 'fallback'. Nothing the
// provider does not list is added, and anything the Grok guard refuses is dropped.
const CLAUDE_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const CLAUDE_MODELS = [
  ['opus', 'Opus (latest)'], ['sonnet', 'Sonnet (latest)'], ['haiku', 'Haiku (latest)'], ['fable', 'Fable (latest)'],
  ['claude-opus-5-5', 'Claude Opus 5.5'], ['claude-sonnet-5-5', 'Claude Sonnet 5.5'], ['claude-haiku-5-5', 'Claude Haiku 5.5'], ['claude-fable-5-2', 'Claude Fable 5.2'],
];
const EFFORT_ORDER = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
const allEfforts = models => { const seen = new Set(models.flatMap(m => m.efforts)); return [...EFFORT_ORDER.filter(e => seen.has(e)), ...[...seen].filter(e => !EFFORT_ORDER.includes(e))]; };
const allowed = m => !guard.isForbidden(m.id) && !guard.isForbidden(m.label);

// One short-lived codex app-server request (no quota used), with the account's CODEX_HOME.
function codexRpc(bin, home, method, params, timeoutMs = 20000) {
  return new Promise(resolve => {
    const env = { ...process.env, CODEX_HOME: home }; delete env.CODEX_API_KEY; delete env.OPENAI_API_KEY; delete env.ELECTRON_RUN_AS_NODE;
    let p; try { p = require('child_process').spawn(bin, ['app-server'], { env, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] }); } catch { return resolve(null); }
    let buf = '', done = false;
    const finish = v => { if (done) return; done = true; clearTimeout(t); try { p.kill(); } catch {} resolve(v); };
    const t = setTimeout(() => finish(null), timeoutMs);
    p.on('error', () => finish(null)); p.on('exit', () => finish(null)); p.stdin.on('error', () => {});
    p.stdout.on('data', d => {
      buf += d; const ls = buf.split('\n'); buf = ls.pop();
      for (const l of ls) { let m; try { m = JSON.parse(l); } catch { continue; }
        if (m.id === 0 && !m.method) { p.stdin.write(JSON.stringify({ method: 'initialized' }) + '\n'); p.stdin.write(JSON.stringify({ method, id: 1, params }) + '\n'); }
        else if (m.id === 1 && !m.method) finish(m); }
    });
    p.stdin.write(JSON.stringify({ method: 'initialize', id: 0, params: { clientInfo: { name: 'dandori', title: 'Dandori', version: '1' }, capabilities: { experimentalApi: false, requestAttestation: false } } }) + '\n');
  });
}
function shapeCodexModels(result) {
  return ((result && result.data) || []).filter(m => !m.hidden).map(m => ({ id: m.model || m.id, label: m.displayName || m.model || m.id,
    efforts: (m.supportedReasoningEfforts || []).map(e => e.reasoningEffort).filter(Boolean), default: !!m.isDefault })).filter(allowed);
}
// `agy models`: one "id<TAB>label" per line; "-low/-medium/-high/-xhigh" variants are one model with thinking levels
function shapeAgyModels(text) {
  const byBase = new Map();
  for (const line of String(text || '').split(/\r?\n/)) {
    const [id, label] = line.split('\t').map(x => (x || '').trim()); if (!id || !label || /\s/.test(id)) continue;
    const m = /^(.*)-(low|medium|high|xhigh)$/.exec(id);
    const base = m ? m[1] : id; const e = byBase.get(base) || { id: base, label: label.replace(/\s*\((low|medium|high|xhigh|extra)\)\s*$/i, ''), efforts: [], default: false };
    if (m && !e.efforts.includes(m[2])) e.efforts.push(m[2]);
    byBase.set(base, e);
  }
  return [...byBase.values()].map(e => ({ ...e, efforts: EFFORT_ORDER.filter(x => e.efforts.includes(x)) })).filter(allowed);
}
function shapeOpenRouterModels(json) {
  return ((json && json.data) || []).map(m => ({ id: m.id, label: m.name || m.id, efforts: /^anthropic\//.test(m.id) ? CLAUDE_EFFORTS : [], default: false })).filter(allowed);
}
const modelCache = new Map(); // key -> { at, value }
async function models(providerId, { accountId, home, force } = {}) {
  get(providerId);
  const key = providerId + ':' + (home || accountId || '');
  const c = modelCache.get(key); if (!force && c && Date.now() - c.at < 10 * 60000) return c.value;
  let value;
  if (providerId === 'claude') {
    const list = CLAUDE_MODELS.map(([id, label]) => ({ id, label, efforts: CLAUDE_EFFORTS, default: false })).filter(allowed);
    value = { models: list, efforts: allEfforts(list), source: 'fallback' };
  } else if (providerId === 'codex') {
    const f = await findCodex();
    if (!f.bin) value = { models: [], efforts: [], source: 'fallback', error: f.error };
    else {
      const m = await codexRpc(f.bin, home || defaultCodexHome(), 'model/list', { includeHidden: false });
      if (m && m.result) { const list = shapeCodexModels(m.result); value = { models: list, efforts: allEfforts(list), source: 'cli' }; }
      else value = { models: [], efforts: [], source: 'fallback', error: (m && m.error && m.error.message) || 'Codex did not list its models.' };
    }
  } else if (providerId === 'antigravity') {
    const bin = findAgy();
    const out = bin && await run(bin, ['models'], 30000);
    const list = out ? shapeAgyModels(out) : [];
    value = list.length ? { models: list, efforts: allEfforts(list), source: 'cli' } : { models: [], efforts: [], source: 'fallback', error: bin ? 'agy did not list its models. Sign in with agy login.' : 'Antigravity CLI (agy) not found.' };
  } else if (providerId === 'openrouter') {
    try {
      const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 15000);
      const r = await fetch(OPENROUTER_API + '/models', { signal: ctl.signal }).finally(() => clearTimeout(t));
      if (!r.ok) throw new Error('OpenRouter replied ' + r.status);
      const list = shapeOpenRouterModels(await r.json());
      value = { models: list, efforts: allEfforts(list), source: 'api' };
    } catch (e) { value = { models: [], efforts: [], source: 'fallback', error: 'Could not read OpenRouter\'s model list.' }; }
  }
  if (!value.error) modelCache.set(key, { at: Date.now(), value });
  return value;
}
// Is this model one the provider offers? Throws a clear error if not (and always for Grok/xAI).
async function checkModel(providerId, model, opts = {}) {
  if (!model) return true;
  guard.assertAllowed({ model });
  const cat = await models(providerId, opts);
  const ids = cat.models.map(m => m.id);
  if (providerId === 'antigravity') { const base = /^(.*)-(low|medium|high|xhigh)$/.exec(model); if (ids.includes(model) || (base && ids.includes(base[1]))) return true; }
  else if (ids.includes(model)) return true;
  if (providerId === 'claude' && /^claude-[a-z0-9.-]+(\[1m\])?$/i.test(model)) return true; // full ids not in the maintained list; Claude Code checks them itself
  if (!ids.length) return true; // no list to check against (see cat.error); the agent itself will refuse
  const e = new Error(`${PROVIDERS[providerId].label} does not offer the model "${model}". Choose one from its list.`); e.status = 400; throw e;
}

function installed(id) {
  if (id === 'antigravity') return !!findAgy();
  if (id === 'codex') return codexCache.found ? !!codexCache.found.bin : null; // known after the first lookup
  return null; // claude and openrouter: reported by the Integrations page (Claude Code CLI)
}

module.exports = { PROVIDERS, get, list, findAgy, findCodex, setCodexPath, codexVersion, models, checkModel,
  _test: { shapeCodexModels, shapeAgyModels, shapeOpenRouterModels, CLAUDE_MODELS }, defaultClaudeDir, defaultCodexHome, OPENROUTER_ANTHROPIC_URL, OPENROUTER_API,
  REFUSAL: guard.REFUSAL, isForbidden: guard.isForbidden, assertAllowed: guard.assertAllowed };
