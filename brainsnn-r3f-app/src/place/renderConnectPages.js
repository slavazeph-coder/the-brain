/**
 * Renders the XIO Connect pages listed in connectPages.js to static HTML.
 *
 * The sample answers are not mock-ups: each one is the real output of the
 * record functions the connector serves, run on Maple Court, the made-up demo
 * building. If the demo record or a tool changes, the pages change with it,
 * and connectPages.test.js fails until they are rebuilt with
 * `npm run build:connect`.
 */
import { CONNECT_DOWNLOADS, CONNECT_PAGES, CONNECT_PRIVACY_PATH, QUESTIONS, SYSTEMS, ASSISTANTS, STATUS, CONNECT_USE_CASE, PROMPTS, HOTEL_LINEN_PROMPT, REPLAY_PATH, RESTORATION_PATH, VERIFIED_PATH } from './connectPages.js';
import { LICENCES, LICENCE_CREDIT } from './connectLicences.js';
import { RESTORATION_PRICING, usd } from './connectPricing.js';
import { CONNECTOR_RETENTION } from './connectRetention.js';
import { inceptionBadgeHtml } from '../lib/inception.js';
import { DEMO_PACKET } from './demoPacket.js';
import { DEMO_PLACE } from './demoPlace.js';
import { ONTOLOGY_FILE, ONTOLOGY_PATH, ONTOLOGY_RULES, ONTOLOGY_VERSION, RECORD_FORMATS, RECORD_KINDS, ontologyDocument } from './ontology.js';
import { blankPacket, describePacket } from './packetRecord.js';
import { findAssets, findShutoffs, getHistory, FACT_STATUSES } from './placeRecord.js';
import { createRegistry } from './registry.js';
import { NOT_LISTED, VERIFICATION_CRITERIA, VERIFICATION_STATUSES, VERIFICATION_VERSION } from './verifiedRecord.js';
import { LOOKUP_TONES, lookupView } from '../../public/connect/connect-page.mjs';

import { WALKTHROUGH, previewFacts } from '../../public/connect/maple-court.mjs';

export const SITE = 'https://www.brainsnn.com';
/** The company's site for teams on site. It uses the name XIO Connect too, so the landing page says once, plainly, what is there. */
const GRACE_SITE = 'https://www.xioai.co/';
/** What XIO Connect is, approved by the owner on December 30. The home page of www.xioai.ca has this sentence too, so change both together. */
const XIO_CONNECT_IS = 'XIO Connect is the company OS for contractors and other teams who work on site, and Grace is its principal AI.';

/** A link to a licence by its short name. @param {keyof typeof LICENCES} id */
const licenceLink = (id) => `<a href="${LICENCES[id].url}" rel="license noopener" target="_blank">${LICENCES[id].short}</a>`;

/** Each status's pill takes the colour of the label it is closest to. */
const STATUS_TONE = Object.freeze({ live: 'observed', pilot: 'observed', partial: 'estimated', planned: 'unknown' });

/** @param {unknown} value */
export function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** @param {string} status */
const pill = (status) => `<span class="label ${esc(FACT_STATUSES.includes(status) ? status : 'unknown')}">${esc(FACT_STATUSES.includes(status) ? status : 'unknown')}</span>`;

/** @param {keyof typeof STATUS} status */
const statusPill = (status) => `<span class="label ${STATUS_TONE[status]}">${esc(STATUS[status])}</span>`;

/** Where a labelled fact came from, in one line. @param {any} fact */
function provenance(fact) {
  if (fact.status === 'observed') {
    return [fact.by && `Seen by ${fact.by}`, fact.at && `on ${fact.at}`].filter(Boolean).join(' ') + (fact.evidence ? `. Evidence: ${fact.evidence}` : '');
  }
  if (fact.status === 'estimated') return fact.basis || '';
  return '';
}

/** @param {any} fact */
function factHtml(fact) {
  const text = fact.value ?? `Not recorded. ${fact.next || ''}`.trim();
  const from = provenance(fact);
  return `${pill(fact.status)} ${esc(text)}${from ? `<span class="source">${esc(from)}</span>` : ''}`;
}

const MAPLE = `<a href="#try">Maple Court</a>`;

/** @param {any} answer */
function shutoffAnswer(answer, limit = 3) {
  const items = answer.shutoffs.slice(0, limit).map((shutoff) => {
    const serves = shutoff.scope === 'building' ? 'whole building' : `serves ${shutoff.serves.join(', ')}`;
    const pick = shutoff.id === answer.recommended ? ' <strong class="pick">Start here</strong>' : '';
    return `<li><strong>${esc(shutoff.label)}</strong> <span class="muted">(${esc(serves)})</span>${pick}<br>${factHtml(shutoff.location)}</li>`;
  });
  return `<ol class="reply-list">${items.join('')}</ol>${answer.safety ? `<p class="muted small">${esc(answer.safety)}</p>` : ''}`;
}

/** @param {any} answer */
function historyAnswer(answer) {
  const items = answer.events.map((event) => `<li><strong>${esc(event.at)}</strong> ${esc(event.what)} <span class="muted">${esc(event.by)}${event.cost ? `, ${esc(event.cost)}` : ''}</span><br>${pill(event.status)} <span class="source-inline">${esc(event.evidence || event.basis || '')}</span></li>`);
  return `<ol class="reply-list">${items.join('')}</ol>`;
}

/** @param {any} answer */
function assetAnswer(answer) {
  const asset = answer.matches[0];
  if (!asset) return `<p>${esc(answer.note)}</p>`;
  const wanted = ['make', 'model', 'installed', 'warranty'];
  const rows = wanted.filter((name) => asset.facts[name]).map((name) => `<li><strong>${esc(name[0].toUpperCase() + name.slice(1))}:</strong> ${factHtml(asset.facts[name])}</li>`);
  const last = asset.lastService ? `<li><strong>Last service:</strong> ${pill(asset.lastService.status)} ${esc(asset.lastService.at)}, ${esc(asset.lastService.what)}</li>` : '';
  return `<p><strong>${esc(asset.name)}</strong>: ${factHtml(asset.location)}</p><ul class="reply-list">${rows.join('')}${last}</ul>`;
}

/**
 * The real answer to one sample question, from the demo record.
 * @param {{ tool: string, args: any }} sample
 */
export function sampleAnswer(sample) {
  if (sample.tool === 'find_shutoff') return shutoffAnswer(findShutoffs(DEMO_PLACE, sample.args));
  if (sample.tool === 'get_history') return historyAnswer(getHistory(DEMO_PLACE, { assetId: sample.args.asset_id }));
  if (sample.tool === 'find_asset') return assetAnswer(findAssets(DEMO_PLACE, sample.args));
  throw new Error(`No sample renderer for ${sample.tool}`);
}

/** @param {string} question @param {{ tool: string, args: any }} sample */
function exchange(question, sample) {
  return `<div class="answer"><div class="who">You</div>${esc(question)}</div>
<div class="answer reply"><div class="who">From the ${MAPLE} record, through <code>${esc(sample.tool)}</code></div>
${sampleAnswer(sample)}
</div>`;
}

const LABELS_NOTE = `<p class="muted small">Every location comes with its label: <span class="label observed">observed</span> seen and photographed on a walk, <span class="label estimated">estimated</span> inferred, with the reason given, or <span class="label unknown">unknown</span> not recorded, with what to do instead.</p>`;

/**
 * Prompts to paste into a chat once the connector is on, each with a copy
 * button and the tools that answer it. The prompt is plain text, so all of it
 * shows at any width; the copy button reads it from the element.
 * @param {ReadonlyArray<{ text: string, tools: readonly string[] }>} prompts @param {string} prefix
 */
function promptList(prompts, prefix) {
  const items = prompts.map((prompt, index) => {
    const id = `${prefix}-${index + 1}`;
    return `<li class="card prompt"><p class="prompt-head" id="${id}-head"><strong>Prompt ${index + 1}</strong> <span class="muted small">Answered by ${prompt.tools.map((tool) => `<code>${esc(tool)}</code>`).join(' and ')}</span></p>
<p class="prompt-text" id="${id}">${esc(prompt.text)}</p>
<button class="btn small" type="button" data-copy="${id}" aria-describedby="${id}-head">Copy</button></li>`;
  });
  return `<ol class="prompts">${items.join('')}</ol>`;
}

