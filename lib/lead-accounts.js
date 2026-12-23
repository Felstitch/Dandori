// Accounts for project Lead agents (lib/lead.js): which accounts a lead may start team agents on, how
// start_agent's account / model / effort arguments resolve, and the "Accounts you may use" text the
// lead sees in team_status. Pure functions over the account list (lib/accounts.js list()) and the
// usage rows (lib/usage.js accountRows()), so they can be tested without a server.
//
// Lead settings: L.accounts is null (any available account) or an array of account ids the user
// chose; L.defaultAccount is '' (Dandori's default) or one of those ids. The user's choice is strict:
// an account outside it is refused, never used as a fallback.
'use strict';

const CLAUDE_MODELS = [
  { id: 'opus', label: 'Opus' }, { id: 'sonnet', label: 'Sonnet' }, { id: 'haiku', label: 'Haiku' }, { id: 'fable', label: 'Fable' },
];
const CLAUDE_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const DEFAULT_ID = 'claude';
// Words a lead may use for a provider instead of an account id.
const PROVIDER_WORDS = {
  claude: 'claude', anthropic: 'claude',
  codex: 'codex', openai: 'codex', 'openai codex': 'codex', chatgpt: 'codex', gpt: 'codex',
  openrouter: 'openrouter',
  antigravity: 'antigravity', agy: 'antigravity', google: 'antigravity', gemini: 'antigravity',
};

const lc = s => String(s == null ? '' : s).trim().toLowerCase();
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

// Why an account can't run team agents right now, or null when it can.
function blocked(a, isForbidden) {
  if (!a) return 'it no longer exists';
  if (isForbidden && (isForbidden(a.provider) || isForbidden(a.label) || isForbidden(a.model))) return 'Dandori does not support Grok or xAI models';
  if (!a.canRun) return `Dandori cannot launch ${a.providerLabel || a.provider} agents yet`;
  if (a.provider === 'openrouter' && !a.hasKey) return 'it has no OpenRouter key (add one in Settings)';
  return null;
}
const allowedBy = (L, a) => !Array.isArray(L.accounts) || L.accounts.includes(a.id);
// Accounts this lead may start agents on, in the order the user sees them (the default first).
function usable(L, list, isForbidden) {
  const out = list.filter(a => allowedBy(L, a) && !blocked(a, isForbidden));
  const d = out.findIndex(a => a.id === defaultId(L, out));
  if (d > 0) out.unshift(...out.splice(d, 1));
  return out;
}
// Chosen accounts that can't be used, with the reason (for team_status and the panel).
function unavailable(L, list, isForbidden) {
  if (!Array.isArray(L.accounts)) return list.filter(a => blocked(a, isForbidden) && a.canRun).map(a => ({ id: a.id, label: a.label, reason: blocked(a, isForbidden) }));
  return L.accounts.map(id => { const a = list.find(x => x.id === id); const why = blocked(a, isForbidden); return why ? { id, label: a ? a.label : id, reason: why } : null; }).filter(Boolean);
}
// The account start_agent uses when the lead names none.
function defaultId(L, ok) {
  if (L.defaultAccount && ok.some(a => a.id === L.defaultAccount)) return L.defaultAccount;
  if (ok.some(a => a.id === DEFAULT_ID)) return DEFAULT_ID;
  return ok[0] ? ok[0].id : null;
}

