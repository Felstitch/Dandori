// Board storage: one JSON file per project plus a global file, under ~/.dandori.
// Only the dashboard server writes these files; agents go through its HTTP API.
const fs = require('fs');
const path = require('path');
const os = require('os');
const { writeJsonAtomic, readJson, appendJsonl, UnreadableFile } = require('./persist');

// ~/.dandori, or the older ~/.dandori if that's where an existing install keeps its data
const DATA_DIR = (process.env.DANDORI_DIR || process.env.DEVBOARD_DIR || (fs.existsSync(path.join(os.homedir(), '.devboard')) && !fs.existsSync(path.join(os.homedir(), '.dandori')) ? path.join(os.homedir(), '.devboard') : path.join(os.homedir(), '.dandori')));
const PROJ_DIR = path.join(DATA_DIR, 'projects');
fs.mkdirSync(PROJ_DIR, { recursive: true });

const STAGES = ['todo', 'in_progress', 'implemented', 'tested', 'validated'];
const STAGE_WEIGHT = { todo: 0, in_progress: 0.25, implemented: 0.6, tested: 0.85, validated: 1 };

const atomicWrite = (file, obj) => writeJsonAtomic(file, obj);

// ---------- global ----------
// An unreadable global.json stops the start (readJson throws and keeps a copy): starting blank would overwrite it.
const GLOBAL_FILE = path.join(DATA_DIR, 'global.json');
let global = readJson(GLOBAL_FILE, null) || {
  projects: [],            // [{id, name, root, color, testCommand, created}]
  sessionProject: {},      // sessionId -> projectId (manual overrides / reassignments)
  sessionNotes: {},        // sessionId -> {role, taskId}
  inbox: {},               // sessionId -> [{id, text, at, from}]
  runs: [],                // dashboard-launched agents (persisted metadata)
  dismissed: {},           // insight keys the user dismissed
  fileClaims: {},          // projectId -> { path: {by, at, note} }
};
global.fileClaims ||= {};
global.dismissed ||= {};
const saveGlobal = () => atomicWrite(GLOBAL_FILE, global);

// ---------- projects ----------
const cache = new Map();
const projFile = id => path.join(PROJ_DIR, id + '.json');
// records that leave a bounded list in a board file (the oldest events and directive wordings) are appended here
const archiveFile = id => path.join(PROJ_DIR, id + '.archive.jsonl');
const EVENTS_KEPT = 2000, DIRECTIVE_REVS_KEPT = 20;
// boards whose file exists but cannot be read: shown empty, and saving is refused so the file is never overwritten
const unreadable = new Map(); // id -> UnreadableFile

function blankProject(meta) {
  return { id: meta.id, counters: { D: 0, S: 0, T: 0, B: 0 }, directives: [], systems: [], tasks: [], issues: [], events: [] };
}
function getProject(id) {
  if (cache.has(id)) return cache.get(id);
  const meta = global.projects.find(p => p.id === id);
  if (!meta) return null;
  let p;
  try { p = readJson(projFile(id), null) || blankProject(meta); }
  catch (e) {
    if (!(e instanceof UnreadableFile)) throw e;
    if (!unreadable.has(id)) console.error('Board not loaded:', e.message);
    unreadable.set(id, e); return blankProject(meta); // not cached: read again next time, in case the file was only locked
  }
  unreadable.delete(id); cache.set(id, p);
  return p;
}
function saveProject(p) {
  const bad = unreadable.get(p.id);
  if (bad) { const e = new Error(`Not saved: the board file of ${p.id} could not be read, and saving would overwrite it. ${bad.message}`); e.status = 409; throw e; }
  atomicWrite(projFile(p.id), p);
}
const boardProblem = id => (unreadable.get(id) || {}).message || null;
function archive(p, type, records) {
  try { appendJsonl(archiveFile(p.id), records.map(r => ({ type, ...r }))); }
  catch (e) { console.error(`Could not archive ${records.length} ${type} record(s) of ${p.id}:`, e.message); }
}

function slug(s) { return String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'project'; }

const COLORS = ['#d97757', '#6fbf8f', '#7aa2f7', '#d9b74a', '#c678dd', '#56b6c2', '#e06c75', '#98c379'];

