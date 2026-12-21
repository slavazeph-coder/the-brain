// Every site link into the Workspace must open something: each /world/?open=<slug> and ?area=<area> written in the
// site's source resolves, and the click router's table (src/app/workspaceLinks.js) matches the catalogue's targets.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chapters } from '../../brainsnn-r3f-app/public/world/showcase-features.mjs';
import { areaFromQuery, findToolBySlug, workspaceChapters } from '../../brainsnn-r3f-app/public/world/playground-catalog.mjs';
import { WORKSPACE_TOOL_LINKS } from '../../brainsnn-r3f-app/src/app/workspaceLinks.js';

const app = fileURLToPath(new URL('../../brainsnn-r3f-app/', import.meta.url));
const workspace = workspaceChapters(chapters);
const normal = target => target.replace(/\/index\.html(?=$|#)/u, '/');

function* sourceFiles(dir) {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist' || name.startsWith('.')) continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) yield* sourceFiles(path);
    else if (/\.(?:jsx?|mjs|html)$/u.test(name)) yield path;
  }
}

test('every Workspace deep link written in the site resolves to a tool or an area', () => {
  const links = [];
  for (const root of ['src', 'public']) {
    for (const file of sourceFiles(join(app, root))) {
      for (const match of readFileSync(file, 'utf8').matchAll(/\/world\/\?(open|area)=([a-z0-9-]+)/gu)) {
        links.push({ file: relative(app, file), kind: match[1], value: match[2] });
      }
    }
  }
  assert.ok(links.length >= 30, `expected the site's routed links, found ${links.length}`);
  for (const { file, kind, value } of links) {
    const ok = kind === 'open' ? findToolBySlug(workspace, value) : areaFromQuery(value);
    assert.ok(ok, `${file}: /world/?${kind}=${value} opens nothing`);
  }
});

test('the click router sends each tool URL to the tool the catalogue opens there', () => {
  for (const [url, slug] of Object.entries(WORKSPACE_TOOL_LINKS)) {
    const found = findToolBySlug(workspace, slug);
    assert.ok(found, `${url} → ${slug}: no such tool`);
    assert.equal(normal(found.feature.target), normal(url), `${url} → ${slug} opens ${found.feature.target}`);
  }
});

test('the hotel replay opens from the homepage, companies, XIO Connect, Robotics and Site Rehearsal', () => {
  const target = '/connect/replay/';
  const hotel = findToolBySlug(workspace, 'hotel-replay');
  assert.equal(hotel.chapter.id, 'robot');
  assert.equal(hotel.feature.target, target);
  for (const name of ['src/app/FrontDoor.jsx', 'public/connect/index.html', 'public/companies/index.html', 'public/world/site-rehearsal.html']) {
    const source = readFileSync(join(app, name), 'utf8');
    assert.ok(source.includes(`href="${target}"`), name);
  }
  const index = readFileSync(join(app, 'public/llms.txt'), 'utf8');
  assert.ok(index.includes('https://www.brainsnn.com' + target));
  assert.match(index, /replay_hotel.*hotel_linen_run/);
});

test('Site Rehearsal opens from Robotics and the engine integration pages', () => {
  const target = '/world/site-rehearsal.html';
  assert.equal(WORKSPACE_TOOL_LINKS[target], 'site-rehearsal');
  const tool = findToolBySlug(workspace, 'site-rehearsal');
  assert.equal(tool.chapter.id, 'robot');
  assert.equal(tool.feature.target, target);
  for (const name of ['engine.html', 'api.html']) {
    const html = readFileSync(join(app, 'public/world', name), 'utf8');
    assert.ok(html.includes('href="./site-rehearsal.html"'), name);
  }
  const index = readFileSync(join(app, 'public/llms.txt'), 'utf8');
  assert.ok(index.includes('https://www.brainsnn.com' + target));
});
