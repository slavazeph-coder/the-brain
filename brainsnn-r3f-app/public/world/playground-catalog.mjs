/**
 * Every BrainSNN tool that lives outside World Builder's own pages, so the playground can open all of them in
 * its workbench beside the world instead of sending people to separate sites. The six showcase chapters stay
 * as they are (they drive the video tour); this is the studio bar's seventh chapter, "More tools".
 *
 * Each entry has a stable `slug` for deep links: /world/?open=<slug> opens the playground with that tool in the
 * workbench. Targets are same-origin pages only; `isWorkbenchPage` accepts exactly these.
 */

export const MORE_TOOLS_ID = 'more';

const tool = (slug, group, label, detail, target, access, core = false) => ({ slug, group, label, detail, target, access, ...(core ? { core: true } : {}) });

export const moreTools = {
  id: MORE_TOOLS_ID,
  label: 'More tools',
  title: 'Everything else in BrainSNN',
  description: 'Capture with your phone, robot challenges, the developer platform, content checks and lab experiments, all inside the playground.',
  features: [
    tool('walk', 'Capture', 'Walk a space with your phone', 'Record a GPS track, tapped features, photos and video, then export a map you can trust.', '/walk/', 'On this device', true),
    tool('photo-video-studio', 'Capture', 'Photo and video studio', 'Preview a phone video or photos and prepare them for a 3D reconstruction.', '/scan', 'On this device'),
    tool('robot-arcade', 'Robots', 'Robot arcade', 'Pick a robot and a model, try a challenge, change the world and replay what happened.', '/arena/index.html#playground', 'Has an example', true),
    tool('rope-strike', 'Robots', 'Rope strike physics', 'Shape a strike with live flexible-object physics and make the tip meet the target.', '/arena/deformable/', 'Has an example'),
    tool('gym-floor', 'Robots', 'Plan a gym floor', 'Bring a measured floor map and see route, robot time, human help and cost per run.', '/arena/gym-pilot.html', 'Has an example'),
    tool('robot-test-pricing', 'Robots', 'Robot test pricing', 'See what 10 to 100,000 test episodes cost and how the runtime price is built.', '/arena/index.html#campaigns', 'On this device'),
    tool('evaluation-worker', 'Robots', 'Run a ten-episode evaluation', 'Set up the worker kit that runs a saved policy pilot and writes a verified recording.', '/arena/evaluation-setup.html', 'Needs setup'),
    tool('scan-worker', 'Robots', 'Connect a site scan worker', 'Turn a phone walkthrough into a reviewable 3D reconstruction on your own machine.', '/arena/site-scan-worker.html', 'Needs setup'),
    tool('developer-platform', 'Build with the API', 'Developer platform', 'A sandbox for the World Projects API: send real requests, copy the code, nothing saved.', '/platform/', 'No key needed', true),
    tool('api-explorer', 'Build with the API', 'API explorer', 'Every endpoint with its request, response and the same call in curl, JavaScript and Python.', '/platform/#/explorer', 'No key needed'),
    tool('client-review', 'Build with the API', 'Client review', 'See a site the way a client does: what is ready, what waits on them, and approve with a reason.', '/platform/#/projects', 'No key needed'),
    tool('creative-engine', 'Content and agents', 'Check a draft before publishing', 'Scan a post, page or recording for attention, trust and pressure signals with the evidence.', '/app', 'On this device', true),
    tool('compare-drafts', 'Content and agents', 'Compare two drafts', 'Score two versions side by side and see which one should publish.', '/app/compare', 'On this device'),
    tool('review-office', 'Content and agents', 'Review office', 'A workbench for a passage, an edit, a claim or a moment in video, with the evidence kept.', '/office', 'On this device'),
    tool('agent-lab', 'Content and agents', 'Agent Lab', 'How BrainSNN analyzes, improves and tests agent work, with recorded evidence.', '/agent-lab', 'Has an example', true),
    tool('held-out-evidence', 'Content and agents', 'Held-out evidence', 'What the content engine does on text it has never seen, including the numbers that hurt.', '/evidence', 'Has an example'),
    tool('lab', 'Lab and play', 'All lab experiments', 'Every experiment in one list, each with its simulated conditions described.', '/lab', 'On this device'),
    tool('poke-the-brain', 'Lab and play', 'Poke the brain', 'Fire the seven-region spiking model, slice it, shake it and watch the signal travel.', '/play', 'Simulated example', true),
    tool('experiment-arcade', 'Lab and play', 'Experiment arcade', 'Interactive physics, living systems and content experiments, each with its own conditions.', '/arcade', 'Simulated example'),
    tool('powder-lab', 'Lab and play', 'Powder lab', 'A falling-sand sandbox where the neurons are real: draw, wire and fire them.', '/lab/powder', 'Simulated example'),
    tool('rendering-lab', 'Lab and play', 'Rendering lab', 'Try a field of procedural brains or your own GLB and compare what the browser draws.', '/lab/meshlets/', 'Preview · on this device'),
    tool('video-research', 'Lab and play', 'Video research', 'Inspect a correction pass on synthetic drift, before and after.', '/coherence', 'Has an example'),
    tool('fool-the-detector', 'Lab and play', 'Fool the detector', 'Five rounds: use a persuasion trick without the detector naming it.', '/toys/fool-the-detector', 'Simulated example'),
    tool('draft-duel', 'Lab and play', 'Draft duel', 'Make two drafts fight on trust, calm, clean play, warmth and spark.', '/toys/draft-duel', 'Simulated example'),
    tool('defend-the-brain', 'Lab and play', 'Defend the brain', 'Keep a live brain model from being hijacked by persuasion packets, on a budget.', '/toys/defend-the-brain', 'Simulated example'),
  ],
};

/** Exactly the pages above, so only registered BrainSNN tools load in the workbench. */
export const PLAYGROUND_PAGES = new Set(moreTools.features.map(feature => feature.target));

/**
 * Same-origin BrainSNN routes a tool may navigate between inside the workbench (for example the Creative
 * Engine's own Improve and History views). The playground itself and the homepage never load there.
 */
export function isPlaygroundRoute(pathname) {
  return /^\/(?:walk\/|platform\/|arena\/[a-z0-9/-]*(?:\.html)?|app(?:\/[a-z-]+)?|office|agent-lab|evidence|lab(?:\/[a-z-]+\/?)?|play|arcade|coherence|coherence-evidence\.html|toys\/[a-z-]+|scan)$/u.test(String(pathname));
}

/** The tool a deep link asks for: /world/?open=<slug>. Unknown or malformed slugs open nothing. */
export function findToolBySlug(chapters, slug) {
  if (!/^[a-z0-9-]{2,48}$/u.test(String(slug || ''))) return null;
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
