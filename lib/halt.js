// The kill switch: "Stop everything" stops every agent, kills every process they started, and holds Dandori in a
// stopped state until the user presses Resume. While held, nothing restarts agents on its own: no auto-prod, no
// resume-after-limit, no host restart resume, and leads and the Claude connector cannot start or message agents.
// The user can still launch or message agents by hand. Resume clears the hold and can tell the stopped agents what
// happened so they pick up where they were cut off.
// State lives in G().halt = { at, runs: [run ids stopped], sessions: [session ids of other agents stopped] }.

// Tools that would set agents going again; refused while held.
const BLOCKED_TOOLS = new Set(['start_agent', 'message_agent', 'assign_task', 'message_lead']);
const HELD = 'Everything is stopped by the kill switch. Only the user can resume agents (Resume on the dashboard).';

const held = G => !!(G().halt);
function blocked(G, tool) { return held(G) && BLOCKED_TOOLS.has(tool) ? HELD : null; }
function view(G) { const h = G().halt; return h ? { at: h.at, runs: (h.runs || []).length, sessions: (h.sessions || []).length } : null; }

function resumeNote(at) {
  const t = new Date(at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  return `[Dandori] At ${t} the user pressed the kill switch: every agent was stopped and everything agents had running (tests, builds, background jobs, game runs) was killed. ` +
    'You are resumed now. Check where you were cut off: your last commands, what they were for, and the state of the working tree. ' +
    'Then carry on carefully. Restart a long job only if it is still needed, keep it in the foreground or tracked, and do not start loops that keep launching processes.';
}

module.exports = { BLOCKED_TOOLS, HELD, held, blocked, view, resumeNote };
