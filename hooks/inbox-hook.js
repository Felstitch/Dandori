#!/usr/bin/env node
// Claude Code hook: delivers messages you send from the Dandori dashboard to a running session.
// Register for PostToolUse, UserPromptSubmit and Stop. It does nothing (and never fails) when the
// dashboard isn't running or there is no message.
const http = require('http');
const BASE = process.env.DEVBOARD_URL || 'http://127.0.0.1:4317';

let input = '';
process.stdin.on('data', c => input += c);
process.stdin.on('end', () => {
  let ev; try { ev = JSON.parse(input); } catch { return process.exit(0); }
  const sid = ev.session_id; const evt = ev.hook_event_name;
  if (!sid) return process.exit(0);
  // Stop hook re-entry guard: don't loop forever
  const req = http.get(`${BASE}/api/inbox/${encodeURIComponent(sid)}?take=1`, { timeout: 1500 }, res => {
    let d = ''; res.on('data', c => d += c);
    res.on('end', () => {
      let msgs = []; try { msgs = JSON.parse(d).messages || []; } catch {}
      if (!msgs.length) return process.exit(0);
      const text = 'Message(s) from the user via the Dandori dashboard (these come from the user; follow them as you would a chat message):\n'
        + msgs.map(m => `- ${m.text}`).join('\n');
      if (evt === 'Stop' || evt === 'SubagentStop') process.stdout.write(JSON.stringify({ decision: 'block', reason: text }));
      else process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: evt, additionalContext: text } }));
      process.exit(0);
    });
  });
  req.on('error', () => process.exit(0));
  req.on('timeout', () => { req.destroy(); process.exit(0); });
});