function addProject({ name, root, testCommand }) {
  let id = slug(name); let n = 2;
  while (global.projects.some(p => p.id === id)) id = slug(name) + '-' + n++;
  const meta = { id, name, root: root ? path.resolve(root) : null, testCommand: testCommand || '', color: COLORS.find(c => !global.projects.some(p => p.color === c)) || COLORS[global.projects.length % COLORS.length], created: Date.now() };
  global.projects.push(meta); saveGlobal();
  const p = blankProject(meta); cache.set(id, p); saveProject(p);
  return meta;
}
function updateProjectMeta(id, patch) {
  const meta = global.projects.find(p => p.id === id); if (!meta) return null;
  for (const k of ['name', 'root', 'testCommand', 'color', 'baseBranch', 'extraRoots', 'group', 'pinned']) if (patch[k] !== undefined) meta[k] = patch[k];
  if (meta.root) meta.root = path.resolve(meta.root);
  saveGlobal(); return meta;
}
function removeProject(id) {
  global.projects = global.projects.filter(p => p.id !== id);
  for (const [s, pid] of Object.entries(global.sessionProject)) if (pid === id) delete global.sessionProject[s];
  saveGlobal(); cache.delete(id);
  try { fs.renameSync(projFile(id), projFile(id) + '.removed-' + Date.now()); } catch {}
}

// every directive, system, task and issue whose id or title contains all the words; an exact id comes first, then the newest
function searchItems(q, limit = 40) {
  const words = String(q || '').toLowerCase().split(/\s+/).filter(Boolean); if (!words.length) return [];
  const out = [];
  for (const meta of global.projects) {
    const p = getProject(meta.id); if (!p) continue;
    for (const [kind, list] of [['task', p.tasks], ['directive', p.directives], ['system', p.systems], ['issue', p.issues]]) for (const it of list || []) {
      const t = `${it.id} ${it.title || it.name || ''}`.toLowerCase(); if (!words.every(w => t.includes(w))) continue;
      out.push({ projectId: meta.id, project: meta.name, kind, id: it.id, title: it.title || it.name || '', state: it.stage || it.status || null, exact: it.id.toLowerCase() === words[0] ? 1 : 0, at: it.updated || it.created || 0 });
    }
  }
  return out.sort((x, y) => y.exact - x.exact || y.at - x.at).slice(0, limit).map(({ exact, at, ...r }) => r);
}

// ---------- items ----------
const KINDS = { directive: ['directives', 'D'], system: ['systems', 'S'], task: ['tasks', 'T'], issue: ['issues', 'B'] };

function logEvent(p, kind, text, by, ref) {
  p.events.push({ at: Date.now(), kind, text: text == null ? '' : String(text), by: by || 'you', ref: ref || null });
  if (p.events.length > EVENTS_KEPT) archive(p, 'event', p.events.splice(0, p.events.length - EVENTS_KEPT));
}

const DEFAULTS = {
  directive: { title: '', body: '', parentId: null, status: 'active', priority: 'normal', supersededBy: null },
  system: { name: '', description: '', directiveId: null, dependsOn: [], notes: '' },
  task: { title: '', description: '', systemId: null, stage: 'todo', estimate: 2, assignee: null, branch: null, commits: [], notes: '' },
  issue: { kind: 'bug', severity: 'medium', title: '', body: '', systemId: null, taskId: null, status: 'open', files: [], verification: 'unverified' }, // verification: set by the user only
};

function label(kind, item) { return item.title || item.name || item.id; }

function createItem(projectId, kind, data, by) {
  const p = getProject(projectId); if (!p) throw new Error('No such project: ' + projectId);
  const [coll, prefix] = KINDS[kind] || []; if (!coll) throw new Error('Unknown kind ' + kind);
  p.counters[prefix] = (p.counters[prefix] || 0) + 1;
  const item = { ...DEFAULTS[kind], ...clean(kind, data), id: prefix + p.counters[prefix], created: Date.now(), updated: Date.now(), createdBy: by || 'you' };
  if (kind === 'task') item.history = [{ stage: item.stage, at: Date.now(), by: by || 'you' }];
  p[coll].push(item);
  logEvent(p, kind + '.created', `${item.id} ${label(kind, item)}`, by, item.id);
  saveProject(p); return item;
}

function clean(kind, data) {
  const out = {};
  for (const k of Object.keys(DEFAULTS[kind])) if (data[k] !== undefined) out[k] = data[k];
  if (out.stage && !STAGES.includes(out.stage)) throw new Error('stage must be one of ' + STAGES.join(', '));
  if (kind === 'issue' && out.kind !== undefined && out.kind !== 'bug' && out.kind !== 'debt') out.kind = DEFAULTS.issue.kind;
  if (out.estimate !== undefined) out.estimate = Math.max(0, Number(out.estimate) || 0);
  if (out.dependsOn && !Array.isArray(out.dependsOn)) out.dependsOn = String(out.dependsOn).split(/[\s,]+/).filter(Boolean);
  if (out.commits && !Array.isArray(out.commits)) out.commits = String(out.commits).split(/[\s,]+/).filter(Boolean);
  return out;
}

