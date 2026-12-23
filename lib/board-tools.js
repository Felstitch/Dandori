// The board tools agents call through the dandori MCP server (overview, list_tasks, get_item, claim_task, update_task,
// create_task, report_issue, resolve_issue, add_system, add_directive, claim_files, release_files, log), and the task
// brief an agent is started with. server.js decides who is calling and which project; this does the board work.
'use strict';
const store = require('./store');
const G = () => store.global;

// The Markdown brief for one task: the task, its system and how far along it is, what it depends on, its directive,
// open issues in the area, notes so far, and how to work.
function taskBrief(projectId, taskId) {
  const p = store.getProject(projectId); if (!p) throw new Error('No such project');
  const t = p.tasks.find(x => x.id === taskId); if (!t) throw new Error('No such task');
  const s = p.systems.find(x => x.id === t.systemId);
  const d = s && p.directives.find(x => x.id === s.directiveId);
  const master = d && d.parentId ? p.directives.find(x => x.id === d.parentId) : null;
  const deps = s ? (s.dependsOn || []).map(id => p.systems.find(x => x.id === id)).filter(Boolean) : [];
  const m = store.metrics(p);
  const issues = p.issues.filter(i => i.status === 'open' && (i.taskId === t.id || (s && i.systemId === s.id)));
  const L = [`# Task ${t.id}: ${t.title}`, '', t.description || '(no description)', ''];
  if (s) L.push(`## System: ${s.name} (${s.id})`, s.description || '', `Completion ${Math.round(m.systems[s.id].completion * 100)}%.`, '');
  if (deps.length) L.push('## Depends on', ...deps.map(x => `- ${x.name} (${x.id}) — ${Math.round(m.systems[x.id].completion * 100)}% complete${m.systems[x.id].completion < 0.6 ? ' ⚠ not finished; build against its intended interface' : ''}`), '');
  if (master) L.push(`## Master directive: ${master.title}`, '');
  if (d) L.push(`## Directive: ${d.title}`, (d.body || '').slice(0, 2500), '');
  if (issues.length) L.push('## Open bugs/debt in this area', ...issues.map(i => `- ${i.id} [${i.kind}/${i.severity}] ${i.title}`), '');
  if (t.notes) L.push('## Notes so far', t.notes, '');
  L.push('## How to work', `- Commit with "${t.id}: ..." in the message.`, '- Use the dandori tools: update_task as you reach implemented / tested; report_issue for anything broken you notice; claim_files before editing shared files.', '- When done, summarise what changed, how it was tested, and anything left for the user to validate.');
  return L.join('\n');
}

// tool: a board tool name; args: its arguments; pid: the caller's project; me: the caller's session id; by: the name
// recorded on the board. ctx: { isLive(sessionId) (an agent with that session is running), gitSnap(pid) (latest git
// snapshot or undefined) }. Returns the tool's result, { error } for a refused call, or undefined for an unknown tool.
function boardTool(tool, args, { pid, me, by }, ctx) {
  const p = store.getProject(pid); const meta = G().projects.find(x => x.id === pid);
  switch (tool) {
    case 'overview': {
      const m = store.metrics(p);
      const snap = ctx.gitSnap(pid);
      return {
        project: meta.name, root: meta.root, completion: Math.round(m.completion * 100) + '%', remainingHours: Math.round(m.remaining), tasks: m.counts,
        directives: p.directives.map(d => ({ id: d.id, title: d.title, parent: d.parentId, status: d.status })),
        systems: p.systems.map(s => ({ id: s.id, name: s.name, completion: Math.round(m.systems[s.id].completion * 100) + '%', dependsOn: s.dependsOn, blockedBy: m.systems[s.id].blockedBy })),
        openIssues: p.issues.filter(i => i.status === 'open').map(i => `${i.id} [${i.kind}/${i.severity}] ${i.title}`),
        mergeConflicts: snap && !snap.error ? snap.conflicts : 'unknown',
        fileClaims: G().fileClaims[pid] || {},
      };
    }
    case 'list_tasks': return p.tasks.filter(t => (!args.stage || t.stage === args.stage) && (!args.systemId || t.systemId === args.systemId) && (!args.mine || t.assignee === me))
      .map(t => ({ id: t.id, title: t.title, stage: t.stage, system: t.systemId, assignee: t.assignee, estimate: t.estimate }));
    case 'get_item': { const f = store.findItem(p, args.id); if (!f) return { error: 'No such item' }; return f.kind === 'task' ? taskBrief(pid, args.id) + '\n\n' + JSON.stringify(f.item, null, 1) : f.item; }
    case 'claim_task': {
      const t = p.tasks.find(x => x.id === args.id); if (!t) return { error: 'No such task' };
      if (t.assignee && t.assignee !== me && ctx.isLive(t.assignee)) return { error: `${t.id} is already assigned to a running agent (${t.assignee}). Pick another task.` };
      G().sessionNotes[me] = { ...(G().sessionNotes[me] || {}), taskId: t.id }; store.saveGlobal();
      return store.updateItem(pid, t.id, { assignee: me, stage: t.stage === 'todo' ? 'in_progress' : t.stage }, by);
    }
    case 'update_task': {
      if (args.stage === 'validated') return { error: 'Only the user can mark a task validated.' };
      return store.updateItem(pid, args.id, { stage: args.stage, appendNote: args.note, addCommits: args.commits, estimate: args.estimate }, by);
    }
    case 'create_task': return store.createItem(pid, 'task', { title: args.title, description: args.description, systemId: args.systemId, estimate: args.estimate ?? 2 }, by);
    case 'report_issue': return store.createItem(pid, 'issue', { kind: args.kind, severity: args.severity || 'medium', title: args.title, body: args.body, systemId: args.systemId, files: args.files || [] }, by);
    case 'resolve_issue': return store.updateItem(pid, args.id, { status: args.status || 'fixed', appendNote: args.note }, by);
    case 'add_system': return store.createItem(pid, 'system', { name: args.name, description: args.description, directiveId: args.directiveId, dependsOn: args.dependsOn || [] }, by);
    case 'add_directive': return store.createItem(pid, 'directive', { title: args.title, body: args.body, parentId: args.parentId || null }, by);
    case 'claim_files': {
      const claims = (G().fileClaims[pid] ||= {}); const taken = [];
      for (const f of args.files || []) {
        const key = f.replace(/\\/g, '/'); const c = claims[key];
        if (c && c.by !== me && ctx.isLive(c.by)) taken.push(`${key} (claimed by ${c.name}: ${c.note || 'no note'})`);
        else claims[key] = { by: me, name: by, at: Date.now(), note: args.note || '' };
      }
      store.saveGlobal();
      return taken.length ? { claimed: (args.files || []).length - taken.length, alreadyClaimed: taken } : 'All files claimed.';
    }
    case 'release_files': {
      const claims = G().fileClaims[pid] || {};
      for (const [k, c] of Object.entries(claims)) if (c.by === me && (!args.files || args.files.map(f => f.replace(/\\/g, '/')).includes(k))) delete claims[k];
      store.saveGlobal(); return 'Released.';
    }
    case 'log': { const text = String(args.text == null ? '' : args.text).trim(); if (!text) return { error: 'Give the log line some text.' }; store.logEvent(p, 'agent.log', text, by); store.saveProject(p); return 'Logged.'; }
  }
}

module.exports = { taskBrief, boardTool };
