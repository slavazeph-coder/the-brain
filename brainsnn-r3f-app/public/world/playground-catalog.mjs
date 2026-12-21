/**
 * How the BrainSNN Workspace is organised: one platform, two commercial applications, one developer layer and a
 * separate lab (docs/product-structure.md). Every tool is classified into one of four kinds:
 *   platform    — core platform capabilities: capture, the 3D world model, results and evidence
 *   application — commercial applications built on it: Renovation and Robotics
 *   developer   — tools for building on the platform: the API, its sandbox, worker kits
 *   research    — experimental research: movement studies, the content engine, brain models, toys
 *
 * The studio bar shows seven areas in that order of importance to a buyer. World Builder's own activities keep
 * their six showcase chapters (they drive the video tour); this module re-groups the same activities, plus every
 * BrainSNN tool outside World Builder, into the workspace's areas. Each tool keeps one stable `slug` for deep links:
 * /world/?open=<slug> opens it in the workbench and /world/?area=<area> opens an area's tools.
 */

const tool = (slug, area, label, detail, target, access, extra = {}) => ({ slug, area, label, detail, target, access, ...extra });

/** Tools outside World Builder's own pages. All open in the workbench beside the world. */
export const siteTools = [
  tool('site-fusion', 'capture', 'Fuse aerial and ground captures', 'Align multi-source site geometry with held-out controls, source visibility, cutaway review and compact export.', '/world/site-fusion.html', 'Has an example'),
  tool('live-spatial-map', 'capture', 'Live spatial mapping', 'Replay incremental raw scans, review local video, export point clouds, Gaussian seeds and a textured RGB-D surface. Research preview.', '/world/live-map.html', 'Has an example'),
  tool('spatial-intent', 'scan', 'Point, instruct and test', 'Mark a map object or location, preview a proposed change and return it for human review.', '/world/spatial-intent.html', 'Has an example'),
  tool('walk', 'capture', 'Walk a space with your phone', 'Record a GPS track, tapped features, photos and video, then export a map you can trust.', '/walk/', 'On this device', { core: true }),
  tool('survey-review', 'capture', 'Measure a walkthrough', 'Inspect registered views, review full-resolution feature measurements and export source-bound CAD sections.', '/world/survey-review.html', 'Has an example'),
  tool('dense-object-review', 'capture', 'Inspect small and crowded objects', 'Review source-bound high-resolution crop evidence and unresolved 2-D proposals.', '/world/dense-object-review.html', 'Authored example'),
  tool('spatial-refine', 'capture', 'Refine camera poses', 'Compare fixed relative measurements, iterative pose refinement and independent held-out links.', '/world/spatial-refine.html', 'Authored example'),
  tool('photo-video-studio', 'capture', 'Photo and video studio', 'Preview a phone video or photos and prepare them for a 3D reconstruction.', '/scan', 'On this device'),
  // The game's rooms are BrainSNN World maps: "Open this room in the Workspace" makes one the space every tool uses.
  tool('robot-game', 'robot', 'Play: can the robot get through?', 'Move furniture, press Go and earn up to three stars, then open the room in the Workspace.', '/world/game.html', 'Free to play', { core: true }),
  tool('wire-brain', 'robot', 'Play: wire a robot brain', 'Wire a small spiking neural network that drives a robot, then download it as Python, Arduino or a ROS 2 node.', '/world/wire.html', 'Free to play'),
  tool('site-pilot', 'robot', 'Request a site pilot', 'One site, a fixed fee: send a phone walkthrough and get a reviewed, simulation-ready world back for your robot.', '/world/api.html#site-pilot', 'Pilot offer'),
  tool('cabinet-placement', 'robot', 'Compare cabinet placements', 'Move the service-bay cabinet and check the cart route through the aisle.', '/world/cabinet-placement.html', 'Has an example'),
  tool('touch-lab', 'robot', 'Touch Lab', 'Run a sensory-controlled grasp, compare feedback and spiking controllers, and review calibrated tactile evidence.', '/world/touch-lab.html', 'Native physics · local'),
  tool('shelf-inventory', 'robot', 'Find a product on a shelf', 'Review a frame from a store walk, locate its SKU and plan a simulated aisle visit.', '/world/shelf-inventory.html', 'Has an example'),
  tool('industrial-planning', 'robot', 'Plan a factory layout', 'Compare material flow, capacity, relocation and independently evaluated factory alternatives.', '/world/industrial-planning.html', 'Authored example'),
  tool('fleet-history', 'robot', 'Fleet history', 'Find where robots wait, compare shifts across layouts and check possible charger locations.', '/world/fleet-history.html', 'Your logs · authored example'),
  tool('hotel-replay', 'robot', 'BrainSNN Replay with Grace', 'Can a robot deliver fresh linen on time if a cart blocks the hall? Compare waiting for staff with taking a detour.', '/connect/replay/', 'Hotel simulation'),
  tool('site-rehearsal', 'robot', 'Site Rehearsal', 'Walk a 3D site, compare robot routes around a pallet, trace a valve change and review gaps in sensor coverage.', '/world/site-rehearsal.html', 'Your map · authored example'),
  tool('warehouse-picking', 'robot', 'Pick an order in a 3D warehouse', 'Review bins, forklifts and stock movement. Plan an aisle route, scan the picks and compare slot changes.', '/world/industrial-planning.html?mode=warehouse', 'Has an example'),
  tool('operations-simulator', 'robot', 'Configure and simulate an operation', 'Change racks, shuttles and lifts, replay work and compare throughput, queues and equipment cost.', '/world/industrial-planning.html?mode=operations', 'Authored example'),
  tool('dock-replay', 'robot', 'Replay a loading dock', 'Fit forklifts and pallets to a fixed camera, inspect their movement in 3D and measure time in each bay.', '/world/industrial-planning.html?mode=dock', 'Local video · authored example'),
  tool('factory-line', 'robot', 'Rehearse a packaging line', 'Export your map to Open Industry Project or try a simulated packaging cell.', '/world/factory-line.html', 'Has an example'),
  tool('gym-floor', 'robot', 'Plan a gym floor', 'Bring a measured floor map and see route, robot time, human help and cost per run.', '/arena/gym-pilot.html', 'Has an example'),
  tool('robot-test-pricing', 'robot', 'Robot test pricing', 'See what 10 to 100,000 test episodes cost and how the runtime price is built.', '/arena/index.html#campaigns', 'On this device'),
  tool('motion-lab', 'robot', 'Coordinate multiple robot arms', 'Compare simultaneous and staggered joint trajectories, inspect conflicts and export simulation-only evidence.', '/world/motion-lab.html', 'Authored example · local'),
  tool('multiview-lab', 'robot', 'Reconstruct synchronized camera views', 'Review synchronized recordings, estimate camera poses, recover after a shift and check 3D tracks against a reserved camera.', '/world/multiview-lab.html', 'Local evidence · authored example'),
  tool('world-replay', 'robot', 'Replay a world in motion', 'Review timestamped metric tracks with cinematic cameras, reference alignment, environmental evidence and hypothetical variations.', '/world/world-replay.html', 'Local source · authored example'),
  // Organization: access, the audit log and deletion (platform/platform-organization.mjs), and the trust page.
  tool('team-and-audit', 'share', 'Team, access and audit log', 'See who can reach your workspace and what changed, download the log, or delete a project.', '/platform/#/team', 'No key needed'),
  tool('security-and-trust', 'share', 'Security and trust', 'How captures and projects are stored, protected, audited, exported and deleted, and what is not certified yet.', '/trust/', 'Public page'),
  tool('developer-platform', 'developers', 'Developer platform', 'A sandbox for the World Projects API: send real requests, copy the code, nothing saved.', '/platform/', 'No key needed', { core: true }),
  tool('spatial-engine', 'developers', 'Spatial Engine', 'Turn a site or reconstruction into a checked map, robot route, USD scene and verifiable receipt. Run locally or through your project API.', '/world/engine.html', 'Local SDK · project API', { core: true }),
  tool('operations-crew', 'developers', 'Operations Crew', 'Compare configurations with six departments and thirty deterministic checks. Select within policy and download the evidence behind the decision.', '/world/operations-crew.html', 'Local tools · project API', { core: true }),
  tool('api-explorer', 'developers', 'API explorer', 'Every endpoint with its request, response and the same call in curl, JavaScript and Python.', '/platform/#/explorer', 'No key needed', { core: true }),
  tool('client-review', 'developers', 'Client review', 'See a site the way a client does: what is ready, what waits on them, and approve with a reason.', '/platform/#/projects', 'No key needed'),
  tool('evaluation-worker', 'developers', 'Run a ten-episode evaluation', 'Set up the worker kit that runs a saved policy pilot and writes a verified recording.', '/arena/evaluation-setup.html', 'Needs setup'),
  tool('spatial-knowledge', 'developers', 'Ask the space', 'Query source-bound indoor and municipal graph facts, import CityGML semantics and review frame-linked model hypotheses.', '/world/spatial-knowledge.html', 'Local evidence only'),
  tool('engineering-workbench', 'developers', 'Engineering Workbench', 'Prepare bounded CAD, physics, electronics, control, telemetry and requirements jobs and verify their receipts.', '/world/engineering-lab.html', 'Local Python operator'),
  tool('native-intelligence', 'developers', 'Native physical intelligence', 'Review source-bound model, city, sensor, weather and operator-approved Grace runtime receipts.', '/world/native-intelligence.html', 'Local operator runtimes'),
  tool('scan-worker', 'developers', 'Connect a site scan worker', 'Turn a phone walkthrough into a reviewable 3D reconstruction on your own machine.', '/arena/site-scan-worker.html', 'Needs setup'),
  tool('agent-lab', 'labs', 'Agent Lab', 'How BrainSNN analyzes, improves and tests agent work, with recorded evidence.', '/agent-lab', 'Has an example', { group: 'Content engine', core: true }),
  tool('creative-engine', 'labs', 'Check a draft before publishing', 'Scan a post, page or recording for attention, trust and pressure signals with the evidence.', '/app', 'On this device', { group: 'Content engine' }),
  tool('compare-drafts', 'labs', 'Compare two drafts', 'Score two versions side by side and see which one should publish.', '/app/compare', 'On this device', { group: 'Content engine' }),
  tool('review-office', 'labs', 'Review office', 'A workbench for a passage, an edit, a claim or a moment in video, with the evidence kept.', '/office', 'On this device', { group: 'Content engine' }),
  tool('held-out-evidence', 'labs', 'Held-out evidence', 'What the content engine does on text it has never seen, including the numbers that hurt.', '/evidence', 'Has an example', { group: 'Content engine' }),
  tool('lab', 'labs', 'All lab experiments', 'Every experiment in one list, each with its simulated conditions described.', '/lab', 'On this device', { group: 'Lab' }),
  tool('poke-the-brain', 'labs', 'Poke the brain', 'Fire the seven-region spiking model, slice it, shake it and watch the signal travel.', '/play', 'Simulated example', { group: 'Lab', core: true }),
  tool('experiment-arcade', 'labs', 'Experiment arcade', 'Interactive physics, living systems and content experiments, each with its own conditions.', '/arcade', 'Simulated example', { group: 'Lab' }),
  tool('powder-lab', 'labs', 'Powder lab', 'A falling-sand sandbox where the neurons are real: draw, wire and fire them.', '/lab/powder', 'Simulated example', { group: 'Lab' }),
  tool('rendering-lab', 'labs', 'Rendering lab', 'Try a field of procedural brains or your own GLB and compare what the browser draws.', '/lab/meshlets/', 'Preview · on this device', { group: 'Lab' }),
  tool('rope-strike', 'labs', 'Rope strike physics', 'Shape a strike with live flexible-object physics and make the tip meet the target.', '/arena/deformable/', 'Has an example', { group: 'Lab' }),
  tool('video-research', 'labs', 'Video research', 'Inspect a correction pass on synthetic drift, before and after.', '/coherence', 'Has an example', { group: 'Lab' }),
  tool('fool-the-detector', 'labs', 'Fool the detector', 'Five rounds: use a persuasion trick without the detector naming it.', '/toys/fool-the-detector', 'Simulated example', { group: 'Toys' }),
  tool('draft-duel', 'labs', 'Draft duel', 'Make two drafts fight on trust, calm, clean play, warmth and spark.', '/toys/draft-duel', 'Simulated example', { group: 'Toys' }),
  tool('defend-the-brain', 'labs', 'Defend the brain', 'Keep a live brain model from being hijacked by persuasion packets, on a budget.', '/toys/defend-the-brain', 'Simulated example', { group: 'Toys' }),
];

