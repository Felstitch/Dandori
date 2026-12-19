// Usage per account: plan limits (5-hour and weekly) or, for pay-per-use providers, money spent.
// Where a provider does not tell us, values are null ("unknown"); nothing is estimated.
// Sources are listed in docs/plans/providers.md (Findings).
//
// Claude: reads the login Claude Code saved in <config folder>/.credentials.json and asks
// Anthropic's usage endpoint (the one Claude Code's /usage uses; not a documented public API).
// The token is only ever sent to api.anthropic.com. We never refresh it ourselves (that would
// rotate it out from under the CLI); if it has expired, the next Claude Code run renews it.
const fs = require('fs');
const path = require('path');
const { execFile, spawn } = require('child_process');
const store = require('./store');
const providers = require('./providers');
const accounts = require('./accounts');

const FETCH_TIMEOUT = 15000;
async function fetchJson(url, headers) {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), FETCH_TIMEOUT);
  try { const r = await fetch(url, { signal: ctl.signal, headers }); return { status: r.status, ok: r.ok, json: r.ok ? await r.json() : null }; }
  finally { clearTimeout(t); }
}

// ---------- cache: one entry per key, refreshed in the background ----------
const caches = new Map();
function entry(key) { let c = caches.get(key); if (!c) caches.set(key, c = { at: 0, data: null, inflight: null }); return c; }
function kick(key, maxAgeMs, fetcher) {
  const c = entry(key);
  if (Date.now() - c.at > maxAgeMs && !c.inflight) {
    c.inflight = fetcher().catch(() => ({ at: Date.now(), error: 'Could not read usage.' })).then(d => {
      // keep the last good numbers through a transient error, marked as such
      c.data = d.error && c.data && !c.data.error ? { ...c.data, stale: d.error } : d;
      c.at = Date.now();
    }).finally(() => { c.inflight = null; });
  }
  return c;
}
async function fresh(key, maxAgeMs, fetcher) { const c = kick(key, maxAgeMs, fetcher); if (c.inflight && (!c.data || maxAgeMs === 0)) await c.inflight; return c.data; }

// ---------- Claude (per config folder) ----------
function readLogin(dir) {
  try { return JSON.parse(fs.readFileSync(path.join(dir, '.credentials.json'), 'utf8')).claudeAiOauth || null; } catch { return null; }
}
const LABELS = { session: '5-hour', weekly_all: 'Week' };
function shape(j, login) {
  const meter = j.meter || { warning: 75, critical: 90 };
  let limits = [];
  if (Array.isArray(j.limits) && j.limits.length) {
    limits = j.limits.map(l => ({
      key: l.kind + (l.scope_key ? ':' + l.scope_key : ''), group: l.group,
      label: LABELS[l.kind] || `Week · ${l.scope?.model?.display_name || l.scope_key || 'scoped'}`,
      percent: l.percent_precise ?? l.percent ?? 0, resetsAt: l.resets_at ? Date.parse(l.resets_at) : null, active: !!l.is_active,
    }));
  } else {
    if (j.five_hour) limits.push({ key: 'session', group: 'session', label: '5-hour', percent: j.five_hour.utilization_precise ?? j.five_hour.utilization ?? 0, resetsAt: Date.parse(j.five_hour.resets_at) || null });
    if (j.seven_day) limits.push({ key: 'weekly_all', group: 'weekly', label: 'Week', percent: j.seven_day.utilization_precise ?? j.seven_day.utilization ?? 0, resetsAt: Date.parse(j.seven_day.resets_at) || null });
  }
  for (const l of limits) l.level = l.percent >= meter.critical ? 'critical' : l.percent >= meter.warning ? 'warning' : 'normal';
  return { at: Date.now(), plan: login.subscriptionType || null, meter: { warning: meter.warning, critical: meter.critical }, limits };
}
async function fetchClaude(dir) {
  const login = readLogin(dir);
  if (!login || !login.accessToken) return { at: Date.now(), error: process.platform === 'darwin' ? 'Plan usage cannot be read on macOS yet (the login is in the Keychain).' : 'Not logged in to Claude Code with this folder.', limits: [] };
  if (login.expiresAt && login.expiresAt < Date.now()) return { at: Date.now(), error: 'Claude Code login has expired. It renews the next time an agent runs.', limits: [] };
  try {
    const r = await fetchJson('https://api.anthropic.com/api/oauth/usage', { Authorization: 'Bearer ' + login.accessToken, 'anthropic-beta': 'oauth-2025-04-20', 'Content-Type': 'application/json' });
    if (r.status === 401) return { at: Date.now(), error: 'Claude Code login was rejected. Run claude once to refresh it.', limits: [] };
    if (!r.ok) return { at: Date.now(), error: `Usage service replied ${r.status}.`, limits: [] };
    return shape(r.json, login);
  } catch { return { at: Date.now(), error: 'Could not reach the usage service.', limits: [] }; }
}
const claudeKey = dir => 'claude:' + path.resolve(dir).toLowerCase();

