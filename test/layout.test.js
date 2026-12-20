// layout profiles for the foldable test matrix (docs/plans/foldable-duo.md, section 25)
const test = require('node:test'); const assert = require('node:assert'); const fs = require('fs'); const vm = require('vm');
function load() {
  const cls = new Set(); const mm = () => ({ matches: false, addEventListener() {} });
  const win = { innerWidth: 390, innerHeight: 844, matchMedia: mm, addEventListener() {}, requestAnimationFrame: f => f(), cancelAnimationFrame() {}, localStorage: {},
    document: { documentElement: { classList: { toggle: (c, on) => on ? cls.add(c) : cls.delete(c), add: c => cls.add(c), remove: c => cls.delete(c), contains: c => cls.has(c), [Symbol.iterator]: () => cls[Symbol.iterator]() } }, addEventListener() {}, activeElement: null }, navigator: {}, console };
  win.window = win; win.globalThis = win;
  vm.runInNewContext(fs.readFileSync(__dirname + '/../public/layout.js', 'utf8'), win);
  return win.LAYOUT;
}
const L = load();
const touch = (w, h, o) => L.classify(w, h, { coarse: true, override: o }).profile;
const mouse = (w, h, o) => L.classify(w, h, { coarse: false, override: o }).profile;
const cases = [
  ['folded portrait 382x580', touch(382, 580), 'lay-rail'], ['folded portrait 382x618', touch(382, 618), 'lay-rail'],
  ['folded landscape 594x368', touch(594, 368), 'lay-rail'], ['folded landscape 594x406', touch(594, 406), 'lay-rail'],
  ['unfolded portrait 669x867', touch(669, 867), 'lay-wide'], ['unfolded portrait 669x902', touch(669, 902), 'lay-wide'],
  ['unfolded landscape 951x585', touch(951, 585), 'lay-wide-land'], ['unfolded landscape 951x620', touch(951, 620), 'lay-wide-land'],
  ['two Safari windows 385x571', touch(385, 571), 'lay-rail'],
  ['standard phone 390x844', touch(390, 844), 'lay-compact'], ['small phone 360x780', touch(360, 780), 'lay-compact'],
  ['phone landscape 844x390', touch(844, 390), 'lay-rail'], ['tablet portrait 768x1024', touch(768, 1024), 'lay-wide'],
  ['tablet landscape 1180x820', touch(1180, 820), 'lay-desktop'], ['desktop 1440x900', mouse(1440, 900), 'lay-desktop'],
  ['narrow desktop window 1000x800 (mouse)', mouse(1000, 800), 'lay-desktop'], ['desktop window 700x900 (mouse)', mouse(700, 900), 'lay-wide'],
  ['override phone on the unfolded Duo', touch(669, 867, 'phone'), 'lay-compact'], ['override foldable on a tall phone', touch(390, 844, 'foldable'), 'lay-rail'],
  ['override desktop on the unfolded Duo', touch(951, 585, 'desktop'), 'lay-desktop'], ['override tablet portrait', touch(382, 618, 'tablet'), 'lay-wide'],
];
for (const [name, got, want] of cases) test(name, () => assert.strictEqual(got, want));
