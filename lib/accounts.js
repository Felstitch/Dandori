// Accounts per provider, stored locally in <DANDORI_DIR>/accounts.json (owner-only file).
// Keys are stored encrypted on Windows (lib/secret.js) and never leave this module except as the
// environment of the agent that needs them: not in API responses, logs or the host's saved state.
//
// The built-in account "claude" is this computer's normal Claude Code login (~/.claude, or
// CLAUDE_CONFIG_DIR). Launching with it changes nothing about how agents ran before accounts.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const store = require('./store');
const providers = require('./providers');
const secret = require('./secret');

const FILE = path.join(store.DATA_DIR, 'accounts.json');
const DEFAULT_ID = 'claude';

function load() {
  try { const j = JSON.parse(fs.readFileSync(FILE, 'utf8')); return { accounts: Array.isArray(j.accounts) ? j.accounts : [], builtin: j.builtin || {} }; }
  catch { return { accounts: [], builtin: {} }; }
}
let data = load();
function save() {
  const tmp = FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, FILE);
  try { fs.chmodSync(FILE, 0o600); } catch {}
}

const norm = p => p ? path.resolve(p).replace(/[\\/]+$/, '').toLowerCase() : '';
const builtIn = () => ({ id: DEFAULT_ID, provider: 'claude', label: data.builtin.label || 'Claude (this computer)', configDir: null, model: '', builtIn: true, createdAt: 0 });
const all = () => [builtIn(), ...data.accounts];
const raw = id => all().find(a => a.id === (id || DEFAULT_ID)) || null;

// The folder an account's agents use (Claude config folder, or CODEX_HOME), or null.
function effectiveDir(a) {
  if (a.provider === 'claude' || a.provider === 'openrouter') return a.configDir || providers.defaultClaudeDir();
  if (a.provider === 'codex') return a.configDir || providers.defaultCodexHome();
  return null;
}

// What the API shows: never the key itself.
function view(a) {
  const p = providers.PROVIDERS[a.provider] || {};
  return { id: a.id, provider: a.provider, providerLabel: p.label || a.provider, label: a.label, configDir: a.configDir || null, folder: effectiveDir(a),
    model: a.model || '', hasKey: !!a.key, builtIn: !!a.builtIn, canRun: !!p.canRun, usage: p.usage || null, createdAt: a.createdAt || 0 };
}
const list = () => all().map(view);
function get(id) { const a = raw(id); return a ? view(a) : null; }

// ---------- validation ----------
const KEY_RE = /^[\x21-\x7e]{10,400}$/;
function cleanLabel(v, fallback) {
  const s = String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, 60);
  return s || fallback;
}
function cleanDir(v) {
  if (v === undefined || v === null || v === '') return null;
  const s = String(v).trim();
  if (!path.isAbsolute(s)) throw new Error('Give the folder as a full path.');
  return path.resolve(s);
}
function checkDirFree(provider, dir, selfId) {
  const clash = all().find(a => a.id !== selfId && a.provider === provider && norm(effectiveDir(a)) === norm(dir));
  if (clash) throw new Error(`That folder is already used by the account "${clash.label}".`);
}

async function create(b) {
  b = b || {};
  providers.assertAllowed({ provider: b.provider, label: b.label, model: b.model, baseUrl: b.baseUrl });
  const p = providers.get(b.provider);
  if (b.baseUrl) throw new Error('Custom endpoints are not supported.');
  if (!p.multiAccount && all().some(a => a.provider === p.id)) throw new Error(`${p.label} supports one account on this computer.`);
  const a = { id: `${p.id}-${crypto.randomBytes(4).toString('hex')}`, provider: p.id, label: cleanLabel(b.label, p.label), configDir: null, model: String(b.model || '').trim().slice(0, 200), createdAt: Date.now() };
  if (p.configDir) a.configDir = cleanDir(b.configDir);
  if (p.id === 'claude' && !a.configDir) throw new Error('A second Claude account needs its own folder, for example C:\\Users\\you\\.claude-work.');
  if (a.configDir) checkDirFree(p.id, a.configDir, a.id);
  if (p.needsKey) {
    if (!KEY_RE.test(String(b.apiKey || ''))) throw new Error(`Paste the ${p.label} API key.`);
    a.key = await secret.protect(String(b.apiKey));
  }
  if (a.configDir && (p.id === 'claude' || p.id === 'codex')) fs.mkdirSync(a.configDir, { recursive: true });
  data.accounts.push(a); save();
  return view(a);
}

