// The arena canvas is created with preserveDrawingBuffer: true so evidence capture can read pixels.
// That means a frame that skips gl.clear paints over the previous one: the moving arm leaves a smear.
// A comment once swallowed the clear call (it sat after `//` on the same line), and no test noticed.
// This runs the real renderer against a recording fake WebGL context and checks every frame clears.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../../brainsnn-r3f-app/public/arena/arena-3d.js', import.meta.url), 'utf8');
const COLOR = 0x4000, DEPTH = 0x100;

function recordingGL(calls) {
  const constants = { COLOR_BUFFER_BIT: COLOR, DEPTH_BUFFER_BIT: DEPTH };
  return new Proxy({}, {
    get(_, name) {
      if (typeof name !== 'string') return undefined;
      if (name in constants) return constants[name];
      if (/^[A-Z0-9_]+$/.test(name)) return 1;
      return (...args) => {
        calls.push([name, ...args]);
        if (/^get(Shader|Program)Parameter$/.test(name)) return true;
        if (/^get(Attrib|Uniform)Location$/.test(name)) return name === 'getAttribLocation' ? 0 : {};
        if (/^create/.test(name)) return {};
        if (/InfoLog$/.test(name)) return '';
        return undefined;
      };
    },
  });
}

test('arena-3d clears colour and depth on every frame', () => {
  // arena-3d.js is a classic script that binds BrainArena3D to globalThis; a VM context is that global.
  const context = vm.createContext({ devicePixelRatio: 1 });
  vm.runInContext(source, context, { filename: 'arena-3d.js' });
  const arena = context.BrainArena3D;
  assert.ok(arena?.render && arena?.create, 'arena-3d.js exposes BrainArena3D.render and create');

  const calls = [];
  const gl = recordingGL(calls);
  const canvas = { clientWidth: 640, clientHeight: 400, width: 0, height: 0, getContext: () => gl };
  const state = arena.create(42);

  for (let frame = 0; frame < 3; frame++) {
    const before = calls.length;
    const result = arena.render(canvas, state, { yaw: -0.95 + frame * 0.3 });
    assert.equal(result?.ok, true, `frame ${frame} renders (${result?.reason || ''})`);
    const frameCalls = calls.slice(before);
    const clears = frameCalls.filter(([name]) => name === 'clear');
    assert.ok(clears.length >= 1, `frame ${frame} calls gl.clear`);
    assert.equal(clears[0][1] & COLOR, COLOR, `frame ${frame} clears the colour buffer`);
    assert.equal(clears[0][1] & DEPTH, DEPTH, `frame ${frame} clears the depth buffer`);
    const firstDraw = frameCalls.findIndex(([name]) => name === 'drawArrays' || name === 'drawElements');
    const firstClear = frameCalls.findIndex(([name]) => name === 'clear');
    assert.ok(firstDraw < 0 || firstClear < firstDraw, `frame ${frame} clears before it draws`);
  }
});

test('no statement hides behind a line comment in the arena renderer', () => {
  // The original bug: `// comment gl.clear(...)`. Flag any comment that ends in what looks like a GL call.
  const hidden = source.split('\n').filter(line => /\/\/[^'"\n]*\bgl\.[a-zA-Z]+\([^)]*\)\s*;?\s*$/.test(line));
  assert.deepEqual(hidden, [], 'move GL calls out of comments');
});

