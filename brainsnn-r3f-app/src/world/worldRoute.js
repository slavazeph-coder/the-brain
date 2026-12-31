// Only public places have shareable fragments. Workspace handoffs and credentials
// are handled solely by the native document's explicit import flows.
const publicPlaces = new Set([
  '#workspace', '#studio', '#world-examples', '#robot-setup', '#what-to-create', '#systems',
  '#source-notes', '#site-resources', '#workspace-command-bar',
  '#showroom', '#showroom-walk', '#showroom-run', '#pancake-lab', '#rolling-pin',
  '#showcase', '#showcase-robot', '#showcase-capture', '#showcase-scan',
  '#showcase-building', '#showcase-motion', '#showcase-share',
  '#layer-tab-repair', '#layer-tab-localization', '#layer-tab-motion',
  '#layer-tab-biomechanics', '#layer-tab-open4dgs', '#layer-tab-stereo',
  '#layer-tab-scanedit', '#layer-tab-robottask',
]);

export function publicWorldFragment(hash) {
  return publicPlaces.has(hash) ? hash : '';
}

/** Forward only the sandbox's public navigation choices into its native document. */
export function worldDocumentSource(search = '', hash = '') {
  const input = new URLSearchParams(search), output = new URLSearchParams();
  const allowed = {
    sandbox: ['map', 'capture', 'street'],
    scene: ['planning-map', 'green-gardens'],
    tool: ['edit', 'simulate', 'evidence', 'export'],
    // Workspace areas the site nav links to (Renovation, Robotics...); see public/world/playground-catalog.mjs.
    area: ['renovation', 'robotics', 'capture', 'world', 'share', 'developers', 'labs'],
    install: ['1'],
    // ?tour=1 starts the guided tour (public/world/tour.mjs).
    tour: ['1'],
    // ?view=map keeps the flat map view instead of the 3D room (room-renderer.js).
    view: ['map'],
    cabinetPlacement: ['wall', 'aisle'],
    da3Example: ['1'],
    nosw: ['1'],
  };
  for (const [key, values] of Object.entries(allowed)) {
    if (input.getAll(key).length === 1 && values.includes(input.get(key))) output.set(key, input.get(key));
  }
  // ?open=<tool> names one playground tool to open in the workbench; the native document checks it against
  // its catalog, so only the slug shape is enforced here.
  if (input.getAll('open').length === 1 && /^[a-z0-9-]{2,48}$/.test(input.get('open'))) output.set('open', input.get('open'));
  // ?room=<code> opens a robot game room as the space (public/world/space.mjs). The code is the game's own challenge
  // code: the Workspace decodes it and accepts only an authored room and its legal moves, so only the shape is checked here.
  if (input.getAll('room').length === 1 && /^[A-Za-z0-9_-]{8,2000}$/.test(input.get('room'))) output.set('room', input.get('room'));
  const query = output.toString();
  return '/world/index.html' + (query ? '?' + query : '') + publicWorldFragment(hash);
}

// Query keys that only World Builder reads. Links shared while World Builder was
// the homepage (`/?sandbox=street`, `/#showcase`) must keep opening it.
const WORLD_QUERY_KEYS = ['sandbox', 'scene', 'tool', 'install'];

/**
 * Which top-level surface serves this address:
 * - 'home': the interactive hotel demo at `/`
 * - 'world': World Builder (`/world`, plus old World Builder links to `/`)
 * - 'shell': every other React route, including the classic lobby `/?classic=1`
 */
export function appRoute(pathname = '/', search = '', hash = '') {
  const path = pathname.replace(/\/+$/, '') || '/';
  if (path === '/world') return 'world';
  if (path !== '/') return 'shell';
  const params = new URLSearchParams(search);
  if (params.get('classic') === '1') return 'shell';
  if (WORLD_QUERY_KEYS.some(key => params.has(key)) || publicWorldFragment(hash)) return 'world';
  return 'home';
}
