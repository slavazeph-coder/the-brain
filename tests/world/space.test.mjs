import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { readSpace, writeSpace, clearSpace, handOff, describeSpace, isMap, onSpace, SPACE_KEY, SAVED_KEY, HANDOFF_KEY, SPACE_EVENT } from '../../brainsnn-r3f-app/public/world/space.mjs';
import { barParts } from '../../brainsnn-r3f-app/public/world/space-bar.mjs';
import { siteTools, classifyTools } from '../../brainsnn-r3f-app/public/world/playground-catalog.mjs';
import { chapters } from '../../brainsnn-r3f-app/public/world/showcase-features.mjs';
import { LEVELS, roomFor, encodeChallenge, decodeChallenge } from '../../brainsnn-r3f-app/public/world/game-core.mjs';

const PUBLIC = new URL('../../brainsnn-r3f-app/public/', import.meta.url);

class Store {
  constructor(entries = {}) { this.map = new Map(Object.entries(entries)); }
  getItem(key) { return this.map.has(key) ? this.map.get(key) : null; }
  setItem(key, value) { this.map.set(key, String(value)); }
  removeItem(key) { this.map.delete(key); }
}
function fakeWindow(pathname = '/world/autonomy.html') {
  const listeners = new Map();
  const win = {
    location: { pathname, href: `https://www.brainsnn.com${pathname}` },
    CustomEvent: class { constructor(type, init = {}) { this.type = type; this.detail = init.detail; } },
    addEventListener(type, fn) { listeners.set(type, [...(listeners.get(type) || []), fn]); },
    removeEventListener(type, fn) { listeners.set(type, (listeners.get(type) || []).filter(f => f !== fn)); },
    dispatchEvent(event) { for (const fn of listeners.get(event.type) || []) fn(event); return true; },
  };
  win.parent = win;
  return win;
}
const room = (name = 'Shop storeroom', provenance = 'own') => ({ schema: 'brainsnn.world.v1', name, width: 12, depth: 8, provenance, objects: [{ id: 'a', name: 'Rack', x: 1, z: 1, w: 1, d: 1, h: 2 }] });

test('a tab has one space: written by the Workspace, read by every tool, never the media', () => {
  const session = new Store(), local = new Store(), win = fakeWindow();
  assert.equal(readSpace({ session, local, win }), null);
  assert.ok(writeSpace(room(), { session, win, now: Date.UTC(2026, 11, 7) }));
  const space = readSpace({ session, local, win });
  assert.equal(space.name, 'Shop storeroom');
  assert.equal(space.source, 'workspace');
  assert.equal(space.updatedAt, '2026-12-07T00:00:00.000Z');
  assert.deepEqual(Object.keys(JSON.parse(session.getItem(SPACE_KEY))).sort(), ['schema', 'source', 'updatedAt', 'world']);
  assert.equal(local.getItem(SPACE_KEY), null, 'the current space is tab-scoped, not kept in localStorage');
  clearSpace({ session, win });
  assert.equal(readSpace({ session, local, win }), null);
});

test('only maps become the space, and an oversized map leaves the old space in place', () => {
  const session = new Store(), win = fakeWindow();
  for (const bad of [null, {}, { schema: 'other', objects: [], width: 1, depth: 1 }, { ...room(), width: 0 }, { ...room(), objects: 'x' }]) {
    assert.equal(isMap(bad), false);
    assert.equal(writeSpace(bad, { session, win }), false);
  }
  writeSpace(room('Kept'), { session, win });
  const huge = { ...room('Huge'), note: 'x'.repeat(1_100_000) };
  assert.equal(writeSpace(huge, { session, win }), false);
  assert.equal(readSpace({ session, local: new Store(), win }).name, 'Kept');
});

test('without a tab space, the map saved in the Workspace is the space; the tab space wins over it', () => {
  const session = new Store(), local = new Store({ [SAVED_KEY]: JSON.stringify(room('Saved floor')) }), win = fakeWindow();
  assert.deepEqual([readSpace({ session, local, win }).name, readSpace({ session, local, win }).source], ['Saved floor', 'saved']);
  writeSpace(room('Open now'), { session, win });
  assert.equal(readSpace({ session, local, win }).name, 'Open now');
  local.setItem(SAVED_KEY, '{not json');
  clearSpace({ session, win });
  assert.equal(readSpace({ session, local, win }), null);
});

