import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { chapters } from '../../brainsnn-r3f-app/public/world/showcase-features.mjs';
import { CHAPTER_ICONS, CHAPTER_SHORT, accessTone, featurePlace, isWorkbenchPage, searchFeatures } from '../../brainsnn-r3f-app/public/world/studio.mjs';

const directory = new URL('../../brainsnn-r3f-app/public/world/', import.meta.url);
const read = name => readFile(new URL(name, directory), 'utf8');
const features = chapters.flatMap(chapter => chapter.features);

test('every chapter has a picture and a short visible name for the studio bar', () => {
  for (const chapter of chapters) {
    assert.match(CHAPTER_ICONS[chapter.id] || '', /^<svg [^>]*aria-hidden="true"/u, chapter.id);
    assert.ok(CHAPTER_SHORT[chapter.id]?.trim(), chapter.id);
    assert.ok(CHAPTER_SHORT[chapter.id].length <= 14, CHAPTER_SHORT[chapter.id]);
  }
});

test('every separate tool page opens in the workbench; nothing else does', () => {
  const pages = features.filter(({ target }) => target.startsWith('/'));
  assert.ok(pages.length >= 12, 'the showcase lists the separate World Builder pages and the Arena');
  for (const { target } of pages) {
    assert.equal(isWorkbenchPage(target), true, target);
    assert.equal(featurePlace(target), 'workbench', target);
  }
  for (const { target } of features.filter(({ target }) => !target.startsWith('/'))) {
    assert.equal(isWorkbenchPage(target), false, target);
  }
  for (const goal of ['', '?goal=play', '?goal=room', '?goal=bim', '?goal=robot']) {
    assert.equal(isWorkbenchPage('/scan' + goal), true);
  }
  for (const other of ['/scan?token=private', '/scan?goal=play&token=private', '/scan?goal=unknown', '/scan#handoff=private']) {
    assert.equal(isWorkbenchPage(other), false);
  }
  // The playground itself, other sites and unsafe shapes never load in the workbench.
  for (const target of ['/world/index.html', '/world/index.html#workspace', 'https://example.com/world/a.html', '//evil.test/world/a.html',
    '/world/../server.ts', '/world/a.html?x=1', 'javascript:alert(1)', '/arena/other.html']) {
    assert.equal(isWorkbenchPage(target), false, target);
  }
  assert.equal(featurePlace('#showroom'), 'showroom');
  assert.equal(featurePlace('tab:world'), 'world');
});

test('search finds tools by any word and needs every word to match', () => {
  const total = features.length;
  assert.equal(searchFeatures(chapters, '').length, total);
  assert.equal(searchFeatures(chapters, '   ').length, total);
  const drawing = searchFeatures(chapters, 'drawings');
  assert.ok(drawing.length >= 1 && drawing.every(({ feature, chapter }) =>
    `${feature.label} ${feature.detail} ${feature.access} ${chapter.label} ${chapter.title}`.toLowerCase().includes('drawings')));
  assert.ok(searchFeatures(chapters, 'ROBOT route').length >= 1, 'search ignores case');
  assert.equal(searchFeatures(chapters, 'route zzzznothing').length, 0);
});

test('access notes fall into four plain tones', () => {
  const tones = new Set(features.map(({ access }) => accessTone(access)));
  for (const tone of tones) assert.ok(['example', 'preview', 'needs', 'ready'].includes(tone), tone);
  assert.equal(accessTone('Preview · on this device'), 'preview');
  assert.equal(accessTone('Needs setup'), 'needs');
  assert.equal(accessTone('Has an example'), 'example');
  assert.equal(accessTone('On this device'), 'ready');
});

test('the playground page carries the studio, its workbench and the offline shell', async () => {
  const [page, app, shell, css] = await Promise.all([read('index.html'), read('app.mjs'), read('sw.js'), read('studio.css')]);
  for (const id of ['studio', 'studio-sticky', 'studio-bar', 'studio-home', 'studio-chapters', 'studio-search-open', 'studio-panel',
    'studio-workbench', 'studio-workbench-title', 'studio-workbench-close', 'studio-workbench-tab', 'studio-workbench-frame', 'studio-main']) {
    assert.ok(page.includes(`id="${id}"`), id);
  }
  assert.match(page, /<link rel="stylesheet" href="\.\/studio\.css">/u);
  // The studio wraps the world and everything after it, and the bar comes before the workspace in reading order.
  const order = ['<section class="hero">', 'id="studio-bar"', 'id="studio-workbench"', 'id="showroom"', 'id="workspace"', 'id="showcase"', 'id="systems"', 'data-site-footer'];
  const positions = order.map(marker => page.indexOf(marker));
  assert.ok(positions.every(position => position >= 0), JSON.stringify(positions));
  assert.deepEqual([...positions].sort((a, b) => a - b), positions);
  assert.match(app, /mountStudioBar\(/u);
  assert.match(app, /openPage:\(feature,chapter,origin\)=>workbench\.show/u);
  for (const name of ['studio.mjs', 'studio.css']) assert.ok(shell.includes(`'./${name}'`), name);
  // No visible studio text below the playground's 13 px floor.
  for (const [, size] of css.matchAll(/font(?:-size)?:[^;}]*?\b(\d+(?:\.\d+)?)px/gu)) assert.ok(Number(size) >= 13, size + 'px');
});

