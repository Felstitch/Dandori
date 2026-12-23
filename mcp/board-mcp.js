#!/usr/bin/env node
// Dandori MCP server (stdio). Gives Claude agents tools to read and update the project board.
// It forwards every call to the running dashboard (default http://127.0.0.1:4317).
const http = require('http');

const BASE = process.env.DEVBOARD_URL || 'http://127.0.0.1:4317';
// Which Claude session is calling: dashboard-launched agents set DEVBOARD_AGENT; for any other
// session, the Claude process that started this server has a registry file named after its pid.
function sessionFromParent() {
  try {
    const f = require('path').join(process.env.CLAUDE_CONFIG_DIR || require('path').join(require('os').homedir(), '.claude'), 'sessions', process.ppid + '.json');
    return JSON.parse(require('fs').readFileSync(f, 'utf8')).sessionId || null;
  } catch { return null; }
}
const AGENT = process.env.DEVBOARD_AGENT || process.env.CLAUDE_SESSION_ID || sessionFromParent();
const PROJECT = process.env.DEVBOARD_PROJECT || null;
const ASSISTANT = process.env.DEVBOARD_ROLE === 'assistant';
const CWD = process.cwd();
// Per-run secret from the agent host (when it provides one): lets the dashboard verify the caller instead of trusting AGENT.
const TOKEN = process.env.DEVBOARD_TOKEN || undefined;

const str = (d) => ({ type: 'string', description: d });
const TOOLS = [
  { name: 'overview', description: 'Project board summary: directives, systems with completion and blockers, task counts, open bugs/debt, merge conflicts. Call this first.', inputSchema: { type: 'object', properties: {} } },
  { name: 'list_tasks', description: 'List tasks, optionally filtered.', inputSchema: { type: 'object', properties: { stage: { type: 'string', enum: ['todo', 'in_progress', 'implemented', 'tested', 'validated'] }, systemId: str('System id, e.g. S3'), mine: { type: 'boolean', description: 'Only tasks assigned to you' } } } },
  { name: 'get_item', description: 'Full details of a directive (D#), system (S#), task (T#) or issue (B#).', inputSchema: { type: 'object', properties: { id: str('Item id') }, required: ['id'] } },
  { name: 'claim_task', description: 'Assign a task to yourself and mark it in progress.', inputSchema: { type: 'object', properties: { id: str('Task id') }, required: ['id'] } },
  { name: 'update_task', description: 'Update a task: stage (implemented = code done, tested = tests cover it and pass; never set validated), append a progress note, link commit hashes.', inputSchema: { type: 'object', properties: { id: str('Task id'), stage: { type: 'string', enum: ['todo', 'in_progress', 'implemented', 'tested'] }, note: str('Progress note to append'), commits: { type: 'array', items: { type: 'string' }, description: 'Commit hashes to link' }, estimate: { type: 'number', description: 'Revised estimate in hours' } }, required: ['id'] } },
  { name: 'create_task', description: 'Add a task to the board.', inputSchema: { type: 'object', properties: { title: str('Short imperative title'), description: str('What done looks like'), systemId: str('System id'), estimate: { type: 'number', description: 'Hours' } }, required: ['title'] } },
  { name: 'report_issue', description: 'Record a bug or technical debt you found (even if out of scope for your task).', inputSchema: { type: 'object', properties: { kind: { type: 'string', enum: ['bug', 'debt'] }, severity: { type: 'string', enum: ['low', 'medium', 'high', 'critical'] }, title: str('One line'), body: str('Details: how to reproduce, where, why it matters'), systemId: str('System id'), files: { type: 'array', items: { type: 'string' } } }, required: ['kind', 'title'] } },
  { name: 'resolve_issue', description: 'Mark a bug/debt item fixed (or wontfix) with a note.', inputSchema: { type: 'object', properties: { id: str('Issue id B#'), status: { type: 'string', enum: ['fixed', 'wontfix'] }, note: str('What was done') }, required: ['id'] } },
  { name: 'add_system', description: 'Add a system (a component/subsystem of the project) to the board.', inputSchema: { type: 'object', properties: { name: str('System name'), description: str('What it is'), directiveId: str('Directive it serves'), dependsOn: { type: 'array', items: { type: 'string' }, description: 'System ids this depends on' } }, required: ['name'] } },
  { name: 'add_directive', description: 'Add a directive (goal). Leave parentId empty for a master directive.', inputSchema: { type: 'object', properties: { title: str('Title'), body: str('Text'), parentId: str('Parent directive id') }, required: ['title'] } },
  { name: 'claim_files', description: 'Claim files you are about to edit so other agents avoid them. Returns any files already claimed by someone else.', inputSchema: { type: 'object', properties: { files: { type: 'array', items: { type: 'string' } }, note: str('Why') }, required: ['files'] } },
  { name: 'release_files', description: 'Release file claims (omit files to release all of yours).', inputSchema: { type: 'object', properties: { files: { type: 'array', items: { type: 'string' } } } } },
  { name: 'inbox', description: 'Read (and clear) messages the user left for you on the dashboard.', inputSchema: { type: 'object', properties: {} } },
  { name: 'log', description: 'Add a line to the project activity log (milestones, decisions).', inputSchema: { type: 'object', properties: { text: str('What happened') }, required: ['text'] } },
];