async function update(id, b) {
  b = b || {};
  const a = raw(id); if (!a) throw new Error('No such account');
  providers.assertAllowed({ label: b.label, model: b.model, baseUrl: b.baseUrl });
  if (b.baseUrl) throw new Error('Custom endpoints are not supported.');
  if (a.builtIn) {
    if (b.label !== undefined) { data.builtin.label = cleanLabel(b.label, '') || undefined; save(); }
    return view(builtIn());
  }
  const p = providers.get(a.provider);
  const next = { ...a };
  if (b.label !== undefined) next.label = cleanLabel(b.label, a.label);
  if (b.model !== undefined) next.model = String(b.model || '').trim().slice(0, 200);
  if (b.configDir !== undefined && p.configDir) {
    next.configDir = cleanDir(b.configDir);
    if (p.id === 'claude' && !next.configDir) throw new Error('A second Claude account needs its own folder.');
    if (next.configDir) checkDirFree(p.id, next.configDir, a.id);
  }
  if (b.apiKey !== undefined && p.needsKey) {
    if (!KEY_RE.test(String(b.apiKey || ''))) throw new Error(`Paste the ${p.label} API key.`);
    next.key = await secret.protect(String(b.apiKey)); revealed.delete(a.id);
  }
  if (next.configDir && next.configDir !== a.configDir && (p.id === 'claude' || p.id === 'codex')) fs.mkdirSync(next.configDir, { recursive: true });
  Object.assign(a, next); save();
  return view(a);
}

function remove(id) {
  const a = raw(id); if (!a) throw new Error('No such account');
  if (a.builtIn) throw new Error('This computer\'s own Claude login cannot be removed.');
  data.accounts = data.accounts.filter(x => x.id !== id); revealed.delete(id); save();
  return { ok: true };
}

// ---------- secrets (in memory only) ----------
const revealed = new Map(); // id -> { data, plain }
async function keyFor(id) {
  const a = raw(id); if (!a || !a.key) return null;
  const c = revealed.get(id); if (c && c.data === a.key.data) return c.plain;
  const plain = await secret.reveal(a.key);
  revealed.set(id, { data: a.key.data, plain });
  return plain;
}

// How an agent on this account is started. env: non-secret variables (null removes one) that the
// host may save; secretEnv: variables the host keeps in memory only.
async function runConfig(id) {
  const a = raw(id); if (!a) throw new Error('That account no longer exists. Pick another one.');
  const p = providers.get(a.provider);
  if (!p.canRun) throw new Error(`Dandori cannot launch ${p.label} agents yet.`);
  providers.assertAllowed({ provider: a.provider, label: a.label, model: a.model });
  const signIns = { ANTHROPIC_API_KEY: null, ANTHROPIC_AUTH_TOKEN: null, ANTHROPIC_BASE_URL: null, CLAUDE_CODE_OAUTH_TOKEN: null };
  if (a.builtIn) return { account: view(a), provider: 'claude', env: {}, secretEnv: {}, model: '' };
  if (a.provider === 'claude') return { account: view(a), provider: 'claude', env: { ...signIns, CLAUDE_CONFIG_DIR: a.configDir }, secretEnv: {}, model: a.model || '' };
  if (a.provider === 'openrouter') {
    const key = await keyFor(a.id); if (!key) throw new Error('This OpenRouter account has no key. Add one in Settings.');
    return { account: view(a), provider: 'openrouter', model: a.model || '',
      env: { ...signIns, ...(a.configDir ? { CLAUDE_CONFIG_DIR: a.configDir } : {}), ANTHROPIC_BASE_URL: providers.OPENROUTER_ANTHROPIC_URL, ANTHROPIC_API_KEY: '' },
      secretEnv: { ANTHROPIC_AUTH_TOKEN: key } };
  }
  if (a.provider === 'codex') {
    // CODEX_HOME holds the login (auth.json), config.toml and the threads; an API key in the
    // environment would bypass it, so drop those.
    return { account: view(a), provider: 'codex', env: { CODEX_HOME: effectiveDir(a), CODEX_API_KEY: null, OPENAI_API_KEY: null }, secretEnv: {}, model: a.model || '' };
  }
  // agy keeps its own Google sign-in (OS keyring); one account per computer. Nothing to set.
  if (a.provider === 'antigravity') return { account: view(a), provider: 'antigravity', env: {}, secretEnv: {}, model: a.model || '' };
  throw new Error(`Dandori cannot launch ${p.label} agents yet.`);
}

