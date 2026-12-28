import React, { useEffect } from 'react';
import { ArrowRight, Bot, Move, Star } from 'lucide-react';
import { PublicNav, PublicFooter } from './PublicNav.jsx';
import { track } from '../lib/analytics.js';
import '@fontsource/newsreader/latin-300.css';
import '@fontsource/newsreader/latin-400.css';
import '../styles/front-door.css';

// Each door states what it does and what it does not measure, in the same terms
// the destination uses. Keep these in step with /walk/, /world/ and the platform.
const DOORS = [
  {
    id: 'walk',
    href: '/world/?open=walk',
    kicker: 'On your phone',
    title: 'Walk',
    lead: 'Record a walk and tap features as you pass them. Export your map as GeoPackage, GPX or CSV.',
    limit: 'Your phone’s GPS sets map accuracy. Check shapes and distances separately.',
    action: 'Start a walk',
    art: 'walk',
  },
  {
    id: 'world',
    href: '/world/',
    kicker: 'In your browser',
    title: 'World Builder',
    lead: 'Build an editable 3D model from a walkthrough, photos or a scan. Compare a renovation plan or try a robot route in the same room.',
    limit: 'Check a known distance to verify scale. Routes are simulations.',
    action: 'Open the workspace',
    art: 'world',
  },
  {
    id: 'api',
    href: '/world/?open=developer-platform',
    kicker: 'For developers',
    title: 'API',
    lead: 'Try the World Projects API in a browser sandbox. Connect your own app to projects, captures and review decisions.',
    limit: 'Live API processing requires an approved beta key.',
    action: 'Open the platform',
    art: 'api',
  },
];

// What the engine does with a later walk, in the order it does it (docs/world-update-loop.md).
const LOOP = [
  ['Observe', 'Every frame of a later walk is placed in the site’s scan, or reported as not placed. Nothing is guessed.', 'observe'],
  ['Understand', 'New, moved and removed objects are told apart from gaps in the scan, including plain boxes with nothing to track.', 'understand'],
  ['Remember', 'Changes are proposed to the site record. A named person approves them; nothing applies itself.', 'remember'],
  ['Adapt', 'Each robot is replanned with its own footprint and height, and told when it can no longer pass.', 'adapt'],
  ['Share', 'Export a route for simulation and local review with the robot SDK.', 'share'],
];

// Files a pilot delivers (docs/sales/site-to-sim-pilot.md) and Walk exports.
const FORMATS = ['USD', 'glTF', 'IFC4', 'Nav2 map', 'DXF', 'GeoPackage'];

const MORE = [
  { href: '/world/?open=agent-lab', label: 'Agent Lab' },
  { href: '/world/?open=move-blocks-with-a-robot-arm', label: 'Robot arcade' },
  { href: '/world/?open=photo-video-studio', label: 'Photo and video studio' },
  { href: '/world/?open=review-office', label: 'Review' },
  { href: '/world/?open=held-out-evidence', label: 'Evidence' },
  { href: '/world/?area=labs', label: 'Labs' },
];

function DoorArt({ kind }) {
  if (kind === 'walk') {
    return <svg viewBox="0 0 160 90" aria-hidden="true" focusable="false">
      <path className="fd-art-track" d="M14 72 C38 70 40 46 62 44 S92 58 104 38 S132 18 148 20" />
      <circle className="fd-art-pin" cx="62" cy="44" r="5" />
      <circle className="fd-art-pin fd-art-pin-alt" cx="104" cy="38" r="5" />
      <circle className="fd-art-pin" cx="148" cy="20" r="5" />
      <circle className="fd-art-you" cx="14" cy="72" r="4" />
    </svg>;
  }
  if (kind === 'world') {
    return <svg viewBox="0 0 160 90" aria-hidden="true" focusable="false">
      <path className="fd-art-floor" d="M80 16 L144 48 L80 80 L16 48 Z" />
      <path className="fd-art-box" d="M52 46 L68 38 L84 46 L84 58 L68 66 L52 58 Z M52 46 L68 54 L84 46 M68 54 L68 66" />
      <path className="fd-art-route" d="M100 64 C112 56 116 46 108 38" />
      <circle className="fd-art-you" cx="100" cy="64" r="4" />
    </svg>;
  }
  return <svg viewBox="0 0 160 90" aria-hidden="true" focusable="false">
    <path className="fd-art-code" d="M46 26 L28 45 L46 64 M114 26 L132 45 L114 64" />
    <path className="fd-art-line" d="M60 34 H98 M60 45 H108 M60 56 H88" />
  </svg>;
}

