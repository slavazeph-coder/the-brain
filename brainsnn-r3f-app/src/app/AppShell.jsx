import React, { useEffect, useLayoutEffect, useState } from 'react';
import { track } from '../lib/analytics.js';
import { LobbyHome } from './LobbyHome.jsx';
import { WorldScan } from './WorldScan.jsx';
import { BehaviourHome } from './BehaviourHome.jsx';
import { LabIndex } from './LabIndex.jsx';
import { PublicNav, PublicFooter } from './PublicNav.jsx';
import { CommandPalette } from './CommandPalette.jsx';
import { getNavItem, NAV_ITEMS, OVERFLOW_ITEMS, openSiteLink } from './navigation.js';
import { routeSiteLinksIntoWorkspace } from './workspaceLinks.js';
import { legacyRedirect } from './legacyRoutes.js';
import { resolveRouteMeta } from '../lib/routeMeta.js';

const CoherenceLanding = React.lazy(() => import('./CoherenceLanding.jsx').then(m => ({ default: m.CoherenceLanding })));
const ReviewWorkbench = React.lazy(() => import('./ReviewWorkbench.jsx').then(m => ({ default: m.ReviewWorkbench })));
const ArenaTasks = React.lazy(() => import('./ArenaTasks.jsx').then(m => ({ default: m.ArenaTasks })));
const LandingPage = React.lazy(() => import('./LandingPage.jsx').then(m => ({ default: m.LandingPage })));
const SurvivalWorldPage = React.lazy(() => import('./SurvivalWorldPage.jsx').then(m => ({ default: m.SurvivalWorldPage })));
const HoldoutEvidencePage = React.lazy(() => import('../features/research/HoldoutEvidencePage.jsx').then(m => ({ default: m.HoldoutEvidencePage })));
const PowderLabPage = React.lazy(() => import('../features/powder/PowderLabPage.tsx').then(m => ({ default: m.PowderLabPage })));
const FoolTheDetector = React.lazy(() => import('../features/toys/fool/FoolTheDetector.jsx').then(m => ({ default: m.FoolTheDetector })));
const DraftDuel = React.lazy(() => import('../features/toys/duel/DraftDuel.jsx').then(m => ({ default: m.DraftDuel })));
const AnalyzerApp = React.lazy(() => import('./AnalyzerApp.jsx').then(m => ({ default: m.AnalyzerApp })));
const AgentLabHome = React.lazy(() => import('../features/agent-lab/AgentLabHome.jsx').then(m => ({ default: m.AgentLabHome })));
const DefendTheBrainToy = React.lazy(() => import('../features/toys/defend/DefendTheBrainToy.jsx').then(m => ({ default: m.DefendTheBrainToy })));

// Unknown address: say so plainly, offer the main doors, and keep the page out of search results.
function NotFound() {
  useEffect(() => {
    const robots = document.createElement('meta');
    robots.name = 'robots'; robots.content = 'noindex';
    document.head.appendChild(robots);
    document.title = 'Page not found | BrainSNN';
    return () => robots.remove();
  }, []);
  const doors = [...NAV_ITEMS, ...OVERFLOW_ITEMS].filter((item) => ['game', 'world', 'renovation', 'robotics', 'companies'].includes(item.id));
  return <div className="bh-site"><PublicNav /><main className="lab-index not-found">
    <p className="bh-kicker">404 · Not found</p>
    <h1>This page is not here.</h1>
    <p>The link may be old, or the page moved. Pick up from one of these.</p>
    <div className="lab-cards">{doors.map((item) => <a key={item.id} className="lab-card" href={item.href}><h2>{item.label}</h2><p>{item.description}</p><span>Open →</span></a>)}</div>
    <p className="not-found-home"><a href="/">Back to the BrainSNN homepage</a></p>
  </main><PublicFooter /></div>;
}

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

function currentRoute() {
  const redirect = legacyRedirect(window.location.pathname, window.location.search);
  if (redirect) {
    if (redirect.startsWith('/arena/') && !redirect.startsWith('/arena/tasks')) {
      window.location.replace(redirect + window.location.hash);
      return 'redirect';
    }
    window.history.replaceState({}, '', redirect + window.location.hash);
  }
  return resolveRoute(window.location.pathname);
}

