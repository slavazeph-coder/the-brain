/**
 * What a restoration company pays, in US dollars. The restoration page prints
 * these and public/llms.txt repeats the pilot; connectPages.test.js holds both
 * to this file. To change a price, edit it here, run npm run build:connect and
 * fix the line in llms.txt the test names.
 */
export const RESTORATION_PRICING = Object.freeze({
  /** Paid once. */
  pilot: 2500,
  /** Built from the company's own recent water losses. */
  pilotPackets: 10,
  /** The largest company the pilot price covers. */
  pilotBranches: 5,
  /** The plan after the pilot. The pilot comes off its first month. */
  monthlyPerRegion: 2500,
});

/** 2500 as "$2,500". @param {number} dollars */
export const usd = (dollars) => `$${dollars.toLocaleString('en-US')}`;
