import { describe, expect, it } from '../test/tinyVitest.js';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONNECT_DOWNLOADS, CONNECT_PAGES, CONNECT_PATHS, CONNECT_PRIVACY_PATH, CONNECT_SOURCES, CONNECT_USE_CASE, HOTEL_LINEN_PROMPT, PROMPTS, QUESTIONS, REPLAY_PATH, RESTORATION_PATH, SYSTEMS, VERIFIED_PATH, demandByPage } from './connectPages.js';
import { ONTOLOGY_FILE, ONTOLOGY_PATH, RECORD_KINDS } from './ontology.js';
import { VERIFICATION_CRITERIA } from './verifiedRecord.js';
import { LICENCES, LICENCE_CREDIT } from './connectLicences.js';
import { RESTORATION_PRICING, usd } from './connectPricing.js';
import { CONNECTOR_RETENTION } from './connectRetention.js';
import { CONNECTOR_LIMITS } from '../server/placeConnectorStore.js';
import { hotelReplayTool } from '../server/graceHotelReplay.js';
import { placeTools } from '../server/placeMcp.js';
import { DEMO_PACKET } from './demoPacket.js';
import { DEMO_PLACE } from './demoPlace.js';
import { openItems, validatePacket } from './packetRecord.js';
import { packetAnswer, registryAnswer, renderConnectDownloads, renderConnectPages, sampleAnswer, esc } from './renderConnectPages.js';
import { createApiWaitlist, validateWaitlistEntry, WAITLIST_SOURCES, WAITLIST_USE_CASES } from '../server/apiWaitlist.js';
import { STATIC_PAGES } from '../lib/sitemap.js';
import { joinBody, joinDetails } from '../../public/connect/connect-page.mjs';
import { WALKTHROUGH, readDemo } from '../../public/connect/maple-court.mjs';

const PUBLIC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../public');
const pages = renderConnectPages();

