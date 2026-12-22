import express from 'express';
import path from 'node:path';
import { CONNECT_HOST, CONNECT_PATHS, REPLAY_PATH } from '../place/connectPages.js';

/**
 * The XIO Connect pages are folders, each with an index.html, under
 * public/connect/. The production server serves dist with `index: false`
 * (server.ts), so a folder address is never answered from disk on its own:
 * without these routes every one of them falls through to the catch-all and
 * comes back as the app's 404. /walk/, /trust/ and /status/ have the same kind
 * of route for the same reason.
 */

/** Tool pages: no sitemap entry, and each carries noindex. */
export const CONNECT_TOOL_PATHS = Object.freeze(['/connect/record/', '/connect/add/', '/connect/door-card/', '/connect/admin/']);

/** Every folder page under /connect/, in the order they are routed. */
export const CONNECT_FOLDER_PAGES = Object.freeze([...CONNECT_PATHS, REPLAY_PATH, ...CONNECT_TOOL_PATHS]);

/**
 * On XIO Connect's own address the front page is /connect/. Every other
 * address, and every other page on that one, goes on as usual.
 * @param {any} req @param {any} res @param {() => void} next
 */
export function connectHostHome(req, res, next) {
  if (req.path !== '/' || req.hostname !== CONNECT_HOST || !['GET', 'HEAD'].includes(req.method)) return next();
  const search = req.originalUrl.split('?')[1];
  return res.redirect(302, `/connect/${search ? `?${search}` : ''}`);
}

/**
 * Routes for every XIO Connect folder page. The address without its trailing
 * slash redirects to the one with it, because the pages load their modules and
 * styles from paths that assume it.
 * @param {string} root the folder the built site is served from (dist in production)
 */
export function connectPageRoutes(root) {
  const router = express.Router({ caseSensitive: true, strict: true });
  for (const page of CONNECT_FOLDER_PAGES) {
    const file = path.join(root, page, 'index.html');
    router.get(page, (req, res, next) => {
      res.set('Cache-Control', 'no-cache');
      // A missing file falls through to the catch-all, which answers 404.
      res.sendFile(file, (error) => { if (error && !res.headersSent) next(); });
    });
    router.get(page.slice(0, -1), (req, res) => {
      const search = req.originalUrl.split('?')[1];
      res.redirect(301, `${page}${search ? `?${search}` : ''}`);
    });
  }
  return router;
}