const CLAUDE_STEPS = `<ol class="steps-list">
<li>Open <a href="https://claude.ai/customize/connectors" rel="noopener" target="_blank">Customize, then Connectors</a> in Claude.</li>
<li>Choose <strong>Add</strong>, then <strong>Add custom connector</strong>.</li>
<li>Paste the address, choose <strong>Continue</strong>, keep <strong>No sign-in</strong>, then <strong>Add</strong>.</li>
<li>In a chat, turn it on from the <strong>+</strong> button under Connectors, and ask.</li>
</ol>
<p class="muted small">The Free plan allows one custom connector. On Team and Enterprise plans an Owner adds it under Organization settings, then everyone connects.</p>`;

const CHATGPT_STEPS = `<ol class="steps-list">
<li>Open <strong>Plugins</strong> on ChatGPT web. Choose <strong>+</strong>, then <strong>Add custom MCP server</strong>.</li>
<li>Name the connection, paste the address under <strong>Connection</strong> and choose no authentication.</li>
<li>Read the risk notice. If you agree, confirm and select <strong>Create as a plugin</strong>.</li>
<li>Review the tools, install the plugin and type <strong>@</strong> in a new chat to select it.</li>
</ol>
<p class="muted small">Availability depends on your account and workspace. An admin may need to enable access. <a href="https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt" rel="noopener noreferrer" target="_blank">ChatGPT setup guide</a>.</p>`;

/**
 * A demo address with its copy button. The page script swaps in the address of
 * the site it was served from, so a staging copy points at staging.
 * @param {string} id @param {string} path @param {string} label
 */
function addressBox(id, path, label) {
  return `<label for="${id}">${esc(label)}</label>
<div class="copybox"><input id="${id}" type="text" readonly value="${esc(`${SITE}${path}`)}" data-origin-path="${esc(path)}"><button class="btn primary" type="button" data-copy="${id}">Copy</button></div>`;
}

/** @param {string} id */
function demoBox(id = 'demo-url') {
  return `<div class="card" id="try">
${addressBox(id, '/mcp', 'Demo connector address')}
<p class="muted small">This address serves Maple Court, a made-up building with made-up phone numbers. Nothing it says applies to a real place. A real building gets its own private address instead.</p>
</div>`;
}

const SOFTWARE = ['AppFolio', 'Yardi', 'Buildium', 'Rent Manager', 'Other', 'None'];
const ASSISTANT_CHOICES = ['Claude', 'ChatGPT', 'Both', 'Neither yet'];
const BUILDINGS = ['1', '2 to 10', '11 to 50', '51 to 200', 'More than 200'];
const BRANCHES = ['1', '2 to 5', '6 to 20', 'More than 20'];
const WATER_JOBS = ['Fewer than 10', '10 to 30', '31 to 100', 'More than 100'];

/** @param {string} name @param {string} label @param {string[]} options @param {string} [selected] */
function select(name, label, options, selected = '') {
  const id = `join-${name}`;
  const opts = ['<option value="">Choose</option>', ...options.map((option) => `<option${option === selected ? ' selected' : ''}>${esc(option)}</option>`)];
  return `<div class="field"><label for="${id}">${esc(label)}</label><select id="${id}" name="${name}">${opts.join('')}</select></div>`;
}

/**
 * The sign-up form. Its source names the page, so the owner console can count
 * sign-ups per page; nothing about the visitor is sent until they submit.
 * `fields` replaces the property-manager questions (buildings, software,
 * assistant) for an audience that has other answers.
 * @param {{ source: string, heading: string, intro: string, button: string, software?: string, assistant?: string, prompt?: string, fields?: string }} options
 */
function joinForm({ source, heading, intro, button, software = '', assistant = '', prompt = 'What would you ask it first?', fields = '' }) {
  return `<section id="join" aria-labelledby="join-title">
<h2 id="join-title">${esc(heading)}</h2>
<p class="muted">${intro}</p>
<form class="card join" data-connect-join>
<input type="hidden" name="source" value="${esc(source)}">
<input type="hidden" name="use_case" value="${esc(CONNECT_USE_CASE)}">
<div class="field"><label for="join-email">Work email</label><input id="join-email" name="email" type="email" autocomplete="email" required maxlength="254"></div>
<div class="field"><label for="join-name">Name <small>Optional</small></label><input id="join-name" name="name" type="text" autocomplete="name" maxlength="120"></div>
<div class="field"><label for="join-company">Company <small>Optional</small></label><input id="join-company" name="company" type="text" autocomplete="organization" maxlength="160"></div>
${fields || `${select('buildings', 'Buildings you look after', BUILDINGS)}
${select('software', 'Property software', SOFTWARE, software)}
${select('assistant', 'Assistant your team uses', ASSISTANT_CHOICES, assistant)}`}
<div class="field wide"><label for="join-details">${esc(prompt)} <small>Optional</small></label><textarea id="join-details" name="details" maxlength="700"></textarea></div>
<label class="consent wide"><input type="checkbox" name="consent" value="yes" required> Email me about XIO Connect. Nothing else is sent to this address.</label>
<div class="hp" aria-hidden="true"><label for="join-website">Leave this empty</label><input id="join-website" name="website" type="text" tabindex="-1" autocomplete="off"></div>
<div class="row wide"><button class="btn primary" type="submit">${esc(button)}</button><p class="status" data-join-status role="status" aria-live="polite"></p></div>
<noscript><p class="wide muted">This form needs JavaScript. Email <a href="mailto:hello@brainsnn.com">hello@brainsnn.com</a> instead.</p></noscript>
</form>
</section>`;
}

/**
 * @param {{ path: string, title: string, description: string, body: string, current?: string }} page
 */
