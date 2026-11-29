/**
 * The workspace as a doorway. A deep link (/world/?open=<tool>) starts loading its tool at once, in parallel with
 * the 3D world, instead of waiting for the whole workspace to boot: this module runs before app.mjs and imports
 * only the small catalogue. app.mjs adopts the frame when it is ready (studio.mjs: frame.dataset.doorway), so the
 * tool never loads twice. Site links lead here, so this keeps every tool close to its standalone speed.
 *
 * A same-origin tool shares the page's main thread, so while it loads, the 3D workspace (app.mjs, the next module
 * script) waits for it, at most 2.5 s, through window.brainsnnDoorway. Without a deep link nothing waits: app.mjs boots
 * before DOMContentLoaded, exactly as a plain module script.
 */
import { chapters } from './showcase-features.mjs';
import { findToolBySlug, workspaceChapters } from './playground-catalog.mjs';

const query = new URLSearchParams(location.search);
const wanted = findToolBySlug(workspaceChapters(chapters), query.get('open'));
const target = wanted?.feature.target;
const root = document.getElementById('studio-workbench');
const frame = document.getElementById('studio-workbench-frame');

// Only same-origin pages load early; in-world activities (tab:, layer:) wait for the world as before.
if (target && target.startsWith('/') && !target.startsWith('//') && root && frame) {
  const next = new URL(target, location.href);
  if (next.pathname !== '/scan' && query.get('nosw') === '1') next.searchParams.set('nosw', '1');
  const src = next.pathname + next.search + next.hash;
  frame.dataset.doorway = src;
  frame.src = src;
  root.hidden = false;
  root.dataset.state = 'loading';
  document.getElementById('studio-workbench-chapter').textContent = wanted.chapter.label;
  document.getElementById('studio-workbench-title').textContent = wanted.feature.label;
  document.getElementById('studio-workbench-detail').textContent = wanted.feature.detail;
  document.documentElement.dataset.workbench = 'open';
  root.scrollIntoView({ block: 'start', behavior: 'instant' });
}

// app.mjs, the next module script, waits for this before booting, so the tool gets the main thread first.
if (frame?.dataset.doorway) {
  window.brainsnnDoorway = new Promise(resolve => {
    frame.addEventListener('load', () => setTimeout(resolve, 50), { once: true });
    setTimeout(resolve, 2500);
  });
}
