// Resume after a usage limit: the decision for one agent, kept pure so it can be tested.
// st:   { on, since, limitedAt, resumedAt }   (the agent's setting, G().refill[sessionId])
// run:  the agent's latest host run, or null  ({ accountId, alive, busy, lastLog: { kind, text, at } })
// rows: usage rows from usage.accountRows()   ([{ accountId, limits: [{ percent, resetsAt }] }])
// Returns { limitedAt, resume }: the new limitedAt, and whether to send the carry-on note now.
'use strict';

const LIMIT_RE = /usage limit|limit reached|hit your (usage )?limit|rate limit|out of (credits|usage)|quota (exceeded|exhausted)|exceeded your/i;
// with no usage figures to watch, wait this long after the limit error before trying again
const BLIND_WAIT = 15 * 60000;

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
  return { limitedAt, resume: true };
}

module.exports = { decide, LIMIT_RE, BLIND_WAIT };