function layout({ path, title, description, body, current = '' }) {
  const nav = [['/connect/#how', 'How it works'], ['/connect/#questions', 'What it answers'], ['/connect/record/', 'Record a building'], ['/connect/#join', 'Pilot']];
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
<meta name="theme-color" content="#06060a">
<link rel="canonical" href="${SITE}${path}">
<meta property="og:type" content="website">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:url" content="${SITE}${path}">
${[CONNECT_PRIVACY_PATH, ONTOLOGY_PATH].includes(path)
    ? `<meta property="og:image" content="${SITE}/og-image.png">`
    : `<meta property="og:image" content="${SITE}/connect/xio-connect.jpg">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="Illustration of Maple Court, the fictional building in the XIO Connect demo">
<meta name="twitter:card" content="summary_large_image">`}
<link rel="icon" href="/world/icons/mark.svg" type="image/svg+xml">
<link rel="stylesheet" href="/connect/connect.css">${path === '/connect/' ? '\n<link rel="stylesheet" href="/connect/maple-court.css">' : ''}
<link rel="stylesheet" href="/brand/brand.css">
<script type="module" src="/connect/connect-page.mjs"></script>${path === '/connect/' ? '\n<script type="module" src="/connect/maple-court.mjs"></script>' : ''}
</head>
<body>
<!-- Generated by scripts/build-connect-pages.mjs from src/place/connectPages.js. Edit those, not this file. -->
<a class="skip" href="#main">Skip to content</a>
<header class="topbar">
<a class="brand" href="/connect/"><img src="/world/icons/mark.svg" alt="" width="26" height="26"> XIO <b>Connect</b></a>
<nav class="toplinks" aria-label="XIO Connect">${nav.map(([href, label]) => `<a href="${href}"${href === current ? ' aria-current="page"' : ''}>${label}</a>`).join('')}</nav>
</header>
<main id="main" class="page">
${body}
<footer class="footer">XIO Connect by <a href="/">BrainSNN</a> · <a href="/connect/">What it is</a> · <a href="/connect/record/">Record a building</a> · <a href="${RESTORATION_PATH}">Water-loss packets</a> · <a href="${VERIFIED_PATH}">Verified</a> · <a href="${ONTOLOGY_PATH}">Open formats</a> · <a href="/connect/privacy/">Privacy</a> · <a href="/trust/">Security</a> ${inceptionBadgeHtml()}</footer>
</main>
</body>
</html>
`;
}

const HOW = `<section id="how" aria-labelledby="how-title">
<h2 id="how-title">How a building gets its record</h2>
<ol class="steps-list">
<li><strong>Walk it once.</strong> Open <a href="/connect/record/">the record page</a> on a phone. Tag each shutoff, panel and piece of equipment, photograph each rating plate, and mark what you saw, what you are inferring and what you could not reach. Drafts stay in your browser.</li>
<li><strong>Check it.</strong> The page lists what is missing before you finish: a location with no photo, a unit nothing serves, steps nobody has checked on the valve. Download the record as a file whenever you like.</li>
<li><strong>Get private links.</strong> During the pilot we help you load the file. Give each person a separate link with an expiry date. Anyone with the link can read the record. Keep <a href="/connect/door-card/">QR cards</a> in restricted areas and revoke links when access ends.</li>
<li><strong>Ask.</strong> Add a link to Claude or ChatGPT once, then ask in plain words. The assistant can read the record. Older links stay read-only.</li>
<li><strong>Review requests.</strong> On a new link the owner can enable requests for review. Only the signed-in owner decides. A decision records the outcome. It never sends a message, places an order, submits a claim or operates a device.</li>
</ol>
</section>`;

const NOT = `<section aria-labelledby="not-title">
<h2 id="not-title">What it is not</h2>
<div class="grid">
<div class="card"><h3>Not an emergency service</h3><p class="muted">In danger, call your local emergency number. The record tells you where the valve is; it cannot send anyone.</p></div>
<div class="card"><h3>Not your property software</h3><p class="muted">It does not read leases, tenants, meters or sensors. It refers to the records you supply and any reviews you request.</p></div>
<div class="card"><h3>Not a guess</h3><p class="muted">When the record does not know, the answer says <span class="label unknown">unknown</span> and what to do instead. It never offers the nearest thing.</p></div>
</div>
<p class="after-grid">Need to tell your team or your tenants that a plan changed? Grace, our AI assistant, drafts those messages, and you approve them. <a href="${GRACE_SITE}">Try Grace at www.xioai.co</a></p>
</section>`;

const OWN = `<section aria-labelledby="own-title">
<h2 id="own-title">The record is yours</h2>
<p>It is a plain JSON file in an <a href="/schemas/xio.place.v1.json">open format, xio.place.v1</a>. You can download it from the record page at any time and read it without us. Private links are stored as one-way hashes, so a leaked database does not leak working links. An address can still end up in an email or a browser history, so treat it like a key and turn it off when someone leaves. More on <a href="/trust/">trust and privacy</a>.</p>
</section>`;

/** A schematic elevation, not a floor plan. Units follow the public demo record. */
function mapleElevation() {
  const floors = Array.from({ length: DEMO_PLACE.floors }, (_, i) => DEMO_PLACE.floors - i);
  const rows = floors.map((floor, i) => {
    const rooms = DEMO_PLACE.units.filter((unit) => unit.startsWith(String(floor)));
    return `<g transform="translate(0 ${i * 43 + 43})">
      ${rooms.map((unit, column) => `<g class="map-unit room-${esc(unit)}" transform="translate(${column * 111 + 44} 0)">
        <rect width="103" height="35" rx="3"/>
        <path d="M12 23V11h12v12zm6-12v12m-6-6h12"/>
        <text x="43" y="23">${esc(unit)}</text>
      </g>`).join('')}
    </g>`;
  });
  return `<svg viewBox="0 0 302 290" aria-hidden="true" class="maple-map">
    <g fill="none" stroke="currentColor" stroke-width="1.4">
      <path d="M36 245V34h230v211M29 34h244M74 34V17h66v17M90 24h33m68 10V11h12v23m-18-23h24M14 259h274"/>
      <path d="M29 245V52m-4 0h8m-8 193h8m-8-43h8m-8-43h8m-8-43h8m-8-43h8m244-21v193m-4-193h8m-8 193h8" opacity=".6"/>
      ${rows.join('')}
      <g class="map-unit basement" transform="translate(44 215)">
        <rect width="214" height="35" rx="3"/>
        <path d="M13 24V12l4-3h7l4 3v12zm4-15V5h-9m7 11h10m-10 4h10"/>
        <text x="43" y="23">Utility room</text>
      </g>
      <path class="pipe" d="M125 233h108V61M223 61h10m-10 43h10m-10 43h10m-10 43h10" stroke-dasharray="4 3"/>
      <g class="map-points" stroke-width="2">
        <circle class="point-4b" cx="233" cy="61" r="5"/>
        <circle class="point-3b" cx="233" cy="104" r="5"/>
        <circle class="point-b" cx="233" cy="233" r="5"/>
      </g>
    </g>
  </svg>`;
}

function walkthrough() {
  const snapshots = {
    service: getHistory(DEMO_PLACE, { assetId: 'as-boiler' }),
    water: findShutoffs(DEMO_PLACE, { utility: 'water', unit: '4B' }),
    warranty: findAssets(DEMO_PLACE, { query: 'water heater' }),
    brief: describePacket(DEMO_PACKET),
  };
  const cases = WALKTHROUGH.map(({ id, label, question, name }, index) => {
    const facts = previewFacts(id, snapshots[/** @type {keyof typeof snapshots} */ (id)]);
    const isBrief = id === 'brief';
    const rows = facts.map((item) => `<div class="proof-item" data-fact>
<div class="proof-title"><span class="label ${item.status === 'pending' ? 'estimated' : esc(item.status)}" data-value>${esc(item.status)}</span> <strong data-value>${esc(item.title)}</strong></div>
<div class="proof-text" data-value>${esc(item.text)}</div>
<span class="source" data-value>${esc(item.proof)}</span>
</div>`).join('');
    return {
      radio: `<input class="visually-hidden" type="radio" name="scenario" id="choose-${id}" aria-controls="example-${id}"${index === 0 ? ' checked' : ''}>`,
      label: `<label for="choose-${id}">${esc(label)}</label>`,
      panel: `<article id="example-${id}" aria-labelledby="title-${id}">
      <h3 id="title-${id}">${esc(question)}</h3>
      ${id === 'water' ? `<p class="small muted">${esc(snapshots.water.safety)}</p>` : ''}<div id="copy-${id}">${isBrief ? '<strong class="brief-note">Maple Court · fictional contractor brief · draft only</strong>\n' : ''}${rows}${isBrief ? '\n<p class="small muted">No work authorized or message sent.</p>' : ''}</div>
      <div class="row check-row">${isBrief ? '<button class="btn small" type="button" data-copy="copy-brief">Copy draft</button>' : ''}
        <button class="btn small" type="button" data-check-demo="${id}" hidden>Check live record</button>
        <span class="small muted" role="status">Saved demo · <code>${esc(name)}</code></span>
      </div>
    </article>`,
    };
  });
  return `<section id="demo" data-maple aria-labelledby="sample-title">
    <div class="maple-heading"><h2 id="sample-title">${esc(DEMO_PLACE.name)}</h2><span>Fictional demo</span></div>
    <fieldset class="maple-walk">
      <legend class="visually-hidden">Choose a question about the fictional Maple Court building</legend>
      ${cases.map((item) => item.radio).join('')}
      <div class="maple-picture">${mapleElevation()}<p>Building diagram · ${DEMO_PLACE.units.length} units</p></div>
      <div class="maple-controls">${cases.map((item) => item.label).join('')}</div>
      <div class="maple-replies" aria-live="polite">${cases.map((item) => item.panel).join('')}</div>
    </fieldset>
    <p class="maple-caption">Examples use fictional records. Never use these locations for a real incident. <a href="#try">Try in ChatGPT or Claude →</a></p>
  </section>`;
}

function home() {
  const questions = QUESTIONS.map((question) => `<a class="card door" href="/connect/q/${question.slug}/">${statusPill(question.status)}<h3>${esc(question.question)}</h3><p class="muted small">${esc(question.title)}</p></a>`).join('');
  const systems = SYSTEMS.map((system) => `<div class="card"><h3>${esc(system.name)}</h3><p class="small">${ASSISTANTS.map((assistant) => `<a href="/connect/${system.slug}/${assistant.slug}/">With ${esc(assistant.name)}</a>`).join(' · ')}</p></div>`).join('');
  return layout({
    path: '/connect/',
    title: 'XIO Connect by BrainSNN | Ask your building in ChatGPT or Claude',
    description: 'Try BrainSNN Replay with Grace in a simulated hotel. Ask ChatGPT or Claude about repairs and service history in the fictional Maple Court building record.',
    body: `<div class="hero maple-hero">
<p class="eyebrow">XIO Connect by BrainSNN</p>
<h1>Ask your building.</h1>
<p class="lede">${XIO_CONNECT_IS}</p>
<div class="hero-actions">
<p class="lede">Find the last repair with ChatGPT or Claude. Or try BrainSNN Replay. Can a hotel robot make 24 linen deliveries in 35 minutes without staff moving a cart?</p>
<div class="row"><a class="btn primary" href="${REPLAY_PATH}">Try the hotel with Grace</a><a class="btn" href="${REPLAY_PATH}#room-101">Teach a humanoid to clean a room</a><a class="btn" href="/pallet-study.html">Simulate a pallet move</a><a class="btn" href="#join">Pilot a building</a><a class="btn" href="#try">Connect your AI</a></div>
</div>
</div>
<section class="hands-film" aria-labelledby="hands-title">
  <video controls playsinline preload="none" width="910" height="512" poster="/media/jobs-that-take-hands.jpg" aria-label="The jobs that take hands, animated concept film" src="/media/jobs-that-take-hands.mp4">
    <track kind="captions" src="/media/jobs-that-take-hands.vtt" srclang="en" label="English">
    <a href="/media/jobs-that-take-hands.mp4">Watch the film</a>
  </video>
  <div><p class="eyebrow">Concept film · 58 seconds</p>
  <h2 id="hands-title">The jobs that take hands</h2>
  <p>Which part of a room reset would you teach first? Bring a short iPhone video or use our example. Grace will help you compare two simulated humanoids and estimate monthly savings.</p>
  <a class="btn primary" href="${REPLAY_PATH}#room-101">Start in Room 101 →</a></div>
</section>
${walkthrough()}
<details class="maple-film"><summary>Watch the 18-second tour</summary>
<video controls playsinline muted preload="none" width="560" height="700" aria-label="Maple Court service history and missing evidence, silent demonstration" aria-describedby="tour-text" src="/connect/xio-connect.mp4"></video>
<p class="small muted" id="tour-text">In the fictional Maple Court record, invoice H-4471 documents the November 3 boiler service. The fixture valves in 4B still need photos.</p>
</details>
${HOW}
<section id="questions" aria-labelledby="questions-title">
<h2 id="questions-title">What it answers</h2>
<p class="muted">See how each answer is backed up and which records still need work.</p>
<div class="grid doors">${questions}</div>
</section>
<section aria-labelledby="try-title">
<h2 id="try-title">Connect your AI to Maple Court</h2>
${demoBox()}
<div class="grid">
<div class="card"><h3>Claude</h3>${CLAUDE_STEPS}</div>
<div class="card"><h3>ChatGPT</h3>${CHATGPT_STEPS}</div>
</div>
<h3 id="prompts-title" class="after-grid">Then paste a prompt</h3>
<p class="muted small">Start a new chat with the connector turned on. Each prompt is answered from the made-up record by the tools it names.</p>
${promptList(PROMPTS.managers, 'pm-prompt')}
</section>
<section aria-labelledby="hotel-title">
<h2 id="hotel-title">Run the hotel simulation with Grace</h2>
<p>Grace is the principal agent in <a href="${REPLAY_PATH}">BrainSNN Replay</a>. Ask her to compare waiting for staff with taking a detour. This fictional hotel is separate from Maple Court and available on the public connector only.</p>
${promptList([{ text: HOTEL_LINEN_PROMPT, tools: ['replay_hotel'] }], 'hotel-prompt')}
</section>
<section aria-labelledby="restoration-title">
<h2 id="restoration-title">After a water loss</h2>
<div class="card"><p>The demo building also carries a water-loss packet: where the water came from, how each wet area was measured, the moisture readings against the dry standard, the drying equipment, who approved what, and what the estimator still needs. For a real building, the owner can give a private link access to one attached packet for the current record version.</p>
<p><a class="btn" href="${RESTORATION_PATH}">See the water-loss packet</a></p></div>
</section>
<section aria-labelledby="systems-title">
<h2 id="systems-title">Next to your property software</h2>
<p class="muted">Keep using your property software for leases and work orders. XIO Connect works separately. Choose your system to see an example or ask for an integration.</p>
<div class="grid">${systems}</div>
</section>
${NOT}
${OWN}
${joinForm({
  source: 'connect',
  heading: 'Pilot a building',
  intro: 'We are setting up the first buildings with their managers by hand. Tell us about yours and we will email you. No card, no contract.',
  button: 'Ask for a pilot',
})}`,
  });
}

/** Packet sections as a person reads them in the open list. */
const PACKET_SECTIONS = Object.freeze({ loss: 'Loss', rooms: 'Rooms', readings: 'Readings', equipment: 'Equipment', approvals: 'Approvals', evidence: 'Evidence', review: 'Review' });

const PACKET_QUESTION = 'What is still missing from the Maple Court water-loss packet before it goes to the estimator?';

const PACKET_LABELS_NOTE = `<p class="muted small">Every fact in a packet has a label: <span class="label observed">observed</span> seen, with who, when and the photo, log or reading attached; <span class="label estimated">estimated</span> inferred, with the basis given, and a size taken from a photo is always an estimate; or <span class="label unknown">unknown</span> not recorded, with the next step instead.</p>`;

const PACKET_PARTS = Object.freeze([
  ['The loss', 'When it was reported and by whom, the source, the water category and damage class the technician set and why, when and how the water was stopped, and the shutoff in the building record that stopped it.'],
  ['Rooms and wet areas', 'Each room\'s size and each wet ceiling, wall and floor, with how it was taken: tape, laser, phone scan or an estimate from a photo, and the tolerance. A photo estimate is always labelled estimated.'],
  ['Moisture readings', 'Each reading with its spot, material, meter and scale, against a dry standard read on unaffected material of the same kind. The latest reading at each spot says whether it has dried.'],
  ['Equipment and timeline', 'What was placed in which room, when it went in and when it came out, and each step of the job with who did it and what shows it.'],
  ['Approvals', 'What was asked, up to what amount, who decided and when, and the call log, email or signature that shows it. A waiting approval says what happens next.'],
  ['Evidence and review', 'For each line an estimator will write, what supports it and what is still needed, and whether an estimator has reviewed the packet. Until one has, the packet says so.'],
]);

/**
 * The real answer get_claim_packet gives on the demo packet: what is still
 * open, each with its next step, in the order the packet reads.
 */
export function packetAnswer() {
  const { open, counts } = describePacket(DEMO_PACKET);
  const items = open.map((item) => `<li><strong>${esc(PACKET_SECTIONS[/** @type {keyof typeof PACKET_SECTIONS} */ (item.section)] || item.section)}.</strong> ${esc(item.text)}<span class="source">Next: ${esc(item.next)}</span></li>`);
  return `<p>${counts.open} items are open. Of the ${counts.observed + counts.estimated + counts.unknown} labelled facts about the loss and the rooms, ${counts.observed} are observed, ${counts.estimated} estimated and ${counts.unknown} unknown.</p>
<ol class="reply-list">${items.join('')}</ol>`;
}

function restorationPage() {
  const price = RESTORATION_PRICING;
  return layout({
    path: RESTORATION_PATH,
    title: 'Water-loss packets in Claude and ChatGPT · XIO Connect',
    description: 'A water-loss packet holds the evidence behind a restoration estimate: the source, how each wet area was measured, moisture readings against the dry standard, equipment, approvals and what is still missing. Claude and ChatGPT can read the made-up demo packet through XIO Connect today. The format and the prompts are free.',
    body: `<div class="hero">
<p class="eyebrow">XIO Connect for restoration contractors</p>
<h1>Ask what the water-loss file is still missing.</h1>
<p class="lede">A packet keeps one loss's evidence in one file: when it was reported, the source, how each room and wet area was measured, moisture readings against the dry standard, the drying equipment, who approved what, and the evidence behind each line an estimator will write. Claude or ChatGPT can read it and list what is still missing, each with its next step. Every statement says whether it was observed, estimated or never recorded.</p>
<div class="row"><a class="btn primary" href="#try">Try the demo packet</a><a class="btn" href="/connect/packet/blank-water-loss.json" download>Download a blank packet</a><a class="btn" href="#price">See the pilot price</a></div>
</div>
<p class="notice"><strong>A packet is evidence, not an estimate.</strong> It does not write the estimate, price a line, set the water category or damage class, or decide coverage. The technician, the estimator and the carrier do that. The packet records who did what, when, and on what basis.</p>
<section aria-labelledby="answer-title">
<h2 id="answer-title">What the demo packet is still missing</h2>
<div class="answer"><div class="who">You</div>${esc(PACKET_QUESTION)}</div>
<div class="answer reply"><div class="who">From the ${MAPLE} packet, through <code>get_claim_packet</code></div>
${packetAnswer()}
</div>
${PACKET_LABELS_NOTE}
</section>
<section aria-labelledby="holds-title">
<h2 id="holds-title">What a packet holds</h2>
<div class="grid">${PACKET_PARTS.map(([name, text]) => `<div class="card"><h3>${esc(name)}</h3><p class="muted small">${esc(text)}</p></div>`).join('')}</div>
</section>
<section id="try" aria-labelledby="try-title">
<h2 id="try-title">Add the demo connector</h2>
<p class="muted">Each address serves Maple Court and its water loss, both made up, with made-up phone numbers. Nothing it says applies to a real place or a real claim.</p>
<div class="grid">
<div class="card"><h3>Claude</h3>${addressBox('demo-url-claude', '/mcp/claude', 'Address for Claude')}${CLAUDE_STEPS}</div>
<div class="card"><h3>ChatGPT</h3>${addressBox('demo-url-chatgpt', '/mcp/chatgpt', 'Address for ChatGPT')}${CHATGPT_STEPS}</div>
</div>
</section>
<section id="prompts" aria-labelledby="prompts-title">
<h2 id="prompts-title">Five prompts to start with</h2>
<p class="muted">Start a new chat with the connector turned on, then paste one. Each is answered from the made-up packet and building record by the tools it names.</p>
${promptList(PROMPTS.restoration, 'rs-prompt')}
</section>
<section aria-labelledby="files-title">
<h2 id="files-title">Take the format</h2>
<p>Free to use under the ${licenceLink('repo')} license, with no sign-up. A packet is a plain JSON file you can read without us. The format is a draft, xio.packet.v0, written to be marked up by restoration estimators before version 1.</p>
<ul>
<li><a href="/connect/packet/maple-court-water-loss.json" download>The Maple Court packet</a>: the made-up loss on this page, complete.</li>
<li><a href="/connect/packet/blank-water-loss.json" download>A blank packet</a>: every loss fact unknown, with the six evidence lines most water losses need. Fill it in one section at a time.</li>
<li><a href="/schemas/xio.packet.v0.json">The JSON Schema, xio.packet.v0</a>: the shape of a packet, for any validator.</li>
<li><a href="/connect/packet-record.mjs">The full check, packet-record.mjs</a>: the validator the connector runs. It also checks that ids are unique, that readings and equipment name rooms in the packet, that equipment came out after it went in, and that units and the shutoff belong to the building. It runs in a browser or in Node.</li>
</ul>
</section>
<section aria-labelledby="status-title">
<h2 id="status-title">What works today</h2>
<ul class="status-list">
<li>${statusPill('live')} The packet format, its JSON Schema and the full check, free to download and use.</li>
<li>${statusPill('live')} <code>get_claim_packet</code> on the demo connector, in Claude and ChatGPT, on the made-up Maple Court packet.</li>
<li>${statusPill('pilot')} The owner can attach one water-loss packet to the current building version and enable access on a new private link.</li>
<li>${statusPill('pilot')} Owners can separately allow requests for review. Only the signed-in owner can record a decision. Nothing gets filed or paid.</li>
<li>${statusPill('planned')} Filling a packet in on a phone at the job. Today a packet is a JSON file.</li>
<li>${statusPill('planned')} An <a href="${VERIFIED_PATH}">XIO Verified</a> status for a packet. The criteria are drafted and the lookup works; checking that photos were signed when they were taken is not built.</li>
</ul>
</section>
<section id="price" aria-labelledby="price-title">
<h2 id="price-title">What a pilot costs</h2>
<div class="grid">
<div class="card"><h3>Pilot: ${usd(price.pilot)}</h3><p class="muted small">Paid once, in US dollars. We build ${price.pilotPackets} packets from your own recent water losses, for one company with up to ${price.pilotBranches} branches. Each one lists what is documented, what is estimated and what is still missing.</p></div>
<div class="card"><h3>After that: ${usd(price.monthlyPerRegion)} a month</h3><p class="muted small">For each region you run. If you carry on, the pilot price comes off your first month.</p></div>
<div class="card"><h3>Larger groups</h3><p class="muted small">More than ${price.pilotBranches} branches, a franchise, a property portfolio or an insurer: tell us your size in the form and we will price it with you.</p></div>
</div>
</section>
${joinForm({
  source: 'connect-restoration',
  heading: 'Pilot it on your own jobs',
  intro: `The pilot is ${usd(price.pilot)} and runs on your own water losses. Tell us about your branches and we will email you. Nothing is charged here.`,
  button: 'Ask about a pilot',
  prompt: 'What does the estimator or the carrier send back most often?',
  fields: `${select('branches', 'Branches', BRANCHES)}
${select('jobs', 'Water losses a month', WATER_JOBS)}
${select('assistant', 'Assistant your team uses', ASSISTANT_CHOICES)}`,
})}
<p class="muted small">Claude is a trademark of Anthropic, and ChatGPT of OpenAI. XIO Connect is not affiliated with, endorsed by or sponsored by either.</p>`,
  });
}

/** The registry the server answers lookups from, made the same way: the demo building and its packet. */
const PUBLIC_REGISTRY = createRegistry({ places: [DEMO_PLACE], packets: [DEMO_PACKET] });

/** A registry answer as HTML, line for line what the lookup form shows. @param {ReturnType<typeof lookupView>} view */
function lookupHtml(view) {
  const title = view.title ? ` <strong>${esc(view.title)}</strong>` : '';
  return `<p class="lookup-head"><span class="label ${LOOKUP_TONES[/** @type {keyof typeof LOOKUP_TONES} */ (view.status)] || 'unknown'}">${esc(view.name)}</span>${title}</p>
<dl class="lookup-lines">${view.lines.map((line) => `<dt>${esc(line.label)}</dt><dd>${esc(line.text)}</dd>`).join('')}</dl>`;
}

/** What the registry says about the demo packet, as the lookup prints it. */
export function registryAnswer() {
  return lookupHtml(lookupView(PUBLIC_REGISTRY.lookup(DEMO_PACKET.id).body));
}

const ROLES = ['Restoration contractor', 'Property manager or owner', 'Estimator or adjuster', 'Insurer or claims administrator', 'Other'];

const VERISK_SURVEY = 'https://www.verisk.com/resources/campaigns/verisk-state-of-insurance-fraud-study/';
const PIXEL_CREDENTIALS = 'https://blog.google/security/pixel-android-trusted-images-c2pa-content-credentials/';

function verifiedPage() {
  const criteria = VERIFICATION_CRITERIA.map((criterion) => `<li class="card"><div class="kind-head"><h3>${esc(criterion.name)}</h3>${criterion.checkable ? '<span class="label observed">Checked today</span>' : '<span class="label unknown">Not built yet</span>'}</div><p class="muted small">${esc(criterion.rule)}</p></li>`).join('');
  const statuses = [
    ...Object.entries(VERIFICATION_STATUSES).map(([id, status]) => `<li><span class="label ${LOOKUP_TONES[/** @type {keyof typeof LOOKUP_TONES} */ (id)]}">${esc(status.name)}</span> ${esc(status.text)}</li>`),
    `<li><span class="label ${LOOKUP_TONES['not-listed']}">${esc(NOT_LISTED.name)}</span> ${esc(NOT_LISTED.text)}</li>`,
  ].join('');
  return layout({
    path: VERIFIED_PATH,
    title: 'XIO Verified: what a record must show · XIO Connect',
    description: `The criteria, draft ${VERIFICATION_VERSION}, for calling a water-loss packet verified: photos signed when they were taken, nothing open, and a named estimator's review. No packet is verified yet. Look up where any listed record stands.`,
    body: `<div class="hero">
<p class="eyebrow">XIO Verified · criteria draft ${esc(VERIFICATION_VERSION)}</p>
<h1>No verified context, no agent action.</h1>
<p class="lede">A water-loss packet will be called verified only when its evidence has been checked: photos signed by the camera when they were taken, nothing left open, and a named estimator's review. No packet is verified yet, because checking those signatures is not built. This page says exactly what it will take, and the lookup shows where a listed record stands today.</p>
<div class="row"><a class="btn primary" href="#lookup">Look up a record</a><a class="btn" href="#criteria">Read the criteria</a><a class="btn" href="#join">Help write version 1</a></div>
</div>
<p class="notice"><strong>Verified labels a record, never a person.</strong> It will not say an estimate is right, that a loss is covered, or that anyone is honest. It will say the evidence was checked, against which criteria, and when.</p>
<section id="lookup" aria-labelledby="lookup-title">
<h2 id="lookup-title">Look up a record</h2>
<form class="card lookup" data-registry-lookup="lookup-result" role="search" aria-label="Registry lookup">
<label for="lookup-id">Packet or building id</label>
<div class="copybox"><input id="lookup-id" name="id" type="text" required maxlength="100" autocomplete="off" spellcheck="false" value="${esc(DEMO_PACKET.id)}"><button class="btn primary" type="submit">Look up</button></div>
<p class="muted small">The demo packet's id is filled in; the demo building is <code>${esc(DEMO_PLACE.id)}</code>. Any other id answers Not listed until its owner publishes it.</p>
</form>
<div class="answer reply" id="lookup-result" aria-live="polite">
${registryAnswer()}
</div>
<p class="muted small">The same answer as JSON: <code>GET /api/registry/{id}</code>.</p>
</section>
<section id="criteria" aria-labelledby="criteria-title">
<h2 id="criteria-title">The criteria, draft ${esc(VERIFICATION_VERSION)}</h2>
<p class="muted">A packet is verified only when it meets every one. The check is <a href="/connect/verified-record.mjs">verified-record.mjs</a>, which anyone can read and run in a browser or in Node.</p>
<ol class="criteria">${criteria}</ol>
<p class="muted small">Use them freely: the criteria text is ${licenceLink('text')}, with credit to ${esc(LICENCE_CREDIT)}, and the check is ${licenceLink('check')}. Neither covers the names XIO and XIO Verified. Passing a copy of the check does not make a record verified; only the lookup above says that.</p>
</section>
<section aria-labelledby="statuses-title">
<h2 id="statuses-title">What a lookup can say</h2>
<ul class="status-list">${statuses}</ul>
</section>
<section aria-labelledby="stamp-title" class="narrow">
<h2 id="stamp-title">How a stamp will work</h2>
<p class="muted">No stamp has been given. These rules apply from the first one.</p>
<ul>
<li>A stamp names the criteria version it passed and the date it was checked.</li>
<li>Any stamp can be revoked at once. The lookup then says Revoked, with the reason and the date. A stamp is never removed silently.</li>
<li>An owner can ask for any status to be looked at again by writing to <a href="mailto:hello@brainsnn.com">hello@brainsnn.com</a>. The request and the answer go into the record's history.</li>
<li>Records are private by default. The registry lists a record only when its owner publishes it.</li>
</ul>
</section>
<section aria-labelledby="rates-title" class="narrow">
<h2 id="rates-title">Rates</h2>
<p>Nothing has been verified, so there is nothing to report. From the first stamp, this section will show for each quarter how many stamps were given, revoked and appealed, and how many later turned out to rest on altered evidence.</p>
</section>
<section aria-labelledby="why-title" class="narrow">
<h2 id="why-title">Why a photo has to be signed when it is taken</h2>
<ul>
<li>In a study Verisk published in March 2026, 99% of insurers said they had encountered manipulated or AI-altered documentation, and 32% said they were very confident they could identify a deepfake. It surveyed 300 claims professionals in the United States, all managers or above. <a href="${VERISK_SURVEY}" rel="noopener" target="_blank">Verisk's study</a>.</li>
<li>Cameras can now sign a photo as it is taken. Google says the Pixel 10's camera app attaches C2PA Content Credentials to every JPEG photo. <a href="${PIXEL_CREDENTIALS}" rel="noopener" target="_blank">Google's announcement</a>.</li>
<li>XIO will not try to spot fakes in photos after the fact; insurers already buy tools for that. It will check the signature a camera made at capture, and tie each photo to the room, the reading and the approval it supports.</li>
</ul>
</section>
${joinForm({
  source: 'connect-verified',
  heading: 'Help write version 1',
  intro: 'We are asking three founding reviewers to mark up the criteria before version 1: a restoration company, a property portfolio, and an estimator or adjuster. Tell us which criterion you would change.',
  button: 'Ask to review the criteria',
  prompt: 'Which criterion would you change, and why?',
  fields: select('role', 'You are', ROLES),
})}
<p class="muted small">Verisk is a trademark of Verisk Analytics, and Google and Pixel of Google. XIO Connect is not affiliated with, endorsed by or sponsored by either.</p>`,
  });
}

