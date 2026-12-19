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

function installed(id) {
  if (id === 'antigravity') return !!findAgy();
  if (id === 'codex') return codexCache.found ? !!codexCache.found.bin : null; // known after the first lookup
  return null; // claude and openrouter: reported by the Setup page (Claude Code CLI)
}

module.exports = { PROVIDERS, get, list, findAgy, findCodex, setCodexPath, codexVersion, defaultClaudeDir, defaultCodexHome, OPENROUTER_ANTHROPIC_URL, OPENROUTER_API,
  REFUSAL: guard.REFUSAL, isForbidden: guard.isForbidden, assertAllowed: guard.assertAllowed };