// This computer's own Claude login, in the shape the dashboard has always used.
const defaultDir = () => providers.defaultClaudeDir();
function get(maxAgeMs) { return kick(claudeKey(defaultDir()), maxAgeMs, () => fetchClaude(defaultDir())).data; }
async function refreshNow() { return fresh(claudeKey(defaultDir()), 0, () => fetchClaude(defaultDir())); }

// ---------- Codex ----------
// First choice: ask Codex itself (account/rateLimits/read on a short-lived codex app-server with the
// account's CODEX_HOME). Reading limits uses no quota. If the CLI is missing or does not answer,
// fall back to the last snapshot in Codex's session logs.
const codexWindowKey = mins => mins === 300 ? '5h' : mins === 10080 ? 'week' : null;
function codexRpcLimits(bin, home, timeoutMs = 20000) {
  return new Promise(resolve => {
    const env = { ...process.env, CODEX_HOME: home }; delete env.CODEX_API_KEY; delete env.OPENAI_API_KEY; delete env.ELECTRON_RUN_AS_NODE;
    let p; try { p = spawn(bin, ['app-server'], { env, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] }); } catch { return resolve(null); }
    let buf = '', done = false;
    const finish = v => { if (done) return; done = true; clearTimeout(t); try { p.kill(); } catch {} resolve(v); };
    const t = setTimeout(() => finish(null), timeoutMs);
    p.on('error', () => finish(null)); p.on('exit', () => finish(null)); p.stdin.on('error', () => {});
    p.stdout.on('data', d => {
      buf += d; const ls = buf.split('\n'); buf = ls.pop();
      for (const l of ls) { let m; try { m = JSON.parse(l); } catch { continue; }
        if (m.id === 0 && !m.method) { p.stdin.write(JSON.stringify({ method: 'initialized' }) + '\n'); p.stdin.write(JSON.stringify({ method: 'account/rateLimits/read', id: 1, params: null }) + '\n'); }
        else if (m.id === 1 && !m.method) finish(m); }
    });
    p.stdin.write(JSON.stringify({ method: 'initialize', id: 0, params: { clientInfo: { name: 'dandori', title: 'Dandori', version: '1' }, capabilities: { experimentalApi: false, requestAttestation: false } } }) + '\n');
  });
}
function shapeCodexRpc(result) {
  const snap = (result && (result.rateLimitsByLimitId && result.rateLimitsByLimitId.codex)) || (result && result.rateLimits) || {};
  const limits = [];
  for (const w of [snap.primary, snap.secondary]) {
    if (!w || typeof w.usedPercent !== 'number') continue;
    const key = codexWindowKey(w.windowDurationMins); if (!key) continue;
    limits.push({ key, percent: w.usedPercent, resetsAt: w.resetsAt ? w.resetsAt * 1000 : null });
  }
  return { at: Date.now(), plan: snap.planType || null, limits };
}
async function fetchCodex(home) {
  const f = await providers.findCodex();
  if (f.bin && fs.existsSync(home)) {
    const m = await codexRpcLimits(f.bin, home);
    if (m && m.result) return shapeCodexRpc(m.result);
    if (m && m.error && /auth/i.test(m.error.message || '')) return { at: Date.now(), error: 'Not logged in to Codex with this folder. Run codex login with CODEX_HOME set to it.', limits: [] };
  }
  return fetchCodexLogs(home);
}

