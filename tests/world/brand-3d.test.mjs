// One look for every 3D view (src/lib/brand3d.js). The public copy used by raw-WebGL viewers must stay identical, and
// every renderer must take its background and pixel-ratio policy from the shared module, not a private constant.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { BRAND_3D, rgb01, hexNumber, pixelRatio, whenVisible } from '../../brainsnn-r3f-app/src/lib/brand3d.js';

const app = new URL('../../brainsnn-r3f-app/', import.meta.url);
const read = path => readFileSync(new URL(path, app), 'utf8');

test('the public copy of the 3D look is identical to the source', () => {
  assert.equal(read('public/brand/brand-3d.mjs'), read('src/lib/brand3d.js'),
    'Copy src/lib/brand3d.js to public/brand/brand-3d.mjs');
});

test('3D colours come from the brand tokens', () => {
  const css = read('public/brand/brand.css');
  assert.match(css, new RegExp(`--b-dark-accent:\\s*${BRAND_3D.accent}`, 'i'), 'accent matches brand.css');
  assert.match(css, new RegExp(`--b-violet:\\s*${BRAND_3D.violet}`, 'i'), 'violet matches brand.css');
  assert.deepEqual(rgb01('#ff8000').map(v => +v.toFixed(3)), [1, 0.502, 0]);
  assert.equal(hexNumber('#68eaff'), 0x68eaff);
});

test('pixel ratio is capped at 2 on desktop and 1.5 on touch', () => {
  const win = (dpr, coarse) => ({ devicePixelRatio: dpr, matchMedia: q => ({ matches: coarse && q.includes('coarse') }) });
  assert.equal(pixelRatio(win(3, false)), 2);
  assert.equal(pixelRatio(win(3, true)), 1.5);
  assert.equal(pixelRatio(win(1, false)), 1);
});

test('whenVisible reports hidden tabs and off-screen canvases once per change', () => {
  const listeners = {}; const doc = { hidden: false, addEventListener: (t, f) => { listeners[t] = f; }, removeEventListener: () => {} };
  let io; class IO { constructor(cb) { io = cb; } observe() {} disconnect() {} }
  const seen = [];
  const stop = whenVisible({}, v => seen.push(v), { document: doc, IntersectionObserver: IO });
  io([{ isIntersecting: false }]); io([{ isIntersecting: false }]); io([{ isIntersecting: true }]);
  doc.hidden = true; listeners.visibilitychange();
  stop();
  assert.deepEqual(seen, [true, false, true, false]);
});

test('every renderer uses the shared background and pixel-ratio policy', () => {
  const bundled = ['src/world/twin-renderer.js', 'src/world/room-renderer.js', 'src/arena/deformable-renderer.js', 'src/arena/site-renderer.js', 'src/world/robot-task-3d.js', 'src/lab/meshlets/renderer.js'];
  for (const path of bundled) {
    const source = read(path);
    assert.match(source, /from '\.\.\/(\.\.\/)?lib\/brand3d\.js'/, `${path} imports the shared look`);
    assert.doesNotMatch(source, /setClearColor\(0x|scene\.background\s*=\s*new [A-Z.]+Color\(0x|background=new T\.Color\(0x/, `${path} has no private background colour`);
  }
  assert.match(read('public/world/visual-viewer.mjs'), /from '\.\.\/brand\/brand-3d\.mjs'/);
  const [r, g, b] = rgb01(BRAND_3D.dark.background);
  const arena = read('public/arena/arena-3d.js').match(/gl\.clearColor\(([\d.]+),\s*([\d.]+),\s*([\d.]+),/);
  assert.ok(arena, 'arena-3d.js clears with literal numbers (classic script)');
  [r, g, b].forEach((v, i) => assert.ok(Math.abs(Number(arena[i + 1]) - v) < 0.002, `arena-3d.js channel ${i} matches the brand background`));
});