// Validate the settings the user sent (appoint or change). Returns { accounts, defaultAccount } or throws.
function cleanSettings(b, list, cur = {}) {
  let accounts = cur.accounts === undefined ? null : cur.accounts;
  if (b.accounts !== undefined) {
    if (b.accounts === null || b.accounts === 'any') accounts = null;
    else if (Array.isArray(b.accounts)) {
      const ids = [...new Set(b.accounts.map(String))];
      const missing = ids.filter(id => !list.some(a => a.id === id));
      if (missing.length) throw new Error(`No account ${missing.join(', ')}. Reload the page and choose again.`);
      if (!ids.length) throw new Error('Choose at least one account, or allow any available account.');
      accounts = ids;
    } else throw new Error('accounts must be "any" or a list of account ids.');
  }
  let def = b.defaultAccount !== undefined ? String(b.defaultAccount || '') : (cur.defaultAccount || '');
  if (def) {
    const a = list.find(x => x.id === def);
    if (!a) throw new Error('The default account no longer exists.');
    if (Array.isArray(accounts) && !accounts.includes(def)) {
      if (b.defaultAccount !== undefined) throw new Error('The default account must be one of the accounts the lead may use.');
      def = ''; // the allowed set changed and no longer holds the old default
    }
  }
  return { accounts, defaultAccount: def };
}
// One line for the user and the lead: "any available account" or the chosen labels.
function describe(L, list) {
  const name = id => { const a = list.find(x => x.id === id); return a ? `${a.label} (${a.providerLabel || a.provider})` : id; };
  const set = Array.isArray(L.accounts) ? L.accounts.map(name).join(', ') : 'any available account';
  return set + (L.defaultAccount ? `; default ${name(L.defaultAccount)}` : '');
}

// start_agent's `account` argument: an account id, a label, or a provider name (its first usable
// account; the default when it is of that provider). -> { account } or { error }.
function resolveAccount(arg, L, list, isForbidden, refusal) {
  const ok = usable(L, list, isForbidden);
  const names = () => ok.length ? ok.map(a => `${a.id} (${a.label}, ${a.providerLabel || a.provider})`).join('; ') : 'none';
  const q = lc(arg);
  if (!q) {
    const id = defaultId(L, ok);
    if (!id) return { error: `None of the accounts you may use can run agents right now (${unavailable(L, list, isForbidden).map(u => `${u.label}: ${u.reason}`).join('; ') || 'no accounts'}). Tell the user.` };
    return { account: ok.find(a => a.id === id) };
  }
  if (isForbidden && isForbidden(arg)) return { error: refusal || 'Dandori does not support Grok or xAI models.' };
  const exact = list.find(a => lc(a.id) === q) || list.find(a => lc(a.label) === q);
  // "claude" is both the built-in account's id and a provider name: when that account isn't usable, read it as the provider
  const usableExact = exact && allowedBy(L, exact) && !blocked(exact, isForbidden);
  if (exact && (usableExact || !PROVIDER_WORDS[q])) {
    if (!allowedBy(L, exact)) return { error: `The user has not allowed you to use the account "${exact.label}". Accounts you may use: ${names()}.` };
    const why = blocked(exact, isForbidden);
    if (why) return { error: `The account "${exact.label}" can't run agents: ${why}. Accounts you may use: ${names()}.` };
    return { account: exact };
  }
  const prov = PROVIDER_WORDS[q] || (list.find(a => lc(a.provider) === q || lc(a.providerLabel) === q) || {}).provider;
  if (prov) {
    const of = ok.filter(a => a.provider === prov);
    if (!of.length) {
      const any = list.filter(a => a.provider === prov);
      const why = !any.length ? 'there is no such account in Dandori' : any.every(a => !allowedBy(L, a)) ? 'the user has not allowed you to use one' : any.map(a => blocked(a, isForbidden)).filter(Boolean)[0] || 'none is usable';
      return { error: `No usable ${prov} account: ${why}. Accounts you may use: ${names()}.` };
    }
    return { account: of.find(a => a.id === L.defaultAccount) || of[0] };
  }
  return { error: `No account matches "${arg}". Give an account id or a provider (claude, codex, openrouter). Accounts you may use: ${names()}.` };
}

