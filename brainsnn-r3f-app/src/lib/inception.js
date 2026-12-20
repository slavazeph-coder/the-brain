/**
 * NVIDIA Inception membership, said one way everywhere on the site.
 *
 * XIO AI Solutions, the company behind BrainSNN, is a member of NVIDIA
 * Inception, NVIDIA's program for startups; docs/world-native-intelligence.md
 * and the other world docs record it as company-confirmed. It is a
 * membership. The site never calls it a partnership, a certification or an
 * endorsement, and never attaches it to a product claim.
 * src/lib/inception.test.js holds every page to this wording.
 *
 * The official badge artwork comes only from the NVIDIA Inception member
 * portal and is used unaltered. Until that file is committed under
 * public/brand/, pages show this text badge instead; no NVIDIA logo is drawn
 * here.
 */
export const INCEPTION = Object.freeze({
  label: 'Member of NVIDIA Inception',
  sentence: 'XIO AI Solutions, the company behind BrainSNN, is a member of NVIDIA Inception.',
  notCertification: 'Membership is not an NVIDIA certification, endorsement or partnership.',
  url: 'https://www.nvidia.com/en-us/startups/',
});

/** The badge as HTML, exactly as every static and generated page carries it. */
export function inceptionBadgeHtml() {
  return `<a class="inception-badge" href="${INCEPTION.url}" target="_blank" rel="noopener" title="${INCEPTION.sentence}">${INCEPTION.label}</a>`;
}
