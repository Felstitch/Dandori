// Usage budget: pace each account's weekly allowance, deterministically (no model involved).
//
// Pace: an account may have used, by the end of day d of its weekly window (d = 1..7),
//   allowed(d) = min(100, d * daily + buffer)   percent of its weekly limit.
// Defaults: daily = 100 / 7 (14.29%), buffer = 5 (lets a busy first day run a little ahead without
// borrowing the last day). Unused allowance carries forward because the line is cumulative.
// An account is over pace when its weekly use is above allowed(today); it lifts when a later day's
// allowance covers what is already used. Accounts without a weekly limit (OpenRouter) or without a
// reset time are never paused: their pace is unknown.
//
// The same module keeps the usage history (samples of every limit) that the History charts use.
'use strict';

const DAY = 86400000, WEEK = 7 * DAY;
const DEFAULTS = { enabled: true, daily: 100 / 7, buffer: 5, interrupt: false, bypass: {} };

function settings(s) {
  const o = { ...DEFAULTS, ...(s || {}) };
  o.daily = clamp(Number(o.daily) || DEFAULTS.daily, 1, 100);
  o.buffer = clamp(Number(o.buffer) || 0, 0, 50);
  o.bypass = o.bypass && typeof o.bypass === 'object' ? o.bypass : {};
  return o;
}
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

// one weekly limit: { percent, resetsAt } → where it stands against the pace line
function pace(limit, now, cfg) {
  if (!limit || limit.percent == null || !limit.resetsAt) return { known: false };
  const start = limit.resetsAt - WEEK;
  if (now < start || now > limit.resetsAt) return { known: false };
  const day = Math.min(7, Math.floor((now - start) / DAY) + 1);
  const allowedOn = d => Math.min(100, d * cfg.daily + cfg.buffer);
  const allowed = allowedOn(day);
  const over = limit.percent > allowed + 1e-9;
  let liftAt = null;
  if (over) { for (let d = day + 1; d <= 7; d++) if (allowedOn(d) >= limit.percent) { liftAt = start + (d - 1) * DAY; break; } if (!liftAt) liftAt = limit.resetsAt; }
  return { known: true, day, allowed: round(allowed), used: round(limit.percent), over, liftAt, windowStart: start, resetsAt: limit.resetsAt, nextDayAt: start + day * DAY };
}
const round = x => Math.round(x * 10) / 10;

// every account row from usage.accountRows() → its budget state; rows of one account (per-group rows
// like "<id>:gemini") are judged separately, and the account is paused if any of its limits is over.
function evaluate(rows, cfg, now = Date.now()) {
  cfg = settings(cfg);
  const byAccount = {};
  for (const r of rows || []) {
    if (r.kind !== 'limits') continue;
    const week = (r.limits || []).find(l => l.key === 'week');
    const p = pace(week, now, cfg);
    const id = String(r.accountId).split(':')[0];
    const a = byAccount[id] ||= { accountId: id, rows: [], over: false, bypassed: false, liftAt: null };
    a.rows.push({ rowId: r.accountId, label: r.label, ...p });
    if (p.known && p.over) { a.over = true; a.liftAt = a.liftAt ? Math.max(a.liftAt, p.liftAt) : p.liftAt; }
  }
  for (const a of Object.values(byAccount)) {
    const until = cfg.bypass[a.accountId];
    a.bypassed = !!(until && until > now);
    // each limit group pauses on its own (Antigravity: Gemini vs Claude & GPT); the account is "paused" only as
    // a summary when every group with a known pace is paused
    for (const r of a.rows) r.paused = cfg.enabled && r.known && r.over && !a.bypassed;
    const known = a.rows.filter(r => r.known);
    a.paused = cfg.enabled && !a.bypassed && known.length > 0 && known.every(r => r.paused);
    a.partly = !a.paused && a.rows.some(r => r.paused);
  }
  return byAccount;
}

