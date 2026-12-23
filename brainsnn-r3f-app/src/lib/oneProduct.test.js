// One product faces the public, on every XIO site: Grace. XIO is the company that makes her. BrainSNN is the name of this
// site and of the software behind her. Everything else is said by what it does, never by a name of its own. The rule, and
// what to write instead of each name, is in docs/NAMING.md.
//
// This reads the pages, their scripts, and what the connector tells an assistant, and fails on a second product name.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from '../test/tinyVitest.js';
import { renderConnectPages } from '../place/renderConnectPages.js';
import { GRACE, graceLineHtml } from './oneProduct.js';
import { SITEMAP_PATHS } from './sitemap.js';

const read = (/** @type {string} */ file) => readFileSync(join(process.cwd(), file), 'utf8');

/** Each name a visitor should not meet, and what to write in its place. @type {[RegExp, string][]} */
const NAMES = [
  [/\bXIO C(?:onnect|ONNECT)\b/g, '"Grace" for the product, or "the building record" and "the connector" for what they do'],
  [/\bXIO V(?:erified|ERIFIED)\b/g, '"verified record"'],
  [/\bXIO V(?:ision|ISION)\b/g, '"the scan"'],
  [/\bBrainSNN Replay\b/g, '"the hotel with Grace" or "the simulation"'],
  [/\bGrace O(?:mni|MNI)\b/g, '"Grace"'],
  [/\bCRUMB\b/g, '"handoff file"'],
];

/** Where a name stays, and how many times. Nothing else is let through. @type {Record<string, number>} */
const MAY = {
  // The policy says once what the connector was called before: in the page, and in the file that writes the page.
  'public/connect/privacy/index.html': 1,
  'src/place/renderConnectPages.js': 1,
  // An assistant that knows the old name is told, once, what it is now.
  'public/llms.txt': 1,
  // The first and last line of the handoff file format itself.
  'public/continuity/successor.mjs': 2,
};

/** @param {string} folder @param {RegExp} kinds @returns {string[]} */
function files(folder, kinds) {
  return readdirSync(join(process.cwd(), folder), { withFileTypes: true }).flatMap((entry) => {
    const path = `${folder}/${entry.name}`;
    if (entry.isDirectory()) return ['vendor', 'node_modules', 'fonts'].includes(entry.name) ? [] : files(path, kinds);
    return kinds.test(entry.name) && !/\.test\.\w+$/.test(entry.name) ? [path] : [];
  });
}

/** What a reader can meet in a file: not comments, and not the log lines and start-up errors only we see. */
function words(/** @type {string} */ file, text = read(file)) {
  if (/\.(html|txt|json|webmanifest)$/.test(file)) return text.replace(/<!--[\s\S]*?-->/g, '');
  return text
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|\s)\/\/.*$/gm, '$1')
    .split('\n').filter((line) => !/\bconsole\.|\bwarn\(|throw new Error\(/.test(line)).join('\n');
}

const said = (/** @type {string} */ text) => NAMES.flatMap(([name, instead]) => [...text.matchAll(name)].map((found) => ({
  name: found[0], instead, near: text.slice(Math.max(0, found.index - 50), found.index + 70).replace(/\s+/g, ' ').trim(),
})));

describe('one product faces the public: Grace (docs/NAMING.md)', () => {
  const reading = [
    ...files('public', /\.(html|mjs|js|txt|json|webmanifest)$/),
    ...files('src/app', /\.(jsx?|tsx?)$/),
    ...files('src/features', /\.(jsx?|tsx?)$/),
    ...files('src/place', /\.js$/),
    ...files('src/server', /^(?:place\w*|graceHotelReplay|apiWaitlist)\.js$/),
    'src/lib/routeMeta.js', 'index.html', 'metadata.json', 'server.ts',
  ];

  it('names no second product where a visitor or an assistant reads', () => {
    expect(reading.length).toBeGreaterThan(400);
    const wrong = reading.flatMap((file) => {
      const found = said(words(file));
      return found.length > (MAY[file] ?? 0) ? found.map((one) => `${file}: "...${one.near}..." says ${one.name}. Write ${one.instead}.`) : [];
    });
    expect(wrong).toEqual([]);
  });

  it('lets an old name through only where it is still needed', () => {
    for (const [file, times] of Object.entries(MAY)) expect(`${file}: ${said(words(file)).length}`).toBe(`${file}: ${times}`);
  });

  it('catches each name in page text and code, and leaves comments and addresses alone', () => {
    for (const text of ['<p>Try XIO Connect</p>', '<b>XIO CONNECT</b>', 'an XIO Verified record', 'BrainSNN / XIO Vision', 'Open BrainSNN Replay', 'Grace Omni', 'a CRUMB file']) {
      expect(`${text}: ${said(words('a.html', text)).length}`).toBe(`${text}: 1`);
    }
    for (const text of ["say('XIO Connect'); // a note", "const at = 'https://www.brainsnn.com/'; say('XIO Connect')"]) expect(said(words('a.mjs', text))).toHaveLength(1);
    for (const text of ['// XIO Connect', '/* XIO Connect\n pages */', "fetch('/api/xio-connect/')", "console.warn('XIO Connect')", 'Grace by XIO', 'BrainSNN']) expect(said(words('a.mjs', text))).toHaveLength(0);
  });

  it('says on every page with a footer that BrainSNN is what works behind Grace', () => {
    const pages = SITEMAP_PATHS.filter((path) => path.endsWith('/') || path.endsWith('.html')).map((path) => `public${path}${path.endsWith('/') ? 'index.html' : ''}`)
      .concat('public/world/index.html').filter((file) => existsSync(join(process.cwd(), file)) && read(file).includes('<footer'));
    expect(pages.length).toBeGreaterThan(25);
    expect(pages.filter((file) => !read(file).includes(graceLineHtml()))).toEqual([]);
    const footer = read('src/app/PublicNav.jsx');
    expect(footer).toContain("import { GRACE } from '../lib/oneProduct.js';");
    expect(footer).toContain('{BEFORE_GRACE}<a href={GRACE.url}');
    expect(GRACE.line.split(GRACE.name)).toHaveLength(2); // the footer links the one mention of her name
  });

  it('puts her name on the building-record pages, their shared picture and their tour', () => {
    for (const page of renderConnectPages()) {
      expect(page.html).toContain('<a class="brand" href="/connect/"><b>Grace</b> by XIO</a>');
      expect(page.html.match(/<title>([^<]*)<\/title>/)?.[1] ?? '').toMatch(/Grace/);
      const [, picture] = page.html.match(/property="og:image" content="https:\/\/www\.brainsnn\.com([^"]+)"/) ?? [];
      expect(['/connect/maple-court.jpg', '/og-image.png']).toContain(picture);
      expect(existsSync(join(process.cwd(), `public${picture}`))).toBe(true);
    }
    expect(existsSync(join(process.cwd(), 'public/connect/maple-court-tour.mp4'))).toBe(true);
    expect(files('public/connect', /^xio-connect\./)).toEqual([]);
  });
});
