import { createHash, randomBytes } from 'node:crypto';

/**
 * Private connector links: `https://<site>/mcp/p/<secret>`.
 *
 * Claude and ChatGPT add a custom connector by URL and, without OAuth, send
 * nothing else with each request, so the secret has to be in the address. A
 * building manager hands the link to the people who should be able to ask
 * about the building, the way a door code is handed out, and can revoke it.
 *
 * The secret is 32 random bytes, shown once when it is made. Only its SHA-256
 * digest is stored, so the database cannot hand out working links. The
 * address does appear in HTTP access logs at the edge, which is the price of a
 * link that works without a sign-in; anyone who can read those logs can read
 * the record the link opens.
 */

/** The shape of a link's secret: a prefix and 32 random bytes in base64url. */
export const LINK_TOKEN = /^xcl_[A-Za-z0-9_-]{43}$/;

/** A new secret. Show it once; store only `linkDigest(secret)`. */
export const newLinkToken = () => `xcl_${randomBytes(32).toString('base64url')}`;

/** A link secret is stored and looked up only as this digest. @param {string} token */
export const linkDigest = (token) => createHash('sha256').update(String(token)).digest('hex');

/** The address to paste into Claude or ChatGPT. @param {string} siteUrl @param {string} token */
export function connectorUrl(siteUrl, token) {
  return `${String(siteUrl).replace(/\/+$/, '')}/mcp/p/${token}`;
}