// The models an account offers: lib/providers.js models() when it exists (T49), else a fallback
// from what Dandori knows: Claude's aliases and the account's own default model.
function fallbackModels(a) {
  const own = a.model ? [{ id: a.model, label: a.model, default: true }] : [];
  if (a.provider === 'claude') return { models: [...own.filter(m => !CLAUDE_MODELS.some(c => c.id === lc(m.id))), ...CLAUDE_MODELS], efforts: CLAUDE_EFFORTS, source: 'fallback' };
  // Claude Code on OpenRouter maps Claude's aliases to Anthropic models there; any OpenRouter model id also works
  if (a.provider === 'openrouter') return { models: [...own, ...CLAUDE_MODELS], efforts: CLAUDE_EFFORTS, source: 'fallback' };
  return { models: own, efforts: null, source: 'fallback' };
}
async function modelsFor(a, providersMod, timeoutMs = 5000) {
  if (providersMod && typeof providersMod.models === 'function') {
    try {
      const r = await Promise.race([Promise.resolve(providersMod.models(a.provider, { accountId: a.id })), new Promise(res => setTimeout(() => res(null), timeoutMs).unref())]);
      if (r && Array.isArray(r.models)) return { models: r.models.filter(m => m && m.id), efforts: Array.isArray(r.efforts) ? r.efforts : null, source: r.source || 'provider' };
    } catch {}
  }
  return fallbackModels(a);
}
const looksClaude = m => CLAUDE_MODELS.some(c => c.id === m) || /^claude-/.test(m);

// start_agent's `model` for an account. -> { model, entry } or { error }. '' means the account's default.
function checkModel(model, a, info, isForbidden, refusal) {
  const raw = String(model || '').trim();
  if (!raw) return { model: '', entry: (info.models || []).find(m => m.default) || null };
  if (isForbidden && isForbidden(raw)) return { error: refusal || 'Dandori does not support Grok or xAI models.' };
  const q = lc(raw); const list = info.models || [];
  const entry = list.find(m => lc(m.id) === q) || list.find(m => lc(m.label) === q) || null;
  const known = list.length ? ` Models on ${a.label}: ${list.map(m => m.id).join(', ')}.` : '';
  if (entry) return { model: entry.id, entry };
  if (a.provider === 'openrouter') return { model: raw, entry: null }; // any OpenRouter model id
  if (info.source !== 'fallback' && list.length) return { error: `"${raw}" is not a model of the account ${a.label}.${known}` };
  if (a.provider === 'claude') return looksClaude(q) ? { model: q, entry: null } : { error: `"${raw}" is not a Claude model. Use opus, sonnet, haiku or fable, or start the agent on another account.${known}` };
  if (a.provider === 'codex' && looksClaude(q)) return { error: `"${raw}" is a Claude model; ${a.label} runs OpenAI models.${known || ' Leave model out to use its default.'}` };
  return { model: raw, entry: null };
}
// start_agent's `effort`. -> { effort } or { error }.
function checkEffort(effort, a, info, entry) {
  const e = lc(effort); if (!e) return { effort: '' };
  const allowed = (entry && Array.isArray(entry.efforts) && entry.efforts.length ? entry.efforts : null) || (info.efforts && info.efforts.length ? info.efforts : null) || CLAUDE_EFFORTS;
  if (!allowed.map(lc).includes(e)) return { error: `Effort "${effort}" is not available${entry ? ' for ' + entry.id : ''} on ${a.label}. Use one of: ${allowed.join(', ')}, or leave it out.` };
  return { effort: e };
}