// Codex writes token_count events with rate_limits into CODEX_HOME/sessions/YYYY/MM/DD/rollout-*.jsonl.
// The format is not documented; anything unexpected reads as unknown.
function newestRollout(home) {
  const root = path.join(home, 'sessions');
  const desc = d => { try { return fs.readdirSync(d).sort().reverse(); } catch { return []; } };
  let seen = 0;
  for (const y of desc(root)) for (const m of desc(path.join(root, y))) for (const d of desc(path.join(root, y, m))) {
    const dir = path.join(root, y, m, d);
    const files = desc(dir).filter(f => f.endsWith('.jsonl')).map(f => { try { return { f: path.join(dir, f), t: fs.statSync(path.join(dir, f)).mtimeMs }; } catch { return null; } }).filter(Boolean);
    if (files.length) return files.sort((a, b) => b.t - a.t).slice(0, 5).map(x => x.f);
    if (++seen > 60) return [];
  }
  return [];
}
function lastRateLimits(file) {
  const st = fs.statSync(file); const len = Math.min(st.size, 512 * 1024);
  const fd = fs.openSync(file, 'r'); const buf = Buffer.alloc(len);
  try { fs.readSync(fd, buf, 0, len, st.size - len); } finally { fs.closeSync(fd); }
  const lines = buf.toString('utf8').split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].includes('"rate_limits"')) continue;
    try { const j = JSON.parse(lines[i]); const rl = j.payload && j.payload.rate_limits; if (rl) return { rl, at: Date.parse(j.timestamp) || st.mtimeMs }; } catch {}
  }
  return null;
}
async function fetchCodexLogs(home) {
  if (!fs.existsSync(home)) return { at: Date.now(), error: 'Codex has not been used with this folder.', limits: [] };
  let found = null;
  for (const f of newestRollout(home)) { try { found = lastRateLimits(f); } catch {} if (found) break; }
  if (!found) return { at: Date.now(), error: 'No Codex usage recorded yet.', limits: [] };
  const limits = [];
  for (const w of [found.rl.primary, found.rl.secondary]) {
    if (!w || typeof w.used_percent !== 'number') continue;
    const key = codexWindowKey(w.window_minutes); if (!key) continue;
    const resetsAt = w.resets_at ? w.resets_at * 1000 : null;
    // the snapshot is from Codex's last turn; once its window has reset, nothing has been used since
    limits.push(resetsAt && resetsAt < Date.now() ? { key, percent: 0, resetsAt: null } : { key, percent: w.used_percent, resetsAt });
  }
  return { at: Date.now(), asOf: found.at, plan: found.rl.plan_type || null, limits };
}