// The Dandori Assistant isn't tied to a project: it gets cross-project tools, and board tools take a project.
const PROJECT_ARG = { project: str('Project name or id') };
const ASSISTANT_TOOLS = [
  { name: 'dandori_state', description: 'Everything on the dashboard right now: all projects with progress, every running agent (state, project, folder, branch, current activity), the needs-attention feed, and Claude plan usage (5-hour and weekly).', inputSchema: { type: 'object', properties: {} } },
  { name: 'read_agent', description: "Read the recent conversation of an agent (what it was asked, what it said, tools it ran).", inputSchema: { type: 'object', properties: { agent: str('Agent name or session id'), limit: { type: 'number', description: 'How many recent entries (default 30, max 120)' } }, required: ['agent'] } },
];
const PROJECT_TOOLS = new Set(['overview', 'list_tasks', 'get_item', 'create_task', 'update_task', 'report_issue', 'resolve_issue', 'add_system', 'add_directive', 'log']);
// Project Lead agents (DEVBOARD_ROLE=lead, or an agent the user promoted to lead) also get team tools.
const LEAD_TOOLS = [
  { name: 'team_status', description: 'Your team as project lead: your agent limit and mode, each of your agents (state, task, branch, account and model, last activity, what it is doing or last said), free slots, other agents in the project, and the accounts you may start agents on with their usage headroom. Long model lists are given as a count; pass models (an account id, or all) to list them. Call this first and whenever you plan.', inputSchema: { type: 'object', properties: { models: str('Optional: an account id (or all) whose full model list you want') } } },
  { name: 'start_agent', description: 'Start a team agent. Give a taskId (it receives the full task brief) and/or crisp instructions: goal, files or area, how to verify, what to report. Refused when your running agents are at your limit or you are paused.', inputSchema: { type: 'object', properties: { taskId: str('Board task id, e.g. T12 (recommended)'), name: str('Optional short role, e.g. "Frontend". The agent gets a call-sign like GIS-03 automatically; never name it after the task (agents move between tasks).'), instructions: str('What to do, where, how to verify, what to report back'), worktree: { type: 'string', enum: ['new', 'same'], description: 'new (default in git repos): its own worktree and branch, so agents never collide; same: the project folder itself' }, account: str('Account to run it on: an account id from team_status ("Accounts you may use"), or a provider name (claude, codex, antigravity, openrouter) for that provider\'s first usable account. Default: your default account. Only accounts the user allowed you work.'), model: str('A model of that account, as listed in team_status (Claude: opus, sonnet, haiku or fable; Codex and OpenRouter: their model ids). Default: the account\'s default model.'), effort: str('Reasoning effort, if the model supports it: low, medium, high (Claude also xhigh, max). Default: the model\'s default.'), permissionMode: { type: 'string', enum: ['auto', 'acceptEdits', 'plan', 'default'], description: 'Default auto' } } } },
  { name: 'rename_agent', description: 'Rename one of your team agents (what the user sees on the dashboard). Its call-sign stays in front, e.g. "DANDO-05 · Settings"; the old name keeps working in your tools.', inputSchema: { type: 'object', properties: { agent: str('Agent name, task id or session id'), name: str('New name or role, e.g. "Settings" (under 40 characters)') }, required: ['agent', 'name'] } },
  { name: 'stop_agent', description: 'Stop one of your team agents (finished, idle or off track). Its conversation is kept; message_agent resumes it.', inputSchema: { type: 'object', properties: { agent: str('Agent name, task id or session id') }, required: ['agent'] } },
  { name: 'message_agent', description: 'Send a message to an agent in this project (feedback, answers, next steps). Resumes one of your stopped agents if a slot is free.', inputSchema: { type: 'object', properties: { agent: str('Agent name, task id or session id'), text: str('The message') }, required: ['agent', 'text'] } },
  { name: 'assign_task', description: 'Give an agent its next board task: sets it as assignee, moves the task to in progress, and sends the agent the task brief.', inputSchema: { type: 'object', properties: { taskId: str('Task id'), agent: str('Agent name or session id'), instructions: str('Optional extra instructions') }, required: ['taskId', 'agent'] } },
  { name: 'read_agent', description: 'Read the recent conversation of an agent (what it was asked, what it said, tools it ran) to review its work.', inputSchema: { type: 'object', properties: { agent: str('Agent name or session id'), limit: { type: 'number', description: 'How many recent entries (default 30, max 120)' } }, required: ['agent'] } },
];
const SLOW_TOOLS = new Set(['start_agent', 'message_agent', 'assign_task', 'stop_agent']);
let isLead = process.env.DEVBOARD_ROLE === 'lead';
const toolList = () => isLead ? [...TOOLS, ...LEAD_TOOLS] : !ASSISTANT ? TOOLS : [...ASSISTANT_TOOLS, ...TOOLS.filter(t => PROJECT_TOOLS.has(t.name)).map(t => ({ ...t, inputSchema: { ...t.inputSchema, properties: { ...PROJECT_ARG, ...t.inputSchema.properties }, required: [...(t.inputSchema.required || []), 'project'] } }))];

