import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from '../test/tinyVitest.js';
import { INCEPTION, inceptionBadgeHtml } from './inception.js';
import { renderConnectPages } from '../place/renderConnectPages.js';

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (file) => readFileSync(path.join(APP, file), 'utf8');

/** Every file under a folder with one of the extensions, skipping vendored code. */
function files(dir, extensions) {
  const found = [];
  for (const entry of readdirSync(path.join(APP, dir), { withFileTypes: true })) {
    const rel = path.join(dir, entry.name);
    if (entry.isDirectory()) { if (!['vendor', 'node_modules', 'fonts'].includes(entry.name)) found.push(...files(rel, extensions)); }
    else if (extensions.some((extension) => entry.name.endsWith(extension))) found.push(rel);
  }
  return found;
}

// Wording a member must not use about the program: it is a membership, not a partnership, certification or endorsement.
const OVERCLAIM = /\b(?:nvidia|inception)\s+partner\b|\bpartner(?:ed)?\s+(?:of|with)\s+nvidia\b|\bnvidia[- ](?:certified|endorsed|approved)\b|\b(?:certified|endorsed|approved)\s+by\s+nvidia\b/i;

describe('NVIDIA Inception badge', () => {
  it('says membership, names the member company and links the program', () => {
    expect(INCEPTION.label).toBe('Member of NVIDIA Inception');
    expect(INCEPTION.sentence).toMatch(/^XIO AI Solutions, the company behind BrainSNN, is a member of NVIDIA Inception\.$/);
    expect(INCEPTION.url).toBe('https://www.nvidia.com/en-us/startups/');
    const html = inceptionBadgeHtml();
    expect(html).toContain('class="inception-badge"');
    expect(html).toContain(`>${INCEPTION.label}</a>`);
    expect(html).toContain('rel="noopener"');
  });

  it('appears, the same everywhere, on the companies and trust pages and every building-record page', () => {
    for (const file of ['public/companies/index.html', 'public/trust/index.html']) expect(read(file)).toContain(inceptionBadgeHtml());
    expect(read('public/trust/index.html')).toContain(INCEPTION.notCertification);
    for (const page of renderConnectPages()) expect(page.html).toContain(inceptionBadgeHtml());
  });

  it('appears in the shared footer of the app, from the same definition', () => {
    const footer = read('src/app/PublicNav.jsx');
    expect(footer).toContain("import { INCEPTION } from '../lib/inception.js';");
    expect(footer).toContain('className="inception-badge" href={INCEPTION.url}');
    expect(read('public/brand/brand.css')).toContain('a[href].inception-badge {');
  });

  it('is never written up as a partnership, certification or endorsement', () => {
    const sources = [
      ...files('public', ['.html', '.mjs', '.txt', '.json']),
      ...files('src', ['.js', '.jsx', '.ts', '.tsx']).filter((file) => !file.endsWith('.test.js')),
    ];
    const offenders = sources.filter((file) => OVERCLAIM.test(read(file)));
    expect(offenders).toEqual([]);
  });

  it('uses badge artwork only if the official file is committed', () => {
    const pages = files('public', ['.html']).concat(['src/app/PublicNav.jsx']);
    for (const file of pages) {
      for (const [, src] of read(file).matchAll(/src="(\/brand\/[^"]*inception[^"]*)"/gi)) expect(existsSync(path.join(APP, 'public', src))).toBe(true);
    }
  });
});
