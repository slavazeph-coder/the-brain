import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import express from 'express';
import { it } from '../test/tinyVitest.js';
import { CONTENT_SECURITY_POLICY, HSTS, securityHeaders, securityTxt } from './securityHeaders.js';

const nativeFetch = globalThis.fetch;  // other suites stub fetch

async function site() {
  const app = express();
  app.use(securityHeaders());
  app.get('/page', (_req, res) => res.send('<p>ok</p>'));
  // A download that sandboxes itself, like the source downloads in projectProcessingBridge.js.
  app.get('/download', (_req, res) => { res.writeHead(200, { 'Content-Security-Policy': 'sandbox' }); res.end('bytes'); });
  const server = createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { get: (url, headers = {}) => nativeFetch(base + url, { headers }), close: () => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }) };
}

it('every response forbids cross-origin framing and sniffing and denies unused device features', async () => {
  const s = await site();
  try {
    const r = await s.get('/page');
    assert.equal(r.headers.get('x-frame-options'), 'SAMEORIGIN');
    assert.equal(r.headers.get('content-security-policy'), CONTENT_SECURITY_POLICY);
    assert.match(CONTENT_SECURITY_POLICY, /frame-ancestors 'self'/);
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(r.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
    const permissions = r.headers.get('permissions-policy');
    for (const denied of ['payment=()', 'usb=()', 'serial=()', 'bluetooth=()', 'hid=()']) assert.ok(permissions.includes(denied), denied);
    // Walk and the capture tools need these; the policy must leave them at the browser default.
    for (const used of ['camera', 'microphone', 'geolocation', 'accelerometer', 'gyroscope']) assert.ok(!permissions.includes(used), used);
    assert.equal(r.headers.get('strict-transport-security'), null, 'no HSTS over plain HTTP');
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
