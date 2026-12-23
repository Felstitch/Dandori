// Output measured against effort, from records Dandori already keeps (D25 HIS-02). Every figure carries its sample
// (n), how it was obtained and what it leaves out; a figure without a sound record is null with the reason, never a guess.
const DAY = 86400000;
const RANK = { todo: 0, in_progress: 1, implemented: 2, tested: 3, validated: 4 };
const median = a => { if (!a.length) return null; const s = a.slice().sort((x, y) => x - y); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const ratio = (a, b) => b > 0 ? a / b : null;

// When a task that is validated now was last moved to Validated.
function validatedAt(t) { if (t.stage !== 'validated') return null; const h = (t.history || []).filter(e => e.stage === 'validated'); return h.length ? h[h.length - 1].at : null; }
// Moves back to an earlier stage after the task had reached Implemented.
function reworkMoves(t) { const out = []; let prev = null; for (const e of t.history || []) { if (prev && RANK[e.stage] < RANK[prev.stage] && RANK[prev.stage] >= RANK.implemented) out.push({ from: prev.stage, to: e.stage, at: e.at }); prev = e; } return out; }
// Tested -> Validated, for each validation that directly followed Tested.
function validationWaits(t, from, to) { const out = []; let prev = null; for (const e of t.history || []) { if (e.stage === 'validated' && prev && prev.stage === 'tested' && e.at >= from && e.at < to) out.push(e.at - prev.at); prev = e; } return out; }
function testSeconds(ev) { const m = ev.kind === 'tests' && /\((\d+)s\)\s*$/.exec(ev.text || ''); return m ? Number(m[1]) : null; }

// projects: [{ id, name, board, git: { branches, conflicted } | null, lead: { lead: sid, team: [sid] } | null }]
// sessions: history rows { sessionId, projectId, days: { 'YYYY-MM-DD': { turns, tools } }, cost, lastAt }
// dayStart(key) -> ms of that local day; allowance: [{ row, label, used }] percentage points used in the period, per limit
function compute({ projects, sessions, from, to, dayStart, allowance = null, allProjects = true, now = Date.now() }) {
  const pids = new Set(projects.map(p => p.id));
  const mine = sessions.filter(s => s.projectId && pids.has(s.projectId));
  const toolsIn = (list, a, b) => { let n = 0; for (const s of list) for (const [k, v] of Object.entries(s.days || {})) { const t = dayStart(k); if (t >= a && t < b) n += v.tools || 0; } return n; };
  const tasks = projects.flatMap(p => p.board.tasks.map(t => ({ ...t, pid: p.id })));
  const valid = tasks.map(t => ({ t, at: validatedAt(t) })).filter(x => x.at != null);
  const validIn = (a, b) => valid.filter(x => x.at >= a && x.at < b).length;
  const nValid = validIn(from, to), tools = toolsIn(mine, from, to);
  const out = [];
  const add = (id, label, value, unit, basis, detail, extra = {}) => out.push({ id, label, value, unit, basis, detail, ...extra });

  add('per1kTools', 'Validated tasks per 1,000 tool calls', tools ? nValid / tools * 1000 : null, 'tasks', 'measured',
    tools ? `${nValid} validated, ${tools.toLocaleString('en')} tool calls in project sessions` : 'No tool calls recorded in this period.');

  const used = (allowance || []).filter(r => r.used > 0);
  add('perAllowance', 'Validated tasks per 1% of weekly allowance', allProjects && used.length === 1 ? nValid / used[0].used : null, 'tasks', 'measured',
    !allProjects ? 'Usage is recorded per account, not per project. Choose all projects to see it.'
      : !used.length ? 'No allowance use recorded in this period.'
      : used.length > 1 ? 'Several limits were used, and a percentage of one is not comparable with another.'
      : `${nValid} validated, ${Math.round(used[0].used * 10) / 10} points used on ${used[0].label}, including work outside projects`);

  const active = mine.filter(s => Object.keys(s.days || {}).some(k => { const t = dayStart(k); return t >= from && t < to; }));
  const priced = active.filter(s => s.cost != null); const cost = priced.reduce((a, s) => a + s.cost, 0);
  add('costPerTask', 'Estimated cost per validated task', priced.length ? ratio(cost, nValid) : null, 'usd', 'estimate',
    !priced.length ? 'No session in this period has a cost record.' : !nValid ? 'No task was validated in this period.'
      : 'API-equivalent cost of whole sessions, not money paid.', { coverage: [priced.length, active.length] });

  const runs = projects.flatMap(p => p.board.events || []).filter(e => e.at >= from && e.at < to).map(testSeconds).filter(x => x != null);
  add('testShare', 'Testing time as a share of development time', null, 'ratio', 'unknown',
    `Development time is not recorded.${runs.length ? ` Tests started from Dandori took ${Math.round(runs.reduce((a, x) => a + x, 0) / 60)} min over ${runs.length} run${runs.length === 1 ? '' : 's'}; tests agents run themselves are not included.` : ''}`);

  const eligible = tasks.filter(t => (t.history || []).some(e => RANK[e.stage] >= RANK.implemented && e.at >= from && e.at < to));
  const back = eligible.filter(t => reworkMoves(t).some(m => m.at >= from && m.at < to));
  add('rework', 'Rework rate', ratio(back.length, eligible.length), 'ratio', 'measured',
    eligible.length ? `${back.length} of ${eligible.length} tasks that reached Implemented or later were moved back.` : 'No task reached Implemented in this period.');

  add('idle', 'Average agent idle time', null, 'ms', 'unknown', 'Dandori shows an agent\'s current state but keeps no history of it.');

  const waits = tasks.flatMap(t => validationWaits(t, from, to));
  const pending = tasks.filter(t => t.stage === 'tested').map(t => { const h = (t.history || []).filter(e => e.stage === 'tested'); return h.length ? now - h[h.length - 1].at : null; }).filter(x => x != null);
  add('validationDelay', 'Wait for your validation', median(waits), 'ms', 'measured',
    waits.length ? `Median of ${waits.length} validation${waits.length === 1 ? '' : 's'}.` : 'Nothing went from Tested to Validated in this period.', { pending: { n: pending.length, median: median(pending) } });

  const gits = projects.map(p => p.git).filter(Boolean); const br = gits.reduce((a, g) => a + g.branches, 0), cf = gits.reduce((a, g) => a + g.conflicted, 0);
  add('conflicts', 'Branches with merge conflicts now', br ? cf / br : null, 'ratio', 'measured',
    br ? `${cf} of ${br} worktree branches. Past conflicts are not recorded, so this is a snapshot, not a rate.` : 'No worktree branches, or git has not been read yet.');

  add('resources', 'Resource use per agent', null, 'ratio', 'unknown', 'CPU is measured for all agents together, not for each one.');

  const led = projects.filter(p => p.lead && p.lead.lead); const leadIds = new Set(led.map(p => p.lead.lead)), teamIds = new Set(led.flatMap(p => p.lead.team));
  const lt = toolsIn(mine.filter(s => leadIds.has(s.sessionId)), from, to), wt = toolsIn(mine.filter(s => teamIds.has(s.sessionId)), from, to);
  add('leadOverhead', 'Lead tool calls per worker tool call', wt ? lt / wt : null, 'ratio', 'measured',
    !led.length ? 'No project here has a lead.' : wt ? `${lt.toLocaleString('en')} by leads, ${wt.toLocaleString('en')} by their recorded teams` : 'No tool calls by lead teams in this period.');

  // weekly trend, newest last: eight whole 7-day windows ending with the period
  const trend = [];
  for (let i = 7; i >= 0; i--) { const b = to - i * 7 * DAY, a = b - 7 * DAY; const v = validIn(a, b), n = toolsIn(mine, a, b); trend.push({ from: a, to: b, validated: v, tools: n, per1k: n ? v / n * 1000 : null }); }
  return { from, to, validated: nValid, metrics: out, trend };
}
module.exports = { compute, validatedAt, reworkMoves, validationWaits, testSeconds, median };
