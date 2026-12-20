/* Layout profiles: which arrangement of the shared components fits this screen right now.
   Read by the shell (app.js), the diagnostics page (device.js) and the IDE. See docs/plans/foldable-duo.md.

   Profiles (set as a class on <html>, one at a time):
     lay-compact    narrow and tall: the phone shell with bottom tabs
     lay-rail       compact but short for its width (a foldable's outer display, landscape phones):
                    the phone shell with a vertical edge rail instead of bottom tabs
     lay-wide       at least 600 wide and tall enough for two panes (an unfolded foldable in portrait)
     lay-wide-land  landscape, 800+ wide, touch (an unfolded foldable in landscape): compact workstation
     lay-desktop    the desktop shell with the sidebar
   Plus seg-h2 / seg-v2 when the browser reports two viewport segments, and posture-<type> when it reports one.

   Inputs are the layout viewport (never the visual viewport, so the software keyboard never changes the
   profile), the pointer, the fold APIs when present, and the device-local override
   (localStorage.db_layout: auto | phone | foldable | tablet | desktop). No user-agent checks. */
(function () {
  const root = document.documentElement;
  const PROFILES = ['lay-compact', 'lay-rail', 'lay-wide', 'lay-wide-land', 'lay-desktop'];
  const coarse = () => matchMedia('(pointer: coarse)').matches;
  const override = () => (['phone', 'foldable', 'tablet', 'desktop'].includes(localStorage.db_layout) ? localStorage.db_layout : 'auto');
  const prefs = () => { try { return JSON.parse(localStorage.db_layout_prefs || '{}'); } catch { return {}; } };

  // fold APIs (Device Posture, Viewport Segments), all optional
  function segments() {
    try { const s = window.viewport && window.viewport.segments; if (s && s.length) return [...s].map(r => ({ x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) })); } catch {}
    const h = matchMedia('(horizontal-viewport-segments: 2)').matches, v = matchMedia('(vertical-viewport-segments: 2)').matches;
    return h ? [{ split: 'horizontal' }, { split: 'horizontal' }] : v ? [{ split: 'vertical' }, { split: 'vertical' }] : null;
  }
  function posture() {
    try { if (navigator.devicePosture && navigator.devicePosture.type) return navigator.devicePosture.type; } catch {}
    if (matchMedia('(device-posture: folded)').matches) return 'folded';
    if (matchMedia('(device-posture: continuous)').matches) return 'continuous';
    return null;
  }
  function segAxis(seg) {
    if (!seg || seg.length < 2) return null;
    if (seg[0].split) return seg[0].split;
    return Math.abs(seg[0].y - seg[1].y) < 2 ? 'horizontal' : 'vertical';
  }

  // the profile for a given layout viewport (pure, so it can be explained and tested)
  function classify(w, h, opts = {}) {
    const touch = opts.coarse !== undefined ? opts.coarse : coarse();
    const o = opts.override || 'auto';
    const why = [];
    if (o === 'desktop') return { profile: 'lay-desktop', why: ['layout override: desktop'] };
    if (o === 'tablet') return { profile: w > h ? 'lay-wide-land' : 'lay-wide', why: ['layout override: tablet'] };
    if (o === 'phone') return { profile: 'lay-compact', why: ['layout override: standard phone'] };
    const tall = h / Math.max(1, w);
    if (w < 600 || (h < 500 && (touch || w < 800))) {
      // compact: a short screen for its width loses too much height to a bottom bar
      if (o === 'foldable' || tall < 1.8 || w > h) { why.push(o === 'foldable' ? 'layout override: foldable' : w > h ? 'landscape compact screen' : `short for its width (height/width ${tall.toFixed(2)} < 1.8)`); return { profile: 'lay-rail', why }; }
      return { profile: 'lay-compact', why: ['narrow and tall'] };
    }
    if (w < 840 || (touch && w < 1100 && o !== 'desktop')) {
      if (w > h && w >= 800) return { profile: 'lay-wide-land', why: [`landscape ${w}×${h}${touch ? ', touch' : ''}`] };
      if (h >= 560) return { profile: 'lay-wide', why: [`${w} wide, ${h} tall: room for two panes`] };
      return { profile: 'lay-rail', why: ['wide but short'] };
    }
    return { profile: 'lay-desktop', why: [touch ? 'large touch screen' : 'precise pointer and room for the sidebar'] };
  }

  // safe-area insets, measured with a probe (env() values are only readable through layout)
  let probe = null;
  function insets() {
    if (!document.body) return { top: 0, right: 0, bottom: 0, left: 0 };
    if (!probe) { probe = document.createElement('div'); probe.setAttribute('aria-hidden', 'true'); probe.style.cssText = 'position:fixed;visibility:hidden;pointer-events:none;top:0;left:0;padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)'; document.body.appendChild(probe); }
    const cs = getComputedStyle(probe); const n = v => Math.round(parseFloat(v) || 0);
    return { top: n(cs.paddingTop), right: n(cs.paddingRight), bottom: n(cs.paddingBottom), left: n(cs.paddingLeft) };
  }
  let cur = null, lockedWhileTyping = null;
  const typing = () => { const a = document.activeElement; return !!(a && (/^(INPUT|TEXTAREA)$/.test(a.tagName) || a.isContentEditable)); };
  function compute() {
    const w = innerWidth, h = innerHeight;
    const seg = segments(), post = posture(), axis = segAxis(seg);
    let r = classify(w, h, { override: override() });
    // the software keyboard may shrink innerHeight on some browsers: while typing, a height-only change keeps the profile
    if (cur && typing() && lockedWhileTyping && lockedWhileTyping.w === w && h < lockedWhileTyping.h) r = { profile: cur.profile, why: ['kept while typing (keyboard)'] };
    if (!typing()) lockedWhileTyping = { w, h };
    return { ...r, insets: insets(), width: w, height: h, segments: seg, segmentAxis: axis, posture: post, override: override(), prefs: prefs(), coarse: coarse() };
  }
  const listeners = new Set();
  function apply(force) {
    const next = compute();
    const changed = !cur || cur.profile !== next.profile || cur.segmentAxis !== next.segmentAxis || cur.posture !== next.posture;
    for (const p of PROFILES) root.classList.toggle(p, p === next.profile);
    root.classList.toggle('seg-h2', next.segmentAxis === 'horizontal'); root.classList.toggle('seg-v2', next.segmentAxis === 'vertical');
    for (const c of [...root.classList]) if (c.startsWith('posture-') && c !== 'posture-' + next.posture) root.classList.remove(c);
    if (next.posture) root.classList.add('posture-' + next.posture);
    root.classList.toggle('rail-left', next.prefs.rail === 'left');
    // the shell: every profile but desktop uses the phone shell; rail profiles swap the bottom tabs for an edge rail
    root.classList.toggle('shell-phone', next.profile !== 'lay-desktop');
    root.classList.toggle('shell-rail', next.profile === 'lay-rail' || next.profile === 'lay-wide-land');
    // A device that reserves a column on the rail's edge (the iPhone Duo's outer display keeps its clock and signal
    // in a strip on the right) gets the rail inside that column, below the status items, instead of beside it.
    const side = next.prefs.rail === 'left' ? next.insets.left : next.insets.right;
    root.classList.toggle('rail-inset', root.classList.contains('shell-rail') && side >= 40);
    const prev = cur; cur = next;
    if (changed || force) for (const f of listeners) { try { f(next, prev); } catch (e) { console.error(e); } }
  }
  let raf = 0; const schedule = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(() => apply()); };
  addEventListener('resize', schedule); addEventListener('orientationchange', schedule);
  try { navigator.devicePosture && navigator.devicePosture.addEventListener('change', schedule); } catch {}
  for (const q of ['(horizontal-viewport-segments: 2)', '(vertical-viewport-segments: 2)', '(pointer: coarse)']) { try { matchMedia(q).addEventListener('change', schedule); } catch {} }
  document.addEventListener('focusout', () => setTimeout(schedule, 300));
  apply();

  window.LAYOUT = {
    get current() { return cur; },
    classify, refresh: () => apply(true),
    on(f) { listeners.add(f); return () => listeners.delete(f); },
    setOverride(v) { if (v === 'auto') delete localStorage.db_layout; else localStorage.db_layout = v; apply(true); },
    setPrefs(p) { localStorage.db_layout_prefs = JSON.stringify({ ...prefs(), ...p }); apply(true); },
    isRail: () => cur.profile === 'lay-rail' || cur.profile === 'lay-wide-land' || (cur.profile === 'lay-wide' && cur.prefs.portraitRail === true),
    isWide: () => cur.profile === 'lay-wide' || cur.profile === 'lay-wide-land',
  };
})();