/** The ontology page: every kind, how it connects, and where it lives today. */
function ontologyPage() {
  /** @param {string} id */
  const nameOf = (id) => RECORD_KINDS.find((kind) => kind.id === id)?.name || id;
  const chain = RECORD_KINDS.map((kind) => `<li><a href="#kind-${kind.id}">${esc(kind.name)}</a></li>`).join('');
  const rules = ONTOLOGY_RULES.map((rule) => `<div class="card"><h3>${esc(rule.title)}</h3><p class="muted small">${esc(rule.text)}</p></div>`).join('');
  const kinds = RECORD_KINDS.map((kind) => {
    const relations = kind.relations.map((relation) => `${esc(relation.verb)} <a href="#kind-${relation.target}">${esc(nameOf(relation.target))}</a>`).join(' · ');
    const homes = kind.today.length
      ? `<ul class="homes">${kind.today.map((home) => `<li><a href="${RECORD_FORMATS[home.format].file}"><code>${esc(home.format)}</code></a> <code>${esc(home.pointer)}</code><span class="source">${esc(home.what)}</span></li>`).join('')}</ul>`
      : '<p class="small">No format holds it yet.</p>';
    return `<article class="card kind" id="kind-${kind.id}" aria-labelledby="kind-${kind.id}-name">
<div class="kind-head"><h3 id="kind-${kind.id}-name">${esc(kind.name)}</h3>${statusPill(kind.status)}</div>
<p>${esc(kind.definition)}</p>
<p class="small"><strong>Holds:</strong> ${kind.holds.map((item) => esc(item)).join('; ')}.</p>
<p class="small"><strong>Connects:</strong> ${relations}.</p>
<p class="small"><strong>Lives in today:</strong></p>
${homes}
${kind.gap ? `<p class="small"><strong>Missing:</strong> ${esc(kind.gap)}</p>` : ''}
<p class="muted small"><strong>Nearest terms elsewhere:</strong> ${kind.standards.map((mapping) => `${esc(mapping.standard)}, ${esc(mapping.term)}`).join(' · ')}</p>
</article>`;
  }).join('\n');
  return layout({
    path: ONTOLOGY_PATH,
    title: 'Physical context ontology, draft 0.1 · XIO Connect',
    description: `The kinds of record an agent reads about a building: property, room, system, asset, issue, evidence, approval and action. What each one is, how they connect, and which field of the open XIO formats holds it today. Free to use under ${LICENCES.text.short}.`,
    body: `<div class="hero">
<p class="eyebrow">Physical context ontology · draft ${esc(ONTOLOGY_VERSION)}</p>
<h1>Eight kinds of record an agent can read about a building.</h1>
<p class="lede">Property, room, system, asset, issue, evidence, approval and action. This page says what each one is, how they connect, and which field of the open XIO formats holds it today. A kind that no format holds yet says so. Free to use and build on under ${licenceLink('text')}.</p>
<div class="row"><a class="btn primary" href="${ONTOLOGY_FILE}" download>Download it as JSON</a><a class="btn" href="${RECORD_FORMATS['xio.place.v1'].file}">Place record format</a><a class="btn" href="${RECORD_FORMATS['xio.packet.v0'].file}">Water-loss packet format</a></div>
</div>
<section aria-labelledby="chain-title">
<h2 id="chain-title">The chain</h2>
<ol class="chain">${chain}</ol>
<p class="muted">A property contains rooms and assets and is served by systems. An issue affects them. Evidence shows the issue and backs the approvals. An action, once actions exist, needs an approval and cites the evidence.</p>
</section>
<section aria-labelledby="rules-title">
<h2 id="rules-title">Rules for every record</h2>
<div class="grid">${rules}</div>
</section>
<section aria-labelledby="kinds-title">
<h2 id="kinds-title">The eight kinds</h2>
${kinds}
</section>
<section aria-labelledby="version-title" class="narrow">
<h2 id="version-title">Version and changes</h2>
<p>Version ${esc(ONTOLOGY_VERSION)}, a draft, written to be marked up by restoration estimators, property managers and insurers before version 1. Send changes to <a href="mailto:hello@brainsnn.com">hello@brainsnn.com</a>.</p>
<p>The kinds, rules and mappings, here and in the JSON file, are licensed under ${licenceLink('text')}. Use, change and share them, with credit to ${esc(LICENCE_CREDIT)} and a note of what you changed. The names XIO and XIO Verified are not included.</p>
<p>The nearest terms in other standards are informative, not claims of conformance. IFC is published by buildingSMART International, Brick by the Brick Consortium, IICRC S500 by the IICRC, PROV-O by the W3C and Content Credentials by the C2PA. XIO is not affiliated with any of them.</p>
<p>What a record must show before it is called verified is on the <a href="${VERIFIED_PATH}">XIO Verified</a> page.</p>
</section>`,
  });
}

