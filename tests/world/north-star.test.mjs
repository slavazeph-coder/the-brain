import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { NORTH_STAR } from '../../brainsnn-r3f-app/src/lib/northStar.js';

// The places outside brainsnn-r3f-app that say the north star (docs/north-star.md). They cannot be checked in
// src/lib/northStar.test.js: production runs that folder's tests on their own, without the rest of the repository.
const repo = path => readFile(new URL(`../../${path}`, import.meta.url), 'utf8');
const flat = text => text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

test('the README and the north star itself open with the line and the promise', async () => {
  for (const path of ['README.md', 'docs/north-star.md']) {
    const top = flat(await repo(path)).slice(0, 700);
    assert.ok(top.includes(NORTH_STAR.line), `${path} opens with the line`);
    assert.ok(top.includes(NORTH_STAR.promise), `${path} opens with the promise`);
  }
});

test('the deploy and live checks look for the page title and marker', async () => {
  for (const name of ['brainsnn-app-deploy.yml', 'brainsnn-live-verify.yml']) {
    const text = await repo(`.github/workflows/${name}`);
    assert.ok(text.includes(`grep -Fq "BrainSNN | ${NORTH_STAR.line}" /tmp/brainsnn-home.html`), `${name} looks for the title`);
    assert.ok(text.includes(`grep -Fq "${NORTH_STAR.positioning}" /tmp/brainsnn-home.html`), `${name} looks for the marker`);
  }
});
