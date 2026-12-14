/** The same bounded, metre-based document feeds the editor, physics and exporter.
 * No input can mark a scene as qualified or grant an action on a physical device. */
import {finishMaterial, FURNITURE} from './object-finishes.mjs';
const requireValue = (test, what) => {
  if (!test) throw new Error('Check ' + what + ' in the object scene.');
};
const between = (n, low, high) => Number.isFinite(n) && n >= low && n <= high;
const printable = (s, max) => typeof s === 'string' && s.length <= max && s.trim().length &&
  !/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(s);
function vector(v, length, low, high, label) {
  requireValue(Array.isArray(v) && v.length === length && v.every(n => between(n, low, high)), label);
  return [...v];
}

export const DEFAULT_LIGHT = Object.freeze({day: 0.9, key: true, fill: true});
export const SCENE_SCHEMA = 'brainsnn.object-scene.v1';
export const MAX_SCENE_BYTES = 32 * 1024 ** 2;

function parseShape(shape, size, budget) {
  const type = shape?.type;
  if (['box', 'sphere', 'cylinder'].includes(type)) return {type};
  requireValue(type === 'mesh', 'geometry type');
  const {vertices, triangles, colors} = shape;
  requireValue(Array.isArray(vertices) && vertices.length >= 9 && vertices.length % 3 === 0 &&
    Array.isArray(triangles) && triangles.length >= 3 && triangles.length % 3 === 0, 'mesh arrays');
  budget.vertices += vertices.length / 3;
  budget.triangles += triangles.length / 3;
  requireValue(budget.vertices <= 150000 && budget.triangles <= 240000, 'total mesh budget');
  requireValue(vertices.every((v, i) => Number.isFinite(v) && Math.abs(v) <= size[i % 3] / 2 + 1e-5), 'local mesh bounds');
  requireValue(triangles.every(i => Number.isInteger(i) && i >= 0 && i < vertices.length / 3), 'mesh indices');
  const result = {type, vertices: [...vertices], triangles: [...triangles]};
  if (colors !== undefined) {
    requireValue(Array.isArray(colors) && colors.length === vertices.length &&
      colors.every(v => Number.isInteger(v) && between(v, 0, 255)), 'vertex colours');
    result.colors = [...colors];
  }
  return result;
}

export function validateScene(value) {
  requireValue(value?.schema === SCENE_SCHEMA && value.units === 'm' &&
    value.frame === 'right-handed-y-up' && printable(value.title, 100), 'schema, title or units');
  requireValue(Array.isArray(value.objects) && between(value.objects.length, 1, 160), 'object count (1–160)');
  const {day, key, fill, fillObject} = value.lighting ?? DEFAULT_LIGHT;
  requireValue(between(day, 0, 1) && typeof key === 'boolean' && typeof fill === 'boolean', 'lighting');
  const ids = new Set();
  const budget = {vertices: 0, triangles: 0};
  const objects = value.objects.map(entry => {
    const {id, name, material, physics, source} = entry ?? {};
    requireValue(typeof id === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(id) && !ids.has(id) && printable(name, 100), 'unique ID and name');
    ids.add(id);
    const position = vector(entry.position, 3, -500, 500, 'position');
    const rotation = vector(entry.rotation, 4, -1, 1, 'rotation');
    requireValue(Math.abs(Math.hypot(...rotation) - 1) < 1e-5, 'unit quaternion');
    const size = vector(entry.size, 3, 0.005, 100, 'dimensions');
    const geometry = parseShape(entry.geometry, size, budget);
    const {color, roughness, metalness} = material ?? {};
    requireValue(typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color) &&
      between(roughness, 0, 1) && between(metalness, 0, 1), 'material');
    let surface = {color,roughness,metalness};
    if (material.finish !== undefined) {
      surface = {...finishMaterial(material.finish, material.face, material.scale, material.angle), ...surface};
      if (material.substrate !== undefined) {
        const base = material.substrate;
        requireValue(typeof base?.color === 'string' && /^#[0-9a-f]{6}$/i.test(base.color) &&
          between(base.roughness,0,1) && between(base.metalness,0,1), 'underlying material');
        surface.substrate = {color:base.color, roughness:base.roughness, metalness:base.metalness};
      }
    }
    const {assetId} = entry;
    requireValue(assetId === undefined || (typeof assetId === 'string' && Object.hasOwn(FURNITURE, assetId) &&
      size.every((v,i) => v === FURNITURE[assetId].size[i])), 'catalogue asset');
    const {fixed, mass, friction, restitution} = physics ?? {};
    requireValue(typeof fixed === 'boolean' && between(mass, 0.001, 50000) &&
      between(friction, 0, 1) && between(restitution, 0, 1), 'fixed state, mass or contact parameters');
    const {kind, sha256, ref} = source ?? {};
    requireValue(['authored', 'selection', 'capture', 'import'].includes(kind) && printable(ref, 160) &&
      (kind === 'authored' || typeof sha256 === 'string' && /^[a-f0-9]{64}$/.test(sha256)), 'source reference');
    return {id, name, position, rotation, size, geometry, material: surface, ...(assetId ? {assetId} : {}),
      physics: {fixed, mass, friction, restitution}, source: kind === 'authored' ? {kind, ref} : {kind, ref, sha256}};
  });
  const lighting = {day, key, fill};
  if (fillObject !== undefined) {
    requireValue(ids.has(fillObject), 'lamp object');
    lighting.fillObject = fillObject;
  }
  return {schema: SCENE_SCHEMA, units: 'm', frame: 'right-handed-y-up', title: value.title,
    objects, lighting, simulationOnly: true};
}

