/**
 * The workspace as a doorway. A deep link (/world/?open=<tool>) starts loading its tool at once, in parallel with
 * the 3D world, instead of waiting for the whole workspace to boot: this module runs before app.mjs and imports
 * only the small catalogue. app.mjs adopts the frame when it is ready (studio.mjs: frame.dataset.doorway), so the
 * tool never loads twice. Site links lead here, so this keeps every tool close to its standalone speed.
 *
 * It also boots the 3D workspace (app.mjs). A same-origin tool shares the page's main thread, so when a tool is
 * loading the workspace waits for it (at most 2.5 s) and then boots in the background; otherwise it boots at once.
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

function bootWorkspace() {
  // A module script element behaves like the static tag it replaces: an error inside app.mjs is reported, and a load
  // cut short because the visitor left the page is not (WebKit rejects an interrupted import() as a page error).
  const script = document.createElement('script');
  script.type = 'module';
  script.src = new URL('./app.mjs', import.meta.url).href;
  document.body.append(script);
}
if (frame?.dataset.doorway) {
  let booted = false;
  const boot = () => { if (!booted) { booted = true; bootWorkspace(); } };
  frame.addEventListener('load', () => setTimeout(boot, 50), { once: true });
  setTimeout(boot, 2500);
} else {
  bootWorkspace();
}
