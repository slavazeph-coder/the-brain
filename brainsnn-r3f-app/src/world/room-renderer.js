/**
 * The Workspace room in real 3D (three.js, WebGL): the same planning map the flat view draws, shown as a lit room with
 * low "dollhouse" walls, furniture that looks like what its name says (shelves, cabinets, tables), a 3D robot that
 * drives its route, and the goal and camera marks. It has the same interface as public/world/renderer.mjs, so the
 * Workspace swaps it in where WebGL is available and keeps the flat view everywhere else.
 *
 * It draws only what the map says; nothing here is a reconstruction or a physics result. Bundled to
 * public/world/room-renderer.js (scripts/build-room-renderer.mjs) as window.BrainSNNRoomRenderer.
 */
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { BRAND_3D, styleRenderer, styleScene, addLightRig, whenVisible } from '../lib/brand3d.js';

const WALL_HEIGHT = 1.1;

export function supported() {
  try { const c = document.createElement('canvas'); return !!(c.getContext('webgl2') || c.getContext('webgl')); } catch { return false; }
}

function hashIndex(text, n) { let h = 0; for (const ch of String(text)) h = (h * 31 + ch.charCodeAt(0)) >>> 0; return h % n; }

function labelSprite(text, { active = false, accent = '#68eaff' } = {}) {
  const canvas = document.createElement('canvas'), ctx = canvas.getContext('2d'), scale = 2;
  ctx.font = `600 ${13 * scale}px system-ui, sans-serif`;
  const w = Math.ceil(ctx.measureText(text).width) + 18 * scale, h = 26 * scale;
  canvas.width = w; canvas.height = h;
  ctx.font = `600 ${13 * scale}px system-ui, sans-serif`;
  ctx.fillStyle = 'rgba(6,10,16,.88)'; ctx.strokeStyle = active ? accent : 'rgba(196,161,255,.6)'; ctx.lineWidth = active ? 3 : 2;
  ctx.beginPath(); ctx.roundRect ? ctx.roundRect(2, 2, w - 4, h - 4, 8 * scale) : ctx.rect(2, 2, w - 4, h - 4); ctx.fill(); ctx.stroke();
  ctx.fillStyle = '#f4f7fb'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(text, w / 2, h / 2 + 1);
  const texture = new THREE.CanvasTexture(canvas); texture.colorSpace = THREE.SRGBColorSpace;
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: texture, depthTest: false, transparent: true }));
  sprite.renderOrder = 10; sprite.userData.aspect = w / h; sprite.userData.pixels = h / scale;
  return sprite;
}

/** Which shape an object is drawn as, from its name (RoomPlan and BrainSNN map names) and height. */
export function shapeFor(name, h) {
  const n = String(name || '').toLowerCase();
  if (/fridge|refrigerat|freezer/.test(n)) return 'fridge';
  if (/stove|oven|cooker|range|dishwasher|washer|dryer|laundry/.test(n)) return 'appliance';
  if (/sofa|couch|settee/.test(n) && h > 0.3) return 'sofa';
  if (/chair|stool|seat/.test(n) && h > 0.3) return 'chair';
  if (/\bbed\b|mattress/.test(n) && h > 0.2) return 'bed';
  if (/bath|tub|sink|basin|toilet|shower/.test(n)) return 'basin';
  if (/\btv\b|television|screen|monitor|display/.test(n)) return 'screen';
  if (/\bwalls?\b|partition/.test(n)) return 'wall';
  if (/stair|steps/.test(n) && h > 0.3) return 'stairs';
  if (/shel|rack|storage|stock|bookcase|book case/.test(n) && h > 0.6) return 'shelf';
  if (/counter|island|kitchen/.test(n) && h > 0.5) return 'counter';
  if (/table|desk|bench|workbench/.test(n) && h > 0.3) return 'table';
  if (/equip|cabinet|machine|bank|unit|panel|server|locker|wardrobe|closet|cupboard|dresser/.test(n) && h > 0.5) return 'cabinet';
  if (h <= 0.2) return 'mat';
  return 'block';
}

const GLOW = ['#68eaff', '#7dffb0', '#68eaff', '#f4c76a'];

/**
 * Furniture that reads as what its name says. Each piece is built along its long side with its front facing into the
 * room, and every part stays inside the object's footprint and height, so what you see is what the robot plans around.
 */
