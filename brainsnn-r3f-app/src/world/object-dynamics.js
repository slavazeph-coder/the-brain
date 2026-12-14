/** Fixed-step, local rehearsal of an Object Studio scene. The vertex mesh remains visual. */
import {Body, Box, Cylinder, GSSolver, Material, NaiveBroadphase, Plane, Quaternion, Sphere, Vec3, World} from 'cannon-es';
import {validateScene} from '../../public/world/object-scene.mjs';
import {workshopArm} from './object-arm.js';

const FPS = 30;
const HZ = 180;
const SECONDS = 3;
const UP = new Vec3(0, 1, 0);
const MODES = ['settle', 'push', 'zero', 'quake', 'pull', 'robot'];

// Stop an all-overlapping import before generating thousands of contact manifolds per tick.
class BoundedPairs extends NaiveBroadphase {
  collisionPairs(world, a, b) {
    super.collisionPairs(world, a, b);
    if (a.length > 512) throw Error('Too many overlapping collision proxies. Separate the objects or test a smaller group.');
  }
}

// Cannon 0.20 sets a friction force limit per contact, but its Gauss-Seidel
// solver clamps the accumulated *impulse*. Integrate the approximate weight
// budget over dt and share it across the manifold so a twelve-point cylinder
// does not get twelve times the sliding resistance of a single contact.
class ContactSolver extends GSSolver {
  constructor(objects) {
    super();
    this.objects = objects;
  }

  solve(dt, world) {
    const n = world.bodies.length;
    const pairs = new Map();
    const pair = ({bi, bj}) => Math.min(bi.index, bj.index) * n + Math.max(bi.index, bj.index);
    for (const c of world.contacts) {
      // Resolving pre-existing deep intersections creates a spurious launch.
      // Check the actual contact planes rather than their broad-phase boxes.
      if (world.stepnumber === 0) {
        const a = c.bi.position.vadd(c.ri), b = c.bj.position.vadd(c.rj);
        if (a.vsub(b).dot(c.ni) > 0.002) {
          const label = body => this.objects[body.index]?.name ?? 'Ground';
          throw Error('Separate overlapping collision shapes for ' + label(c.bi) + ' and ' + label(c.bj) + '.');
        }
      }
      const key = pair(c);
      pairs.set(key, (pairs.get(key) ?? 0) + 1);
    }
    for (const eq of world.frictionEquations) {
      const count = pairs.get(pair(eq));
      eq.minForce *= dt / count;
      eq.maxForce *= dt / count;
    }
    return super.solve(dt, world);
  }
}

function collider({geometry, size: [x, y, z]}) {
  if (geometry.type === 'sphere' && x === y && y === z) return new Sphere(x / 2);
  if (geometry.type === 'cylinder' && x === z) return new Cylinder(x / 2, x / 2, y, 12);
  return new Box(new Vec3(x / 2, y / 2, z / 2));
}

function makeBody(object, driven, zero) {
  const {mass, friction, restitution, fixed} = object.physics;
  // Cannon multiplies the two material values. Square roots give a geometric
  // mean, so equal inputs retain their coefficient.
  const body = new Body({
    shape: collider(object),
    position: new Vec3(...object.position),
    quaternion: new Quaternion(...object.rotation),
    type: driven ? Body.KINEMATIC : fixed ? Body.STATIC : Body.DYNAMIC,
    mass: driven || fixed ? 0 : mass,
    material: new Material({friction: Math.sqrt(friction), restitution: Math.sqrt(restitution)}),
    linearDamping: zero ? 0 : 0.015,
    angularDamping: zero ? 0 : 0.04,
    sleepSpeedLimit: 0.035,
    sleepTimeLimit: 0.4,
  });
  body.updateAABB();
  if (body.type !== Body.STATIC && body.aabb.lowerBound.y < -0.001) {
    throw Error(object.name + ' starts below the floor. Raise its collision shape above Y = 0.');
  }
  return body;
}

function applyTrial(mode, strength, target) {
  if (mode === 'push') {
    const height = target.aabb.upperBound.y - target.aabb.lowerBound.y;
    // Cap both linear and angular kick for tiny or very light objects.
    const impulse = Math.min(3 * strength, 4 * target.mass);
    const offset = Math.min(0.3 * height, 18 / (impulse * target.invInertiaWorld.vmult(new Vec3(0, 0, 1)).length()));
    target.applyImpulse(new Vec3(impulse, 0, 0), new Vec3(0, offset, 0));
    return {impulseNs: impulse, offsetM: offset};
  }
  if (mode === 'pull') {
    const travelM = target.aabb.upperBound.x - target.aabb.lowerBound.x + 0.25;
    const ticks = Math.ceil(HZ * travelM / (4 * strength));
    if (ticks > HZ * 2) throw Error('Choose a smaller support or a faster pull to finish within two seconds.');
    return {travelM, ticks, speedMps: HZ * travelM / ticks};
  }
  if (mode === 'zero') {
    target.velocity.set(0.18 * strength, 0.45 * strength, 0.12 * strength);
    return {initialVelocityMps: target.velocity.toArray()};
  }
  return {};
}