// A route that comes down the page and bends around a box: BrainSNN's line, drawn once behind the opening sections.
const ROUTE = 'M300 0 C300 160 220 240 230 380 C238 500 360 520 372 640 C384 760 250 800 196 900 C150 990 236 1070 330 1120 C420 1168 430 1290 352 1380 C290 1452 214 1500 236 1640';
function RouteLine() {
  return <svg className="fd-route" viewBox="0 0 480 1680" preserveAspectRatio="xMidYMin meet" aria-hidden="true" focusable="false">
    <path className="fd-route-ghost" d="M330 0 C330 170 262 250 270 390 C278 520 404 540 412 650 C424 760 292 812 238 910 C190 1000 268 1078 360 1126 C452 1174 462 1296 384 1388 C320 1460 246 1508 268 1640" />
    <rect className="fd-route-box" x="250" y="560" width="74" height="74" rx="6" />
    <path className="fd-route-path" d={ROUTE} />
    <circle className="fd-route-robot" r="6" style={{ offsetPath: `path('${ROUTE}')` }} />
  </svg>;
}

/** Top view of the example hotel, with the two options Grace compares. */
function HotelPlan() {
  return <svg className="fd-hotel-plan" viewBox="0 0 460 284" role="img" aria-labelledby="fd-plan-title">
    <title id="fd-plan-title">A cart blocks the direct route from linen pickup to drop-off. A second route goes around the office.</title>
    <defs>
      <pattern id="fd-grid" width="20" height="20" patternUnits="userSpaceOnUse">
        <circle cx="1" cy="1" r="1" fill="#24404d" />
      </pattern>
    </defs>
    <rect width="460" height="284" fill="url(#fd-grid)" />
    <g transform="translate(20 2)">
      <g fill="#162c3a" stroke="#315264" strokeWidth="1.5">
        <rect y="12" width="110" height="102" rx="5" />
        <rect y="166" width="110" height="102" rx="5" />
        <rect x="310" y="12" width="110" height="102" rx="5" />
        <rect x="310" y="166" width="110" height="102" rx="5" />
        <rect x="162" y="48" width="96" height="66" rx="5" />
        <rect x="162" y="166" width="96" height="66" rx="5" />
      </g>
      <g fill="none" strokeLinecap="round" strokeWidth="4">
        <path stroke="#ffbd77" strokeDasharray="4 9" d="M123 140H302" />
        <path stroke="currentColor" d="M32 140H104Q139 140 139 105V48Q139 24 163 24H257Q281 24 281 48V105Q281 140 316 140H387" />
        <path stroke="currentColor" d="M203 17l10 7-10 7" />
      </g>
      <circle cx="32" cy="140" r="13" fill="#113643" stroke="currentColor" strokeWidth="2" />
      <circle cx="32" cy="140" r="6" fill="currentColor" />
      <circle cx="387" cy="140" r="8" stroke="currentColor" strokeWidth="4" fill="#071a26" />
      <rect x="199" y="122" width="22" height="36" rx="4" fill="#ffbd77" />
      <path d="M205 130h10m-10 10h10m-10 10h10" stroke="#653911" strokeWidth="2" />
      <g textAnchor="middle" fill="#c7e2ed">
        <text x="55" y="91">Pickup</text><text x="365" y="91">Drop-off</text>
        <text x="210" y="87" fill="currentColor">Detour</text>
        <text x="210" y="206" fill="#ffbd77">Cart</text>
      </g>
    </g>
  </svg>;
}