// Which limit group a model draws from. Accounts with one weekly limit have one row; Antigravity has a row per
// group: Claude and GPT models use "claude-and-gpt", everything else (its own Gemini models, and the default
// when no model is chosen) uses "gemini".
function rowFor(a, model) {
  if (!a || a.rows.length < 2) return a && a.rows[0] || null;
  const m = String(model || '').toLowerCase();
  const wantThird = /claude|opus|sonnet|haiku|fable|gpt/.test(m);
  return a.rows.find(r => /claude|gpt/.test(String(r.rowId).split(':')[1] || '') === wantThird) || a.rows[0];
}
// Is a launch or message on this account (and model) paused? Returns the reason or null.
function pausedFor(e, accountId, model) {
  const a = e[accountId]; if (!a) return null;
  if (a.rows.length < 2) return a.paused ? refusal(a) : null;
  const r = rowFor(a, model); return r && r.paused ? refusal({ ...a, rows: [r], liftAt: r.liftAt }) : null;
}

// A clear sentence for the refusal (shown to the user, a lead or in a log).
function refusal(a) {
  const r = a.rows.filter(x => x.known && x.over).sort((x, y) => (y.used - y.allowed) - (x.used - x.allowed))[0];
  const when = a.liftAt ? new Date(a.liftAt).toLocaleString(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit' }) : 'the weekly reset';
  return `Usage budget: ${r ? r.label : a.accountId} has used ${r ? r.used : '?'}% of its week on day ${r ? r.day : '?'} of 7 (the pace allows ${r ? r.allowed : '?'}%). Paused until ${when}. Bypass it in Settings > Usage and budgets.`;
}

// ---------- usage history ----------
// samples: [{ at, row, label, key, percent, resetsAt }] (one per limit per sampling, only when it changed)
function sampleRows(rows, last, now = Date.now()) {
  const out = [];
  for (const r of rows || []) {
    if (r.kind !== 'limits') continue;
    for (const l of r.limits || []) {
      if (l.percent == null) continue;
      const k = r.accountId + '|' + l.key; const prev = last[k];
      // record a change, a new window, or at least every 30 minutes
      if (prev && prev.percent === l.percent && prev.resetsAt === l.resetsAt && now - prev.at < 30 * 60000) continue;
      const s = { at: now, row: r.accountId, label: r.label, key: l.key, percent: l.percent, resetsAt: l.resetsAt || null };
      last[k] = s; out.push(s);
    }
  }
  return out;
}

// per row: usage added each local day (sum of increases of the weekly figure; a drop is a new window) and
// the weekly figure at the end of each window. days: [{ day: 'YYYY-MM-DD', used }], weeks: [{ start, end, peak }]
function history(samples, { days = 30, now = Date.now(), tzOffsetMin = new Date().getTimezoneOffset() } = {}) {
  const from = now - days * DAY; const byRow = {};
  const dayKey = t => new Date(t - tzOffsetMin * 60000).toISOString().slice(0, 10);
  const sorted = (samples || []).filter(s => s.key === 'week').sort((a, b) => a.at - b.at);
  for (const s of sorted) {
    const r = byRow[s.row] ||= { row: s.row, label: s.label, days: {}, weeks: {}, prev: null };
    r.label = s.label || r.label;
    const wk = s.resetsAt || 'unknown';
    const w = r.weeks[wk] ||= { start: s.resetsAt ? s.resetsAt - WEEK : s.at, end: s.resetsAt, peak: 0 };
    w.peak = Math.max(w.peak, s.percent);
    if (r.prev && s.at >= from) {
      const sameWindow = r.prev.resetsAt === s.resetsAt;
      const inc = sameWindow ? Math.max(0, s.percent - r.prev.percent) : s.percent; // a new window starts from 0
      if (inc > 0) { const k = dayKey(s.at); r.days[k] = round((r.days[k] || 0) + inc); }
    }
    r.prev = s;
  }
  return Object.values(byRow).map(r => ({ row: r.row, label: r.label,
    days: Object.entries(r.days).map(([day, used]) => ({ day, used })).sort((a, b) => a.day < b.day ? -1 : 1),
    weeks: Object.values(r.weeks).map(w => ({ ...w, peak: round(w.peak) })).sort((a, b) => a.start - b.start) }));
}

module.exports = { DEFAULTS, settings, pace, evaluate, refusal, rowFor, pausedFor, sampleRows, history, DAY, WEEK };