// Conservative world extents of the rotated local box. These intentionally match
// the broad phase, even when the rendered surface is an irregular triangle soup.
export function halfExtents({rotation: [x, y, z, w], size}) {
  return [
    [1-2*(y*y+z*z), 2*(x*y-z*w), 2*(x*z+y*w)],
    [2*(x*y+z*w), 1-2*(x*x+z*z), 2*(y*z-x*w)],
    [2*(x*z-y*w), 2*(y*z+x*w), 1-2*(x*x+y*y)],
  ].map(row => row.reduce((sum, v, i) => sum + Math.abs(v) * size[i] / 2, 0));
}

function highestSupport(objects, target) {
  const [rx, , rz] = halfExtents(target);
  const [x, , z] = target.position;
  let height = 0, support = 'Ground';
  const overlaps = [];
  for (const other of objects) {
    if (other.id === target.id) continue;
    const [dx, dy, dz] = halfExtents(other);
    const [u, v, w] = other.position;
    if (Math.abs(u - x) >= rx + dx - 1e-6 || Math.abs(w - z) >= rz + dz - 1e-6) continue;
    const top = v + dy;
    if (top > height) { height = top; support = other.name; }
    overlaps.push({name: other.name, top, base: v - dy});
  }
  return {height, support, overlaps};
}

export function inspectPlacement(scene, target) {
  const {height, support, overlaps} = highestSupport(scene.objects, target);
  const h = halfExtents(target)[1], base = target.position[1] - h, top = base + 2*h;
  const conflicts = overlaps.filter(o => o.top > base + .001 && o.base < top - .001).map(o => o.name);
  if (base < -.001) conflicts.push('Ground');
  const supported = Math.abs(base) <= .001 || overlaps.some(o => Math.abs(o.top - base) <= .001);
  return {conflicts, supported, support, y: height + h};
}

export function addObject(scene, entry, anchor) {
  let i = 1;
  const ids = new Set(scene.objects.map(o => o.id));
  while (ids.has('placed-' + i)) i++;
  const object = {...entry, id: 'placed-' + i, position: [...anchor.position]};
  object.position[1] = inspectPlacement(scene, object).y;
  return validateScene({...scene, objects: [...scene.objects, object]});
}

export function yawBy([x, y, z, w], degrees) {
  const a = degrees * Math.PI / 360, s = Math.sin(a), c = Math.cos(a);
  return [c*x+s*z, c*y+s*w, c*z-s*x, c*w-s*y];
}

export function applyFrame(scene, poses) {
  requireValue(poses?.length === scene.objects.length, 'trial frame length');
  return validateScene({...scene, objects: scene.objects.map((o, i) => {
    const p = poses[i];
    requireValue(p?.id === o.id, 'trial object identity');
    return {...o, position: p.position, rotation: p.rotation};
  })});
}

// Retain exact scene inputs alongside the replay. The digest identifies the
// serialized simulation inputs and parameters, without implying authenticity.
export async function trialRecord(scene, options, result) {
  const {mode, strength, selectedId} = options;
  const inputs = {scene: validateScene(scene), options: {mode, strength, selectedId}};
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(inputs)));
  const inputsSha256 = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2,'0')).join('');
  return {schema: 'brainsnn.object-trial.v1', engine: 'cannon-es@0.20.0',
    simulationOnly: true, inputsSha256, ...inputs, fps: result.fps, frames: result.frames, report: result.report};
}

/** Recompute from the inputs in a saved trial. Never display supplied poses or
 * measurements as solver output. The input digest catches accidental edits. */
export async function readTrialInputs(document) {
  requireValue(document?.schema === 'brainsnn.object-trial.v1' && document.engine === 'cannon-es@0.20.0' &&
    document.simulationOnly === true, 'trial version');
  const scene = validateScene(document.scene);
  const {mode, strength, selectedId} = document.options ?? {};
  requireValue(['push', 'settle', 'pull', 'quake', 'zero', 'robot'].includes(mode) && between(strength, .1, 2) &&
    scene.objects.some(o => o.id === selectedId), 'trial parameters');
  const options = {mode, strength, selectedId};
  const {inputsSha256} = await trialRecord(scene, options, {});
  requireValue(document.inputsSha256 === inputsSha256, 'trial input digest');
  return {scene, options};
}