/** @param {any} question */
function questionPage(question) {
  const planned = question.status === 'planned';
  const others = QUESTIONS.filter((other) => other.slug !== question.slug)
    .map((other) => `<li><a href="/connect/q/${other.slug}/">${esc(other.question)}</a> ${statusPill(other.status)}</li>`).join('');
  const answer = question.sample
    ? `<section aria-labelledby="answer-title"><h2 id="answer-title">What the answer looks like</h2>${exchange(question.question, question.sample)}${LABELS_NOTE}</section>`
    : `<section aria-labelledby="answer-title"><h2 id="answer-title">There is no answer yet</h2><p class="notice"><strong>This is not built.</strong> Nothing on this page is a working feature. It is here to find out who would use it before anything is built, so the sign-up below is a vote.</p></section>`;
  const tryIt = planned ? '' : `<section aria-labelledby="try-title"><h2 id="try-title">Ask it yourself</h2>${demoBox()}<p class="muted small">Add the address to <a href="/connect/add/">Claude or ChatGPT</a>, then ask: “${esc(question.question)}”</p></section>`;
  return layout({
    path: `/connect/q/${question.slug}/`,
    title: `${question.question} · XIO Connect`,
    description: `${question.title}. ${question.summary}`.slice(0, 300),
    current: '/connect/#questions',
    body: `<div class="hero narrow">
<p class="eyebrow">${statusPill(question.status)}</p>
<h1>${esc(question.question)}</h1>
<p class="lede"><strong>${esc(question.title)}.</strong> ${esc(question.summary)}</p>
</div>
${answer}
<section aria-labelledby="needs-title"><h2 id="needs-title">What the record needs</h2><ul>${question.needs.map((need) => `<li>${esc(need)}</li>`).join('')}</ul></section>
${tryIt}
${joinForm({
  source: `connect-${question.slug}`,
  heading: planned ? 'Would you use this?' : 'Use it on your building',
  intro: planned ? 'Sign up if you would, and say how many units turn over in a year. We build what enough people ask for.' : 'We are setting up the first buildings with their managers by hand. Tell us about yours.',
  button: planned ? 'I would use this' : 'Ask for a pilot',
  prompt: planned ? 'How many units turn over in a year?' : 'What would you ask it first?',
})}
<section aria-labelledby="more-title"><h2 id="more-title">Other questions</h2><ul>${others}</ul></section>`,
  });
}