function findItem(p, id) {
  for (const [kind, [coll]] of Object.entries(KINDS)) {
    const item = p[coll].find(i => i.id === id);
    if (item) return { kind, coll, item };
  }
  return null;
}

function updateItem(projectId, id, patch, by) {
  const p = getProject(projectId); if (!p) throw new Error('No such project');
  const f = findItem(p, id); if (!f) throw new Error('No such item ' + id);
  const { kind, item } = f;
  const c = clean(kind, patch);
  if (patch.addCommits) c.commits = [...new Set([...(item.commits || []), ...[].concat(patch.addCommits)])];
  if (patch.appendNote) c.notes = (item.notes ? item.notes + '\n' : '') + `[${new Date().toISOString().slice(0, 16).replace('T', ' ')} ${by || 'you'}] ${patch.appendNote}`;
  if (kind === 'task' && c.stage && c.stage !== item.stage) {
    item.history = item.history || [];
    item.history.push({ stage: c.stage, at: Date.now(), by: by || 'you' });
    logEvent(p, 'task.stage', `${id} ${item.title} → ${c.stage}`, by, id);
  } else if (kind === 'issue' && c.status && c.status !== item.status) {
    logEvent(p, 'issue.status', `${id} ${item.title} → ${c.status}`, by, id);
  } else if (kind === 'task' && c.assignee !== undefined && c.assignee !== item.assignee) {
    logEvent(p, 'task.assign', `${id} ${item.title} → ${c.assignee || 'unassigned'}`, by, id);
  }
  // a directive's earlier wording is kept (latest 20 in the board, older ones in the archive), so a change can be
  // compared with what it replaced
  if (kind === 'directive' && ((c.body !== undefined && c.body !== item.body) || (c.title !== undefined && c.title !== item.title))) {
    const revs = (p.directiveRevs ||= {})[id] ||= [];
    revs.push({ replacedAt: Date.now(), by: by || 'you', title: item.title, body: item.body });
    if (revs.length > DIRECTIVE_REVS_KEPT) archive(p, 'directiveRev', revs.splice(0, revs.length - DIRECTIVE_REVS_KEPT).map(r => ({ id, ...r })));
  }
  Object.assign(item, c, { updated: Date.now() });
  saveProject(p); return item;
}

function deleteItem(projectId, id, by) {
  const p = getProject(projectId); const f = p && findItem(p, id); if (!f) throw new Error('No such item');
  p[f.coll] = p[f.coll].filter(i => i.id !== id);
  // detach references
  for (const d of p.directives) { if (d.parentId === id) d.parentId = null; if (d.supersededBy === id) d.supersededBy = null; }
  for (const s of p.systems) { s.dependsOn = (s.dependsOn || []).filter(x => x !== id); if (s.directiveId === id) s.directiveId = null; }
  for (const t of p.tasks) if (t.systemId === id) t.systemId = null;
  logEvent(p, f.kind + '.deleted', `${id} ${label(f.kind, f.item)}`, by, id);
  saveProject(p);
}

