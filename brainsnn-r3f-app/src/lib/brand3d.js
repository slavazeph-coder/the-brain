/**
 * One look for every BrainSNN 3D view (docs/brand-layer.md, "3D views").
 *
 * The colours come from the brand tokens in public/brand/brand.css: the dark ground and lines, the cyan accent and
 * the violet. Every renderer uses the same exposure, light rig, pixel-ratio cap and pause-when-hidden rule, so a
 * building, a robot cell and a brain look like one product.
 *
 * Pure and dependency-free: functions that build objects take the 3D library as an argument (`T`). It is shared by
 *   - the React scenes (src/features/...),
 *   - the bundled renderers in src/world, src/arena and src/lab,
 *   - the raw-WebGL viewers in public, through public/brand/brand-3d.mjs.
 * That file is a byte-identical copy; tests/world/brand-3d.test.mjs fails if the two drift.
 */

// `ground` is a building slab under the shared rig; `floor` is the infinite floor of a robot cell under a hotter rig.
export const BRAND_3D = Object.freeze({
  dark: Object.freeze({ background: '#0b1119', fog: '#0b1119', ground: '#243245', floor: '#0f1925', grid: '#1b2633', gridMajor: '#2b3b4f', edge: '#cfe9ff' }),
  daylight: Object.freeze({ background: '#dce7eb', fog: '#dce7eb', ground: '#c7d4da', floor: '#b9c8cf', grid: '#b2c2ca', gridMajor: '#94a8b2', edge: '#1d2a36' }),
  accent: '#68eaff',
  violet: '#947cff',
  ok: '#5fd3a3',
  warn: '#f2c14e',
  danger: '#ff8a80',
  selected: '#1fb6c4',
  // Categorical colours for parts, regions and layers: the accent family, readable on the dark ground.
  parts: Object.freeze(['#5aa9c7', '#8f82d9', '#4fb6a0', '#c9a96e', '#6f8fd6', '#b58fc2']),
  exposure: 1.1,
  lights: Object.freeze({
    sky: '#dbe8ff', groundLight: '#1a2330', hemisphere: 0.85,
    key: '#fff3e2', keyIntensity: 1.9, keyDirection: Object.freeze([0.45, 0.85, 0.6]),
    rim: '#68eaff', rimIntensity: 0.55, rimDirection: Object.freeze([-0.6, 0.35, -0.7]),
  }),
  environmentIntensity: 0.35,
  pixelRatioCap: 2,
  coarsePixelRatioCap: 1.5,
});

const scheme = variant => (variant === 'daylight' ? BRAND_3D.daylight : BRAND_3D.dark);

/** A #rrggbb token as [r, g, b] in 0-1, for gl.clearColor and shader uniforms. */
export function rgb01(hex) {
  const value = Number.parseInt(String(hex).replace('#', ''), 16);
  return [((value >> 16) & 255) / 255, ((value >> 8) & 255) / 255, (value & 255) / 255];
}

/** A #rrggbb token as a number, for APIs that take 0xrrggbb. */
export const hexNumber = hex => Number.parseInt(String(hex).replace('#', ''), 16);

function coarsePointer(win) {
  try { return Boolean(win?.matchMedia?.('(pointer: coarse)').matches); } catch { return false; }
}

/** Device pixel ratio, capped: 2 on desktop, 1.5 on touch devices, where fill rate is the bottleneck. */
export function pixelRatio(win = globalThis) {
  const dpr = Number(win?.devicePixelRatio) || 1;
  return Math.min(dpr, coarsePointer(win) ? BRAND_3D.coarsePixelRatioCap : BRAND_3D.pixelRatioCap);
}

export function prefersReducedMotion(win = globalThis) {
  try { return Boolean(win?.matchMedia?.('(prefers-reduced-motion: reduce)').matches); } catch { return false; }
}

/**
 * Colour management, tone mapping, exposure, pixel ratio and (unless the canvas is transparent) the clear colour.
 * `alpha: true` keeps a transparent canvas for scenes that sit on a page background.
 */
