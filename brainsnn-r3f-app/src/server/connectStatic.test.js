import express from 'express';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from '../test/tinyVitest.js';
import { CONNECT_FOLDER_PAGES, CONNECT_TOOL_PATHS, connectHostHome, connectPageRoutes } from './connectStatic.js';
import { CONNECT_HOST } from '../place/connectPages.js';
import { STATIC_PAGES } from '../lib/sitemap.js';

const PUBLIC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../public');
const nativeFetch = globalThis.fetch;  // other suites stub fetch

/** Every folder under public/connect/ that holds an index.html, as a site path. */
function folderPages(dir = path.join(PUBLIC, 'connect'), base = '/connect/') {
  const found = existsSync(path.join(dir, 'index.html')) ? [base] : [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) found.push(...folderPages(path.join(dir, entry.name), `${base}${entry.name}/`));
  }
  return found;
}

/** The routes in front of a static server with `index: false` and a 404 catch-all, as server.ts has them. */
async function site() {
  const app = express();
  app.use(connectPageRoutes(PUBLIC));
  app.use(express.static(PUBLIC, { index: false }));
  app.get('*', (req, res) => res.status(404).type('html').send('<!doctype html><title>Not found</title>'));
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    close: async () => { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); },
  };
}

describe('building-record folder pages on the production server', () => {
  it('route every folder page under public/connect/, so none can ship as a 404', () => {
    expect(folderPages().sort()).toEqual([...CONNECT_FOLDER_PAGES].sort());
  });

  it('route every /connect/ page the sitemap lists', () => {
    for (const page of STATIC_PAGES.filter((entry) => entry.startsWith('/connect/'))) expect(CONNECT_FOLDER_PAGES.includes(page)).toBe(true);
  });

  it('list the public hotel replay at its canonical address', () => {
    const page = '/connect/replay/';
    expect(STATIC_PAGES.includes(page)).toBe(true);
    expect(readFileSync(path.join(PUBLIC, page, 'index.html'), 'utf8')).toContain(`<link rel="canonical" href="https://www.brainsnn.com${page}">`);
  });

  it('keep the tool pages out of search and out of the sitemap', () => {
    for (const page of CONNECT_TOOL_PATHS) {
      expect(STATIC_PAGES.includes(page)).toBe(false);
      expect(readFileSync(path.join(PUBLIC, page, 'index.html'), 'utf8')).toMatch(/<meta name="robots" content="noindex/);
    }
  });

  it('serve each page from its own file, and redirect the address without the slash', async () => {
    const http = await site();
    try {
      for (const page of CONNECT_FOLDER_PAGES) {
        const answer = await nativeFetch(`${http.base}${page}`);
        expect(answer.status).toBe(200);
        expect(answer.headers.get('content-type')).toMatch(/^text\/html/);
        expect(await answer.text()).toBe(readFileSync(path.join(PUBLIC, page, 'index.html'), 'utf8'));
        const bare = await nativeFetch(`${http.base}${page.slice(0, -1)}?from=qr`, { redirect: 'manual' });
        expect(bare.status).toBe(301);
        expect(bare.headers.get('location')).toBe(`${page}?from=qr`);
      }
      expect((await nativeFetch(`${http.base}/connect/not-a-page/`)).status).toBe(404);
      expect((await nativeFetch(`${http.base}/connect/connect.css`)).status).toBe(200);
    } finally {
      await http.close();
    }
  });

  it('open /connect/ as the front page of the connector\'s own address, and nothing else there', () => {
    /** @param {{ host?: string, method?: string, url?: string }} [request] */
    const ask = ({ host = CONNECT_HOST, method = 'GET', url = '/' } = {}) => {
      let answer = 'next';
      connectHostHome({ hostname: host, method, path: url.split('?')[0], originalUrl: url },
        { redirect: (/** @type {number} */ code, /** @type {string} */ to) => { answer = `${code} ${to}`; } }, () => {});
      return answer;
    };
    expect(ask()).toBe('302 /connect/');
    expect(ask({ method: 'HEAD' })).toBe('302 /connect/');
    expect(ask({ url: '/?utm=card' })).toBe('302 /connect/?utm=card');
    for (const other of [{ host: 'www.brainsnn.com' }, { host: 'brainsnn.com' }, { method: 'POST' }, { url: '/connect/verified/' }, { url: '/mcp' }]) expect(ask(other)).toBe('next');
  });
});