// ---------- derived metrics ----------
function metrics(p, velocityDays = 14) {
  const sys = {};
  for (const s of p.systems) {
    const tasks = p.tasks.filter(t => t.systemId === s.id);
    const total = tasks.reduce((a, t) => a + (t.estimate || 1), 0);
    const done = tasks.reduce((a, t) => a + (t.estimate || 1) * STAGE_WEIGHT[t.stage], 0);
    const remaining = tasks.reduce((a, t) => a + (t.estimate || 0) * (1 - STAGE_WEIGHT[t.stage]), 0);
    const counts = Object.fromEntries(STAGES.map(st => [st, tasks.filter(t => t.stage === st).length]));
    sys[s.id] = { completion: total ? done / total : 0, remaining, counts, taskCount: tasks.length,
      openBugs: p.issues.filter(i => i.systemId === s.id && i.status === 'open' && i.kind === 'bug').length,
      openDebt: p.issues.filter(i => i.systemId === s.id && i.status === 'open' && i.kind === 'debt').length };
  }
  // blocked: a dependency has tasks but none of them implemented yet (a big unfinished
  // backlog on a system that already works doesn't block the systems built on it)
  const builtAny = id => p.tasks.some(t => t.systemId === id && STAGE_WEIGHT[t.stage] >= STAGE_WEIGHT.implemented);
  const hasTasks = id => p.tasks.some(t => t.systemId === id);
  for (const s of p.systems) {
    const blockers = (s.dependsOn || []).filter(d => sys[d] && hasTasks(d) && !builtAny(d));
    sys[s.id].blockedBy = blockers;
  }
  const total = p.tasks.reduce((a, t) => a + (t.estimate || 1), 0);
  const done = p.tasks.reduce((a, t) => a + (t.estimate || 1) * STAGE_WEIGHT[t.stage], 0);
  const remaining = p.tasks.reduce((a, t) => a + (t.estimate || 0) * (1 - STAGE_WEIGHT[t.stage]), 0);
  // velocity: estimate-hours of progress gained over the window, from task stage history
  const since = Date.now() - velocityDays * 86400000;
  let gained = 0;
  for (const t of p.tasks) {
    const h = t.history || []; let prev = 0;
    for (const e of h) { const w = STAGE_WEIGHT[e.stage] ?? 0; if (e.at >= since && w > prev) gained += (t.estimate || 1) * (w - prev); prev = w; }
  }
  const perDay = gained / velocityDays;
  const counts = Object.fromEntries(STAGES.map(st => [st, p.tasks.filter(t => t.stage === st).length]));
  return {
    systems: sys, completion: total ? done / total : 0, remaining, counts, velocityPerDay: perDay,
    etaDays: perDay > 0 ? remaining / perDay : null,
    openBugs: p.issues.filter(i => i.status === 'open' && i.kind === 'bug').length,
    openDebt: p.issues.filter(i => i.status === 'open' && i.kind === 'debt').length,
    criticalBugs: p.issues.filter(i => i.status === 'open' && i.kind === 'bug' && /critical|high/.test(i.severity)).length,
  };
}

// ---------- markdown directive import ----------
// Imported directives are kept: a copy of the source goes to <data>/directives/<project>/, timestamped so nothing
// is overwritten, and the board refers to that copy (the original can move or change later).
function keepDirectiveCopy(projectId, name, text) {
  const dir = path.join(DATA_DIR, 'directives', String(projectId).replace(/[^\w.-]/g, '_')); fs.mkdirSync(dir, { recursive: true });
  const base = String(name || 'directive.md').replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').replace(/^\.+/, '').slice(0, 120) || 'directive.md';
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
  const file = path.join(dir, stamp + '-' + base); fs.writeFileSync(file, text); return file;
}
function importMarkdown(projectId, file, by, opts = {}) {
  const text = opts.text != null ? String(opts.text) : fs.readFileSync(file, 'utf8');
  const source = opts.name || path.basename(file || 'directive.md');
  const kept = keepDirectiveCopy(projectId, source, text); file = kept;
  const lines = text.split(/\r?\n/);
  let title = path.basename(file, path.extname(file)); let i = 0;
  const h1 = lines.findIndex(l => /^#\s+/.test(l));
  if (h1 >= 0) { title = lines[h1].replace(/^#\s+/, '').trim(); i = h1 + 1; }
  const sections = []; let cur = { title: null, body: [] };
  for (; i < lines.length; i++) {
    const m = lines[i].match(/^##\s+(.*)/);
    if (m) { if (cur.title || cur.body.join('').trim()) sections.push(cur); cur = { title: m[1].trim(), body: [] }; }
    else cur.body.push(lines[i]);
  }
  sections.push(cur);
  const intro = sections[0] && !sections[0].title ? sections.shift().body.join('\n').trim() : '';
  const master = createItem(projectId, 'directive', { title, body: (intro.slice(0, 4000) + `\n\n(Imported from ${source}; Dandori's copy: ${kept})`).trim() }, by);
  const subs = sections.filter(s => s.title).map(s => createItem(projectId, 'directive', { title: s.title, body: s.body.join('\n').trim().slice(0, 6000), parentId: master.id }, by));
  return { master, subs: subs.length, kept };
}

// ---------- inbox ----------
function pushInbox(sessionId, text, from) {
  (global.inbox[sessionId] ||= []).push({ id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), text, at: Date.now(), from: from || 'dashboard' });
  saveGlobal();
}
function takeInbox(sessionId) {
  const msgs = global.inbox[sessionId] || [];
  if (msgs.length) { delete global.inbox[sessionId]; saveGlobal(); }
  return msgs;
}

module.exports = {
  DATA_DIR, STAGES, STAGE_WEIGHT, get global() { return global; }, saveGlobal,
  getProject, saveProject, boardProblem, searchItems, addProject, updateProjectMeta, removeProject,
  createItem, updateItem, deleteItem, findItem, logEvent, metrics, importMarkdown,
  pushInbox, takeInbox,
};
