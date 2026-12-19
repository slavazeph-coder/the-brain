import { describe, expect, it } from '../test/tinyVitest.js';
import { isAppPage, pageStatus } from './pageStatus.js';
import { applyRouteMeta, ROUTE_PATHS } from './routeMeta.js';

const SHELL = '<html><head><title>x</title><meta name="description" content="x" />'
  + '<link rel="canonical" href="https://www.brainsnn.com/" /></head><body><div id="root"></div></body></html>';

describe('pageStatus', () => {
  it('answers 200 for every page the app has', () => {
    for (const path of [...ROUTE_PATHS, '/', '/world', '/world/', '/arena/tasks/abc', '/app/anything', '/office/', '/toys/draft-duel/']) {
      expect(pageStatus(path)).toBe(200);
    }
  });

  it('answers 200 for old addresses that redirect in the browser', () => {
    expect(pageStatus('/engine')).toBe(200);
    expect(pageStatus('/missions/abc')).toBe(200);
    expect(pageStatus('/m/xyz')).toBe(200);
    expect(pageStatus('/lab', '?grid=abc')).toBe(200);
  });

  it('answers 200 for the classic lobby and old World Builder links at the root', () => {
    expect(isAppPage('/', '?classic=1')).toBe(true);
    expect(isAppPage('/', '?sandbox=street')).toBe(true);
  });

  it('answers 404 for addresses the app shows as not found', () => {
    for (const path of ['/llms', '/wp-admin', '/this-page-does-not-exist', '/world/nope.html', '/world/play/', '/toys', '/lab/nothing']) {
      expect(pageStatus(path)).toBe(404);
    }
  });
});

describe('applyRouteMeta for a 404', () => {
  it('names the page as not found, keeps it out of search and drops the canonical link', () => {
    const html = applyRouteMeta(SHELL, '/wp-admin', '', 'https://www.brainsnn.com', { notFound: true });
    expect(html).toContain('<title>Page not found | BrainSNN</title>');
    expect(html).toContain('<meta name="robots" content="noindex" />');
    expect(html).not.toContain('rel="canonical"');
    expect(html).toContain('There is no page here.');
    expect(html).toContain('href="/world/game.html"');
  });

  it('leaves real pages indexable with their canonical link', () => {
    const html = applyRouteMeta(SHELL, '/evidence', '', 'https://www.brainsnn.com');
    expect(html).not.toContain('noindex');
    expect(html).toContain('<link rel="canonical" href="https://www.brainsnn.com/evidence" />');
  });
});
