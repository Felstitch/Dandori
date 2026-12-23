/* Relative times, and when their text next changes. Loaded before app.js; also required by test/time.test.js. */
// Relative times ("12s", "4m", "resets in 2h 5m") are the only reason a page has to be drawn again while its data
// stays the same. The helpers that write them note in CLOCK.next when their text will next change, so the
// once-a-second tick redraws only when something on screen would read differently (see render and the tick).
const CLOCK = { next: Infinity };
const clockAt = t => { if (t < CLOCK.next) CLOCK.next = t; };
function ago(ms) {
  if (!ms) return ''; const t0 = typeof ms === 'string' ? Date.parse(ms) : ms, now = Date.now(); const s = Math.max(0, Math.round((now - t0) / 1000));
  // s is rounded, so it reaches n once now - t0 >= (n - 0.5) s
  const until = n => clockAt(t0 + (n - 0.5) * 1000);
  if (s < 5) { until(5); return 'now'; } if (s < 60) { clockAt(now); return s + 's'; }
  if (s < 86400) until((Math.floor(s / 60) + 1) * 60); else until((Math.floor(s / 86400) + 1) * 86400);
  if (s < 3600) return Math.floor(s / 60) + 'm';
  if (s < 86400) return Math.floor(s / 3600) + 'h ' + Math.floor(s % 3600 / 60) + 'm'; return Math.floor(s / 86400) + 'd';
}
const resetIn = t => {
  if (!t) return ''; const s = Math.max(0, (t - Date.now()) / 1000);
  // the text next changes when s falls below the next lower step (see CLOCK)
  if (s < 3600) { const m = Math.round(s / 60); if (m > 1) clockAt(t - (m - 0.5) * 60000); return `resets in ${Math.max(1, m)}m`; }
  if (s < 86400) { clockAt(t - Math.floor(s / 60) * 60000 + 1); return `resets in ${Math.floor(s / 3600)}h ${Math.floor(s % 3600 / 60)}m`; }
  clockAt(t - 86400000 + 1);
  return 'resets ' + new Date(t).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' });
};
if (typeof module !== 'undefined') module.exports = { CLOCK, clockAt, ago, resetIn };
