// Which desktop notifications a new /api/notify-feed calls for. No Electron here, so it can be tested:
// electron/main.js polls the feed, passes it in with the window state, and shows what comes back.
'use strict';

function createSeen() { return { attention: null, agents: new Map(), idleOnce: new Set(), usage: new Map() }; } // usage: key -> resetsAt

// f: the feed ({ attention, agents, usage }); n: settings.notify; away: the window is hidden, minimised or unfocused.
// Returns { notes: [{ title, body, hash }], flash }. Updates `seen`.
function processFeed(seen, f, n = {}, away = true, fmtReset = String, at = Date.now()) {
  const allow = !!n.enabled && (!n.onlyWhenAway || away);
  const first = seen.attention === null;
  const notes = []; let flash = false;

  // things that need you (permission prompts, questions, waiting agents) and serious problems
  const attention = f.attention || [];
  const fresh = first ? [] : attention.filter(a => !seen.attention.has(a.key));
  seen.attention = new Set(attention.map(a => a.key));
  for (const a of fresh) {
    const needsYou = /^(perm|needs):/.test(a.key);
    if (needsYou ? !n.needsYou : !n.problems) continue;
    const hash = a.ref && a.ref.session ? `#/chat/${a.ref.session}` : a.ref && a.ref.project ? `#/p/${a.ref.project}/${a.ref.tab || ''}` : a.ref && a.ref.view ? `#/${a.ref.view}` : '#/';
    if (allow) notes.push({ title: needsYou ? (a.ref && a.ref.view === 'assistant' ? 'The Assistant needs you' : 'An agent needs you') : 'Dandori', body: a.text, hash });
    if (away) flash = true;
  }

  // agents that finished a turn: working -> idle, confirmed on two polls so brief pauses don't count
  const now = new Set();
  for (const a of f.agents || []) {
    now.add(a.sessionId);
    const prev = seen.agents.get(a.sessionId);
    if (a.state === 'idle' && (prev === 'working' || prev === 'background' || seen.idleOnce.has(a.sessionId))) {
      if (seen.idleOnce.has(a.sessionId)) { seen.idleOnce.delete(a.sessionId); if (allow && n.finished) notes.push({ title: `${a.name} finished`, body: 'It is idle and ready for its next message.', hash: `#/chat/${a.sessionId}` }); }
      else { seen.idleOnce.add(a.sessionId); continue; }
    } else seen.idleOnce.delete(a.sessionId);
    seen.agents.set(a.sessionId, a.state);
  }
  // sessions that ended are forgotten (the app runs for weeks; agents come and go)
  for (const sid of seen.agents.keys()) if (!now.has(sid)) seen.agents.delete(sid);
  for (const sid of seen.idleOnce) if (!now.has(sid)) seen.idleOnce.delete(sid);

  // plan usage crossing the warning / critical marks (once per limit window)
  for (const l of (f.usage && f.usage.limits) || []) {
    if (l.level === 'normal') continue;
    const key = `${l.key}:${l.resetsAt}:${l.level}`;
    if (seen.usage.has(key)) continue; seen.usage.set(key, l.resetsAt || null);
    if (!first && n.usage && n.enabled) notes.push({ title: `Claude usage: ${l.label} at ${Math.round(l.percent)}%`, body: l.resetsAt ? `Resets ${fmtReset(l.resetsAt)}.` : '', hash: '#/settings' });
  }
  for (const [k, resets] of seen.usage) { const t = typeof resets === "number" ? resets : Date.parse(resets); if (t && t < at - 86400000) seen.usage.delete(k); } // its window is long over
  return { notes, flash };
}

module.exports = { createSeen, processFeed };
