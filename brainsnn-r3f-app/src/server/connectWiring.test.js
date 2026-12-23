import http from 'node:http';
import { describe, expect, it } from '../test/tinyVitest.js';
import { CONNECT_HOST } from '../place/connectPages.js';

const nativeFetch = globalThis.fetch;  // other suites stub fetch

/** The real server.ts app on a local port, so these check its wiring and not a copy of it. */
async function site() {
  process.env.BRAINSNN_SKIP_START = '1';
  const { app } = await import('../../server.ts');
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const { port } = server.address();
  return {
    /** fetch cannot set Host, and Host is what these ask about. */
    get: (path, host, method = 'GET') => new Promise((resolve, reject) => {
      http.request({ host: '127.0.0.1', port, path, method, headers: { host } }, (res) => {
        res.resume();
        res.on('end', () => resolve({ status: res.statusCode, location: res.headers.location }));
      }).on('error', reject).end();
    }),
    mcp: (body, headers = {}) => nativeFetch(`http://127.0.0.1:${port}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
      body,
    }),
    close: async () => { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); },
  };
}

const LIST = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' });

describe('the building-record connector on the real server', () => {
  it('opens its own address on /connect/, and leaves the other addresses alone', async () => {
    const app = await site();
    try {
      expect(await app.get('/', CONNECT_HOST)).toEqual({ status: 302, location: '/connect/' });
      expect(await app.get('/?utm=card', CONNECT_HOST)).toEqual({ status: 302, location: '/connect/?utm=card' });
      expect((await app.get('/', 'www.brainsnn.com')).status).not.toBe(302);
    } finally {
      await app.close();
    }
  });

  it('lets the pages on its own address call the connector, and still refuses a stranger', async () => {
    const app = await site();
    try {
      expect((await app.mcp(LIST, { origin: `https://${CONNECT_HOST}` })).status).toBe(200);
      expect((await app.mcp(LIST, { origin: `https://${CONNECT_HOST}.evil.example` })).status).toBe(403);
    } finally {
      await app.close();
    }
  });

  it('answers a broken request in JSON-RPC and never prints what was in it', async () => {
    const app = await site();
    const printed = [];
    const real = { log: console.log, info: console.info, warn: console.warn, error: console.error };
    for (const name of Object.keys(real)) console[name] = (...parts) => printed.push(parts.map((part) => part?.stack || String(part)).join(' '));
    try {
      const broken = await app.mcp('{"unit":"4B secret"');
      expect(broken.status).toBe(400);
      expect(await broken.json()).toEqual({ jsonrpc: '2.0', error: { code: -32700, message: 'The request body is not valid JSON.' }, id: null });
      const large = await app.mcp(JSON.stringify({ note: `4B secret ${'x'.repeat(200000)}` }));
      expect(large.status).toBe(413);
      expect((await large.json()).error.code).toBe(-32600);
    } finally {
      Object.assign(console, real);
      await app.close();
    }
    expect(printed.join('\n').includes('4B secret')).toBe(false);
  });
});