let visitTracked = false;
export function AppShell() {
  const [route, setRoute] = useState(currentRoute);
  const [commandOpen, setCommandOpen] = useState(false);
  const [initialInput, setInitialInput] = useState('');
  useEffect(() => {
    if (!visitTracked) { visitTracked = true; track('visit', { route }); }
    function sync() { setRoute(currentRoute()); }
    function shortcut(event) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') { event.preventDefault(); setCommandOpen(true); }
    }
    window.addEventListener('popstate', sync);
    window.addEventListener('keydown', shortcut);
    // A click on a link to another BrainSNN tool opens it in the Workspace (the href stays for new tabs and crawlers).
    const unrouteLinks = routeSiteLinksIntoWorkspace();
    return () => { window.removeEventListener('popstate', sync); window.removeEventListener('keydown', shortcut); unrouteLinks(); };
  }, []);
  // Establish a fallback before page effects run. A resolved lazy page mounts
  // in the same commit as the shell, so a parent passive effect would otherwise
  // overwrite its more specific tab/task title on history navigation.
  useLayoutEffect(() => {
    document.title = resolveRouteMeta(window.location.pathname, window.location.search).title;
  }, [route]);
  function openReview(input = '') {
    setInitialInput(typeof input === 'string' ? input : '');
    window.history.pushState({}, '', '/office?tab=passage'); setRoute('review');
    window.scrollTo(0, 0);
  }
  function navigate(id) { openSiteLink(getNavItem(id).href); }
  // The Creative Engine and Agent Lab bring their own chrome, palette and shortcuts.
  if (route === 'app') return <React.Suspense fallback={<div className="brain-app" role="status">Loading the Creative Engine…</div>}><AnalyzerApp /></React.Suspense>;
  if (route === 'agent-lab') return <React.Suspense fallback={<div className="bh-site" role="status">Loading Agent Lab…</div>}><AgentLabHome /></React.Suspense>;
  let content;
  // App.tsx serves the three-door homepage at `/` and World Builder at `/world`; the shell's home is the classic robot-testing lobby (`/?classic=1`).
  if (route === 'home') content = <LobbyHome />;
  else if (route === 'scan') content = <WorldScan />;
  else if (route === 'coherence') content = <CoherenceLanding onNavigate={navigate} onStart={openReview} />;
  else if (route === 'review') content = <div className="bh-site"><a className="bh-skip" href="#review-main">Skip to content</a><PublicNav active="review" /><ReviewWorkbench initialInput={initialInput} /><PublicFooter /></div>;
  else if (route === 'tasks') content = <ArenaTasks />;
  else if (route === 'lab') content = <LabIndex />;
  else if (route === 'powder') content = <div className="bh-site"><PublicNav active="lab" /><main className="bh-main-flush"><PowderLabPage /></main><PublicFooter /></div>;
  else if (route === 'survival') content = <div className="bh-site"><PublicNav active="lab" /><SurvivalWorldPage /><PublicFooter /></div>;
  else if (route === 'arcade') content = <LandingPage onStart={openReview} />;
  else if (route === 'play') content = <BehaviourHome />;
  else if (route === 'evidence') content = <div className="bh-site"><PublicNav active="evidence" /><main className="bh-main-flush"><HoldoutEvidencePage onHome={() => window.location.assign('/')} onStart={openReview} /></main><PublicFooter /></div>;
  else if (route === 'toy-fool') content = <FoolTheDetector />;
  else if (route === 'toy-duel') content = <DraftDuel />;
  else if (route === 'toy-defend') content = <DefendTheBrainToy />;
  else if (route === 'redirect') content = <div className="bh-site"><PublicNav /><main className="lab-index"><h1>Opening Arena…</h1><a href="/">Return to BrainSNN</a></main></div>;
  else content = <NotFound />;
  return <><React.Suspense fallback={<div className="bh-site"><PublicNav /><main className="lab-index" role="status">Loading…</main></div>}>{content}</React.Suspense><CommandPalette open={commandOpen} onClose={() => setCommandOpen(false)} onNavigate={navigate} /></>;
}
