import { describe, expect, it } from '../test/tinyVitest.js';
import { ROUTE_PATHS } from './routeMeta.js';
import { buildSitemap, SITEMAP_PATHS, STATIC_PAGES } from './sitemap.js';
import { pageStatus } from './pageStatus.js';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PUBLIC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../public');

const ORIGIN = 'https://www.brainsnn.com';

describe('buildSitemap', () => {
  it('lists every route the app serves', () => {
    // The reason the paths are imported rather than retyped: this fails the day
    // someone adds a route and does not think about the sitemap.
    const xml = buildSitemap(ORIGIN);
    for (const path of ROUTE_PATHS) {
      expect(xml).toContain(`<loc>${ORIGIN}${path}</loc>`);
    }
    expect((xml.match(/<loc>/g) || []).length).toBe(SITEMAP_PATHS.length);
  });

  it('lists the standalone pages that sell, and each one exists', () => {
    const xml = buildSitemap(ORIGIN);
    for (const page of STATIC_PAGES) {
      expect(xml).toContain(`<loc>${ORIGIN}${page}</loc>`);
      const file = page.endsWith('/') ? `${page}index.html` : page;
      expect(existsSync(path.join(PUBLIC, file))).toBe(true);
    }
  });

  it('starts with the homepage, the Workspace and the robot game', () => {
    expect(SITEMAP_PATHS.slice(0, 3)).toEqual(['/', '/world', '/world/game.html']);
  });

  it('lists no React route the server would answer with a 404', () => {
    for (const route of ROUTE_PATHS) expect(pageStatus(route)).toBe(200);
  });

  it('declares the namespace crawlers actually check', () => {
    expect(buildSitemap(ORIGIN)).toContain('http://www.sitemaps.org/schemas/sitemap/0.9');
  });

  it('lists canonical destinations rather than retired product routes', () => {
    const xml = buildSitemap(ORIGIN);
    for (const path of ['/arena/', '/office', '/evidence', '/lab', '/lab/powder', '/play', '/app', '/agent-lab']) {
      expect(xml).toContain(`<loc>${ORIGIN}${path}</loc>`);
    }
    for (const path of ['/engine', '/reconstruct', '/missions']) {
      expect(xml).not.toContain(`<loc>${ORIGIN}${path}</loc>`);
    }
  });

  it('is well-formed enough to parse as XML', () => {
    const xml = buildSitemap(ORIGIN);
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
    expect((xml.match(/<url>/g) || []).length).toBe((xml.match(/<\/url>/g) || []).length);
    expect(xml.trimEnd().endsWith('</urlset>')).toBe(true);
  });

  it('does not double the slash on the homepage', () => {
    expect(buildSitemap(ORIGIN)).toContain(`<loc>${ORIGIN}/</loc>`);
    expect(buildSitemap(ORIGIN)).not.toContain('.com//');
  });

  it('tolerates a trailing slash on the origin', () => {
    expect(buildSitemap('https://www.brainsnn.com/')).not.toContain('.com//');
  });

  it('escapes a path that would break the document', () => {
    const xml = buildSitemap(ORIGIN, ['/a&b']);
    expect(xml).toContain('/a&amp;b');
    expect(xml).not.toContain('/a&b<');
  });

  it('emits each route once even if asked twice', () => {
    expect((buildSitemap(ORIGIN, ['/lab', '/lab']).match(/<loc>/g) || []).length).toBe(1);
  });
});
