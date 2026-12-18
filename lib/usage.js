// Claude plan usage (5-hour session window and weekly limits), as shown by Claude Code's /usage.
// Reads the login Claude Code saved in ~/.claude/.credentials.json and asks Anthropic's usage
// endpoint. The token is only ever sent to api.anthropic.com. We never refresh the token ourselves
// (that would rotate it out from under the CLI); if it has expired, the next Claude Code run renews it.
// Note: the endpoint is the one Claude Code itself uses and isn't a documented public API.
const fs = require('fs');
const path = require('path');
const os = require('os');

const CRED_FILE = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), '.credentials.json');
let cache = { at: 0, data: null, inflight: null };

function readLogin() {
  try { return JSON.parse(fs.readFileSync(CRED_FILE, 'utf8')).claudeAiOauth || null; } catch { return null; }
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

async function fetchUsage() {
  const login = readLogin();
  if (!login || !login.accessToken) return { at: Date.now(), error: 'Not logged in to Claude Code on this machine.', limits: [] };
  if (login.expiresAt && login.expiresAt < Date.now()) return { at: Date.now(), error: 'Claude Code login has expired. It renews the next time an agent runs.', limits: [] };
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 15000);
  try {
    const r = await fetch('https://api.anthropic.com/api/oauth/usage', { signal: ctl.signal,
      headers: { Authorization: 'Bearer ' + login.accessToken, 'anthropic-beta': 'oauth-2025-04-20', 'Content-Type': 'application/json' } });
    if (r.status === 401) return { at: Date.now(), error: 'Claude Code login was rejected. Run claude once to refresh it.', limits: [] };
    if (!r.ok) return { at: Date.now(), error: `Usage service replied ${r.status}.`, limits: [] };
    return shape(await r.json(), login);
  } catch (e) { return { at: Date.now(), error: 'Could not reach the usage service.', limits: [] }; }
  finally { clearTimeout(t); }
}

// Cached; refreshes in the background when older than maxAgeMs. Returns the last result (or null) immediately.
function get(maxAgeMs) {
  const stale = Date.now() - cache.at > maxAgeMs;
  if (stale && !cache.inflight) {
    cache.inflight = fetchUsage().then(d => {
      // keep the last good numbers through a transient error, marked as such
      cache.data = d.error && cache.data && !cache.data.error ? { ...cache.data, stale: d.error } : d;
      cache.at = Date.now();
    }).finally(() => { cache.inflight = null; });
  }
  return cache.data;
}
async function refreshNow() { cache.at = 0; get(0); await cache.inflight; return cache.data; }

module.exports = { get, refreshNow };
