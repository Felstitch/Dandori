// Model providers Dandori knows about. See docs/plans/providers.md (Findings) for how each one runs
// and what usage data it exposes. Grok / xAI is refused everywhere (host/provider-guard.js).
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync } = require('child_process');
const guard = require('../host/provider-guard');

// client: the program that runs the agent. usage: 'limits' (5-hour and weekly bars) or 'spend'.
// canRun: Dandori can launch agents with it today. configDir: the env var that gives each
// account its own folder (null where several accounts are not supported or not known to work).
const PROVIDERS = {
  claude: { id: 'claude', label: 'Claude', client: 'claude', usage: 'limits', canRun: true, configDir: 'CLAUDE_CONFIG_DIR', needsKey: false, multiAccount: true },
  openrouter: { id: 'openrouter', label: 'OpenRouter', client: 'claude', usage: 'spend', canRun: true, configDir: 'CLAUDE_CONFIG_DIR', needsKey: true, multiAccount: true,
    note: 'Runs through Claude Code with an OpenRouter key. Pay per use, no plan limits.' },
  codex: { id: 'codex', label: 'OpenAI Codex', client: 'codex', usage: 'limits', canRun: false, configDir: 'CODEX_HOME', needsKey: false, multiAccount: true,
    note: 'Usage is read from Codex\'s own session logs. Launching Codex agents comes later.' },
  antigravity: { id: 'antigravity', label: 'Antigravity', client: 'agy', usage: 'limits', canRun: false, configDir: null, needsKey: false, multiAccount: false,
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
function findAgy() {
  if (Date.now() - agyCache.at < 60000) return agyCache.bin;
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

function installed(id) {
  if (id === 'antigravity') return !!findAgy();
  if (id === 'codex') return fs.existsSync(defaultCodexHome());
  return null; // claude and openrouter: reported by the Setup page (Claude Code CLI)
}

module.exports = { PROVIDERS, get, list, findAgy, defaultClaudeDir, defaultCodexHome, OPENROUTER_ANTHROPIC_URL, OPENROUTER_API,
  REFUSAL: guard.REFUSAL, isForbidden: guard.isForbidden, assertAllowed: guard.assertAllowed };