export function buildFurniture(o, colour, room) {
  const outer = new THREE.Group(), g = new THREE.Group(), h = Math.max(o.h, 0.05), kind = shapeFor(o.name, h);
  const along = o.w >= o.d, L = along ? o.w : o.d, Dp = along ? o.d : o.w, cx = o.x + o.w / 2, cz = o.z + o.d / 2;
  // Turn the front (+z in the local frame) toward the middle of the room.
  g.rotation.y = along ? (cz <= room.D / 2 ? 0 : Math.PI) : (cx <= room.W / 2 ? Math.PI / 2 : -Math.PI / 2);
  outer.add(g); outer.position.set(cx, 0, cz);
  const base = new THREE.Color(colour), materials = [];
  const material = (color, opts = {}) => { const m = new THREE.MeshStandardMaterial({ color, roughness: 0.72, metalness: 0.05, ...opts }); materials.push(m); return m; };
  const mat = material(base), dark = material(base.clone().multiplyScalar(0.5), { roughness: 0.85 });
  const light = material(base.clone().lerp(new THREE.Color('#ffffff'), 0.45), { roughness: 0.6 });
  const soft = material('#e9eef5', { roughness: 0.9 }), metal = material('#c8d2dc', { roughness: 0.3, metalness: 0.6 });
  const add = (geo, m, x, y, z, shadow = true) => { const mesh = new THREE.Mesh(geo, m); mesh.position.set(x, y, z); mesh.castShadow = shadow; mesh.receiveShadow = true; g.add(mesh); return mesh; };
  const box = (sx, sy, sz, m, x, y, z, round = 0) => add(round > 0
    ? new RoundedBoxGeometry(Math.max(sx, 0.002), Math.max(sy, 0.002), Math.max(sz, 0.002), 2, Math.min(round, sx / 2.01, sy / 2.01, sz / 2.01))
    : new THREE.BoxGeometry(Math.max(sx, 0.002), Math.max(sy, 0.002), Math.max(sz, 0.002)), m, x, y, z);
  const glow = (color) => { const m = material(color, { emissive: color, emissiveIntensity: 1.4 }); m.userData.glow = true; return m; };
  const fz = Dp / 2, x0 = -L / 2, seed = hashIndex(o.id || o.name, 997);
  switch (kind) {
    case 'shelf': {
      const post = Math.min(0.06, L / 8, Dp / 8), levels = Math.max(2, Math.min(5, Math.round(h / 0.45)));
      for (const [px, pz] of [[x0 + post / 2, -fz + post / 2], [-x0 - post / 2, -fz + post / 2], [x0 + post / 2, fz - post / 2], [-x0 - post / 2, fz - post / 2]]) box(post, h, post, dark, px, h / 2, pz);
      const card = material('#b38b5d', { roughness: 0.9 }), pale = material('#d9c3a0', { roughness: 0.9 });
      for (let i = 0; i <= levels; i++) {
        const y = Math.min(h - 0.02, 0.06 + i * (h - 0.08) / levels); box(L, 0.035, Dp, mat, 0, y, 0);
        const gap = i < levels ? (h - 0.08) / levels - 0.06 : 0;
        if (gap < 0.12) continue;
        // Boxes on the shelf: a fixed pattern per object, so the same map always looks the same.
        let x = x0 + post + 0.04, k = 0;
        while (x < -x0 - post - 0.2) {
          const r = ((seed * 31 + i * 17 + k * 7) % 10) / 10, bw = Math.min(0.2 + r * 0.35, -x0 - post - x - 0.04), bh = gap * (0.55 + r * 0.35);
          if (bw < 0.12) break;
          if ((seed + i + k) % 4 !== 0) box(bw, bh, Dp * (0.55 + r * 0.3), (k % 3 ? card : pale), x + bw / 2, y + 0.0175 + bh / 2, 0, 0.012);
          x += bw + 0.05; k += 1;
        }
      }
      break;
    }
    case 'table': {
      const top = Math.min(0.06, h * 0.15), leg = Math.min(0.07, L / 6, Dp / 6);
      box(L, top, Dp, mat, 0, h - top / 2, 0, 0.02);
      for (const [px, pz] of [[x0 + leg, -fz + leg], [-x0 - leg, -fz + leg], [x0 + leg, fz - leg], [-x0 - leg, fz - leg]]) box(leg, h - top, leg, dark, px, (h - top) / 2, pz);
      break;
    }
    case 'counter': {
      const top = Math.min(0.05, h * 0.1), kick = 0.08;
      box(L - 0.06, h - top - kick, Dp - 0.06, mat, 0, kick + (h - top - kick) / 2, 0, 0.01);
      box(L - 0.12, kick, Dp - 0.12, dark, 0, kick / 2, 0);
      box(L, top, Dp, light, 0, h - top / 2, 0, 0.01);
      const doors = Math.max(1, Math.round(L / 0.6));
      for (let i = 0; i < doors; i++) box(L / doors - 0.05, 0.015, 0.012, metal, x0 + (i + 0.5) * L / doors, h - top - 0.1, fz - 0.03 + 0.006);
      break;
    }
    case 'sofa': {
      const seatH = h * 0.45, arm = Math.min(0.2, L / 8), back = Math.min(0.25, Dp * 0.3);
      box(L, seatH * 0.6, Dp, dark, 0, seatH * 0.3, 0, 0.03);
      box(L, h, back, mat, 0, h / 2, -fz + back / 2, 0.05);
      for (const s of [-1, 1]) box(arm, h * 0.7, Dp, mat, s * (L / 2 - arm / 2), h * 0.35, 0, 0.05);
      const seats = Math.max(1, Math.min(4, Math.round((L - 2 * arm) / 0.7))), cw = (L - 2 * arm) / seats;
      for (let i = 0; i < seats; i++) box(cw - 0.03, seatH * 0.4, Dp - back - 0.02, light, x0 + arm + (i + 0.5) * cw, seatH * 0.6 + seatH * 0.2, back / 2, 0.06);
      break;
    }
    case 'chair': {
      const seatH = Math.min(0.48, h * 0.55), leg = Math.min(0.04, L / 8, Dp / 8);
      for (const [px, pz] of [[x0 + leg, -fz + leg], [-x0 - leg, -fz + leg], [x0 + leg, fz - leg], [-x0 - leg, fz - leg]]) box(leg, seatH, leg, dark, px, seatH / 2, pz);
      box(L, 0.06, Dp, mat, 0, seatH, 0, 0.02);
      if (h > seatH + 0.1) box(L, h - seatH, 0.05, mat, 0, seatH + (h - seatH) / 2, -fz + 0.025, 0.02);
      break;
    }
    case 'bed': {
      const frame = Math.min(0.3, h * 0.45), mattress = Math.max(0.05, Math.min(0.22, h - frame));
      box(L, frame, Dp, dark, 0, frame / 2, 0, 0.03);
      box(L - 0.06, mattress, Dp - 0.06, soft, 0, frame + mattress / 2, 0, 0.05);
      // The headboard goes on the short end nearer a wall, worked out in room coordinates and turned into this frame.
      const nearLow = along ? o.x <= room.W - o.x - o.w : o.z <= room.D - o.z - o.d;
      const lowSide = along ? (g.rotation.y === 0 ? -1 : 1) : (g.rotation.y > 0 ? 1 : -1), hx = (nearLow ? lowSide : -lowSide) * (L / 2 - 0.04);
      box(0.08, Math.max(h, frame + mattress + 0.2), Dp, mat, hx, Math.max(h, frame + mattress + 0.2) / 2, 0, 0.02);
      const pillows = Dp > 1.2 ? 2 : 1;
      for (let i = 0; i < pillows; i++) box(0.35, 0.1, Dp / pillows - 0.12, light, hx - Math.sign(hx) * 0.3, frame + mattress + 0.05, -Dp / 2 + (i + 0.5) * Dp / pillows, 0.04);
      box(L * 0.6, 0.03, Dp - 0.04, mat, -Math.sign(hx) * L * 0.18, frame + mattress + 0.015, 0, 0.01);
      break;
    }
    case 'fridge': {
      const bf = Math.max(0.01, fz - 0.04);
      box(L, h, fz + bf, soft, 0, h / 2, (bf - fz) / 2, 0.03);
      box(L * 0.96, 0.012, 0.01, dark, 0, h * 0.62, bf + 0.004);
      for (const y of [h * 0.8, h * 0.4]) box(0.03, Math.min(0.4, h * 0.18), 0.03, metal, x0 + Math.min(0.08, L * 0.12), y, bf + 0.02);
      break;
    }
    case 'appliance': {
      const bf = Math.max(0.01, fz - 0.03);
      box(L, h, fz + bf, soft, 0, h / 2, (bf - fz) / 2, 0.02);
      box(L * 0.8, h * 0.45, 0.012, dark, 0, h * 0.38, bf + 0.006);
      box(L * 0.6, 0.025, 0.02, metal, 0, h * 0.68, bf + 0.015);
      if (/stove|cooker|range/.test(String(o.name).toLowerCase())) for (const [bx, bz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
        const r = Math.min(L, Dp) * 0.14; add(new THREE.CylinderGeometry(r, r, 0.012, 24), dark, bx * L * 0.22, h + 0.006, bz * Dp * 0.2, false);
      }
      break;
    }
    case 'basin': {
      const rim = Math.min(0.08, L / 6, Dp / 6);
      box(L, h, Dp, soft, 0, h / 2, 0, 0.04);
      box(L - 2 * rim, 0.02, Dp - 2 * rim, material('#9fb0c2', { roughness: 0.25, metalness: 0.2 }), 0, h + 0.002, 0);
      break;
    }
    case 'screen': {
      const thick = Math.min(Dp, 0.08);
      box(L, h, thick, material('#11161d', { roughness: 0.4 }), 0, h / 2, -fz + thick / 2, 0.01);
      const face = material('#1d3a4a', { emissive: '#1d6a80', emissiveIntensity: 0.6, roughness: 0.2 }); face.userData.glow = true;
      box(L * 0.94, h * 0.9, 0.005, face, 0, h / 2, -fz + thick + 0.003);
      break;
    }
    case 'stairs': {
      const steps = Math.max(2, Math.min(18, Math.round(h / 0.18))), run = L / steps;
      for (let i = 0; i < steps; i++) { const sh = h * (i + 1) / steps; box(run, sh, Dp, i % 2 ? mat : light, x0 + (i + 0.5) * run, sh / 2, 0); }
      break;
    }
    case 'cabinet': {
      // The body is 5 cm shallower than the footprint so doors, handles and lights stay inside it.
      const bf = Math.max(0.01, Dp / 2 - 0.025);
      box(L, h, bf * 2, mat, 0, h / 2, 0, Math.min(0.04, L / 8, bf / 4));
      const doors = Math.max(1, Math.round(L / 0.7)), dw = L / doors, lit = /equip|machine|bank|server|unit|panel/.test(String(o.name).toLowerCase());
      for (const side of [1, -1]) for (let i = 0; i < doors; i++) {
        const x = x0 + (i + 0.5) * dw;
        box(dw - 0.06, h - 0.16, 0.008, dark, x, h / 2, side * (bf + 0.004));
        box(0.025, Math.min(0.25, h * 0.2), 0.012, metal, x + side * (dw / 2 - 0.08), h * 0.55, side * (bf + 0.014));
        if (lit) for (let j = 0; j < 3; j++) box(0.035, 0.02, 0.01, glow(GLOW[(seed + i + j) % GLOW.length]), x - dw / 2 + 0.1 + j * 0.06, h - 0.13, side * (bf + 0.01));
      }
      break;
    }
    case 'wall': {
      // An inside wall drawn like the room's own cut-away walls, so it reads as part of the building, not furniture.
      box(L, h, Dp, material('#3a4b60', { roughness: 0.85 }), 0, h / 2, 0);
      break;
    }
    case 'mat': {
      box(L, h, Dp, dark, 0, h / 2, 0, Math.min(0.04, h / 2.2));
      box(L - 0.16, 0.006, Dp - 0.16, light, 0, h + 0.003, 0);
      break;
    }
    default:
      box(L, h, Dp, mat, 0, h / 2, 0, Math.min(0.06, L / 6, Dp / 6, h / 6));
  }
  return { group: outer, materials, kind };
}

// A translucent ribbon across the last part of the route, with two bright
// wheel tracks and softer outer edges. Allocate one buffer per game view.
export function createDriveWake() {
  const rows = 64, profile = [-1.35, -.8, -.7, -.59, 0, .59, .7, .8, 1.35];
  const alpha = [0, .18, 1, .25, .09, .25, 1, .18, 0], cols = profile.length;
  const geometry = new THREE.BufferGeometry();
  const positions = new THREE.BufferAttribute(new Float32Array(rows * cols * 3), 3).setUsage(THREE.DynamicDrawUsage);
  const colors = new THREE.BufferAttribute(new Float32Array(rows * cols * 4), 4).setUsage(THREE.DynamicDrawUsage);
  const indices = [];
  for (let i = 0; i < rows - 1; i++) for (let j = 0; j < cols - 1; j++) {
    const k = i * cols + j;
    indices.push(k, k + 1, k + cols, k + 1, k + cols + 1, k + cols);
  }
  geometry.setAttribute('position', positions);
  geometry.setAttribute('color', colors);
  geometry.setIndex(indices);
  const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({
    transparent: true, depthWrite: false, side: THREE.DoubleSide, vertexColors: true, toneMapped: false,
  }));
  mesh.material.forceSinglePass = true;
  mesh.frustumCulled = false;
  mesh.visible = false;
  function update(pose, radius) {
    const trail = pose?.trail, n = Math.min(rows, trail?.length || 0);
    mesh.visible = n > 1 && pose.speed > .01;
    geometry.setDrawRange(0, mesh.visible ? (n - 1) * (cols - 1) * 6 : 0);
    if (!mesh.visible) return;
    const brake = Math.max(0, -pose.accel), glow = Math.min(1, pose.speed + .15 * Math.max(0, pose.accel));
    for (let i = 0; i < n; i++) {
      const k = trail.length - n + i, p = trail[k], a = trail[k - 1] || p, b = trail[k + 1] || p;
      const dx = b.x - a.x, dz = b.z - a.z, len = Math.hypot(dx, dz);
      const nx = len ? -dz / len : -Math.sin(pose.heading), nz = len ? dx / len : Math.cos(pose.heading);
      const t = i / (n - 1), half = radius * (.22 + .78 * t);
      for (let j = 0; j < cols; j++) {
        const off = half * profile[j], v = i * cols + j;
        positions.setXYZ(v, p.x + off * nx, .031, p.z + off * nz);
        colors.setXYZW(v, .15 + brake * .85, .48 + .47 * t - .45 * brake, 1 - .9 * brake, alpha[j] * t * glow);
      }
    }
    positions.needsUpdate = colors.needsUpdate = true;
  }
  return { mesh, update };
}

