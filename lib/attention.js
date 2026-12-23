// The attention feed: turns the state of agents, boards, git and budgets into items a person can act on.
// Pure functions (server.js passes the data in), so the counting rules can be tested.
//
// Words used here and in the interface:
//   notice   one underlying record (one conflicting branch pair, one tested task, one permission request)
//   item     what is listed: a single notice, or a group of notices of one kind in one project
//   decision an item only the user can clear: an approval or answer an agent waits for, or a validation
// Acknowledging marks notices as seen: they stop counting towards the badge but stay listed, because the
// problem is still there. Dismissing hides them. Both work on notices, so a new conflict in a group that was
// acknowledged or dismissed shows up again.
const CATEGORIES = {
  decision: 'Approval or answer', agent: 'Agent needs help', validation: 'Awaiting validation', conflict: 'Integration and conflicts',
  context: 'Context and handover', budget: 'Usage and providers', defect: 'Critical defects', info: 'Information',
};
const ORDER = ['decision', 'agent', 'budget', 'conflict', 'defect', 'context', 'validation', 'info']; // at the same severity, what holds up work now comes first
const RANK = { high: 0, med: 1, low: 2 };
const plural = (n, one, many) => `${n} ${n === 1 ? one : many || one + 's'}`;

// notices: [{ key, group?, level, cat, text, reason?, project?, session?, task?, ref, at?, id?, title? }]
function build(ctx) {
  const { live, projects, isAssistant = () => false, runs = [], labels = {}, budgetRows = [], usage = null, setup = null, now = Date.now() } = ctx;
  const out = []; const add = n => out.push(n);
  const HOUR = 3600000, DAY = 86400000;

  for (const a of live) {
    const perms = a.permRequests || [];
    if (isAssistant(a.sessionId)) { for (const p of perms) add({ key: 'perm:' + p.requestId, level: 'high', cat: 'decision', text: `The Assistant is asking permission: ${p.tool} ${p.description}`.trim(), reason: 'It cannot continue until you answer.', at: p.at, ref: { view: 'assistant' } }); continue; }
    const who = { project: a.projectId || null, session: a.sessionId };
    for (const p of perms) {
      const ask = p.toolName === 'AskUserQuestion';
      add({ ...who, key: 'perm:' + p.requestId, level: 'high', cat: 'decision', text: ask ? `${a.name} asks: ${(p.input?.questions || [])[0]?.question || 'a question'}` : `${a.name} is asking permission: ${p.tool} ${p.description}`.trim(),
        reason: ask ? 'The agent asked a question and is waiting.' : 'The agent is paused until you allow or deny this.', at: p.at || a.statusSince,
        ref: { session: a.sessionId, action: ask ? 'chat' : 'perm', run: a.runId, req: p.requestId, always: (p.suggestions || []).length > 0, mode: a.permissionMode } });
    }
    if (!perms.length && a.state === 'waiting') add({ ...who, key: 'needs:' + a.sessionId + ':' + (a.lastActivity || 0), level: 'high', cat: 'decision', text: `${a.name} is waiting on your answer.`, reason: 'Its last message ended with a question for you.', at: a.statusSince || a.lastActivity, ref: { session: a.sessionId, action: 'chat' } });
    if (a.state === 'asleep') continue;
    if (a.health.suggestFresh) add({ ...who, key: 'fresh:' + a.sessionId + ':' + a.compactions, level: 'med', cat: 'context', text: `${a.name} is getting heavy. Consider a fresh session with a handoff brief.`, reason: a.health.tips.map(t => t.text.replace(/\.$/, '')).join('; ') + '.', ref: { session: a.sessionId, action: 'handoff' } });
    for (const t of a.health.tips) if (/Stuck|going in circles/.test(t.text)) { const since = /^Stuck/.test(t.text) && a.lastTool && Date.parse(a.lastTool.at) || 0; add({ ...who, key: 'stuck:' + a.sessionId + ':' + (since || t.text.replace(/\d+/g, '#')) /* the text counts up, so it cannot be the key */, level: 'high', cat: 'agent', text: `${a.name}: ${t.text}`, reason: since ? 'Its current step has not finished.' : 'Repeated steps without progress.', at: since || undefined, ref: { session: a.sessionId, action: 'chat' } }); }
  }
  // Dandori agents whose process ended on an error in the last day, with nobody asking it to stop (lib/end-reason.js);
  // a session that is running again is not a failure
  const liveIds = new Set(live.map(a => a.sessionId));
  for (const r of runs) if (!r.alive && r.sessionId && !liveIds.has(r.sessionId) && r.ended && r.ended.failed && r.endedAt && now - r.endedAt < DAY)
    add({ key: `failed:${r.id}:${r.endedAt}`, level: 'med', cat: 'agent', project: r.projectId || null, session: r.sessionId, text: `${labels[r.sessionId] || r.name} failed (exit ${r.exitCode}).`, reason: (r.lastLog && r.lastLog.text || `Exit code ${r.exitCode}`).slice(0, 200), at: r.endedAt, ref: { session: r.sessionId, action: 'chat' } });

  for (const { meta, board: p, metrics: m, snap, tests = {} } of projects) {
    const pid = meta.id; const git = { project: pid, tab: 'git' };
    if (snap && !snap.error) {
      for (const c of snap.conflicts) {
        const base = c.a === snap.base; const files = `${c.files.slice(0, 3).join(', ')}${c.files.length > 3 ? ` +${c.files.length - 3}` : ''}`;
        // the key is the one earlier versions stored for dismissed conflicts, so those stay dismissed
        add({ key: `conflict:${pid}:${c.a}:${c.b}:${c.files.join(',')}`, group: `conflict:${pid}:${base ? 'base' : 'pairs'}`, level: base ? 'high' : 'med', cat: 'conflict', project: pid, title: `${c.b} and ${c.a}`, text: `${meta.name}: ${c.b} conflicts with ${c.a} in ${files}.`,
          reason: base ? `${c.b} cannot merge into ${c.a} without resolving ${plural(c.files.length, 'file')}.` : 'These two branches cannot both merge without a conflict. Neither may be due to merge yet.', ref: git, branch: c.b, other: c.a, files: c.files });
      }
      const failed = (snap.checks && snap.checks.failed) || [];
      if (failed.length) add({ key: `unchecked:${pid}:${failed.map(f => f.a + '>' + f.b).join(',')}`, level: 'med', cat: 'conflict', project: pid, text: `${meta.name}: the merge check could not run for ${plural(failed.length, 'branch pair')}.`, reason: `Whether they conflict is unknown: ${failed.slice(0, 3).map(f => f.b + ' with ' + f.a).join(', ')}${failed.length > 3 ? ` +${failed.length - 3}` : ''}.`, ref: git });
      if (snap.overlaps.length) add({ key: `overlap:${pid}:${snap.overlaps.map(o => o.file).join(',')}`, level: 'med', cat: 'conflict', project: pid, text: `${meta.name}: ${snap.overlaps.length} file${snap.overlaps.length > 1 ? 's are' : ' is'} being changed in more than one worktree.`, reason: 'Not a conflict yet. The same files may collide when these branches merge.', ref: git });
      for (const w of snap.worktrees) { const t = tests[w.path]; if (t && !t.running && t.code !== 0) add({ key: `tests:${pid}:${w.path}:${t.ended || t.at}`, level: 'med', cat: 'conflict', project: pid, text: `${meta.name}: tests failed on ${w.branch || w.path}.`, reason: 'Last run started from Dandori.', at: t.ended, ref: git }); }
    }
    for (const s of p.systems) {
      const blk = m.systems[s.id].blockedBy; const active = p.tasks.some(t => t.systemId === s.id && t.stage === 'in_progress');
      if (blk.length && active) add({ key: `blocked:${pid}:${s.id}:${blk.join(',')}`, level: 'med', cat: 'agent', project: pid, text: `${meta.name}: ${s.name} has work in progress but is blocked.`, reason: `Depends on unfinished ${blk.map(b => p.systems.find(x => x.id === b)?.name || b).join(', ')}.`, ref: { project: pid, tab: 'systems' } });
    }
    for (const t of p.tasks) {
      const task = { project: pid, task: t.id, title: t.title }; const since = stageSince(t);
      if (t.stage === 'in_progress' && t.assignee && !liveIds.has(t.assignee) && now - t.updated > HOUR)
        add({ ...task, key: `stale:${pid}:${t.id}:${t.assignee}`, group: `stale:${pid}`, level: 'low', cat: 'agent', text: `${meta.name}: ${t.id} "${t.title}" is in progress but its agent is no longer running.`, reason: 'Dispatch an agent to continue it, or move it back.', at: t.updated, ref: { project: pid, tab: 'tasks', item: t.id } });
      if (t.stage === 'implemented' && now - t.updated > 3 * DAY)
        add({ ...task, key: `untested:${pid}:${t.id}`, group: `untested:${pid}`, level: 'low', cat: 'info', text: `${meta.name}: ${t.id} "${t.title}" was implemented ${Math.floor((now - t.updated) / DAY)} days ago and isn't tested yet.`, reason: 'No one has reported testing it.', at: since, ref: { project: pid, tab: 'tasks', item: t.id } });
      if (t.stage === 'tested') add({ ...task, key: `validate:${pid}:${t.id}:${t.updated}`, group: `validate:${pid}`, level: 'low', cat: 'validation', text: `${meta.name}: ${t.id} "${t.title}" is tested and awaiting your validation.`, reason: 'Only you can validate it.', at: since, ref: { validation: pid, item: t.id } });
    }
    for (const i of p.issues) if (i.status === 'open' && i.kind === 'bug' && i.severity === 'critical') add({ key: `crit:${pid}:${i.id}`, group: `crit:${pid}`, level: 'high', cat: 'defect', project: pid, issue: i.id, title: i.title, text: `${meta.name}: critical bug ${i.id}: ${i.title}`, reason: `Reported by ${i.createdBy || 'unknown'}, still open.`, at: i.created, ref: { project: pid, tab: 'issues', item: i.id } });
  }
  for (const r of budgetRows) add({ key: 'budget:' + r.rowId + ':' + (r.liftAt || 0), level: 'high', cat: 'budget', text: r.text, reason: 'Launches and messages on this account are refused until it lifts or you bypass it.', ref: { view: 'settings' } });
  for (const l of (usage && usage.limits) || []) if (l.level === 'critical' || l.level === 'warning')
    add({ key: `usage:${l.key}:${l.resetsAt || 0}:${l.level}`, level: 'med', cat: 'budget', text: `Claude usage: ${l.label} at ${Math.round(l.percent)}%.`, reason: 'Agents on this account stop when a limit reaches 100%.', ref: { view: 'settings' } });
  if (setup && setup.claude && (setup.claude.auth.ok === false || !setup.claude.bin)) add({ key: 'setup:claude:' + (setup.claude.bin ? 'auth' : 'bin'), level: 'med', cat: 'budget', text: setup.claude.bin ? 'The Claude CLI is not signed in.' : 'Claude Code was not found on this computer.', reason: 'New agents on this account will fail to start.', ref: { view: 'setup' } });
  const loose = live.filter(a => !a.projectId && !isAssistant(a.sessionId));
  if (loose.length) add({ key: 'unassigned:' + loose.map(a => a.sessionId).join(','), level: 'low', cat: 'info', text: `${loose.length} running session${loose.length > 1 ? 's aren\'t' : ' isn\'t'} in any project yet.`, reason: loose.map(a => a.name).join(', ') + '.', ref: { view: 'agents' } });
  return out;
}

