// Resume after a usage limit: the decision for one agent, kept pure so it can be tested.
// st:   { on, since, limitedAt, resumedAt, failures, lastTryAt, error }   (the agent's setting, G().refill[sessionId])
// run:  the agent's latest host run, or null  ({ accountId, alive, busy, lastLog: { kind, text, at } })
// rows: usage rows from usage.accountRows()   ([{ accountId, limits: [{ percent, resetsAt }] }])
// Returns { limitedAt, resume }: the new limitedAt, and whether to send the carry-on note now.
'use strict';

const LIMIT_RE = /usage limit|limit reached|hit your (usage )?limit|rate limit|out of (credits|usage)|quota (exceeded|exhausted)|exceeded your/i;
// with no usage figures to watch, wait this long after the limit error before trying again
const BLIND_WAIT = 15 * 60000;
// a carry-on note that could not be delivered is tried again after 2, 4, 8, 16 minutes, then no more until the
// agent hits a limit again or the setting is switched off and on
const MAX_TRIES = 5, RETRY_BASE = 60000;

function decide(st, run, rows, now = Date.now()) {
  const acct = (run && run.accountId) || 'claude';
  const mine = (rows || []).filter(r => r.accountId === acct || String(r.accountId).startsWith(acct + ':'));
  const full = mine.some(r => (r.limits || []).some(l => l.percent != null && l.percent >= 99.5 && !(l.resetsAt && l.resetsAt < now)));
  const last = run && run.lastLog;
  const hitError = !!(last && last.kind === 'error' && LIMIT_RE.test(last.text || '') && (last.at || 0) > (st.resumedAt || st.since || 0));
  let limitedAt = st.limitedAt || null;
  if ((full || hitError) && !limitedAt) limitedAt = now;
  if (!limitedAt || full || (run && run.alive && run.busy)) return { limitedAt, resume: false };
  if (!mine.length && now - limitedAt < BLIND_WAIT) return { limitedAt, resume: false };
  const tries = st.failures || 0;
  if (tries >= MAX_TRIES || (tries && now - (st.lastTryAt || 0) < RETRY_BASE * 2 ** tries)) return { limitedAt, resume: false };
  return { limitedAt, resume: true };
}

// record the outcome of one attempt to send the carry-on note
function resumed(st, now = Date.now()) { Object.assign(st, { resumedAt: now, limitedAt: null, error: null, failures: 0, lastTryAt: now }); }
function failed(st, err, now = Date.now()) {
  const failures = (st.failures || 0) + 1;
  Object.assign(st, { failures, lastTryAt: now, error: String((err && err.message) || err).slice(0, 300) + (failures >= MAX_TRIES ? ` (gave up after ${failures} tries)` : '') });
}

module.exports = { decide, resumed, failed, LIMIT_RE, BLIND_WAIT, MAX_TRIES, RETRY_BASE };
