// The validation queue: what the user needs in order to accept or send back a tested task, built only from what
// is recorded (board, commits, test runs). Nothing here changes a task; decisions go through decide().
const { stageSince } = require('./attention');

const norm = p => String(p || '').toLowerCase().replace(/[\\/]+$/, '');
// The state of a test run for a worktree, in words. "No test command" and "not run" are never a pass.
function testState(run, worktree, hasCommand) {
  if (!run) return { state: hasCommand ? 'not_run' : 'no_command' };
  if (run.running) return { state: 'running', at: run.at };
  const base = { at: run.ended || run.at, command: run.command || null, head: run.head || null, dirty: !!run.dirty };
  if (run.code === -1 || run.code == null) return { ...base, state: 'unavailable' };
  if (run.code !== 0) return { ...base, state: 'failed', code: run.code };
  return { ...base, state: run.head && worktree && worktree.head && run.head !== worktree.head ? 'passed_old' : 'passed' };
}
// Where the task's work is: the branch recorded on it, else its agent's worktree.
function worktreeOf(task, snap, live) {
  if (!snap || snap.error) return null;
  if (task.branch) { const w = snap.worktrees.find(x => x.branch === task.branch); if (w) return w; }
  const a = task.assignee && live.find(x => x.sessionId === task.assignee);
  return a ? snap.worktrees.find(w => norm(w.path) === norm(a.cwd) && w.branch !== snap.base) || null : null;
}
function summary({ task: t, board: b, metrics: m, snap, commits, tests = {}, meta, live = [] }) {
  const sys = b.systems.find(s => s.id === t.systemId) || null; const wt = worktreeOf(t, snap, live);
  const test = wt ? testState(tests[wt.path], wt, !!meta.testCommand) : { state: 'no_worktree' };
  const issues = b.issues.filter(i => i.status === 'open' && i.taskId === t.id); const blockedBy = sys ? m.systems[sys.id].blockedBy : [];
  const conflict = wt && snap ? snap.conflicts.find(c => c.b === wt.branch && c.a === snap.base) : null;
  // risk is derived from recorded evidence, and each level carries its reasons
  const high = [], med = [];
  if (test.state === 'failed') high.push('tests failed in its worktree');
  if (issues.some(i => i.kind === 'bug' && /critical|high/.test(i.severity))) high.push('a serious open bug is linked to it');
  if (!commits.length) high.push('no commit is linked to it');
  if (conflict) med.push('its branch conflicts with ' + snap.base);
  if (test.state !== 'passed' && test.state !== 'failed') med.push('no test run by Dandori confirms the current code');
  if (issues.length && !high.some(x => /bug/.test(x))) med.push('open issues are linked to it');
  if (blockedBy.length) med.push('its system depends on unfinished work');
  if (!t.description) med.push('no acceptance criteria are written down');
  return { id: t.id, project: meta.id, title: t.title, system: sys && { id: sys.id, name: sys.name }, assignee: t.assignee, estimate: t.estimate, since: stageSince(t), updated: t.updated,
    branch: wt ? wt.branch : t.branch || null, worktree: wt ? wt.path : null, commits: commits.map(c => c.hash), test, openIssues: issues.length, risk: high.length ? 'high' : med.length ? 'medium' : 'low', riskReasons: high.concat(med) };
}
const DECISIONS = {
  validate: { stage: 'validated', word: 'validated' },
  revise: { stage: 'in_progress', word: 'sent back for revisions' },
  reject: { stage: 'todo', word: 'rejected' },
};
// Checks a stage change made by the user. Validating a task that was not tested is allowed only as an
// exemption with a written reason, which is kept in the task's history.
function stageProblem(task, stage, exemption) {
  if (stage !== 'validated' || task.stage === 'validated' || task.stage === 'tested') return null;
  return String(exemption || '').trim() ? null : `${task.id} has not reached Tested. To validate it anyway, give a reason; it is recorded as an exemption.`;
}
module.exports = { summary, testState, worktreeOf, stageProblem, DECISIONS };
