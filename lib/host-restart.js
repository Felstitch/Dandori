// Restart the agent host when idle: wait until no dashboard agent is mid-step or waiting on an approval (two checks
// in a row), then stop them, restart the host, and send each a fixed note so it carries on where it left off. No
// model decides anything here. Gives up after GIVE_UP; the kill switch holds it, and disarms it.
'use strict';

const NOTE = '[Dandori] The agent host was restarted to update it. Continue where you left off; if you have nothing to do, reply with one line and stop.';
const EVERY = 5000, CALM_CHECKS = 2, GIVE_UP = 2 * 3600000, STOP_WAIT = 80; // STOP_WAIT x 250 ms for runs to end

// deps: { runner (refresh, stop, restartHost, send), liveRuns(), liveAgents(), held(), labelOf(run), invalidate(), sleep? }
function create(deps) {
  const sleep = deps.sleep || (ms => new Promise(r => setTimeout(r, ms)));
  const st = { armed: false, since: null, calm: 0, waiting: [], phase: null, error: null, last: null };
  let timer = null, ticking = null;
  const stopTimer = () => { clearInterval(timer); timer = null; };
  const log = (what, e) => console.error(`Host restart: ${what}:`, e.message);

  async function pass(now = Date.now()) {
    if (!st.armed || st.phase || deps.held()) return;
    if (now - st.since > GIVE_UP) { Object.assign(st, { armed: false, error: 'Gave up after 2 hours: agents never were all idle at once.' }); stopTimer(); return; }
    await deps.runner.refresh().catch(e => log('host not read', e));
    const alive = deps.liveRuns().filter(r => r.alive);
    deps.invalidate();
    const working = new Set(deps.liveAgents().filter(a => a.state === 'working' || (a.state === 'waiting' && (a.permRequests || []).length)).map(a => a.sessionId));
    const busy = alive.filter(r => r.busy || (r.pending || []).length || working.has(r.sessionId));
    st.waiting = busy.map(deps.labelOf);
    if (busy.length) { st.calm = 0; return; }
    if (++st.calm < CALM_CHECKS) return;
    st.phase = 'restarting';
    try {
      const resume = alive.map(r => r.id);
      for (const id of resume) await deps.runner.stop(id, { by: 'host restart' }).catch(e => log(`could not stop ${id} (the restart ends it)`, e));
      for (let i = 0; i < STOP_WAIT && deps.liveRuns().some(r => r.alive); i++) { await sleep(250); await deps.runner.refresh().catch(e => log('host not read', e)); }
      const host = await deps.runner.restartHost();
      let resumed = 0;
      // the kill switch may have been pressed during the restart: then nobody is woken
      if (!deps.held()) for (const id of resume) { try { await deps.runner.send(id, NOTE); resumed++; } catch (e) { log(`note to ${id} not delivered`, e); } }
      Object.assign(st, { armed: false, phase: null, waiting: [], last: { at: Date.now(), version: host && host.version, resumed, of: resume.length, held: deps.held() || undefined } });
    } catch (e) { Object.assign(st, { armed: false, phase: null, error: e.message }); }
    stopTimer(); deps.invalidate();
  }
  // one pass at a time: the timer and arm() both start passes
  const tick = () => ticking || (ticking = pass().finally(() => { ticking = null; }));

  function arm() {
    stopTimer(); Object.assign(st, { armed: true, since: Date.now(), calm: 0, error: null, phase: null });
    timer = setInterval(() => tick().catch(e => log('check failed', e)), EVERY); timer.unref?.();
    tick().catch(e => log('check failed', e)); return view();
  }
  function disarm() { stopTimer(); Object.assign(st, { armed: false, waiting: [], calm: 0 }); return view(); }
  const view = () => ({ armed: st.armed, since: st.since, waiting: st.waiting, phase: st.phase, error: st.error, last: st.last });
  return { arm, disarm, view, tick, NOTE };
}

module.exports = { create, NOTE, CALM_CHECKS, GIVE_UP };