// ---------- Antigravity (agy usage --json, when the CLI is installed) ----------
// The JSON field names are not documented, so this reads what it recognises and leaves the rest unknown.
function runAgyUsage(bin) {
  return new Promise(resolve => execFile(bin, ['usage', '--json'], { windowsHide: true, timeout: 20000, maxBuffer: 4 << 20 }, (err, stdout) => resolve(err ? null : String(stdout))));
}
// agy 1.6: command.data.groups[] = { name: "Gemini Models", buckets: [{ id, window: "weekly"|"5h",
// remaining_fraction, reset_time? }] }. One entry per group, so the meter shows one row each.
const agyGroupLabel = n => String(n || 'Models').replace(/\s+models$/i, '').replace(/\s+and\s+/i, ' & ').trim() || 'Models';
const agyGroupSlug = n => agyGroupLabel(n).toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'models';
function parseAgyGroups(text) {
  let j; try { j = JSON.parse(text); } catch { return null; }
  const groups = j && j.command && j.command.data && j.command.data.groups;
  if (!Array.isArray(groups)) return null;
  return groups.map(g => ({ id: agyGroupSlug(g.name), label: agyGroupLabel(g.name),
    limits: (g.buckets || []).map(b => {
      const key = b.window === '5h' ? '5h' : b.window === 'weekly' ? 'week' : null;
      if (!key || typeof b.remaining_fraction !== 'number') return null;
      return { key, percent: Math.max(0, Math.min(100, (1 - b.remaining_fraction) * 100)), resetsAt: b.reset_time ? Date.parse(b.reset_time) || null : null };
    }).filter(Boolean) }));
}
function parseAgy(text) {
  let j; try { j = JSON.parse(text); } catch { return null; }
  const rows = [];
  (function walk(o) { if (Array.isArray(o)) o.forEach(walk); else if (o && typeof o === 'object') { rows.push(o); Object.values(o).forEach(walk); } })(j);
  const pick = (o, re) => { for (const [k, v] of Object.entries(o)) if (re.test(k) && v != null && v !== '') return v; return undefined; };
  const best = {};
  for (const o of rows) {
    const name = String(pick(o, /^(window|limit|limit_?name|period|kind|type|name|label)$/i) || '');
    const key = /(^|[^0-9])5.?h(our)?s?\b|five.?hours?/i.test(name) ? '5h' : /week|seven.?days?|(^|[^0-9])7.?d(ays?)?\b/i.test(name) ? 'week' : null; if (!key) continue;
    let used = pick(o, /^(used_?percent(age)?|percent_?used|usage_?percent)$/i);
    const leftPct = pick(o, /^(remaining_?percent(age)?|percent_?remaining|left_?percent)$/i);
    const leftFrac = pick(o, /^remaining_?fraction$/i);
    if (typeof used !== 'number' && typeof leftPct === 'number') used = 100 - leftPct;
    if (typeof used !== 'number' && typeof leftFrac === 'number') used = 100 - leftFrac * 100;
    if (typeof used !== 'number') continue;
    const r = pick(o, /^(resets?_?at|reset_?time|resets?)$/i);
    const resetsAt = typeof r === 'number' ? (r < 1e12 ? r * 1000 : r) : r ? Date.parse(r) || null : null;
    const group = String(pick(o, /^(group|model_?group|models?)$/i) || '') || null;
    if (!best[key] || used > best[key].percent) best[key] = { key, percent: used, resetsAt, group }; // the tightest group decides
  }
  return Object.values(best);
}
async function fetchAgy() {
  const bin = providers.findAgy();
  if (!bin) return { at: Date.now(), error: 'The Antigravity CLI (agy) is not installed.', limits: [] };
  const out = await runAgyUsage(bin);
  if (out == null) return { at: Date.now(), error: 'agy usage did not answer. Sign in with agy login.', limits: [] };
  const groups = parseAgyGroups(out);
  if (groups && groups.length) return { at: Date.now(), groups, limits: [] };
  const limits = parseAgy(out); // older or unexpected output: one merged row
  if (!limits || !limits.length) return { at: Date.now(), error: 'Could not read agy usage output.', limits: [] };
  return { at: Date.now(), limits };
}

// ---------- OpenRouter (spend) ----------
// /api/v1/key gives the key's total spend and the current UTC day, week (Monday start) and month.
// There is no rolling 5-hour figure, so we sample the total and take the difference.
const SAMPLES_FILE = path.join(store.DATA_DIR, 'usage-samples.json');
let samples = null;
function loadSamples() { if (!samples) { try { samples = JSON.parse(fs.readFileSync(SAMPLES_FILE, 'utf8')); } catch { samples = {}; } } return samples; }
function addSample(id, total) {
  const s = loadSamples(); const list = s[id] = (s[id] || []).filter(x => x[0] > Date.now() - 8 * 86400000);
  const last = list[list.length - 1];
  if (!last || Date.now() - last[0] > 60000 || last[1] !== total) list.push([Date.now(), total]);
  try { fs.writeFileSync(SAMPLES_FILE, JSON.stringify(s)); } catch {}
  return list;
}
const H5 = 5 * 3600000;
function spendSince(list, total, now = Date.now()) {
  if (!list.length) return { last5h: null };
  // the newest sample at or before five hours ago, or the oldest one we have (a shorter window)
  let base = null; for (const x of list) if (x[0] <= now - H5) base = x;
  if (!base) base = list[0];
  const last5h = Math.max(0, Math.round((total - base[1]) * 1e6) / 1e6);
  return base[0] > now - H5 ? { last5h, since5h: base[0] } : { last5h };
}
async function fetchOpenRouter(id) {
  let key; try { key = await accounts.keyFor(id); } catch (e) { return { at: Date.now(), error: e.message }; }
  if (!key) return { at: Date.now(), error: 'No OpenRouter key saved for this account.' };
  try {
    const r = await fetchJson(providers.OPENROUTER_API + '/key', { Authorization: 'Bearer ' + key });
    if (r.status === 401 || r.status === 403) return { at: Date.now(), error: 'OpenRouter rejected the key.' };
    if (!r.ok) return { at: Date.now(), error: `OpenRouter replied ${r.status}.` };
    const d = (r.json && r.json.data) || {};
    const num = v => typeof v === 'number' && isFinite(v) ? v : null;
    const total = num(d.usage);
    const s = total == null ? { last5h: null } : spendSince(addSample(id, total), total);
    return { at: Date.now(), spend: { ...s, week: num(d.usage_weekly), weekBasis: 'utc-week', today: num(d.usage_daily), total, currency: 'USD',
      limit: num(d.limit), limitRemaining: num(d.limit_remaining) } };
  } catch { return { at: Date.now(), error: 'Could not reach OpenRouter.' }; }
}