describe('XIO Connect pages', () => {
  it('are built from the current source (run npm run build:connect after editing connectPages.js)', () => {
    expect(pages.map((page) => page.path)).toEqual([...CONNECT_PATHS]);
    for (const page of pages) {
      const file = path.join(PUBLIC, page.file);
      expect(existsSync(file)).toBe(true);
      if (readFileSync(file, 'utf8') !== page.html) throw new Error(`public/${page.file} is out of date: run npm run build:connect`);
    }
    const downloads = renderConnectDownloads();
    expect(downloads.map((download) => download.path)).toEqual(CONNECT_DOWNLOADS.map((download) => download.path));
    for (const download of downloads) {
      const file = path.join(PUBLIC, download.file);
      if (!existsSync(file) || readFileSync(file, 'utf8') !== download.text) throw new Error(`public/${download.file} is out of date: run npm run build:connect`);
    }
  });

  it('link once from the landing page, in plain words, to the other site that uses this name', () => {
    const links = pages.map((page) => [page.path, page.html.split('href="https://www.xioai.co/"').length - 1]).filter(([, count]) => count);
    expect(links).toEqual([['/connect/', 1]]);
    // No rel or target: a link search engines count, and one that opens like any other.
    expect(pages[0].html).toContain('<a href="https://www.xioai.co/">Try Grace at www.xioai.co</a>');
  });

  it('open the landing page with what XIO Connect is, before what to try', () => {
    const sentence = '<p class="lede">XIO Connect is the company OS for contractors and other teams who work on site, and Grace is its principal AI.</p>';
    const home = pages.find((page) => page.path === '/connect/')?.html || '';
    expect(home.split(sentence).length - 1).toBe(1);
    const at = ['<h1>', sentence, 'class="hero-actions"'].map((part) => home.indexOf(part));
    expect(at).toEqual([...at].sort((a, b) => a - b));
  });

  it('offer the demo packet and a blank one that both pass the full check', () => {
    const [demo, blank] = renderConnectDownloads().map((download) => JSON.parse(download.text));
    expect(demo).toEqual(JSON.parse(JSON.stringify(DEMO_PACKET)));
    expect(validatePacket(demo, DEMO_PLACE)).toEqual([]);
    expect(validatePacket(blank)).toEqual([]);
    expect(blank.demo).toBe(false);
  });

  it('show the restoration page the real open list from the demo packet, and say what a packet is not', () => {
    const page = pages.find((item) => item.path === RESTORATION_PATH)?.html || '';
    expect(page).toContain(packetAnswer());
    for (const item of openItems(DEMO_PACKET)) expect(page).toContain(esc(item.next));
    expect(page).toContain('A packet is evidence, not an estimate.');
    expect(page).toContain('data-origin-path="/mcp/claude"');
    expect(page).toContain('data-origin-path="/mcp/chatgpt"');
    for (const download of CONNECT_DOWNLOADS) expect(page).toContain(`href="${download.path}" download`);
    expect(page).toContain('href="/schemas/xio.packet.v0.json"');
    expect(page).toContain('name="branches"');
    expect(page.includes('name="buildings"')).toBe(false);
    expect(page).toContain('Not built yet');
  });

  it('show the pilot price from connectPricing.js on the restoration page and in llms.txt, and promise no verified packet', () => {
    const page = pages.find((item) => item.path === RESTORATION_PATH)?.html || '';
    const { pilot, pilotPackets, pilotBranches, monthlyPerRegion } = RESTORATION_PRICING;
    expect(page).toContain('id="price"');
    expect(page).toContain(`<h3>Pilot: ${usd(pilot)}</h3>`);
    expect(page).toContain(`${pilotPackets} packets from your own recent water losses, for one company with up to ${pilotBranches} branches`);
    expect(page).toContain(`<h3>After that: ${usd(monthlyPerRegion)} a month</h3>`);
    // Nothing can be verified until photo signatures are read, so a price must not sell it.
    expect(/verified packets?/i.test(page)).toBe(false);
    const llms = readFileSync(path.join(PUBLIC, 'llms.txt'), 'utf8');
    expect(llms).toContain(`${usd(pilot)} for ${pilotPackets} packets`);
  });

  it('name the licence on what is given away, on the pages and in the files', () => {
    const page = (/** @type {string} */ at) => pages.find((item) => item.path === at)?.html || '';
    const link = (/** @type {keyof typeof LICENCES} */ id) => `<a href="${LICENCES[id].url}" rel="license noopener" target="_blank">${LICENCES[id].short}</a>`;
    expect(page(ONTOLOGY_PATH)).toContain(link('text'));
    expect(page(VERIFIED_PATH)).toContain(`the criteria text is ${link('text')}, with credit to ${LICENCE_CREDIT}, and the check is ${link('check')}`);
    expect(page(VERIFIED_PATH)).toContain('Passing a copy of the check does not make a record verified');
    expect(page(RESTORATION_PATH)).toContain(link('repo'));
    for (const [file, id] of /** @type {const} */ ([['verified-record.mjs', 'check'], ['packet-record.mjs', 'repo'], ['place-record.mjs', 'repo']])) {
      expect(readFileSync(path.join(PUBLIC, 'connect', file), 'utf8').split('\n')[0]).toBe(`// SPDX-License-Identifier: ${LICENCES[id].spdx}`);
    }
  });

  it('show the Verified page the registry answer for the demo packet, and every criterion with its state', () => {
    const page = pages.find((item) => item.path === VERIFIED_PATH)?.html || '';
    expect(page).toContain(registryAnswer());
    for (const criterion of VERIFICATION_CRITERIA) {
      expect(page).toContain(esc(criterion.name));
      expect(page).toContain(esc(criterion.rule));
    }
    expect(page).toContain('Verified labels a record, never a person.');
    expect(page).toContain('data-registry-lookup="lookup-result"');
    expect(page).toContain('<input id="lookup-id" name="id"');
    expect(page).toContain(`value="${DEMO_PACKET.id}"`);
    expect(page).toContain('id="lookup-result" aria-live="polite"');
    expect(page).toContain('name="role"');
    expect(page).toContain('Not built yet');
    expect(page.includes('>Verified</span> <strong>')).toBe(false);
  });

  it('show every kind of record on the ontology page, where each lives today, and no form', () => {
    const page = pages.find((item) => item.path === ONTOLOGY_PATH)?.html || '';
    expect(page.includes('<form')).toBe(false);
    expect(page).toContain(`href="${ONTOLOGY_FILE}"`);
    for (const kind of RECORD_KINDS) {
      expect(page).toContain(`id="kind-${kind.id}"`);
      for (const home of kind.today) expect(page).toContain(`<code>${esc(home.pointer)}</code>`);
      if (kind.gap) expect(page).toContain(esc(kind.gap));
    }
  });

  it('link every page to the Verified criteria and the open formats', () => {
    for (const page of pages) {
      expect(page.html).toContain(`<a href="${VERIFIED_PATH}">Verified</a>`);
      expect(page.html).toContain(`<a href="${ONTOLOGY_PATH}">Open formats</a>`);
    }
  });

  it('render each saved walkthrough answer from the public tool and flag the brief as a draft', async () => {
    const tools = placeTools(DEMO_PLACE, { packets: [DEMO_PACKET] });
    const home = pages.find((item) => item.path === '/connect/')?.html || '';
    expect(home).toContain('Fictional demo');
    expect(home).toContain('data-copy="copy-brief"');
    expect(home).toContain('No work authorized or message sent.');
    expect(home).toContain('/connect/xio-connect.jpg');
    for (const example of WALKTHROUGH) {
      const rows = await readDemo(example, async (url, init) => {
        expect(url).toBe('/mcp');
        expect(init?.credentials).toBe('omit');
        expect(init?.redirect).toBe('error');
        const call = JSON.parse(String(init?.body));
        expect(call.method).toBe('tools/call');
        const tool = tools.find((item) => item.name === call.params.name);
        if (!tool) throw new Error('Missing public demo tool');
        const structuredContent = await tool.run(call.params.arguments);
        return Response.json({ jsonrpc: '2.0', id: call.id, result: { structuredContent } });
      });
      const panel = home.split(`<article id="example-${example.id}"`)[1]?.split('</article>')[0] || '';
      expect(panel).toContain(`data-check-demo="${example.id}"`);
      expect(panel).toContain(esc(example.question));
      expect(rows.length > 0).toBe(true);
      for (const fact of rows) {
        for (const value of [fact.status, fact.title, fact.text, fact.proof]) {
          expect(panel).toContain(`data-value>${esc(value)}<`);
        }
      }
    }
  });

  it('reject private and unrelated public results when checking Maple Court', async () => {
    const service = placeTools(DEMO_PLACE).find((item) => item.name === 'get_history');
    if (!service) throw new Error('Missing history');
    for (const source of [{ demo: false, id: DEMO_PLACE.id }, { demo: true, id: 'some-other-building' }]) {
      const structuredContent = { ...await service.run(WALKTHROUGH[0].args), source };
      const result = await readDemo(WALKTHROUGH[0], async () =>
        Response.json({ jsonrpc: '2.0', id: 1, result: { structuredContent } })
      ).catch(() => null);
      expect(result).toBe(null);
    }
  });

  it('offer prompts the demo connector can answer, each with its own copy button', () => {
    const served = placeTools(DEMO_PLACE, { packets: [DEMO_PACKET] }).map((tool) => tool.name);
    const home = pages.find((item) => item.path === '/connect/')?.html || '';
    const restoration = pages.find((item) => item.path === RESTORATION_PATH)?.html || '';
    expect(home).toContain(`<a class="btn primary" href="${REPLAY_PATH}">Try the hotel with Grace</a>`);
    expect(home).toContain(`<p class="prompt-text" id="hotel-prompt-1">${esc(HOTEL_LINEN_PROMPT)}</p>`);
    expect(home).toContain('data-copy="hotel-prompt-1"');
    expect(home).toContain(`<code>${hotelReplayTool.name}</code>`);
    for (const [audience, html, prefix] of [['managers', home, 'pm-prompt'], ['restoration', restoration, 'rs-prompt']]) {
      const prompts = PROMPTS[/** @type {'managers' | 'restoration'} */ (audience)];
      expect(prompts).toHaveLength(5);
      prompts.forEach((prompt, index) => {
        for (const tool of prompt.tools) expect(served.includes(tool)).toBe(true);
        expect(prompt.text).toMatch(/Maple Court/);
        expect(html).toContain(`<p class="prompt-text" id="${prefix}-${index + 1}">${esc(prompt.text)}</p>`);
        expect(html).toContain(`data-copy="${prefix}-${index + 1}"`);
      });
    }
  });

  it('are listed in the sitemap', () => {
    for (const pagePath of CONNECT_PATHS) expect(STATIC_PAGES.includes(pagePath)).toBe(true);
  });

  it('each send their own source, and the waitlist accepts every one', () => {
    expect(new Set(CONNECT_SOURCES).size).toBe(CONNECT_PAGES.length);
    expect(WAITLIST_USE_CASES.includes(CONNECT_USE_CASE)).toBe(true);
    for (const meta of CONNECT_PAGES) {
      const page = pages.find((item) => item.path === meta.path);
      const source = page?.html.match(/name="source" value="([^"]+)"/)?.[1];
      expect(source).toBe(meta.source);
      expect(WAITLIST_SOURCES.includes(String(source))).toBe(true);
      expect(page?.html).toContain(`name="use_case" value="${CONNECT_USE_CASE}"`);
    }
  });

  it('send a sign-up the waitlist validates, with the answers as labelled lines', () => {
    const values = { email: 'Manager@Example.com ', name: 'Pat', company: 'Elm Street Homes', use_case: CONNECT_USE_CASE, source: 'connect-appfolio-claude', consent: 'yes', buildings: '2 to 10', software: 'AppFolio', assistant: 'Claude', details: 'Where is the riser?', website: '' };
    const entry = validateWaitlistEntry(joinBody((name) => values[name]));
    expect(entry?.email).toBe('manager@example.com');
    expect(entry?.source).toBe('connect-appfolio-claude');
    expect(entry?.details).toBe('Buildings: 2 to 10\nProperty software: AppFolio\nAssistant: Claude\nWhere is the riser?');
    expect(joinDetails(() => '', 'x'.repeat(1200)).length).toBe(1000);
    expect(joinDetails((name) => ({ role: ' Estimator ', branches: '3' })[name], 'Hi')).toBe('Role: Estimator\nBranches: 3\nHi');
  });

  it('get their own thank-you, not the API waitlist one', async () => {
    const waitlist = createApiWaitlist({ env: {} });
    // A filled honeypot is accepted and discarded before storage, so this needs no database.
    const reply = await waitlist.join({ email: 'a@example.com', use_case: CONNECT_USE_CASE, source: 'connect-move-out', consent: true, website: 'bot' });
    expect(reply.message).toContain('XIO Connect');
  });

  it('say plainly that no property-software link exists', () => {
    for (const system of SYSTEMS) {
      for (const page of pages.filter((item) => item.path.startsWith(`/connect/${system.slug}/`))) {
        expect(page.html).toContain(`XIO Connect does not connect to ${esc(system.name)}.`);
        expect(page.html).toContain('is not affiliated with, endorsed by or sponsored by');
      }
    }
  });

  it('mark the unbuilt feature as unbuilt and offer no demo for it', () => {
    for (const question of QUESTIONS) {
      const page = pages.find((item) => item.path === `/connect/q/${question.slug}/`);
      if (question.status === 'planned') {
        expect(page?.html).toContain('This is not built.');
        expect(page?.html.includes('data-origin-path')).toBe(false);
      } else {
        expect(page?.html).toContain('From the <a href="#try">Maple Court</a> record');
        expect(page?.html).toContain('data-origin-path="/mcp"');
      }
    }
  });

  it('show real answers from the demo record, with their labels', () => {
    const shutoffs = sampleAnswer({ tool: 'find_shutoff', args: { utility: 'water', unit: '4B' } });
    expect(shutoffs).toContain('behind the boiler: the right vertical pipe marked B, red handle');
    expect(shutoffs).toContain('Start here');
    expect(shutoffs).toContain('<span class="label unknown">unknown</span>');
    const warranty = sampleAnswer({ tool: 'find_asset', args: { query: 'water heater' } });
    expect(warranty).toContain('Ended May 2025');
    expect(warranty).toContain('<span class="label estimated">estimated</span>');
    const history = sampleAnswer({ tool: 'get_history', args: { asset_id: 'as-boiler' } });
    expect(history).toContain('invoice H-4471 (photo)');
    expect(history).toContain('No invoice on file.');
  });

  it('link only to pages that exist', () => {
    for (const page of pages) {
      for (const [, href] of page.html.matchAll(/href="(\/[^"#?]*)/g)) {
        if (href === '/') continue;
        const file = href.endsWith('/') ? `${href}index.html` : href;
        if (!existsSync(path.join(PUBLIC, file))) throw new Error(`${page.path} links to ${href}, which is not in public/`);
      }
    }
  });

  it('promise only the retention the store keeps', () => {
    expect(CONNECTOR_LIMITS.usageKeepDays).toBe(CONNECTOR_RETENTION.usageDays);
    const privacy = pages.find((item) => item.path === CONNECT_PRIVACY_PATH)?.html || '';
    expect(privacy).toContain(`Daily usage counts: ${CONNECTOR_RETENTION.usageDays} days, then deleted.`);
    expect(privacy).toContain('We use them to answer and do not store or log them.');
    expect(privacy.includes('data-connect-join')).toBe(false);
    expect(privacy).toContain('Requests for human review.');
    expect(privacy).toContain('amount and currency, link ID, building version, timestamps, owner decision and reason');
    expect(privacy).toContain('The signed-in owner can see and decide review requests.');
    expect(privacy).toContain(`Request and server logs: ${CONNECTOR_RETENTION.logDays} days.`);
    expect(privacy).toContain(`each daily backup of the database is kept for ${CONNECTOR_RETENTION.backupDays} days`);
    // Everything the store keeps about a building is named, and none of it is said to vanish from backups at once.
    for (const kept of ['Private packets.', 'Saved robot plans.', 'Links.', 'A record of each call.', 'Network addresses.', 'Sign-ups.']) expect(privacy).toContain(`<strong>${kept}</strong>`);
    expect(privacy).toContain('Anything deleted from the database stays in earlier backups until they are deleted too.');
    expect(privacy.includes('for good')).toBe(false);
    for (const page of pages) expect(page.html).toContain('<a href="/connect/privacy/">Privacy</a>');
  });

  it('count sign-ups per page without names or addresses', () => {
    const demand = demandByPage([
      { source: 'connect-move-out', email: 'a@example.com', updated_at: '2026-12-19T10:00:00.000Z' },
      { source: 'connect-move-out', email: 'b@example.com', updated_at: '2026-12-20T10:00:00.000Z' },
      { source: 'connect', email: 'c@example.com' },
      { source: 'api', email: 'd@example.com' },
    ]);
    expect(demand.total).toBe(3);
    expect(demand.pages[0]).toEqual({ path: '/connect/q/move-out/', source: 'connect-move-out', title: QUESTIONS[4].question, signups: 2, latest: '2026-12-20T10:00:00.000Z' });
    expect(JSON.stringify(demand).includes('@')).toBe(false);
  });
});
