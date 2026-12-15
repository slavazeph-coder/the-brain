// The HTTP status the catch-all should send for a path that no file, router or
// dedicated handler answered.
//
// Every unknown URL used to come back 200 with the homepage, so a mistyped link,
// a deleted page and a probe for /wp-admin all looked like real pages to a
// crawler and to any uptime check. The React shell already shows "not found"
// for those paths; this asks the same three questions the browser asks, in the
// same order, so the server's status and the page a visitor sees cannot drift.

import { appRoute } from '../world/worldRoute.js';
import { resolveRoute } from '../app/shellRoutes.js';
import { legacyRedirect } from '../app/legacyRoutes.js';

// Standalone applications server.ts mounts ahead of the catch-all, each with its
// own documents and its own missing-file answers. They are real pages even
// though the React shell does not know them.
export const DEDICATED_APPS = Object.freeze(['/arena', '/lab/meshlets']);

/** True when the site has a real view for this address. */
export function isAppPage(pathname = '/', search = '') {
  const path = pathname.replace(/\/+$/, '') || '/';
  if (DEDICATED_APPS.some((root) => path === root || path.startsWith(`${root}/`))) return true;
  if (legacyRedirect(pathname, search)) return true;
  if (appRoute(pathname, search, '') !== 'shell') return true;
  return resolveRoute(pathname) !== 'missing';
}

export function pageStatus(pathname = '/', search = '') {
  return isAppPage(pathname, search) ? 200 : 404;
}
