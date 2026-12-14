import {robotWorkshop} from '../../public/world/object-examples.mjs';

const STROKE = .22, LOWER = .32;
const elbowParts = ['elbow', 'elbow-ring', 'elbow-cap'];
const wristParts = ['wrist', 'wrist-ring', 'wrist-cap', 'shaft', 'head', 'finger--1', 'finger-1', 'pad--1', 'pad-1'];
const smooth = t => {
  const u = Math.min(1, Math.max(0, t));
  return u * u * (3 - 2 * u);
};

// Labels, tint and lighting can change. A matching ID alone never installs
// a mechanism on imported geometry or on a rearranged bench.
function layout({id, source, geometry, position, rotation, size, physics}) {
  return JSON.stringify([id, source, geometry, position, rotation, size, physics]);
}

export function workshopArm(objects, selectedId) {
  const original = robotWorkshop().objects;
  if (selectedId !== 'part' || objects.length !== original.length ||
      !original.every((o, i) => layout(o) === layout(objects[i]))) {
    throw Error('Open the original Robot workshop layout and select the coupling for this trial.');
  }
  const indices = new Map(objects.map((o, i) => [o.id, i]));
  const moving = new Set([...elbowParts, ...wristParts, 'upper-arm', 'forearm']);
  const origin = id => objects[indices.get(id)].position;
  const [sx, sy] = origin('shoulder'), [ex, ey] = origin('elbow'), [wx, wy] = origin('wrist');
  const upper = Math.hypot(ex - sx, ey - sy), lower = Math.hypot(wx - ex, wy - ey);

  function drive(bodies, t, hz) {
    // Descend around the part, slide, lift clear, return. The part receives
    // no prescribed motion. Only the contact solver can move it.
    const u = wx + STROKE * (smooth((t - .8) / .9) - smooth((t - 2.4) / .6));
    const v = wy - LOWER * (smooth(t / .8) - smooth((t - 1.7) / .7));
    // Intersect the two link-length circles on the original elbow-up branch.
    const dx = u - sx, dy = v - sy, d = Math.hypot(dx, dy);
    const a = (upper * upper - lower * lower + d * d) / (2 * d);
    const h = Math.sqrt(upper * upper - a * a);
    const x = sx + (a * dx - h * dy) / d, y = sy + (a * dy + h * dx) / d;

    const move = (id, px, py) => {
      const b = bodies[indices.get(id)];
      b.velocity.set((px - b.position.x) * hz, (py - b.position.y) * hz, 0);
      return b;
    };
    const link = (id, x0, y0, x1, y1) => {
      const b = move(id, (x0 + x1) / 2, (y0 + y1) / 2);
      const angle = Math.atan2(x0 - x1, y1 - y0); // beam's local +Y axis
      const current = 2 * Math.atan2(b.quaternion.z, b.quaternion.w);
      // Invert the normalized Euler quaternion update for one planar step.
      b.angularVelocity.z = 2 * hz * Math.tan((angle - current) / 2);
    };
    link('upper-arm', sx, sy, x, y);
    link('forearm', x, y, u, v);
    for (const id of elbowParts) move(id, x, y);
    for (const id of wristParts) move(id, origin(id)[0] + u - wx, origin(id)[1] + v - wy);
  }

  function report(firstContacts, results) {
    const hit = firstContacts.find(c => c.a === 'part' && c.b === 'pad--1');
    return {contact: !!hit, firstContactSeconds: hit?.timeSeconds ?? null,
      displacementM: results[indices.get('part')].displacementM, strokeM: STROKE};
  }
  return {moving, drive, report};
}
