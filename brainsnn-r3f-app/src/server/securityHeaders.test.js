import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import express from 'express';
import { it } from '../test/tinyVitest.js';
import { CONTENT_SECURITY_POLICY, FRAMEABLE_PAGES, HSTS, contentSecurityPolicyFor, securityHeaders, securityTxt } from './securityHeaders.js';

const nativeFetch = globalThis.fetch;  // other suites stub fetch

async function site() {
  const app = express();
  app.use(securityHeaders());
  app.get('/page', (_req, res) => res.send('<p>ok</p>'));
  // Any GET answers, so a look-alike of the game's path is checked the same way as the game itself.
  app.get(/^\/world\//, (_req, res) => res.send('<p>world</p>'));
  // A download that sandboxes itself, like the source downloads in projectProcessingBridge.js.
  app.get('/download', (_req, res) => { res.writeHead(200, { 'Content-Security-Policy': 'sandbox' }); res.end('bytes'); });
  const server = createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { get: (url, headers = {}) => nativeFetch(base + url, { headers }), close: () => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }) };
}

it('every response but the robot game forbids cross-origin framing, and all forbid sniffing and unused device features', async () => {
  const s = await site();
  try {
    const r = await s.get('/page');
    assert.equal(r.headers.get('x-frame-options'), 'SAMEORIGIN');
    assert.equal(r.headers.get('content-security-policy'), CONTENT_SECURITY_POLICY);
    assert.match(CONTENT_SECURITY_POLICY, /frame-ancestors 'self'/);
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(r.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
    const permissions = r.headers.get('permissions-policy');
    for (const denied of ['payment=()', 'usb=()', 'serial=()', 'hid=()', 'midi=()']) assert.ok(permissions.includes(denied), denied);
    // Walk and the capture tools need these; the policy must leave them at the browser default.
    for (const used of ['camera', 'microphone', 'geolocation', 'accelerometer', 'gyroscope']) assert.ok(!permissions.includes(used), used);
    assert.equal(r.headers.get('strict-transport-security'), null, 'no HSTS over plain HTTP');
  } finally { await s.close(); }
});

it('only the robot game may be framed, by Hugging Face alone, and it keeps the rest of the policy', async () => {
  assert.deepEqual(Object.keys(FRAMEABLE_PAGES), ['/world/game.html'], 'a new frameable page is a security decision: add it here on purpose');
  const s = await site();
  try {
    for (const url of ['/world/game.html', '/world/game.html?from=huggingface']) {
      const r = await s.get(url);
      assert.equal(r.headers.get('x-frame-options'), null, `${url}: X-Frame-Options cannot allow another site`);
      assert.equal(r.headers.get('content-security-policy'),
        "frame-ancestors 'self' https://huggingface.co https://*.hf.space; base-uri 'self'; object-src 'none'", url);
      assert.equal(r.headers.get('x-content-type-options'), 'nosniff', url);
    }
    // The game's scripts, other World pages and look-alike paths stay same-origin.
    for (const url of ['/world/game.mjs', '/world/', '/world/api.html', '/world/GAME.html', '/world/game.html/', '/world/game.htmlx', '/world/game%2Ehtml', '/page']) {
      const r = await s.get(url);
      assert.equal(r.headers.get('x-frame-options'), 'SAMEORIGIN', url);
      assert.equal(r.headers.get('content-security-policy'), CONTENT_SECURITY_POLICY, url);
    }
    assert.equal(contentSecurityPolicyFor('/companies/'), CONTENT_SECURITY_POLICY);
    assert.equal(contentSecurityPolicyFor('constructor'), CONTENT_SECURITY_POLICY, 'no prototype keys');
  } finally { await s.close(); }
});

it('HSTS is sent when the proxy says the request was HTTPS', async () => {
  const s = await site();
  try {
    const r = await s.get('/page', { 'X-Forwarded-Proto': 'https' });
    assert.equal(r.headers.get('strict-transport-security'), HSTS);
    assert.doesNotMatch(HSTS, /includeSubDomains|preload/, 'subdomain and preload commitments are an owner decision');
  } finally { await s.close(); }
});

it('a response that sets its own policy keeps it', async () => {
  const s = await site();
  try {
    assert.equal((await s.get('/download')).headers.get('content-security-policy'), 'sandbox');
  } finally { await s.close(); }
});

it('security.txt names a contact, a policy and an expiry a year out', () => {
  const text = securityTxt(new Date('2026-11-30T12:00:00Z'));
  assert.match(text, /^Contact: mailto:hello@brainsnn\.com$/m);
  assert.match(text, /^Expires: 2027-11-30T00:00:00\.000Z$/m);
  assert.match(text, /^Policy: https:\/\/www\.brainsnn\.com\/trust#report$/m);
  assert.match(text, /^Canonical: https:\/\/www\.brainsnn\.com\/\.well-known\/security\.txt$/m);
});
