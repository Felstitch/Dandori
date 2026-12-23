// Which Node runtime runs Dandori's helper scripts (agent host, MCP server, message hook).
// Under plain `node server.js` that's process.execPath. Inside the Electron app, process.execPath is
// Dandori.exe, so we prefer a system Node if one is installed and otherwise run the app's own
// executable in Node mode (ELECTRON_RUN_AS_NODE=1).
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const inElectron = !!process.versions.electron;
let cached = null;

function systemNode() {
  try {
    const out = execFileSync(process.platform === 'win32' ? 'where' : 'which', ['node'], { encoding: 'utf8', windowsHide: true });
    return out.split(/\r?\n/).map(s => s.trim()).find(p => p && fs.existsSync(p)) || null;
  } catch { return null; }
}

// { command, env, viaElectron }: spawn `command` with `env` merged into the child's environment.
function nodeRuntime() {
  if (cached) return cached;
  if (!inElectron) return (cached = { command: process.execPath, env: {}, viaElectron: false });
  const sys = process.env.DEVBOARD_NODE === 'electron' ? null : systemNode(); // DEVBOARD_NODE=electron forces the fallback
  cached = sys ? { command: sys, env: {}, viaElectron: false } : { command: process.execPath, env: { ELECTRON_RUN_AS_NODE: '1' }, viaElectron: true };
  return cached;
}

// A command line usable in Claude's settings.json hooks, which can't carry environment variables.
// When we fall back to the Electron executable, write a tiny wrapper script that sets the variable.
// Called for every /api/state (the setup status), so the wrapper is written only when it is missing or differs.
const wrote = new Map(); // wrapper path -> content this process wrote
function hookCommand(binDir, script, rt = nodeRuntime()) {
  if (!rt.viaElectron) return `"${rt.command}" "${script}"`;
  if (process.platform === 'win32') {
    const wrapper = path.join(binDir, 'dandori-node.cmd');
    const body = `@echo off\r\nset ELECTRON_RUN_AS_NODE=1\r\n"${rt.command}" %*\r\n`;
    if (wrote.get(wrapper) !== body || !fs.existsSync(wrapper)) { fs.writeFileSync(wrapper, body); wrote.set(wrapper, body); }
    return `"${wrapper}" "${script}"`;
  }
  return `ELECTRON_RUN_AS_NODE=1 "${rt.command}" "${script}"`;
}

module.exports = { nodeRuntime, hookCommand, inElectron };
