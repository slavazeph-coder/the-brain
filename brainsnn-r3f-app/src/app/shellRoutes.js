// Which React shell view serves a path. A plain module, not part of AppShell.jsx,
// so the server can ask the same question before it answers: a path this
// returns 'missing' for is a page the app would show as "not found", and the
// server now says so with a 404 instead of a 200 (src/lib/pageStatus.js).
export function resolveRoute(pathname) {
  const path = pathname.replace(/\/+$/, '') || '/';
  if (path.startsWith('/toys/fool-the-detector')) return 'toy-fool';
  if (path.startsWith('/toys/draft-duel')) return 'toy-duel';
  if (path.startsWith('/toys/defend-the-brain')) return 'toy-defend';
  if (path === '/office' || path.startsWith('/office/')) return 'review';
  if (path === '/arena/tasks' || path.startsWith('/arena/tasks/')) return 'tasks';
  if (path === '/lab/powder') return 'powder';
  if (path === '/lab/survival') return 'survival';
  if (path === '/lab') return 'lab';
  if (path === '/arcade') return 'arcade';
  if (path === '/evidence') return 'evidence';
  if (path === '/play') return 'play';
  if (path === '/coherence') return 'coherence';
  if (path === '/scan') return 'scan';
  if (path === '/app' || path.startsWith('/app/')) return 'app';
  if (path === '/agent-lab') return 'agent-lab';
  if (path === '/') return 'home';
  return 'missing';
}
