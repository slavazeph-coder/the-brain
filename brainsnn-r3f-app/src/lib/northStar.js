/**
 * BrainSNN's north star (docs/north-star.md): the words every front door opens with. The homepage, index.html, the
 * README and llms.txt are written out by hand. src/lib/northStar.test.js and tests/world/north-star.test.mjs fail when one
 * of them says something else.
 */
export const NORTH_STAR = Object.freeze({
  line: 'Ask the building. Get an answer you can check.',
  promise: 'BrainSNN keeps one checked record of a building: what is there, how we know, and what is still missing.',
  // Search results cut a description at about 160 characters.
  description: 'One record for each building: what is there, how we know and what is missing. Try a hotel, a water job or a practice room, then check scale in your own space.',
  positioning: 'building-record-v1',
});
