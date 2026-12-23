/**
 * One product faces the public, on every XIO site: Grace (docs/NAMING.md). BrainSNN is the software behind her, and each
 * page with a footer says so in these words. Hand-written pages copy the line; oneProduct.test.js fails if one drifts.
 */
export const GRACE = Object.freeze({
  name: 'Grace',
  /** The product with its maker: a logo, the end of a page title, the connector's name in Claude or ChatGPT. */
  signature: 'Grace by XIO',
  url: 'https://www.xioai.co/',
  line: 'BrainSNN is the scan and simulation engine behind Grace, XIO’s AI teammate.',
});

/** The line as HTML, with her name linked to her own site, in a new tab like every other link that leaves this one. */
export function graceLineHtml() {
  return GRACE.line.replace(GRACE.name, `<a href="${GRACE.url}" target="_blank" rel="noopener">${GRACE.name}</a>`);
}
