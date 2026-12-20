/* Device diagnostics stay in the browser. Use the same readings for the page and clipboard. */
(() => {
  const unavailable = 'Unavailable';
  const layouts = { auto: 'Automatic', phone: 'Standard phone', foldable: 'Foldable', tablet: 'Tablet', desktop: 'Desktop' };
  const size = (w, h) => `${number(w)} × ${number(h)} px`;
  const number = n => Number.isFinite(n) ? String(+n.toFixed(3)) : unavailable;
  const queries = new Map();

  function media(feature, choices) {
    for (const choice of choices) {
      const query = `(${feature}: ${choice})`;
      if (!queries.has(query)) {
        const result = matchMedia(query);
        result.addEventListener?.('change', schedule);
        queries.set(query, result);
      }
      if (queries.get(query).matches) return choice;
    }
    return null;
  }

  function widthBand(w) {
    if (w < 600) return 'Compact (<600 px)';
    if (w < 840) return 'Expanded (600–839 px)';
    if (w < 1200) return 'Tablet (840–1199 px)';
    return 'Desktop (1200+ px)';
  }

  function readings(probe) {
    const layout = LAYOUT.current;
    const vv = window.visualViewport;
    const orientation = screen.orientation;
    const insets = probe && CSS.supports('padding-top', 'env(safe-area-inset-top)') && getComputedStyle(probe);
    const horizontal = media('horizontal-viewport-segments', [1, 2, 3]);
    const vertical = media('vertical-viewport-segments', [1, 2, 3]);
    const posture = media('device-posture', ['continuous', 'folded']);
    let segments;
    try { segments = window.viewport?.segments; } catch { /* Access may be restricted. */ }
    const mode = media('display-mode', ['standalone', 'browser', 'minimal-ui', 'fullscreen', 'window-controls-overlay']);
    const standalone = navigator.standalone;
    return {
      'Display and viewport': {
        'Screen': size(screen.width, screen.height),
        'Layout viewport': size(innerWidth, innerHeight),
        'Visual viewport': vv ? size(vv.width, vv.height) : unavailable,
        'Visual offset from top': vv ? number(vv.offsetTop) + ' px' : unavailable,
        'Visual scale': vv ? number(vv.scale) : unavailable,
        'Keyboard reduction': vv ? number(innerHeight - vv.height) + ' px' : unavailable,
        'Device pixel ratio': number(window.devicePixelRatio),
        'Orientation': orientation?.type ?? unavailable,
        'Orientation angle': orientation ? number(orientation.angle) + '°' : unavailable,
        'Viewport aspect ratio (W/H)': number(innerWidth / innerHeight),
        'Safe area (top, right, bottom, left)': insets ? [insets.paddingTop, insets.paddingRight, insets.paddingBottom, insets.paddingLeft].join(', ') : unavailable,
      },
      'Layout in use': {
        'Profile': layout.profile,
        'Reason': layout.why.join('\n'),
        'Width band': widthBand(innerWidth),
        'Workspace configuration': document.querySelector('.ws') ? 'IDE workspace' : 'Single view',
        'Layout override': layouts[layout.override],
        'Foldable rail': layout.prefs.rail === 'left' ? 'Left' : 'Right',
      },
      'Fold and segments': {
        'Device Posture API': navigator.devicePosture ? 'Available' : unavailable,
        'Reported posture': navigator.devicePosture?.type ?? unavailable,
        'Posture media query': posture ?? 'No match',
        'Viewport Segments API': window.viewport && 'segments' in window.viewport ? 'Available' : unavailable,
        'Horizontal segments (media query)': horizontal ?? 'No match',
        'Vertical segments (media query)': vertical ?? 'No match',
        'Segment count': segments?.length ?? (horizontal && vertical ? horizontal * vertical : unavailable),
        'Rectangles (x, y · width × height)': segments?.length ? Array.from(segments, r => `${number(r.x)}, ${number(r.y)} · ${size(r.width, r.height)}`).join('\n') : unavailable,
      },
      'Browser and input': {
        'Presentation': standalone || mode === 'standalone' ? 'Standalone PWA' : mode === 'browser' ? 'Browser' : mode ?? unavailable,
        'Display mode': mode ?? 'No match',
        'navigator.standalone': standalone === undefined ? unavailable : String(standalone),
        'Maximum touch points': navigator.maxTouchPoints ?? unavailable,
        'Primary pointer': media('pointer', ['fine', 'coarse', 'none']) ?? 'No match',
        'Primary hover': media('hover', ['hover', 'none']) ?? 'No match',
      },
    };
  }

  function field(id, label, values) {
    const options = Object.entries(values).map(([v, name]) => `<option value="${v}">${name}</option>`).join('');
    return `<label class="ff"><span class="fl">${label}</span><select id="${id}">${options}</select></label>`;
  }

  let template;
  function view() {
    queueMicrotask(refresh);
    if (template) return template;
    // Keep the router's HTML stable across polls. Fill readings after the probe mounts.
    const sections = Object.entries(readings(null)).map(([title, rows]) => {
      const cells = Object.keys(rows).map(label => {
        const keyboard = label === 'Keyboard reduction' ? '<input aria-label="Test the software keyboard" placeholder="Test keyboard" autocomplete="off">' : '';
        return `<tr><td>${esc(label)}</td><td><span class="mono" data-reading="${esc(label)}"></span>${keyboard}</td></tr>`;
      }).join('');
      return `<section class="panel"><h2>${title}</h2><table class="t" aria-label="${title}"><tbody>${cells}</tbody></table></section>`;
    }).join('');
    template = `<div id="device-info"><i aria-hidden="true" class="device-probe"></i>
      <div class="head"><div><h1>Device info</h1><div class="sub">Measured on this device; nothing is sent anywhere</div></div><div class="grow"></div><button class="btn" id="device-copy">${ic('copy', 16)} Copy report</button></div>
      <div class="device-grid"><section class="panel csform"><h2>Layout preferences</h2>
        ${field('device-layout', 'Layout', layouts)}${field('device-rail', 'Foldable rail position', { right: 'Right', left: 'Left' })}
        <span class="fh">These preferences apply to this device only.</span></section>${sections}</div></div>`;
    return template;
  }

  let frame = 0;
  function schedule() {
    if (!frame && document.getElementById('device-info')) frame = requestAnimationFrame(() => {
      frame = 0;
      refresh();
    });
  }

  function refresh() {
    const page = document.getElementById('device-info');
    if (!page) return;
    const values = Object.assign({}, ...Object.values(readings(page.querySelector('.device-probe'))));
    for (const cell of page.querySelectorAll('[data-reading]')) {
      const value = String(values[cell.dataset.reading]);
      if (cell.textContent !== value) cell.textContent = value;
    }
    page.querySelector('#device-layout').value = LAYOUT.current.override;
    page.querySelector('#device-rail').value = LAYOUT.current.prefs.rail === 'left' ? 'left' : 'right';
  }

  async function copyReport(page) {
    const sections = Object.entries(readings(page.querySelector('.device-probe'))).map(([title, rows]) =>
      [title, ...Object.entries(rows).map(([label, value]) => `${label}: ${value}`)].join('\n'));
    const report = ['Dandori device info', ...sections].join('\n\n');
    try {
      await navigator.clipboard.writeText(report);
    } catch {
      const input = document.createElement('textarea');
      const previous = document.activeElement;
      input.value = report;
      input.readOnly = true;
      input.style.position = 'fixed';
      page.append(input);
      try {
        input.focus({ preventScroll: true });
        input.select();
        if (!document.execCommand('copy')) throw new Error('Clipboard unavailable');
      } catch { toast('Could not copy the device report', true); return; }
      finally { input.remove(); previous?.focus({ preventScroll: true }); }
    }
    toast('Device report copied');
  }

  document.addEventListener('click', event => {
    const button = event.target.closest('#device-copy');
    if (button) copyReport(button.closest('#device-info'));
  });
  document.addEventListener('change', ({ target }) => {
    if (target.id === 'device-layout') LAYOUT.setOverride(target.value);
    if (target.id === 'device-rail') LAYOUT.setPrefs({ rail: target.value });
  });
  window.addEventListener('resize', schedule);
  window.visualViewport?.addEventListener('resize', schedule);
  window.visualViewport?.addEventListener('scroll', schedule);
  screen.orientation?.addEventListener('change', schedule);
  navigator.devicePosture?.addEventListener('change', schedule);
  LAYOUT.on(schedule);
  window.DEVICE = { view };
})();
