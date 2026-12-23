// How a Dandori run ended, as a short label for the dashboard and the attention feed (D49).
// Agent host v14 records it (who asked for a stop, a usage limit, the exit code). For older hosts and runs from before
// that, it is worked out from what is known: the dashboard's own stop record, the host-restart note, a "Stopping…" line
// in the run's log, a usage-limit error, then the exit code. On Windows a forced stop ends the process with exit 1, so
// a stop someone asked for must never read as a failure.
const USAGE = /usage limit|rate limit|limit reached|out of (extra )?usage|credit balance|quota/i;
const BY = { user: 'by the user', lead: 'by the lead', owner: 'by the owner', 'kill switch': 'by the kill switch', 'host restart': 'by a host restart', dandori: 'by Dandori', 'cpu limit': 'by the CPU limit' };

function endOf(r, asked) {
  if (!r || r.alive) return null;
  if (r.end && r.end.kind) return r.end;
  const a = typeof asked === 'number' ? { at: asked } : asked || null;
  const last = r.lastLog || {};
  if (a && a.at && (!r.endedAt || Math.abs(r.endedAt - a.at) < 60000)) return { kind: 'stopped', by: a.by || null };
  if (/agent host restarted/i.test(last.text || '')) return { kind: 'stopped', by: 'host restart' };
  if (r.stopLogged) return { kind: 'stopped', by: null };
  if (last.kind === 'error' && USAGE.test(last.text || '')) return { kind: 'usage' };
  if (r.exitCode === 0) return { kind: 'finished' };
  if (r.exitCode != null) return { kind: 'failed', code: r.exitCode };
  return { kind: 'unknown' };
}
// -> { kind, label, detail, failed } or null while the run is alive
function describe(r, asked) {
  const e = endOf(r, asked); if (!e) return null;
  const by = e.by ? BY[e.by] || `by ${e.by}` : '';
  const out = e.kind === 'stopped' ? { label: by ? `Stopped ${by}` : 'Stopped', detail: e.reason ? `Stopped ${by || 'on request'} (${e.reason})` : `Stopped ${by || 'on request'}` }
    : e.kind === 'usage' ? { label: 'Usage limit', detail: 'Its account hit a usage limit' }
    : e.kind === 'finished' ? { label: 'Finished', detail: 'Its process ended normally' }
    : e.kind === 'failed' ? { label: `Failed (exit ${e.code})`, detail: `Its process ended with exit code ${e.code} and nobody asked it to stop` }
    : { label: 'Disconnected', detail: 'Its process ended without an exit code' };
  return { kind: e.kind, by: e.by || null, ...out, failed: e.kind === 'failed' };
}
module.exports = { endOf, describe, USAGE };