// Is the account signed in? Asks the provider's own CLI (claude auth status / codex login status).
// Only the sign-in state and plan come back, never e-mail or organisation details.
async function status(id, { claudeBin } = {}) {
  const a = raw(id); if (!a) throw new Error('No such account');
  const { execFile } = require('child_process');
  const run = (bin, args, env) => new Promise(res => execFile(bin, args, { env, windowsHide: true, timeout: 30000, encoding: 'utf8' }, (e, out, err) => res({ code: e ? (typeof e.code === 'number' ? e.code : 1) : 0, out: String(out || '') + String(err || '') })));
  if (a.provider === 'codex') {
    const f = await providers.findCodex(); if (!f.bin) return { loggedIn: null, message: f.error };
    const env = { ...process.env, CODEX_HOME: effectiveDir(a) }; delete env.CODEX_API_KEY; delete env.OPENAI_API_KEY;
    const r = await run(f.bin, ['login', 'status'], env);
    const line = r.out.split(/\r?\n/).map(x => x.trim()).filter(x => /logged in|not logged/i.test(x)).pop() || '';
    return { loggedIn: r.code === 0 && !/not logged in/i.test(line), method: /chatgpt/i.test(line) ? 'chatgpt' : /api key/i.test(line) ? 'api-key' : null,
      message: line.replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '').trim() || (r.code === 0 ? 'Logged in' : 'Not logged in'), folder: effectiveDir(a) };
  }
  if (a.provider === 'antigravity') {
    const bin = providers.findAgy(true); if (!bin) return { loggedIn: null, message: 'Antigravity CLI (agy) not found.' };
    const r = await run(bin, ['login', '--status'], process.env);
    return { loggedIn: r.code === 0, method: r.code === 0 ? 'google' : null, message: r.code === 0 ? 'Signed in' : 'Not signed in. Run agy login.' };
  }
  if (a.provider === 'openrouter') return { loggedIn: !!a.key, method: 'api-key', message: a.key ? 'Key saved' : 'No key saved' };
  if (a.provider === 'claude') {
    const bin = claudeBin; if (!bin) return { loggedIn: null, message: 'Claude Code CLI not found.' };
    const env = { ...process.env }; if (!a.builtIn) { env.CLAUDE_CONFIG_DIR = effectiveDir(a); for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'CLAUDE_CODE_OAUTH_TOKEN']) delete env[k]; }
    const r = await run(bin, ['auth', 'status'], env);
    let j = null; try { j = JSON.parse(r.out.slice(r.out.indexOf('{'))); } catch {}
    if (!j) return { loggedIn: r.code === 0, message: r.code === 0 ? 'Logged in' : 'Not logged in', folder: effectiveDir(a) };
    return { loggedIn: !!j.loggedIn, method: j.authMethod || null, plan: j.subscriptionType || null, message: j.loggedIn ? 'Logged in' : 'Not logged in', folder: effectiveDir(a) };
  }
  return { loggedIn: null, message: 'unknown' };
}

