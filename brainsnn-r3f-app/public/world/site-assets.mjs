/** World v1 to simulation proxies. Review flags are supplied declarations.
 * Labels and material names are inputs. Neither is inferred from an image. */
import { LIMITS, normalizeWorld, numeric, planningGate } from './core.mjs';
import { SCENE_SCHEMA, inspectPlacement, validateScene } from './object-scene.mjs';
import { spatialEngineHash, SPATIAL_ENGINE_LIMITS } from './spatial-engine.mjs';

// Illustrative appearance and dry contact assumptions only. Mass is never
// inferred from a solid volume, since the object may be hollow or loaded.
const presets = {
  generic: ['#8ca5b5', .65, 0, .5, .1],
  wood: ['#bc895f', .72, 0, .45, .15],
  steel: ['#84919d', .32, .88, .35, .08],
  plastic: ['#4c87ae', .43, 0, .4, .18],
  rubber: ['#3b4149', .9, 0, .8, .35],
  glass: ['#a7dce0', .09, 0, .3, .05],
  concrete: ['#a4a29d', .94, 0, .6, .04],
};
export const SITE_MATERIALS = Object.freeze(Object.keys(presets));
const assert = (ok, message) => { if (!ok) throw Error(message); };
const plain = value => value && typeof value === 'object' && !Array.isArray(value)
  && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const clean = value => String(value).replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/gu, ' ').trim();
const short = (text, limit) => text.slice(0, limit).replace(/[\ud800-\udbff]$/, '');
function fields(value, allowed, name) {
  assert(plain(value) && Object.keys(value).every(key => allowed.includes(key)), 'Unexpected ' + name + ' fields.');
}

// Reject malformed optional values before World normalization can replace
// them with a rectangular floor, observed provenance or ordinary obstacles.
function sourceWorld(input) {
  assert(input?.floor === undefined || Array.isArray(input.floor), 'Invalid World floor.');
  assert(input?.provenance === undefined || ['authored', 'observed', 'generated'].includes(input.provenance), 'Unsupported World provenance.');
  const world = normalizeWorld(input);
  for (const item of input.objects) {
    assert(item && (item.kind === undefined || ['obstacle', 'unknown', 'no-go'].includes(item.kind)), 'Unsupported object kind.');
  }
  return world;
}

/** A normalized World floor can be replaced by a single box only when all
 * four corners match its full width and depth. */
export function hasRectangularSiteFloor(world) {
  if (world.floor === undefined) return true;
  if (!Array.isArray(world.floor) || world.floor.length !== 4) return false;
  const corners = new Set(world.floor.map(pair => pair.join(',')));
  return [[0,0], [world.width,0], [0,world.depth], [world.width,world.depth]]
    .every(pair => corners.has(pair.join(',')));
}

function approvedWorld(input) {
  const world = sourceWorld(input);
  const gate = planningGate(world);
  if (gate) throw Error(gate);
  assert(world.objects.length > 0, 'Add a World object before converting a site.');
  assert(hasRectangularSiteFloor(world), 'Site assets require a full rectangular floor. Keep the polygon in World.');
  return world;
}

/** Synchronous, importable Object Studio scene. Only a declared ordinary
 * obstacle can be movable. Unknown/no-go footprints become fixed guard volumes. */
export function siteAssets(input, attributes = {}) {
  const world = approvedWorld(input);
  const ids = new Set(world.objects.map(item => item.id));
  assert(plain(attributes) && Object.keys(attributes).every(id => ids.has(id)), 'Attributes require a known World object ID.');
  const sourceSha256 = spatialEngineHash({ world, attributes });
  const used = new Set(ids);
  const objects = world.objects.map((item, index) => {
    const attr = Object.hasOwn(attributes, item.id) ? attributes[item.id] : {};
    fields(attr, ['material', 'massKg', 'friction', 'restitution', 'movable'], 'site attribute');
    const { material = 'generic', massKg = 1, movable = false } = attr;
    assert(SITE_MATERIALS.includes(material), 'Choose a supported site material.');
    assert(typeof movable === 'boolean', 'Movable must be a boolean.');
    const guard = item.kind !== 'obstacle';
    assert(!(guard && movable), 'Unknown and no-go regions must remain fixed.');
    const [color, roughness, metalness, friction, restitution] = presets[material];
    const height = guard ? 20 : Math.max(.005, item.h);
    let id = item.id;
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(id)) {
      // Preserve arbitrary World IDs in the source digest. Never interpolate
      // untrusted identifiers into MJCF or allow remapped ID collisions.
      let suffix = index;
      do { id = 'site-object-' + suffix++; } while (used.has(id));
      used.add(id);
    }
    const provenance = [
      'Simulation only', world.provenance, 'World #' + (index + 1), item.kind,
      material + (Object.hasOwn(attr, 'material') ? ' declared' : ' default'),
      Object.hasOwn(attr, 'massKg') ? 'declared mass' : '1 kg default',
      Object.hasOwn(attr, 'friction') ? 'declared friction' : 'default friction',
      Object.hasOwn(attr, 'restitution') ? 'declared bounce' : 'default bounce',
      clean(item.id),
    ].join(' / ');
    return {
      id, name: short((guard ? item.kind + ' guard / ' : '') + (clean(item.name) || id), 100),
      geometry: { type: 'box' }, position: [item.x + item.w/2, height/2, item.z + item.d/2],
      size: [item.w, height, item.d], rotation: [0, 0, 0, 1],
      material: { color: guard ? '#c87f34' : color, roughness, metalness },
      physics: { fixed: !movable, mass: numeric(massKg, .001, 50000, 'Mass in kilograms'),
        friction: numeric(Object.hasOwn(attr, 'friction') ? attr.friction : friction, 0, 1, 'Friction'),
        restitution: numeric(Object.hasOwn(attr, 'restitution') ? attr.restitution : restitution, 0, 1, 'Restitution') },
      source: { kind: 'import', sha256: sourceSha256, ref: short(provenance, 160) },
    };
  });
  return validateScene({ schema: SCENE_SCHEMA, units: 'm', frame: 'right-handed-y-up',
    title: short('Simulation proxies / ' + (clean(world.name) || 'Site'), 100), objects });
}

