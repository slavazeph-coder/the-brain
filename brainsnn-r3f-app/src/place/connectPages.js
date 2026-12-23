/**
 * The building-record pages under /connect/: the landing page, the water-loss
 * packet page for restoration contractors, the verified records page, one page per
 * question a building record answers, and one page per property-management
 * system and assistant.
 * scripts/build-connect-pages.mjs renders them, and the packet downloads, into
 * public/connect/; connectPages.test.js fails if the files drift from this.
 *
 * The ontology page (ontology.js) and the privacy page have no form.
 *
 * Every page says plainly what works today and what does not, because each
 * page's sign-up form is also how demand is measured: a sign-up on the
 * move-out page is a vote for building move-out evidence, and a sign-up on
 * the AppFolio page is a vote for AppFolio work orders beside the record.
 */

import { ONTOLOGY_PATH } from './ontology.js';

/**
 * XIO Connect's own address. It serves this same site with /connect/ as its
 * front page, and /mcp answers there too (connectHostHome in
 * src/server/connectStatic.js, and the Origin allowlist in server.ts). Pages
 * keep www.brainsnn.com as their canonical address.
 */
export const CONNECT_HOST = 'connect.xioai.co';

/** Where a feature stands. Shown on its page in these words. */
export const STATUS = Object.freeze({
  live: 'Works today',
  partial: 'Partly built',
  pilot: 'Works today for pilots',
  planned: 'Not built yet',
});

export const QUESTIONS = Object.freeze([
  {
    slug: 'shutoffs',
    question: 'Where do I shut off the water to 4B?',
    title: 'Find the right shutoff, nearest first',
    status: 'live',
    summary: 'The unit\'s own valve, then its riser, then the building main, each with its label and, where the manager verified them, the steps.',
    needs: ['Each valve, meter and panel tagged on a walk, with a photo', 'Which units each one serves', 'Steps only where someone checked them on that valve'],
    sample: { tool: 'find_shutoff', args: { utility: 'water', unit: '4B' } },
  },
  {
    slug: 'service-history',
    question: 'When was the boiler last serviced, and is that on paper?',
    title: 'Service history that says what is proven',
    status: 'live',
    summary: 'Newest first, for one piece of equipment, one unit or the whole building. A visit with an invoice on file is observed; one somebody remembers is estimated.',
    needs: ['Visits entered from invoices, reports and memory', 'Each visit linked to its equipment or unit'],
    sample: { tool: 'get_history', args: { asset_id: 'as-boiler' } },
  },
  {
    slug: 'warranty',
    question: 'Is the water heater still under warranty?',
    title: 'Warranty and equipment details, labeled',
    status: 'partial',
    summary: 'Make, model, serial, install date and warranty, read from the rating plate photo and the paperwork you have. Reading warranty terms from invoice photos automatically is not built.',
    needs: ['A photo of each rating plate', 'Install invoices where you have them'],
    sample: { tool: 'find_asset', args: { query: 'water heater' } },
  },
  {
    slug: 'vendor-brief',
    question: 'Brief the plumber before they arrive.',
    title: 'Give a contractor the building, for a week',
    status: 'pilot',
    summary: 'Make a link that expires in seven days and send it to the plumber: their own assistant can then answer where the riser is and what was done last time. Revoke it when the job is done.',
    needs: ['A private link with an end date, made in the owner console'],
    sample: { tool: 'find_shutoff', args: { utility: 'water' } },
  },
  {
    slug: 'move-out',
    question: 'What did 4B look like at move-in?',
    title: 'Move-in and move-out evidence',
    status: 'planned',
    summary: 'Dated photos of each room at move-in, so a move-out dispute is settled by what was recorded rather than by memory. Not built: sign up if you would use it, and say how many units turn over a year.',
    needs: ['A room-by-room walk at each move-in'],
    sample: null,
  },
]);

export const SYSTEMS = Object.freeze([
  { slug: 'appfolio', name: 'AppFolio' },
  { slug: 'yardi', name: 'Yardi' },
  { slug: 'buildium', name: 'Buildium' },
  { slug: 'rent-manager', name: 'Rent Manager' },
]);

export const ASSISTANTS = Object.freeze([
  { slug: 'claude', name: 'Claude', owner: 'Anthropic' },
  { slug: 'chatgpt', name: 'ChatGPT', owner: 'OpenAI' },
]);

/**
 * Prompts to paste once the demo connector is added. Each one is answered by
 * the tools it names, on the demo as it is today; connectPages.test.js checks
 * every tool named here is one the demo connector serves.
 */