/**
 * The workspace's areas, in bar order. `chapter` names the World Builder showcase chapter whose activities the
 * area starts from (the chapter ids stay stable for links and tests).
 */
export const AREAS = [
  { id: 'building', short: 'Renovation', kind: 'application', label: 'Renovation', title: 'Renovation and buildings',
    description: 'Compare a building model with its scan, review what changed, follow equipment and prepare a project review.' },
  { id: 'robot', short: 'Robotics', kind: 'application', label: 'Robotics', title: 'Robots in your space',
    description: 'Plan and compare routes, test what a robot can do, run challenges and price a test campaign.' },
  { id: 'capture', short: 'Capture', kind: 'platform', label: 'Capture', title: 'Capture a real space',
    description: 'Walk it with a phone, add photos or video, and turn overlapping views into a 3D scene.' },
  { id: 'scan', short: 'World', kind: 'platform', label: 'World', title: 'Edit the 3D world',
    description: 'Pick, move, reuse and repair objects in a scanned scene, and inspect points, splats or meshes.' },
  { id: 'share', short: 'Save & share', kind: 'platform', label: 'Save & share', title: 'Keep the work and its checks together',
    description: 'Results, notes, saved projects, route evidence, drawings, share videos and exports.' },
  { id: 'developers', short: 'Developers', kind: 'developer', label: 'Developers', title: 'Build on the platform',
    description: 'The API sandbox and explorer, client review, worker kits and the processing API guide.' },
  { id: 'labs', short: 'Labs', kind: 'research', label: 'Labs', title: 'Research and experiments',
    description: 'Movement research, the content engine, brain models and toys. Separate from the renovation and robotics products.' },
];