/** @param {any} system @param {any} assistant */
function systemPage(system, assistant) {
  const other = ASSISTANTS.find((item) => item.slug !== assistant.slug);
  return layout({
    path: `/connect/${system.slug}/${assistant.slug}/`,
    title: `${system.name} and ${assistant.name}: building answers with XIO Connect`,
    description: `${system.name} holds your leases and work orders. XIO Connect holds where the shutoffs are, what equipment is in the building and when it was serviced, and ${assistant.name} can read it. It does not read or change ${system.name} data.`,
    body: `<div class="hero narrow">
<p class="eyebrow">For teams on ${esc(system.name)}</p>
<h1>${esc(system.name)} has the work order. ${esc(assistant.name)} can have the building.</h1>
<p class="lede">${esc(system.name)} holds your tenants, leases and work orders. It does not hold which valve shuts off 4B, or whether the water heater's warranty is on paper. An XIO Connect record holds that, and ${esc(assistant.name)} can read it while you work.</p>
</div>
<p class="notice"><strong>XIO Connect does not connect to ${esc(system.name)}.</strong> It does not read, copy or change ${esc(system.name)} data, and it needs no ${esc(system.name)} login. Today the two sit side by side: ${esc(system.name)} for the lease and the work order, XIO Connect for the building.</p>
<section aria-labelledby="ask-title">
<h2 id="ask-title">A work order comes in. You ask ${esc(assistant.name)}.</h2>
${exchange('There is water coming through the ceiling of 4B. Where do I shut it off?', QUESTIONS[0].sample)}
${LABELS_NOTE}
</section>
<section aria-labelledby="add-title">
<h2 id="add-title">Add XIO Connect to ${esc(assistant.name)}</h2>
${demoBox()}
<div class="card">${assistant.slug === 'claude' ? CLAUDE_STEPS : CHATGPT_STEPS}</div>
<p class="muted small">On ${esc(other.name)} instead? <a href="/connect/${system.slug}/${other.slug}/">See the ${esc(other.name)} steps</a>.</p>
</section>
<section aria-labelledby="direct-title">
<h2 id="direct-title">Want a direct ${esc(system.name)} link?</h2>
<p>We have not built one. If a work order opened in ${esc(system.name)} should arrive with the right shutoff and the equipment's service history, sign up below. Every sign-up on this page counts toward ${esc(system.name)}, and we build the link most people ask for first.</p>
</section>
${joinForm({
  source: `connect-${system.slug}-${assistant.slug}`,
  heading: `XIO Connect for ${system.name} teams`,
  intro: 'We are setting up the first buildings with their managers by hand. Tell us about yours.',
  button: 'Ask for a pilot',
  software: system.name,
  assistant: assistant.name,
  prompt: `What should a ${system.name} work order bring with it?`,
})}
<p class="muted small">${esc(system.name)} is a trademark of its owner. Claude is a trademark of Anthropic, and ChatGPT of OpenAI. XIO Connect is not affiliated with, endorsed by or sponsored by any of them.</p>`,
  });
}

