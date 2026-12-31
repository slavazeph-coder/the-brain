import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from '../test/tinyVitest.js';
import { NORTH_STAR } from './northStar.js';
import { resolveRouteMeta } from './routeMeta.js';

// Production runs these tests with only this folder (see the Dockerfile). The README, docs and workflows are checked in
// tests/world/north-star.test.mjs instead.
const app = (path) => readFileSync(join(process.cwd(), path), 'utf8');
const flat = (text) => text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

describe('the north star reads the same everywhere (docs/north-star.md)', () => {
  it('is what the homepage says, in the page and in its metadata', () => {
    const door = app('src/app/FrontDoor.jsx');
    const title = `BrainSNN | ${NORTH_STAR.line}`;
    expect(flat(door.match(/<h1 id="fd-title">[\s\S]*?<\/h1>/)[0]).trim()).toBe(NORTH_STAR.headline);
    expect(door).toContain('{NORTH_STAR.line}');
    expect(resolveRouteMeta('/').heading).toBe(NORTH_STAR.headline);
    expect(door).toContain(`document.title = '${title}'`);
    expect(resolveRouteMeta('/').title).toBe(title);
    const html = app('index.html');
    expect(html).toContain(`<title>${title}</title>`);
    expect(html.split(title).length - 1).toBe(3); // the tab, Open Graph and Twitter titles
    expect(html.split(NORTH_STAR.description).length - 1).toBe(4); // three meta tags and the structured data
    expect(html).toContain(`name="brainsnn-positioning" content="${NORTH_STAR.positioning}"`);
    expect(NORTH_STAR.description.length <= 160).toBe(true);
  });

  it('opens llms.txt and the installed-app card', () => {
    expect(app('public/llms.txt').slice(0, 400)).toContain(NORTH_STAR.promise);
    for (const path of ['public/site.webmanifest', 'metadata.json']) {
      expect(JSON.parse(app(path)).description).toBe(NORTH_STAR.promise);
    }
  });
});