/** Area for World Builder's own activities: their showcase chapter, with these exceptions. */
const ACTIVITY_AREA = { motion: 'labs' };
const ACTIVITY_AREA_BY_LABEL = { 'Read the processing API guide': 'developers' };
/** Kind for World Builder's own activities: by area, with these exceptions. */
const ACTIVITY_KIND_BY_LABEL = {
  'Change the map': 'platform',
  'Review robot position': 'platform',
  'Prepare a map from LiDAR': 'platform',
  'Make a robot task': 'research',
  'Cook a pancake': 'research',
  'Prepare an Omniverse package': 'developer',
};
/** Labs opens on one tool from each strand; moved activities stop being core elsewhere. */
const LABS_CORE = new Set(['Watch a moving 3D scene', 'Agent Lab', 'Poke the brain']);

const kindOfArea = Object.fromEntries(AREAS.map(area => [area.id, area.kind]));

/** Every tool, with its area and kind: World Builder's activities (from the showcase chapters) and the site tools. */
export function classifyTools(showcaseChapters) {
  const activities = showcaseChapters.flatMap(chapter => chapter.features.map(feature => {
    const area = ACTIVITY_AREA_BY_LABEL[feature.label] || ACTIVITY_AREA[chapter.id] || chapter.id;
    return { ...feature, area, kind: ACTIVITY_KIND_BY_LABEL[feature.label] || kindOfArea[area], from: chapter.id };
  }));
  const site = siteTools.map(feature => ({ ...feature, kind: kindOfArea[feature.area], from: 'site' }));
  return [...activities, ...site];
}