export const PROMPTS = Object.freeze({
  managers: Object.freeze([
    { text: 'There is water coming through the ceiling of 4B at Maple Court. Which shutoff do I close first, and what does the record not know?', tools: ['find_shutoff'] },
    { text: 'When was the boiler at Maple Court last serviced, and is that visit backed by an invoice?', tools: ['get_history'] },
    { text: 'Is the water heater at Maple Court still under warranty? Say how you know.', tools: ['find_asset'] },
    { text: 'Who do I call at night at Maple Court, and for what?', tools: ['get_place'] },
    { text: 'What is still missing from the Maple Court water-loss packet, and which of it is mine to do as the building manager?', tools: ['get_claim_packet'] },
  ]),
  restoration: Object.freeze([
    { text: 'List everything still missing from the Maple Court water-loss packet before it goes to the estimator, with the next step for each.', tools: ['get_claim_packet'] },
    { text: 'Has the 3B kitchen at Maple Court dried? Compare the latest reading at each spot with the dry standard.', tools: ['get_claim_packet'] },
    { text: 'Which sizes and wet areas in the Maple Court packet are estimates, and how was each one taken?', tools: ['get_claim_packet'] },
    { text: 'Who approved the work on the Maple Court loss, up to what amount, what shows it, and what is still waiting for approval?', tools: ['get_claim_packet'] },
    { text: 'Which shutoff stopped the water at Maple Court, and what does the building record say about the valves in 4B itself?', tools: ['get_claim_packet', 'find_shutoff'] },
  ]),
});

// Replay is an interactive page authored under public/connect/replay/, separate from the generated pages.
export const REPLAY_PATH = '/connect/replay/';
export const HOTEL_LINEN_PROMPT = 'Use replay_hotel for the fictional hotel. Can Grace plan 24 linen deliveries in 35 minutes without staff clearing the cart? Compare the two simulated outcomes and describe what a site operator still needs to check.';

/** The restoration page. Its sign-ups count toward water-loss packets. */
export const RESTORATION_PATH = '/connect/restoration/';

/** The verified records page: the criteria, the registry lookup and the founding-reviewer sign-up. */
export const VERIFIED_PATH = '/connect/verified/';

/** Files the restoration page offers, written beside the pages. */
export const CONNECT_DOWNLOADS = Object.freeze([
  Object.freeze({ path: '/connect/packet/maple-court-water-loss.json', title: 'The Maple Court water-loss packet (made up)' }),
  Object.freeze({ path: '/connect/packet/blank-water-loss.json', title: 'A blank water-loss packet' }),
]);

/**
 * Every generated page with the waitlist source its form sends, so the owner
 * console can count sign-ups per page.
 * @type {ReadonlyArray<{ path: string, source: string, title: string, kind: 'home' | 'restoration' | 'verified' | 'question' | 'system', question?: any, system?: any, assistant?: any }>}
 */
export const CONNECT_PAGES = Object.freeze([
  { path: '/connect/', source: 'connect', title: 'Grace’s building record', kind: 'home' },
  { path: RESTORATION_PATH, source: 'connect-restoration', title: 'Water-loss packets for restoration', kind: 'restoration' },
  { path: VERIFIED_PATH, source: 'connect-verified', title: 'Verified records', kind: 'verified' },
  ...QUESTIONS.map((question) => ({ path: `/connect/q/${question.slug}/`, source: `connect-${question.slug}`, title: question.question, kind: 'question', question })),
  ...SYSTEMS.flatMap((system) => ASSISTANTS.map((assistant) => ({
    path: `/connect/${system.slug}/${assistant.slug}/`,
    source: `connect-${system.slug}-${assistant.slug}`,
    title: `${system.name} with ${assistant.name}`,
    kind: 'system',
    system,
    assistant,
  }))),
].map((page) => Object.freeze(page)));

/** Generated pages without a sign-up form: the privacy page and the ontology (ontology.js). */
export const CONNECT_PRIVACY_PATH = '/connect/privacy/';

/** Paths of every generated page, for the sitemap. */
export const CONNECT_PATHS = Object.freeze([...CONNECT_PAGES.map((page) => page.path), CONNECT_PRIVACY_PATH, ONTOLOGY_PATH]);

/** Waitlist sources the pages send, one per page. */
export const CONNECT_SOURCES = Object.freeze(CONNECT_PAGES.map((page) => page.source));

/** The waitlist use case every XIO Connect form sends. */
export const CONNECT_USE_CASE = 'building-answers';

/**
 * Sign-ups per page from the waitlist, without names or addresses. A person
 * who signs up twice is counted once, on the page they used last, because
 * the waitlist keeps one row per address.
 * @param {ReadonlyArray<{ source?: string, use_case?: string, updated_at?: string }>} entries
 */
export function demandByPage(entries) {
  const counts = new Map(CONNECT_PAGES.map((page) => [page.source, { path: page.path, source: page.source, title: page.title, signups: 0, latest: null }]));
  for (const entry of entries) {
    const row = counts.get(String(entry.source || ''));
    if (!row) continue;
    row.signups += 1;
    if (entry.updated_at && (!row.latest || entry.updated_at > row.latest)) row.latest = entry.updated_at;
  }
  const pages = [...counts.values()].sort((a, b) => b.signups - a.signups || a.path.localeCompare(b.path));
  return { total: pages.reduce((sum, row) => sum + row.signups, 0), pages };
}