// ---------- all accounts, one row each ----------
const ensureBoth = limits => ['5h', 'week'].map(k => limits.find(l => l.key === k) || { key: k, percent: null, resetsAt: null });
function rowFor(a, d) {
  const base = { accountId: a.id, provider: a.provider, label: a.label };
  if (a.usage === 'spend') {
    const spend = (d && d.spend) || { last5h: null, week: null, total: null, currency: 'USD' };
    return { ...base, kind: 'spend', spend, ...(d && d.error ? { error: d.error } : {}), ...(d && d.stale ? { stale: d.stale } : {}), at: d ? d.at : null };
  }
  let limits = [];
  if (d && Array.isArray(d.limits)) limits = a.provider === 'claude'
    ? d.limits.filter(l => l.key === 'session' || l.key === 'weekly_all').map(l => ({ key: l.key === 'session' ? '5h' : 'week', percent: l.percent, resetsAt: l.resetsAt }))
    : d.limits.map(l => ({ key: l.key, percent: l.percent, resetsAt: l.resetsAt, ...(l.group ? { group: l.group } : {}) }));
  return { ...base, kind: 'limits', limits: ensureBoth(limits).map(l => ({ ...l, percent: l.percent == null ? null : Math.round(l.percent * 10) / 10 })),
    ...(d && d.error ? { error: d.error } : {}), ...(d && d.stale ? { stale: d.stale } : {}), ...(d && d.asOf ? { asOf: d.asOf } : {}), at: d ? d.at : null };
}
function fetcherFor(a) {
  if (a.provider === 'claude') return [claudeKey(a.folder), () => fetchClaude(a.folder)];
  if (a.provider === 'codex') return ['codex:' + path.resolve(a.folder).toLowerCase(), () => fetchCodex(a.folder)];
  if (a.provider === 'antigravity') return ['agy', fetchAgy];
  if (a.provider === 'openrouter') return ['openrouter:' + a.id, () => fetchOpenRouter(a.id)];
  return [null, null];
}
// maxAgeMs: reuse numbers younger than this. Waits for accounts with nothing cached yet.
async function accountRows(maxAgeMs) {
  const list = accounts.list();
  const data = await Promise.all(list.map(a => { const [key, fn] = fetcherFor(a); return key ? fresh(key, maxAgeMs, fn) : null; }));
  return expandRows(list, data);
}
// Antigravity: one row per limit group ("<label> · Gemini", "<label> · Claude & GPT"), each with its own id
function expandRows(list, data) {
  return list.flatMap((a, i) => a.provider === 'antigravity' && data[i] && Array.isArray(data[i].groups) && data[i].groups.length
    ? data[i].groups.map(g => ({ ...rowFor({ ...a, id: `${a.id}:${g.id}`, label: `${a.label} · ${g.label}` }, { ...data[i], limits: g.limits }), group: g.label }))
    : [rowFor(a, data[i])]);
}
// Keep OpenRouter samples coming even when nobody is looking, so "last 5 hours" has history.
function startSampling(everyMs) {
  const t = setInterval(() => { for (const a of accounts.list()) if (a.provider === 'openrouter' && a.hasKey) kick('openrouter:' + a.id, everyMs - 1000, () => fetchOpenRouter(a.id)); }, everyMs);
  t.unref(); return t;
}

module.exports = { get, refreshNow, accountRows, startSampling, _test: { expandRows, spendSince, parseAgy, parseAgyGroups, fetchCodex, fetchCodexLogs, shapeCodexRpc, rowFor } };
