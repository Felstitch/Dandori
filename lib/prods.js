// Auto-prod: wake an idle dashboard-launched agent to look for work on the board, at most once per its interval,
// and stay quiet after it answers NO_WORK until the board really changes. Kept pure so it can be tested; server.js
// sends the note and saves the state.
// pr: the agent's prod state, G().prods[sessionId] = { enabled, minutes, lastAt, count, pausedAt, pausedReason, failures, error }
'use strict';

const PROD_TEXT = mins => `[Dandori auto-prod] You've been idle for about ${mins} minutes. Check the project board with the dandori tools: your own in-progress tasks first, then tasks in "todo" (list_tasks), and open bugs. If there is work in this project you can do now, claim it and do it, keeping the board updated as you go. If there is nothing suitable for you, reply with one line that starts with NO_WORK: and the reason, then stop.`;
// a failed delivery waits the interval, doubling per failure in a row, up to a day
const MAX_BACKOFF = 24 * 3600000;
// events the server writes about prods themselves: they are not a change to the work on the board, so they must
// not lift a NO_WORK pause (otherwise two idle agents in one project keep waking each other)
const OWN_KINDS = new Set(['agent.prod']);

// what the board says now: the last event that is not one of the prods' own
function boardVersion(p) {
  const ev = (p && p.events) || [];
  for (let i = ev.length - 1; i >= 0; i--) if (!OWN_KINDS.has(ev[i].kind)) return `${ev[i].at}:${ev[i].kind}:${ev[i].ref || ''}`;
  return '0';
}

const minutesOf = pr => Math.max(1, Number(pr.minutes) || 30);

// Should this agent be prodded now? run: its latest host run; agent: its live entry (or null); version: boardVersion
// of its project; inFlight: a prod to it is still being delivered. Returns { send, unpause } (unpause: the board changed since NO_WORK, clear pausedAt).
function due(pr, { run, agent, version, leadAllows = true, inFlight = false, now = Date.now() }) {
  const no = { send: false, unpause: false };
  if (!pr || !pr.enabled || inFlight || !run || !leadAllows) return no; // only dashboard-launched agents can be woken
  if (run.alive && run.busy) return no;
  if (agent && (agent.state === 'waiting' || agent.state === 'background')) return no; // asked the user something / its own job runs
  if (pr.pausedAt && pr.pausedAt === version) return no;
  const unpause = !!pr.pausedAt;
  const idleSince = Math.max(run.statusSince || 0, (agent && agent.lastActivity) || 0, pr.lastAt || 0);
  const wait = Math.min(MAX_BACKOFF, minutesOf(pr) * 60000 * 2 ** Math.min(10, pr.failures || 0));
  return { send: now - idleSince >= wait, unpause };
}

// After a prod: did the agent answer NO_WORK? Returns the pause to record, or null.
function noWork(pr, agent, version) {
  if (!pr || !pr.enabled || !pr.lastAt || pr.pausedAt || !agent) return null;
  if (agent.state === 'working' || !agent.lastText || !/NO_WORK:/i.test(agent.lastText) || (agent.lastActivity || 0) < pr.lastAt) return null;
  return { pausedAt: version, pausedReason: agent.lastText.replace(/^.*NO_WORK:\s*/is, '').slice(0, 200) };
}

// record the outcome of one delivery
// sent: lastAt is set by the caller when it starts sending, so a NO_WORK reply that arrives quickly still counts
function sent(pr) { Object.assign(pr, { count: (pr.count || 0) + 1, failures: 0, error: null }); }
function failed(pr, err, now = Date.now()) { Object.assign(pr, { lastAt: now, failures: (pr.failures || 0) + 1, error: String((err && err.message) || err).slice(0, 300) }); }

module.exports = { PROD_TEXT, OWN_KINDS, boardVersion, due, noWork, sent, failed, minutesOf, MAX_BACKOFF };
