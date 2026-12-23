// D25 mock data: a synthetic Dandori data folder, Claude config folder (session registry + transcripts) and git
// repositories, so the whole UI can be reviewed with realistic, large, entirely made-up content.
//   node scripts/_qa/mock/make.js <outDir>     (deletes and recreates <outDir>)
// Then run it with scripts/_qa/mock/run.js. Nothing here touches ~/.devboard, ~/.claude or the live ports.
// Everything is deterministic (seeded), so screenshots are comparable between runs.
const fs = require('fs'); const path = require('path'); const { execFileSync } = require('child_process');
const out = path.resolve(process.argv[2] || 'mock-out');
if (fs.existsSync(out)) fs.rmSync(out, { recursive: true, force: true });
const DATA = path.join(out, 'data'), CLAUDE = path.join(out, 'claude'), REPOS = path.join(out, 'repos');
for (const d of [DATA, path.join(DATA, 'projects'), CLAUDE, path.join(CLAUDE, 'projects'), path.join(CLAUDE, 'sessions'), REPOS]) fs.mkdirSync(d, { recursive: true });

let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const pick = a => a[Math.floor(rnd() * a.length)]; const int = (a, b) => a + Math.floor(rnd() * (b - a + 1));
const NOW = Date.now(); const H = 3600000, D = 24 * H;
const uuid = () => 'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'.replace(/x/g, () => Math.floor(rnd() * 16).toString(16));
const git = (cwd, ...a) => execFileSync('git', a, { cwd, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, env: { ...process.env, GIT_AUTHOR_NAME: 'Mock Dev', GIT_AUTHOR_EMAIL: 'mock@example.invalid', GIT_COMMITTER_NAME: 'Mock Dev', GIT_COMMITTER_EMAIL: 'mock@example.invalid' } }).toString();

// ---------- projects ----------
const PROJECTS = [
  { name: 'Harbor Ledger', color: '#d97757', test: 'npm test', areas: ['Ledger core', 'Import pipeline', 'Reconciliation', 'Reports', 'Auth and roles', 'Audit trail'] },
  { name: 'Skyline Atlas', color: '#6fbf8f', test: 'cargo test', areas: ['Tile cache', 'Terrain mesh', 'Route planner', 'Labels', 'Offline packs'] },
  { name: 'Quill Notes', color: '#7aa2f7', test: '', areas: ['Editor', 'Sync engine', 'Search index', 'Mobile shell'] },
  { name: 'Ember Arena', color: '#d9b74a', test: 'dotnet test', areas: ['Simulation', 'Netcode', 'Matchmaking', 'UI and HUD', 'Modding', 'Replays'] },
  { name: 'Orchid Forms', color: '#c678dd', test: 'pytest -q', areas: ['Form builder', 'Validation rules', 'Submissions', 'Exports'] },
  { name: 'Tidewater Ops', color: '#56b6c2', test: 'npm test', areas: ['Scheduler', 'Alerts', 'Dashboards', 'Integrations'] },
  { name: 'Cinder Docs', color: '#e06c75', test: '', areas: ['Renderer', 'Versioning'] },
  { name: 'Granite CLI', color: '#98c379', test: 'go test ./...', areas: ['Commands', 'Config', 'Plugins'] },
  { name: 'Lumen Studio', color: '#d97757', test: 'npm test', areas: ['Canvas', 'Layers', 'Export'] },
  { name: 'Empty Sandbox', color: '#7aa2f7', test: '', areas: [] }, // an empty project: empty states
];
const slug = s => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const VERBS = ['Add', 'Fix', 'Refactor', 'Cache', 'Validate', 'Document', 'Speed up', 'Split', 'Test', 'Wire up'];
const NOUNS = ['import parser', 'retry logic', 'settings form', 'error states', 'pagination', 'keyboard shortcuts', 'offline mode', 'export dialog', 'permissions check', 'empty state', 'search ranking', 'date handling', 'large lists', 'merge step', 'telemetry opt-out', 'conflict banner', 'progress bar', 'background sync', 'diff viewer', 'rate limiter'];
const STAGES = ['todo', 'in_progress', 'implemented', 'tested', 'validated'];
const global = { projects: [], sessionProject: {}, sessionNotes: {}, inbox: {}, runs: [], dismissed: {}, fileClaims: {},
  appSettings: { cpu: { on: true, limit: 50 } }, suggestions: false };