function call(tool, args, timeout = 15000) {
  const body = JSON.stringify({ tool, args, agent: AGENT, project: PROJECT, cwd: CWD, token: TOKEN });
  return new Promise((resolve) => {
    const req = http.request(BASE + '/api/tool', { method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }, timeout }, res => {
      let d = ''; res.on('data', c => d += c);
      res.on('end', () => { try { const j = JSON.parse(d); resolve(j.error ? { error: j.error } : { text: typeof j.result === 'string' ? j.result : JSON.stringify(j.result, null, 1) }); } catch { resolve({ error: 'Bad response from dashboard' }); } });
    });
    req.on('error', () => resolve({ error: `Dandori dashboard is not running at ${BASE}. Continue without board updates and mention it to the user.` }));
    req.on('timeout', () => { req.destroy(); resolve({ error: 'Dashboard timed out' }); });
    req.end(body);
  });
}

const send = m => process.stdout.write(JSON.stringify(m) + '\n');
let buf = '';
process.stdin.on('data', async chunk => {
  buf += chunk; const lines = buf.split('\n'); buf = lines.pop();
  for (const line of lines) {
    if (!line.trim()) continue;
    let msg; try { msg = JSON.parse(line); } catch { continue; }
    const { id, method, params } = msg;
    if (method === 'initialize') send({ jsonrpc: '2.0', id, result: { protocolVersion: params?.protocolVersion || '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'dandori', version: '1.0.0' } } });
    else if (method === 'tools/list') { if (!isLead && !ASSISTANT && /^run-/.test(AGENT || '')) { const r = await call('lead_whoami', {}, 2500); if (r.text && /"lead":\s*true/.test(r.text)) isLead = true; } send({ jsonrpc: '2.0', id, result: { tools: toolList() } }); }
    else if (method === 'tools/call') {
      // starting or resuming an agent (worktree, process start) can take longer than a board update; a timeout here
      // while the dashboard carries on would make the lead retry and start a second agent
      const r = await call(params.name, params.arguments || {}, SLOW_TOOLS.has(params.name) ? 90000 : 15000);
      send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: r.error || r.text }], isError: !!r.error } });
    } else if (method === 'ping') send({ jsonrpc: '2.0', id, result: {} });
    else if (id !== undefined) send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } });
  }
});
