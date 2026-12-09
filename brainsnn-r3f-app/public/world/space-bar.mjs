/**
 * The space bar: one thin line at the top of every tool page that lives outside the Workspace page. It names the
 * space this tab has open (space.mjs), says whether this tool can use it, and leads back to the Workspace, so the
 * product reads as one place whichever tool a person is in.
 *
 * A page includes it with one tag:
 *   <script type="module" src="/world/space-bar.mjs" data-space="uses"></script>     this tool can open the space
 *   <script type="module" src="/world/space-bar.mjs" data-space="own"></script>      this tool brings its own example or files
 * "Use it here" fires `brainsnn:use-space` on document; the tool's own code does the loading, with its own checks.
 *
 * Apps that do not work with floor maps (Agent Lab, the Creative Engine, the photo and video studio) show the same bar
 * with their name instead of the space: `mountSpaceBar({ mode: 'app', app: 'Agent Lab' })`, which the React apps call
 * through src/app/useWorkspaceBar.js, or `data-space="app" data-app="Agent Lab"` on the tag.
 *
 * Inside the Workspace's tool frame the Workspace bar already shows all of this, so the space bar stays out.
 */
import { readSpace, onSpace, describeSpace, USE_SPACE_EVENT } from './space.mjs';

function inWorkspaceFrame() {
  try { return window.parent !== window && window.parent.document.getElementById('studio-workbench-frame')?.contentWindow === window; } catch { return false; }
}


function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'text') node.textContent = value; else node.setAttribute(key, value === true ? '' : value);
  }
  node.append(...children.filter(child => child !== null && child !== undefined && child !== false));
  return node;
}

/** The bar's contents for a space (or none) and a page mode ('uses', 'own' or 'app'). Exported for tests. */
export function barParts(space, mode, app = '') {
  if (mode === 'app') return { app: String(app || '').trim() || 'BrainSNN', link: 'Back to the Workspace', use: false };
  const info = describeSpace(space);
  if (!info) {
    return { text: ['No space open yet. ', mode === 'uses' ? 'Open a map in the Workspace and this tool can use it.' : 'Start one in the Workspace.'], link: 'Open the Workspace', use: false };
  }
  const where = info.example ? 'example map' : info.source;
  const tool = mode === 'uses' ? 'This tool can use it.' : 'This tool uses its own example.';
  return { name: info.name, detail: ` · ${info.size} · ${info.objects} · ${where}. ${tool}`, link: 'Back to the Workspace', use: mode === 'uses' };
}

const unsubscribers = new WeakMap();

export function mountSpaceBar({ doc = document, mode = 'own', app = '' } = {}) {
  if (inWorkspaceFrame() || doc.querySelector('.space-bar')) return null;
  // A stylesheet file works under every page's own Content-Security-Policy (some allow only style-src 'self').
  // The bar stays hidden until its styles arrive, so it never flashes unstyled; if they never arrive, it stays out.
  const bar = el('div', { class: 'space-bar', role: 'region', 'aria-label': mode === 'app' ? 'BrainSNN' : 'Your space', 'data-mode': mode, hidden: true });
  let link = doc.getElementById('space-bar-style');
  if (!link) {
    link = el('link', { id: 'space-bar-style', rel: 'stylesheet', href: '/world/space-bar.css' });
    doc.head.append(link);
  }
  const show = () => { bar.hidden = false; };
  if (link.sheet) show(); else link.addEventListener('load', show, { once: true });
  const render = space => {
    const parts = barParts(space, mode, app);
    const text = el('span', { class: 'sb-text' });
    if (parts.app) text.append(el('span', { class: 'sb-app', text: parts.app }));
    else if (parts.name) text.append(el('span', { class: 'sb-prefix', text: 'Your space: ' }), el('span', { class: 'sb-name', text: parts.name }), el('span', { class: 'sb-detail', text: parts.detail }));
    else text.append(...parts.text);
    const use = parts.use ? el('button', { type: 'button', class: 'sb-use', text: 'Use it here' }) : null;
    use?.addEventListener('click', () => doc.dispatchEvent(new CustomEvent(USE_SPACE_EVENT, { detail: { source: 'space-bar' } })));
    bar.replaceChildren(...[
      el('a', { class: 'sb-home', href: '/world/', 'aria-label': 'BrainSNN Workspace' }, el('span', { class: 'sb-mark', 'aria-hidden': 'true', text: 'B' }), el('b', { text: 'Workspace' })),
      text, use, el('a', { href: '/world/', 'aria-label': parts.link }, el('span', { class: 'sb-long', text: parts.link.replace(/Workspace$/u, '') }), 'Workspace')].filter(Boolean));
  };
  render(readSpace());
  if (mode !== 'app') unsubscribers.set(bar, onSpace(render));
  doc.body.prepend(bar);
  return bar;
}

/** Remove a bar mounted by mountSpaceBar and stop following the space (a single-page app leaving that page). */
export function unmountSpaceBar(bar) {
  if (!bar) return;
  unsubscribers.get(bar)?.();
  unsubscribers.delete(bar);
  bar.remove();
}

const tag = typeof document !== 'undefined' ? document.querySelector('script[src$="/world/space-bar.mjs"]') : null;
if (tag) {
  const mode = ['uses', 'app'].includes(tag.dataset.space) ? tag.dataset.space : 'own';
  const start = () => mountSpaceBar({ mode, app: tag.dataset.app });
  if (document.body) start(); else document.addEventListener('DOMContentLoaded', start, { once: true });
}
