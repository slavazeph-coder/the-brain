/**
 * BrainSNN's north star (docs/north-star.md): the product promise and the demo headline. The homepage, index.html, the
 * README and llms.txt are written out by hand. src/lib/northStar.test.js and tests/world/north-star.test.mjs fail when one
 * of them says something else.
 */
export const NORTH_STAR = Object.freeze({
  headline: 'From physical to digital.',
  line: 'Ask the building. Get an answer you can check.',
  promise: 'BrainSNN keeps one checked record of a building: what is there, how we know, and what is still missing.',
  // Search results cut a description at about 160 characters.
  description: 'Turn a phone video into a 3D model. Try a hotel delivery with Grace, move a cart and see how the robot’s route changes. Or start with your own space.',
  positioning: 'building-record-v1',
});