const agentsPlan = []; // filled below

PROJECTS.forEach((P, pi) => {
  const id = slug(P.name); const root = path.join(REPOS, id);
  // ---- git repository with worktrees (some ahead, some behind, some conflicting, one dirty) ----
  fs.mkdirSync(root, { recursive: true });
  git(root, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(root, 'README.md'), `# ${P.name}\n\nSynthetic project for the Dandori D25 mockup.\n`);
  fs.writeFileSync(path.join(root, 'app.txt'), 'line 1\nline 2\nline 3\n');
  git(root, 'add', '-A'); git(root, 'commit', '-q', '-m', 'Initial commit');
  const nWt = P.areas.length ? (pi === 0 ? 14 : pi === 3 ? 10 : int(1, 4)) : 0;
  const wts = [];
  for (let w = 1; w <= nWt; w++) {
    const br = `agent/${slug(pick(NOUNS))}-${w}`; const wt = path.join(REPOS, `${id}-wt${w}`);
    git(root, 'worktree', 'add', '-q', '-b', br, wt);
    const kind = w % 5; // 0 merged/clean, 1 ahead, 2 conflicting, 3 dirty, 4 ahead+behind
    if (kind === 1 || kind === 4) { for (let c = 0; c < int(1, 4); c++) { fs.writeFileSync(path.join(wt, `f${w}-${c}.txt`), 'x' + c); git(wt, 'add', '-A'); git(wt, 'commit', '-q', '-m', `T${int(1, 40)}: ${pick(VERBS).toLowerCase()} ${pick(NOUNS)}`); } }
    if (kind === 2) { fs.writeFileSync(path.join(wt, 'app.txt'), `line 1\nbranch ${w} change\nline 3\n`); git(wt, 'add', '-A'); git(wt, 'commit', '-q', '-m', `T${int(1, 40)}: rework app flow (${w})`); }
    if (kind === 3) fs.writeFileSync(path.join(wt, 'wip.txt'), 'uncommitted work\n');
    wts.push({ br, wt, kind });
  }
  if (nWt) { // main moves on, so some branches are behind and the kind-2 ones conflict
    fs.writeFileSync(path.join(root, 'app.txt'), 'line 1\nmain change\nline 3\n'); git(root, 'add', '-A'); git(root, 'commit', '-q', '-m', 'T2: main flow update');
    for (let c = 0; c < 3; c++) { fs.writeFileSync(path.join(root, `main${c}.txt`), String(c)); git(root, 'add', '-A'); git(root, 'commit', '-q', '-m', `T${3 + c}: ${pick(VERBS).toLowerCase()} ${pick(NOUNS)}`); }
  }

  // ---- board ----
  const p = { id, counters: { D: 0, S: 0, T: 0, B: 0 }, directives: [], systems: [], tasks: [], issues: [], events: [] };
  const ev = (at, kind, text, by, ref) => p.events.push({ at, kind, text, by, ref: ref || null });
  if (P.areas.length) {
    const master = { id: 'D1', title: `${P.name}: version 1 scope`, body: `## Goal\nShip a dependable first version of ${P.name}.\n\n## Acceptance criteria\n- Every core flow works offline and online.\n- No data loss on crash.\n- Keyboard access for every action.\n\nBackground: these are made-up requirements for the mockup.`, parentId: null, status: 'active', priority: 'high', created: NOW - 40 * D, updated: NOW - 3 * D, createdBy: 'you' };
    p.directives.push(master);
    P.areas.forEach((a, i) => p.directives.push({ id: `D${i + 2}`, title: `${i + 1}. ${a}`, body: `## ${a}\nThe ${a.toLowerCase()} must be reliable and observable.\n\n## Acceptance criteria\n- Covered by automated tests.\n- Errors are shown with a next action.`, parentId: 'D1', status: i === 4 ? 'done' : 'active', priority: 'normal', created: NOW - 39 * D, updated: NOW - int(1, 20) * D, createdBy: 'you' }));
    p.directives.push({ id: `D${P.areas.length + 2}`, title: 'Superseded: early prototype notes', body: 'Replaced by D1.', parentId: null, status: 'superseded', priority: 'low', created: NOW - 60 * D, updated: NOW - 40 * D, createdBy: 'you' });
    p.counters.D = p.directives.length;
    P.areas.forEach((a, i) => p.systems.push({ id: `S${i + 1}`, name: a, description: `${a}: responsibilities, interfaces and data it owns. A longer description that should never be clipped mid-word without a way to read the rest of it.`, directiveId: `D${i + 2}`, dependsOn: i === 0 ? [] : i === 1 ? ['S1'] : [pick(['S1', `S${i}`])], notes: '', created: NOW - 38 * D, updated: NOW - 5 * D, createdBy: 'you' }));
    p.counters.S = p.systems.length;
    const nTasks = pi === 0 ? 140 : pi === 3 ? 90 : int(15, 50);
    for (let t = 1; t <= nTasks; t++) {
      // uneven lanes on purpose (most tasks tested, waiting on the owner), like a real project late in a cycle
      const r = rnd(); const stage = r < 0.12 ? 'todo' : r < 0.18 ? 'in_progress' : r < 0.28 ? 'implemented' : r < 0.85 ? 'tested' : 'validated';
      const created = NOW - int(2, 35) * D - int(0, 23) * H; const hist = [{ stage: 'todo', at: created, by: 'you' }]; let at = created;
      for (const s of STAGES.slice(1, STAGES.indexOf(stage) + 1)) { at += int(1, 30) * H; hist.push({ stage: s, at: Math.min(at, NOW - H), by: s === 'validated' ? 'you' : `${P.name.split(' ')[0].toUpperCase().slice(0, 5)}-0${int(1, 9)}` }); }
      const title = `${pick(VERBS)} ${pick(NOUNS)}`;
      p.tasks.push({ id: `T${t}`, title, description: `Make the ${title.toLowerCase()} work end to end.\n\nDone when: tests cover it and the owner can see it in the app.`, systemId: `S${int(1, P.areas.length)}`, stage, estimate: pick([0.5, 1, 2, 2, 3, 4, 6, 8]), assignee: null, branch: stage !== 'todo' ? pick(wts.length ? wts.map(w => w.br) : [null]) : null, commits: stage === 'implemented' || stage === 'tested' || stage === 'validated' ? [Math.floor(rnd() * 0xfffffff).toString(16).padStart(7, '0')] : [], notes: stage === 'tested' ? `[${new Date(at).toISOString().slice(0, 16).replace('T', ' ')} agent] Tests: ${P.test || 'manual check'} passed (reported by the agent).` : '', created, updated: at, createdBy: 'you', history: hist });
      for (const h of hist.slice(1)) ev(h.at, 'task.stage', `T${t} ${title} → ${h.stage}`, h.by, `T${t}`);
    }
    p.counters.T = nTasks;
    const nIss = pi === 0 ? 24 : int(2, 10);
    for (let b = 1; b <= nIss; b++) {
      const kind = rnd() < 0.6 ? 'bug' : 'debt'; const sev = pick(kind === 'bug' ? ['critical', 'high', 'medium', 'medium', 'low'] : ['medium', 'low', 'low']);
      const created = NOW - int(1, 30) * D;
      p.issues.push({ id: `B${b}`, kind, severity: sev, title: `${kind === 'bug' ? 'Crash in' : 'Untidy'} ${pick(NOUNS)}`, body: kind === 'bug' ? 'Steps: open the view, press Save twice. Expected: one record. Actual: two.' : 'Duplicated helper code in two modules.', systemId: `S${int(1, P.areas.length)}`, taskId: null, status: rnd() < 0.75 ? 'open' : 'fixed', files: [`src/${slug(pick(NOUNS))}.js`], created, updated: created, createdBy: pick(['you', 'agent']) });
      ev(created, 'issue.created', `B${b} reported`, 'agent', `B${b}`);
    }
    p.counters.B = nIss;
    ev(NOW - 2 * H, 'agent.log', `T${int(1, nTasks)} merged into main; all ${P.test ? 'tests pass' : 'checks done'} (agent report)`, 'Lead', null);
    ev(NOW - 26 * H, 'agent.log', `Lead report: three tasks implemented, one blocked on a decision about export formats. Full report: the export dialog needs a choice between CSV only or CSV plus XLSX; until then T12 waits.`, 'Lead', null);
    p.events.sort((a, b) => a.at - b.at);
  }
  fs.writeFileSync(path.join(DATA, 'projects', id + '.json'), JSON.stringify(p));
  global.projects.push({ id, name: P.name, root, testCommand: P.test, color: P.color, created: NOW - 45 * D });

  // ---- agents for this project ----
  if (!P.areas.length) return;
  const nAgents = pi === 0 ? 6 : pi === 3 ? 5 : pi < 6 ? int(1, 3) : 1;
  for (let a = 0; a < nAgents; a++) {
    const wt = a === 0 ? null : wts[(a - 1) % Math.max(1, wts.length)];
    agentsPlan.push({ project: id, projectName: P.name, root, cwd: wt ? wt.wt : root, lead: a === 0 && pi < 6, idx: a, pi });
  }
});
fs.writeFileSync(path.join(DATA, 'global.json'), JSON.stringify(global));