// The command that signs an account in, for a person to run in a terminal on this PC: each provider's own
// sign-in (a browser page opens), with the account's folder set. { shell: 'powershell', script, lines } or an error.
const psq = v => "'" + String(v).replace(/'/g, "''") + "'";
async function signInCommand(id, { claudeBin } = {}) {
  const a = raw(id); if (!a) throw new Error('No such account');
  const lines = [];
  if (a.provider === 'claude') {
    if (!claudeBin) throw new Error('Claude Code CLI not found. Install it first (see Setup).');
    if (!a.builtIn) lines.push(`$env:CLAUDE_CONFIG_DIR = ${psq(effectiveDir(a))}`);
    lines.push(`& ${psq(claudeBin)} auth login`);
  } else if (a.provider === 'codex') {
    const f = await providers.findCodex(); if (!f.bin) throw new Error(f.error || 'Codex CLI not found.');
    lines.push(`$env:CODEX_HOME = ${psq(effectiveDir(a))}`, 'Remove-Item Env:OPENAI_API_KEY, Env:CODEX_API_KEY -ErrorAction SilentlyContinue', `& ${psq(f.bin)} login`);
  } else if (a.provider === 'antigravity') {
    const bin = providers.findAgy(true); if (!bin) throw new Error('Antigravity CLI (agy) not found. Install it first (see Setup).');
    lines.push(`& ${psq(bin)} login`);
  } else throw new Error(a.provider === 'openrouter' ? 'OpenRouter uses an API key: paste it in Settings > Model providers.' : 'This account has no sign-in command.');
  return { shell: 'powershell', lines, script: lines.join('; ') };
}
// Open a visible PowerShell window on this PC running a script (Windows only). The script is passed
// encoded (UTF-16LE base64), so no quoting can break it.
function openTerminal(title, lines) {
  if (process.platform !== 'win32') return { opened: false };
  const { spawn } = require('child_process');
  const script = [`$Host.UI.RawUI.WindowTitle = ${psq(title)}`, `Write-Host ${psq(title)} -ForegroundColor Yellow`, ...lines, "Write-Host ''", "Write-Host 'Done. You can close this window and press Check in Dandori.'"].join('; ');
  const enc = Buffer.from(script, 'utf16le').toString('base64');
  const child = spawn('cmd.exe', ['/c', 'start', '""', 'powershell.exe', '-NoExit', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', enc], { detached: true, stdio: 'ignore', windowsHide: false });
  child.unref(); return { opened: true };
}

// Every Claude config folder Dandori should watch for sessions and transcripts.
function claudeDirs() {
  const seen = new Set(); const out = [];
  for (const a of all()) {
    if (a.provider !== 'claude' && a.provider !== 'openrouter') continue;
    const d = effectiveDir(a); if (!d || seen.has(norm(d))) continue;
    seen.add(norm(d)); out.push(d);
  }
  return out;
}
// The Claude account whose folder holds a transcript, for resuming a conversation Dandori did not start.
function claudeAccountForDir(dir) {
  if (!dir) return DEFAULT_ID;
  const m = all().find(a => a.provider === 'claude' && norm(effectiveDir(a)) === norm(dir));
  return m ? m.id : DEFAULT_ID;
}

const reload = () => { data = load(); revealed.clear(); };

// Which model catalog an account uses: OpenRouter accounts list OpenRouter's models; Codex lists per CODEX_HOME.
function catalogFor(id) {
  const a = raw(id || DEFAULT_ID); if (!a) throw new Error('No such account');
  return { provider: a.provider, opts: a.provider === 'codex' ? { home: effectiveDir(a) } : { accountId: a.id } };
}

module.exports = { signInCommand, openTerminal, catalogFor, DEFAULT_ID, FILE, list, get, create, update, remove, keyFor, runConfig, status, claudeDirs, claudeAccountForDir, effectiveDir, raw, reload };
