// docs/brand-layer.md promises that every page loads public/brand/brand.css last and sits on the one dark ground.
// Nine tool pages once shipped without it (no self-hosted Inter, no brand title face, no brand focus ring) and
// six loaded it before their own stylesheet, so nothing caught the drift. This test is that catch.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const app = fileURLToPath(new URL('../../brainsnn-r3f-app/', import.meta.url));
const GROUND = '#06060a';

// Pages that are not part of the site's look, with the reason.
const EXEMPT = new Map([
  ['public/world/street/template.html', 'export template: copied into a downloaded bundle and opened offline'],
]);

function htmlFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return htmlFiles(path);
    return entry.name.endsWith('.html') ? [relative(app, path)] : [];
  });
}

const pages = ['index.html', ...htmlFiles(join(app, 'public'))].filter(page => !EXEMPT.has(page)).sort();

function head(page) {
  const html = readFileSync(join(app, page), 'utf8');
  const end = html.search(/<\/head>/i);
  assert.ok(end > 0, `${page} has a </head>`);
  return html.slice(0, end);
}

test('the page list covers the site', () => {
  assert.ok(pages.length >= 40, `expected at least 40 pages, found ${pages.length}`);
  for (const page of EXEMPT.keys()) assert.ok(htmlFiles(join(app, 'public')).includes(page), `${page} still exists`);
});

test('every page loads brand.css after its own stylesheets', () => {
  const missing = [], early = [];
  for (const page of pages) {
    const sheets = [...head(page).matchAll(/<link\b[^>]*\brel=["']?stylesheet\b[^>]*>|<style\b/gi)].map(m => m[0]);
    const at = sheets.findIndex(tag => /href=["']\/brand\/brand\.css["']/.test(tag));
    if (at < 0) missing.push(page);
    else if (at !== sheets.length - 1) early.push(page);
  }
  assert.deepEqual(missing, [], 'add <link rel="stylesheet" href="/brand/brand.css"> as the last stylesheet in <head>');
  assert.deepEqual(early, [], 'move the brand.css link after the page\'s own stylesheets');
});

test('every theme colour is the one dark ground', () => {
  const off = [];
  for (const page of pages) {
    for (const tag of head(page).match(/<meta\b[^>]*name=["']theme-color["'][^>]*>/gi) || []) {
      const value = (tag.match(/content=["']([^"']+)["']/i) || [])[1] || '';
      if (value.toLowerCase() !== GROUND) off.push(`${page}: ${value}`);
    }
  }
  assert.deepEqual(off, [], `theme-color should be ${GROUND} (--b-dark-bg in brand.css)`);
});

test('brand.css defines the ground every page uses', () => {
  const css = readFileSync(join(app, 'public/brand/brand.css'), 'utf8');
  assert.match(css, new RegExp(`--b-dark-bg:\\s*${GROUND}`, 'i'));
});