// ---------- agents: registry entries and transcripts (pids are filled in by run.js) ----------
const STATES = ['working', 'working', 'working', 'idle', 'waiting', 'background', 'idle', 'working', 'asleep'];
const agents = agentsPlan.map((a, i) => {
  const sid = uuid(); const state = a.lead ? (i % 2 ? 'idle' : 'working') : STATES[i % STATES.length];
  const call = a.projectName.split(' ')[0].toUpperCase().slice(0, 5) + '-' + String(i + 1).padStart(2, '0');
  const name = a.lead ? `Lead · ${a.projectName}` : `${call} · ${pick(['Frontend', 'Importer', 'Tests', 'Docs', 'Perf', 'Netcode', 'UI'])}`;
  const startedAt = NOW - int(1, 30) * H; const last = state === 'asleep' ? NOW - 30 * H : state === 'idle' ? NOW - int(3, 50) * 60000 : NOW - int(5, 90) * 1000;
  const taskId = a.lead ? null : `T${int(1, 40)}`;
  // projects with a lead: the lead and its team are tagged the way lib/lead.js tags them (role lead/team, leadOf)
  const led = agentsPlan.some(x => x.lead && x.project === a.project);
  global.sessionNotes[sid] = { label: name, ...(a.lead ? { role: 'lead', leadOf: a.project } : led ? { role: 'team', leadOf: a.project } : {}), ...(taskId ? { taskId } : {}) };
  global.sessionProject[sid] = a.project;
  // transcript
  const lines = []; let t = startedAt; const L = o => lines.push(JSON.stringify({ sessionId: sid, cwd: a.cwd, timestamp: new Date(t).toISOString(), version: '2.1.355', ...o }));
  const turns = int(4, 14);
  for (let k = 0; k < turns; k++) {
    t += int(2, 20) * 60000; if (t > last) t = last - (turns - k) * 1000;
    L({ type: 'user', message: { role: 'user', content: k === 0 ? (a.lead ? `You are the project Lead for "${a.projectName}". Find work on the board and run the team.` : `Work on ${taskId}: ${pick(VERBS).toLowerCase()} ${pick(NOUNS)}. Report back with test results.`) : pick(['Carry on.', 'Run the tests and report.', 'Please also handle the empty state.', 'Why did the import fail?']) } });
    const tu = 'toolu_' + uuid().replace(/-/g, '').slice(0, 20);
    t += 20000; L({ type: 'assistant', message: { role: 'assistant', model: pick(['claude-opus-5-5', 'claude-sonnet-5-5']), content: [{ type: 'text', text: pick(['Looking at the failing case first.', 'The parser drops the last row; fixing that.', 'Tests pass locally; committing.', 'Two tasks are ready for your review.']) }, { type: 'tool_use', id: tu, name: pick(['Bash', 'Read', 'Edit', 'Grep']), input: { command: pick([`${(PROJECTS.find(p => slug(p.name) === a.project) || {}).test || 'ls'}`, 'git status --short', 'git log --oneline -5']), description: pick(['Run the test suite', 'Show working tree status', 'Recent commits']) } }], usage: { input_tokens: int(2000, 9000), cache_read_input_tokens: int(20000, 180000), output_tokens: int(200, 3000) } } });
    t += int(5, 90) * 1000; L({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: tu, content: pick(['12 passed in 3.1s', 'M src/app.js', 'ok']) }] } });
  }
  t = last;
  if (state === 'waiting') L({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'Should the export include archived records, or only active ones?' }], usage: { input_tokens: 3000, output_tokens: 120 } } });
  else if (state === 'background') { const tu = 'toolu_bg' + i; L({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: tu, name: 'Bash', input: { command: 'npm run build:all', run_in_background: true, description: 'Full build' } }], usage: { input_tokens: 3000, output_tokens: 80 } } }); L({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: tu, content: `Command running in background with ID: bg${i}x. Output is being written to: build.log` }] } }); L({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'The full build is running in the background; I will check it when it finishes.' }], usage: { input_tokens: 3000, output_tokens: 60 } } }); }
  else if (state === 'working') L({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_open' + i, name: 'Bash', input: { command: 'npm test', description: 'Run the test suite' } }], usage: { input_tokens: 4000, output_tokens: 90 } } });
  else L({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'Done: implemented and tested. Over to you for validation.' }], usage: { input_tokens: 3000, output_tokens: 140 } } });
  const dir = path.join(CLAUDE, 'projects', a.cwd.replace(/[^A-Za-z0-9]/g, '-')); fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, sid + '.jsonl'); fs.writeFileSync(f, lines.join('\n') + '\n'); fs.utimesSync(f, new Date(last), new Date(last));
  return { sid, name, cwd: a.cwd, status: state === 'working' ? 'busy' : 'idle', statusSince: last, startedAt };
});
// a few finished sessions with no process, for History and the stopped list
for (let i = 0; i < 30; i++) {
  const sid = uuid(); const P = pick(PROJECTS.slice(0, 9)); const cwd = path.join(REPOS, slug(P.name)); const t0 = NOW - int(1, 28) * D;
  const dir = path.join(CLAUDE, 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-')); fs.mkdirSync(dir, { recursive: true });
  const lines = [];
  for (let k = 0; k < int(3, 12); k++) { const t = t0 + k * 7 * 60000; lines.push(JSON.stringify({ type: 'user', sessionId: sid, cwd, timestamp: new Date(t).toISOString(), message: { role: 'user', content: `Earlier work item ${k}` } })); lines.push(JSON.stringify({ type: 'assistant', sessionId: sid, cwd, timestamp: new Date(t + 60000).toISOString(), message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_h' + i + k, name: 'Bash', input: { command: 'git commit -am wip' } }], usage: { input_tokens: 4000, cache_read_input_tokens: 90000, output_tokens: 800 } } })); }
  const f = path.join(dir, sid + '.jsonl'); fs.writeFileSync(f, lines.join('\n') + '\n'); const end = new Date(t0 + 2 * H); fs.utimesSync(f, end, end);
  global.sessionNotes[sid] = { label: `${P.name.split(' ')[0].toUpperCase().slice(0, 5)}-${String(40 + i)} · Finished` };
}
fs.writeFileSync(path.join(DATA, 'global.json'), JSON.stringify(global));
fs.writeFileSync(path.join(out, 'agents.json'), JSON.stringify(agents, null, 1));
// a synthetic connector credential, so SEC-01 masking can be reviewed without the real one
fs.writeFileSync(path.join(DATA, 'connector.json'), JSON.stringify({ enabled: true, secret: 'MOCKSECRET-not-real-0000000000000000' }));
console.log(`Mock ready in ${out}: ${PROJECTS.length} projects, ${agents.length} live agents, ${Object.keys(global.sessionNotes).length} sessions.`);