// Use a second lens so taking the low view never modifies the saved orbit.
// The recent path sets the lag by distance, independent of frame cadence.
export function aimDriveCamera(lens, pose, radius, aspect) {
  const { x, z, heading, trail, speed, turn } = pose;
  let hx = Math.cos(heading), hz = Math.sin(heading);
  if (trail?.length > 1) {
    // Interpolate the look-back point so adding a route vertex to the trail
    // cannot make the camera jump by an entire grid step on a bend.
    let tx = x, tz = z, remaining = .8;
    for (let i = trail.length - 1; i >= 0 && remaining > 0; i--) {
      const dx = trail[i].x - tx, dz = trail[i].z - tz, step = Math.hypot(dx, dz);
      if (!step) continue;
      const t = Math.min(1, remaining / step);
      tx += dx * t; tz += dz * t; remaining -= step;
    }
    const dx = x - tx, dz = z - tz, d = Math.hypot(dx, dz);
    if (d > .001) {
      hx += .75 * dx / d; hz += .75 * dz / d;
      const len = Math.hypot(hx, hz); hx /= len; hz /= len;
    }
  }
  const rear = Math.max(1.18, radius * 6.5) + .29 * speed;
  lens.position.set(x - hx * rear, rear * .65, z - hz * rear);
  lens.aspect = aspect;
  lens.fov = 50 + 13 * speed + Math.max(0, 1 - aspect) * 10;
  lens.updateProjectionMatrix();
  lens.lookAt(x + hx * rear * .54, radius * .65, z + hz * rear * .54);
  lens.rotateZ(-turn * speed * .045);
  lens.updateMatrixWorld();
}

