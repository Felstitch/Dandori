// Device page interaction checks. Run against a sandbox with npx electron scripts/_qa/device.js <port>.
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const { setTimeout: wait } = require('node:timers/promises');

const port = Number(process.argv.at(-1));
assert(Number.isInteger(port) && port > 0 && port <= 65535 && ![4317, 4319].includes(port), 'Pass a sandbox port');
app.setPath('userData', path.join(os.tmpdir(), 'dandori-device-qa'));

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    show: false, width: 669, height: 902,
    webPreferences: { offscreen: true, backgroundThrottling: false, partition: 'device-test' },
  });
  const run = script => win.webContents.executeJavaScript(script, true);
  const read = label => run(`document.querySelector('[data-reading="${label}"]')?.textContent`);
  async function expectReading(label, expected) {
    for (let i = 0; i < 50; i++) {
      if (await read(label) === expected) return;
      await wait(100);
    }
    assert.equal(await read(label), expected, label);
  }
  const select = (id, value) => run(`(() => {
    const field = document.getElementById('${id}');
    field.value = '${value}';
    field.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);

  const url = `http://localhost:${port}/#/device`;
  await win.loadURL(url);
  await expectReading('Layout override', 'Automatic');
  for (const [value, label] of Object.entries({ phone: 'Standard phone', foldable: 'Foldable', tablet: 'Tablet', desktop: 'Desktop', auto: 'Automatic' })) {
    await select('device-layout', value);
    await expectReading('Layout override', label);
    await expectReading('Profile', await run('LAYOUT.current.profile'));
  }
  await select('device-rail', 'left');
  await win.loadURL(url);
  await expectReading('Foldable rail', 'Left');
  assert.equal(await run("document.getElementById('device-rail').value"), 'left');

  await run(`window.testCell = document.querySelector('[data-reading="Visual viewport"]');
    Object.defineProperty(visualViewport, 'height', { value: innerHeight - 250 });
    visualViewport.dispatchEvent(new Event('resize'));
    Object.defineProperty(visualViewport, 'offsetTop', { value: 35 });
    visualViewport.dispatchEvent(new Event('scroll'));`);
  await expectReading('Keyboard reduction', '250 px');
  await expectReading('Visual offset from top', '35 px');
  assert(await run(`testCell === document.querySelector('[data-reading="Visual viewport"]')`));

  // Capture both copy paths in memory so QA preserves the user's clipboard.
  await run(`Object.defineProperty(navigator, 'clipboard', { value: { writeText: async text => { window.testReport = text; } } });
    document.getElementById('device-copy').click();`);
  const report = await run('testReport');
  assert(report.includes('Keyboard reduction: 250 px'));
  assert(report.includes('Foldable rail: Left'));
  await run(`navigator.clipboard.writeText = async () => { throw new Error('denied'); };
    document.execCommand = command => { window.testFallback = command === 'copy' && document.activeElement.value; return true; };
    document.getElementById('device-copy').click();`);
  assert.equal(await run('testFallback'), report);
  assert.equal(await run("!!document.querySelector('#device-info textarea')"), false);

  await run(`Object.defineProperty(window.viewport, 'segments', { value: [{ x:0, y:0, width:300, height:800 }, { x:330, y:0, width:300, height:800 }] });
    Object.defineProperty(navigator.devicePosture, 'type', { value: 'folded' });
    navigator.devicePosture.dispatchEvent(new Event('change'));`);
  await expectReading('Reported posture', 'folded');
  await expectReading('Segment count', '2');
  assert.match(await read('Rectangles (x, y · width × height)'), /330, 0/);
  await run(`Object.defineProperty(window, 'visualViewport', { value: undefined });
    Object.defineProperty(window, 'viewport', { value: undefined });
    Object.defineProperty(navigator, 'devicePosture', { value: undefined });
    window.dispatchEvent(new Event('resize'));`);
  await expectReading('Visual viewport', 'Unavailable');
  await expectReading('Reported posture', 'Unavailable');
  await expectReading('Viewport Segments API', 'Unavailable');
  console.log('Device diagnostics, copy report and layout preferences passed.');
  app.exit();
}).catch(error => { console.error(error); app.exit(1); });