// ---------- usage headroom ----------
const pct = v => typeof v === 'number' && isFinite(v) ? v : null;
const money = v => typeof v === 'number' && isFinite(v) ? '$' + (v < 10 ? v.toFixed(2) : v.toFixed(0)) : 'unknown';
function untilText(t, now) {
  if (!t) return ''; const m = Math.round((t - now) / 60000); if (m <= 0) return '';
  return ` (resets in ${m < 60 ? m + 'm' : m < 2880 ? Math.round(m / 60) + 'h' : Math.round(m / 1440) + 'd'})`;
}
// Percent left before the tighter of the two limits, or null when unknown. Spend accounts: null (no plan limit).
function headroom(row) {
  if (!row || row.kind !== 'limits') return null;
  const used = (row.limits || []).map(l => pct(l.percent)).filter(v => v != null);
  return used.length ? Math.max(0, Math.round(100 - Math.max(...used))) : null;
}
function usageText(row, now = Date.now()) {
  if (!row) return 'usage unknown';
  const why = row.error ? ` (${row.error})` : row.stale ? ` (last known; ${row.stale})` : '';
  if (row.kind === 'spend') {
    const s = row.spend || {};
    const lim = pct(s.limitRemaining) != null ? `, ${money(s.limitRemaining)} left of a ${money(s.limit)} key limit` : '';
    if (pct(s.last5h) == null && pct(s.week) == null) return `pay per use, no plan limits; spend unknown${why}${lim}`;
    return `pay per use, no plan limits; spent ${money(s.last5h)} in the last 5 hours, ${money(s.week)} this week${lim}${why}`;
  }
  const by = k => (row.limits || []).find(l => l.key === k) || {};
  const one = (k, label) => { const l = by(k); return pct(l.percent) == null ? `${label} unknown` : `${label} ${Math.round(l.percent)}% used${untilText(l.resetsAt, now)}`; };
  const h = headroom(row);
  const tag = h == null ? 'headroom unknown' : h <= 0 ? 'EXHAUSTED: do not start agents here until it resets' : h < 15 ? `nearly exhausted, ${h}% headroom` : `${h}% headroom`;
  return `${one('5h', '5-hour')}, ${one('week', 'week')}; ${tag}${why}`;
}
// A warning for start_agent's reply when the chosen account is (nearly) out, or ''.
function headroomWarning(a, row) {
  const h = headroom(row);
  if (h == null) return '';
  if (h <= 0) return ` Warning: ${a.label} has used its plan limit (${usageText(row)}); the agent may stop at once. Prefer another account.`;
  if (h < 15) return ` Note: ${a.label} is nearly out of its plan limit (${h}% headroom). Prefer another account for further agents.`;
  return '';
}

// The "Accounts you may use" section of team_status.
// Model lists longer than this are given as a count (OpenRouter has hundreds); team_status models=<account id or all> lists them.
const MODELS_INLINE = 10;
function section(L, list, rows, modelsById, isForbidden, now = Date.now(), opts = {}) {
  const want = String(opts.models || '').trim().toLowerCase();
  const ok = usable(L, list, isForbidden); const def = defaultId(L, ok);
  const out = [`## Accounts you may use (${Array.isArray(L.accounts) ? 'chosen by the user' : 'any available account'}; pass start_agent account = an id below or a provider name)`];
  if (!ok.length) out.push('- none: you cannot start agents until the user adds or allows an account that can run them.');
  for (const a of ok) {
    const info = modelsById[a.id] || fallbackModels(a);
    const all = info.models || []; const full = all.length <= MODELS_INLINE || want === 'all' || want === lc(a.id) || want === lc(a.provider);
    const dm = all.find(m => m.default);
    const models = !all.length ? 'its default model' : full ? all.map(m => m.id + (m.default ? ' (default)' : '')).join(', ')
      : `${all.length} models${dm ? ` (default ${dm.id})` : ''}; team_status models="${a.id}" lists them`;
    const efforts = (info.efforts && info.efforts.length) ? info.efforts.join('/') : 'provider default';
    const row = (rows || []).find(r => r.accountId === a.id);
    out.push(`- ${a.id}: ${a.label} (${a.providerLabel || a.provider})${a.id === def ? ' [default]' : ''}. Models: ${models}${a.provider === 'openrouter' ? ', or any OpenRouter model id' : ''}. Effort: ${efforts}. Usage: ${rows ? usageText(row, now) : 'unknown (still loading)'}.`);
  }
  const bad = unavailable(L, list, isForbidden);
  if (bad.length) out.push('', '## Accounts you cannot use right now', ...bad.map(u => `- ${u.id}: ${u.label}: ${u.reason}`));
  return out;
}

module.exports = { MODELS_INLINE, CLAUDE_MODELS, CLAUDE_EFFORTS, usable, unavailable, defaultId, cleanSettings, describe, resolveAccount, modelsFor, fallbackModels, checkModel, checkEffort, headroom, usageText, headroomWarning, section };