/** What XIO Connect collects, keeps and shares. Every sentence here must stay true of the code it names. */
function privacy() {
  return layout({
    path: CONNECT_PRIVACY_PATH,
    title: 'XIO Connect privacy',
    description: 'What XIO Connect collects when an assistant asks about a building, what it never sees, where it is stored, who it is shared with and how long it is kept.',
    body: `<div class="hero narrow">
<p class="eyebrow">Privacy</p>
<h1>XIO Connect privacy</h1>
<p class="lede">What the connector collects, what it never sees, where it is kept, who receives it and for how long. In effect from ${esc(CONNECTOR_RETENTION.effective)}. BrainSNN runs XIO Connect; write to <a href="mailto:hello@brainsnn.com">hello@brainsnn.com</a> with any question.</p>
</div>
<section aria-labelledby="collect-title" class="narrow">
<h2 id="collect-title">What we collect</h2>
<ul>
<li><strong>Building records.</strong> What a building's manager records: the building's name and address, its units, who to call (a role, a phone number and hours), where its shutoffs and equipment are, equipment details and service history, and names of the photos taken on a walk. The photos themselves stay with the manager unless they send them to us. Every saved version is kept, so a change can be traced.</li>
<li><strong>Read-only questions.</strong> When an assistant uses the connector, it sends the tool's inputs, such as “water” and “4B”. We use them to answer and do not store or log them.</li>
<li><strong>Private packets.</strong> An owner may attach a water-loss packet, including room details, measurements, evidence references, notes and approvals, to a version of the building record.</li>
<li><strong>Requests for human review.</strong> These are saved separately from questions. We keep the summary, evidence reference, amount and currency, link ID, building version, timestamps, owner decision and reason. Include only information needed for that decision.</li>
<li><strong>Saved robot plans.</strong> If an owner saves a robot plan for a building, we keep the space it was planned on, the route, the settings and the forecast, the owner's decision and reason, any result recorded afterwards, and who did each and when.</li>
<li><strong>Links.</strong> For each link: the label it was given, such as “Front desk”, who made it and when, when it ends or was turned off, and when it was last used.</li>
<li><strong>A record of each call.</strong> Our connector logs the building, the link ID, the tool, whether it answered, how long it took and the name the calling software gives. The database keeps a daily count per building, link and tool.</li>
<li><strong>Network addresses.</strong> Railway, our host, logs the network address, browser or app name, page and time of every request. Our server also counts requests from each address, to stop floods. That count stays in memory for about four hours at most and is never saved.</li>
<li><strong>Refused pages.</strong> If a web page on a site we do not allow tries to call the connector, we log that site's address and the browser's name.</li>
<li><strong>Sign-ups.</strong> If you fill in a form on these pages: your email address, any name, company and answers you give, which page you used, and when and how many times you signed up.</li>
</ul>
<h2>What we never see</h2>
<p>Your conversation with Claude or ChatGPT. The connector receives only the tool calls the assistant decides to make. Anthropic's and OpenAI's own terms cover the conversation. The record page keeps drafts in your browser; nothing on it reaches us until a record is sent or saved.</p>
</section>
<section aria-labelledby="use-title" class="narrow">
<h2 id="use-title">How it is used and stored</h2>
<p>To answer questions, show authorized users the attached packet, record human review decisions and robot plans, show its manager and us how much each link is used, keep the site up under heavy use, and decide what to build next from the sign-ups on each page. Nothing is used for advertising.</p>
<p>The site and its PostgreSQL database run in the United States, on Railway, our host. The database is backed up every day. Private links are stored as one-way SHA-256 hashes, and every connection uses HTTPS. More on <a href="/trust/">security</a>.</p>
</section>
<section aria-labelledby="share-title" class="narrow">
<h2 id="share-title">Who receives it</h2>
<ul>
<li><strong>Whoever holds a building's link</strong> can have their assistant read that building's record. New links may also allow reading an attached packet or requesting human review, if the owner enables these permissions. Keep the link private. The signed-in owner can see and decide review requests. A link can be turned off at any time.</li>
<li><strong>The assistant you connect</strong>, Claude (Anthropic) or ChatGPT (OpenAI), receives the answers to the calls it makes.</li>
<li><strong>Railway</strong> hosts the site, the database and its backups, and keeps the request logs. Those logs can contain a private link, because the link is part of the address an assistant calls.</li>
</ul>
<p>We do not sell or rent any of it.</p>
</section>
<section aria-labelledby="keep-title" class="narrow">
<h2 id="keep-title">How long it is kept</h2>
<ul>
<li>Building records and their versions, links, attached packets, review requests and saved robot plans: until the building is deleted. Deleting it removes all of them, and its usage counts, from the database at once.</li>
<li>Daily usage counts: ${CONNECTOR_RETENTION.usageDays} days, then deleted.</li>
<li>Request and server logs: ${CONNECTOR_RETENTION.logDays} days.</li>
<li>Sign-ups: until you ask us to remove yours.</li>
<li>Backups: each daily backup of the database is kept for ${CONNECTOR_RETENTION.backupDays} days. One made by hand before a large change can be kept longer. Anything deleted from the database stays in earlier backups until they are deleted too.</li>
</ul>
</section>
<section aria-labelledby="choice-title" class="narrow">
<h2 id="choice-title">Your choices</h2>
<p>Email <a href="mailto:hello@brainsnn.com">hello@brainsnn.com</a> to see, correct or delete what we hold about you or your building, or to remove a sign-up. To stop a link, ask the building's manager, or us. XIO Connect is for property managers and their teams, not for children.</p>
</section>`,
  });
}

