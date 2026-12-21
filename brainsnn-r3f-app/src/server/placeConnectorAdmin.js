import express from 'express';
import { ConnectorError } from './placeConnectorStore.js';
import { connectorUrl } from './placeLinks.js';
import { demandByPage } from '../place/connectPages.js';

/**
 * Owner-only JSON API for private XIO Connect buildings, under
 * /api/xio-connect. Requires the site owner signed in with the World
 * passcode session (a Bearer header, so there is no cookie to forge).
 *
 *   GET  /places                      buildings, active link counts, last use
 *   PUT  /places/:id                  save a record (a new version if it changed)
 *   GET  /places/:id[?version=N]      the record, current or an earlier version
 *   GET  /places/:id/versions         every saved version, newest first
 *   POST /places/:id/disable|enable   stop or restore every link to a building
 *   GET  /places/:id/links            links, without secrets
 *   POST /places/:id/links            {label, days?, review?, packet?} -> the secret just once
 *   GET  /places/:id/reviews          internal proposals and prior decisions
 *   POST /places/:id/reviews/:reviewId/decision  record an owner decision without execution
 *   GET  /places/:id/replays         owner-only forecast and outcome history
 *   POST /places/:id/replays         retain a recomputed plan for review
 *   POST /places/:id/replays/:replayId/decision|outcome  record only
 *   POST /links/:id/revoke            revoke one link
 *   GET  /usage?days=28[&place=id]    daily calls per building and tool
 *   GET  /gate?weeks=2&need=3         the pilot gate
 *   GET  /demand                      sign-ups per XIO Connect page, without names or addresses
 *
 * @param {{ store: any, authorize: (req: any) => unknown, siteUrl: string, onRevoke?: () => void, waitlist?: { list: () => Promise<any[]> } }} options
 */
export function createPlaceConnectorAdmin({ store, authorize, siteUrl, onRevoke = () => {}, waitlist }) {
  const router = express.Router();
  const by = 'Site owner (web)';

  router.use((req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!authorize(req)) return res.status(401).json({ error: 'Sign in as the site owner to manage XIO Connect buildings.', code: 'owner-required' });
    return next();
  });

  /** @param {(req: any) => Promise<unknown>} fn @param {number} [status] */
  const run = (fn, status = 200) => async (req, res) => {
    try {
      res.status(status).json(await fn(req));
    } catch (error) {
      if (error instanceof ConnectorError) {
        res.status(error.status).json({ error: error.message, code: error.code, ...(error.problems ? { problems: error.problems } : {}) });
        return;
      }
      console.warn('XIO Connect admin request failed.');
      res.status(503).json({ error: 'XIO Connect storage is not available right now.', code: 'connector-store-unavailable' });
    }
  };
  /** @param {unknown} value @param {number} fallback */
  const whole = (value, fallback) => {
    if (value === undefined || value === '') return fallback;
    const number = Number(value);
    if (!Number.isInteger(number)) throw new ConnectorError(422, 'invalid-input', 'Use a whole number.');
    return number;
  };

  router.get('/places', run(async () => ({ places: await store.listPlaces() })));
  router.put('/places/:id', run(async (req) => {
    if (!req.body || req.body.id !== req.params.id) throw new ConnectorError(422, 'invalid-input', 'The record id must match the building id in the address.');
    return store.putPlace(req.body, { by });
  }));
  router.get('/places/:id', run((req) => store.getPlace(req.params.id, req.query.version === undefined ? {} : { version: whole(req.query.version, 1) })));
  router.get('/places/:id/versions', run(async (req) => ({ versions: await store.listVersions(req.params.id) })));
  router.post('/places/:id/disable', run(async (req) => { const place = await store.setPlaceDisabled(req.params.id, true); onRevoke(); return place; }));
  router.post('/places/:id/enable', run((req) => store.setPlaceDisabled(req.params.id, false)));
  router.get('/places/:id/links', run(async (req) => ({ links: await store.listLinks(req.params.id) })));
  router.post('/places/:id/links', run(async (req) => {
    const days = req.body?.days === undefined || req.body?.days === null ? null : req.body.days;
    const { label, review = false, packet } = req.body ?? {};
    if (typeof review !== 'boolean') throw new ConnectorError(422, 'invalid-input', 'Set review to true or false.');
    if (packet !== undefined && (packet?.demo !== false || packet?.placeId !== req.params.id || packet?.schema !== 'xio.packet.v0')) {
      throw new ConnectorError(422, 'invalid-input', 'Attach a non-demo water-loss packet for this building.');
    }
    const { link, token } = await store.mintLink(req.params.id, { label, by, days, review, packet });
    return { link, token, url: connectorUrl(siteUrl, token), note: 'This address is shown once. Anyone with the link can use its permissions. Revoke it to stop access.' };
  }, 201));
  router.get('/places/:id/reviews', run(async (req) => ({ reviews: await store.listReviews(req.params.id) })));
  router.post('/places/:id/reviews/:reviewId/decision', run(async (req) => {
    const { version, decision, reason } = req.body ?? {};
    if (!Number.isSafeInteger(version) || version < 1 || !['approved', 'rejected'].includes(decision)
      || typeof reason !== 'string' || !reason.trim() || reason.length > 600) {
      throw new ConnectorError(422, 'invalid-input', 'Choose approve or reject for the displayed version and enter a reason of up to 600 characters.');
    }
    // The URL supplies both IDs, and only this authenticated route supplies the reviewer.
    return store.decideReview({ placeId: req.params.id, id: req.params.reviewId, version, decision, reason: reason.trim(), by });
  }));
  router.get('/places/:id/replays', run(async (req) => ({ replays: await store.listReplays(req.params.id) })));
  router.post('/places/:id/replays', run((req) => store.proposeReplay(req.params.id, req.body, { by }), 201));
  router.post('/places/:id/replays/:replayId/decision', run((req) =>
    store.decideReplay(req.params.id, req.params.replayId, req.body, { by })));
  router.post('/places/:id/replays/:replayId/outcome', run((req) =>
    store.recordReplayOutcome(req.params.id, req.params.replayId, req.body, { by })));
  router.post('/links/:id/revoke', run(async (req) => { const result = await store.revokeLink(req.params.id, { by }); onRevoke(); return result; }));
  router.get('/usage', run((req) => store.usage({ days: whole(req.query.days, 28), ...(req.query.place ? { placeId: String(req.query.place) } : {}) })));
  router.get('/gate', run((req) => store.gate({ weeks: whole(req.query.weeks, 2), need: whole(req.query.need, 3) })));
  // Which pages people sign up from: the fake doors and the property-software pages are votes, counted here.
  router.get('/demand', run(async () => {
    const unavailable = () => new ConnectorError(503, 'waitlist-unavailable', 'The waitlist is not available on this site.');
    if (!waitlist) throw unavailable();
    let entries;
    try { entries = await waitlist.list(); } catch { throw unavailable(); }
    return demandByPage(entries);
  }));
  return router;
}