// Even a one-point label must produce valid World bounds, including exactly
// on an edge. A point cloud provides no evidence of free space underneath.
function span(low, high, extent) {
  const size = Math.max(.02, high - low);
  return [Math.max(0, Math.min(extent - size, low - (size - (high - low))/2)), size];
}

/** Group operator-labelled XYZ points in World coordinates. Each label denotes
 * one instance, including disconnected samples. Capture review stays open. */
export function segmentSitePoints(input, points) {
  const base = sourceWorld(input);
  assert(Array.isArray(points) && points.length > 0 && points.length <= SPATIAL_ENGINE_LIMITS.points,
    'Supply 1 to 10,000 labelled World XYZ points.');
  const labels = new Map();
  for (const point of points) {
    assert(Array.isArray(point) && point.length === 4, 'Each site point needs [x,y,z,label].');
    const [x, y, z, label] = point;
    numeric(x, 0, base.width, 'Point X');
    numeric(y, 0, 20, 'Point Y');
    numeric(z, 0, base.depth, 'Point Z');
    assert((typeof label === 'string' && label.length > 0 && label.length <= 80 && clean(label) === label)
      || (Number.isSafeInteger(label) && label >= 0), 'Use a short nonblank instance label or a nonnegative integer.');
    if (!labels.has(label)) {
      assert(labels.size + base.objects.length < LIMITS.objects, 'Labelled candidates would exceed 128 World objects.');
      labels.set(label, { label, count: 0, min: [x,y,z], max: [x,y,z] });
    }
    const group = labels.get(label);
    group.count++;
    for (let i = 0; i < 3; i++) {
      group.min[i] = Math.min(group.min[i], point[i]);
      group.max[i] = Math.max(group.max[i], point[i]);
    }
  }
  const sourceSha256 = spatialEngineHash({ world: base, points });
  const used = new Set(base.objects.map(item => item.id));
  const groups = [], objects = [];
  for (const group of labels.values()) {
    const [x,w] = span(group.min[0], group.max[0], base.width);
    const [z,d] = span(group.min[2], group.max[2], base.depth);
    const stem = 'segment-' + spatialEngineHash(group.label).slice(0, 16);
    let id = stem, i = 0;
    while (used.has(id)) id = stem + '-' + ++i;
    used.add(id);
    groups.push({ ...group, objectId: id });
    objects.push({ id, name: String(group.label), kind: 'obstacle', x, z, w, d, h: Math.max(.005, group.max[1]),
      note: 'Unreviewed bound from ' + group.count + ' labelled points. Source SHA-256 ' + sourceSha256 });
  }
  const world = normalizeWorld({ ...base, objects: [...base.objects, ...objects], scaleReviewed: false, mapReviewed: false,
    geometrySource: { kind: 'labelled-site-points', name: sourceSha256, warnings: [
      'Candidate bounds extend to the floor. Verify segmentation, height, placement and scale before use.',
      ...(base.geometrySource?.warnings || []),
    ] } });
  return { schema: 'brainsnn.site-segments.v1', sourceSha256, status: 'unreviewed', simulationOnly: true,
    physicalValidated: false, world, objects, groups };
}

/** A static environment only. World (X,Y,Z) becomes MuJoCo (X,-Z,Y), a
 * right-handed +90° rotation about X. Box sizes in MJCF are half extents. */
