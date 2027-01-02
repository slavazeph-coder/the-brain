// The sitemap.
//
// There wasn't one, and robots.txt was two lines that named no sitemap at all.
// Five real routes existed and a crawler had to find every one of them by
// following links out of a JavaScript bundle it may not execute.
//
// The URL list is derived from ROUTE_PATHS rather than written out again here.
// That is the whole design: a hand-maintained sitemap drifts from the app the
// first time someone adds a route and forgets this file, and a sitemap listing a
// route that 404s or omitting the one you just launched is worse than none,
// because it is confidently wrong.

import { ROUTE_PATHS } from './routeMeta.js';
import { CONNECT_PATHS, REPLAY_PATH } from '../place/connectPages.js';

// Standalone pages the server sends as files rather than through the React
// route table, in the order a buyer would want them found. They were missing
// from the sitemap entirely, so the pages that sell (the robot game, Walk, the
// page for companies, the API) were the ones a crawler could not find.
// sitemap.test.js fails if one of these stops existing in public/.
export const STATIC_PAGES = Object.freeze([
  '/world/game.html',
  '/world/wire.html',
  '/world/play/index.html',
  '/walk/',
  '/companies/',
  '/platform/',
  '/sdk/',
  '/world/api.html',
  '/world/engine.html',
  '/world/operations-crew.html',
  '/world/site-rehearsal.html',
  '/trust/',
  '/status/',
  // XIO Connect: the landing page, its question pages and its property-software pages.
  ...CONNECT_PATHS,
  REPLAY_PATH,
]);

// The homepage and the Workspace first, then the standalone pages, then every
// other React route.
const LEAD = ['/', '/world'];
export const SITEMAP_PATHS = Object.freeze([...new Set([
  ...LEAD.filter((path) => ROUTE_PATHS.includes(path)),
  ...STATIC_PAGES,
  ...ROUTE_PATHS,
])]);

function escapeXml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * A sitemap for every route the server actually serves.
 *
 * Deliberately carries no `<lastmod>`, `<priority>` or `<changefreq>`. Google
 * ignores the latter two outright, and a `lastmod` set from build time would
 * claim every page changed every deploy — a signal that is false often enough to
 * be worth less than its absence.
 *
 * @param {string} origin e.g. 'https://www.brainsnn.com' (trailing slash fine)
 * @param {string[]} paths defaults to the standalone pages plus every route in routeMeta.js
 */
export function buildSitemap(origin, paths = SITEMAP_PATHS) {
  const base = String(origin || '').replace(/\/$/, '');
  const urls = [...new Set(paths)]
    .map((path) => `${base}${path === '/' ? '/' : path}`)
    .map((loc) => `  <url><loc>${escapeXml(loc)}</loc></url>`)
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls}
</urlset>
`;
}