/** A crate lands in the aisle; the small robot and the cart each take their own way round. */
function AdaptScene() {
  return <svg className="fd-scene" viewBox="0 0 480 300" role="img" aria-labelledby="fd-scene-title">
    <title id="fd-scene-title">An aisle between two shelf rows. A crate appears in the middle; a small robot and a wider cart each reroute around it with their own clearance.</title>
    <rect className="fd-scene-floor" x="0" y="0" width="480" height="300" rx="14" />
    <rect className="fd-scene-shelf" x="96" y="18" width="288" height="66" rx="4" />
    <rect className="fd-scene-shelf" x="96" y="216" width="288" height="66" rx="4" />
    <path className="fd-scene-before" d="M44 150 H436" />
    <path className="fd-scene-small" d="M44 150 C120 150 150 112 200 112 H290 C330 112 360 150 436 150" />
    <path className="fd-scene-cart" d="M44 150 C110 150 140 196 196 198 H300 C344 198 370 150 436 150" />
    <rect className="fd-scene-crate" x="214" y="126" width="56" height="48" rx="4" />
    <circle className="fd-scene-dot fd-scene-dot-small" r="7" style={{ offsetPath: "path('M44 150 C120 150 150 112 200 112 H290 C330 112 360 150 436 150')" }} />
    <circle className="fd-scene-dot fd-scene-dot-cart" r="11" style={{ offsetPath: "path('M44 150 C110 150 140 196 196 198 H300 C344 198 370 150 436 150')" }} />
    <text className="fd-scene-label" x="44" y="138">Start</text>
    <text className="fd-scene-label" x="404" y="138">Goal</text>
  </svg>;
}

/**
 * The homepage opens with the north star (docs/north-star.md), then the three questions people pay to have answered. The
 * words are written out here so tests/world/plain-language.test.mjs can score them; src/lib/northStar.test.js keeps them in
 * step with every other place that says them.
 */
