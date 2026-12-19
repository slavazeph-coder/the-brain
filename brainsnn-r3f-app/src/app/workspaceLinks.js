/**
 * Site links lead into the BrainSNN Workspace (docs/playground.md). Pages keep their real hrefs, so a new tab, a
 * bookmark, a shared link or a crawler still gets the standalone URL. An ordinary click on a link to another BrainSNN
 * tool opens that tool in the Workspace instead, where the doorway loads it before the 3D world.
 *
 * Each entry maps a tool's standalone URL to its Workspace slug. tests/world/site-links.test.mjs holds this table to
 * the catalogue (public/world/playground-catalog.mjs), so a renamed or moved tool fails the test instead of leaving
 * a link that opens an empty Workspace.
 */
export const WORKSPACE_TOOL_LINKS = Object.freeze({
  '/walk/': 'walk',
  '/scan': 'photo-video-studio',
  '/platform/': 'developer-platform',
  '/platform/#/explorer': 'api-explorer',
  '/platform/#/projects': 'client-review',
  '/agent-lab': 'agent-lab',
  '/app': 'creative-engine',
  '/app/compare': 'compare-drafts',
  '/office': 'review-office',
  '/evidence': 'held-out-evidence',
  '/lab': 'lab',
  '/play': 'poke-the-brain',
  '/arcade': 'experiment-arcade',
  '/lab/powder': 'powder-lab',
  '/lab/meshlets/': 'rendering-lab',
  '/coherence': 'video-research',
  '/toys/fool-the-detector': 'fool-the-detector',
  '/toys/draft-duel': 'draft-duel',
  '/toys/defend-the-brain': 'defend-the-brain',
  '/arena/': 'move-blocks-with-a-robot-arm',
  '/arena/index.html': 'move-blocks-with-a-robot-arm',
  '/arena/#campaigns': 'robot-test-pricing',
  '/arena/index.html#campaigns': 'robot-test-pricing',
  '/arena/deformable/': 'rope-strike',
  '/arena/gym-pilot.html': 'gym-floor',
  '/arena/evaluation-setup.html': 'evaluation-worker',
  '/arena/site-scan-worker.html': 'scan-worker',
  '/world/api.html': 'read-the-processing-api-guide',
  '/world/engine.html': 'spatial-engine',
  '/world/operations-crew.html': 'operations-crew',
  '/world/site-rehearsal.html': 'site-rehearsal',
  '/world/api.html#site-pilot': 'site-pilot',
});

const sectionOf = pathname => String(pathname).split('/')[1] || '';

/**
 * The Workspace address for a link, or null to follow it as it is. Links with a query, an unknown fragment, another
 * origin, or within the tool the visitor is already in (the Creative Engine's own views, say) are left alone.
 */
export function workspaceHrefFor(url, here) {
  if (!url || !here || url.origin !== here.origin || url.search) return null;
  const slug = WORKSPACE_TOOL_LINKS[url.pathname + url.hash] || (url.hash ? null : WORKSPACE_TOOL_LINKS[url.pathname]);
  if (!slug || sectionOf(url.pathname) === sectionOf(here.pathname)) return null;
  return `/world/?open=${slug}`;
}

/**
 * Route ordinary clicks on tool links into the Workspace. Inside the Workspace's workbench (html[data-embedded])
 * the workbench already keeps tool links in place, so this stands aside. Returns the uninstall function.
 */
export function routeSiteLinksIntoWorkspace(doc = document, win = window) {
  function onClick(event) {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    if (doc.documentElement.dataset.embedded) return;
    const link = event.target?.closest?.('a[href]');
    if (!link || (link.target && link.target !== '_self') || link.hasAttribute('download')) return;
    let url;
    try { url = new URL(link.getAttribute('href'), win.location.href); } catch { return; }
    const href = workspaceHrefFor(url, win.location);
    if (!href) return;
    event.preventDefault();
    win.location.assign(href);
  }
  doc.addEventListener('click', onClick);
  return () => doc.removeEventListener('click', onClick);
}
