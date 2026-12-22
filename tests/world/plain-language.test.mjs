// The first things anyone reads (the homepage's first screen, the Workspace intro, the guided tour and the robot game) must be clear
// to a young reader. Flesch-Kincaid grade at most 6, and none of the industry words that lose a first-time visitor.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { TOUR_STEPS } from '../../brainsnn-r3f-app/public/world/tour.mjs';
import { LEVELS } from '../../brainsnn-r3f-app/public/world/game-core.mjs';

const app = new URL('../../brainsnn-r3f-app/', import.meta.url);
const JARGON = /\b(digital twin|DXF|IFC|API|metric|spatial|reconstruct\w*|pipeline|USD|glTF|evidence|workflow|deploy\w*)\b/i;

function syllables(word) {
  let w = word.toLowerCase().replace(/[^a-z]/g, '');
  if (!w) return 0;
  if (w.length <= 3) return 1;
  w = w.replace(/(?:[^laeiouy]es|ed|[^laeiouy]e)$/, '').replace(/^y/, '');
  return Math.max(1, (w.match(/[aeiouy]{1,2}/g) || []).length);
}
export function grade(text) {
  const sentences = Math.max(1, (text.match(/[.!?]+(\s|$)/g) || []).length);
  const words = text.split(/\s+/).filter(w => /[a-z0-9]/i.test(w));
  const syl = words.reduce((n, w) => n + syllables(w), 0);
  return 0.39 * (words.length / sentences) + 11.8 * (syl / words.length) - 15.59;
}
// Click handlers go first: the > in an arrow function would end the tag early and leave code to be scored as words.
const strip = html => html.replace(/ on[A-Z]\w*=\{\(\) => .*?\)\}(?=[\s>])/g, '').replace(/<[^>]+>/g, ' ').replace(/\{[^}]*\}/g, ' ').replace(/\s+/g, ' ').trim();

async function blocks() {
  const door = await readFile(new URL('src/app/FrontDoor.jsx', app), 'utf8');
  const replay = door.match(/<section className="fd-replay"[^>]*>([\s\S]*?)<\/section>/)?.[1] ?? '';
  const asks = door.match(/<section className="fd-asks"[^>]*>([\s\S]*?)<\/section>/)?.[1] ?? '';
  const hero = door.match(/<section className="fd-hero"[^>]*>([\s\S]*?)<\/section>/)?.[1] ?? '';
  const world = await readFile(new URL('public/world/index.html', app), 'utf8');
  const intro = world.match(/<p class="intro">([\s\S]*?)<\/p>/)[1];
  const steps = world.match(/<ol class="workspace-steps"[^>]*>([\s\S]*?)<\/ol>/)[1];
  return [
    ['homepage first screen', strip(replay)],
    ['homepage questions', strip(asks)],
    ['robot game', strip(hero).replace(/\bPlay\b|For companies/g, '')],
    ['Workspace intro', strip(intro)],
    ['Workspace steps', strip(steps).replace(/\s*(?=\b(?:Film|See it|Use it)\b)/g, ' ')],
    ...TOUR_STEPS.map(step => [`tour: ${step.title}`, `${step.title}. ${step.say}`]),
    ...LEVELS.map(level => [`game: ${level.title}`, `${level.title}. ${level.say}`]),
  ];
}

test('the first screens read at grade 6 or below', async () => {
  for (const [name, text] of await blocks()) {
    assert.ok(text.length > 20, `${name}: found its text`);
    const g = grade(text);
    assert.ok(g <= 6, `${name} reads at grade ${g.toFixed(1)}: "${text}"`);
  }
});

test('the first screens use no industry words', async () => {
  for (const [name, text] of await blocks()) assert.doesNotMatch(text, JARGON, name);
});

test('the grade formula ranks plain text below dense text', () => {
  assert.ok(grade('Film a room. See it in 3D.') < 2);
  assert.ok(grade('Record a phone video and BrainSNN reconstructs a metrically calibrated digital twin with interoperable deliverables.') > 12);
});