function describe(body, id, contacts) {
  const displacementM = body.position.distanceTo(body.initPosition);
  const dot = body.initQuaternion.vmult(UP).dot(body.quaternion.vmult(UP));
  const tiltDeg = Math.acos(Math.max(-1, Math.min(1, dot))) * 180 / Math.PI;
  const shape = body.shapes[0];
  const proxy = shape instanceof Cylinder ? 'cylinder' : shape instanceof Sphere ? 'sphere' : 'box';
  return {id, proxy, displacementM, tiltDeg, contacts, toppled: proxy !== 'sphere' && tiltDeg >= 60};
}

export function runDynamics(scene, {mode = 'settle', selectedId, strength = 1} = {}) {
  const {objects} = validateScene(scene);
  if (!MODES.includes(mode)) throw Error('Choose a supported simulation.');
  if (!Number.isFinite(strength) || strength < 0.1 || strength > 2) throw Error('Use a strength between 0.1 and 2.');
  const selected = objects.findIndex(o => o.id === selectedId);
  const arm = mode === 'robot' ? workshopArm(objects, selectedId) : null;
  if (selectedId != null && selected < 0) throw Error('Select an object in this scene.');
  if (['pull', 'push'].includes(mode) && selected < 0) throw Error('Select a target object.');
  if (mode === 'push' && objects[selected].physics.fixed) throw Error('Select a movable object to push.');
  const free = objects.findIndex((o, i) => !o.physics.fixed && !(mode === 'pull' && i === selected));
  if (free < 0) throw Error('Include at least one movable object in the trial besides any driven support.');
  const zero = mode === 'zero';
  const target = zero && (selected < 0 || objects[selected].physics.fixed) ? free : selected;
  const broadphase = new BoundedPairs();
  broadphase.useBoundingBoxes = true;
  const world = new World({
    broadphase, solver: new ContactSolver(objects),
    gravity: new Vec3(0, zero ? 0 : -9.81, 0),
    frictionGravity: new Vec3(0, zero ? 0 : -9.81, 0),
    allowSleep: mode !== 'quake' && !zero,
  });
  const bodies = objects.map((o, i) => makeBody(o, arm?.moving.has(o.id) || (mode === 'pull' && i === target), zero));
  for (const body of bodies) world.addBody(body);
  // Set orientation at construction so the cached static bounds cover both sides of Z.
  const floor = new Body({
    shape: new Plane(),
    material: new Material({friction: Math.sqrt(0.6), restitution: Math.sqrt(0.1)}),
    quaternion: new Quaternion().setFromAxisAngle(new Vec3(1, 0, 0), -Math.PI / 2),
  });
  world.addBody(floor);

  const contacts = world.bodies.map(() => new Set());
  const firstContacts = [];
  const snapshot = () => bodies.map((b, i) => ({
    id: objects[i].id, position: b.position.toArray(), rotation: b.quaternion.toArray(),
  }));
  const frames = [snapshot()];
  const trial = applyTrial(mode, strength, bodies[target]);
  for (let tick = 0; tick < HZ * SECONDS; tick++) {
    arm?.drive(bodies, (tick + 1) / HZ, HZ);
    if (mode === 'quake') {
      // Work in the shaking floor's frame. Smoothly window two horizontal
      // frequency components and leave the final second for settling.
      const t = tick / HZ;
      const envelope = t < 2 ? strength * Math.sin(Math.PI * t / 2) ** 2 : 0;
      world.gravity.x = 12 * envelope * Math.sin(4 * Math.PI * t);
      world.gravity.z = 6 * envelope * Math.sin(5 * Math.PI * t);
    }
    if (mode === 'pull') {
      const elapsed = tick - HZ / 4;
      bodies[target].velocity.x = elapsed >= 0 && elapsed < trial.ticks ? trial.speedMps : 0;
    }
    world.step(1 / HZ);
    for (const {bi, bj} of world.contacts) {
      if (contacts[bi.index].has(bj.index)) continue;
      const a = Math.min(bi.index, bj.index), b = Math.max(bi.index, bj.index);
      // Ground is last in the world and has no user object ID.
      firstContacts.push({a: objects[a].id, b: objects[b]?.id ?? null, timeSeconds: tick / HZ});
      contacts[bi.index].add(bj.index);
      contacts[bj.index].add(bi.index);
    }
    if ((tick + 1) % (HZ / FPS) === 0) {
      const frame = snapshot();
      if (frame.some(o => o.position.some(x => !(Math.abs(x) <= 500)) || !o.rotation.every(Number.isFinite))) {
        throw Error('Simulation exceeded the scene bounds. Check proxy overlaps, sizes and masses.');
      }
      frames.push(frame);
    }
  }
  const results = bodies.map((b, i) => describe(b, objects[i].id, contacts[i].size));
  const report = {
    mode, strength, durationSeconds: SECONDS, solverHz: HZ, trial: arm ? arm.report(firstContacts, results) : trial,
    targetId: ['push', 'pull', 'zero', 'robot'].includes(mode) ? objects[target].id : null,
    contactPairs: firstContacts.length, firstContacts,
    moved: results.filter(r => r.displacementM >= 0.01).length,
    toppled: results.filter(r => r.toppled).length,
    objects: results,
    simulationOnly: true,
  };
  return {fps: FPS, frames, report};
}
