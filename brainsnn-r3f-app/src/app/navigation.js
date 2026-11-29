import { Bot, Brain, BrainCircuit, Camera, Code2, FileSearch, FlaskConical, Footprints, Microscope, Layers, Building2 } from 'lucide-react';
// The site leads with the workspace, its two commercial applications and the developer layer
// (docs/product-structure.md). Walk is the call to action. Labs and the content engine stay one click away under More.
export const NAV_ITEMS = [
  { id: 'walk', label: 'Walk', mobileLabel: 'Walk', href: '/world/?open=walk', icon: Footprints, cta: true, ctaLabel: 'Walk a space', description: 'Map a space with your phone: GPS track, tapped features, photos and video.' },
  { id: 'world', label: 'Workspace', mobileLabel: 'Workspace', href: '/world/', icon: Layers, description: 'One verified 3D model of your space, with every BrainSNN tool beside it.' },
  { id: 'renovation', label: 'Renovation', mobileLabel: 'Renovation', href: '/world/?area=renovation', icon: Building2, description: 'Compare a building model with its scan, review what changed and prepare the project review.' },
  { id: 'robotics', label: 'Robotics', mobileLabel: 'Robotics', href: '/world/?area=robotics', icon: Bot, description: 'Plan routes, test robots in your space and price a test campaign.' },
  { id: 'developers', label: 'Developers', mobileLabel: 'Developers', href: '/world/?open=developer-platform', icon: Code2, description: 'Developer platform: sandbox, API explorer, client review, keys and usage.' },
];
export const OVERFLOW_ITEMS = [
  { id: 'lab', label: 'Labs', mobileLabel: 'Labs', href: '/world/?area=labs', icon: FlaskConical, description: 'Research and experiments, separate from the renovation and robotics products.' },
  { id: 'creative-engine', label: 'Creative Engine', mobileLabel: 'Engine', href: '/world/?open=creative-engine', icon: Brain, description: 'Labs: scan, improve and compare drafts for attention, trust and pressure signals.' },
  { id: 'agent-lab', label: 'Agent Lab', href: '/world/?open=agent-lab', icon: BrainCircuit, description: 'How BrainSNN analyzes, improves and tests agent work, with recorded evidence.' },
  { id: 'arena', label: 'Robot Arena', mobileLabel: 'Arena', href: '/world/?open=move-blocks-with-a-robot-arm', icon: Bot, description: 'Explore robot challenges and site planning previews.' },
  { id: 'scan', label: 'Capture studio', mobileLabel: 'Scan', href: '/world/?open=photo-video-studio', icon: Camera, description: 'Preview your phone video or photos and prepare for reconstruction.' },
  { id: 'test-packs', label: 'Robot test pricing', href: '/world/?open=robot-test-pricing', icon: Layers, description: 'Inspect robot test-pack pricing assumptions.' },
  { id: 'review', label: 'Review', mobileLabel: 'Review', href: '/world/?open=review-office', icon: FileSearch, description: 'Review passages, drafts, claims and timestamped cues.' },
  { id: 'evidence', label: 'Evidence', mobileLabel: 'Evidence', href: '/world/?open=held-out-evidence', icon: Microscope, description: 'Inspect the text detector evaluation and its limits.' },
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