export function create(canvas, { wheelZoom = true } = {}) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  styleRenderer(renderer, THREE);
  renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  const scene = new THREE.Scene();
  styleScene(scene, THREE, { fog: false });
  const camera = new THREE.PerspectiveCamera(42, 1.5, 0.05, 500);
  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = false; controls.enablePan = false; controls.enableZoom = wheelZoom;
  controls.maxPolarAngle = 1.42; controls.minPolarAngle = 0.12;
  controls.touches = { ONE: null, TWO: THREE.TOUCH.DOLLY_ROTATE };
  canvas.style.touchAction = 'pan-y';
  const room = new THREE.Group(), things = new THREE.Group(), overlay = new THREE.Group();
  scene.add(room, things, overlay);
  let rig = null, world = null, result = null, ghost = null, marks = null, cursor = 0, selected = '', mode = 'iso';
  let yaw = -0.55, zoom = 1, focus = null, lift = null, robotBody = null, showNames = false, raf = 0, visible = true, disposed = false;
  const objectGroups = new Map(), disposables = [];
  const robot = buildRobot();
  scene.add(robot);

  let motion = null, chase = null, wake = null, scanBar = null, brakeBar = null;
  const following = () => !!motion?.follow && mode !== 'top';
  const lens = () => following() ? chase : camera;
  const sight = new THREE.Ray(), hitPoint = new THREE.Vector3();
  function setMotion(pose) {
    if (pose && !chase) {
      chase = new THREE.PerspectiveCamera(50, camera.aspect, .035, 500);
      wake = createDriveWake();
      scene.add(wake.mesh);
      // The vacuum's drive wheels are hidden inside the shell. Animate the
      // sensor cap and wrap the rear bumper in a small brake lamp instead.
      scanBar = new THREE.Mesh(new THREE.BoxGeometry(.48, .024, .075),
        new THREE.MeshBasicMaterial({ color: '#8af8ff', toneMapped: false }));
      brakeBar = new THREE.Mesh(new THREE.TorusGeometry(1, .055, 8, 28, 1.26),
        new THREE.MeshBasicMaterial({ color: '#68eaff', toneMapped: false }));
      brakeBar.rotation.set(Math.PI / 2, 0, Math.PI - .63);
      robot.add(scanBar, brakeBar);
    }
    if (!pose && wake) wake.mesh.visible = false;
    motion = pose;
    controls.enabled = !following();
    draw();
  }
  function animateDrive(radius, height) {
    if (!chase) return;
    scanBar.visible = brakeBar.visible = !!motion;
    wake.update(motion, radius);
    const ring = robot.getObjectByName('ring');
    ring.material.emissiveIntensity = motion ? .8 + motion.speed * 1.5 : .8;
    if (!motion) return;
    const { accel, speed, turn, distanceM } = motion;
    robot.rotation.x = .05 * speed * turn;
    robot.rotation.z = .035 * accel;
    scanBar.scale.setScalar(radius);
    scanBar.position.y = height + radius * .23;
    scanBar.rotation.y = (distanceM || 0) / radius;
    brakeBar.scale.setScalar(radius * 1.02);
    brakeBar.position.y = height * .24;
    brakeBar.material.color.set(accel < -.1 ? '#ff6450' : '#68eaff');
    if (following()) aimDriveCamera(chase, motion, radius, camera.aspect);
  }

  // Cut away only objects between the follow camera and the robot. Restore
  // every object before returning to the ordinary orbit or picking a part.
  function cutaway() {
    if (!chase) return;
    const low = following();
    if (low) {
      sight.origin.set(motion.x, .12, motion.z);
      sight.direction.subVectors(chase.position, sight.origin).normalize();
    }
    const distance = low ? sight.origin.distanceToSquared(chase.position) : 0;
    for (const group of [room, things]) for (const obj of group.children) {
      if (obj.isSprite) { obj.visible = !low; continue; }
      const wall = obj.name === 'wall';
      if (!wall && group === room) continue;
      obj.visible = !wall || mode !== 'top';
      if (!low) continue;
      obj.userData.driveBounds ??= new THREE.Box3().setFromObject(obj);
      if (sight.intersectBox(obj.userData.driveBounds, hitPoint) &&
          sight.origin.distanceToSquared(hitPoint) < distance) obj.visible = false;
    }
  }

  function buildRobot() {
    const g = new THREE.Group();
    const body = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 1, 40), new THREE.MeshStandardMaterial({ color: '#e6edf4', roughness: 0.35, metalness: 0.2 }));
    body.castShadow = true; body.name = 'body'; g.add(body);
    const ring = new THREE.Mesh(new THREE.TorusGeometry(1, 0.08, 10, 48), new THREE.MeshStandardMaterial({ color: BRAND_3D.accent, emissive: BRAND_3D.accent, emissiveIntensity: 0.8 }));
    ring.rotation.x = Math.PI / 2; ring.name = 'ring'; g.add(ring);
    const nose = new THREE.Mesh(new THREE.ConeGeometry(0.22, 0.4, 20), new THREE.MeshStandardMaterial({ color: BRAND_3D.accent, emissive: BRAND_3D.accent, emissiveIntensity: 0.6 }));
    nose.rotation.z = -Math.PI / 2; nose.name = 'nose'; g.add(nose);
    const puck = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.3, 0.25, 24), new THREE.MeshStandardMaterial({ color: '#1b2633', roughness: 0.5 }));
    puck.name = 'puck'; g.add(puck);
    g.userData.label = null;
    return g;
  }
  function sizeRobot() {
    const w = robotBody?.width ?? 0.5, d = robotBody?.depth ?? 0.5, r = Math.max(0.12, Math.min(w, d) / 2), h = Math.max(0.18, r * 0.7);
    const body = robot.getObjectByName('body'); body.scale.set(r, h, r); body.position.y = h / 2;
    const ring = robot.getObjectByName('ring'); ring.scale.set(r * 1.02, r * 1.02, r); ring.position.y = h * 0.55;
    const nose = robot.getObjectByName('nose'); nose.scale.setScalar(r * 0.9); nose.position.set(r * 0.95, h * 0.6, 0);
    const puck = robot.getObjectByName('puck'); puck.scale.setScalar(r * 0.9); puck.position.y = h + r * 0.11;
    animateDrive(r, h);
  }
  function clear(group) {
    for (const child of [...group.children]) {
      group.remove(child);
      child.traverse(n => { n.geometry?.dispose?.(); const m = n.material; (Array.isArray(m) ? m : m ? [m] : []).forEach(x => { x.map?.dispose?.(); x.dispose?.(); }); });
    }
  }
  function floorShape(W, D) {
    const pts = (world.floor || [[0, 0], [W, 0], [W, D], [0, D]]);
    const shape = new THREE.Shape(); pts.forEach(([x, z], i) => (i ? shape.lineTo(x, z) : shape.moveTo(x, z))); shape.closePath();
    return { shape, pts };
  }
  function buildRoom() {
    clear(room); if (rig) { scene.remove(rig.hemisphere, rig.key, rig.key.target, rig.rim); rig.key.shadow?.map?.dispose(); rig = null; }
    if (!world) return;
    const W = world.width || 18, D = world.depth || 13, span = Math.max(W, D);
    rig = addLightRig(scene, THREE, { span, shadows: true });
    rig.key.target.position.set(W / 2, 0, D / 2); scene.add(rig.key.target);
    const { shape, pts } = floorShape(W, D);
    const floorGeo = new THREE.ShapeGeometry(shape); floorGeo.rotateX(Math.PI / 2);
    const floor = new THREE.Mesh(floorGeo, new THREE.MeshStandardMaterial({ color: BRAND_3D.dark.ground, roughness: 0.92, side: THREE.DoubleSide }));
    floor.receiveShadow = true; room.add(floor);
    // A 1 m grid on the floor, so sizes read at a glance.
    const lines = [];
    for (let x = 1; x < W; x += 1) lines.push(x, 0.005, 0, x, 0.005, D);
    for (let z = 1; z < D; z += 1) lines.push(0, 0.005, z, W, 0.005, z);
    const grid = new THREE.BufferGeometry(); grid.setAttribute('position', new THREE.Float32BufferAttribute(lines, 3));
    room.add(new THREE.LineSegments(grid, new THREE.LineBasicMaterial({ color: BRAND_3D.dark.gridMajor, transparent: true, opacity: 0.55 })));
    // Low walls along the floor's edge: a dollhouse cutaway, so the room reads as a room and stays visible from above.
    const wallMat = new THREE.MeshStandardMaterial({ color: '#3a4b60', roughness: 0.85, transparent: true, opacity: 0.92 });
    for (let i = 0; i < pts.length; i++) {
      const [ax, az] = pts[i], [bx, bz] = pts[(i + 1) % pts.length], len = Math.hypot(bx - ax, bz - az);
      if (len < 0.05) continue;
      const wall = new THREE.Mesh(new THREE.BoxGeometry(len, WALL_HEIGHT, 0.12), wallMat);
      wall.position.set((ax + bx) / 2, WALL_HEIGHT / 2, (az + bz) / 2); wall.rotation.y = -Math.atan2(bz - az, bx - ax);
      wall.castShadow = true; wall.receiveShadow = true; wall.name = 'wall'; room.add(wall);
    }
    for (const [text, x, z] of [[`${W.toFixed(1)} m`, W / 2, D + 0.7], [`${D.toFixed(1)} m`, W + 0.8, D / 2]]) {
      const s = labelSprite(text); s.position.set(x, 0.3, z); s.userData.fixed = 0.022; room.add(s);
    }
  }
  function buildThings() {
    clear(things); objectGroups.clear();
    for (const o of world?.objects || []) {
      let group;
      if (o.kind === 'no-go') {
        group = new THREE.Group();
        const zone = new THREE.Mesh(new THREE.BoxGeometry(o.w, Math.max(0.02, Math.min(o.h, 0.04)), o.d), new THREE.MeshStandardMaterial({ color: '#c86b2c', transparent: true, opacity: 0.55 }));
        zone.position.set(o.w / 2, 0.02, o.d / 2); group.add(zone); group.position.set(o.x, 0, o.z);
      } else if (o.kind === 'unknown') {
        group = new THREE.Group();
        const fog = new THREE.Mesh(new THREE.BoxGeometry(o.w, Math.max(o.h, 0.05), o.d), new THREE.MeshStandardMaterial({ color: '#6b6f7f', transparent: true, opacity: 0.35, depthWrite: false }));
        fog.position.set(o.w / 2, Math.max(o.h, 0.05) / 2, o.d / 2); group.add(fog); group.position.set(o.x, 0, o.z);
      } else {
        group = buildFurniture(o, BRAND_3D.parts[hashIndex(o.id || o.name, BRAND_3D.parts.length)], { W: world.width || 18, D: world.depth || 13 }).group;
      }
      group.userData.id = o.id; group.userData.object = o;
      group.traverse(n => { n.userData.id = o.id; });
      if (lift?.id === o.id) group.position.y = lift.height;
      things.add(group); objectGroups.set(o.id, group);
    }
    highlight();
  }
  function highlight() {
    for (const [id, group] of objectGroups) {
      group.traverse(n => { if (n.material?.emissive && !n.material.userData.glow) { n.material.emissive.set(id === selected ? BRAND_3D.accent : '#000000'); n.material.emissiveIntensity = id === selected ? 0.35 : 0; } });
    }
  }
  /**
   * A flat ribbon on the floor through every route point, two triangles per step. (A smoothed tube skips points on
   * long coverage routes and draws shortcuts the robot never takes.) Each step's quad is extended by half the width at
   * both ends so corners close; steps keep their index, so a draw range can show the part already driven.
   */
  function ribbon(points, colour, width, y) {
    if (!points || points.length < 2) return null;
    const half = width / 2, pos = new Float32Array((points.length - 1) * 18);
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1], b = points[i], dx = b.x - a.x, dz = b.z - a.z, len = Math.hypot(dx, dz) || 1;
      const ux = dx / len * half, uz = dz / len * half, nx = -uz, nz = ux;
      const ax = a.x - ux, az = a.z - uz, bx = b.x + ux, bz = b.z + uz;
      pos.set([ax + nx, y, az + nz, bx + nx, y, bz + nz, bx - nx, y, bz - nz, ax + nx, y, az + nz, bx - nx, y, bz - nz, ax - nx, y, az - nz], (i - 1) * 18);
    }
    const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    return new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: colour, side: THREE.DoubleSide }));
  }
  let driven = null;
  function buildOverlay() {
    clear(overlay); driven = null;
    if (!world) return;
    const span = Math.max(world.width || 18, world.depth || 13), width = Math.max(0.05, Math.min(0.2, span / 160));
    const g = ribbon(ghost, '#56606e', width * 0.8, 0.012); if (g) overlay.add(g);
    // The whole route in a dim cyan; the stretch the robot has driven on top in the bright brand cyan.
    const ahead = ribbon(result?.route, new THREE.Color(BRAND_3D.accent).lerp(new THREE.Color(BRAND_3D.dark.ground), 0.62), width, 0.02);
    if (ahead) { overlay.add(ahead); driven = ribbon(result.route, BRAND_3D.accent, width, 0.024); overlay.add(driven); }
    if (marks?.goal) {
      const ring = new THREE.Mesh(new THREE.TorusGeometry(0.35, 0.05, 10, 40), new THREE.MeshStandardMaterial({ color: '#f4c76a', emissive: '#f4c76a', emissiveIntensity: 0.6 }));
      ring.rotation.x = Math.PI / 2; ring.position.set(marks.goal.x, 0.06, marks.goal.z); overlay.add(ring);
    }
    if (marks?.camera) {
      const c = marks.camera, cone = new THREE.Mesh(new THREE.ConeGeometry(0.25, 0.6, 4), new THREE.MeshStandardMaterial({ color: '#f1f1f6', emissive: '#68eaff', emissiveIntensity: 0.3 }));
      cone.rotation.z = -Math.PI / 2; cone.rotation.y = -Math.atan2(c.dz || 0, c.dx || 1); cone.position.set(c.x, 0.4, c.z); overlay.add(cone);
    }
    for (const [id, group] of objectGroups) {
      if (!(showNames || id === selected)) continue;
      const o = group.userData.object, s = labelSprite(String(o.name || id).slice(0, 28), { active: id === selected });
      s.position.set(o.x + o.w / 2, (lift?.id === id ? lift.height : 0) + o.h + 0.45, o.z + o.d / 2); s.userData.fixed = 0.024; overlay.add(s);
    }
    if (robotBody) { const s = labelSprite('Robot', { active: true }); s.name = 'robot-label'; s.userData.fixed = 0.022; overlay.add(s); }
  }
  function placeRobot() {
    if (!world) { robot.visible = false; return; }
    robot.visible = true;
    const route = result?.route, n = route?.length || 0;
    const progress = motion?.cursor ?? cursor;
    const pos = motion || (n ? route[Math.min(n - 1, Math.floor(cursor * (n - 1)))] : world.start || { x: 1, z: 1 });
    let heading = 0;
    if (n > 1) { const i = Math.max(1, Math.min(n - 1, Math.floor(cursor * (n - 1)))), a = route[i - 1], b = route[i]; if (a && b && (a.x !== b.x || a.z !== b.z)) heading = Math.atan2(b.z - a.z, b.x - a.x); }
    robot.position.set(pos.x, 0, pos.z);
    robot.rotation.set(0, -(motion?.heading ?? heading), 0, 'YXZ');
    sizeRobot();
    if (driven) driven.geometry.setDrawRange(0, Math.floor(progress * (n - 1)) * 6);
    const label = overlay.getObjectByName('robot-label'); if (label) { label.visible = !motion; label.position.set(pos.x, 1.1, pos.z); }
  }
  function aim(tx, tz, dist, pitch) {
    camera.position.set(tx + Math.cos(pitch) * Math.sin(-yaw) * dist, Math.sin(pitch) * dist, tz + Math.cos(pitch) * Math.cos(-yaw) * dist);
    camera.lookAt(tx, 0, tz); camera.updateMatrixWorld();
  }
  /**
   * Fits the whole room (its floor outline at floor and wall height, and the two size labels) to this canvas at this
   * angle: the nearest distance at which it fits, with the aim point moved so the room sits in the middle of the
   * picture. Perspective makes the near corner reach much further down the screen than the far side reaches up, so
   * aiming at the middle of the floor would leave the room small and low.
   */
  function fitView(W, D, pitch) {
    const outline = floorShape(W, D).pts, pts = [];
    for (const [x, z] of outline) for (const y of [0, WALL_HEIGHT]) pts.push(new THREE.Vector3(x, y, z));
    pts.push(new THREE.Vector3(W / 2, 0.3, D + 0.9), new THREE.Vector3(W + 1.2, 0.3, D / 2));
    const v = new THREE.Vector3(), a = -yaw, right = [Math.cos(a), -Math.sin(a)], back = [Math.sin(a), Math.cos(a)];
    const tanHalf = Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2);
    // Margins in pixels, so a phone keeps the same gutter as a desktop: room above for name tags on the far side.
    const px = Math.max(1, canvas.clientWidth || 600), py = Math.max(1, canvas.clientHeight || 400);
    const X_EDGE = 1 - 36 / px, Y_TOP = 1 - 80 / py, Y_BOTTOM = -(1 - 56 / py);
    const bounds = () => {
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, behind = false;
      for (const p of pts) { v.copy(p).project(camera); if (v.z >= 1) behind = true; x0 = Math.min(x0, v.x); x1 = Math.max(x1, v.x); y0 = Math.min(y0, v.y); y1 = Math.max(y1, v.y); }
      return { x0, x1, y0, y1, behind };
    };
    const centred = dist => {
      let tx = W / 2, tz = D / 2;
      for (let i = 0; i < 4; i++) {
        aim(tx, tz, dist, pitch);
        const b = bounds(); if (b.behind) break;
        const halfH = dist * tanHalf, halfW = halfH * camera.aspect;
        const ex = (b.x0 + b.x1) / 2, ey = (b.y0 + b.y1) / 2 - (Y_TOP + Y_BOTTOM) / 2;
        // Content right of centre: aim further right. Content low: aim nearer the camera, which lifts the room.
        const side = ex * halfW, toward = -ey * halfH / Math.sin(pitch);
        tx += right[0] * side + back[0] * toward; tz += right[1] * side + back[1] * toward;
      }
      aim(tx, tz, dist, pitch);
      return { tx, tz };
    };
    const fits = dist => { centred(dist); const b = bounds(); return !b.behind && b.x0 >= -X_EDGE && b.x1 <= X_EDGE && b.y0 >= Y_BOTTOM && b.y1 <= Y_TOP; };
    let lo = 0.5, hi = Math.max(W, D) * 8;
    for (let i = 0; i < 24; i++) { const mid = (lo + hi) / 2; if (fits(mid)) hi = mid; else lo = mid; }
    return { dist: hi, ...centred(hi) };
  }
  function frameCamera() {
    if (!world) return;
    const W = world.width || 18, D = world.depth || 13, pitch = mode === 'top' ? 1.4 : 0.78;
    camera.near = 0.05; camera.far = Math.max(W, D) * 40; camera.updateProjectionMatrix();
    const fit = fitView(W, D, pitch), dist = fit.dist / zoom;
    const f = focus?.amount || 0, tx = fit.tx + (f ? (focus.x - fit.tx) * f : 0), tz = fit.tz + (f ? (focus.z - fit.tz) * f : 0);
    camera.near = Math.max(0.02, dist / 400); camera.far = dist * 20; camera.updateProjectionMatrix();
    controls.target.set(tx, 0, tz); aim(tx, tz, dist, pitch);
    controls.enableRotate = mode !== 'top';
    for (const wall of room.children.filter(c => c.name === 'wall')) wall.visible = mode !== 'top';
    controls.update();
  }
  function resize() {
    const r = canvas.getBoundingClientRect(), w = Math.max(1, r.width), h = Math.max(1, r.height);
    renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix();
  }
  function scaleSprites(camera) {
    const h = renderer.domElement.clientHeight || 400;
    for (const group of [room, overlay]) for (const s of group.children) {
      if (!s.isSprite) continue;
      const d = camera.position.distanceTo(s.position), worldPerPixel = 2 * d * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2) / h;
      const height = s.userData.pixels * worldPerPixel; s.scale.set(height * s.userData.aspect, height, 1);
    }
  }
  function draw() {
    if (disposed) return;
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(() => { if (!visible) return; placeRobot(); cutaway(); scaleSprites(lens()); renderer.render(scene, lens()); });
  }
  controls.addEventListener('change', () => { yaw = -Math.atan2(camera.position.x - controls.target.x, camera.position.z - controls.target.z); draw(); });
  const ro = new ResizeObserver(() => { resize(); frameCamera(); draw(); }); ro.observe(canvas);
  const stopVisible = whenVisible(canvas, on => { visible = on; if (on) draw(); });
  function key(e) {
    if (following()) return;
    if (!['ArrowLeft', 'ArrowRight', '+', '-', '=', '0'].includes(e.key)) return;
    e.preventDefault();
    if (e.key === 'ArrowLeft') yaw -= 0.12; if (e.key === 'ArrowRight') yaw += 0.12;
    if (['+', '='].includes(e.key)) zoom = Math.min(2.3, zoom * 1.12); if (e.key === '-') zoom = Math.max(0.5, zoom / 1.12);
    if (e.key === '0') { yaw = -0.55; zoom = 1; focus = null; }
    frameCamera(); draw();
  }
  canvas.addEventListener('keydown', key);
  const raycaster = new THREE.Raycaster(), ndc = new THREE.Vector2();
  function pick(clientX, clientY) {
    if (!world?.objects?.length) return '';
    const r = canvas.getBoundingClientRect();
    ndc.set(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
    raycaster.setFromCamera(ndc, lens());
    const hit = raycaster.intersectObjects(things.children, true).find(h => h.object.userData.id);
    if (hit) return hit.object.userData.id;
    // A near miss still chooses the closest object within 22 px, as the flat view does.
    let best = 22, near = '';
    for (const [id, group] of objectGroups) {
      const o = group.userData.object, p = new THREE.Vector3(o.x + o.w / 2, o.h / 2, o.z + o.d / 2).project(lens());
      const dx = (p.x + 1) / 2 * r.width - (clientX - r.left), dy = (1 - p.y) / 2 * r.height - (clientY - r.top), dist = Math.hypot(dx, dy);
      if (dist < best) { best = dist; near = id; }
    }
    return near;
  }
  resize();
  return {
    kind: '3d',
    getView() { return { yaw, zoom, mode }; },
    /** Where a point in the room appears on the canvas, in CSS pixels (for screen-relative controls). */
    screenPoint(x, y, z) {
      if (!world) return null;
      const r = canvas.getBoundingClientRect(), v = new THREE.Vector3(x, y, z).project(lens());
      return { x: (v.x + 1) / 2 * r.width, y: (1 - v.y) / 2 * r.height };
    },
    setMotion,
    setWorld(w) { if (motion) setMotion(null); world = w; buildRoom(); buildThings(); buildOverlay(); frameCamera(); draw(); },
    setResult(r) { if (motion) setMotion(null); result = r; cursor = 0; buildOverlay(); draw(); },
    setGhost(g) { ghost = Array.isArray(g) && g.length > 1 ? g : null; buildOverlay(); draw(); },
    setMarks(m) { marks = m || null; buildOverlay(); draw(); },
    setCursor(c) { cursor = Math.max(0, Math.min(1, c)); draw(); },
    setSelected(id) { selected = id || ''; highlight(); buildOverlay(); draw(); },
    setMode(m) { mode = m === 'top' ? 'top' : 'iso'; controls.enabled = !following(); frameCamera(); draw(); },
    setView(v) {
      if (Number.isFinite(v?.yaw)) yaw = v.yaw; if (Number.isFinite(v?.zoom)) zoom = Math.max(0.5, Math.min(2.3, v.zoom));
      if (v && 'focus' in v) focus = v.focus && Number.isFinite(v.focus.x) && Number.isFinite(v.focus.z) ? { x: v.focus.x, z: v.focus.z, amount: Math.max(0, Math.min(1, +v.focus.amount || 0)) } : null;
      frameCamera(); draw();
    },
    setLift(id, height = 0) { lift = id && height > 0 ? { id, height: Math.min(height, 50) } : null; buildThings(); buildOverlay(); draw(); },
    reset() { if (motion) setMotion(null); zoom = 1; yaw = -0.55; focus = null; lift = null; buildThings(); buildOverlay(); frameCamera(); draw(); },
    setRobot(r) { robotBody = r && Number.isFinite(r.width) && Number.isFinite(r.depth) ? { width: r.width, depth: r.depth } : null; buildOverlay(); draw(); },
    setLabels(on) { showNames = !!on; buildOverlay(); draw(); },
    pick,
    destroy() {
      disposed = true; cancelAnimationFrame(raf); ro.disconnect(); stopVisible(); controls.dispose(); canvas.removeEventListener('keydown', key);
      for (const g of [room, things, overlay, robot]) clear(g);
      if (wake) { wake.mesh.geometry.dispose(); wake.mesh.material.dispose(); }
      renderer.dispose();
    },
  };
}

if (typeof window !== 'undefined') window.BrainSNNRoomRenderer = Object.freeze({ create, supported });