export function exportSiteMJCF(input, attributes = {}) {
  const scene = siteAssets(input, attributes);
  const { width, depth } = normalizeWorld(input);
  const lines = [
    '<mujoco model="brainsnn_site_static">',
    '  <!-- Simulation only. Fixed box proxies. Source SHA-256 ' + scene.objects[0].source.sha256 + ' -->',
    '  <option gravity="0 0 -9.81"/>',
    '  <worldbody>',
    '    <geom name="floor" type="box" pos="' + [width/2, -depth/2, -.025].join(' ') +
      '" size="' + [width/2, depth/2, .025].join(' ') + '"/>',
  ];
  for (const item of scene.objects) {
    const [x,y,z] = item.position, [w,h,d] = item.size;
    const rgb = item.material.color.slice(1).match(/../g).map(code => parseInt(code,16)/255);
    lines.push('    <geom name="site_' + item.id + '" type="box" pos="' + [x,-z,y].join(' ') +
      '" size="' + [w/2,d/2,h/2].join(' ') + '" rgba="' + [...rgb,1].join(' ') +
      '" friction="' + item.physics.friction + ' 0.005 0.0001"/>');
  }
  return [...lines, '  </worldbody>', '</mujoco>', ''].join('\n');
}

/** Gravity projection and static Coulomb friction for one half-space-supported
 * uniform rigid box. Evaluates thresholds independently, without integrating
 * motion after slip or tip. A liquid, its free surface and slosh are not modeled. */
export function sweepSiteTilt(input, attributes = {}, options = {}) {
  fields(options, ['objectId','axis','anglesDeg','trials'], 'tilt');
  const { objectId, axis = 'x', anglesDeg = [0,10,20,30,45,60], trials = [] } = options;
  const scene = siteAssets(input, attributes);
  const index = normalizeWorld(input).objects.findIndex(item => item.id === objectId);
  const item = scene.objects[index];
  assert(item && !item.physics.fixed, 'Choose a declared movable obstacle by its World object ID.');
  assert(!inspectPlacement(scene, item).conflicts.length, 'The selected proxy intersects another object or guard.');
  assert(axis === 'x' || axis === 'z', 'Use x or z as the downslope axis.');
  assert(Array.isArray(anglesDeg) && anglesDeg.length > 0 && anglesDeg.length <= 91, 'Choose 1 to 91 tilt angles.');
  assert(Array.isArray(trials) && trials.length <= 100, 'Use at most 100 recorded tilt trials.');
  const sourceSha256 = spatialEngineHash({ scene, objectId, axis, anglesDeg, trials });
  const halfWidth = item.size[axis === 'x' ? 0 : 2]/2, centreHeight = item.size[1]/2;
  const { friction, mass } = item.physics;
  const tipAngleDeg = Math.atan2(halfWidth, centreHeight)*180/Math.PI;
  const slideAngleDeg = Math.atan(friction)*180/Math.PI;
  const sample = angleDeg => {
    numeric(angleDeg, 0, 89.99, 'Tilt in degrees');
    const rad = angleDeg*Math.PI/180;
    const supportMarginM = halfWidth - centreHeight*Math.tan(rad);
    const frictionMarginN = mass*9.81*(friction*Math.cos(rad) - Math.sin(rad));
    const tip = supportMarginM < -1e-10, slide = frictionMarginN < -1e-10;
    const outcome = tip ? (slide ? 'slide-and-tip' : 'tip') : (slide ? 'slide' : 'stable');
    return { angleDeg, supportMarginM, frictionMarginN, outcome };
  };
  const samples = anglesDeg.map(sample);
  assert(anglesDeg.every((angle,i) => i === 0 || angle > anglesDeg[i-1]), 'Use strictly increasing tilt angles.');
  const rows = trials.map(trial => {
    fields(trial, ['angleDeg','outcome','reference'], 'trial');
    const {angleDeg, outcome, reference} = trial;
    assert(['stable','tip','slide','slide-and-tip'].includes(outcome), 'Invalid recorded tilt outcome.');
    assert(typeof reference === 'string' && reference.length > 0 && reference.length <= 160 && clean(reference) === reference,
      'Each recorded trial needs its own source reference.');
    const predicted = sample(angleDeg).outcome;
    return { angleDeg, reference, observed: outcome, predicted, agrees: predicted === outcome };
  });
  const comparison = { total: rows.length, agreed: rows.filter(row => row.agrees).length, rows, independentlyVerified: false };
  return { schema: 'brainsnn.site-tilt.v1', sourceSha256, objectId, axis, tipAngleDeg, slideAngleDeg,
    firstFailureDeg: Math.min(tipAngleDeg, slideAngleDeg), samples, comparison,
    simulationOnly: true, physicalValidated: false, fluidSolver: false,
    assumption: 'Uniform rigid box on a full support surface. Equality is limiting equilibrium. No fluid motion, impact or post-slip trajectory.' };
}