test('inside the Workspace tool frame the Workspace map is read live', () => {
  const win = fakeWindow(), frame = {};
  const parent = { brainsnnWorkspace: { exportFactoryMap: () => room('Live map') }, document: { getElementById: id => (id === 'studio-workbench-frame' ? frame : null) } };
  win.parent = parent; frame.contentWindow = win;
  const session = new Store();
  writeSpace(room('Older tab copy'), { session, win });
  const space = readSpace({ session, local: new Store(), win });
  assert.deepEqual([space.name, space.live], ['Live map', true]);
  frame.contentWindow = {};  // another frame: not the workbench, so the tab space is used
  assert.equal(readSpace({ session, local: new Store(), win }).name, 'Older tab copy');
});

test('a handoff reaches only the page it was meant for, once, within a minute', () => {
  const opener = new Store(), local = new Store(), now = 1_000_000;
  writeSpace(room('Handed over'), { session: opener, win: fakeWindow('/world/') });
  assert.ok(handOff('/world/shelf-inventory.html?x=1', { session: opener, local, win: fakeWindow('/world/'), now }));
  const other = new Store();
  assert.equal(readSpace({ session: other, local, win: fakeWindow('/world/autonomy.html'), now }), null, 'another page does not take it');
  assert.ok(local.getItem(HANDOFF_KEY));
  const target = new Store();
  assert.equal(readSpace({ session: target, local, win: fakeWindow('/world/shelf-inventory.html'), now: now + 5000 }).name, 'Handed over');
  assert.equal(local.getItem(HANDOFF_KEY), null, 'taken once, then deleted');
  handOff('/world/shelf-inventory.html', { session: opener, local, win: fakeWindow('/world/'), now });
  assert.equal(readSpace({ session: new Store(), local, win: fakeWindow('/world/shelf-inventory.html'), now: now + 61_000 }), null, 'expired');
  assert.equal(local.getItem(HANDOFF_KEY), null, 'an expired handoff is removed by any reader');
  assert.equal(handOff('/world/', { session: new Store(), local, now }), false, 'nothing to hand off');
});

test('onSpace hears this page and other frames, and stops when asked', () => {
  const session = new Store(), win = fakeWindow();
  const seen = [];
  globalThis.window = win; globalThis.sessionStorage = session;
  try {
    const stop = onSpace(space => seen.push(space?.name ?? null), { win });
    writeSpace(room('First'), { session, win });
    win.dispatchEvent({ type: 'storage', key: 'unrelated' });
    win.dispatchEvent({ type: 'storage', key: SPACE_KEY });
    stop();
    writeSpace(room('After stop'), { session, win });
    assert.deepEqual(seen, ['First', 'First']);
    assert.equal(SPACE_EVENT, 'brainsnn:space');
  } finally { delete globalThis.window; delete globalThis.sessionStorage; }
});

test('the space bar says what the space is and whether this tool can use it', () => {
  assert.deepEqual(describeSpace({ world: room('Shop', 'authored'), name: 'Shop', label: 'open in the Workspace' }),
    { name: 'Shop', size: '12 × 8 m', objects: '1 object', example: true, source: 'open in the Workspace' });
  const uses = barParts({ world: room(), name: 'Shop storeroom', label: 'open in the Workspace' }, 'uses');
  assert.equal(uses.use, true);
  assert.match(uses.detail, /12 × 8 m · 1 object · open in the Workspace\. This tool can use it\./u);
  assert.match(barParts({ world: room(), name: 'x', label: 'saved in this browser' }, 'own').detail, /uses its own example/u);
  assert.equal(barParts(null, 'uses').use, false);
  assert.equal(barParts(null, 'own').link, 'Open the Workspace');
});

test('apps that do not use floor maps show the same bar with their own name, and nothing about the space', () => {
  const withSpace = barParts({ world: room(), name: 'Shop storeroom', label: 'open in the Workspace' }, 'app', 'Agent Lab');
  assert.deepEqual(withSpace, { app: 'Agent Lab', link: 'Back to the Workspace', use: false });
  assert.deepEqual(barParts(null, 'app', 'Creative Engine'), { app: 'Creative Engine', link: 'Back to the Workspace', use: false });
  assert.equal(barParts(null, 'app', '  ').app, 'BrainSNN');
});