/**
 * Every page as a path under public/ and its HTML.
 * @returns {{ file: string, path: string, html: string }[]}
 */
export function renderConnectPages() {
  return CONNECT_PAGES.map((page) => {
    const html = page.kind === 'home' ? home()
      : page.kind === 'restoration' ? restorationPage()
        : page.kind === 'verified' ? verifiedPage()
          : page.kind === 'question' ? questionPage(page.question)
            : systemPage(page.system, page.assistant);
    return { path: page.path, file: `${page.path.slice(1)}index.html`, html };
  }).concat(
    { path: CONNECT_PRIVACY_PATH, file: `${CONNECT_PRIVACY_PATH.slice(1)}index.html`, html: privacy() },
    { path: ONTOLOGY_PATH, file: `${ONTOLOGY_PATH.slice(1)}index.html`, html: ontologyPage() },
  );
}

/**
 * The ontology as the JSON file the ontology page offers, under public/.
 * @returns {{ file: string, path: string, text: string }}
 */
export function renderOntologyFile() {
  const document = ontologyDocument({ verificationPage: VERIFIED_PATH, verificationVersion: VERIFICATION_VERSION });
  return { path: ONTOLOGY_FILE, file: ONTOLOGY_FILE.slice(1), text: `${JSON.stringify(document, null, 2)}\n` };
}

/**
 * The packet downloads the restoration page links to, as files under public/.
 * @returns {{ file: string, path: string, text: string }[]}
 */
export function renderConnectDownloads() {
  /** @type {Record<string, unknown>} */
  const contents = {
    '/connect/packet/maple-court-water-loss.json': DEMO_PACKET,
    '/connect/packet/blank-water-loss.json': blankPacket(),
  };
  return CONNECT_DOWNLOADS.map((download) => {
    if (!(download.path in contents)) throw new Error(`No content for ${download.path}`);
    return { path: download.path, file: download.path.slice(1), text: `${JSON.stringify(contents[download.path], null, 2)}\n` };
  });
}
