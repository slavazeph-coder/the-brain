/**
 * The guided tour: BrainSNN's whole loop in six steps, each opening the real tool in the Workspace with its sample
 * data (docs/one-product-audit.md). Video → digital twin → plans → renovation check → robot route → save and API.
 * It adds no features of its own: every "Show me" opens an existing tool through its /world/?open=<slug> link, so
 * what a visitor tries in the tour is exactly what they use afterwards.
 *
 * Progress is a per-browser convenience (localStorage, wrapped in try/catch); the tour works without it.
 */

export const TOUR_KEY = 'brainsnn-workspace-tour-v1';

export const TOUR_STEPS = [
  { id: 'capture', slug: 'add-photos-or-a-walkthrough', title: 'Capture a space',
    say: 'On a real job you film the room with your phone or add photos. Open the capture tool to see what it takes; the next steps use a sample room, so you do not need a video now.' },
  { id: 'twin', slug: 'inspect-points-splats-or-meshes', title: 'See its digital twin',
    say: 'The capture becomes a 3D model you can orbit and measure. Open the viewer and try the practice reading room.' },
  { id: 'plans', slug: 'make-a-building-model', title: 'Get the plans',
    say: 'Walls, floor and openings become a building model with floor plans you can export (DXF, IFC) and quantities.' },
  { id: 'renovation', slug: 'compare-a-model-with-its-source', title: 'Check a renovation',
    say: 'Lay the model over what was captured and see what matches, what moved and what is missing, part by part.' },
  { id: 'robotics', slug: 'run-a-practice-route', title: 'Plan a robot route',
    say: 'Put a robot in the same space and let it find a route. Move a box and see the route change.' },
  { id: 'share', slug: 'developer-platform', title: 'Keep it and connect it',
    say: 'Save the result as a project and reach it from your own software. The developer platform has a sandbox: no key needed.' },
];

function load(storage) {
  try { const value = JSON.parse(storage?.getItem(TOUR_KEY) || 'null'); return value && Number.isInteger(value.step) ? value : null; } catch { return null; }
}
function save(storage, value) { try { storage?.setItem(TOUR_KEY, JSON.stringify(value)); } catch { /* storage may be unavailable */ } }

/** Pure state for the tour, so tests can walk it without a page. */
export function tourState(saved = null) {
  const done = new Set(Array.isArray(saved?.done) ? saved.done.filter(id => TOUR_STEPS.some(s => s.id === id)) : []);
  let step = Math.min(Math.max(Number(saved?.step) || 0, 0), TOUR_STEPS.length);
  return {
    get step() { return step; }, get done() { return [...done]; },
    get finished() { return step >= TOUR_STEPS.length; },
    current() { return TOUR_STEPS[step] || null; },
    mark(id) { if (TOUR_STEPS.some(s => s.id === id)) done.add(id); },
    next() { step = Math.min(step + 1, TOUR_STEPS.length); },
    back() { step = Math.max(step - 1, 0); },
    restart() { step = 0; done.clear(); },
    snapshot() { return { step, done: [...done] }; },
  };
}

/**
 * Mounts the tour dock. `open(href)` opens a Workspace link (window.brainsnnWorkspace.open); `actions` holds the
 * finish-screen handlers: { findTool(), startFromVideo() }.
 */
export function createTour({ open, actions = {}, doc = document, storage = globalThis.localStorage } = {}) {
  const state = tourState(load(storage));
  const el = (tag, attrs = {}, ...children) => {
    const node = doc.createElement(tag);
    for (const [key, value] of Object.entries(attrs)) {
      if (key === 'text') node.textContent = value; else if (key.startsWith('on')) node.addEventListener(key.slice(2), value); else node.setAttribute(key, value);
    }
    node.append(...children.filter(Boolean));
    return node;
  };
  const dock = el('section', { id: 'workspace-tour', class: 'workspace-tour', role: 'region', 'aria-label': 'Guided tour', hidden: '' });
  doc.body.append(dock);
  const persist = () => save(storage, state.snapshot());

  function render({ focus = false } = {}) {
    dock.replaceChildren();
    const step = state.current();
    const dots = el('ol', { class: 'tour-dots', 'aria-hidden': 'true' }, ...TOUR_STEPS.map((s, i) => el('li', {
      class: [i === state.step ? 'is-current' : '', state.done.includes(s.id) ? 'is-done' : ''].join(' ').trim() })));
    const close = el('button', { type: 'button', class: 'tour-close', 'aria-label': 'Close the tour', text: '×', onclick: () => hide() });
    if (!step) {
      dock.append(el('header', { class: 'tour-head' }, el('p', { class: 'tour-count', text: 'Tour complete' }), close),
        el('h2', { id: 'tour-title', tabindex: '-1', text: 'You have seen the whole loop.' }),
        el('p', { class: 'tour-say', text: 'Capture, twin, plans, renovation, robots and the API are one workspace. Every other tool is in the bar above, and Find a tool searches all of them.' }),
        el('div', { class: 'tour-actions' },
          el('button', { type: 'button', class: 'tour-primary', text: 'Start from a video', onclick: () => { hide(); actions.startFromVideo?.(); } }),
          el('button', { type: 'button', class: 'tour-secondary', text: 'Find a tool', onclick: () => { hide(); actions.findTool?.(); } }),
          el('button', { type: 'button', class: 'tour-link', text: 'Take it again', onclick: () => { state.restart(); persist(); render({ focus: true }); } })), dots);
    } else {
      const seen = state.done.includes(step.id);
      dock.append(el('header', { class: 'tour-head' }, el('p', { class: 'tour-count', text: `Step ${state.step + 1} of ${TOUR_STEPS.length}` }), close),
        el('h2', { id: 'tour-title', tabindex: '-1', text: step.title }),
        el('p', { class: 'tour-say', text: step.say }),
        el('div', { class: 'tour-actions' },
          el('button', { type: 'button', class: seen ? 'tour-secondary' : 'tour-primary', 'data-tour-show': step.slug, text: seen ? 'Show it again' : 'Show me',
            onclick: () => { state.mark(step.id); persist(); open(`/world/?open=${step.slug}`); render(); } }),
          el('button', { type: 'button', class: seen ? 'tour-primary' : 'tour-secondary', text: state.step === TOUR_STEPS.length - 1 ? 'Finish' : 'Next',
            onclick: () => { state.next(); persist(); render({ focus: true }); } }),
          state.step > 0 ? el('button', { type: 'button', class: 'tour-link', text: 'Back', onclick: () => { state.back(); persist(); render({ focus: true }); } }) : null), dots);
    }
    if (focus) doc.getElementById('tour-title')?.focus({ preventScroll: true });
  }
  function show({ restart = false } = {}) {
    if (restart || state.finished) state.restart();
    persist(); dock.hidden = false; doc.documentElement.dataset.tour = 'on'; render({ focus: true });
  }
  function hide() { dock.hidden = true; delete doc.documentElement.dataset.tour; }
  dock.addEventListener('keydown', event => { if (event.key === 'Escape') { event.stopPropagation(); hide(); } });
  return { show, hide, state, element: dock };
}
