/**
 * One space for the whole product. The Workspace (/world/, app.mjs) publishes the floor map it has open, and every tool
 * page reads that same map from here, so a person moves from tool to tool without exporting and re-importing a file.
 *
 * Where the space comes from, in this order:
 *  1. Inside the Workspace's tool frame: the Workspace itself (window.parent.brainsnnWorkspace). Always current.
 *  2. This browser tab (sessionStorage). Every page and tool frame in the tab shares it, and it ends when the tab
 *     closes, so nothing about the room outlives the visit unless the person keeps it.
 *  3. The Workspace's explicit "Save map in this browser" (localStorage brainsnn.world.v1). Read only, never written here.
 * Only the map is kept: BrainSNN World v1 JSON (floor size, objects, robot start). Photos, videos and worker tokens never are.
 *
 * A tool opened in its own tab starts with empty session storage. handOff() leaves the space in localStorage for at
 * most a minute, addressed to that page's path; the first page with that path to read the space takes it and deletes it.
 *
 * No three.js and no planner here: the space bar loads this on every tool page, so it stays small.
 */
export const WORLD_SCHEMA = 'brainsnn.world.v1';
export const SPACE_KEY = 'brainsnn.space.v1';
export const SAVED_KEY = WORLD_SCHEMA;
export const HANDOFF_KEY = 'brainsnn.space.handoff.v1';
export const SPACE_EVENT = 'brainsnn:space';
/** Fired on document by the space bar's "Use it here"; the tool loads the space with its own checks. */
export const USE_SPACE_EVENT = 'brainsnn:use-space';
const HANDOFF_MS = 60_000;
const MAX_CHARS = 1_000_000;

/** Where a space came from, in words a person reads in the space bar. */
export const SOURCES = Object.freeze({
  workspace: 'open in the Workspace',
  game: 'from the robot game',
  saved: 'saved in this browser',
});

function storage(name) { try { return globalThis[name] || null; } catch { return null; } }
function read(store, key) { try { return store?.getItem(key) ?? null; } catch { return null; } }
function parse(text) { try { return text ? JSON.parse(text) : null; } catch { return null; } }

/** A BrainSNN World v1 floor map, checked just enough to describe it. Tools still normalize it before they use it. */
export function isMap(world) {
  return !!world && typeof world === 'object' && world.schema === WORLD_SCHEMA && Array.isArray(world.objects) &&
    Number.isFinite(world.width) && Number.isFinite(world.depth) && world.width > 0 && world.depth > 0;
}

function parentWorkspaceMap(win) {
  try {
    if (!win || win.parent === win) return null;
    if (win.parent.document.getElementById('studio-workbench-frame')?.contentWindow !== win) return null;
    const exportMap = win.parent.brainsnnWorkspace?.exportFactoryMap;
    const world = typeof exportMap === 'function' ? exportMap() : null;
    return isMap(world) ? world : null;
  } catch { return null; }
}

function adoptHandoff(session, local, win, now) {
  const raw = read(local, HANDOFF_KEY);
  if (!raw) return;
  const handoff = parse(raw);
  const path = (() => { try { return win?.location?.pathname || null; } catch { return null; } })();
  const expired = !handoff || !(handoff.expires > now) || typeof handoff.text !== 'string';
  // Leave a live handoff meant for another page alone; drop anything expired or unreadable.
  if (!expired && handoff.path && path && handoff.path !== path) return;
  try { local.removeItem(HANDOFF_KEY); } catch { /* storage may be unavailable */ }
  if (expired || read(session, SPACE_KEY)) return;
  try { session.setItem(SPACE_KEY, handoff.text); } catch { /* the page falls back to the saved map */ }
}

/**
 * The current space: {world, name, source, label, updatedAt, live}, or null when there is none.
 * Options exist for tests: {win, session, local, now}.
 */
export function readSpace({ win = globalThis.window, session = storage('sessionStorage'), local = storage('localStorage'), now = Date.now() } = {}) {
  const framed = parentWorkspaceMap(win);
  if (framed) return { world: framed, name: framed.name || 'Untitled map', source: 'workspace', label: SOURCES.workspace, updatedAt: null, live: true };
  adoptHandoff(session, local, win, now);
  const current = parse(read(session, SPACE_KEY));
  if (current && isMap(current.world)) {
    const source = SOURCES[current.source] ? current.source : 'workspace';
    return { world: current.world, name: current.world.name || 'Untitled map', source, label: SOURCES[source], updatedAt: current.updatedAt || null, live: false };
  }
  const saved = parse(read(local, SAVED_KEY));
  if (isMap(saved)) return { world: saved, name: saved.name || 'Untitled map', source: 'saved', label: SOURCES.saved, updatedAt: null, live: false };
  return null;
}

/** Make `world` the space for this tab. Returns false (and keeps the old space) if it is not a map or is too large. */
export function writeSpace(world, { source = 'workspace', win = globalThis.window, session = storage('sessionStorage'), now = Date.now() } = {}) {
  if (!isMap(world) || !session) return false;
  const record = { schema: SPACE_KEY, source: SOURCES[source] ? source : 'workspace', updatedAt: new Date(now).toISOString(), world };
  const text = JSON.stringify(record);
  if (text.length > MAX_CHARS) return false;
  if (read(session, SPACE_KEY) === text) return true;
  try { session.setItem(SPACE_KEY, text); } catch { return false; }
  notify(win, record);
  return true;
}

/** Forget this tab's space. The explicitly saved map, if any, is untouched. */
export function clearSpace({ win = globalThis.window, session = storage('sessionStorage') } = {}) {
  try { session?.removeItem(SPACE_KEY); } catch { /* nothing to clear */ }
  notify(win, null);
}

function notify(win, record) {
  try { win?.dispatchEvent(new win.CustomEvent(SPACE_EVENT, { detail: record })); } catch { /* listeners also get the storage event */ }
}

/**
 * Call back with readSpace() whenever the space changes: in this page, in the Workspace around a tool frame (a
 * same-tab storage event), or the saved map in another tab. Returns a function that stops listening.
 */
export function onSpace(callback, { win = globalThis.window } = {}) {
  if (!win?.addEventListener) return () => {};
  const keys = new Set([SPACE_KEY, SAVED_KEY, null]);
  const changed = event => { if (event.type === SPACE_EVENT || keys.has(event.key)) callback(readSpace({ win })); };
  win.addEventListener('storage', changed);
  win.addEventListener(SPACE_EVENT, changed);
  return () => { win.removeEventListener('storage', changed); win.removeEventListener(SPACE_EVENT, changed); };
}

/** Before opening `href` in a new tab: leave this tab's space for that page for up to a minute. */
export function handOff(href, { win = globalThis.window, session = storage('sessionStorage'), local = storage('localStorage'), now = Date.now() } = {}) {
  const text = read(session, SPACE_KEY);
  if (!text || !local) return false;
  let path;
  try { path = new URL(href, win?.location?.href || 'https://www.brainsnn.com/').pathname; } catch { return false; }
  try { local.setItem(HANDOFF_KEY, JSON.stringify({ path, expires: now + HANDOFF_MS, text })); return true; } catch { return false; }
}

/** One line about a space: name, floor size, object count and where it came from. */
export function describeSpace(space) {
  if (!space) return null;
  const w = space.world, n = w.objects.length;
  const metres = value => (Math.round(value * 10) / 10).toString();
  return {
    name: space.name,
    size: `${metres(w.width)} × ${metres(w.depth)} m`,
    objects: `${n} ${n === 1 ? 'object' : 'objects'}`,
    example: w.provenance === 'authored',
    source: space.label,
  };
}