test('the React apps open with that bar: Agent Lab, the Creative Engine and the photo and video studio', async () => {
  const SRC = new URL('../../brainsnn-r3f-app/src/', import.meta.url);
  const hook = await readFile(new URL('app/useWorkspaceBar.js', SRC), 'utf8');
  assert.match(hook, /const BAR_MODULE = '\/world\/space-bar\.mjs'/u, 'one copy of the bar: the static file the tool pages load');
  assert.match(hook, /mountSpaceBar\(\{ mode: 'app', app \}\)/u);
  assert.match(hook, /unmountSpaceBar/u, 'leaving the app removes its bar');
  for (const [file, app] of [['features/agent-lab/AgentLabHome.jsx', 'Agent Lab'], ['app/AnalyzerApp.jsx', 'Creative Engine'], ['app/WorldScan.jsx', 'Photo and video studio']]) {
    const source = await readFile(new URL(file, SRC), 'utf8');
    assert.ok(source.includes(`useWorkspaceBar('${app}')`), `${file} shows the bar as ${app}`);
  }
  const scan = await readFile(new URL('app/WorldScan.jsx', SRC), 'utf8');
  assert.doesNotMatch(scan, /<PublicNav/u, 'the studio is a tool: the bar replaces the site header, as on the tool pages');
  const catalog = siteTools.find(t => t.slug === 'photo-video-studio');
  assert.equal(catalog?.label, 'Photo and video studio', 'one name for the tool in the bar, the menus and the Workspace');
});

test('every standalone tool page in the Workspace shows the space bar; exactly the floor-map tools can use the space', async () => {
  const tools = classifyTools(chapters).filter(t => t.target.startsWith('/'));
  const pages = new Map();
  for (const t of tools) {
    let path = t.target.split(/[?#]/u)[0];
    if (path.endsWith('/')) path += 'index.html';
    if (!/\.html$/u.test(path)) continue;  // React routes
    pages.set(path, t.slug);
  }
  const modes = {};
  for (const path of pages.keys()) {
    const html = await readFile(new URL(path.slice(1), PUBLIC), 'utf8');
    // The two games bring their own rooms and arenas, so neither shows the bar.
    if (path === '/world/game.html' || path === '/world/wire.html') { assert.doesNotMatch(html, /space-bar\.mjs/u, `${path}: a game makes its own rooms; it does not show the bar`); continue; }
    const tag = html.match(/<script type="module" src="\/world\/space-bar\.mjs" data-space="(uses|own)"><\/script>/u);
    assert.ok(tag, `${path} is missing the space bar`);
    modes[path] = tag[1];
  }
  assert.deepEqual(Object.keys(modes).filter(p => modes[p] === 'uses').sort(), ['/arena/index.html', '/connect/replay/index.html', '/platform/index.html', '/world/autonomy.html', '/world/engine.html', '/world/engineering-lab.html', '/world/factory-line.html', '/world/fleet-learning.html', '/world/shelf-inventory.html', '/world/site-rehearsal.html', '/world/spatial-intent.html', '/world/spatial-knowledge.html']);
  assert.ok(Object.keys(modes).length >= 30);
});

test('the robot game is in the Workspace, and its room links open only authored rooms with legal moves', () => {
  const game = siteTools.find(t => t.slug === 'robot-game');
  assert.equal(game?.target, '/world/game.html');
  const level = LEVELS.find(l => l.movable?.length);
  const world = roomFor(level, { [level.movable[0]]: { x: 0.5, z: 0.5 } });
  const code = encodeChallenge(level, world, 7.8);
  const back = decodeChallenge(code);
  assert.equal(back.level.id, level.id);
  assert.deepEqual(roomFor(back.level, back.moves), world);
  assert.equal(decodeChallenge(Buffer.from(JSON.stringify({ v: 1, l: level.id, m: [['not-movable', 1, 1]] })).toString('base64url')), null);
  assert.equal(decodeChallenge(Buffer.from(JSON.stringify({ v: 1, l: 'own-room', m: [] })).toString('base64url')), null);
});

test('the Workspace opens offline with the space: its files are in the shell cache', async () => {
  const sw = await readFile(new URL('world/sw.js', PUBLIC), 'utf8');
  for (const file of ['space.mjs', 'space-bar.mjs', 'space-bar.css']) assert.ok(sw.includes(`'./${file}'`), file);
});