test('each chapter opens on two core tools, a dozen in all, and every core name is a real tool', async () => {
  const { coreTools } = await import('../../brainsnn-r3f-app/public/world/showcase-features.mjs');
  assert.deepEqual(Object.keys(coreTools).sort(), chapters.map(chapter => chapter.id).sort());
  for (const chapter of chapters) {
    const core = chapter.features.filter(feature => feature.core).map(feature => feature.label);
    assert.deepEqual(core.sort(), [...coreTools[chapter.id]].sort(), chapter.id);
    assert.equal(core.length, 2, chapter.id);
  }
  assert.equal(features.filter(feature => feature.core).length, 12);
  // Search ignores the split: every tool stays findable.
  assert.equal(searchFeatures(chapters, '').length, features.length);
});

test('the workspace groups every tool into platform, applications, developers and labs without losing any', async () => {
  const { AREAS, siteTools, classifyTools, workspaceChapters, PLAYGROUND_PAGES, isPlaygroundRoute, findToolBySlug, slugify, areaFromQuery } = await import('../../brainsnn-r3f-app/public/world/playground-catalog.mjs');
  // Buyer order: the two commercial applications first, then the platform, developers and labs.
  assert.deepEqual(AREAS.map(area => area.short), ['Renovation', 'Robotics', 'Capture', 'World', 'Save & share', 'Developers', 'Labs']);
  assert.deepEqual([...new Set(AREAS.map(area => area.kind))], ['application', 'platform', 'developer', 'research']);
  const bar = workspaceChapters(chapters);
  for (const area of bar) {
    assert.ok(CHAPTER_ICONS[area.id] && CHAPTER_SHORT[area.id], area.id);
    assert.ok(area.features.length >= 5, area.id);
    const core = area.features.filter(feature => feature.core).length;
    assert.ok(core >= 2 && core < area.features.length, `${area.id} opens on a few core tools: ${core}`);
  }
  // Nothing is lost: every World Builder activity and every site tool sits in exactly one area.
  const listed = bar.flatMap(area => area.features.map(feature => feature.label));
  assert.equal(listed.length, features.length + siteTools.length);
  assert.equal(new Set(listed).size, listed.length, 'no tool is listed twice');
  for (const feature of classifyTools(chapters)) assert.ok(['platform', 'application', 'developer', 'research'].includes(feature.kind), feature.label);
  // The content engine and toys live in Labs, away from the renovation and robotics products.
  const labs = bar.find(area => area.id === 'labs').features.map(feature => feature.target);
  for (const target of ['/app', '/agent-lab', '/toys/defend-the-brain', '/play']) assert.ok(labs.includes(target), target);
  for (const area of bar.filter(area => area.kind === 'application')) {
    assert.ok(!area.features.some(feature => /^\/(?:app|office|agent-lab|toys\/|play$)/u.test(feature.target)), area.id);
  }
  const slugs = siteTools.map(feature => feature.slug);
  assert.equal(new Set(slugs).size, slugs.length, 'slugs are unique');
  for (const feature of siteTools) {
    assert.equal(isWorkbenchPage(feature.target), true, feature.target);
    assert.equal(featurePlace(feature.target), 'workbench', feature.target);
  }
  for (const target of ['/walk/', '/platform/', '/app', '/agent-lab', '/toys/defend-the-brain', '/lab/meshlets/']) assert.ok(PLAYGROUND_PAGES.has(target), target);
  for (const target of ['/', '/world/', '/world/index.html', 'https://example.com/app', '/app?next=https://example.com', '/arena/other.html']) {
    assert.equal(isWorkbenchPage(target), false, target);
  }
  for (const path of ['/app/improve', '/app/history', '/office', '/lab/powder', '/toys/draft-duel', '/walk/', '/platform/', '/arena/gym-pilot.html', '/scan']) assert.equal(isPlaygroundRoute(path), true, path);
  for (const path of ['/', '/world/', '/world/index.html', '/api/world/v1/status', '/app/../server.ts']) assert.equal(isPlaygroundRoute(path), false, path);
  // Deep links: tools by slug, areas by their public name.
  assert.equal(findToolBySlug(bar, 'agent-lab').feature.target, '/agent-lab');
  assert.equal(findToolBySlug(bar, slugify('Review what changed in a building')).feature.target, '/world/asbuilt.html#asbuilt-example');
  for (const bad of ['', 'nope', '../app', 'AGENT-LAB', 'a'.repeat(60)]) assert.equal(findToolBySlug(bar, bad), null, bad);
  assert.equal(areaFromQuery('renovation'), 'building');
  assert.equal(areaFromQuery('robotics'), 'robot');
  assert.equal(areaFromQuery('labs'), 'labs');
  for (const bad of ['', 'admin', 'motion', 'more']) assert.equal(areaFromQuery(bad), null, bad);
});

test('the World Builder page loads the playground catalog and the offline shell keeps it', async () => {
  const [app, shell] = await Promise.all([read('app.mjs'), read('sw.js')]);
  assert.match(app, /from '\.\/playground-catalog\.mjs'/u);
  assert.match(app, /chapters:playgroundChapters/u);
  assert.match(app, /workspaceChapters\(studioChapters\)/u);
  assert.ok(shell.includes("'./playground-catalog.mjs'"));
});
