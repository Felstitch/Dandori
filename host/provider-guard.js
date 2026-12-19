// Shared by the dashboard (lib/providers.js) and the agent host, which runs a copy of this file
// from ~/.dandori/bin. Standalone on purpose: no requires.
//
// 1. The Grok / xAI refusal. Dandori refuses to add or run any Grok or xAI provider, model or
//    endpoint. This is a deliberate product decision, not a missing feature: keep it hard-coded.
// 2. Building an agent's process environment from its account (non-secret values plus secrets
//    that are only ever held in memory).
'use strict';

const REFUSAL = 'Dandori does not support Grok or xAI models.';

// Whole-word matches, so ordinary words that merely contain the letters pass:
//   refused: grok, Grok-4, grok4, grok_code, x-ai/grok-code, xai, xAI, x.ai, api.x.ai, x_ai
//   allowed: groks, grokking, agrok, maxai, galaxai, xaiden, "box ai"
const GROK = /(?<![a-z0-9])grok(?![a-z])/i;
const XAI = /(?<![a-z0-9])x[-_.\s]?ai(?![a-z0-9])/i;

function normalise(v) {
  let s = String(v);
  try { s = decodeURIComponent(s); } catch {}
  // fold full-width letters and the like, and drop invisible characters that could split a word
  return s.normalize('NFKC').replace(/[\u00AD\u200B-\u200F\u2060-\u2064\uFEFF]/g, '');
}
function isForbidden(value) {
  if (value === undefined || value === null || value === '') return false;
  const s = normalise(value);
  if (GROK.test(s) || XAI.test(s)) return true;
  // hosts: anything under x.ai, grok.com and the like
  try { const h = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(s) ? s : 'https://' + s).hostname.toLowerCase(); if (h === 'x.ai' || h.endsWith('.x.ai') || /(^|\.)grok\./.test(h)) return true; } catch {}
  return false;
}

// Environment variables whose values name a model, provider or endpoint (others, such as folder
// paths, are not checked, so a folder called "grok-notes" is not a reason to refuse).
const CHECKED_ENV = /(MODEL|BASE_URL|ENDPOINT|PROVIDER|API_URL|HOST)$/;

// fields: { provider, label, model, baseUrl, env } — any may be missing. Throws on a match.
function assertAllowed(fields) {
  const f = fields || {};
  const check = (name, v) => { if (isForbidden(v)) { const e = new Error(REFUSAL); e.code = 'PROVIDER_REFUSED'; e.field = name; e.status = 400; throw e; } };
  for (const k of ['provider', 'label', 'model', 'baseUrl']) check(k, f[k]);
  for (const [k, v] of Object.entries(f.env || {})) if (CHECKED_ENV.test(k)) check('env.' + k, v);
  return true;
}

// ---------- process environment for an agent ----------
const ENV_KEY = /^[A-Z][A-Z0-9_]*$/;
// Keep only well-formed entries: string values set a variable, null removes it.
function cleanEnv(env) {
  const out = {};
  for (const [k, v] of Object.entries(env || {})) {
    if (!ENV_KEY.test(k) || k === 'DEVBOARD_AGENT') continue;
    if (v === null || typeof v === 'string') out[k] = v === null ? null : v.slice(0, 4000);
  }
  return out;
}
// Windows treats variable names case-insensitively; remove every casing of a name.
function unset(env, name) { for (const k of Object.keys(env)) if (k === name || (process.platform === 'win32' && k.toUpperCase() === name)) delete env[k]; }
function buildSpawnEnv(base, runEnv, secretEnv, agentId) {
  const env = { ...base };
  delete env.ELECTRON_RUN_AS_NODE; // don't leak Node mode into agents' tools
  for (const [k, v] of Object.entries({ ...cleanEnv(runEnv), ...cleanEnv(secretEnv) })) { unset(env, k); if (v !== null) env[k] = v; }
  env.DEVBOARD_AGENT = agentId;
  return env;
}
// Replace any secret value that shows up in text (stderr, error messages) before it is stored.
function redact(text, secretEnv) {
  let s = String(text);
  for (const v of Object.values(secretEnv || {})) if (typeof v === 'string' && v.length >= 8) s = s.split(v).join('[redacted]');
  return s;
}

module.exports = { REFUSAL, isForbidden, assertAllowed, cleanEnv, buildSpawnEnv, redact };
