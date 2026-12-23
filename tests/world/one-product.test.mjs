import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { GRACE } from '../../brainsnn-r3f-app/src/lib/oneProduct.js';

// The places outside brainsnn-r3f-app that say one product faces the public, Grace (docs/NAMING.md). The site itself is
// checked in src/lib/oneProduct.test.js: production runs that folder's tests on their own.
const repo = path => readFile(new URL(`../../${path}`, import.meta.url), 'utf8');
const plain = text => text.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/\s+/g, ' ');

test('the README and the naming rule say what BrainSNN is to Grace, in the site’s own words', async () => {
  assert.ok(plain(await repo('README.md')).slice(0, 800).includes(GRACE.line), 'README.md opens with it');
  assert.ok(plain(await repo('docs/NAMING.md')).includes(GRACE.line), 'docs/NAMING.md states it');
});

test('the naming rule covers every name the site check refuses', async () => {
  const [rule, check] = await Promise.all([repo('docs/NAMING.md'), repo('brainsnn-r3f-app/src/lib/oneProduct.test.js')]);
  for (const name of ['XIO Connect', 'BrainSNN Replay', 'XIO Verified', 'XIO Vision', 'Grace Omni', 'CRUMB']) {
    assert.ok(rule.includes(`| ${name} |`), `docs/NAMING.md says what to write instead of ${name}`);
    assert.ok(check.includes(name), `the check knows ${name}`);
  }
});
