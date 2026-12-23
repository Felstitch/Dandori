// App settings (desktop app behaviour, notifications, usage meter, agent defaults, agent CPU limit), stored in
// global.json as appSettings. Reading always fills in the defaults; saving accepts only known keys and valid values.
'use strict';
const store = require('./store');

const APP_DEFAULTS = {
  closeToTray: true, launchAtStartup: false, startHidden: true, ideMode: false, updateCheck: true,
  notify: { enabled: true, onlyWhenAway: true, needsYou: true, finished: true, problems: true, usage: true, sound: true },
  usage: { show: true, refreshMin: 5 },
  agentDefaults: { effort: '', ultracode: false },
  cpu: { on: true, limit: 50, cleanup: true }, // agent CPU limit (lib/cpulimit.js): share of the whole PC for all agents together
};
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const G = () => store.global;

function appSettings() {
  const s = G().appSettings || {};
  return { ...APP_DEFAULTS, ...s, notify: { ...APP_DEFAULTS.notify, ...(s.notify || {}) }, usage: { ...APP_DEFAULTS.usage, ...(s.usage || {}) }, agentDefaults: { ...APP_DEFAULTS.agentDefaults, ...(s.agentDefaults || {}) }, cpu: { ...APP_DEFAULTS.cpu, ...(s.cpu || {}) }, suggestions: G().suggestions !== false };
}
// b: a partial settings object from the page. clampLimit: lib/cpulimit.js clampLimit (the CPU limit's valid range).
function saveAppSettings(b, { clampLimit }) {
  // booleans stay booleans; numbers are kept between 1 and 60 (minutes)
  const pick = (src, def) => Object.fromEntries(Object.keys(def).filter(k => src && src[k] !== undefined).map(k => [k, typeof def[k] === 'number' ? Math.max(1, Math.min(60, Number(src[k]) || def[k])) : !!src[k]]));
  const cur = appSettings(); const ad = b.agentDefaults || {};
  const next = { ...cur, ...pick(b, { closeToTray: true, launchAtStartup: true, startHidden: true, ideMode: true, updateCheck: true }),
    notify: { ...cur.notify, ...pick(b.notify, APP_DEFAULTS.notify) }, usage: { ...cur.usage, ...pick(b.usage, APP_DEFAULTS.usage) },
    agentDefaults: { ...cur.agentDefaults, ...(ad.effort !== undefined ? { effort: EFFORTS.includes(ad.effort) ? ad.effort : '' } : {}), ...(ad.ultracode !== undefined ? { ultracode: !!ad.ultracode } : {}) } };
  if (b.cpu) next.cpu = { on: b.cpu.on !== undefined ? !!b.cpu.on : cur.cpu.on, limit: b.cpu.limit !== undefined ? clampLimit(b.cpu.limit) : cur.cpu.limit, cleanup: b.cpu.cleanup !== undefined ? !!b.cpu.cleanup : cur.cpu.cleanup !== false };
  delete next.suggestions; G().appSettings = next; // suggestions live at the top level of global.json (older setting)
  if (b.suggestions !== undefined) G().suggestions = !!b.suggestions;
  store.saveGlobal(); return appSettings();
}

module.exports = { APP_DEFAULTS, EFFORTS, appSettings, saveAppSettings };