export function FrontDoor() {
  useEffect(() => {
    document.title = 'BrainSNN | Ask the building. Get an answer you can check.';
    track('front_door_viewed');
  }, []);

  return (
    <div className="bh-site front-door fd-calm">
      <a className="bh-skip" href="#front-door-main">Skip to content</a>
      <PublicNav active="home" />
      <main id="front-door-main" className="fd-main">
        <RouteLine />
        <section className="fd-replay" aria-labelledby="fd-title">
          <div>
            <p className="fd-eyebrow">The checked building record</p>
            <h1 id="fd-title">Ask the building. <span>Get an answer you can check.</span></h1>
            <p className="fd-lead">Each building gets one record. It says what is there, how we know, and what is still missing.</p>
            <div className="fd-actions">
              <a className="fd-pill fd-pill-primary fd-pill-big" href="/connect/replay/" onClick={() => track('front_door_opened', { door: 'replay' })}>Try the hotel with Grace <ArrowRight size={18} aria-hidden="true" /></a>
            </div>
          </div>
          <a className="fd-hotel" href="/connect/replay/" onClick={() => track('front_door_opened', { door: 'replay' })}>
            <HotelPlan />
            <div className="fd-ask-copy">
              <p className="fd-eyebrow">Hotels and robot teams</p>
              <h2>Can the robot get through?</h2>
              <p><strong>See what happens before you commit.</strong> A cart blocks the hall of a made-up hotel.</p>
            </div>
          </a>
        </section>
        <section className="fd-asks" aria-label="Two more questions to try">
          <a className="fd-ask" href="/connect/restoration/" onClick={() => track('front_door_opened', { door: 'restoration' })}>
            <svg viewBox="0 0 104 108" aria-hidden="true" focusable="false">
              <path d="M20 7h46l20 20v74H20zM66 7v20h20M46 45h26M46 63h26M46 81h18M30 45l4 4 6-8M30 63l4 4 6-8" />
              <path className="fd-ask-missing" d="M30 76h10v10H30z" />
            </svg>
            <div className="fd-ask-copy">
              <p className="fd-eyebrow">Restoration companies</p>
              <h2>What is this claim still missing?</h2>
              <p>Open a made-up water job. See its photos, its readings and what to get next.</p>
              <span className="fd-pill">See the water job <ArrowRight size={17} aria-hidden="true" /></span>
            </div>
          </a>
          <a className="fd-ask" href="/connect/" onClick={() => track('front_door_opened', { door: 'connect' })}>
            <svg viewBox="0 0 104 108" aria-hidden="true" focusable="false">
              <path d="M4 101h96M16 101V23l41-16 31 12v82M57 7v94M16 23l41 9 31-13M16 43l41 7 31-10M16 63l41 5 31-7M16 83l41 3 31-4M30 26v75M43 29v72M73 25v76" />
              <path className="fd-ask-unit" d="M57 32l16-7v20l-16 5zm-27-6 13 3v19l-13-3zm0 39 13 1.5v18.5l-13-1z" />
            </svg>
            <div className="fd-ask-copy">
              <p className="fd-eyebrow">Building owners and managers</p>
              <h2>When was the boiler last serviced?</h2>
              <p>Ask ChatGPT or Claude about Maple Court, a made-up building.</p>
              <span className="fd-pill">Try Maple Court <ArrowRight size={17} aria-hidden="true" /></span>
            </div>
          </a>
        </section>
        <section className="fd-film" aria-labelledby="fd-film-title">
          <div>
            <p className="fd-eyebrow">XIO Connect · Concept film · 58 seconds</p>
            <h2 id="fd-film-title">The jobs that take hands</h2>
            <p className="fd-lead">How would a humanoid handle a used towel? Show Grace a task on your iPhone or use our example. Try two sets of hands in 3D and see what your hotel could save.</p>
            <div className="fd-actions">
              <a className="fd-pill fd-pill-primary" href="/connect/replay/#room-101">Try Room 101 with Grace <ArrowRight size={17} aria-hidden="true" /></a>
              <a className="fd-pill" href="/pallet-study.html">Compare forklift fleets in 3D <ArrowRight size={17} aria-hidden="true" /></a>
            </div>
          </div>
          <video controls playsInline preload="none" width="910" height="512" poster="/media/jobs-that-take-hands.jpg" src="/media/jobs-that-take-hands.mp4" aria-label="The jobs that take hands, animated concept film">
            <track kind="captions" srcLang="en" label="English" src="/media/jobs-that-take-hands.vtt" />
            <a href="/media/jobs-that-take-hands.mp4">Watch the film</a>
          </video>
        </section>
        <section className="fd-hero" aria-labelledby="fd-game-title">
          <div className="fd-hero-copy">
            <p className="fd-eyebrow">Free robot game</p>
            <h2 id="fd-game-title">Find a new path.</h2>
            <p className="fd-lead">Move a box. See how the robot finds a new path. Can a bigger bot fit too? Try it in the game or scan your own room with a phone.</p>
            <div className="fd-actions">
              <a className="fd-pill fd-pill-primary fd-pill-big" href="/world/game.html" onClick={() => track('front_door_opened', { door: 'game' })}>Play <ArrowRight size={18} aria-hidden="true" /></a>
              <a className="fd-pill" href="/world/play/index.html">Robot missions</a>
            </div>
            <ol className="fd-steps" aria-label="How to play">
              <li><Move size={18} aria-hidden="true" />Move a box</li>
              <li><Bot size={18} aria-hidden="true" />Send the robot</li>
              <li><Star size={18} aria-hidden="true" />Win stars</li>
            </ol>
          </div>
          <a className="fd-game-preview" href="/world/game.html?practice=make-room" aria-labelledby="fd-practice-action" aria-describedby="fd-practice-caption"
            onClick={() => track('front_door_opened', { door: 'game' })}>
            <img src="/world/media/make-room-route.webp" width="978" height="719" alt="A white route winds from the living room around boxes and into the kitchen." />
            <div className="fd-game-caption">
              <div>
                <span id="fd-practice-caption">Make room · Practice level</span>
                <strong id="fd-practice-action">Drop a box in the planner</strong>
              </div>
              <ArrowRight size={22} aria-hidden="true" />
            </div>
          </a>
        </section>

        <section className="fd-start" aria-labelledby="fd-start-title">
          <div className="fd-section-heading">
            <div>
              <h2 id="fd-start-title">Bring in your own space.</h2>
              <p>Start on site with your phone, open a room in the workspace, or connect your own app.</p>
            </div>
            <a className="fd-tour-link" href="/world/?tour=1" onClick={() => track('front_door_opened', { door: 'world' })}>
              Take the workspace tour <ArrowRight size={16} aria-hidden="true" />
            </a>
          </div>
          <ul className="fd-doors" aria-label="Choose where to start">
            {DOORS.map((door) => (
              <li key={door.id}>
                <a className={`fd-door fd-door-${door.id}`} href={door.href} onClick={() => track('front_door_opened', { door: door.id })}>
                  <div className="fd-art"><DoorArt kind={door.art} /></div>
                  <p className="fd-door-kicker">{door.kicker}</p>
                  <h3>{door.title}</h3>
                  <p className="fd-door-lead">{door.lead}</p>
                  <p className="fd-door-limit">{door.limit}</p>
                  <span className="fd-door-action">{door.action} <ArrowRight size={16} aria-hidden="true" /></span>
                </a>
              </li>
            ))}
          </ul>
          <p className="fd-flow">World Builder can open the video from your walk. You choose when to upload it for processing.</p>
        </section>

        <section className="fd-formats" aria-labelledby="fd-formats-title">
          <p id="fd-formats-title" className="fd-eyebrow">Supported file formats</p>
          <ul>{FORMATS.map((format) => <li key={format}>{format}</li>)}</ul>
        </section>

        <section className="fd-text" aria-labelledby="fd-why">
          <h2 id="fd-why">Every site is different. Every site changes.</h2>
          <p>A robot that worked in one building has to be checked again in the next, and again when someone moves a pallet. Today that takes a site visit or a hand-built model.</p>
          <p>Use a phone walk to update the site model. Check scale and obstacles before using the model to plan a route.</p>
        </section>

        <section className="fd-text fd-loop" aria-labelledby="fd-loop-title">
          <h2 id="fd-loop-title">One robot sees. Another adapts.</h2>
          <p>A later walk, by a phone today and by a robot tomorrow, is compared with the site’s scan. What changed is proposed for review, and every robot gets a route that fits its own size.</p>
          <ol>
            {LOOP.map(([title, text, tone]) => <li key={title}>
              <span className={`fd-chip fd-chip-${tone}`} aria-hidden="true" />
              <div><h3>{title}</h3><p>{text}</p></div>
            </li>)}
          </ol>
        </section>

        <section className="fd-band" aria-labelledby="fd-engine">
          <div className="fd-band-art"><AdaptScene /></div>
          <div className="fd-band-copy">
            <p className="fd-eyebrow">Spatial intelligence engine</p>
            <h2 id="fd-engine">How two robots pass a new obstacle.</h2>
            <p>In rendered rooms with known answers — moved crates, plain boxes, thin poles, low steps, overhangs — robots kept their clearance in 20 of 21 scenarios. The one miss was an object no camera saw. A real room is next.</p>
            <a className="fd-band-link" href="/world/?area=robotics">Explore the robotics tools <ArrowRight size={16} aria-hidden="true" /></a>
          </div>
        </section>

        <section className="fd-closing" aria-labelledby="fd-closing-title">
          <svg className="fd-closing-mark" viewBox="0 0 64 32" aria-hidden="true" focusable="false"><path d="M2 24 C16 24 18 8 30 8 C40 8 40 24 50 24 H62" /><rect x="24" y="2" width="12" height="12" rx="2" /></svg>
          <h2 id="fd-closing-title">Bring us one site.</h2>
          <p>A phone walk of one building, checked and delivered as a scene, a map and a route report your robot team can load.</p>
          <div className="fd-actions">
            <a className="fd-pill fd-pill-primary" href="/companies/#pilot" onClick={() => track('front_door_opened', { door: 'pilot' })}>See the site pilot <ArrowRight size={16} aria-hidden="true" /></a>
            <a className="fd-pill" href="/world/api.html#waitlist">Join the API beta</a>
          </div>
        </section>

        <nav className="fd-more" aria-label="More from BrainSNN">
          <span>Also here</span>
          {MORE.map((item) => <a key={item.href} href={item.href}>{item.label}</a>)}
        </nav>
      </main>
      <PublicFooter />
    </div>
  );
}
