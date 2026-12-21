/**
 * The planner owns every route vertex, clearance and score. The playback clock
 * only determines how far along that polyline the game draws the robot.
 */
const clamp = value => Math.max(0, Math.min(1, value));
const halfPi = Math.PI / 2;
const ramp = 0.16;

// Integral of a half-cosine acceleration profile, symmetric under braking.
// The normalized speed says how much of the visual effect to show, never m/s.
function clock(t) {
  const edge = Math.min(t, 1 - t);
  if (edge >= ramp) return { progress: (t - ramp/2) / (1 - ramp), speed: 1, accel: 0 };
  const angle = Math.PI * edge / ramp;
  const end = t > 0.5;
  const portion = (edge - ramp * Math.sin(angle) / Math.PI) / (2 * (1 - ramp));
  return { progress: end ? 1 - portion : portion, speed: (1 - Math.cos(angle)) / 2,
    accel: Math.sin(angle) * (end ? -1 : 1) };
}

export function createRoutePlayback(route) {
  if (!Array.isArray(route) || !route.length || !route.every(p => Number.isFinite(p?.x) && Number.isFinite(p?.z)))
    throw Error('The route needs finite floor coordinates.');
  const last = route.length - 1, distances = new Float64Array(route.length);
  for (let i = 1; i <= last; i++) {
    const a = route[i-1], b = route[i];
    distances[i] = distances[i-1] + Math.hypot(b.x - a.x, b.z - a.z);
  }
  const length = distances[last];
  if (!Number.isFinite(length)) throw Error('Invalid route length.');
  function at(d) {
    if (d <= 0) return { x: route[0].x, z: route[0].z, index: 0 };
    if (d >= length) return { x: route[last].x, z: route[last].z, index: last };
    let lo = 0, hi = last;
    while (hi - lo > 1) {
      const i = Math.floor((lo + hi) / 2);
      if (distances[i] <= d) lo = i; else hi = i;
    }
    const a = route[lo], b = route[hi], f = (d - distances[lo]) / (distances[hi] - distances[lo]);
    return { x: a.x + (b.x - a.x) * f, z: a.z + (b.z - a.z) * f, index: lo + f };
  }

  function sample(fraction) {
    if (!Number.isFinite(fraction)) throw Error('Invalid playback fraction.');
    const t = clamp(fraction);
    if (!length) return { ...at(0), cursor: t, progress: t, distanceM: 0, speed: 0, accel: 0, turn: 0, heading: 0, trail: [] };
    const {progress, speed, accel} = clock(t);
    const distanceM = progress * length, p = at(distanceM);
    // Smooth only the viewing direction. A corner never becomes a shortcut.
    const a = at(distanceM - .33), b = at(distanceM + .33);
    const heading = Math.atan2(b.z - a.z, b.x - a.x);
    const prev = at(distanceM - .65), next = at(distanceM + .65);
    const delta = Math.atan2(next.z - p.z, next.x - p.x) - Math.atan2(p.z - prev.z, p.x - prev.x);
    const turn = distanceM < .025 || length - distanceM < .025 ? 0 :
      Math.max(-1, Math.min(1, Math.atan2(Math.sin(delta), Math.cos(delta)) / halfPi)) * speed;
    const trail = [];
    if (speed > .02) {
      const start = at(Math.max(0, distanceM - 1.3 * speed));
      trail.push(start);
      for (let i = Math.floor(start.index) + 1; i < p.index; i++) trail.push({x:route[i].x, z:route[i].z});
      trail.push(p);
    }
    return {x:p.x, z:p.z, cursor:p.index / last, distanceM, progress, heading, turn, speed, accel, trail};
  }
  return {length, sample};
}

// Keep the centre, the robot and every overlay control legible. No random
// flicker, time-varying screen shake, motion path changes or post-processing.
export function drawSpeedLines(canvas, pose) {
  const width = canvas.clientWidth, height = canvas.clientHeight;
  if (!width || !height) return;
  const scale = Math.min(2, window.devicePixelRatio || 1);
  if (canvas.width !== Math.round(width * scale) || canvas.height !== Math.round(height * scale)) {
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  ctx.clearRect(0, 0, width, height);
  const amount = pose.speed * pose.speed;
  if (amount < .02) return;
  const cx = width * (.5 + pose.turn * .07), cy = height * .43;
  ctx.lineCap = 'round';
  for (let i = 0; i < 36; i++) {
    const u = (i * .618034 + pose.distanceM * .24) % 1;
    const x = i % 2 ? width : 0, y = height * ((i * .414214) % 1);
    const extent = .72 + u * .39;
    const tail = (.045 + (i % 4) * .027) * amount;
    ctx.strokeStyle = 'rgba(146,235,255,' + (.48 * amount * Math.sin(Math.PI*u)) + ')';
    ctx.lineWidth = i % 5 === 0 ? 1.6 : .85;
    ctx.beginPath();
    ctx.moveTo(cx + (x-cx) * (extent-tail), cy + (y-cy) * (extent-tail));
    ctx.lineTo(cx + (x-cx) * extent, cy + (y-cy) * extent);
    ctx.stroke();
  }
}