export function styleRenderer(renderer, T, { variant = 'dark', alpha = false } = {}) {
  if ('outputColorSpace' in renderer && T.SRGBColorSpace) renderer.outputColorSpace = T.SRGBColorSpace;
  renderer.toneMapping = T.ACESFilmicToneMapping;
  renderer.toneMappingExposure = BRAND_3D.exposure;
  renderer.setPixelRatio(pixelRatio());
  if (!alpha) renderer.setClearColor(new T.Color(scheme(variant).background), 1);
  return renderer;
}

/** Background and distance fog in the scheme's colour. `span` is the scene's size in its own units. */
export function styleScene(scene, T, { variant = 'dark', span = 10, fog = true } = {}) {
  const colours = scheme(variant);
  scene.background = new T.Color(colours.background);
  if (fog) scene.fog = new T.Fog(colours.fog, span * 2.5, span * 9);
  return scene;
}

/**
 * The shared light rig: sky/ground fill, a warm key light and a cyan rim. Directions are fixed; `span` sets the
 * distance so shadows (when `shadows` is true) cover the scene.
 */
export function addLightRig(scene, T, { span = 10, shadows = false, variant = 'dark' } = {}) {
  const l = BRAND_3D.lights;
  const hemisphere = new T.HemisphereLight(l.sky, variant === 'daylight' ? '#8c9aa3' : l.groundLight, l.hemisphere);
  const key = new T.DirectionalLight(l.key, l.keyIntensity);
  key.position.set(...l.keyDirection.map(v => v * span * 2));
  const rim = new T.DirectionalLight(l.rim, variant === 'daylight' ? l.rimIntensity * 0.4 : l.rimIntensity);
  rim.position.set(...l.rimDirection.map(v => v * span * 2));
  if (shadows) {
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    const c = key.shadow.camera;
    c.left = -span; c.right = span; c.top = span; c.bottom = -span; c.near = span * 0.05; c.far = span * 6;
    key.shadow.bias = -0.0004;
    key.shadow.normalBias = span * 0.002;
  }
  scene.add(hemisphere, key, rim);
  return { hemisphere, key, rim };
}

/**
 * Soft studio reflections from three's built-in RoomEnvironment (no download). Pass the RoomEnvironment class; the
 * caller imports it. Returns a dispose function.
 */
export function addStudioEnvironment(renderer, scene, T, RoomEnvironment) {
  const generator = new T.PMREMGenerator(renderer);
  const room = new RoomEnvironment();
  const target = generator.fromScene(room, 0.04);
  scene.environment = target.texture;
  if ('environmentIntensity' in scene) scene.environmentIntensity = BRAND_3D.environmentIntensity;
  room.dispose?.();
  generator.dispose();
  return () => target.dispose();
}

/** A ground grid in the scheme's colours. */
export function brandGrid(T, { size = 20, divisions = 20, variant = 'dark' } = {}) {
  const colours = scheme(variant);
  return new T.GridHelper(size, divisions, colours.gridMajor, colours.grid);
}

/**
 * Calls onChange(visible) when the element scrolls in or out of view or the tab is hidden or shown, so renderers
 * stop drawing when nobody can see them. Returns a cleanup function.
 */
export function whenVisible(element, onChange, win = globalThis) {
  const doc = win?.document;
  let onScreen = true;
  let last = null;
  const emit = () => {
    const visible = onScreen && !doc?.hidden;
    if (visible !== last) { last = visible; onChange(visible); }
  };
  let observer = null;
  if (element && typeof win?.IntersectionObserver === 'function') {
    observer = new win.IntersectionObserver(entries => { onScreen = entries.some(entry => entry.isIntersecting); emit(); }, { threshold: 0.01 });
    observer.observe(element);
  }
  doc?.addEventListener?.('visibilitychange', emit);
  emit();
  return () => { observer?.disconnect(); doc?.removeEventListener?.('visibilitychange', emit); };
}
