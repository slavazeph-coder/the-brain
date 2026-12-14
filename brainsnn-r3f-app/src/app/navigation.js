import { Activity, Bot, Briefcase, Camera, Code2, Footprints, Gamepad2, Layers, Building2, ShieldCheck } from 'lucide-react';
// The site leads with the robot game and one page for companies (docs/robot-game.md). The workspace and its two
// commercial applications stay in the bar. Labs (research and the content engine) is out of the menus: its pages keep
// their addresses and the footer links to it as Research.
export const NAV_ITEMS = [
  { id: 'game', label: 'Play', mobileLabel: 'Play', href: '/world/game.html', icon: Gamepad2, cta: true, ctaLabel: 'Play the robot game', description: 'A free game: move things in a room and send a robot through it.' },
  { id: 'world', label: 'Workspace', mobileLabel: 'Workspace', href: '/world/', icon: Layers, description: 'Edit a 3D model of your space and check its scale before planning renovations or robot routes.' },
  { id: 'renovation', label: 'Renovation', mobileLabel: 'Renovation', href: '/world/?area=renovation', icon: Building2, description: 'Compare a building model with its scan, review what changed and prepare the project review.' },
  { id: 'robotics', label: 'Robotics', mobileLabel: 'Robotics', href: '/world/?area=robotics', icon: Bot, description: 'Plan routes, test robots in your space and price a test campaign.' },
  { id: 'companies', label: 'For companies', mobileLabel: 'Companies', href: '/companies/', icon: Briefcase, description: 'One API for checked sites: what you get, the pilot, the sandbox, security and status.' },
];
export const OVERFLOW_ITEMS = [
  { id: 'missions', label: 'Robot missions', mobileLabel: 'Missions', href: '/world/play/index.html', icon: Bot, description: 'Run delivery missions, compare layouts and export a simulation for the robot SDK.' },
  { id: 'walk', label: 'Walk (phone app)', mobileLabel: 'Walk', href: '/world/?open=walk', icon: Footprints, description: 'Map a space with your phone: GPS track, tapped features, photos and video.' },
  { id: 'developers', label: 'Developer platform', mobileLabel: 'Developers', href: '/world/?open=developer-platform', icon: Code2, description: 'Developer platform: sandbox, API explorer, client review, keys and usage.' },
  { id: 'scan', label: 'Photo and video studio', mobileLabel: 'Scan', href: '/world/?open=photo-video-studio', icon: Camera, description: 'Preview your phone video or photos and prepare for reconstruction.' },
  { id: 'api-guide', label: 'API guide', mobileLabel: 'API guide', href: '/world/api.html', icon: Code2, description: 'How to send captures, read results and use keys.' },
  { id: 'trust', label: 'Security and trust', mobileLabel: 'Trust', href: '/trust/', icon: ShieldCheck, description: 'How BrainSNN stores, protects, audits and deletes your data, and what it does not claim yet.' },
  { id: 'status', label: 'Status', mobileLabel: 'Status', href: '/status/', icon: Activity, description: 'Live status of the website, the project API, the database and file storage.' },
];
/**
 * Follow a site link. Inside the workspace's workbench, the workspace opens the tool in place (never a workspace
 * inside a workspace); everywhere else this is an ordinary navigation.
 */
export function openSiteLink(href) {
  try {
    if (document.documentElement.dataset.embedded && window.parent !== window && window.parent.brainsnnWorkspace?.open(href)) return;
  } catch { /* another origin: navigate normally */ }
  window.location.assign(href);
}
export function getNavItem(id) {
  return [...NAV_ITEMS, ...OVERFLOW_ITEMS].find(item => item.id === id) || NAV_ITEMS[0];
}