// When the task last entered the stage it is in now.
function stageSince(t) {
  const h = t.history || []; let at = null;
  for (let i = h.length - 1; i >= 0 && h[i].stage === t.stage; i--) at = h[i].at;
  return at || t.updated || t.created || null;
}

const GROUP_TEXT = {
  'conflict:base': (n, name, ns) => [`${name}: ${plural(new Set(ns.map(x => x.branch)).size, 'branch', 'branches')} cannot merge cleanly into ${ns[0].other}.`, `${plural(n, 'conflict')}, ${plural(new Set(ns.flatMap(x => x.files)).size, 'different file')}.`],
  'conflict:pairs': (n, name, ns) => [`${name}: ${plural(n, 'pair')} of branches conflict with each other.`, `${plural(new Set(ns.flatMap(x => [x.branch, x.other])).size, 'branch', 'branches')} and ${plural(new Set(ns.flatMap(x => x.files)).size, 'different file')} involved. They matter when both branches of a pair are due to merge.`],
  crit: (n, name, ns) => [`${name}: ${plural(n, 'critical bug')} open.`, ns.slice(0, 3).map(x => `${x.issue} ${x.title}`).join('; ') + (n > 3 ? ` and ${n - 3} more.` : '.')],
  stale: (n, name) => [`${name}: ${plural(n, 'task')} in progress without a running agent.`, 'Dispatch an agent to continue them, or move them back.'],
  untested: (n, name) => [`${name}: ${plural(n, 'task')} implemented more than 3 days ago and not tested.`, 'No one has reported testing them.'],
  validate: (n, name) => [`${name}: ${plural(n, 'tested task')} awaiting your validation.`, 'Each one is reviewed and accepted separately.'],
};
// Collapses notices with the same `group` into one item. A group of one stays a plain notice.
// seen: key -> first time noticed (for age, where the notice has no time of its own).
function group(notices, { names = {}, acked = {}, dismissed = {}, seen = {} } = {}) {
  const items = []; const hidden = []; const by = new Map();
  const timed = n => ({ ...n, at: n.at || seen[n.key] || null, atKind: n.at ? 'since' : 'noticed', acked: !!acked[n.key] });
  for (const raw of notices) {
    const n = timed(raw);
    if (dismissed[n.key]) { hidden.push({ ...n, dismissed: true, count: 1 }); continue; }
    if (!n.group) { items.push({ ...n, count: 1 }); continue; }
    if (!by.has(n.group)) by.set(n.group, []); by.get(n.group).push(n);
  }
  for (const [g, ns] of by) {
    if (ns.length === 1) { items.push({ ...ns[0], count: 1 }); continue; }
    const [kind, pid, sub] = g.split(':'); const [text, reason] = GROUP_TEXT[sub ? kind + ':' + sub : kind](ns.length, names[pid] || pid, ns);
    const f = ns[0]; const newest = Math.max(...ns.map(n => seen[n.key] || 0));
    // the key changes only when a new notice joins, so notifications fire for news and not for every change in size
    items.push({ key: `${g}@${newest}`, level: f.level, cat: f.cat, project: f.project, text, reason, at: Math.min(...ns.map(n => n.at || Infinity)), atKind: f.atKind, acked: ns.every(n => n.acked),
      ref: f.ref.validation ? { validation: f.ref.validation } : { project: f.ref.project, tab: f.ref.tab }, count: ns.length, unacked: ns.filter(n => !n.acked).length, members: ns });
  }
  for (const i of items) if (i.at === Infinity) i.at = null;
  items.sort((a, b) => (a.acked - b.acked) || RANK[a.level] - RANK[b.level] || ORDER.indexOf(a.cat) - ORDER.indexOf(b.cat) || (a.at || 0) - (b.at || 0));
  return { items, hidden };
}

// Every number the interface shows about attention, each with one meaning.
function counts(items, hidden = []) {
  const open = items.filter(i => !i.acked); const sum = (l, f) => l.reduce((a, i) => a + f(i), 0);
  const cat = Object.fromEntries(Object.keys(CATEGORIES).map(c => [c, { items: open.filter(i => i.cat === c).length, notices: sum(items.filter(i => i.cat === c), i => i.count) }]));
  return { items: open.length, urgent: open.filter(i => i.level === 'high').length, notices: sum(items, i => i.count), acked: items.length - open.length, dismissed: hidden.length,
    answers: sum(items.filter(i => i.cat === 'decision'), i => i.count), validations: sum(items.filter(i => i.cat === 'validation'), i => i.count), categories: cat };
}
module.exports = { build, group, counts, stageSince, CATEGORIES };