/** The studio bar's chapters: the workspace areas, each listing its tools (activities first, then site tools). */
export function workspaceChapters(showcaseChapters) {
  const tools = classifyTools(showcaseChapters);
  return AREAS.map(area => ({
    id: area.id, label: area.label, title: area.title, description: area.description, kind: area.kind,
    features: tools.filter(feature => feature.area === area.id).map(feature => {
      const core = area.id === 'labs' ? LABS_CORE.has(feature.label) : Boolean(feature.core);
      const { core: _drop, ...rest } = feature;
      return core ? { ...rest, core: true } : rest;
    }),
  }));
}

/** Exactly the site tools' pages, so only registered BrainSNN tools load in the workbench. */
export const PLAYGROUND_PAGES = new Set(siteTools.map(feature => feature.target));

/** Areas a deep link may open: /world/?area=renovation (or the area id). */
export const AREA_ALIASES = { renovation: 'building', robotics: 'robot', capture: 'capture', world: 'scan', share: 'share', developers: 'developers', labs: 'labs' };
export function areaFromQuery(value) {
  const key = String(value || '').toLowerCase();
  return AREA_ALIASES[key] || (AREAS.some(area => area.id === key) ? key : null);
}

/**
 * Same-origin BrainSNN routes a tool may navigate between inside the workbench (for example the Creative
 * Engine's own Improve and History views). The workspace itself and the homepage never load there.
 */
export function isPlaygroundRoute(pathname) {
  return /^\/(?:walk\/|platform\/|arena\/[a-z0-9/-]*(?:\.html)?|app(?:\/[a-z-]+)?|office|agent-lab|evidence|lab(?:\/[a-z-]+\/?)?|play|arcade|coherence|coherence-evidence\.html|toys\/[a-z-]+|scan)$/u.test(String(pathname));
}

/** The tool a deep link asks for: /world/?open=<slug>. Unknown or malformed slugs open nothing. */
export function findToolBySlug(chapters, slug) {
  if (!/^[a-z0-9-]{2,48}$/u.test(String(slug || ''))) return null;
  if (slug === 'ask-the-space') slug = 'spatial-knowledge';
  for (const chapter of chapters) {
    for (const feature of chapter.features) {
      if ((feature.slug || slugify(feature.label)) === slug) return { chapter, feature };
    }
  }
  return null;
}

/** World Builder's own activities have no slug field; their label gives a stable one. */
export function slugify(label) {
  return String(label).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/gu, '-').replace(/^-|-$/gu, '').slice(0, 48);
}
